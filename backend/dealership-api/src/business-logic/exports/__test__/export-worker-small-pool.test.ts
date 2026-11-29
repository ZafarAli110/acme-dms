import { mkdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { createTestDatabaseAsync } from "#test-setup/postgres/test-database";
import { fixedClock } from "#test-setup/time/fixed-clock";
import { createSingleConnectionTestUnitOfWork } from "#test-setup/postgres/test-unit-of-work";
import { readSettings } from "#settings/settings";
import { ExportWorker } from "../export-worker";
import { runForDatabaseAsync } from "#request-scope/tenant-execution";

it("releases the sweep transaction before removing orphan files, even with one connection", async () => {
  await using database = await createTestDatabaseAsync();
  await using cleanup = new AsyncDisposableStack();
  const directory = join(tmpdir(), `acme-export-small-pool-${crypto.randomUUID()}`);
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  await using unitOfWork = createSingleConnectionTestUnitOfWork(database);
  await mkdir(directory, { recursive: true });
  const orphan = join(directory, "orphan.xlsx");
  await writeFile(orphan, "unreferenced");
  await utimes(orphan, 1, 1);
  const worker = new ExportWorker(unitOfWork.factory, fixedClock(), {
    ...readSettings({}),
    exportDirectory: directory,
  });
  await worker.sweepAsync();
  await expect(stat(orphan)).rejects.toMatchObject({ code: "ENOENT" });
});

it("sweeps only the current dealer's export directory", async () => {
  await using database = await createTestDatabaseAsync();
  await using cleanup = new AsyncDisposableStack();
  const directory = join(tmpdir(), `acme-export-tenants-${crypto.randomUUID()}`);
  cleanup.defer(() => rm(directory, { recursive: true, force: true }));
  await using unitOfWork = createSingleConnectionTestUnitOfWork(database);
  const own = join(directory, "northwind", "orphan.xlsx");
  const other = join(directory, "city", "other-dealer.xlsx");
  for (const profile of ["northwind", "city"]) {
    await mkdir(join(directory, profile), { recursive: true });
  }
  for (const file of [own, other]) {
    await writeFile(file, "old export");
    await utimes(file, 1, 1);
  }
  const worker = new ExportWorker(unitOfWork.factory, fixedClock(), {
    ...readSettings({}),
    exportDirectory: directory,
  });
  await runForDatabaseAsync("northwind", () => worker.sweepAsync());
  await expect(stat(own)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await stat(other)).isFile()).toBe(true);
});
