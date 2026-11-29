import { Client } from "pg";

const BINDING = "acme_tenant_binding";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
interface Table {
  name: string;
  columns: string[];
  scoped: boolean;
}

/** Fail closed when a future table has no declared migration ownership. Inbox history is intentionally copied to both dealers. */
async function tablesAsync(client: Client): Promise<Table[]> {
  const unsupported = await client.query<{ name: string }>(`SELECT c.relname AS name FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('p','f','m','S') LIMIT 1`);
  if (unsupported.rows.length) {
    throw new Error(
      `Unclassified migration relation: ${unsupported.rows[0]!.name}; define its tenant-copy strategy first.`,
    );
  }

  const { rows } = await client.query<{ name: string; columns: string[]; scoped: boolean }>(`
    SELECT c.relname AS name,
      array_agg(a.attname::text ORDER BY a.attnum) FILTER (WHERE a.attgenerated = '') AS columns,
      bool_or(a.attname = 'dealer_id') AS scoped
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '${BINDING}'
    GROUP BY c.relname ORDER BY c.relname`);
  for (const table of rows) {
    if (!table.scoped && table.name !== "processed_messages") {
      throw new Error(`Unclassified migration table: ${table.name}`);
    }
  }
  const dependencies = await client.query<{ child: string; parent: string }>(`
    SELECT child.relname AS child, parent.relname AS parent FROM pg_constraint k
    JOIN pg_class child ON child.oid=k.conrelid JOIN pg_class parent ON parent.oid=k.confrelid
    WHERE k.contype='f' AND child.relnamespace='public'::regnamespace`);
  const ordered: Table[] = [];
  const pending = [...rows];
  while (pending.length) {
    const index = pending.findIndex(
      (t) =>
        !dependencies.rows.some(
          (d) => d.child === t.name && d.parent !== t.name && pending.some((p) => p.name === d.parent),
        ),
    );
    if (index < 0) {
      throw new Error("Cyclic foreign keys need an explicit tenant-copy strategy.");
    }
    ordered.push(pending.splice(index, 1)[0]!);
  }
  return ordered;
}

async function fingerprintAsync(client: Client, table: Table, dealerId: string): Promise<string> {
  const fields = table.columns.map((name) => `t.${quoteIdentifier(name)}`).join(",");
  const { rows } = await client.query<{ signature: string }>(
    `
    SELECT concat(count(*), ':', coalesce(sum(('x'||substr(digest,1,16))::bit(64)::bigint::numeric),0), ':',
      coalesce(sum(('x'||substr(digest,17,16))::bit(64)::bigint::numeric),0)) AS signature
    FROM (SELECT md5(row(${fields})::text) AS digest FROM ${quoteIdentifier(table.name)} t
      ${table.scoped ? "WHERE dealer_id=$1" : ""}) fingerprints`,
    table.scoped ? [dealerId] : [],
  );
  return rows[0]!.signature;
}

/** Offline copy only: caller fences all source writers before entering. Destination commits only after every table matches. */
export async function copyDealerDatabaseAsync(source: Client, destination: Client, dealerId: string): Promise<void> {
  if (!UUID.test(dealerId)) {
    throw new Error("Invalid dealer id.");
  }
  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  await destination.query("BEGIN");
  try {
    await source.query("SET LOCAL TIME ZONE 'UTC'");
    await destination.query("SET LOCAL TIME ZONE 'UTC'");
    const tables = await tablesAsync(source);
    const targetTables = await tablesAsync(destination);
    if (JSON.stringify(tables) !== JSON.stringify(targetTables)) {
      throw new Error("Source and destination schemas differ.");
    }
    for (const table of tables) {
      if ((await destination.query(`SELECT 1 FROM ${quoteIdentifier(table.name)} LIMIT 1`)).rowCount) {
        throw new Error("Tenant-copy destination must be empty; existing rows are never overwritten.");
      }
    }
    await source.query(`LOCK TABLE ${tables.map((t) => quoteIdentifier(t.name)).join(",")} IN SHARE MODE`);
    // The materialized customer-name table is copied exactly, rather than incremented by its insert triggers.
    for (const table of tables) {
      await destination.query(`ALTER TABLE ${quoteIdentifier(table.name)} DISABLE TRIGGER USER`);
    }
    for (const table of tables) {
      const columns = table.columns.map(quoteIdentifier).join(",");
      {
        await source.query(
          `DECLARE acme_dealer_copy NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS payload
            FROM ${quoteIdentifier(table.name)} t ${table.scoped ? "WHERE dealer_id=$1" : ""}`,
          table.scoped ? [dealerId] : [],
        );
        await using cursor = new AsyncDisposableStack();
        cursor.defer(async () => {
          // Rollback also closes a cursor if an aborted source transaction cannot execute CLOSE.
          await source.query("CLOSE acme_dealer_copy").catch(() => null);
        });
        while (true) {
          const batch = await source.query<{ payload: string }>("FETCH FORWARD 1000 FROM acme_dealer_copy");
          if (!batch.rows.length) {
            break;
          }
          await destination.query(
            `INSERT INTO ${quoteIdentifier(table.name)} (${columns})
              SELECT ${columns} FROM jsonb_populate_recordset(NULL::${quoteIdentifier(table.name)}, $1::jsonb)`,
            [`[${batch.rows.map((row) => row.payload).join(",")}]`],
          );
        }
      }
      if (
        (await fingerprintAsync(source, table, dealerId)) !== (await fingerprintAsync(destination, table, dealerId))
      ) {
        throw new Error(`Tenant copy verification failed: ${table.name}`);
      }
      await destination.query(`ALTER TABLE ${quoteIdentifier(table.name)} ENABLE TRIGGER USER`);
    }
    await destination.query("COMMIT");
    await source.query("COMMIT");
  } catch (error) {
    await Promise.all([source.query("ROLLBACK"), destination.query("ROLLBACK")]);
    throw error;
  }
}

/** Immutable owner marker and per-table CHECK constraints protect owner/background writes as well as RLS requests. */
export async function bindDealerDatabaseAsync(client: Client, dealerId: string): Promise<void> {
  if (!UUID.test(dealerId)) {
    throw new Error("Invalid dealer id.");
  }
  await client.query("BEGIN");
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS ${BINDING} (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
      dealer_id uuid NOT NULL UNIQUE)`);
    await client.query(`LOCK TABLE ${BINDING} IN EXCLUSIVE MODE`);
    const bound = await client.query<{ dealer_id: string }>(`SELECT dealer_id FROM ${BINDING}`);
    if (bound.rows.length && bound.rows[0]!.dealer_id !== dealerId) {
      throw new Error("Database is already bound to another dealer.");
    }
    if (!bound.rows.length) {
      await client.query(`INSERT INTO ${BINDING} (dealer_id) VALUES ($1)`, [dealerId]);
    }
    for (const table of await tablesAsync(client)) {
      if (!table.scoped) {
        continue;
      }
      const constraint = await client.query(
        "SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname='ck_dedicated_dealer'",
        [quoteIdentifier(table.name)],
      );
      if (!constraint.rowCount) {
        await client.query(`ALTER TABLE ${quoteIdentifier(table.name)} ADD CONSTRAINT ck_dedicated_dealer
        CHECK (dealer_id = '${dealerId}'::uuid)`);
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/** Resume after a verified copy committed but the placement update was interrupted; never accept a partial copy. */
export async function verifyDealerDatabaseAsync(source: Client, destination: Client, dealerId: string): Promise<void> {
  if (!UUID.test(dealerId)) {
    throw new Error("Invalid dealer id.");
  }
  const tables = await tablesAsync(source);
  if (JSON.stringify(tables) !== JSON.stringify(await tablesAsync(destination))) {
    throw new Error("Database schemas differ.");
  }
  await source.query("SET TIME ZONE 'UTC'");
  await destination.query("SET TIME ZONE 'UTC'");
  for (const table of tables) {
    if (
      table.scoped &&
      (
        await destination.query(`SELECT 1 FROM ${quoteIdentifier(table.name)} WHERE dealer_id <> $1 LIMIT 1`, [
          dealerId,
        ])
      ).rowCount
    ) {
      throw new Error("Destination contains another dealer's data.");
    }
    if ((await fingerprintAsync(source, table, dealerId)) !== (await fingerprintAsync(destination, table, dealerId))) {
      throw new Error(`Tenant copy verification failed: ${table.name}`);
    }
  }
}

export async function boundDealerAsync(client: Client): Promise<string | null> {
  if (!(await client.query("SELECT to_regclass('public.acme_tenant_binding') AS name")).rows[0]?.name) {
    return null;
  }
  return (await client.query<{ dealer_id: string }>(`SELECT dealer_id FROM ${BINDING}`)).rows[0]?.dealer_id ?? null;
}
