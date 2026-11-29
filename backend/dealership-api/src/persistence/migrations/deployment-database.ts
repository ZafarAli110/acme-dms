import { Client } from "pg";

/** A short-lived deployment connection, never a handler's data-access path. Disposal releases advisory locks too. */
export interface DeploymentDatabase extends AsyncDisposable {
  client: Client;
}

export async function openDeploymentDatabaseAsync(connectionString: string): Promise<DeploymentDatabase> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => client.end());
  await client.connect();
  const connection = cleanup.move();
  return {
    client,
    async [Symbol.asyncDispose](): Promise<void> {
      await connection.disposeAsync();
    },
  };
}
