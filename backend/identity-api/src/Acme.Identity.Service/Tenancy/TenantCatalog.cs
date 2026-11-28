using System.Security.Cryptography;
using System.Text;
using Acme.Identity.Persistence.Database;
using Microsoft.EntityFrameworkCore;

namespace Acme.Identity.Service.Tenancy;

/// <summary>Internal placement metadata. The catalog never publishes database addresses or credentials.</summary>
public sealed record TenantPlacement(Guid DealerId, string ProfileId, long Revision, string State);

/// <summary>Service-only catalog; user bearer tokens grant no access to this boundary.</summary>
public static class TenantCatalog
{
    public static bool IsAuthorized(string expected, string? supplied)
    {
        if (expected.Length < 32 || string.IsNullOrEmpty(supplied))
        {
            return false;
        }

        return CryptographicOperations.FixedTimeEquals(
            SHA256.HashData(Encoding.UTF8.GetBytes(expected)),
            SHA256.HashData(Encoding.UTF8.GetBytes(supplied)));
    }

    public static void MapTenantCatalog(this WebApplication app)
    {
        var key = app.Configuration["TenantCatalog:ServiceKey"];
        if (string.IsNullOrEmpty(key) || key.Length < 32)
        {
            throw new InvalidOperationException("TenantCatalog:ServiceKey must contain at least 32 characters.");
        }

        app.MapGet("/internal/tenant-placements", async (HttpContext context, IdentityDbContext database, CancellationToken cancellationToken) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (!IsAuthorized(key, context.Request.Headers["X-Tenant-Catalog-Key"].ToString()))
            {
                return Results.Unauthorized();
            }

            // Explicit fleet operation, authorized by the service credential above, never a user token's dealer filter.
            var placements = await database.Dealers.IgnoreQueryFilters().Where(dealer => !dealer.IsDeleted)
                .OrderBy(dealer => dealer.Id)
                .Select(dealer => new TenantPlacement(dealer.Id, dealer.DatabaseProfile, dealer.PlacementRevision, dealer.PlacementState))
                .ToListAsync(cancellationToken);
            return Results.Ok(placements);
        }).AllowAnonymous();
    }
}
