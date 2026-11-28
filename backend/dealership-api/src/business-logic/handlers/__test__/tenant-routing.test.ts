import type { FactoryLease } from "#persistence/tenancy/database-registry";
import { GetCustomerListQueryHandler } from "#business-logic/handlers/customers/get-list/get-customer-list.query-handler";
import { DatabaseRegistry } from "#persistence/tenancy/database-registry";
import { runWithDataScope, setDataScope } from "#request-scope/data-scope";
import { randomUUID } from "node:crypto";
import { IdempotencyRecords } from "#business-logic/idempotency/idempotency-records";
import { MarkPartPhotoReadyCommandHandler } from "#business-logic/handlers/parts/mark-photo-ready/mark-part-photo-ready.command-handler";
import { earlyDocumentOutcomes } from "#persistence/schema/early-document-outcomes";
import { processedMessages } from "#persistence/schema/processed-messages";
import { idempotencyRecords } from "#persistence/schema/idempotency-records";
import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { TenantCatalog, CATALOG_LEASE_MS } from "#persistence/tenancy/tenant-catalog";
import { TenantUnitOfWorkFactory } from "#persistence/tenancy/tenant-unit-of-work.factory";
import { DatabaseFleet } from "#persistence/tenancy/database-fleet";
import { runForDatabaseAsync, runForTenantAsync } from "#request-scope/tenant-execution";
import { inRequest } from "#test-setup/postgres/as-request";
import { AT_NORTHSIDE, AT_CENTRAL } from "#test-setup/users/test-users";
import { useTestDatabase } from "#test-setup/postgres/use-test-database";
import { CENTRAL, NORTHSIDE } from "#test-setup/postgres/seed-kit";
import { GetCustomerQueryHandler } from "#business-logic/handlers/customers/get/get-customer.query-handler";
import { fixedClock } from "#test-setup/time/fixed-clock";
import { readSettings } from "#settings/settings";
import { ExportWorker } from "#business-logic/exports/export-worker";
import { ExportQueue } from "#business-logic/exports/export-queue";
import { signedDownloadPath, isValidDownloadLink } from "#business-logic/exports/download-link";
import { exportJobs } from "#persistence/schema/export-jobs";

const row = (dealerId: string, profileId = "shared", state = "ready", revision = 1) => ({
  dealerId,
  profileId,
  state,
  revision,
});

describe("catalog leases and failure isolation", () => {
  it("coalesces concurrent loads, caches per dealer, and refuses expired data on outage", async () => {
    let now = 0;
    const load = vi.fn().mockResolvedValue([row(AT_NORTHSIDE.dealerId), row(AT_CENTRAL.dealerId, "city")]);
    const catalog = new TenantCatalog(load, () => now);
    await Promise.all([catalog.resolveAsync(AT_NORTHSIDE.dealerId), catalog.resolveAsync(AT_CENTRAL.dealerId)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect((await catalog.resolveAsync(AT_CENTRAL.dealerId)).profileId).toBe("city");
    now = CATALOG_LEASE_MS;
    load.mockRejectedValue(new Error("secret connection string"));
    await expect(catalog.resolveAsync(AT_NORTHSIDE.dealerId)).rejects.toThrow("temporarily unavailable");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("rejects missing, suspended, moving, malformed and duplicate placements", async () => {
    for (const data of [
      [],
      [row(AT_NORTHSIDE.dealerId, "shared", "suspended")],
      [row(AT_NORTHSIDE.dealerId, "shared", "moving")],
      [row(AT_NORTHSIDE.dealerId, "bad/profile")],
      [row(AT_NORTHSIDE.dealerId), row(AT_NORTHSIDE.dealerId)],
    ]) {
      await expect(new TenantCatalog(async () => data).resolveAsync(AT_NORTHSIDE.dealerId)).rejects.toThrow(
        "temporarily unavailable",
      );
    }
  });

  it("binds signed downloads to their tenant as well as job and expiry", () => {
    const key = "test-key-012345678901234567890123456789";
    const link = new URL(signedDownloadPath(key, "job", 2000, AT_CENTRAL.dealerId), "http://test/");
    const signature = link.searchParams.get("signature")!;
    expect(isValidDownloadLink(key, "job", "2000", signature, 1000, AT_CENTRAL.dealerId)).toBe(true);
    expect(isValidDownloadLink(key, "job", "2000", signature, 1000, AT_NORTHSIDE.dealerId)).toBe(false);
  });
});

describe("real business operations routed across two Postgres databases", () => {
  const shared = useTestDatabase();
  const city = useTestDatabase();
  const catalog = () => new TenantCatalog(async () => [row(AT_NORTHSIDE.dealerId), row(AT_CENTRAL.dealerId, "city")]);
  const router = (placements = catalog()) =>
    new TenantUnitOfWorkFactory(
      placements,
      new Map([
        ["shared", shared.unitOfWorkFactory],
        ["city", city.unitOfWorkFactory],
      ]),
    );

  it("reads and batches on the selected database while preserving RLS and location policies", async () => {
    const ours = await shared.seed.addCustomerAsync({ locationId: NORTHSIDE, surname: "SharedNorthwind" });
    const theirs = await city.seed.addCustomerAsync({ locationId: CENTRAL, surname: "DedicatedCity" });
    const factory = router();
    const handler = new GetCustomerQueryHandler(factory);
    expect((await shared.asRequest(handler).executeAsync(AT_NORTHSIDE, ours.id)).surname).toBe("SharedNorthwind");
    expect((await city.asRequest(handler).executeAsync(AT_CENTRAL, theirs.id)).surname).toBe("DedicatedCity");
    await expect(shared.asRequest(handler).executeAsync(AT_NORTHSIDE, theirs.id)).rejects.toThrow();
    await expect(city.asRequest(handler).executeAsync(AT_CENTRAL, ours.id)).rejects.toThrow();
    const { customers } = await import("#persistence/schema/customers");
    const [rows] = await inRequest(AT_CENTRAL, () =>
      factory.readBatchAsync((db) => [db.select().from(customers)] as const),
    );
    expect(rows.map((customer) => customer.surname)).toContain("DedicatedCity");
    expect(rows.map((customer) => customer.surname)).not.toContain("SharedNorthwind");
    const search = new GetCustomerListQueryHandler(factory, readSettings({}));
    const page = await city
      .asRequest(search)
      .executeAsync(AT_CENTRAL, { page: 1, pageSize: 25, search: "DedicatedCity" });
    expect(page.items.map((customer) => customer.id)).toContain(theirs.id);
    expect(page.items.map((customer) => customer.id)).not.toContain(ours.id);
  });

  it("fails closed without a tenant, on unknown profiles, and on source-database mismatch", async () => {
    const factory = router();
    await expect(factory.beginAsync()).rejects.toThrow("temporarily unavailable");
    await expect(
      runForDatabaseAsync("shared", () => runForTenantAsync(AT_CENTRAL.dealerId, () => factory.beginAsync())),
    ).rejects.toThrow("temporarily unavailable");
    const unknown = router(new TenantCatalog(async () => [row(AT_CENTRAL.dealerId, "unknown")]));
    await expect(inRequest(AT_CENTRAL, () => unknown.beginAsync())).rejects.toThrow("temporarily unavailable");
    await using health = await factory.beginHealthCheckAsync();
    expect(await health.db.execute(sql`select 1 as healthy`)).toBeDefined();
  });

  it("refuses a placement revision change within a request rather than mixing databases", async () => {
    let now = 0;
    let revision = 1;
    const factory = router(
      new TenantCatalog(
        async () => [row(AT_NORTHSIDE.dealerId, "shared", "ready", revision)],
        () => now,
      ),
    );
    await inRequest(AT_NORTHSIDE, async () => {
      {
        await using _work = await factory.beginAsync({ readOnly: true });
      }
      now += CATALOG_LEASE_MS;
      revision++;
      await expect(factory.beginAsync()).rejects.toThrow("temporarily unavailable");
    });
  });

  it("holds registry leases until transactions dispose, evicts only idle profiles, and pins shared health", async () => {
    const closed: string[] = [];
    const opened: string[] = [];
    const registry = new DatabaseRegistry(new Set(["shared", "city", "other"]), 2, (profile) => {
      opened.push(profile);
      return {
        factory: profile === "shared" ? shared.unitOfWorkFactory : city.unitOfWorkFactory,
        closeAsync: async () => {
          closed.push(profile);
        },
      };
    });
    const factory = new TenantUnitOfWorkFactory(catalog(), registry);
    {
      await using _health = await factory.beginHealthCheckAsync();
    }
    {
      await using _work = await runForDatabaseAsync("city", () => factory.beginAsync());
      await expect(runForDatabaseAsync("other", () => factory.beginAsync())).rejects.toThrow("temporarily unavailable");
      expect(closed).toEqual([]);
    }
    {
      await using _next = await runForDatabaseAsync("other", () => factory.beginAsync());
    }
    expect(closed).toEqual(["city"]);
    expect(opened).toEqual(["shared", "city", "other"]);
    {
      await using _health = await factory.beginHealthCheckAsync();
    }
    expect(opened.filter((id) => id === "shared")).toHaveLength(1);
    await registry.closeAsync();
  });

  it("keeps shared health available while an idle dedicated pool is still closing", async () => {
    let allowClose: () => void = () => undefined;
    let closingStarted: () => void = () => undefined;
    const closing = new Promise<void>((resolve) => {
      closingStarted = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      allowClose = resolve;
    });
    const registry = new DatabaseRegistry(new Set(["shared", "city", "other"]), 2, (profile) => ({
      factory: shared.unitOfWorkFactory,
      closeAsync: async () => {
        if (profile === "city") {
          closingStarted();
          await closed;
        }
      },
    }));
    (await registry.acquireAsync("shared")).release();
    (await registry.acquireAsync("city")).release();
    const replacing = registry.acquireAsync("other");
    await closing;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const lease = await Promise.race([
        registry.acquireAsync("shared"),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Shared health queued behind a client")), 500);
        }),
      ]);
      lease.release();
    } finally {
      clearTimeout(timer);
      allowClose();
      (await replacing).release();
    }
    await registry.closeAsync();
  });

  it("returns busy within the request budget and releases a late registry lease unused", async () => {
    let finish: (lease: FactoryLease) => void = () => undefined;
    const pending = new Promise<FactoryLease>((resolve) => {
      finish = resolve;
    });
    const release = vi.fn();
    const beginning = vi.spyOn(shared.unitOfWorkFactory, "beginAsync");
    const factory = new TenantUnitOfWorkFactory(
      catalog(),
      { acquireAsync: () => pending },
      { listMs: 10, saveMs: 10, backgroundMs: 1000 },
    );
    try {
      await expect(
        runWithDataScope(
          async () => {
            setDataScope({ dealerId: AT_NORTHSIDE.dealerId, locationId: NORTHSIDE, userId: AT_NORTHSIDE.userId });
            await using _work = await factory.beginAsync({ readOnly: true });
          },
          { saves: false, signal: new AbortController().signal, connectBy: null, committed: false, idempotency: null },
        ),
      ).rejects.toThrow("No database connection");
      finish({ factory: shared.unitOfWorkFactory, release });
      await pending;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(release).toHaveBeenCalledTimes(1);
      expect(beginning).not.toHaveBeenCalled();
    } finally {
      beginning.mockRestore();
    }
  });

  it("revalidates a placement lease after a delayed registry checkout", async () => {
    let now = 0;
    let finish: (lease: FactoryLease) => void = () => undefined;
    const pending = new Promise<FactoryLease>((resolve) => {
      finish = resolve;
    });
    let entered: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const placement = new TenantCatalog(
      async () => [row(AT_NORTHSIDE.dealerId, "shared", now === 0 ? "ready" : "moving")],
      () => now,
    );
    const factory = new TenantUnitOfWorkFactory(placement, {
      acquireAsync: () => {
        entered();
        return pending;
      },
    });
    const release = vi.fn();
    const running = inRequest(AT_NORTHSIDE, async () => {
      await using _work = await factory.beginAsync();
    });
    await waiting;
    now = CATALOG_LEASE_MS;
    finish({ factory: shared.unitOfWorkFactory, release });
    await expect(running).rejects.toThrow("temporarily unavailable");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("never lends partially closed pools after a failed eviction", async () => {
    const registry = new DatabaseRegistry(new Set(["shared", "city", "other"]), 2, (profile) => ({
      factory: shared.unitOfWorkFactory,
      closeAsync: async () => {
        if (profile === "city") throw new Error("close failed");
      },
    }));
    const sharedLease = await registry.acquireAsync("shared");
    sharedLease.release();
    const cityLease = await registry.acquireAsync("city");
    cityLease.release();
    await expect(registry.acquireAsync("other")).rejects.toThrow();
    await expect(registry.acquireAsync("city")).rejects.toThrow("temporarily unavailable");
    const healthy = await registry.acquireAsync("shared");
    healthy.release();
  });

  it("cancels a request on the selected server and releases its transaction and registry lease", async () => {
    const controller = new AbortController();
    const factory = router();
    const started = performance.now();
    const running = runWithDataScope(
      async () => {
        setDataScope({ dealerId: AT_CENTRAL.dealerId, locationId: AT_CENTRAL.locationId, userId: AT_CENTRAL.userId });
        await using work = await factory.beginAsync({ readOnly: true });
        await work.db.execute(sql`select pg_sleep(30)`);
      },
      { saves: false, signal: controller.signal, connectBy: null, committed: false, idempotency: null },
    );
    const timer = setTimeout(() => controller.abort(), 200);
    try {
      await expect(running).rejects.toThrow();
    } finally {
      clearTimeout(timer);
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("keeps message inbox/outcomes and idempotency records in the tenant's selected database", async () => {
    const factory = router();
    const handler = new MarkPartPhotoReadyCommandHandler(factory, fixedClock());
    const messageId = randomUUID();
    const documentId = randomUUID();
    const message = {
      messageId,
      type: "document.processed.v1",
      occurredAt: "2026-11-29T00:00:00Z",
      correlationId: null,
      data: { documentId, dealerId: AT_CENTRAL.dealerId, ownerType: "part", ownerId: randomUUID(), variants: [] },
    };
    await runForTenantAsync(AT_CENTRAL.dealerId, () => handler.executeAsync(message));
    await runForTenantAsync(AT_CENTRAL.dealerId, () => handler.executeAsync(message));
    expect((await city.db.select().from(processedMessages)).map((row) => row.messageId)).toContain(messageId);
    expect((await shared.db.select().from(processedMessages)).map((row) => row.messageId)).not.toContain(messageId);
    expect((await city.db.select().from(earlyDocumentOutcomes)).map((row) => row.documentId)).toContain(documentId);
    expect((await shared.db.select().from(earlyDocumentOutcomes)).map((row) => row.documentId)).not.toContain(
      documentId,
    );
    const records = new IdempotencyRecords(factory, fixedClock(), readSettings({}));
    const key = randomUUID();
    for (const user of [AT_CENTRAL, AT_NORTHSIDE]) {
      const result = await inRequest(user, () =>
        records.claimAsync({
          dealerId: user.dealerId,
          userId: user.userId,
          key,
          fingerprint: "same-key",
          resource: null,
        }),
      );
      expect(result.kind).toBe("mine");
    }
    expect((await city.db.select().from(idempotencyRecords)).map((row) => row.dealerId)).toEqual([AT_CENTRAL.dealerId]);
    expect((await shared.db.select().from(idempotencyRecords)).map((row) => row.dealerId)).toEqual([
      AT_NORTHSIDE.dealerId,
    ]);
  });

  it("claims, completes and downloads exports from both databases without losing their source", async () => {
    await shared.db.delete(exportJobs);
    await city.db.delete(exportJobs);
    const first = await shared.seed.addExportJobAsync({ locationId: NORTHSIDE });
    const second = await city.seed.addExportJobAsync({ locationId: CENTRAL });
    const placements = catalog();
    const factory = router(placements);
    const settings = { ...readSettings({}), exportMaxRunning: 1 };
    const worker = new ExportWorker(factory, fixedClock(), settings, new DatabaseFleet(["shared", "city"], placements));
    await worker.runUntilIdleAsync();
    for (const [database, job, user] of [
      [shared, first, AT_NORTHSIDE],
      [city, second, AT_CENTRAL],
    ] as const) {
      const [saved] = await database.db.select().from(exportJobs);
      expect(saved?.status).toBe("completed");
      const queue = new ExportQueue(factory, fixedClock(), settings);
      const dto = await inRequest(user, () => queue.getAsync(user, job.id));
      const link = new URL(dto.downloadPath!, "http://test/");
      const file = await queue.fileForLinkAsync(
        job.id,
        link.searchParams.get("expires")!,
        link.searchParams.get("signature")!,
        link.searchParams.get("tenant")!,
      );
      expect(file.bytes).toBeGreaterThan(0);
      await expect(
        queue.fileForLinkAsync(
          job.id,
          link.searchParams.get("expires")!,
          link.searchParams.get("signature")!,
          user === AT_NORTHSIDE ? AT_CENTRAL.dealerId : AT_NORTHSIDE.dealerId,
        ),
      ).rejects.toThrow();
    }
  });
});
