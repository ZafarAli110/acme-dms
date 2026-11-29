import { AsyncLocalStorage } from "node:async_hooks";

/** Authenticated company context. The workshop handlers retain their explicit dealer/location predicates. */
export interface DataScope {
  dealerId: string;
  locationId: string | null;
  userId: string;
  /** Profile/revision validated by the placement guard, fixed for this request. */
  placementVersion?: string;
}

interface RequestInfo {
  signal: AbortSignal;
}
interface ScopeStore {
  scope: DataScope | null;
  request: RequestInfo | null;
}
const storage = new AsyncLocalStorage<ScopeStore>();

export function runWithDataScope<T>(run: () => T, request: RequestInfo | null = null): T {
  return storage.run({ scope: null, request }, run);
}
export function currentRequest(): RequestInfo | null {
  return storage.getStore()?.request ?? null;
}
export function setDataScope(scope: DataScope): void {
  const store = storage.getStore();
  if (store) store.scope = scope;
}
export function isInRequest(): boolean {
  return storage.getStore() !== undefined;
}
export function currentDataScope(): DataScope | null {
  return storage.getStore()?.scope ?? null;
}
export function setTenantPlacementVersion(version: string): void {
  const scope = currentDataScope();
  if (scope) scope.placementVersion = version;
}

/** A queued export must not inherit a finished HTTP request. */
export function runOutsideRequest<T>(run: () => T): T {
  return storage.exit(run);
}
