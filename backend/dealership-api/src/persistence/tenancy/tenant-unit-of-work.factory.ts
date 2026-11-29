import { currentDataScope, currentRequest, isInRequest } from "#request-scope/data-scope";
import { currentTenantExecution } from "#request-scope/tenant-execution";
import type { IUnitOfWorkFactory } from "../unit-of-work/unit-of-work.factory.interface";
import type { UnitOfWork } from "../unit-of-work/unit-of-work";
import type { FactoryLease, FactoryRegistry } from "./database-registry";
import { placementUnavailable, type TenantCatalog } from "./tenant-catalog";

/** Keeps the workshop's manually scoped handlers while enforcing dedicated database ownership. */
export class TenantUnitOfWorkFactory implements IUnitOfWorkFactory {
  private readonly _catalog: TenantCatalog;
  private readonly _registry: FactoryRegistry;
  private readonly _bindings: ReadonlyMap<string, string> | null;

  public constructor(
    catalog: TenantCatalog,
    registry: FactoryRegistry,
    bindings: ReadonlyMap<string, string> | null = null,
  ) {
    this._catalog = catalog;
    this._registry = registry;
    this._bindings = bindings;
  }

  private async selectedAsync(): Promise<FactoryLease> {
    const scope = currentDataScope();
    const execution = currentTenantExecution();
    const dealerId = scope?.dealerId ?? execution?.dealerId;
    if (scope && execution?.dealerId && scope.dealerId !== execution.dealerId) {
      throw placementUnavailable();
    }
    let profile = execution?.profileId ?? null;
    let version: string | null = null;
    if (dealerId) {
      const placement = await this._catalog.resolveAsync(dealerId);
      if (this._bindings && this._bindings.get(placement.profileId) !== dealerId) {
        throw placementUnavailable();
      }
      if (profile && profile !== placement.profileId) {
        throw placementUnavailable();
      }
      profile = placement.profileId;
      version = `${profile}:${placement.revision}`;
      if (scope?.placementVersion && scope.placementVersion !== version) {
        throw placementUnavailable();
      }
    } else if (!profile || isInRequest()) {
      throw placementUnavailable();
    }
    if (!profile || (this._bindings && !this._bindings.has(profile))) {
      throw placementUnavailable();
    }
    const lease = await this._registry.acquireAsync(profile);
    try {
      if (currentRequest()?.signal.aborted) {
        throw placementUnavailable();
      }
      if (dealerId) {
        const placement = await this._catalog.resolveAsync(dealerId);
        if (`${placement.profileId}:${placement.revision}` !== version) {
          throw placementUnavailable();
        }
      }
      return lease;
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  public async beginAsync(options?: { readOnly: boolean }): Promise<UnitOfWork> {
    const lease = await this.selectedAsync();
    try {
      const work = await lease.factory.beginAsync(options);
      work.afterDispose(lease.release);
      return work;
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  public async beginHealthCheckAsync(): Promise<UnitOfWork> {
    const profile = currentTenantExecution()?.profileId ?? "shared";
    if (profile !== "shared" && this._bindings && !this._bindings.has(profile)) {
      throw placementUnavailable();
    }
    const lease = await this._registry.acquireAsync(profile);
    try {
      const work = await lease.factory.beginHealthCheckAsync();
      work.afterDispose(lease.release);
      return work;
    } catch (error) {
      lease.release();
      throw error;
    }
  }
}
