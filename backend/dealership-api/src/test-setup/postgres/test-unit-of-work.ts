import type { IUnitOfWorkFactory } from "#persistence/unit-of-work/unit-of-work.factory.interface";
import { createDatabasePool, createDatabasePools } from "#persistence/unit-of-work/database-pool";
import { UnitOfWorkFactory } from "#persistence/unit-of-work/unit-of-work.factory";
import type { TestDatabase } from "./test-database";

/** The service's own unit of work factory, on a test database: what handler tests construct handlers with. */
export interface TestUnitOfWork extends AsyncDisposable {
  factory: IUnitOfWorkFactory;
}

/** Exercises workflows that must release one transaction before opening another. */
export function createSingleConnectionTestUnitOfWork(database: TestDatabase): TestUnitOfWork {
  const pool = createDatabasePool(database.connectionString, {
    maxConnections: 1,
    connectionTimeoutMs: 200,
    statementTimeoutMs: null,
  });
  return {
    factory: new UnitOfWorkFactory(pool),
    async [Symbol.asyncDispose]() {
      await pool.end();
    },
  };
}

export function createTestUnitOfWork(database: TestDatabase): TestUnitOfWork {
  const pools = createDatabasePools(database.connectionString, {
    maxConnections: 10,
    saveConnections: 4,
    connectionTimeoutMs: 10_000,
    statementTimeoutMs: null,
    nativeReadBatches: true,
  });
  return {
    factory: new UnitOfWorkFactory(pools),
    async [Symbol.asyncDispose]() {
      await Promise.all(Object.values(pools).map((pool) => pool.end()));
    },
  };
}
