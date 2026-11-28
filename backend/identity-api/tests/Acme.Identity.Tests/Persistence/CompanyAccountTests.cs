using Acme.Identity.BusinessLogic.Seeding;
using Acme.Identity.Persistence.Entities;
using Acme.Identity.Tests.Support;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Acme.Identity.Persistence.Database;

namespace Acme.Identity.Tests.Persistence;

[TestClass]
public sealed class CompanyAccountTests
{
    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public async Task Migration_PreservesExistingEmailLogins_WithoutReusingDeletedAccountNames()
    {
        await using var database = new IdentityDbContext(await TestPostgres.NewDatabaseAsync(TestContext.CancellationToken));
        await database.GetService<IMigrator>().MigrateAsync("20261128203030_TenantPlacement", TestContext.CancellationToken);
        await database.Database.ExecuteSqlRawAsync("""
            INSERT INTO dealers(name) VALUES ('Migration company');
            INSERT INTO users(dealer_id, email, display_name, password_hash)
                SELECT id, 'legacy@example.test', 'Legacy', 'unused' FROM dealers;
            INSERT INTO users(dealer_id, email, display_name, password_hash, is_deleted, deleted_at, deleted_by)
                SELECT id, 'legacy@example.test', 'Deleted', 'unused', true, CURRENT_TIMESTAMP,
                    '00000000-0000-0000-0000-000000000000'::uuid FROM dealers;
            """, TestContext.CancellationToken);
        await database.Database.MigrateAsync(TestContext.CancellationToken);
        var active = await database.Users.SingleAsync(TestContext.CancellationToken);
        Assert.AreEqual("legacy@example.test", active.LoginName);
        var deleted = await database.Users.IgnoreQueryFilters().SingleAsync(user => user.IsDeleted, TestContext.CancellationToken);
        Assert.StartsWith("account-", deleted.LoginName);
    }

    [TestMethod]
    public async Task ContactEmail_MayBeSharedWithinACompany_WhenLoginNamesAreDifferent()
    {
        await using var database = await DemoDatabase.CreateAsync(TestContext.CancellationToken);
        database.Users.Add(new User { DealerId = DemoData.NorthwindMotors, Email = " SAM@NORTHWIND.TEST ", LoginName = "a-new-login", DisplayName = "Duplicate", PasswordHash = "unused" });
        await database.SaveChangesAsync(TestContext.CancellationToken);
        Assert.AreEqual(2, await database.Users.CountAsync(user => user.NormalizedEmail == "sam@northwind.test", TestContext.CancellationToken));
    }

    [TestMethod]
    public async Task LoginName_IsUniqueAcrossCompanies_CaseAndSpaceInsensitive()
    {
        await using var database = await DemoDatabase.CreateAsync(TestContext.CancellationToken);
        database.Users.Add(new User { DealerId = DemoData.CityMotors, Email = "different@example.test", LoginName = " SAM@NORTHWIND.TEST ", DisplayName = "Duplicate", PasswordHash = "unused" });
        await Assert.ThrowsAsync<DbUpdateException>(() => database.SaveChangesAsync(TestContext.CancellationToken));
    }

    [TestMethod]
    public async Task Account_CannotReferenceAnUnregisteredCompany()
    {
        await using var database = await DemoDatabase.CreateAsync(TestContext.CancellationToken);
        database.Users.Add(new User { DealerId = Guid.Empty, Email = "orphan@example.test", LoginName = "orphan", DisplayName = "Orphan", PasswordHash = "unused" });
        await Assert.ThrowsAsync<DbUpdateException>(() => database.SaveChangesAsync(TestContext.CancellationToken));
    }
}
