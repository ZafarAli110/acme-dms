import { expect, it, vi } from "vitest";
import { runForDatabaseAsync, runForTenantAsync } from "#request-scope/tenant-execution";
import { TenantCatalog } from "../tenant-catalog";
import { TenantUnitOfWorkFactory } from "../tenant-unit-of-work.factory";

const DEALER = "10000000-0000-0000-0000-000000000001";
const OTHER = "10000000-0000-0000-0000-000000000002";

it("rejects a catalog/database owner mismatch and any shared business fallback before checkout", async () => {
  const acquireAsync = vi.fn(async () => {
    throw new Error("No database should be opened for this route.");
  });
  const catalog = new TenantCatalog(async () => [
    { dealerId: OTHER, profileId: "northwind", revision: 1, state: "ready" },
  ]);
  const factory = new TenantUnitOfWorkFactory(catalog, { acquireAsync }, null, new Map([["northwind", DEALER]]));
  await expect(runForTenantAsync(OTHER, () => factory.beginAsync())).rejects.toThrow(/unavailable/);
  await expect(runForDatabaseAsync("shared", () => factory.beginAsync())).rejects.toThrow(/unavailable/);
  expect(acquireAsync).not.toHaveBeenCalled();
});
