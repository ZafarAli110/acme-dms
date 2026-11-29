import { createTestDatabaseAsync } from "#test-setup/postgres/test-database";
import { createTestUnitOfWork } from "#test-setup/postgres/test-unit-of-work";
import { seedKit } from "#test-setup/postgres/seed-kit";
import { TenantCatalog } from "#persistence/tenancy/tenant-catalog";
import { TenantUnitOfWorkFactory } from "#persistence/tenancy/tenant-unit-of-work.factory";
import { DatabaseFleet } from "#persistence/tenancy/database-fleet";
import { describe, expect, it } from "vitest";
import type { IUnitOfWorkFactory } from "#persistence/unit-of-work/unit-of-work.factory.interface";
import { NORTHSIDE } from "#test-setup/postgres/seed-kit";
import { fixedClock } from "#test-setup/time/fixed-clock";
import { useTestDatabase } from "#test-setup/postgres/use-test-database";
import { GetHealthQueryHandler } from "../get-health.query-handler";

const refusedAsync = (): Promise<never> => Promise.reject(new Error("connection refused"));
const neverAsync = (): Promise<never> => new Promise<never>(() => {});

describe("GetHealthQueryHandler", () => {
  const database = useTestDatabase();

  it("reports ok, the service, the product version and a reachable database", async () => {
    await expect(new GetHealthQueryHandler(database.unitOfWorkFactory, fixedClock()).executeAsync()).resolves.toEqual({
      service: "dealership-api",
      status: "ok",
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      databaseReachable: true,
    });
  });

  it("reports degraded when the database does not answer", async () => {
    const unreachable: IUnitOfWorkFactory = {
      readBatchAsync: refusedAsync,
      beginAsync: refusedAsync,
      beginHealthCheckAsync: refusedAsync,
    };

    await expect(new GetHealthQueryHandler(unreachable, fixedClock()).executeAsync()).resolves.toMatchObject({
      status: "degraded",
      databaseReachable: false,
    });
  });

  it("reports degraded when the database takes too long to answer: barely answering is as bad as down", async () => {
    const hanging: IUnitOfWorkFactory = {
      readBatchAsync: neverAsync,
      beginAsync: neverAsync,
      beginHealthCheckAsync: neverAsync,
    };

    await expect(new GetHealthQueryHandler(hanging, fixedClock()).executeAsync()).resolves.toMatchObject({
      status: "degraded",
      databaseReachable: false,
    });
  }, 10_000);

  // ACME-121: on a busy morning every request connection can be taken; the check asks only its own connection.
  it("asks only the health check's own connection, never the request connections, which may all be busy", async () => {
    const busyRequests: IUnitOfWorkFactory = {
      readBatchAsync: neverAsync,
      beginAsync: neverAsync,
      beginHealthCheckAsync: () => database.unitOfWorkFactory.beginHealthCheckAsync(),
    };

    await expect(new GetHealthQueryHandler(busyRequests, fixedClock()).executeAsync()).resolves.toMatchObject({
      status: "ok",
      databaseReachable: true,
    });
  });

  it("uses a schema-free control store, monitors dedicated exports and isolates a dealer outage", async () => {
    await using control = await createTestDatabaseAsync({ empty: true });
    await using dedicated = await createTestDatabaseAsync();
    await using controlWork = createTestUnitOfWork(control);
    await using dealerWork = createTestUnitOfWork(dedicated);
    const dealerId = "10000000-0000-0000-0000-000000000001";
    const catalog = new TenantCatalog(async () => [{ dealerId, profileId: "northwind", state: "ready", revision: 1 }]);
    const bindings = new Map([["northwind", dealerId]]);
    const factories = new Map<string, IUnitOfWorkFactory>([
      ["shared", controlWork.factory],
      ["northwind", dealerWork.factory],
    ]);
    const router = new TenantUnitOfWorkFactory(catalog, factories, null, bindings);
    const fleet = new DatabaseFleet(["northwind"], catalog);
    const health = new GetHealthQueryHandler(router, fixedClock(Temporal.Instant.from("2026-10-01T00:00:00Z")), fleet);
    await expect(health.executeAsync()).resolves.toMatchObject({ status: "ok", databaseReachable: true });
    await seedKit(dedicated.db).addExportJobAsync({ locationId: NORTHSIDE });
    await expect(health.executeAsync()).resolves.toMatchObject({ status: "degraded", databaseReachable: true });
    factories.set("northwind", {
      readBatchAsync: refusedAsync,
      beginAsync: refusedAsync,
      beginHealthCheckAsync: refusedAsync,
    });
    await expect(health.executeAsync()).resolves.toMatchObject({ status: "ok", databaseReachable: true });
  });

  // Last: the export it queues stays in this file's database.
  it("reports degraded when an export has waited minutes for the worker: background work has stopped", async () => {
    await database.seed.addExportJobAsync({ locationId: NORTHSIDE, createdAt: Temporal.Now.instant() });
    // Started before the seed's time, so an export queued then counts as queued while it ran.
    const health = new GetHealthQueryHandler(
      database.unitOfWorkFactory,
      fixedClock(Temporal.Instant.from("2026-11-01T00:00:00Z")),
    );
    await expect(health.executeAsync()).resolves.toMatchObject({ status: "ok" });

    // Queued days ago (the seed's time) and never taken: no worker is running.
    await database.seed.addExportJobAsync({ locationId: NORTHSIDE });

    await expect(health.executeAsync()).resolves.toMatchObject({ status: "degraded", databaseReachable: true });
    // An instance that started after it does not count it: that export is the sweep's to fail, not a reason to stay red.
    const startedLater = new GetHealthQueryHandler(database.unitOfWorkFactory, fixedClock(Temporal.Now.instant()));
    await expect(startedLater.executeAsync()).resolves.toMatchObject({ status: "ok" });
  });
});
