using System.Net;
using System.Net.Http.Json;
using Acme.Identity.Persistence.Database;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Acme.Identity.Persistence.Entities;
using Acme.Identity.Service.Tenancy;
using Acme.Identity.Tests.Support;
using Microsoft.EntityFrameworkCore;

namespace Acme.Identity.Tests.Persistence;

[TestClass]
public sealed class TenantPlacementTests
{
    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public void CatalogAuthentication_RequiresTheServiceCredential()
    {
        var key = new string('a', 48);
        Assert.IsTrue(TenantCatalog.IsAuthorized(key, key));
        Assert.IsFalse(TenantCatalog.IsAuthorized(key, null));
        Assert.IsFalse(TenantCatalog.IsAuthorized(key, "Bearer ordinary-user-token"));
        Assert.IsFalse(TenantCatalog.IsAuthorized(key, new string('b', 48)));
        Assert.IsFalse(TenantCatalog.IsAuthorized("short", "short"));
    }

    [TestMethod]
    public async Task NewDealer_ReceivesPlacementAtomically_AndRevisionIsConcurrent()
    {
        await using var database = new IdentityDbContext(await TestPostgres.NewDatabaseAsync(TestContext.CancellationToken));
        var dealer = new Dealer { Name = "New client" };
        database.Dealers.Add(dealer);
        await database.SaveChangesAsync(TestContext.CancellationToken);
        Assert.AreEqual("unassigned", dealer.DatabaseProfile);
        Assert.AreEqual("moving", dealer.PlacementState);
        Assert.AreEqual(1L, dealer.PlacementRevision);

        await using var second = TestPostgres.Reopen(database);
        var stale = await second.Dealers.SingleAsync(TestContext.CancellationToken);
        dealer.PlacementState = "moving";
        dealer.PlacementRevision++;
        await database.SaveChangesAsync(TestContext.CancellationToken);
        stale.PlacementState = "suspended";
        stale.PlacementRevision++;
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => second.SaveChangesAsync(TestContext.CancellationToken));
    }

    [TestMethod]
    public async Task CatalogHttp_RejectsUserTokens_AndReturnsOnlyPlacementMetadata()
    {
        var options = await TestPostgres.NewDatabaseAsync(TestContext.CancellationToken);
        await using (var database = new IdentityDbContext(options))
        {
            database.Dealers.Add(new Dealer { Name = "Catalog client" });
            await database.SaveChangesAsync(TestContext.CancellationToken);
        }

        var key = new string('k', 48);
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?> { ["TenantCatalog:ServiceKey"] = key });
        builder.Services.AddScoped(_ => new IdentityDbContext(options));
        await using var app = builder.Build();
        app.MapTenantCatalog();
        await app.StartAsync(TestContext.CancellationToken);
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", "user-token");
        using var denied = await client.GetAsync("/internal/tenant-placements", TestContext.CancellationToken);
        Assert.AreEqual(HttpStatusCode.Unauthorized, denied.StatusCode);
        client.DefaultRequestHeaders.Add("X-Tenant-Catalog-Key", key);
        using var allowed = await client.GetAsync("/internal/tenant-placements", TestContext.CancellationToken);
        Assert.AreEqual(HttpStatusCode.OK, allowed.StatusCode);
        Assert.AreEqual("no-store", allowed.Headers.CacheControl?.ToString());
        var rows = await allowed.Content.ReadFromJsonAsync<TenantPlacement[]>(TestContext.CancellationToken);
        Assert.HasCount(1, rows!);
        Assert.AreEqual("unassigned", rows![0].ProfileId);
        var body = await allowed.Content.ReadAsStringAsync(TestContext.CancellationToken);
        Assert.DoesNotContain("password", body);
        Assert.DoesNotContain("connectionString", body);
    }

    [TestMethod]
    public async Task InvalidPlacement_IsRejectedByDatabase()
    {
        await using var database = new IdentityDbContext(await TestPostgres.NewDatabaseAsync(TestContext.CancellationToken));
        database.Dealers.Add(new Dealer { Name = "Invalid", DatabaseProfile = "client-supplied/connection" });
        await Assert.ThrowsAsync<DbUpdateException>(() => database.SaveChangesAsync(TestContext.CancellationToken));
    }
    [TestMethod]
    public async Task DedicatedProfile_CannotBeAssignedToTwoDealers()
    {
        await using var database = new IdentityDbContext(await TestPostgres.NewDatabaseAsync(TestContext.CancellationToken));
        database.Dealers.Add(new Dealer { Name = "First", DatabaseProfile = "dealer-one" });
        await database.SaveChangesAsync(TestContext.CancellationToken);
        database.Dealers.Add(new Dealer { Name = "Second", DatabaseProfile = "dealer-one" });
        await Assert.ThrowsAsync<DbUpdateException>(() => database.SaveChangesAsync(TestContext.CancellationToken));
    }

}
