import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastValueFrom } from "rxjs";
import { ExportJobRunner } from "../../exports/export-job-runner";
import { StartCustomerExportCommandHandler } from "../customers/export/start-customer-export.command-handler";
import { fixedClock } from "#test-setup/time/fixed-clock";
import { readSettings } from "#settings/settings";
import type { IUnitOfWorkFactory } from "#persistence/unit-of-work/unit-of-work.factory.interface";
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
  it("retains each queued export's database after the previous company's request ends", async () => {
    await shared.seed.addCustomerAsync({ locationId: NORTHSIDE, surname: "Queue shared" });
    await dedicated.seed.addCustomerAsync({ locationId: CENTRAL, surname: "Queue dedicated" });
    const routed = router();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const factory: IUnitOfWorkFactory = {
      beginHealthCheckAsync: () => routed.beginHealthCheckAsync(),
      beginAsync: async (options) => {
        if (first) {
          first = false;
          await held;
        }
        return routed.beginAsync(options);
      },
    };
    const directory = await mkdtemp(join(tmpdir(), "acme-tenant-export-"));
    const runner = new ExportJobRunner(factory, fixedClock(), {
      ...readSettings({}),
      exportMaxRunning: 1,
      exportDirectory: directory,
    });
    await runner.onModuleInit();
    try {
      const handler = new StartCustomerExportCommandHandler(runner, fixedClock());
      const request = { columns: [{ field: "name", header: "Name" }] };
      const a = await asUser(AT_NORTHSIDE, async () => {
        setTenantPlacementVersion("shared:1");
        return handler.execute(AT_NORTHSIDE, request, null);
      });
      const b = await asUser(AT_CENTRAL, async () => {
        setTenantPlacementVersion("city:1");
        return handler.execute(AT_CENTRAL, request, null);
      });
      expect(b.status).toBe("queued");
      const completed = [
        lastValueFrom(runner.progress(AT_NORTHSIDE, a.id)),
        lastValueFrom(runner.progress(AT_CENTRAL, b.id)),
      ];
      release();
      for (const job of await Promise.all(completed)) {
        expect(job.status).toBe("completed");
        expect(job.rows).toBeGreaterThan(0);
      }
    } finally {
      release();
      runner.onModuleDestroy();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
