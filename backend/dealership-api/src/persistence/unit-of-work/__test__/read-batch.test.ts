import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runWithDataScope, setDataScope, type DataScope } from "#request-scope/data-scope";
import { customers } from "#persistence/schema/customers";
import { createTestDatabaseAsync, type TestDatabase } from "#test-setup/postgres/test-database";
import { seedKit } from "#test-setup/postgres/seed-kit";
import { AT_CENTRAL, AT_NORTHSIDE, AT_RIVERSIDE } from "#test-setup/users/test-users";
import { createDatabasePools, type DatabasePools } from "../database-pool";
import { DatabaseBusyError } from "../database-busy.error";
import { ReadBatchPool } from "../read-batch";
import { UnitOfWorkFactory } from "../unit-of-work.factory";

function scopedAsync<T>(user: DataScope, run: () => Promise<T>, signal = new AbortController().signal) {
  return runWithDataScope(
    () => {
      setDataScope({ dealerId: user.dealerId, locationId: user.locationId, userId: user.userId });
      return run();
    },
    { saves: false, signal, connectBy: null, committed: false, idempotency: null },
  );
}

const readAsync = (driver: UnitOfWorkFactory) => driver.readBatchAsync((db) => [db.select().from(customers)] as const);

describe("native read batches in the service", () => {
  let database: TestDatabase;
  let pools: DatabasePools;
  let controlPools: DatabasePools;
  let control: UnitOfWorkFactory;
  let single: ReadBatchPool;
  let factory: UnitOfWorkFactory;

  beforeAll(async () => {
    database = await createTestDatabaseAsync();
    pools = createDatabasePools(database.connectionString, {
      maxConnections: 12,
      saveConnections: 4,
      connectionTimeoutMs: 1000,
      statementTimeoutMs: 2000,
      nativeReadBatches: true,
      listWaitMs: 100,
    });
    factory = new UnitOfWorkFactory(pools);
    controlPools = createDatabasePools(database.connectionString, {
      maxConnections: 12,
      saveConnections: 4,
      connectionTimeoutMs: 1000,
      statementTimeoutMs: 2000,
      compareReadBatches: true,
      listWaitMs: 100,
    });
    control = new UnitOfWorkFactory(controlPools, { listMs: 100, saveMs: 100, backgroundMs: 1000 });
    single = new ReadBatchPool(database.connectionString, 1, 100, null);
    const seed = seedKit(database.db);
    await seed.addCustomerAsync({ surname: "Visible", locationId: AT_NORTHSIDE.locationId! });
    await seed.addCustomerAsync({ surname: "Deleted", locationId: AT_NORTHSIDE.locationId!, deleted: true });
    await seed.addCustomerAsync({ surname: "Elsewhere", locationId: AT_RIVERSIDE.locationId! });
    await seed.addCustomerAsync({
      surname: "Other dealer",
      dealerId: AT_CENTRAL.dealerId,
      locationId: AT_CENTRAL.locationId!,
    });
    await database.db.execute(sql`create sequence read_batch_write_check`);
    await database.db.execute(sql`grant usage on sequence read_batch_write_check to dealership_api_user`);
    await database.db.execute(sql`update customers set created_at = '2026-11-28T12:34:56.123456Z'`);
  });

  afterAll(async () => {
    await single.end();
    await Promise.all(Object.values(pools).map((pool) => pool.end()));
    await Promise.all(Object.values(controlPools).map((pool) => pool.end()));
    await database[Symbol.asyncDispose]();
  });

  it("preserves the connection budget, reserving saves and controls", () => {
    expect(pools.lists.options.max).toBe(6);
    expect(pools.saves.options.max).toBe(4);
    expect(pools.health.options.max).toBe(1);
    expect(pools.cancels.options.max).toBe(1);
    expect(controlPools.lists.options.max).toBe(6);
    expect(controlPools.comparisonReads!.options.max).toBe(2);
    expect(controlPools.saves.options.max).toBe(4);
  });

  it("matches pg including microseconds, scope and deleted rows", async () => {
    for (const user of [AT_NORTHSIDE, AT_RIVERSIDE, AT_CENTRAL]) {
      const before = await scopedAsync(user, () => readAsync(control));
      const after = await scopedAsync(user, () => readAsync(factory));
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
      expect(after[0]).toHaveLength(1);
      expect(after[0][0]!.createdAt.toString()).toBe("2026-11-28T12:34:56.123456Z");
    }
  });

  it("routes control detail reads independently of a full legacy pool", async () => {
    const held = await Promise.all(Array.from({ length: 6 }, () => controlPools.lists.connect()));
    try {
      await expect(scopedAsync(AT_NORTHSIDE, () => readAsync(control))).resolves.toHaveLength(1);
    } finally {
      for (const client of held) client.release();
    }
  });

  it("applies backpressure on the dedicated pg control pool and returns late leases unused", async () => {
    const held = await Promise.all(Array.from({ length: 2 }, () => controlPools.comparisonReads!.connect()));
    try {
      await expect(scopedAsync(AT_NORTHSIDE, () => readAsync(control))).rejects.toBeInstanceOf(DatabaseBusyError);
    } finally {
      for (const client of held) client.release();
    }
    await expect(scopedAsync(AT_NORTHSIDE, () => readAsync(control))).resolves.toHaveLength(1);
  });

  it("keeps concurrent scopes isolated and an unscoped pooled read fails closed", async () => {
    const users = [AT_NORTHSIDE, AT_RIVERSIDE, AT_CENTRAL];
    await Promise.all(
      Array.from({ length: 24 }, async (_, i) => {
        const user = users[i % 3]!;
        const [rows] = await scopedAsync(user, () =>
          factory.readBatchAsync((db) => [db.select().from(customers)] as const),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ dealerId: user.dealerId, locationId: user.locationId });
      }),
    );
    const [empty] = await runWithDataScope(() =>
      factory.readBatchAsync((db) => [db.select().from(customers)] as const),
    );
    expect(empty).toEqual([]);
  });

  it("rejects writes in a read batch and returns a usable clean connection after an error", async () => {
    await expect(
      scopedAsync(AT_NORTHSIDE, () =>
        single.readAsync(
          (db) => [db.select({ n: sql`nextval('read_batch_write_check')` }).from(sql`(select 1) x`)] as const,
        ),
      ),
    ).rejects.toMatchObject({ cause: { code: "25006" } });
    const [rows] = await scopedAsync(AT_NORTHSIDE, () =>
      single.readAsync((db) => [db.select().from(customers)] as const),
    );
    expect(rows).toHaveLength(1);
  });

  it("cancels a running batch and never cancels the next borrower's query", async () => {
    const abort = new AbortController();
    const running = scopedAsync(
      AT_NORTHSIDE,
      () => single.readAsync((db) => [db.select({ n: sql`pg_sleep(5)` }).from(sql`(select 1) x`)] as const),
      abort.signal,
    );
    const timer = setTimeout(() => abort.abort(), 40);
    const started = performance.now();
    try {
      await expect(running).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(1500);
      for (let i = 0; i < 5; i++) {
        const [rows] = await scopedAsync(AT_NORTHSIDE, () =>
          single.readAsync((db) => [db.select({ n: sql<number>`1` }).from(sql`(select 1) x`)] as const),
        );
        expect(rows).toEqual([{ n: 1 }]);
      }
    } finally {
      clearTimeout(timer);
    }
  });

  it("answers busy on exhaustion, abandons a cancelled queue entry and releases late leases", async () => {
    const held = await single.acquire();
    try {
      await expect(
        scopedAsync(AT_NORTHSIDE, () => single.readAsync((db) => [db.select().from(customers)] as const)),
      ).rejects.toBeInstanceOf(DatabaseBusyError);
      const abort = new AbortController();
      const waiting = scopedAsync(
        AT_NORTHSIDE,
        () => single.readAsync((db) => [db.select().from(customers)] as const),
        abort.signal,
      );
      abort.abort();
      await expect(waiting).rejects.toThrow();
    } finally {
      single.release(held);
    }
    await expect(
      scopedAsync(AT_NORTHSIDE, () => single.readAsync((db) => [db.select().from(customers)] as const)),
    ).resolves.toHaveLength(1);
  });
});
