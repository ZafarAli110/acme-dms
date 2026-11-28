using System.Security.Cryptography;
using Acme.Identity.BusinessLogic.Abstractions.Signing;
using Acme.Identity.BusinessLogic.Handlers.Tokens;
using Acme.Identity.BusinessLogic.Handlers.Tokens.Create;
using Acme.Identity.BusinessLogic.Seeding;
using Acme.Identity.DTO.Tokens;
using Acme.Identity.Persistence.Entities;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Moq;
using Acme.Identity.BusinessLogic.Abstractions.Exceptions;
using Acme.Identity.Persistence.Database;
using Acme.Identity.Tests.Support;

namespace Acme.Identity.Tests.Handlers.Tokens;

[TestClass]
public sealed class CreateTokenCommandHandlerTests
{
    private static readonly RsaSecurityKey _signingKey = new(RSA.Create(2048)) { KeyId = "test" };

    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public async Task ExecuteAsync_IssuesATokenWithDealerAndLocationClaims()
    {
        await using var dbContext = await DemoDatabase.CreateAsync(TestContext.CancellationToken);
        var handler = CreateHandler(dbContext);

        var response = (await handler.ExecuteAsync(new TokenCreateRequestDto("rita@northwind.test", DemoData.Password), TestContext.CancellationToken)).Response;

        var token = new JsonWebToken(response.AccessToken);
        Assert.AreEqual(DemoData.NorthwindMotors.ToString(), token.GetClaim("dealer_id").Value);
        // One claim per location the user works at, each with the role's permissions there.
        var locations = token.Claims.Where(c => c.Type == "locations").Select(c => c.Value).ToList();
        Assert.HasCount(2, locations);
        Assert.IsTrue(locations.Any(l => l.Contains(DemoData.Riverside.ToString())));
        Assert.IsTrue(locations.Any(l => l.Contains(DemoData.Westgate.ToString())));
        Assert.IsTrue(locations.All(l => l.Contains("customers.write")));
        Assert.AreEqual(TokenSettings.Audience, token.Audiences.Single());
    }

    [TestMethod]
    public async Task ExecuteAsync_RejectsAWrongPassword()
    {
        await using var dbContext = await DemoDatabase.CreateAsync(TestContext.CancellationToken);
        var handler = CreateHandler(dbContext);

        var ex = await Assert.ThrowsExactlyAsync<ApiException>(() =>
            handler.ExecuteAsync(new TokenCreateRequestDto("rita@northwind.test", "wrong"), TestContext.CancellationToken));

        Assert.AreEqual(ApiErrorCategory.Unauthorized, ex.Category);
    }

    [TestMethod]
    public async Task ExecuteAsync_SharedContactEmail_AuthenticatesOnlyTheSpecifiedCompanyAccount()
    {
        await using var database = await DemoDatabase.CreateAsync(TestContext.CancellationToken);
        var second = new User
        {
            DealerId = DemoData.CityMotors,
            Email = "sam@northwind.test",
            LoginName = "sam.city",
            DisplayName = "City account",
        };
        second.PasswordHash = new PasswordHasher<User>().HashPassword(second, DemoData.Password);
        database.Users.Add(second);
        await database.SaveChangesAsync(TestContext.CancellationToken);
        var handler = CreateHandler(database);
        var northwind = await handler.ExecuteAsync(new TokenCreateRequestDto("sam@northwind.test", DemoData.Password), TestContext.CancellationToken);
        var city = await handler.ExecuteAsync(new TokenCreateRequestDto(" SAM.CITY ", DemoData.Password), TestContext.CancellationToken);
        Assert.AreEqual(DemoData.NorthwindMotors.ToString(), new JsonWebToken(northwind.Response.AccessToken).GetClaim("dealer_id").Value);
        Assert.AreEqual(DemoData.CityMotors.ToString(), new JsonWebToken(city.Response.AccessToken).GetClaim("dealer_id").Value);
        Assert.AreEqual(second.Id.ToString(), new JsonWebToken(city.Response.AccessToken).GetClaim("sub").Value);
        await Assert.ThrowsExactlyAsync<ApiException>(() => handler.ExecuteAsync(new TokenCreateRequestDto("sam.city", "wrong"), TestContext.CancellationToken));
    }

    private static CreateTokenCommandHandler CreateHandler(IdentityDbContext dbContext)
    {
        var keyProvider = new Mock<ISigningKeyProvider>();
        keyProvider.Setup(p => p.GetSigningKeyAsync(It.IsAny<CancellationToken>())).ReturnsAsync(_signingKey);
        return new CreateTokenCommandHandler(dbContext, new AccessTokenIssuer(keyProvider.Object), new PasswordHasher<User>(), new SignInThrottle(TimeProvider.System), TimeProvider.System);
    }
}
