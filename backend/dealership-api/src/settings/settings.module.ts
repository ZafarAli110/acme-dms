import { Global, Module, type DynamicModule } from "@nestjs/common";
import { SETTINGS, settings, type Settings } from "./settings";

/** Makes the settings injectable everywhere: `@Inject(SETTINGS) settings: Settings`. Imported once, by app.module.ts. */
@Global()
@Module({ providers: [{ provide: SETTINGS, useValue: settings }], exports: [SETTINGS] })
export class SettingsModule {
  public static forWorker(): DynamicModule {
    const workerSettings: Settings = { ...settings, databaseWorkload: "worker" };
    return {
      module: SettingsModule,
      providers: [{ provide: SETTINGS, useValue: workerSettings }],
      exports: [SETTINGS],
    };
  }
}
