import { localized } from "#i18n/messages";
import { ServiceUnavailableException } from "@nestjs/common";

export interface TenantPlacement {
  dealerId: string;
  profileId: string;
  revision: number;
  state: "ready" | "suspended" | "moving";
}
export const CATALOG_LEASE_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A short, non-renewable snapshot lease. An expired snapshot is never served on network failure. */
export class TenantCatalog {
  private _snapshot: readonly TenantPlacement[] = [];
  private _byDealer = new Map<string, TenantPlacement>();
  private _expires = 0;
  private _loading: Promise<readonly TenantPlacement[]> | null = null;
  private readonly _load: () => Promise<unknown>;
  private readonly _now: () => number;

  public constructor(load: () => Promise<unknown>, now: () => number = () => performance.now()) {
    this._load = load;
    this._now = now;
  }

  public async listAsync(): Promise<readonly TenantPlacement[]> {
    if (this._now() < this._expires) {
      return this._snapshot;
    }
    this._loading ??= this.loadAsync().finally(() => {
      this._loading = null;
    });
    return this._loading;
  }

  public async resolveAsync(dealerId: string): Promise<TenantPlacement> {
    await this.listAsync();
    const placement = this._byDealer.get(dealerId);
    if (!placement || placement.state !== "ready") {
      throw placementUnavailable();
    }
    return placement;
  }

  private async loadAsync(): Promise<readonly TenantPlacement[]> {
    const started = this._now();
    try {
      const data = await this._load();
      if (!Array.isArray(data) || data.length > 100_000) {
        throw placementUnavailable();
      }
      const seen = new Set<string>();
      const snapshot = data.map((value: unknown) => {
        if (typeof value !== "object" || value === null) {
          throw placementUnavailable();
        }
        const row = value as TenantPlacement;
        if (
          !UUID.test(row.dealerId) ||
          !/^[a-z][a-z0-9-]{0,63}$/.test(row.profileId) ||
          !Number.isSafeInteger(row.revision) ||
          row.revision < 1 ||
          !["ready", "moving", "suspended"].includes(row.state) ||
          seen.has(row.dealerId)
        ) {
          throw placementUnavailable();
        }
        seen.add(row.dealerId);
        return Object.freeze({
          dealerId: row.dealerId,
          profileId: row.profileId,
          revision: row.revision,
          state: row.state,
        });
      });
      if (this._now() >= started + CATALOG_LEASE_MS) {
        throw placementUnavailable();
      }
      this._snapshot = Object.freeze(snapshot);
      this._byDealer = new Map(snapshot.map((row) => [row.dealerId, row]));
      this._expires = started + CATALOG_LEASE_MS;
      return this._snapshot;
    } catch {
      // Neither the service key nor a database connection string belongs in an exception/log.
      throw placementUnavailable();
    }
  }
}

export function placementUnavailable(): ServiceUnavailableException {
  return new ServiceUnavailableException(localized("errors.tenantPlacementUnavailable"));
}

export function createTenantCatalog(url: string, key: string): TenantCatalog {
  if (key.length < 32) {
    throw new Error("TENANT_CATALOG_KEY must contain at least 32 characters.");
  }
  return new TenantCatalog(async () => {
    const response = await fetch(new URL("/internal/tenant-placements", url), {
      headers: { "X-Tenant-Catalog-Key": key },
      signal: AbortSignal.timeout(2_000),
      redirect: "error",
    });
    if (!response.ok) {
      throw placementUnavailable();
    }
    return response.json();
  });
}
