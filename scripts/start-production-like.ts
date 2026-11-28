// `bun run start:prod`: the whole system run the way production runs it, to measure it (`bun run load-test`) or check
// a build in a browser. Not production: still Development settings (the demo users, the dev credentials, plain HTTP),
// so everything else works as in `bun run dev`. What changes is how each part runs:
//
//   dealership-api, its copies and the export worker   the bundle built once, run by Node, no watching or rebuilding
//   identity-api, document-api, gateway-api            Release builds (optimised), not Debug
//   web                                                the production build, served as files (scripts/serve-web.ts)
//   logs                                               warnings and errors only: per-request info lines cost time
//
// Four dealership-api copies by default, as the benchmarks are measured (docs/benchmarks/README.md): one copy is one Node
// process, one core. Another count: DEALERSHIP_API_INSTANCES=8 bun run start:prod (PowerShell: $env:DEALERSHIP_API_INSTANCES=8
// first). How many run in production is the deployment's to say, not this script's.
// For `bun run load-test`: bun run start:prod --load-test lifts the limits per address (sign-ins a minute, requests a
// second), which a load test from one machine trips at once; the share per sign-in stays (see AppHost.cs).
// A change to the code needs a restart: nothing here watches files.
const options = process.argv.slice(2);
const unknown = options.filter((option) => option !== "--load-test");
if (unknown.length > 0) {
  console.error(`Unknown option ${unknown.join(" ")}. Usage: bun run start:prod [--load-test]`);
  process.exit(1);
}
const loadTest = options.includes("--load-test");
/** dealership-api copies unless DEALERSHIP_API_INSTANCES says otherwise: the count the benchmarks use. */
const PRODUCTION_LIKE_INSTANCES = 4;
if (loadTest) {
  console.warn(
    "Load test: the limits per address are off (sign-ins a minute, requests a second). Measure with it; never deploy it.",
  );
}

// Aspire 17 registers .NET resources by path, so an AppHost build no longer builds its services. Build the solution
// explicitly: the fixed-port production-like resources below run these Release assemblies.
const build = Bun.spawnSync(["dotnet", "build", "AcmeDms.slnx", "-c", "Release", "--nologo", "-v", "q"], {
  stdout: "inherit",
  stderr: "inherit",
});
if (build.exitCode !== 0) {
  console.error("Building the solution failed; see above.");
  process.exit(build.exitCode);
}

// The CLI runs the AppHost's default (Debug) configuration. Its production-like resources still point at the
// service Release assemblies built above; prepare the AppHost in that default configuration too.
const appHostBuild = Bun.spawnSync(["dotnet", "build", "apphost/Acme.AppHost", "-c", "Debug", "--nologo", "-v", "q"], {
  stdout: "inherit",
  stderr: "inherit",
});
if (appHostBuild.exitCode !== 0) {
  console.error("Building the AppHost failed; see above.");
  process.exit(appHostBuild.exitCode);
}

const appHost = Bun.spawn(["aspire", "run"], {
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
  env: {
    ...process.env,
    ACME_PRODUCTION_LIKE: "1",
    DEALERSHIP_API_INSTANCES: process.env["DEALERSHIP_API_INSTANCES"] ?? String(PRODUCTION_LIKE_INSTANCES),
    ...(loadTest ? { ACME_LOAD_TEST: "1" } : {}),
    // Keep any builds launched by Aspire in Release as well.
    Configuration: "Release",
  },
});
const stopAppHost = (): void => {
  appHost.kill("SIGINT");
};
process.on("SIGINT", stopAppHost);
process.on("SIGTERM", stopAppHost);
void appHost.exited.then((exitCode) => process.exit(exitCode));
