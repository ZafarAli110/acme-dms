import { DATABASE_FLEET, type DatabaseFleet } from "#persistence/tenancy/database-fleet";
import { runForDatabaseAsync } from "#request-scope/tenant-execution";
import type { UnitOfWork } from "#persistence/unit-of-work/unit-of-work";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import type { IGetHealthQueryHandler } from "#business-logic-abstractions/handlers/system/get-health/get-health.query-handler.interface";
import type { HealthCheckResponseDto } from "#dto/system/health-check-response.dto";
import { CLOCK, type IClock } from "#business-logic-abstractions/time/clock.interface";
import { exportJobs } from "#persistence/schema/export-jobs";
import {
  type IUnitOfWorkFactory,
  UNIT_OF_WORK_FACTORY,
} from "#persistence/unit-of-work/unit-of-work.factory.interface";

/** The database must answer within this: a database that barely answers is as bad as one that is down. */
const DATABASE_ANSWER_MS = 2_000; // 2 seconds, the same as the AWS Lambda health check (ACME-125)
/**
 * An export waiting this long for the export worker means the worker has stopped (it takes one within seconds). Only
 * exports queued since this instance started count: the worker waits for the API to be healthy before it starts, so
 * exports left from an earlier run must not keep the API red (ExportQueue fails those after 30 minutes).
 */
const EXPORT_WAIT_MINUTES = 5;

/**
 * Up, which version, and whether it can do its work: the database answers quickly, and the export worker is taking the
 * exports queued. Aspire polls it (GET /v1/system/health), and the controller answers 503 when it is degraded, so "every
 * check green while the app is broken" cannot happen: a slow database or a stopped worker turns the resource red.
 */
@Injectable()
export class GetHealthQueryHandler implements IGetHealthQueryHandler {
  private readonly _logger = new Logger(GetHealthQueryHandler.name);
  private readonly _unitOfWorkFactory: IUnitOfWorkFactory;
  private readonly _startedAt: Temporal.Instant;
  private readonly _fleet: DatabaseFleet | null;
  private _nextProfile = 0;

  public constructor(
    @Inject(UNIT_OF_WORK_FACTORY) unitOfWorkFactory: IUnitOfWorkFactory,
    @Inject(CLOCK) clock: IClock,
    @Optional() @Inject(DATABASE_FLEET) fleet: DatabaseFleet | null = null,
  ) {
    this._unitOfWorkFactory = unitOfWorkFactory;
    this._startedAt = clock.now();
    this._fleet = fleet;
  }

  public async executeAsync(): Promise<HealthCheckResponseDto> {
    const check = await withinAsync(this.checkAsync(), DATABASE_ANSWER_MS);
    const databaseReachable = check !== "too slow" && check !== "unreachable";
    const problem =
      check === "too slow"
        ? `the database took more than ${DATABASE_ANSWER_MS} ms to answer`
        : check === "unreachable"
          ? "the database does not answer"
          : check > 0
            ? `${check} export(s) waited more than ${EXPORT_WAIT_MINUTES} minutes: is the export worker running?`
            : null;
    if (problem) {
      this._logger.warn(`Degraded: ${problem}`);
    }
    return {
      service: "dealership-api",
      status: problem ? "degraded" : "ok",
      version: APP_VERSION,
      databaseReachable,
    };
  }

  /** Shared readiness needs no business schema. Probe a bounded rotating slice of dedicated queues separately. */
  private async checkAsync(): Promise<number | "unreachable"> {
    try {
      await using work = await this._unitOfWorkFactory.beginHealthCheckAsync();
      if (this._fleet === null) {
        // Explicit single-store factories retain their existing health/queue check.
        return await this.waitingInAsync(work);
      }
      await work.db.execute(sql`SELECT 1`);
    } catch {
      return "unreachable";
    }
    let waiting = 0;
    const profiles = this._fleet.profileIds;
    for (let index = 0; index < Math.min(2, profiles.length); index++) {
      const profile = profiles[this._nextProfile++ % profiles.length]!;
      const check = await withinAsync(
        runForDatabaseAsync(profile, () => this.waitingInProfileAsync()),
        500,
      );
      if (typeof check === "number") {
        waiting += check;
      } else {
        // A dealer outage must not make the fleet unavailable to every other dealer.
        this._logger.warn(`Export health unavailable for database profile ${profile}.`);
      }
    }
    return waiting;
  }

  private async waitingInProfileAsync(): Promise<number | "unreachable"> {
    try {
      await using work = await this._unitOfWorkFactory.beginHealthCheckAsync();
      return await this.waitingInAsync(work);
    } catch {
      return "unreachable";
    }
  }

  private async waitingInAsync(work: UnitOfWork): Promise<number> {
    const [row] = await work.db
      .select({ waiting: sql<number>`count(*)::int` })
      .from(exportJobs)
      .where(
        and(
          eq(exportJobs.status, "queued"),
          gt(exportJobs.createdAt, this._startedAt),
          lt(exportJobs.createdAt, sql`now() - make_interval(mins => ${EXPORT_WAIT_MINUTES})`),
        ),
      );
    return row?.waiting ?? 0;
  }
}

/** The promise's value, or "too slow" when it takes longer than `ms`. */
async function withinAsync<T>(promise: Promise<T>, ms: number): Promise<T | "too slow"> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tooSlow = new Promise<"too slow">((resolve) => {
    timer = setTimeout(() => resolve("too slow"), ms);
    timer.unref();
  });
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    if (timer !== null) {
      clearTimeout(timer);
    }
  });
  return await Promise.race([promise, tooSlow]);
}
