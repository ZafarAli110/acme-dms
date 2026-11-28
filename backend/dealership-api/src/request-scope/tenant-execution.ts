import { AsyncLocalStorage } from "node:async_hooks";

interface TenantExecution {
  dealerId?: string;
  profileId?: string;
}
const execution = new AsyncLocalStorage<TenantExecution>();

/** Only trusted message data and validated signed links may establish a tenant outside an authenticated request. */
export function runForTenantAsync<T>(dealerId: string, run: () => Promise<T>): Promise<T> {
  return execution.run({ ...execution.getStore(), dealerId }, run);
}

/** Explicit fleet maintenance boundary; never called with a client-selected profile. */
export function runForDatabaseAsync<T>(profileId: string, run: () => Promise<T>): Promise<T> {
  return execution.run({ profileId }, run);
}
export function currentTenantExecution(): Readonly<TenantExecution> | undefined {
  return execution.getStore();
}
