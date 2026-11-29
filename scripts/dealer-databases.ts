// Workshop tooling only: resolve demo company placement from identity, then verify the database's fixed binding.
// Runtime services use deployment connection secrets and the authenticated tenant catalog instead.
import { SQL } from "bun";
import { DEMO_USERS, resourceUrl } from "./running-system";

export const DEMO_DATABASE_NAMES: Readonly<Record<string, string>> = {
  northwind: "dealership_northwind",
  city: "dealership_city",
};

export async function demoDealerDatabaseAsync(user = "sam"): Promise<{ name: string; dealerId: string }> {
  const login = DEMO_USERS[user];
  if (!login) {
    throw new Error(`Unknown demo user: ${user}`);
  }
  const postgres = new URL(resourceUrl("postgres", "tcp").replace("tcp://", "http://"));
  const url = `postgres://acme:acme@${postgres.hostname}:${postgres.port}`;
  await using cleanup = new AsyncDisposableStack();
  const identity = new SQL(`${url}/identity`, { max: 1 });
  cleanup.defer(() => identity.close());
  const dealers = await identity<{ id: string; database_profile: string }[]>`
    SELECT d.id, d.database_profile FROM dealers d JOIN users u ON u.dealer_id=d.id
    WHERE u.normalized_login_name=lower(${login}) AND NOT u.is_deleted AND NOT d.is_deleted AND d.placement_state='ready'`;
  if (dealers.length !== 1) {
    throw new Error("The demo dealer has no ready database placement.");
  }
  const dealer = dealers[0]!;
  const name = DEMO_DATABASE_NAMES[dealer.database_profile];
  if (!name) {
    throw new Error("The demo dealer needs a configured dedicated database; no shared fallback.");
  }
  const database = new SQL(`${url}/${name}`, { max: 1 });
  cleanup.defer(() => database.close());
  const bindings = await database<{ dealer_id: string }[]>`SELECT dealer_id FROM acme_tenant_binding`;
  if (bindings.length !== 1 || bindings[0]!.dealer_id !== dealer.id) {
    throw new Error("The demo database is bound to a different dealer.");
  }
  return { name, dealerId: dealer.id };
}
