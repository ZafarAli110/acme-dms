import { trace } from "@opentelemetry/api";
import { currentDataScope, currentRequest, isInRequest } from "#request-scope/data-scope";
import type { IUnitOfWorkFactory } from "../unit-of-work/unit-of-work.factory.interface";
import type { ReadDatabase, ReadQueries, ReadResults } from "../unit-of-work/read-batch";
import type { UnitOfWork } from "../unit-of-work/unit-of-work";
import { currentTenantExecution } from "#request-scope/tenant-execution";
import { DatabaseBusyError } from "../unit-of-work/database-busy.error";
import type { ConnectionWaits } from "../unit-of-work/unit-of-work.factory";
import { placementUnavailable, type TenantCatalog, type TenantPlacement } from "./tenant-catalog";

import type { FactoryRegistry, FactoryLease } from "./database-registry";

/** All business entry points select a server-configured profile before borrowing a connection or opening a transaction. */

export class TenantUnitOfWorkFactory implements IUnitOfWorkFactory {
  private readonly _seen = new WeakMap<object, string>();
  public constructor(
    private readonly _catalog: TenantCatalog,
    private readonly _factories: ReadonlyMap<string, IUnitOfWorkFactory> | FactoryRegistry,
    private readonly _waits: ConnectionWaits | null = null,
  ) {}

  private async selectedAsync(): Promise<FactoryLease> {
    const scope = currentDataScope();
    const execution = currentTenantExecution();
    const dealerId = scope?.dealerId ?? execution?.dealerId;
    let profileId = execution?.profileId;
    let placement: TenantPlacement | undefined;
    if (scope && execution?.dealerId && scope.dealerId !== execution.dealerId) throw placementUnavailable();
    if (dealerId) {
      placement = await this._catalog.resolveAsync(dealerId);
      if (profileId && profileId !== placement.profileId) throw placementUnavailable();
      profileId = placement.profileId;
      if (scope) {
        const version = `${profileId}:${placement.revision}`;
        if (scope.placementVersion && scope.placementVersion !== version) throw placementUnavailable();
        const previous = this._seen.get(scope);
        if (previous && previous !== version) throw placementUnavailable();
        this._seen.set(scope, version);
      }
      trace.getActiveSpan()?.setAttributes({
        "tenant.id": dealerId,
        "tenant.database_profile": profileId,
        "tenant.placement_revision": placement.revision,
      });
    } else if (!profileId || isInRequest()) {
      // An unscoped request, seed or worker must never silently fall back to the shared database.
      throw placementUnavailable();
    }
    const lease = await this.acquireForRequestAsync(profileId);
    try {
      if (currentRequest()?.signal.aborted) throw placementUnavailable();
      if (placement && dealerId) {
        // A retiring pool may have delayed checkout beyond the catalog lease. Never begin on an expired route.
        const current = await this._catalog.resolveAsync(dealerId);
        if (current.profileId !== placement.profileId || current.revision !== placement.revision)
          throw placementUnavailable();
      }
      return lease;
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  public async beginAsync(options?: { readOnly: boolean; asOwner?: boolean }): Promise<UnitOfWork> {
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
  public async readBatchAsync<T extends ReadQueries>(build: (db: ReadDatabase) => T): Promise<ReadResults<T>> {
    const lease = await this.selectedAsync();
    try {
      return await lease.factory.readBatchAsync(build);
    } finally {
      lease.release();
    }
  }
  public async beginHealthCheckAsync(): Promise<UnitOfWork> {
    // Shared/control profile only; a dedicated customer's outage does not mark the whole fleet unhealthy.
    const lease = await this.acquireAsync("shared");
    try {
      const work = await lease.factory.beginHealthCheckAsync();
      work.afterDispose(lease.release);
      return work;
    } catch (error) {
      lease.release();
      throw error;
    }
  }
  private async acquireForRequestAsync(profileId: string): Promise<FactoryLease> {
    const request = currentRequest();
    if (!request || request.committed || !this._waits) return this.acquireAsync(profileId);
    request.connectBy ??= performance.now() + (request.saves ? this._waits.saveMs : this._waits.listMs);
    const waitMs = Math.max(100, request.connectBy - performance.now());
    const pending = this.acquireAsync(profileId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    let lease: FactoryLease | null;
    try {
      lease = await Promise.race([pending, timeout]);
    } finally {
      clearTimeout(timer);
    }
    if (lease) return lease;
    void pending.then(
      (late) => late.release(),
      () => undefined,
    );
    throw new DatabaseBusyError(Math.round(waitMs));
  }

  private async acquireAsync(profileId: string): Promise<FactoryLease> {
    if ("acquireAsync" in this._factories) return this._factories.acquireAsync(profileId);
    const factory = this._factories.get(profileId);
    if (!factory) throw placementUnavailable();
    return { factory, release: () => undefined };
  }
}
