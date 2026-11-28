using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Acme.Identity.Persistence.Migrations;

/// <inheritdoc />
public partial class _20261128215802_CompanyScopedAccounts : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("SET LOCAL lock_timeout = '5s'");
        migrationBuilder.DropIndex(
            name: "ix_users_email",
            table: "users");

        migrationBuilder.AddColumn<string>(
            name: "login_name",
            table: "users",
            type: "character varying(320)",
            maxLength: 320,
            nullable: false,
            defaultValueSql: "uuidv7()::text");

        migrationBuilder.AddColumn<string>(
            name: "normalized_email",
            table: "users",
            type: "character varying(320)",
            maxLength: 320,
            nullable: false,
            computedColumnSql: "lower(btrim(email))",
            stored: true);

        migrationBuilder.AddColumn<string>(
            name: "normalized_login_name",
            table: "users",
            type: "character varying(320)",
            maxLength: 320,
            nullable: false,
            computedColumnSql: "lower(btrim(login_name))",
            stored: true);

        // Preserve existing active sign-ins. Deleted/ambiguous historical aliases receive an account-specific name;
        // they must not prevent the new global login-name constraint from being installed.
        migrationBuilder.Sql("""
            WITH ranked AS (
                SELECT id, is_deleted, normalized_email,
                    row_number() OVER (PARTITION BY normalized_email ORDER BY is_deleted, id) AS position
                FROM users
            )
            UPDATE users AS u SET login_name = CASE
                WHEN NOT r.is_deleted AND r.position = 1 AND r.normalized_email <> '' THEN r.normalized_email
                ELSE 'account-' || u.id::text END
            FROM ranked AS r WHERE r.id = u.id
            """);

        migrationBuilder.CreateIndex(
            name: "ix_users_dealer_id_normalized_email",
            table: "users",
            columns: new[] { "dealer_id", "normalized_email" },
            unique: true,
            filter: "NOT is_deleted");

        migrationBuilder.CreateIndex(
            name: "ix_users_normalized_login_name",
            table: "users",
            column: "normalized_login_name",
            unique: true);

        migrationBuilder.AddCheckConstraint(
            name: "ck_users_login_name",
            table: "users",
            sql: "length(btrim(login_name)) > 0");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "ix_users_dealer_id_normalized_email",
            table: "users");

        migrationBuilder.DropIndex(
            name: "ix_users_normalized_login_name",
            table: "users");

        migrationBuilder.DropCheckConstraint(
            name: "ck_users_login_name",
            table: "users");

        migrationBuilder.DropColumn(
            name: "normalized_email",
            table: "users");

        migrationBuilder.DropColumn(
            name: "normalized_login_name",
            table: "users");

        migrationBuilder.DropColumn(
            name: "login_name",
            table: "users");

        migrationBuilder.CreateIndex(
            name: "ix_users_email",
            table: "users",
            column: "email",
            unique: true,
            filter: "NOT is_deleted");
    }
}
