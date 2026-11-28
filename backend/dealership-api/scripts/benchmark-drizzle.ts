// Local Drizzle rc6 trial. The service keeps its existing driver until the trial establishes compatibility.
import "temporal-polyfill/global";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle as legacyDrizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle, Pool as DrizzlePool } from "drizzle-orm/postgres";
import { Pool } from "pg";
import { customers } from "#persistence/schema/customers";
import { parts } from "#persistence/schema/parts";
import { partInventories } from "#persistence/schema/part-inventories";

// Run the trial under Node, like dealership-api. Bun only bundles the source and its schema imports.
if (typeof Bun !== "undefined") {
  const output = resolve(import.meta.dirname, "../dist/benchmark-drizzle.js");
  const built = await Bun.build({
    entrypoints: [import.meta.filename],
    outdir: resolve(import.meta.dirname, "../dist"),
    naming: "benchmark-drizzle.js",
    target: "node",
    format: "esm",
    plugins: [
      {
        name: "npm-external",
        setup(builder) {
          builder.onResolve({ filter: /^[^.#/]/ }, (args) =>
            args.kind === "entry-point-build" || args.importer === "" ? undefined : { path: args.path, external: true },
          );
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "Trial build failed");
  const run = Bun.spawnSync(["node", output], { stdout: "inherit", stderr: "inherit" });
  process.exit(run.exitCode);
}

const ROOT = resolve(import.meta.dirname, "../../..");
const described = JSON.parse(
  execFileSync("aspire", ["describe", "postgres", "--format", "Json", "--nologo"], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }),
) as { resources: { urls?: { name: string; url: string }[] }[] };
const tcp = described.resources.flatMap((r) => r.urls ?? []).find((u) => u.name === "tcp")?.url;
assert(tcp, "Start the local Aspire stack first");
const address = new URL(tcp.replace("tcp://", "http://"));
const url = `postgres://acme:acme@${address.hostname}:${address.port}/dealership`;
const ROLE_OPTIONS = "-c role=dealership_api_user";
const CONNECTIONS = 4;
const ITERATIONS = 20_000;
const legacy = new Pool({ connectionString: url, max: CONNECTIONS, options: ROLE_OPTIONS });
const native = new DrizzlePool({
  url,
  max: CONNECTIONS,
  options: ROLE_OPTIONS,
  statementTimeout: 5000,
  // Acme's custom Temporal columns need PostgreSQL text rather than millisecond-precision JavaScript Dates.
  temporal: "string",
});
const db = drizzle({ client: native });

interface Scope {
  dealer: string;
  location: string;
  user: string;
}
const scopes: Scope[] = [
  {
    dealer: "10000000-0000-0000-0000-000000000001",
    location: "20000000-0000-0000-0000-000000000001",
    user: "30000000-0000-0000-0000-000000000001",
  },
  {
    dealer: "10000000-0000-0000-0000-000000000001",
    location: "20000000-0000-0000-0000-000000000003",
    user: "30000000-0000-0000-0000-000000000003",
  },
  {
    dealer: "10000000-0000-0000-0000-000000000002",
    location: "20000000-0000-0000-0000-000000000004",
    user: "30000000-0000-0000-0000-000000000004",
  },
];
function scopeSql(scope: Scope) {
  return sql`select set_config('role','dealership_api_user',true), set_config('app.dealer_id',${scope.dealer},true), set_config('app.location_id',${scope.location},true), set_config('app.user_id',${scope.user},true)`;
}
function reads(database: Pick<NodePgDatabase, "select">) {
  return [
    database
      .select({
        id: customers.id,
        surname: customers.surname,
        date: customers.lastContactDate,
        created: customers.createdAt,
      })
      .from(customers)
      .orderBy(asc(customers.surname), asc(customers.firstName), asc(customers.id))
      .limit(25),
    database
      .select({
        id: parts.id,
        price: parts.unitPriceCents,
        created: parts.createdAt,
        onHand: partInventories.quantityOnHand,
      })
      .from(partInventories)
      .innerJoin(parts, eq(parts.id, partInventories.partId))
      .orderBy(asc(partInventories.id))
      .limit(5),
  ] as const;
}
async function legacyReadAsync(scope: Scope) {
  const client = await legacy.connect();
  try {
    const literal = (value: string) => client.escapeLiteral(value);
    await client.query(
      `BEGIN READ ONLY; SELECT set_config('role','dealership_api_user',true), set_config('app.dealer_id',${literal(scope.dealer)},true), set_config('app.location_id',${literal(scope.location)},true), set_config('app.user_id',${literal(scope.user)},true)`,
    );
    const old = legacyDrizzle({ client });
    const result = [];
    for (const query of reads(old)) result.push(await query);
    return result;
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}
async function nativeReadAsync(scope: Scope) {
  const lease = await native.connect();
  try {
    const bound = drizzle({ client: lease.client });
    await Promise.all([lease.client.query("BEGIN READ ONLY"), bound.execute(scopeSql(scope))]);
    const result = [];
    for (const query of reads(bound)) result.push(await query);
    return result;
  } finally {
    await lease.client.query("ROLLBACK");
    lease.release();
  }
}
async function batchReadAsync(scope: Scope) {
  const result = await db.batch([db.execute(scopeSql(scope)), ...reads(db)], { readOnly: true, metrics: "us" });
  return result.slice(1);
}
function normalized(value: unknown): string {
  return JSON.stringify(value);
}

async function compatibilityAsync() {
  for (const scope of scopes) {
    const expected = await legacyReadAsync(scope);
    assert.deepEqual(
      JSON.parse(normalized(await nativeReadAsync(scope))),
      JSON.parse(normalized(expected)),
      "Native sequential decoding differs",
    );
    assert.deepEqual(
      JSON.parse(normalized(await batchReadAsync(scope))),
      JSON.parse(normalized(expected)),
      "Batch decoding differs",
    );
  }
  const sample = await db.batch([db.execute(scopeSql(scopes[0]!)), ...reads(db)], { readOnly: true, metrics: "us" });
  console.log("Batch wire metrics:", JSON.stringify(sample.metrics));
  const [first] = sample[1];
  assert(first, "Northside needs a seeded customer");
  for (const other of scopes.slice(1)) {
    const checked: readonly [unknown, readonly { id: string }[]] = await db.batch(
      [db.execute(scopeSql(other)), db.select({ id: customers.id }).from(customers).where(eq(customers.id, first.id))],
      { readOnly: true },
    );
    assert.equal(checked[1].length, 0, "Cross-location/dealer batch leaked a customer");
  }
  await Promise.all(
    Array.from({ length: 24 }, async (_, i) => {
      const scope = scopes[i % scopes.length]!;
      const result = await db.batch(
        [
          db.execute(scopeSql(scope)),
          db.select({ dealer: customers.dealerId, location: customers.locationId }).from(customers).limit(5),
        ],
        { readOnly: true },
      );
      assert(result[1].length > 0, "Seed scope has no customers");
      assert(
        result[1].every((row) => row.dealer === scope.dealer && row.location === scope.location),
        "Pool scope leaked",
      );
    }),
  );
  const unscoped = await db.parallel([
    db.select({ id: customers.id }).from(customers).limit(1),
    db.select({ id: parts.id }).from(parts).limit(1),
  ]);
  for (const result of unscoped) {
    assert.equal(result.status, "fulfilled");
    if (result.status === "fulfilled")
      assert.equal(result.value.length, 0, "Unscoped parallel query did not fail closed");
  }
  await assert.rejects(native.query("select pg_sleep(5)", [], { timeout: 30 }).execute());
  for (let i = 0; i < 5; i++)
    assert.deepEqual(
      (await native.query("select 1 as one", [], { mode: "object" })).rows,
      [{ one: 1 }],
      "Late cancellation reached a later query",
    );
  console.log(
    "PASS: production-schema decoding, concurrent scope reuse, cross-tenant/location isolation, unscoped fail-closed reads and cancellation",
  );
}

async function atomicityAsync() {
  const admin = new Pool({ connectionString: url });
  const name = `acme_drizzle_trial_${process.pid}_${randomUUID().slice(0, 8)}`;
  let created = false;
  let trial: DrizzlePool | undefined;
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    trial = new DrizzlePool({ url: url.replace(/\/dealership$/, `/${name}`), max: CONNECTIONS });
    const test = drizzle({ client: trial });
    await test.execute(sql`create table checks (id integer primary key, amount numeric(12,2), happened timestamptz)`);
    await assert.rejects(
      test.batch([
        test.execute(sql`insert into checks values (1, 12.34, '2026-11-28T12:34:56.123456Z')`),
        test.execute(sql`insert into checks values (1, 99.99, now())`),
      ]),
    );
    assert.equal(
      (await test.execute(sql`select count(*)::int as count from checks`)).rows[0]?.count,
      0,
      "Failed batch partially committed",
    );
    const piped = await test.pipeline([
      test.execute(sql`insert into checks values (1, 12.34, now())`),
      test.execute(sql`insert into checks values (1, 99.99, now())`),
      test.execute(sql`insert into checks values (2, 56.78, now())`),
    ]);
    assert.deepEqual(
      piped.map((r) => r.status),
      ["fulfilled", "rejected", "fulfilled"],
    );
    assert.equal((await test.execute(sql`select count(*)::int as count from checks`)).rows[0]?.count, 2);
    const parallel = await test.parallel([
      test.execute(sql`select pg_backend_pid() as pid, pg_sleep(0.02)`),
      test.execute(sql`select pg_backend_pid() as pid, pg_sleep(0.02)`),
      test.execute(sql`select pg_backend_pid() as pid, pg_sleep(0.02)`),
    ]);
    const pids = parallel.map((r) => {
      assert.equal(r.status, "fulfilled");
      return r.status === "fulfilled" ? r.value.rows[0]?.pid : null;
    });
    assert(new Set(pids).size > 1, "Parallel queries did not use multiple backends");
    const cursor = trial.cursor({ sql: "select generate_series(1,7) as n", fetchSize: 2 });
    assert.equal((await cursor.all()).length, 7);
    console.log("PASS: batch rollback, pipeline partial failure, parallel fan-out and cursor batches");
  } finally {
    await trial?.end();
    if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
  }
}
async function measureAsync(label: string, run: (scope: Scope) => Promise<unknown>) {
  for (let i = 0; i < 20; i++) await run(scopes[0]!);
  const times: number[] = [];
  let next = 0;
  const cpu = process.cpuUsage();
  const start = performance.now();
  await Promise.all(
    Array.from({ length: CONNECTIONS }, async () => {
      while (next++ < ITERATIONS) {
        const began = performance.now();
        await run(scopes[0]!);
        times.push(performance.now() - began);
      }
    }),
  );
  const elapsed = performance.now() - start;
  const used = process.cpuUsage(cpu);
  times.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      label,
      operations: times.length,
      groupsPerSecond: (times.length * 1000) / elapsed,
      p50Ms: times[Math.floor(times.length * 0.5)],
      p95Ms: times[Math.floor(times.length * 0.95)],
      clientCpuMsPerGroup: (used.user + used.system) / 1000 / times.length,
    }),
  );
}
try {
  console.log(`Node ${process.version}; ${CONNECTIONS} connections; ${ITERATIONS} read groups per sample`);
  await compatibilityAsync();
  await atomicityAsync();
  for (let round = 0; round < 2; round++) {
    const cases = [
      ["pg sequential", legacyReadAsync],
      ["native sequential", nativeReadAsync],
      ["native scoped batch", batchReadAsync],
    ] as const;
    for (const [label, run] of round ? cases.toReversed() : cases) await measureAsync(label, run);
  }
} finally {
  await Promise.all([legacy.end(), native.end()]);
}
