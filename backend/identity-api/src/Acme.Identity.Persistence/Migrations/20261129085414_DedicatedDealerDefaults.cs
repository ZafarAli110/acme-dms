using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Acme.Identity.Persistence.Migrations;

/// <inheritdoc />
public partial class _20261129085414_DedicatedDealerDefaults : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AlterColumn<string>(
            name: "placement_state",
            table: "dealers",
            type: "character varying(20)",
            maxLength: 20,
            nullable: false,
            defaultValue: "moving",
            oldClrType: typeof(string),
            oldType: "character varying(20)",
            oldMaxLength: 20,
            oldDefaultValue: "ready");

        migrationBuilder.AlterColumn<string>(
            name: "database_profile",
            table: "dealers",
            type: "character varying(64)",
            maxLength: 64,
            nullable: false,
            defaultValue: "unassigned",
            oldClrType: typeof(string),
            oldType: "character varying(64)",
            oldMaxLength: 64,
            oldDefaultValue: "shared");

        migrationBuilder.CreateIndex(
            name: "ix_dealers_database_profile",
            table: "dealers",
            column: "database_profile",
            unique: true,
            filter: "database_profile NOT IN ('shared', 'unassigned')");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(
            name: "ix_dealers_database_profile",
            table: "dealers");

        migrationBuilder.AlterColumn<string>(
            name: "placement_state",
            table: "dealers",
            type: "character varying(20)",
            maxLength: 20,
            nullable: false,
            defaultValue: "ready",
            oldClrType: typeof(string),
            oldType: "character varying(20)",
            oldMaxLength: 20,
            oldDefaultValue: "moving");

        migrationBuilder.AlterColumn<string>(
            name: "database_profile",
            table: "dealers",
            type: "character varying(64)",
            maxLength: 64,
            nullable: false,
            defaultValue: "shared",
            oldClrType: typeof(string),
            oldType: "character varying(64)",
            oldMaxLength: 64,
            oldDefaultValue: "unassigned");
    }
}
