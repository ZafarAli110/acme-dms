import { Logger } from "@nestjs/common";
import type { TenantCatalog } from "./tenant-catalog";
import { runForDatabaseAsync } from "#request-scope/tenant-execution";

export const DATABASE_FLEET = Symbol("DatabaseFleet");

/** Configured databases, visited once each, irrespective of how many dealers share them. */
export class DatabaseFleet {
  private _next = 0;
  private readonly _logger = new Logger(DatabaseFleet.name);
  public readonly profileIds: readonly string[];
  public readonly catalog: TenantCatalog;

  public constructor(profileIds: readonly string[], catalog: TenantCatalog) {
    this.profileIds = profileIds;
    this.catalog = catalog;
  }

  /** Rotate the first profile so a permanently busy database cannot starve the others of worker slots. */
  public async visitAsync<T>(run: () => Promise<T>): Promise<T[]> {
    const start = this._next++ % this.profileIds.length;
    const results: T[] = [];
    for (let offset = 0; offset < this.profileIds.length; offset++) {
      const profile = this.profileIds[(start + offset) % this.profileIds.length]!;
      try {
        results.push(await runForDatabaseAsync(profile, run));
      } catch {
        this._logger.warn(`Database maintenance unavailable for profile ${profile}.`);
      }
    }
    return results;
  }
}

/** Single-database test factories retain their explicit local database; production always supplies the fleet. */
export async function visitDatabasesAsync<T>(fleet: DatabaseFleet | null = null, run: () => Promise<T>): Promise<T[]> {
  return fleet ? fleet.visitAsync(run) : [await run()];
}
