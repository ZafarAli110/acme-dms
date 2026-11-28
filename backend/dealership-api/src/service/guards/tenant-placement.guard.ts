import { trace } from "@opentelemetry/api";
import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { TENANT_ACCESS, type ITenantAccess } from "#request-scope/tenant-access.interface";
import type { UserContext } from "#business-logic-abstractions/user-context/user-context";
import { setTenantPlacementVersion } from "#request-scope/data-scope";

/** After authentication and authorization, before handlers or their caches. Public signed downloads route separately. */
@Injectable()
export class TenantPlacementGuard implements CanActivate {
  public constructor(@Inject(TENANT_ACCESS) private readonly _tenants: ITenantAccess) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ userContext?: UserContext }>();
    if (!request.userContext) return true;
    const placement = await this._tenants.resolveAsync(request.userContext.dealerId);
    trace.getActiveSpan()?.setAttributes({
      "tenant.id": request.userContext.dealerId,
      "tenant.database_profile": placement.profileId,
      "tenant.placement_revision": placement.revision,
    });
    setTenantPlacementVersion(`${placement.profileId}:${placement.revision}`);
    return true;
  }
}
