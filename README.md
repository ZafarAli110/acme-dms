# Acme DMS

Dealership management system: parts, stock, customers and documents for dealer groups. One deployment serves several
dealers from the same databases; each dealer has one or more locations ("rooftops").

| Dealer           | Locations                      |
| ---------------- | ------------------------------ |
| Northwind Motors | Northside, Riverside, Westgate |
| City Motors      | Central                        |

## Services

| Service          | Stack   |
| ---------------- | ------- |
| `identity-api`   | .NET 11 |
| `dealership-api` | NestJS  |
| `document-api`   | .NET 11 |
| `gateway-api`    | YARP    |
| `web`            | React   |

Postgres and RabbitMQ run in Docker. Aspire runs everything locally.

## Getting started

Prerequisites: Git, the GitHub CLI, Node.js 26 (`bun run dev` checks it), Bun, .NET 11 SDK, Docker Desktop, Aspire CLI.
`./setup.sh` (macOS) or `.\setup.ps1` (Windows, as administrator) installs them.
For lab 10's pull requests, once: `gh auth login`.

```bash
bun install
bun run dev      # Docker Desktop must be running; open the dashboard link it prints
                 # the seed resource loads the sample data on every start
```

Demo users, all with the password `Acme123!`:

| User                   | Dealer           | Location(s) and role                              |
| ---------------------- | ---------------- | ------------------------------------------------- |
| `sam@northwind.test`   | Northwind Motors | Northside + Riverside: Service Advisor            |
| `rita@northwind.test`  | Northwind Motors | Riverside + Westgate: Service Advisor             |
| `maria@northwind.test` | Northwind Motors | Northside + Riverside + Westgate: Service Manager |
| `tom@citymotors.test`  | City Motors      | Central: Service Manager                          |

## Commands

| Command                         | What it does                      |
| ------------------------------- | --------------------------------- |
| `bun run dev`                   | Start everything                  |
| `bun run start`                 | Start everything, in background   |
| `bun run stop`                  | Stop it                           |
| `bun run status`                | Every service, its state and URL  |
| `bun run logs dealership-api`   | One service's console output      |
| `bun run traces dealership-api` | One service's recent traces       |
| `bun run rebuild`               | Rebuild one .NET service          |
| `bun run resource`              | Stop or start one service         |
| `bun run reset`                 | Back to the sample data           |
| `bun run seed`                  | Add the sample data               |
| `bun run seed:bulk`             | Add 1.6M customers, for big lists |
| `bun run api`                   | Call the API as a demo user       |
| `bun run errors`                | Recent failed requests (traces)   |
| `bun run health`                | What is unhealthy, and why        |
| `bun run sql:explain`           | A query's plan (read-only)        |
| `bun run test`                  | Unit tests                        |
| `bun run coverage`              | Tests with coverage, per project  |
| `bun run lint`                  | Lint                              |
| `bun run typecheck`             | Type-check                        |
| `bun run format`                | Format                            |
| `bun run format:check`          | Check formatting only             |
| `bun run gate:fast`             | What CI checks, on changed code   |
| `bun run gate:slow`             | End-to-end tests of the web app   |
| `bun run docs:check`            | Docs still match the repository   |
| `bun run hooks`                 | Turn on the pre-commit check      |

## Licence

MIT. See [LICENSE](LICENSE).

PostgreSQL 19 uses a new data volume; restore older data through a logical dump/restore. Existing PostgreSQL 18 volumes are retained.

This refresh uses the approved one-time seven-day release-age exception; `bunfig.toml` retains the normal seven-day rule for future updates.

## Tenant placement and login

A dealer group is one company and one tenant; its rooftops are locations within that company. Each user account
belongs to one dealer company. There is no cross-company dealership chooser or switcher. Login uses shared identity:
each account has a globally unique login name, usually its email address. Contact email is communication data and may repeat within or across companies. Identity authenticates the specified login name, and its signed token fixes `dealer_id`.
The browser carries a session cookie; the gateway forwards the server-held token. A client cannot select a dealer
with a request header, query parameter or body. `x-location-id` selects only a location granted by that token.

Registration binds each account to its company and assigns a unique login name. Existing accounts retain their email
as their login name. If contact email is shared by accounts at different companies, they receive different login names;
passwords are checked for the specified account only. One common sign-in URL is sufficient. An optional
`/sign-in?login=<login-name>` link fills the name, never the password or permissions. No subdomain is required.

Identity owns the placement catalog, and dealership APIs/workers resolve profile references against server-controlled
configuration. Existing Northwind and City data remains on `shared`; dedicated placement does not remove dealer or
location filters. Identity, sessions and documents remain shared under their existing service ownership. Authenticated
requests validate placement before handlers and caches, and cached business values include the placement revision.

Aspire supplies a private catalog service key automatically. Deployments set matching `TenantCatalog__ServiceKey`
(identity) and `TENANT_CATALOG_KEY` (dealership APIs/workers). `TENANT_DATABASE_PROFILES` optionally supplies named
connection strings through deployment secrets. Active pool sets share a bounded connection budget; they are not
allocated once per dealer. Dedicated databases are provisioned/migrated explicitly and activated with a fenced cutover.

See the tenant configuration and cutover guide on `main`. Branch-specific exercise and query/filter behavior
is preserved; these changes do not copy final's completed export exercise into an earlier lab.

See [tenant placement validation and benchmark evidence](https://github.com/ZafarAli110/acme-dms/blob/final/docs/evidence/tenant-placement.md). Performance measurements cover final's application workload; this branch keeps its own workshop features and query behavior.
