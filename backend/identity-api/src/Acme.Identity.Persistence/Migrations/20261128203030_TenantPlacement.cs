using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Acme.Identity.Persistence.Migrations;

/// <inheritdoc />
public partial class _20261128203030_TenantPlacement : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "database_profile",
            table: "dealers",
            type: "character varying(64)",
            maxLength: 64,
            nullable: false,
            defaultValue: "shared");

        migrationBuilder.AddColumn<long>(
            name: "placement_revision",
            table: "dealers",
            type: "bigint",
            nullable: false,
            defaultValue: 1L);

        migrationBuilder.AddColumn<string>(
            name: "placement_state",
            table: "dealers",
            type: "character varying(20)",
            maxLength: 20,
            nullable: false,
            defaultValue: "ready");

        migrationBuilder.AddCheckConstraint(
            name: "ck_dealers_placement",
            table: "dealers",
            sql: "placement_revision > 0 AND placement_state IN ('ready', 'suspended', 'moving') AND database_profile ~ '^[a-z][a-z0-9-]{0,63}$'");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropCheckConstraint(
            name: "ck_dealers_placement",
            table: "dealers");

        migrationBuilder.DropColumn(
            name: "database_profile",
            table: "dealers");

        migrationBuilder.DropColumn(
            name: "placement_revision",
            table: "dealers");

        migrationBuilder.DropColumn(
            name: "placement_state",
            table: "dealers");
    }
}
