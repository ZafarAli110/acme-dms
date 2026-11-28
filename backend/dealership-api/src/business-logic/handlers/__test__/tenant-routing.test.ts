import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { eq } from "drizzle-orm";
import { ExportWorker } from "../../exports/export-worker";
import { DatabaseFleet } from "#persistence/tenancy/database-fleet";
import { exportJobs } from "#persistence/schema/export-jobs";
import { fixedClock } from "#test-setup/time/fixed-clock";
import { readSettings } from "#settings/settings";
import { describe, expect, it } from "vitest";
import { TenantCatalog } from "#persistence/tenancy/tenant-catalog";
import { TenantUnitOfWorkFactory } from "#persistence/tenancy/tenant-unit-of-work.factory";
import type { FactoryRegistry } from "#persistence/tenancy/database-registry";
import { runWithDataScope, setDataScope, setTenantPlacementVersion } from "#request-scope/data-scope";
import { runForDatabaseAsync, runForTenantAsync } from "#request-scope/tenant-execution";
import { useTestDatabase } from "#test-setup/postgres/use-test-database";
import { AT_NORTHSIDE, AT_CENTRAL } from "#test-setup/users/test-users";
import { NORTHSIDE, CENTRAL } from "#test-setup/postgres/seed-kit";
import { GetCustomerQueryHandler } from "../customers/get/get-customer.query-handler";

describe("tenant placement on the workshop database model", () => {
  const shared = useTestDatabase();
  const dedicated = useTestDatabase();
  const placements = [
    { dealerId: AT_NORTHSIDE.dealerId, profileId: "shared", revision: 1, state: "ready" },
    { dealerId: AT_CENTRAL.dealerId, profileId: "city", revision: 1, state: "ready" },
  ];
  const registry: FactoryRegistry = {
    acquireAsync: async (profile) => {
      const factory =
        profile === "shared" ? shared.unitOfWorkFactory : profile === "city" ? dedicated.unitOfWorkFactory : null;
      if (!factory) throw new Error("Unknown profile");
      return { factory, release: () => undefined };
    },
  };
  const router = () => new TenantUnitOfWorkFactory(new TenantCatalog(async () => placements), registry);
  const asUser = <T>(user: typeof AT_NORTHSIDE, run: () => Promise<T>) =>
    runWithDataScope(() => {
      setDataScope({ dealerId: user.dealerId, locationId: user.locationId, userId: user.userId });
      return run();
    });
  it("uses the selected database while preserving the branch's dealer/location query filters", async () => {
    const ours = await shared.seed.addCustomerAsync({ locationId: NORTHSIDE, surname: "Shared tenant" });
    const theirs = await dedicated.seed.addCustomerAsync({ locationId: CENTRAL, surname: "Dedicated tenant" });
    const handler = new GetCustomerQueryHandler(router());
    expect((await asUser(AT_NORTHSIDE, () => handler.executeAsync(AT_NORTHSIDE, ours.id))).surname).toBe(
      "Shared tenant",
    );
    expect((await asUser(AT_CENTRAL, () => handler.executeAsync(AT_CENTRAL, theirs.id))).surname).toBe(
      "Dedicated tenant",
    );
    await expect(asUser(AT_CENTRAL, () => handler.executeAsync(AT_CENTRAL, ours.id))).rejects.toThrow();
    await expect(asUser(AT_NORTHSIDE, () => handler.executeAsync(AT_NORTHSIDE, theirs.id))).rejects.toThrow();
  });
  it("refuses absent/inactive tenants and source-profile mismatches without falling back to shared", async () => {
    await expect(router().beginAsync()).rejects.toThrow("temporarily unavailable");
    for (const state of ["suspended", "moving"]) {
      const factory = new TenantUnitOfWorkFactory(
        new TenantCatalog(async () => [{ ...placements[0], state }]),
        registry,
      );
      await expect(asUser(AT_NORTHSIDE, () => factory.beginAsync())).rejects.toThrow("temporarily unavailable");
    }
    await expect(
      runForDatabaseAsync("shared", () => runForTenantAsync(AT_CENTRAL.dealerId, () => router().beginAsync())),
    ).rejects.toThrow("temporarily unavailable");
    await using _health = await router().beginHealthCheckAsync();
  });
  it("keeps authenticated request placement versions fixed", async () => {
    await expect(
      asUser(AT_NORTHSIDE, () => {
        setTenantPlacementVersion("shared:2");
        return router().beginAsync();
      }),
    ).rejects.toThrow("temporarily unavailable");
  });
  it("claims persistent exports across profiles while retaining their source database and file namespace", async () => {
    await shared.seed.addCustomerAsync({ locationId: NORTHSIDE, surname: "Worker shared" });
    await dedicated.seed.addCustomerAsync({ locationId: CENTRAL, surname: "Worker dedicated" });
    const a = await shared.seed.addExportJobAsync({ locationId: NORTHSIDE });
    const b = await dedicated.seed.addExportJobAsync({ locationId: CENTRAL });
    const directory = await mkdtemp(join(tmpdir(), "acme-tenant-worker-"));
    const fleet = new DatabaseFleet(["shared", "city"], new TenantCatalog(async () => placements));
    const worker = new ExportWorker(
      router(),
      fixedClock(),
      { ...readSettings({}), exportMaxRunning: 1, exportDirectory: directory },
      fleet,
    );
    try {
      await worker.runUntilIdleAsync();
      const [ours] = await shared.db.select().from(exportJobs).where(eq(exportJobs.id, a.id));
      const [theirs] = await dedicated.db.select().from(exportJobs).where(eq(exportJobs.id, b.id));
      expect(ours?.status).toBe("completed");
      expect(theirs?.status).toBe("completed");
      expect(ours?.rows).toBeGreaterThan(0);
      expect(theirs?.rows).toBeGreaterThan(0);
      expect(dirname(ours!.filePath!)).toBe(join(directory, "shared"));
      expect(dirname(theirs!.filePath!)).toBe(join(directory, "city"));
    } finally {
      await worker.beforeApplicationShutdown();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
