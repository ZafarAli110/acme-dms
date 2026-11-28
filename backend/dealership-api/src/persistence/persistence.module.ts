import { resolve } from "node:path";
import { Module } from "@nestjs/common";
import { TENANT_ACCESS, type ITenantAccess } from "#request-scope/tenant-access.interface";
import { requireSetting, SETTINGS, type Settings } from "#settings/settings";
import { migrateDatabaseAsync } from "./migrations/migrate-database";
import { toPostgresUrl } from "./unit-of-work/connection-string";
import { createDatabasePool } from "./unit-of-work/database-pool";
import { UnitOfWorkFactory } from "./unit-of-work/unit-of-work.factory";
import { UNIT_OF_WORK_FACTORY } from "./unit-of-work/unit-of-work.factory.interface";
import { createTenantCatalog, placementUnavailable } from "./tenancy/tenant-catalog";
import { DATABASE_FLEET, DatabaseFleet } from "./tenancy/database-fleet";
import { DatabaseRegistry } from "./tenancy/database-registry";
import { TenantUnitOfWorkFactory } from "./tenancy/tenant-unit-of-work.factory";
const ROUTING = Symbol("TenantDatabaseRouting");
const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "migrations");
export class TenantDatabaseRouting {
  public readonly factory: TenantUnitOfWorkFactory;
  public readonly fleet: DatabaseFleet;
  public readonly tenantAccess: ITenantAccess;
  private readonly _registry: DatabaseRegistry;
  public constructor(settings: Settings) {
    const profiles: Readonly<Record<string, string>> = {
      shared: requireSetting(settings.dealershipDatabase, "ConnectionStrings__dealership"),
      ...settings.tenantDatabaseProfiles,
    };
    const ids = Object.keys(profiles);
    const slots = ids.length === 1 ? 1 : Math.min(ids.length, 3, Math.floor(settings.databaseMaxConnections / 2));
    const catalog = createTenantCatalog(
      requireSetting(settings.identityApiUrl, "services__identity-api__http__0"),
      requireSetting(settings.tenantCatalogKey, "TENANT_CATALOG_KEY"),
    );
    const configured = new Set(ids);
    this._registry = new DatabaseRegistry(configured, slots, (profile) => {
      const pool = createDatabasePool(toPostgresUrl(profiles[profile]!), {
        maxConnections: Math.floor(settings.databaseMaxConnections / slots),
        connectionTimeoutMs: settings.databaseConnectionTimeoutMs,
        statementTimeoutMs: settings.databaseStatementTimeoutMs,
      });
      return { factory: new UnitOfWorkFactory(pool), closeAsync: () => pool.end() };
    });
    this.tenantAccess = {
      resolveAsync: async (dealerId) => {
        const placement = await catalog.resolveAsync(dealerId);
        if (!configured.has(placement.profileId)) throw placementUnavailable();
        return placement;
      },
    };
    this.factory = new TenantUnitOfWorkFactory(catalog, this._registry);
    this.fleet = new DatabaseFleet(ids, catalog);
  }
  public async onApplicationShutdown(): Promise<void> {
    await this._registry.closeAsync();
  }
}
async function createRoutingAsync(settings: Settings): Promise<TenantDatabaseRouting> {
  await migrateDatabaseAsync(
    toPostgresUrl(requireSetting(settings.dealershipDatabase, "ConnectionStrings__dealership")),
    MIGRATIONS_FOLDER,
  );
  const routing = new TenantDatabaseRouting(settings);
  await using _health = await routing.factory.beginHealthCheckAsync();
  return routing;
}
@Module({
  providers: [
    { provide: ROUTING, useFactory: createRoutingAsync, inject: [SETTINGS] },
    {
      provide: UNIT_OF_WORK_FACTORY,
      useFactory: (routing: TenantDatabaseRouting) => routing.factory,
      inject: [ROUTING],
    },
    { provide: TENANT_ACCESS, useFactory: (routing: TenantDatabaseRouting) => routing.tenantAccess, inject: [ROUTING] },
    { provide: DATABASE_FLEET, useFactory: (routing: TenantDatabaseRouting) => routing.fleet, inject: [ROUTING] },
  ],
  exports: [UNIT_OF_WORK_FACTORY, TENANT_ACCESS, DATABASE_FLEET],
})
export class PersistenceModule {}
