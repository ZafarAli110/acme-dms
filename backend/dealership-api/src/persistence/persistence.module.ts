import { Module } from "@nestjs/common";
import { TENANT_ACCESS, type ITenantAccess } from "#request-scope/tenant-access.interface";
import { requireSetting, SETTINGS, type Settings } from "#settings/settings";
import { openDeploymentDatabaseAsync } from "./migrations/deployment-database";
import { toPostgresUrl } from "./unit-of-work/connection-string";
import { createDatabasePool } from "./unit-of-work/database-pool";
import { UnitOfWorkFactory } from "./unit-of-work/unit-of-work.factory";
import { UNIT_OF_WORK_FACTORY } from "./unit-of-work/unit-of-work.factory.interface";
import { createTenantCatalog, placementUnavailable } from "./tenancy/tenant-catalog";
import { DATABASE_FLEET, DatabaseFleet } from "./tenancy/database-fleet";
import { DatabaseRegistry } from "./tenancy/database-registry";
import { TenantUnitOfWorkFactory } from "./tenancy/tenant-unit-of-work.factory";
import { boundDealerAsync } from "./tenancy/dedicated-database";
import { allocateDealerConnections } from "./tenancy/database-budgets";
const ROUTING = Symbol("TenantDatabaseRouting");

export class TenantDatabaseRouting {
  public readonly factory: TenantUnitOfWorkFactory;
  public readonly fleet: DatabaseFleet;
  public readonly tenantAccess: ITenantAccess;
  private readonly _registry: DatabaseRegistry;

  public constructor(settings: Settings, bindings: ReadonlyMap<string, string>) {
    const profiles: Readonly<Record<string, string>> = {
      shared: requireSetting(settings.dealershipDatabase, "ConnectionStrings__dealership"),
      ...settings.tenantDatabaseProfiles,
    };
    // This workshop version has one pool per store, without final's extra driver/control pools.
    // Reserve one shared health connection and retain the branch's original total connection limit.
    const budgets = allocateDealerConnections(
      [...bindings.keys()],
      settings.databaseMaxConnections - 1,
      settings.tenantDatabaseWeights,
    );
    const catalog = createTenantCatalog(
      requireSetting(settings.identityApiUrl, "services__identity-api__http__0"),
      requireSetting(settings.tenantCatalogKey, "TENANT_CATALOG_KEY"),
    );
    const ids = Object.keys(profiles);
    const configured = new Set(ids);
    this._registry = new DatabaseRegistry(configured, budgets.slots + 1, (profile) => {
      const pool = createDatabasePool(toPostgresUrl(profiles[profile]!), {
        maxConnections: profile === "shared" ? 1 : budgets.business.get(profile)!,
        connectionTimeoutMs: settings.databaseConnectionTimeoutMs,
        statementTimeoutMs: settings.databaseStatementTimeoutMs,
      });
      return { factory: new UnitOfWorkFactory(pool), closeAsync: () => pool.end() };
    });
    this.tenantAccess = {
      resolveAsync: async (dealerId) => {
        const placement = await catalog.resolveAsync(dealerId);
        if (!configured.has(placement.profileId) || bindings.get(placement.profileId) !== dealerId) {
          throw placementUnavailable();
        }
        return placement;
      },
    };
    this.factory = new TenantUnitOfWorkFactory(catalog, this._registry, bindings);
    this.fleet = new DatabaseFleet(Object.keys(settings.tenantDatabaseProfiles), catalog);
  }

  public async onApplicationShutdown(): Promise<void> {
    await this._registry.closeAsync();
  }
}

async function createRoutingAsync(settings: Settings): Promise<TenantDatabaseRouting> {
  // The deployment job applies every tenant schema before APIs/workers. Verify immutable ownership at startup;
  // credentials or catalog misconfiguration must never turn a dedicated store into a shared store.
  const bindings = new Map<string, string>();
  const owners = new Set<string>();
  const physical = new Set<string>();
  for (const [profile, connectionString] of Object.entries(settings.tenantDatabaseProfiles)) {
    const url = new URL(toPostgresUrl(connectionString));
    const address = `${url.hostname}:${url.port || "5432"}${url.pathname}`;
    if (physical.has(address)) {
      throw new Error("Dedicated database profiles cannot share a database.");
    }
    physical.add(address);
    await using database = await openDeploymentDatabaseAsync(url.toString());
    const client = database.client;
    {
      const dealerId = await boundDealerAsync(client);
      if (!dealerId || owners.has(dealerId)) {
        throw new Error("Every dedicated database needs a distinct dealer binding.");
      }
      owners.add(dealerId);
      bindings.set(profile, dealerId);
    }
  }
  const routing = new TenantDatabaseRouting(settings, bindings);
  // Reserve shared before any other profile; health checks never need to evict an active customer's pool.
  await using _health = await routing.factory.beginHealthCheckAsync();
  return routing;
}

@Module({
  providers: [
    { provide: ROUTING, useFactory: createRoutingAsync, inject: [SETTINGS] },
    { provide: TENANT_ACCESS, useFactory: (routing: TenantDatabaseRouting) => routing.tenantAccess, inject: [ROUTING] },
    {
      provide: UNIT_OF_WORK_FACTORY,
      useFactory: (routing: TenantDatabaseRouting) => routing.factory,
      inject: [ROUTING],
    },
    { provide: DATABASE_FLEET, useFactory: (routing: TenantDatabaseRouting) => routing.fleet, inject: [ROUTING] },
  ],
  exports: [UNIT_OF_WORK_FACTORY, DATABASE_FLEET, TENANT_ACCESS],
})
export class PersistenceModule {}
