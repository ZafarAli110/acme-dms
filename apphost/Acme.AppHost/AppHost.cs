using Microsoft.Extensions.Hosting;

// Acme DMS local environment. `aspire run` starts everything below and prints the dashboard URL.
var builder = DistributedApplication.CreateBuilder(args);

const string IdentityProject = "../../backend/identity-api/src/Acme.Identity.Service/Acme.Identity.Service.csproj";
const string DocumentsProject = "../../backend/document-api/src/Acme.Documents.Service/Acme.Documents.Service.csproj";
const string GatewayProject = "../../backend/gateway-api/src/Acme.Gateway.Service/Acme.Gateway.Service.csproj";

// Development-only credentials, deliberately simple and fixed so people and tools can connect (see README).
var username = builder.AddParameter("dev-username", "acme");
var password = builder.AddParameter("dev-password", "acme", secret: true);

// Infrastructure (containers)
// Room for every instance's pool: each dealership-api holds up to DATABASE_MAX_CONNECTIONS (17) plus 5 control connections, and the .NET services
// their own. Postgres allows 100 by default.
// pg_stat_statements: Postgres's own record of which statements took its time (`bun run sql:top`). Loaded at start, so
// it is an argument here; managed Postgres (Azure, RDS, Cloud SQL) offers the same extension.
// A new major version gets its own volume; PostgreSQL 18 data must be dumped/restored, never opened by 19.
var postgres = builder.AddPostgres("postgres", username, password)
    .WithImageTag("19.0")
    .WithDataVolume("acme-dms-postgres19-data")
    .WithArgs("-c", "max_connections=300")
    .WithArgs("-c", "shared_preload_libraries=pg_stat_statements")
    .WithArgs("-c", "pg_stat_statements.track=top");
// start:prod gives Postgres the memory a production server would (about a quarter of the machine's; Docker's VM has
// 8 GB here): with the container's 128 MB of shared_buffers, the customers table and its indexes (3.4 GB at the bulk
// sizes) were read again from outside Postgres on nearly every search ("ackroyd": 8,232 of 10,800 pages, ACME-129).
// `bun run dev` keeps the defaults, so a smaller machine still runs it.
if (builder.Configuration["ACME_PRODUCTION_LIKE"] == "1")
{
    postgres
        .WithArgs("-c", "shared_buffers=2GB")
        .WithArgs("-c", "effective_cache_size=5GB")
        .WithArgs("-c", "work_mem=16MB");
}
var tenantCatalogKey = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
var identityDb = postgres.AddDatabase("identity");
// Retained as the legacy cutover source and platform health database; business requests never route here.
var dealershipDb = postgres.AddDatabase("dealership");
var northwindDb = postgres.AddDatabase("tenant-northwind", "dealership_northwind");
var cityDb = postgres.AddDatabase("tenant-city", "dealership_city");
var documentsDb = postgres.AddDatabase("documents");
// The gateway's own: the browsers' sign-ins (the gateway is the web app's backend, see docs/ARCHITECTURE.md).
var gatewayDb = postgres.AddDatabase("gateway");

var rabbitmq = builder.AddRabbitMQ("rabbitmq", username, password).WithManagementPlugin();

// `bun run start:prod` (scripts/start-production-like.ts): the same system run as production runs it, to measure it.
// The Bun apps run their built bundle once instead of watching and rebuilding, the .NET services their Release build,
// the web app its production build, and logs say warnings and errors only. Development settings stay (demo users, dev
// credentials, plain HTTP).
var productionLike = builder.Configuration["ACME_PRODUCTION_LIKE"] == "1";

// `bun run start:prod --load-test`: the limits per address lifted, so `bun run load-test` can sign 200 people in and send
// thousands of requests a second from this one machine, which those limits exist to stop. The share per sign-in stays: a
// 429 in the load test still means one person asked for more than a person would. Never in production, where the load
// comes from many addresses and these limits are what stop one of them flooding the rest.
var loadTest = productionLike && builder.Configuration["ACME_LOAD_TEST"] == "1";

// Services. Aspire manages the .NET projects in `bun run dev` (`bun run rebuild` after a change). Production-like
// mode runs their Release assemblies on fixed ports (ReleaseBuild, at the end of this file).
IResourceBuilder<IResourceWithServiceDiscovery> identityApi = productionLike
    ? IdentityApi(ReleaseBuild("identity-api", IdentityProject, port: 5270))
    : IdentityApi(builder.AddDotnetProject("identity-api", IdentityProject));

IResourceBuilder<T> IdentityApi<T>(IResourceBuilder<T> service)
    where T : IResourceWithServiceDiscovery, IResourceWithEnvironment, IResourceWithWaitSupport
{
    service
        .WithHttpHealthCheck("/v1/system/health")
        .WithEnvironment("TenantCatalog__ServiceKey", tenantCatalogKey)
        .WithReference(identityDb)
        .WaitFor(identityDb);
    if (loadTest)
    {
        service.WithEnvironment("RateLimits__SignInPerMinute", "100000");
    }

    return service;
}

IResourceBuilder<IResourceWithServiceDiscovery> documentApi = productionLike
    ? DocumentApi(ReleaseBuild("document-api", DocumentsProject, port: 5280))
    : DocumentApi(builder.AddDotnetProject("document-api", DocumentsProject));

IResourceBuilder<T> DocumentApi<T>(IResourceBuilder<T> service)
    where T : IResourceWithServiceDiscovery, IResourceWithEnvironment, IResourceWithWaitSupport =>
    service
        .WithHttpHealthCheck("/v1/system/health")
        .WithReference(documentsDb)
        .WithReference(rabbitmq)
        .WithReference(identityApi)
        .WaitFor(documentsDb)
        .WaitFor(rabbitmq)
        .WaitFor(identityApi);

// Schema provisioning and the offline legacy copy complete before any business API/consumer/worker starts.
// New companies remain moving/unassigned until their own database is configured and provisioned.
var tenantDatabases = builder.AddExecutable("tenant-databases", "bun", "../../backend/dealership-api", "scripts/provision-tenants.ts")
    .WithEnvironment("TENANT_DATABASE_PROFILES", builder.Configuration["TENANT_DATABASE_PROFILES"] ?? "{}")
    .WithEnvironment("TENANT_DATABASE_ASSIGNMENTS", builder.Configuration["TENANT_DATABASE_ASSIGNMENTS"] ?? "{\"10000000-0000-0000-0000-000000000001\":\"northwind\",\"10000000-0000-0000-0000-000000000002\":\"city\"}")
    .WithEnvironment("TENANT_ALLOW_LEGACY_CUTOVER", builder.Environment.IsDevelopment() ? "1" : "0")
    .WithReference(identityDb)
    .WithReference(dealershipDb)
    .WithReference(northwindDb)
    .WithReference(cityDb)
    .WaitFor(identityApi)
    .WaitFor(northwindDb)
    .WaitFor(cityDb);

// One key signs every export download link for all dealership-api copies: a link one copy made must open on whichever
// copy the gateway sends the download to. A deployment sets EXPORT_LINK_KEY; here it lasts until the next start.
var exportLinkKey = builder.Configuration["EXPORT_LINK_KEY"] ?? Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));

// The Bun apps run as plain executables: `bun install` at the repo root already installs every workspace.
// In start:prod every service listens on its own port with nothing in between, as in production: by default Aspire puts
// its own proxy (dcp) in front of each endpoint, and under a load test that proxy, not the system, was the limit (at 800
// requests a second it used most of a core while connections sat waiting, ACME-129). In `bun run dev` the proxy stays:
// it lets a service restart on a rebuild without the others noticing.
const int DealershipApiPort = 5301;
// The web server's port in start:prod (ACME-130): fixed, as it is not behind Aspire's proxy there.
const int WebPort = 5100;
var dealershipApi = builder.AddExecutable("dealership-api", "bun", "../../backend/dealership-api", "run", productionLike ? "serve" : "dev")
    .WithEnvironment("DATABASE_READ_DRIVER", builder.Configuration["DATABASE_READ_DRIVER"] ?? "pg")
    .WithEnvironment("TENANT_DATABASE_PROFILES", builder.Configuration["TENANT_DATABASE_PROFILES"] ?? "{}")
    .WithEnvironment("TENANT_DATABASE_WEIGHTS", builder.Configuration["TENANT_DATABASE_WEIGHTS"] ?? "{\"northwind\":9,\"city\":1}")
    .WithEnvironment("TENANT_CATALOG_KEY", tenantCatalogKey)
    .WithEnvironment("EXPORT_LINK_KEY", exportLinkKey)
    .WithHttpEndpoint(port: productionLike ? DealershipApiPort : null, env: "PORT", isProxied: !productionLike)
    .WithHttpHealthCheck("/v1/system/health")
    .WithOtlpExporter()
    .WithReference(dealershipDb)
    .WithReference(northwindDb)
    .WithReference(cityDb)
    .WaitForCompletion(tenantDatabases)
    .WithReference(rabbitmq)
    .WithReference(identityApi)
    .WithReference(documentApi)
    .WaitFor(dealershipDb)
    .WaitFor(rabbitmq)
    .WaitFor(identityApi)
    .WaitFor(documentApi);

// More copies of dealership-api for more load (DEALERSHIP_API_INSTANCES=4 bun run dev; one by default). The service keeps
// nothing between requests, so any copy can answer any request: Node runs JavaScript on one core per process, and more
// processes use the other cores (and, in production, other machines). The copies run the bundle the first one builds
// and restart on its rebuilds; they wait for it, so the database is migrated before they start (the migration lock
// makes even a race safe). The gateway spreads requests across all of them.
var instances = int.TryParse(builder.Configuration["DEALERSHIP_API_INSTANCES"], out var wanted) ? Math.Max(1, wanted) : 1;
var dealershipApiReplicas = Enumerable.Range(2, instances - 1)
    .Select(number => builder.AddExecutable($"dealership-api-{number}", "bun", "../../backend/dealership-api", productionLike ? ["run", "start"] : ["run", "dev", "replica"])
        .WithEnvironment("DATABASE_READ_DRIVER", builder.Configuration["DATABASE_READ_DRIVER"] ?? "pg")
        .WithEnvironment("TENANT_DATABASE_PROFILES", builder.Configuration["TENANT_DATABASE_PROFILES"] ?? "{}")
        .WithEnvironment("TENANT_DATABASE_WEIGHTS", builder.Configuration["TENANT_DATABASE_WEIGHTS"] ?? "{\"northwind\":9,\"city\":1}")
        .WithEnvironment("TENANT_CATALOG_KEY", tenantCatalogKey)
        .WithEnvironment("EXPORT_LINK_KEY", exportLinkKey)
        .WithHttpEndpoint(port: productionLike ? DealershipApiPort + number - 1 : null, env: "PORT", isProxied: !productionLike)
        .WithHttpHealthCheck("/v1/system/health")
        .WithOtlpExporter()
        .WithReference(dealershipDb)
        .WithReference(northwindDb)
        .WithReference(cityDb)
        .WithReference(rabbitmq)
        .WithReference(identityApi)
        .WithReference(documentApi)
        .WaitFor(dealershipApi))
    .ToList();

// Runs the exports dealership-api queues (the export_jobs table): a process of its own, so a big export never slows the
// API down. It waits for the API, which applies the database migrations when it starts and builds the bundle this runs
// (dist/worker.js). Both use the same EXPORT_DIR default (the temp folder of this machine): the worker writes a file,
// the API serves it.
builder.AddExecutable("export-worker", "bun", "../../backend/dealership-api", "run", productionLike ? "start:worker" : "worker")
    .WithOtlpExporter()
    .WithEnvironment("TENANT_DATABASE_PROFILES", builder.Configuration["TENANT_DATABASE_PROFILES"] ?? "{}")
    .WithEnvironment("TENANT_DATABASE_WEIGHTS", builder.Configuration["TENANT_DATABASE_WEIGHTS"] ?? "{\"northwind\":9,\"city\":1}")
    .WithEnvironment("TENANT_CATALOG_KEY", tenantCatalogKey)
    .WithReference(identityApi)
    .WithReference(dealershipDb)
    .WithReference(northwindDb)
    .WithReference(cityDb)
    .WaitFor(dealershipApi);

// The single entry point for the web app: /api/<service>/... is routed to that service with the prefix removed.
IResourceBuilder<IResourceWithServiceDiscovery> gateway = productionLike
    ? GatewayApi(ReleaseBuild("gateway-api", GatewayProject, port: 5200))
    : GatewayApi(builder.AddDotnetProject("gateway-api", GatewayProject));

IResourceBuilder<T> GatewayApi<T>(IResourceBuilder<T> service)
    where T : IResourceWithServiceDiscovery, IResourceWithEnvironment, IResourceWithWaitSupport
{
    service
        .WithHttpHealthCheck("/v1/system/health")
        .WithReference(identityApi)
        .WithReference(dealershipApi.GetEndpoint("http"))
        .WithReference(documentApi)
        .WithReference(gatewayDb)
        .WaitFor(gatewayDb)
        .WaitFor(identityApi)
        .WaitFor(dealershipApi)
        .WaitFor(documentApi);
    // Every further copy under the same service name: service discovery gives the gateway's proxy one destination each.
    for (var index = 0; index < dealershipApiReplicas.Count; index++)
    {
        service.WithEnvironment($"services__dealership-api__http__{index + 1}", dealershipApiReplicas[index].GetEndpoint("http"));
    }

    if (loadTest)
    {
        service
            .WithEnvironment("RateLimit__AddressBurst", "1000000")
            .WithEnvironment("RateLimit__AddressRequestsPerSecond", "1000000");
    }

    return service;
}

// The sample data (scripts/seed.ts), loaded through the gateway once everything is up. It runs on every start and is
// safe to: it reuses what is already there. `bun run seed` runs the same script by hand.
builder.AddExecutable("seed", "bun", "../..", "scripts/seed.ts")
    .WithReference(gateway)
    .WaitFor(gateway);

var web = productionLike
    ? builder.AddExecutable("web", "bun", "../..", "scripts/serve-web.ts")
    : builder.AddExecutable("web", "bun", "../../web", "run", "dev");
// HTTPS, with the ASP.NET Core development certificate, so the browser holds the sign-in under the rules it does live
// and gets HTTP/2 (ACME-130). scripts/check-certificate.ts checks it is trusted before every start and writes it, with
// its key, to .certs/ (ignored by git); Aspire's own certificate APIs are still experimental in 13.6. The gateway stays
// plain HTTP behind the web server, as behind a load balancer live.
var certificates = Path.GetFullPath(Path.Combine(builder.AppHostDirectory, "..", "..", ".certs"));
// start:prod: a fixed port and no Aspire proxy in front, as the .NET services and dealership-api have there. Through
// the proxy, a load test through the web server at 800 a second now and then waited seconds (p95 240–758 ms in three
// runs of seven), and never without it (ACME-130's verification, docs/benchmarks/README.md).
web
    .WithHttpsEndpoint(port: productionLike ? WebPort : null, env: "PORT", isProxied: !productionLike)
    .WithEnvironment("TLS_CERT_PATH", Path.Combine(certificates, "localhost.pem"))
    .WithEnvironment("TLS_KEY_PATH", Path.Combine(certificates, "localhost.key"))
    .WithExternalHttpEndpoints()
    .WithReference(gateway)
    .WaitFor(gateway);

// Warnings and errors only when measuring: an info line per request is work the production log level would not do.
if (productionLike)
{
    foreach (var service in builder.Resources.OfType<IResourceWithEnvironment>().Where(resource => resource is ProjectResource or ExecutableResource))
    {
        builder.CreateResourceBuilder(service)
            .WithEnvironment("LOG_LEVEL", "warn")
            .WithEnvironment("Logging__LogLevel__Default", "Warning");
        // A load test keeps one request's trace in ten, as production would: every request's spans (about ten SQL
        // statements each) sent to the dashboard on the same machine is work production does not do. The gateway
        // decides for the request; the services behind it follow its decision (parent-based). Both the .NET and the
        // Node SDK read these.
        if (loadTest)
        {
            builder.CreateResourceBuilder(service)
                .WithEnvironment("OTEL_TRACES_SAMPLER", "parentbased_traceidratio")
                .WithEnvironment("OTEL_TRACES_SAMPLER_ARG", "0.1");
        }
    }
}

await builder.Build().RunAsync();

// Production-like services run their Release assemblies on fixed ports without Aspire's development proxies.
// scripts/start-production-like.ts builds the solution before starting the AppHost; AddDotnetProject builds the
// development resources itself, without project references or generated Projects.* metadata.
IResourceBuilder<ReleaseBuildResource> ReleaseBuild(string name, string projectPath, int port, bool proxied = false)
{
    var project = Path.GetFullPath(Path.Combine(builder.AppHostDirectory, projectPath));
    var directory = Path.GetDirectoryName(project)!;
    var assembly = Path.Combine(directory, "bin", "Release", "net11.0", $"{Path.GetFileNameWithoutExtension(project)}.dll");
    var resource = builder.AddResource(new ReleaseBuildResource(name, directory)).WithArgs(assembly);
    // The production-like assembly runs without a proxy (see dealership-api above), on localhost (an IPv4
    // and an IPv6 socket). On macOS, a connection its client gave up on while it waited in the listen queue (128 deep)
    // makes .NET's accept throw, unhandled ("The supplied SocketAddress is an invalid size for the IPEndPoint"), and the
    // service exits; Linux, where production runs, does not. `bun run load-test` therefore keeps at most 512
    // connections open, as a load balancer in front of the gateway would (ACME-129). Behind Aspire's proxy the gateway
    // survived that, but the proxy was the limit (800 a second: p95 1.3 s, against 350 ms direct).
    resource = proxied
        ? resource.WithHttpEndpoint(port: port, env: "ASPNETCORE_HTTP_PORTS")
        : resource
            .WithHttpEndpoint(port: port, isProxied: false)
            .WithEnvironment("ASPNETCORE_URLS", "http://localhost:" + port.ToString(System.Globalization.CultureInfo.InvariantCulture));
    return resource
        .WithEnvironment("ASPNETCORE_ENVIRONMENT", "Development")
        .WithOtlpExporter();
}

/// <summary>A process started with <c>dotnet</c> that other resources can reference by name, as they do a project.</summary>
internal sealed class ReleaseBuildResource(string name, string workingDirectory)
    : ExecutableResource(name, "dotnet", workingDirectory), IResourceWithServiceDiscovery;
