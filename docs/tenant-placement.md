# Tenant placement

A dealer group is a tenant. Locations remain inside that tenant. Shared identity, gateway sessions and document
services keep their existing ownership and dealer filters. The dealership service can serve shared and dedicated
databases in the same deployment. The existing Northwind and City dealers remain on `shared`; no data is moved.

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

## Catalog and trust

Identity owns `dealers.database_profile`, `placement_revision` and `placement_state` (`ready`, `moving`, `suspended`).
The migration backfills all existing dealers to shared, revision 1, ready. New dealers receive the same defaults in
their creation transaction. A placement change must increment the revision; EF updates use optimistic concurrency.
Deploy this release to every dealership API, consumer and export worker before assigning a dedicated profile or
relying on placement fencing. Older binaries ignore the catalog. Existing dealers stay shared during rollout.

`GET /internal/tenant-placements` requires `X-Tenant-Catalog-Key`, matching identity's `TenantCatalog__ServiceKey`.
A normal bearer token alone cannot access it. It returns only dealer ID, profile ID, revision and state. It has no
mutation endpoint. Keep the service on the private network and deliver this credential through deployment secrets;
Aspire creates one per run and gives it only to identity, dealership API replicas and the export worker.

The dealership service uses `TENANT_CATALOG_KEY` and its identity service-discovery address. It coalesces requests and
caches a validated snapshot for at most five seconds from the fetch start. Cache hits do not call identity. Failed
refreshes never extend the lease or return expired data. Unknown tenants, inactive placements, unknown profiles,
malformed catalog responses and absent tenant context fail closed with 503. No business path defaults to shared.
Tenant/profile/revision are trace attributes; connection strings and service credentials are never catalog fields.

HTTP routing comes from verified `dealer_id`, after authentication and location authorization. A placement guard
validates every authenticated request before handlers, including cache hits that never open a transaction. Business
cache keys include the validated profile/revision; a move cannot reuse a value from the previous placement. Background document
messages establish their tenant from the trusted broker envelope. Tenant-aware jobs retain their source profile;
a placement pointing elsewhere fails rather than continuing on the wrong database. A request that observes a new
placement revision fails rather than mixing databases across its units of work. Owner-scoped searches retain the
same selected database. Idempotency keys and business writes stay in that database's transaction.

## Profile configuration and budgets

`ConnectionStrings__dealership` defines `shared`. `TENANT_DATABASE_PROFILES` optionally adds named connection strings
as a JSON object (deployment secrets). Profile IDs match `[a-z][a-z0-9-]{0,63}`; `shared` cannot be overridden. Aspire
forwards the setting to every dealership API replica and the export worker. Restart all these processes after changing
profiles or credentials. Duplicate profile references do not create a pool per tenant.

The registry holds at most three active pool sets, regardless of the number of configured profiles. Shared stays
resident for health checks. Other idle profiles are evicted in least-recently-used order; active transactions, pending
checkouts, cancellation cleanup and read batches retain leases and cannot be evicted. If every slot is in use, a new
profile is refused with 503; it retries later rather than exceeding the budget. Shutdown drains the pools.
Pools connect lazily. Let N be the smaller of configured profiles, three, and floor((DATABASE_MAX_CONNECTIONS + 2) / 4).
Each active profile gets
`floor((DATABASE_MAX_CONNECTIONS + 2) / N) - 2` business connections plus one health and one cancellation connection.
A request spends its existing database wait budget on registry acquisition as well as pool checkout. A late registry
lease is returned unused, and routing is revalidated after a delayed checkout. Shared health reuses its resident pool
without waiting for another profile to finish closing. A failed teardown retires that profile until restart rather
than lending partially closed pools.

Configuration fails if any active slot has fewer than two business connections, or if dedicated profiles cannot have a slot beside shared. The sum therefore never exceeds the
original per-process budget including controls. One profile retains the original 8 read / 4 save / 2 control default.
More active slots reduce each one's allowance; size and measure the aggregate budget deliberately before deployment.
Native and pg-split details still use a reserved slice of that profile's reads. Cancellation uses that profile's
own cancellation pool. Readiness checks only shared/control, rather than depending on every dedicated client.

Only the shared database receives startup migrations, preserving the existing local convenience. Provision a dedicated
PostgreSQL 19 database with separate deployment credentials and apply the same dealership migrations explicitly:
set `DATABASE_URL` securely and run `bun run db:migrate` in `backend/dealership-api`. Apply schema releases to every
configured database before serving a new application version. Never create a profile pointing to an unmigrated store.
The runtime retains the existing owner-capable connection model: normal requests switch to the RLS role, while
reviewed owner searches and background maintenance use the connection's own role. Give each dedicated profile its own
credentials and database CONNECT permissions. A stricter runtime role needs a separate redesign of those owner paths;
this routing release does not claim to remove their existing privileges.

## Workers and files

Fleet maintenance explicitly visits configured profiles once each, even when many dealers share a profile. Failures
in one profile are logged and do not prevent visiting others. Export claiming rotates the first visited profile and
keeps the existing global worker-slot limit and within-database dealer fairness. Only ready catalog tenants assigned
to that profile can be claimed. Jobs retain their source profile for progress, completion and statement cancellation.
Idempotency, photo and abandoned-export sweepers also visit every configured database.

Export output is under `EXPORT_DIR/<profile-id>` to prevent one profile's orphan sweep deleting another's files.
Stored paths for earlier completed exports remain readable. Downloads sign tenant ID, job ID and expiry together,
validate the signature before resolving placement, and never scan databases to find a job. Links issued before this
release must be refreshed from the export list. Their old signature format is rejected.

## Controlled cutover

This release installs routing; it does not automatically migrate any tenant or offer live self-service moves.
Changing a profile is an operational data migration, never an ordinary configuration edit on an active tenant.

1. Provision and migrate the destination; test backup and restore and verify server/credential bindings.
2. Set the tenant to moving and increment placement_revision using an expected-revision conditional update.
3. Wait at least five seconds for all catalog leases to expire, then drain requests, detached idempotency finalizers,
   exports and message work. For a guaranteed write fence, stop the affected API and worker processes or fence their
   source database credentials. Catalog state alone cannot cancel an already-open transaction.
4. Copy only this tenant's business rows with constraints, including pending exports, idempotency/inbox state and
   document references. Validate counts, ownership, audit fields, links, queued jobs and output file availability.
   Move completed export files into the destination profile directory and update their destination `file_path` values,
   or expire those jobs and regenerate them after activation. Keep source workers fenced during transfer; their orphan
   sweeper must not delete files still referenced by the destination.
   Shared technical inbox state requires a deliberate migration decision; never assume it is tenant-scoped.
5. Update the profile and revision conditionally while still moving. Validate using deployment tooling, set ready with
   another revision increment, then resume workers and requests. Keep the old data fenced for a tested rollback.

A suspended tenant similarly stops new work after the maximum catalog lease; immediate revocation requires the
operational fence above. Do not advertise instantaneous revocation or zero-downtime tenant moves. Separate databases
on the same PostgreSQL server still share CPU, memory and I/O; placement alone establishes no throughput gain.

## Verification

The real-PostgreSQL tenant-routing suite covers two databases, native read batches, RLS, wrong-database IDs, missing
and inactive tenants, expired catalog failures, revision changes, source-profile mismatches, cross-profile exports
and signed download tampering. Identity tests exercise service credentials, transactional placement defaults,
optimistic revision conflicts and database validation. Existing transaction, cancellation, outbox/document-event,
idempotency and browser suites remain required. Compare seeded local production runs at unchanged budgets before
claiming any performance result.
