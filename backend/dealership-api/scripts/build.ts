import { cp, rm } from "node:fs/promises";

// Bundles our own code (including `#layer/...` subpath imports) and leaves npm packages as runtime imports for Node.
const watch = process.argv.includes("--watch");
const MIGRATIONS_DIRECTORY = "persistence/migrations/drizzle";
/** The product version, from the root package.json: the one place it is set for every service. */
const { version } = (await Bun.file(new URL("../../../package.json", import.meta.url)).json()) as { version: string };

async function buildAsync(): Promise<boolean> {
  const result = await Bun.build({
    // The API, the export worker (a process of its own), and the telemetry both load first.
    entrypoints: ["src/service/main.ts", "src/service/worker.ts", "src/service/observability/telemetry.ts"],
    outdir: "dist",
    target: "node",
    format: "esm",
    sourcemap: "linked",
    define: { APP_VERSION: JSON.stringify(version) },
    plugins: [
      {
        name: "npm-packages-external",
        setup(builder) {
          // Bare specifiers (`@nestjs/core`, `rxjs`, `node:http`) stay external; `#...` and relative paths are bundled.
          builder.onResolve({ filter: /^[^.#/]/ }, (args) =>
            args.kind === "entry-point-build" || args.kind === "entry-point-run" || args.importer === ""
              ? undefined
              : { path: args.path, external: true },
          );
        },
      },
    ],
  });
  // The SQL migrations travel with the bundle: the service applies them at startup from dist/migrations.
  // Cleared first: a migration from an earlier build (another branch, an older folder layout) must not be left beside these.
  await rm("dist/migrations", { recursive: true, force: true });
  await cp(`src/${MIGRATIONS_DIRECTORY}`, "dist/migrations", { recursive: true });
  for (const log of result.logs) {
    console.error(log);
  }
  console.log(result.success ? `built ${result.outputs.length} files` : "build failed");
  return result.success;
}

const ok = await buildAsync();
if (watch) {
  const { watch: watchFiles, statSync } = await import("node:fs");
  let migrationsChangedAt = statSync(`src/${MIGRATIONS_DIRECTORY}`).mtimeMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  watchFiles("src", { recursive: true }, (_event, filename) => {
    // On macOS, copying the migrations emits rename events for the unchanged source directory. Rebuilding on those
    // events copies it again forever. Real additions/removals change its mtime; changes to files below it still pass.
    const changedPath = filename?.toString().replaceAll("\\", "/");
    if (changedPath?.startsWith(MIGRATIONS_DIRECTORY)) {
      const changedAt = statSync(`src/${MIGRATIONS_DIRECTORY}`).mtimeMs;
      if (changedPath === MIGRATIONS_DIRECTORY && changedAt === migrationsChangedAt) {
        return;
      }
      migrationsChangedAt = changedAt;
    }
    clearTimeout(timer);
    timer = setTimeout(() => void buildAsync(), 100);
  });
} else if (!ok) {
  process.exit(1);
}
