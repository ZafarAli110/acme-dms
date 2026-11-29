// Deployment/startup job only, before APIs and workers. Never exposed as an HTTP endpoint.
import { resolve } from "node:path";
import { openDeploymentDatabaseAsync } from "../src/persistence/migrations/deployment-database";
import { configuredDatabaseProfiles } from "../src/settings/settings";
import { toPostgresUrl } from "../src/persistence/unit-of-work/connection-string";
import { migrateDatabaseAsync } from "../src/persistence/migrations/migrate-database";
import {
  bindDealerDatabaseAsync,
  boundDealerAsync,
  copyDealerDatabaseAsync,
  verifyDealerDatabaseAsync,
} from "../src/persistence/tenancy/dedicated-database";

const assignments = JSON.parse(process.env["TENANT_DATABASE_ASSIGNMENTS"] ?? "{}") as Record<string, string>;
const profiles = configuredDatabaseProfiles(process.env);
const migrations = resolve(import.meta.dirname, "../src/persistence/migrations/drizzle");
const identityUrl = process.env["ConnectionStrings__identity"];
if (!identityUrl || !Object.keys(assignments).length) {
  throw new Error("Configure identity and explicit dealer/database assignments.");
}
await using identityDatabase = await openDeploymentDatabaseAsync(toPostgresUrl(identityUrl));
const identity = identityDatabase.client;
{
  // Serialize provisioners without publishing credentials or permitting concurrent cutovers.
  await identity.query("SELECT pg_advisory_lock(4116002)");
  const { rows: dealers } = await identity.query<{
    id: string;
    database_profile: string;
    placement_revision: string;
    placement_state: string;
  }>("SELECT id, database_profile, placement_revision, placement_state FROM dealers WHERE NOT is_deleted ORDER BY id");
  const seenProfiles = new Set<string>();
  const seenDatabases = new Set<string>();
  for (const dealer of dealers) {
    const profile = assignments[dealer.id];
    if (!profile || profile === "shared" || !profiles[profile] || seenProfiles.has(profile)) {
      throw new Error("Every dealer needs a distinct configured dedicated database profile.");
    }
    seenProfiles.add(profile);
    const target = new URL(toPostgresUrl(profiles[profile]!));
    const physical = `${target.hostname}:${target.port || "5432"}${target.pathname}`;
    if (seenDatabases.has(physical)) {
      throw new Error("Two dealer profiles cannot target one physical database.");
    }
    seenDatabases.add(physical);
  }
  for (const dealer of dealers) {
    const profile = assignments[dealer.id]!;
    const url = toPostgresUrl(profiles[profile]!);
    await migrateDatabaseAsync(url, migrations);
    await using destinationDatabase = await openDeploymentDatabaseAsync(url);
    const destination = destinationDatabase.client;
    {
      const bound = await boundDealerAsync(destination);
      if (bound && bound !== dealer.id) {
        throw new Error("Destination is bound to another dealer.");
      }
      if (dealer.database_profile === profile) {
        if (bound !== dealer.id) {
          throw new Error("Existing placement has no matching database binding.");
        }
        await bindDealerDatabaseAsync(destination, dealer.id); // Also binds tables added by this schema release.
        continue;
      }
      if (
        !["shared", "unassigned", profile].includes(dealer.database_profile) ||
        dealer.placement_state === "suspended"
      ) {
        throw new Error(
          "Moving an existing dedicated dealer or suspended dealer needs an explicit maintenance migration.",
        );
      }
      const moving = await identity.query<{ placement_revision: string }>(
        `UPDATE dealers SET placement_state='moving',
        placement_revision=placement_revision+1 WHERE id=$1 AND placement_revision=$2 RETURNING placement_revision`,
        [dealer.id, dealer.placement_revision],
      );
      if (moving.rowCount !== 1) {
        throw new Error("Dealer placement changed during provisioning.");
      }
      if (dealer.database_profile === "shared") {
        if (process.env["TENANT_ALLOW_LEGACY_CUTOVER"] !== "1") {
          throw new Error("Stop legacy APIs/workers and explicitly enable the offline legacy cutover.");
        }
        const sourceUrl = process.env["ConnectionStrings__dealership"];
        if (!sourceUrl) {
          throw new Error("Legacy source database is required.");
        }
        await using sourceDatabase = await openDeploymentDatabaseAsync(toPostgresUrl(sourceUrl));
        const source = sourceDatabase.client;
        {
          if (
            (
              await source.query(
                `SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
                  AND NOT (state='idle' AND upper(regexp_replace(query, '\\s', '', 'g'))='SELECT1') LIMIT 1`,
              )
            ).rowCount
          ) {
            throw new Error("Legacy database still has connections; stop all old APIs and workers before copying.");
          }
          // Aspire's idle SELECT 1 health session holds no transaction. Fence new legacy sessions read-only;
          // the explicitly offline provisioner alone opts out to acquire its consistent-copy table locks.
          const { rows: databases } = await source.query<{ name: string }>("SELECT current_database() AS name");
          const databaseName = databases[0]!.name.replaceAll('"', '""');
          await source.query("SET default_transaction_read_only=off");
          await source.query(`ALTER DATABASE "${databaseName}" SET default_transaction_read_only=on`);
          if (await boundDealerAsync(source)) {
            throw new Error("Legacy source must be the unbound shared database.");
          }
          const populated = await destination.query(`SELECT EXISTS (SELECT FROM bins) OR EXISTS (SELECT FROM customers)
            OR EXISTS (SELECT FROM parts) OR EXISTS (SELECT FROM processed_messages) AS populated`);
          if (!populated.rows[0]?.populated) {
            await copyDealerDatabaseAsync(source, destination, dealer.id);
          } else {
            await verifyDealerDatabaseAsync(source, destination, dealer.id);
          }
        }
      }
      await bindDealerDatabaseAsync(destination, dealer.id);
      if (dealer.database_profile === "shared") {
        // Copying into existing indexes can leave them much larger than bulk-built indexes. Finish the offline
        // move before activation, rather than making the first requests pay for the expanded working set.
        const { rows: databases } = await destination.query<{ name: string }>("SELECT current_database() AS name");
        const databaseName = databases[0]!.name.replaceAll('"', '""');
        await destination.query(`REINDEX DATABASE "${databaseName}"`);
      }
      await destination.query("VACUUM (ANALYZE)");
      const ready = await identity.query(
        `UPDATE dealers SET database_profile=$2, placement_state='ready',
        placement_revision=placement_revision+1 WHERE id=$1 AND placement_revision=$3 AND placement_state='moving'`,
        [dealer.id, profile, moving.rows[0]!.placement_revision],
      );
      if (ready.rowCount !== 1) {
        throw new Error("Dealer placement changed before activation.");
      }
      console.log(`Dedicated database ready: ${profile} (${dealer.id}).`);
    }
  }
}
