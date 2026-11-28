// Acme DMS local environment. `aspire run` starts everything below and prints the dashboard URL.
var builder = DistributedApplication.CreateBuilder(args);
var tenantCatalogKey = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));

// Development-only credentials, deliberately simple and fixed so people and tools can connect (see README).
var username = builder.AddParameter("dev-username", "acme");
var password = builder.AddParameter("dev-password", "acme", secret: true);

// Infrastructure (containers)
var postgres = builder.AddPostgres("postgres", username, password).WithImageTag("19.0").WithDataVolume("acme-dms-postgres19-workshop-data");
var identityDb = postgres.AddDatabase("identity");
var dealershipDb = postgres.AddDatabase("dealership");
var documentsDb = postgres.AddDatabase("documents");
// The gateway's own: the browsers' sign-ins (the gateway is the web app's backend, see docs/ARCHITECTURE.md).
var gatewayDb = postgres.AddDatabase("gateway");

var rabbitmq = builder.AddRabbitMQ("rabbitmq", username, password).WithManagementPlugin();

// Services
var identityApi = builder.AddDotnetProject("identity-api", "../../backend/identity-api/src/Acme.Identity.Service/Acme.Identity.Service.csproj")
    .WithHttpHealthCheck("/v1/system/health")
    .WithEnvironment("TenantCatalog__ServiceKey", tenantCatalogKey)
    .WithReference(identityDb)
    .WaitFor(identityDb);

var documentApi = builder.AddDotnetProject("document-api", "../../backend/document-api/src/Acme.Documents.Service/Acme.Documents.Service.csproj")
    .WithHttpHealthCheck("/v1/system/health")
    .WithReference(documentsDb)
    .WithReference(rabbitmq)
    .WithReference(identityApi)
    .WaitFor(documentsDb)
    .WaitFor(rabbitmq)
    .WaitFor(identityApi);

// The Bun apps run as plain executables: `bun install` at the repo root already installs every workspace.
var dealershipApi = builder.AddExecutable("dealership-api", "bun", "../../backend/dealership-api", "run", "dev")
    .WithHttpEndpoint(env: "PORT")
    .WithHttpHealthCheck("/v1/system/health")
    .WithOtlpExporter()
    .WithEnvironment("TENANT_CATALOG_KEY", tenantCatalogKey)
    .WithEnvironment("TENANT_DATABASE_PROFILES", builder.Configuration["TENANT_DATABASE_PROFILES"] ?? "{}")
    .WithReference(dealershipDb)
    .WithReference(rabbitmq)
    .WithReference(identityApi)
    .WithReference(documentApi)
    .WaitFor(dealershipDb)
    .WaitFor(rabbitmq)
    .WaitFor(identityApi)
    .WaitFor(documentApi);

// Runs the exports dealership-api queues (the export_jobs table): a process of its own, so a big export never slows the
// API down. It waits for the API, which applies the database migrations when it starts and builds the bundle this runs
// (dist/worker.js). Both use the same EXPORT_DIR default (the temp folder of this machine): the worker writes a file,
// the API serves it.
builder.AddExecutable("export-worker", "bun", "../../backend/dealership-api", "run", "worker")
    .WithOtlpExporter()
    .WithEnvironment("TENANT_DATABASE_PROFILES", builder.Configuration["TENANT_DATABASE_PROFILES"] ?? "{}")
    .WithEnvironment("TENANT_CATALOG_KEY", tenantCatalogKey)
    .WithReference(identityApi)
    .WithReference(dealershipDb)
    .WaitFor(dealershipApi);

// The single entry point for the web app: /api/<service>/... is routed to that service with the prefix removed.
var gateway = builder.AddDotnetProject("gateway-api", "../../backend/gateway-api/src/Acme.Gateway.Service/Acme.Gateway.Service.csproj")
    .WithHttpHealthCheck("/v1/system/health")
    .WithReference(identityApi)
    .WithReference(dealershipApi.GetEndpoint("http"))
    .WithReference(documentApi)
    .WithReference(gatewayDb)
    .WaitFor(gatewayDb)
    .WaitFor(identityApi)
    .WaitFor(dealershipApi)
    .WaitFor(documentApi);

// The sample data (scripts/seed.ts), loaded through the gateway once everything is up. It runs on every start and is
// safe to: it reuses what is already there. `bun run seed` runs the same script by hand.
builder.AddExecutable("seed", "bun", "../..", "scripts/seed.ts")
    .WithReference(gateway)
    .WaitFor(gateway);

builder.AddExecutable("web", "bun", "../../web", "run", "dev")
    .WithHttpEndpoint(env: "PORT")
    .WithExternalHttpEndpoints()
    .WithReference(gateway)
    .WaitFor(gateway);

await builder.Build().RunAsync();
