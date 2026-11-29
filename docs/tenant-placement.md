# Dedicated dealer databases

Each dealer company has a separate business database within PostgreSQL. Northwind uses `dealership_northwind`;
City uses `dealership_city`. Rooftops remain locations inside their company's database. Identity, gateway sessions
and documents stay in their shared service-owned stores. Dealer/location checks and RLS remain in force.

## Company-bound login accounts

Each user has one required dealer foreign key. `login_name` is globally unique after database normalization; contact
email is normalized for lookup but may repeat within or across companies. Email and login identity are separate fields.
The existing token/session wire field remains `email` for compatibility, but carries the login name and accepts
non-email names. Existing active accounts keep their email login; deleted historical names get account-specific aliases.

Registration assigns an explicit unique login name, normally the email when available. The database supplies a unique
fallback for infrastructure-created accounts. Duplicate contact emails use distinct assigned login names. Authentication
looks up that name only and never tries passwords across companies. User/dealer IDs in the signed token remain the
access identity; contact email is display/communication data. Login names are normalized case/space insensitively by
the database and cannot be reused by another account while the old row exists.

The shared login page labels the field Login name and supports an optional `?login=` account link. That hint fills a
name only and grants no access. No subdomains, company picker, cross-company switcher or passwordless link is introduced.
Rolling back the account migration requires resolving any contact-email duplicates before restoring the old global
email index. Do not delete accounts automatically to make rollback succeed.

## Provisioning and routing

Identity owns the placement catalog: profile, revision and ready/moving/suspended state. New dealers start
`unassigned` and `moving`, so business requests cannot run until provisioning completes. Dedicated profiles are unique
per dealer. Sign-in identifies the account's company; clients cannot choose a database or dealer using a header.

The `tenant-databases` deployment job runs after identity and before every business API, consumer and export worker.
Aspire creates the two demo databases and supplies `ConnectionStrings__tenant-northwind` and
`ConnectionStrings__tenant-city`. The job applies this branch's dealership migrations, binds each store to its dealer,
and conditionally activates the placement with a revision increment. Every startup reapplies pending schema changes
and dealer constraints before serving traffic. Repeated startup preserves existing data.

For a deployment, provision a PostgreSQL database and separate deployment credentials per dealer through infrastructure
management. Set `TENANT_DATABASE_PROFILES` to a JSON object of profile IDs and secret connection strings, and
`TENANT_DATABASE_ASSIGNMENTS` to dealer UUID/profile pairs for the deployment job. Give that job identity's database
connection; runtime business processes receive the catalog service credential instead, never identity's database.
Do not configure the same profile or physical database for two dealers. Aspire's demo configuration needs no manual setup.

Each database has an immutable `acme_tenant_binding` marker and a `ck_dedicated_dealer` constraint on every
`dealer_id` table. Owner/background writes also reject a different dealer. Runtime startup verifies bindings, and
placement validation checks the dealer/profile binding before handlers and caches. Unknown, unassigned, moving,
suspended, shared or mismatched placements fail closed. There is no shared business fallback.

The authenticated catalog has a maximum five-second snapshot lease. Failed refreshes do not renew it. Pool checkouts
revalidate placement after delays; one request never mixes revisions. Background jobs and exports remain pinned to
their source profile. Cache keys include the placement revision. Catalog responses contain no credentials.

## Offline upgrade from shared business data

Stop the previous APIs/workers and retain a logical backup before starting the new deployment. In the local Aspire
Development environment the deployment job performs the approved cutover automatically; elsewhere explicitly set
`TENANT_ALLOW_LEGACY_CUTOVER=1` for this maintenance step. The job refuses active legacy business connections; Aspire's idle SELECT 1 health connection is allowed. The retained
source defaults new sessions to read-only; only the offline provisioner opts out while copying.

For each legacy shared dealer, the job sets moving with a revision check, copies only that dealer's business rows,
and deliberately copies processed-message inbox IDs to each database to preserve duplicate-delivery protection.
The destination transaction commits only after per-table counts/content fingerprints agree, including microsecond
precision and soft-deleted/audit data. Customer-name triggers are disabled during the copy and restored before commit.
Indexes are rebuilt and the destination vacuumed/analyzed before activation, so incremental copy indexes do not
leave a larger working set. A failed batch rolls back; a completed copy interrupted before activation is verified
again before resuming.
Unknown tables without a migration ownership rule are refused. Source rows are never deleted or overwritten.

Document references continue to use the shared document service. Existing export rows retain their file paths;
source workers stay stopped, while destination workers own subsequent processing and cleanup. Keep the export directory
available across deployment. The former shared profile is excluded from business maintenance and export claiming.

The old `dealership` database remains the health/control store and retained rollback source. Switching the catalog
back is not a rollback: reconcile any writes made after cutover before restoring an older application or snapshot.
Moving an already-dedicated dealer to another database requires a separate fenced maintenance migration.

## Connections and tooling

The registry keeps shared health resident plus at most two active dealer pool sets. Idle dealer sets may be evicted;
active transactions, pending checkouts and cancellation cleanup keep their leases. Shared has no business access.
`DATABASE_MAX_CONNECTIONS` defaults to 17 business connections, five above the former shared-store default across active dealers.
`TENANT_DATABASE_WEIGHTS` allocates it by expected traffic; Aspire's demo uses Northwind 9, City 1. The largest possible
active pair never exceeds the business budget, including when different profiles rotate into the registry. With these
weights Northwind has fourteen business connections (ten reads, four saves), City three (two reads, one save).

Each dealer pool set also reserves a health and cancellation connection, plus one shared health connection: twenty-two
connections per API process for the demo, versus the previous fourteen. The extra five business and three control connections are an
explicit cost of segregated stores. The worker uses one shared business pool per dealer, with capacity for its long
snapshots and separate progress transactions. Production must size the sum across API
replicas and workers against PostgreSQL's connection limit. Readiness uses shared health; a bounded rotating check
monitors dedicated export queues without making one dealer outage fail every company. Separate databases share CPU,
memory and I/O, so measure throughput and tail latency rather than assuming a gain.

`bun run seed` uses authenticated APIs. Bulk seed resolves Northwind's dedicated placement; reset rebuilds both demo
business databases and restores their bindings. Diagnostic `dealership` aliases resolve Northwind; `sql:explain --as tom`
uses City. `sql:top --db dealership_city` inspects City directly. Runtime operations never scan databases to locate a row.
