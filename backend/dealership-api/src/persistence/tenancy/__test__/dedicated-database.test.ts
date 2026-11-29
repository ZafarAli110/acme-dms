import { openDeploymentDatabaseAsync } from "#persistence/migrations/deployment-database";
import { describe, expect, it } from "vitest";
import { createTestDatabaseAsync } from "#test-setup/postgres/test-database";
import { copyDealerDatabaseAsync, bindDealerDatabaseAsync } from "../dedicated-database";

const DEALER = "10000000-0000-0000-0000-000000000001";
const OTHER = "10000000-0000-0000-0000-000000000002";

describe("dedicated dealer stores", () => {
  it("copies only its dealer, preserves microseconds, repeats safely and refuses another binding", async () => {
    await using source = await createTestDatabaseAsync();
    await using destination = await createTestDatabaseAsync();
    await using sourceConnection = await openDeploymentDatabaseAsync(source.connectionString);
    await using destinationConnection = await openDeploymentDatabaseAsync(destination.connectionString);
    const from = sourceConnection.client;
    const to = destinationConnection.client;
    {
      await from.query(
        `INSERT INTO bins (dealer_id, location_id, code, description, created_by, created_at, updated_by, updated_at)
        VALUES ($1, $3, 'N1', 'North', $3, '2026-11-29 01:02:03.123456+00', $3, now()),
               ($2, $3, 'C1', 'City', $3, '2026-11-29 01:02:03.654321+00', $3, now())`,
        [DEALER, OTHER, crypto.randomUUID()],
      );
      await copyDealerDatabaseAsync(from, to, DEALER);
      expect((await to.query("SELECT dealer_id, created_at::text AS stamp FROM bins")).rows).toEqual([
        { dealer_id: DEALER, stamp: "2026-11-29 01:02:03.123456+00" },
      ]);
      await bindDealerDatabaseAsync(to, DEALER);
      await bindDealerDatabaseAsync(to, DEALER);
      await expect(bindDealerDatabaseAsync(to, OTHER)).rejects.toThrow(/bound/i);
      await expect(
        to.query(
          `INSERT INTO bins (dealer_id, location_id, code, description, created_by, created_at, updated_by, updated_at)
        VALUES ($1, $2, 'BAD', 'Wrong', $2, now(), $2, now())`,
          [OTHER, crypto.randomUUID()],
        ),
      ).rejects.toThrow(/dealer/i);
      await expect(copyDealerDatabaseAsync(from, to, DEALER)).rejects.toThrow(/empty/i);
      expect((await from.query("SELECT count(*)::int AS n FROM bins")).rows[0].n).toBe(2);
    }
  });

  it("rolls back a partially copied destination when a table cannot be classified", async () => {
    await using source = await createTestDatabaseAsync();
    await using destination = await createTestDatabaseAsync();
    await using sourceConnection = await openDeploymentDatabaseAsync(source.connectionString);
    await using destinationConnection = await openDeploymentDatabaseAsync(destination.connectionString);
    const from = sourceConnection.client;
    const to = destinationConnection.client;
    {
      await from.query("CREATE TABLE unknown_business (id int PRIMARY KEY)");
      await to.query("CREATE TABLE unknown_business (id int PRIMARY KEY)");
      await expect(copyDealerDatabaseAsync(from, to, DEALER)).rejects.toThrow(/unclassified/i);
      expect((await to.query("SELECT count(*)::int AS n FROM bins")).rows[0].n).toBe(0);
    }
  });
  it("rolls back earlier batches and permits a clean retry after an interrupted copy", async () => {
    await using source = await createTestDatabaseAsync();
    await using destination = await createTestDatabaseAsync();
    await using sourceConnection = await openDeploymentDatabaseAsync(source.connectionString);
    await using destinationConnection = await openDeploymentDatabaseAsync(destination.connectionString);
    const from = sourceConnection.client;
    const to = destinationConnection.client;
    {
      await from.query(
        `INSERT INTO bins (dealer_id,location_id,code,description,created_by,created_at,updated_by,updated_at)
        SELECT $1,$2,'B'||i,'Batch',$2,now(),$2,now() FROM generate_series(1,1001) i`,
        [DEALER, crypto.randomUUID()],
      );
      await to.query("ALTER TABLE bins ADD CONSTRAINT block_last_batch CHECK (code <> 'B1001')");
      await expect(copyDealerDatabaseAsync(from, to, DEALER)).rejects.toThrow(/block_last_batch/);
      expect((await to.query("SELECT count(*)::int AS n FROM bins")).rows[0].n).toBe(0);
      await to.query("ALTER TABLE bins DROP CONSTRAINT block_last_batch");
      await copyDealerDatabaseAsync(from, to, DEALER);
      await bindDealerDatabaseAsync(to, DEALER);
      expect((await to.query("SELECT count(*)::int AS n FROM bins")).rows[0].n).toBe(1001);
    }
  });
});
