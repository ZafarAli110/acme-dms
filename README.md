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

See [tenant configuration and cutover](docs/tenant-placement.md). Branch-specific exercise and query/filter behavior
is preserved; these changes do not copy final's completed export exercise into an earlier lab.

## Setup

Once: open a terminal, get the code, run the setup script, check. The script installs everything Acme DMS needs and skips
anything you already have, so it is safe to run again.

### 1. Open a terminal

- **Windows:** press the Windows key, type **PowerShell**, right-click **Windows PowerShell** and choose **Run as
  administrator** (the setup installs Docker Desktop and WSL 2, which need it). Use this same window for steps 2 and 3.
- **macOS:** press Cmd+Space, type **Terminal**, press Enter.

### 2. Get the code

If you do not have Git yet (`git --version` says it is not found), install it first:

- **Windows:** `winget install --id Git.Git --exact`, then close the window and open a new administrator PowerShell
- **macOS:** `xcode-select --install`, and accept the dialog

Then clone the repository and go into it. This puts it in a folder called `acme-dms` in your home folder:

```bash
cd ~
git clone https://github.com/ZafarAli110/acme-dms.git
cd acme-dms
```

### 3. Run the setup

In the same terminal, inside the `acme-dms` folder:

- **Windows** (the administrator PowerShell). It opens in `C:\Windows\System32`, so first check you are in the
  `acme-dms` folder: `pwd` should end in `\acme-dms`. If the code is somewhere else, go there first, for example
  `cd D:\Work\acme-dms`. Then:
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\setup.ps1
  ```
  It uses `winget` for fnm, the .NET SDK and Docker Desktop (installing WSL 2 first if it is missing), the official
  installers for Bun and the Aspire CLI, adds each to your `PATH`, and switches fnm on in your PowerShell profile. If
  it installed Docker Desktop or WSL 2, **restart Windows once**.
- **macOS** (Terminal):
  ```bash
  ./setup.sh
  ```
  It uses Homebrew (installing it first if needed) for fnm, the .NET SDK and Docker Desktop, the official installers
  for Bun and the Aspire CLI, and adds the `PATH` and fnm lines to `~/.zshrc` (or `~/.bash_profile` for bash). It may
  ask for your password.

What it installs:

| Tool                                                  | Version | Check              |
| ----------------------------------------------------- | ------- | ------------------ |
| Git                                                   | recent  | `git --version`    |
| GitHub CLI (`gh`)                                     | recent  | `gh --version`     |
| Node.js, through [fnm](https://github.com/Schniz/fnm) | 26      | `node -v`          |
| Bun                                                   | 1.4.5+  | `bun -v`           |
| .NET SDK (the SDK, not just the runtime)              | 11      | `dotnet --version` |
| Docker Desktop                                        | current | `docker info`      |
| Aspire CLI                                            | 17.0    | `aspire --version` |

**Node.js comes through fnm, so a Node you already have is not touched.** Inside this folder fnm switches to the Node in
`.nvmrc` (26, the current LTS) on its own; everywhere else you keep the version you had. The script checks this at
the end. `bun run dev` and `bun run gate:fast` refuse to start on any other Node and say how to install the right one.

### 4. Check

Open a **new** terminal (so it sees the new `PATH`; on Windows an ordinary PowerShell is fine from now on), go to the
folder with `cd ~/acme-dms`, and run the check commands from the table. The tests use Docker too: dealership-api's
tests run against a real Postgres that [Testcontainers](https://testcontainers.com) starts in Docker for each run.

### 5. Sign in to GitHub

Lab 10's agents open a pull request and comment on it with the GitHub CLI, so it needs your account. Once:

```bash
gh auth login   # GitHub.com, HTTPS, log in with a web browser
```

The same in PowerShell. A pull request needs a repository you can push to: on a clone of this one, lab 10's run
stops at the push. To go all the way, push your clone to a repository of your own and make that `origin`.

## Run it

**Start Docker Desktop first, and wait until it says it is running** (Windows: from the Start menu; macOS:
`open -a Docker`). `bun run dev` starts Postgres, RabbitMQ and the other containers in Docker; without it they never
start. Then, in a terminal:

```bash
cd ~/acme-dms
bun run dev          # = aspire run (Docker Desktop must be running)
```

The first run takes a few minutes: it builds the .NET projects and pulls the container images.

1. Open the **Dashboard** link the terminal prints (`http://localhost:15090/login?t=…`). The token in it logs you in.
2. Wait until every resource is **Running** and **Healthy**.
3. The **seed** resource loads the sample data once everything is up, then shows **Finished**. It runs on every start
   and reuses what is already there, so nothing is duplicated; `bun run seed` runs it by hand.
4. Open the **web** URL and sign in (the form is pre-filled with `sam`). The gateway is always at
   `http://localhost:5200`.
5. Press **Ctrl+C** in the first terminal to stop everything.

`bun run reset` puts the data back to the seeded state at any time (parts, stock, photos, customers and queues; users
are kept).

**Local credentials** (development only):

| What                 | Username        | Password   |
| -------------------- | --------------- | ---------- |
| Postgres             | `acme`          | `acme`     |
| RabbitMQ (UI + AMQP) | `acme`          | `acme`     |
| Demo users           | see table above | `Acme123!` |

One Postgres server holds every service's database, all with that login:

| Database     | Owned by       | Holds                                                                   |
| ------------ | -------------- | ----------------------------------------------------------------------- |
| `identity`   | identity-api   | dealers, locations, users and their roles, refresh tokens, signing keys |
| `dealership` | dealership-api | parts, bins, stock, photos, customers, and exports (lab 09-after on)    |
| `documents`  | document-api   | stored files, their variants, the outbox                                |
| `gateway`    | gateway-api    | the browsers' sign-in sessions: each one's tokens and its renewal lease |

Its address is the `postgres` resource in the dashboard. `bun run reset` leaves `identity` and `gateway` alone, so you
stay signed in.

**Swagger** (in development only): every service has Swagger UI at `/swagger` on its own URL. Click the service's URL in
the dashboard and add `/swagger`. Get a token with `POST /v1/tokens` on identity-api, then use **Authorize**.
dealership-api also needs the `x-location-id` header.

**identity-api's signing keys** are kept encrypted in its database, with ASP.NET Data Protection keys that live outside
it: in development, a folder in your user profile (`acme-dms/identity-api/data-protection-keys` under the local
application data folder: `~/Library/Application Support` on macOS, `%LOCALAPPDATA%` on Windows, `~/.local/share` on
Linux). Deleting that folder costs nothing worse than one renewal: identity-api replaces a signing key it can no longer
open.

## Look around a running system

The dashboard's **Traces** tab follows each request from the gateway through every service it touches.
**Structured** shows every log line with its correlation id and trace id.

From a second terminal (repo root, while `bun run dev` is running):

| Command                                             | What it shows                                                          |
| --------------------------------------------------- | ---------------------------------------------------------------------- |
| `bun run status`                                    | every resource, its state and URL                                      |
| `bun run health`                                    | what is not healthy, its last log lines, and the likely fix            |
| `bun run start` / `bun run stop`                    | start the whole system in the background / stop it                     |
| `bun run rebuild identity-api`                      | rebuild one .NET service after a change (the rest reload themselves)   |
| `bun run resource dealership-api stop`              | stop one service (or `start`, `restart`): how the rest copes           |
| `bun run logs dealership-api`                       | console output of one service                                          |
| `bun run traces dealership-api`                     | recent traces of one service                                           |
| `bun run errors`                                    | only failed (5xx) traces, across all services                          |
| `bun run sql:explain "select …"`                    | how Postgres runs one query: its plan, rows and time (read-only)       |
| `bun run api as rita GET /api/identity/v1/users/me` | call the system as a demo user (see below)                             |
| `bun run seed`                                      | add the sample parts, stock, photos, customers                         |
| `bun run seed:bulk`                                 | add 1.6M customers at Northside, 400k at Riverside, 250k at Westgate   |
| `bun run reset`                                     | empty business data and queues, reset demo users' locations, then seed |

`bun run api` signs in as a demo user, starts at their default location (or the one given with `--location`), and
calls the gateway as a script does: with an access token of its own (`POST /api/identity/v1/tokens`), which the gateway
passes on unchanged. The web app sends a session cookie instead, and the gateway adds the same kind of token:

```bash
bun run api as maria --location riverside GET /api/dealership/v1/stock
bun run api as rita GET /api/dealership/v1/customers
bun run api as sam GET "/api/dealership/v1/parts?search=brake"
bun run api as maria POST /api/dealership/v1/parts '{"partNumber":"BRK-PAD-009","description":"Pads","unitPrice":45}'
bun run api as rita --lang fr POST /api/dealership/v1/customers '{"surname":""}'   # messages in French
```

## Everyday commands

Every project, in either language, has the same targets, run through [Nx](https://nx.dev).

| Command                           | What it does                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `bun run dev`                     | Start everything under Aspire                                                              |
| `bun run typecheck`               | Type-check every project (TypeScript and .NET)                                             |
| `bun run lint`                    | Lint every project (oxlint, .NET analyzers)                                                |
| `bun run test`                    | Run every project's unit tests                                                             |
| `bun run coverage`                | Every project's tests with coverage: one table of lines run, reports in `coverage/`        |
| `bun run format`                  | Format TypeScript, JSON and Markdown                                                       |
| `bun run format:check`            | Check the formatting without changing any file (what CI runs)                              |
| `bun run gate:fast`               | Format check, lint, typecheck and tests for the projects changed since your branch started |
| `bun run docs:check`              | The docs still match the repository: every command listed, every path and link real        |
| `bun run gate:slow`               | End-to-end tests of the web app (Playwright, installed Chrome), against the running system |
| `bunx nx test @acme/identity-api` | One target for one project                                                                 |

| Target      | TypeScript        | .NET                                    |
| ----------- | ----------------- | --------------------------------------- |
| `format`    | `bun fmt --check` | `dotnet format whitespace`              |
| `lint`      | `oxlint`          | `dotnet build -warnaserror` (analyzers) |
| `typecheck` | `tsc` (TS 7)      | `dotnet build`                          |
| `test`      | Vitest            | MSTest + Moq                            |

**VS Code:** open the repository folder. It offers the extensions in `.vscode/extensions.json` (C# Dev Kit, oxlint, so
lint errors show as you type, EditorConfig, Bun, Playwright) and opens `AcmeDms.slnx`, so every C# project loads.

Every commit runs a quick check of the staged files first (`.githooks/pre-commit`, switched on by the setup script;
`bun run hooks` if you set up before it existed): formatting, oxlint with each project's import rules, and C#
whitespace. Then `.githooks/commit-msg` refuses a message whose first line is over 100 characters. CI runs every
check on `main`, every `lab/` branch and every pull request.

Every service, the gateway included, answers `GET /v1/system/health` in the same shape, which Aspire polls:

```json
{ "service": "dealership-api", "status": "ok", "version": "26.11.0", "databaseReachable": true }
```

`status` is `degraded` when the service cannot reach its database; the gateway's is its sessions database. The version
is set once, in the root `package.json`: .NET reads it through `Directory.Build.props`, and dealership-api's build
writes it in.

## Conventions

**Business handlers (every service).** One use case = one handler.

```
controller ──► handler interface (abstractions) ──► handler (business logic) ──► persistence
```

- One controller per resource, reads and writes apart (`PartController`, `PartCommandController`). Controllers are
  thin: each action reads the request, calls one handler, and returns its result.
- Handler interfaces live in _business-logic-abstractions_, implementations in _business-logic_. In NestJS each
  interface comes with a DI token, because Nest cannot inject interfaces (e.g. `GET_USER_CONTEXT_QUERY_HANDLER`).
- Names: verb first, `GetPartQueryHandler` for reads, `CreatePartCommandHandler` for writes, `I…` for the interface;
  one public method, `executeAsync` / `ExecuteAsync`. Anything asynchronous ends in `Async`.
- Layer rules are enforced: by project references in .NET, and by import rules in
  `backend/dealership-api/.oxlintrc.json` (for example, a controller may not import `persistence/`).

**Who is calling.** Every request except health checks needs a bearer token from identity-api; for the web app the
gateway adds it from the browser's session cookie. The selected location
travels in the `x-location-id` header, and services refuse locations the token does not grant. Handlers receive the
user context (user, dealer, location, permissions) explicitly. Code checks **permissions, never role names**.

**Routes.** Services use `/v1/<resource>`. The gateway adds the service prefix: `/api/dealership/v1/...`. A `201 Created`
carries `Location` relative to the service (`/v1/customers/{id}`), and the gateway adds its prefix back on the way
out. Every answer is `Cache-Control: no-store`: it is one dealer's data for one signed-in user.

**Errors.** Every error from every service is RFC 9457 problem details (`application/problem+json`) with the same
fields: `type` (`urn:acme:error:…`), `title`, `status`, `detail`, `instance`, `location`, `userId`, `traceId`,
`timestamp`. Paste the `traceId` into the dashboard's search to see the whole request.

**Correlation.** Send `x-correlation-id` to follow a request through the logs; without one, the trace id is used. It is
echoed in every response and attached to every log line.

**DTOs are contracts.** Every field is always present; a missing value is `null`, never left out.

**Style.**

- Private fields start with `_`; methods never do.
- Constructor injection assigns explicit backing fields (`this._x = x;`), in TypeScript and C# alike.
- Folders are named for what they hold. No `common`, `utils` or `helpers`.
- Tests: `__test__/` folders next to the code in TypeScript; `tests/` projects in .NET.

## Running outside development

Development needs none of this. Anywhere else, set:

| Setting                          | Service        | What it is                                                                                                                                                        |
| -------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DataProtection__KeysPath`       | identity-api   | a folder outside its database, shared by every instance (in production, a key vault), for the keys that encrypt its signing keys. It refuses to start without one |
| `ForwardedHeaders__KnownProxies` | gateway-api    | the addresses of the load balancers in front of it, so the sign-in limit counts each person, not the balancer                                                     |
| `EXPORT_LINK_KEY`                | dealership-api | the key that signs export download links (lab 09-export-final and `final`); required unless `NODE_ENV` is unset, `development` or `test`                          |

Every service applies its own migrations as it starts. Only Development gets the demo dealers, users and data.
If identity-api ever cannot open the signing key in use (its Data Protection keys were lost), `docs/ARCHITECTURE.md`,
"A key no instance can open", gives the way out.

## Where to find what

| Path                                                                                  | What                                                                                                 |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `docs/ARCHITECTURE.md`                                                                | services, layers, and how they fit together                                                          |
| `docs/standards/`                                                                     | the rules: handlers, errors, messaging, uploads, dealers and locations, database, money, web, coding |
| `docs/contracts.md`                                                                   | what services promise each other: the health response, RabbitMQ messages and queues                  |
| [Acme Tracker](https://github.com/ZafarAli110/acme-tracker)                           | the backlog: a separate repository, at http://localhost:4100 when it is running                      |
| `CLAUDE.md`, `.claude/`, `.mcp.json`                                                  | the Claude Code harness (lab branches and `final`, see [Branches](#branches))                        |
| [docs/HARNESS.md](https://github.com/ZafarAli110/acme-dms/blob/final/docs/HARNESS.md) | every piece of the harness, when it runs and the lab that added it (lab 10 and `final`)              |
| `docs/evidence/`, `docs/qa/`, `docs/lessons/`                                         | what `/verify-ticket`, `/qa-ticket` and `/write-retro` write (from labs 07, 09)                      |
| `.ai-plans/`                                                                          | one plan per ticket, from `plan-template.md` (from lab 08); example plans on `final`                 |
| `.ai-observability/`                                                                  | what `bun run audit` writes: drift and cost of the agent's sessions (`final`)                        |
| `.github/workflows/ci.yml`                                                            | CI: format, lint, typecheck and test on every pull request                                           |
| `.github/workflows/windows-setup.yml`                                                 | `setup.ps1` on a fresh Windows machine, then the checks on Windows (weekly, and when setup changes)  |

## Troubleshooting

| Problem                                         | Fix                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `aspire: command not found`                     | Open a new terminal. If you installed it with `dotnet tool install -g Aspire.Cli`, add `~/.dotnet/tools` (macOS) or `%USERPROFILE%\.dotnet\tools` (Windows) to `PATH`. The .NET build needs it too.                                                                                                                                                                                                          |
| `You must install .NET to run this application` | .NET is in a non-standard place (e.g. `brew install dotnet`). Set `DOTNET_ROOT`, e.g. `export DOTNET_ROOT=/opt/homebrew/opt/dotnet/libexec`, or use the official installer.                                                                                                                                                                                                                                  |
| Containers never start                          | Start Docker Desktop and wait until it says it is running (`docker info` answers).                                                                                                                                                                                                                                                                                                                           |
| `password authentication failed` for Postgres   | An old data volume has a different password. Stop the app, remove the volume (`docker volume ls`, then `docker volume rm <name>`), and start again.                                                                                                                                                                                                                                                          |
| A .NET change does not show up                  | Restarting a resource does not rebuild it. Run `dotnet build` on that project, then restart it in the dashboard, or stop and run `bun run dev` again. TypeScript services rebuild on save.                                                                                                                                                                                                                   |
| Signing in says "Too many requests"             | identity-api allows 10 sign-ins a minute from one address. Running the whole end-to-end suite signs in more often than that from your machine: wait a minute and run the failed tests again (`--last-failed`).                                                                                                                                                                                               |
| Signing in answers 503                          | The gateway cannot reach identity-api: check it is Healthy (`bun run health`). A signed-in person keeps working while their token lasts.                                                                                                                                                                                                                                                                     |
| `bun run seed` says it cannot find the gateway  | Start the system first (`bun run dev`) and wait until everything is Healthy.                                                                                                                                                                                                                                                                                                                                 |
| `bun run dev` says packages are not installed   | You switched to a branch that adds a package (lab 09-after does). Run `bun install`, then start again.                                                                                                                                                                                                                                                                                                       |
| A photo stays `pending`, or times out           | Check `bun run errors` and the RabbitMQ UI (the `rabbitmq` URL in the dashboard, user `acme`/`acme`): a message in a `*.dlq` queue tells you which consumer gave up and why. After 10 minutes the photo is marked timed out: remove it and add it again.                                                                                                                                                     |
| A warning about messages in a dead-letter queue | Read why they failed in the RabbitMQ UI and fix that. Then send them back: dealership-api: in `backend/dealership-api`, `RABBITMQ_URL=<amqp address> bun run replay:dead-letters` (PowerShell: `$env:RABBITMQ_URL = "<amqp address>"; bun run replay:dead-letters`), the address being the `rabbitmq` connection string in the dashboard; document-api: run it once with the argument `replay-dead-letters`. |
| A resource is Unhealthy, or keeps restarting    | `bun run health`: it names the resource, prints its last log lines and, for a known cause, the fix. The same lines are on the dashboard: click the resource, then **Console logs**.                                                                                                                                                                                                                          |
| `bun add` finds no version old enough           | The version you asked for is less than 7 days old (`minimumReleaseAge` in `bunfig.toml`). Take the one before it. For a security fix, list the package in `minimumReleaseAgeExcludes` in the same commit and say why.                                                                                                                                                                                        |
| Port already in use                             | Another `aspire run` is still running: `aspire stop`, or close the other terminal.                                                                                                                                                                                                                                                                                                                           |

## Licence

MIT. See [LICENSE](LICENSE).

PostgreSQL 19 uses a new data volume; restore older data through a logical dump/restore. Existing PostgreSQL 18 volumes are retained.

This refresh uses the approved one-time seven-day release-age exception; `bunfig.toml` retains the normal seven-day rule for future updates.
