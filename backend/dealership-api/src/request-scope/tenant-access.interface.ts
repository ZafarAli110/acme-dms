/** Validates tenant access even for handlers that return cached data without opening a unit of work. */
export interface ITenantAccess {
  resolveAsync(dealerId: string): Promise<{ profileId: string; revision: number }>;
}
export const TENANT_ACCESS = Symbol("ITenantAccess");
