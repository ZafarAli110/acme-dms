using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Acme.Identity.Persistence.Migrations;

/// <inheritdoc />
public partial class _20261128225031_AllowSharedContactEmail : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("SET LOCAL lock_timeout = '5s'");
        migrationBuilder.DropIndex(
            name: "ix_users_dealer_id_normalized_email",
            table: "users");

        migrationBuilder.CreateIndex(
            name: "ix_users_dealer_id_normalized_email",
            table: "users",
            columns: new[] { "dealer_id", "normalized_email" },
            filter: "NOT is_deleted");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "ix_users_dealer_id_normalized_email",
            table: "users");

        migrationBuilder.CreateIndex(
            name: "ix_users_dealer_id_normalized_email",
            table: "users",
            columns: new[] { "dealer_id", "normalized_email" },
            unique: true,
            filter: "NOT is_deleted");
    }
}
