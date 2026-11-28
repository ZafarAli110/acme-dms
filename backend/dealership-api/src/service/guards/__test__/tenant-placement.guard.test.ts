import {
  Controller,
  Get,
  Module,
  ServiceUnavailableException,
  type CanActivate,
  type ExecutionContext,
  type MiddlewareConsumer,
  type NestModule,
} from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { NodeAdapter, type NestNodeApplication } from "@nestjs/platform-node";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TENANT_ACCESS } from "#request-scope/tenant-access.interface";
import type { UserContext } from "#business-logic-abstractions/user-context/user-context";
import { TtlCache } from "#business-logic/cache/ttl-cache";
import { setDataScope } from "#request-scope/data-scope";
import { AT_NORTHSIDE } from "#test-setup/users/test-users";
import { fixedClock } from "#test-setup/time/fixed-clock";
import { DataScopeMiddleware } from "../../middleware/data-scope.middleware";
import { TenantPlacementGuard } from "../tenant-placement.guard";

describe("placement enforcement before cached HTTP handlers", () => {
  let app: NestNodeApplication;
  let baseUrl = "";
  let state = "ready";
  let revision = 1;
  let reads = 0;
  const cache = new TtlCache<number>(fixedClock(), 60_000);
  const access = {
    resolveAsync: vi.fn(async (_dealerId: string) => {
      if (state !== "ready") throw new ServiceUnavailableException("Tenant unavailable");
      return { profileId: "shared", revision };
    }),
  };

  beforeAll(async () => {
    class VerifiedUserGuard implements CanActivate {
      public canActivate(context: ExecutionContext): boolean {
        const request = context.switchToHttp().getRequest<{ url: string; userContext?: UserContext }>();
        if (request.url === "/health") return true;
        request.userContext = AT_NORTHSIDE;
        setDataScope({
          dealerId: AT_NORTHSIDE.dealerId,
          locationId: AT_NORTHSIDE.locationId,
          userId: AT_NORTHSIDE.userId,
        });
        return true;
      }
    }
    @Controller()
    class CachedController {
      @Get("cached")
      public async readAsync(): Promise<{ value: number }> {
        return { value: await cache.getAsync(AT_NORTHSIDE.dealerId, () => Promise.resolve(++reads)) };
      }
      @Get("health")
      public health(): string {
        return "healthy";
      }
    }
    @Module({
      controllers: [CachedController],
      providers: [
        { provide: TENANT_ACCESS, useValue: access },
        { provide: APP_GUARD, useClass: VerifiedUserGuard },
        { provide: APP_GUARD, useClass: TenantPlacementGuard },
      ],
    })
    class CachedModule implements NestModule {
      public configure(consumer: MiddlewareConsumer): void {
        consumer.apply(DataScopeMiddleware).forRoutes("*");
      }
    }
    app = await NestFactory.create<NestNodeApplication>(CachedModule, new NodeAdapter(), { logger: false });
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });
  afterAll(async () => {
    await app.close();
  });

  it("checks the authenticated tenant on cache hits, fences suspended/moving tenants, and versions cache entries", async () => {
    expect(await (await fetch(`${baseUrl}/cached`)).json()).toEqual({ value: 1 });
    expect(await (await fetch(`${baseUrl}/cached?tenant=someone-else`)).json()).toEqual({ value: 1 });
    expect(access.resolveAsync).toHaveBeenLastCalledWith(AT_NORTHSIDE.dealerId);
    for (const unavailable of ["suspended", "moving"]) {
      state = unavailable;
      expect((await fetch(`${baseUrl}/cached`)).status).toBe(503);
      expect(reads).toBe(1);
    }
    state = "ready";
    revision++;
    expect(await (await fetch(`${baseUrl}/cached`)).json()).toEqual({ value: 2 });
  });

  it("keeps public health independent of tenant catalog access", async () => {
    const calls = access.resolveAsync.mock.calls.length;
    state = "suspended";
    expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
    expect(access.resolveAsync).toHaveBeenCalledTimes(calls);
  });
});
