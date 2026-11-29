import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { expect, it } from "vitest";
import { SettingsModule } from "../settings.module";
import { SETTINGS, settings, type Settings } from "../settings";

@Module({ imports: [SettingsModule.forWorker()] })
class WorkerSettingsFixture {}

it("selects worker pooling in the worker composition without changing API settings", async () => {
  const application = await NestFactory.createApplicationContext(WorkerSettingsFixture, { logger: false });
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => application.close());
  expect(application.get<Settings>(SETTINGS).databaseWorkload).toBe("worker");
  expect(settings.databaseWorkload).toBe("api");
});
