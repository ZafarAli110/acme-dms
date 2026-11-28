import { SpanKind, SpanStatusCode, trace, type Span } from "@opentelemetry/api";
import { sql } from "drizzle-orm";
import type { BatchItem, BatchResponse } from "drizzle-orm/batch";
import { drizzle, Pool, type QueryOptions } from "drizzle-orm/postgres";
import { currentDataScope, currentRequest } from "#request-scope/data-scope";
import type { Database } from "./unit-of-work";
import { DatabaseBusyError } from "./database-busy.error";

export type ReadDatabase = Pick<Database, "select">;
export type ReadQuery = BatchItem<"pg"> & PromiseLike<unknown>;
export type ReadQueries = readonly [ReadQuery, ...ReadQuery[]];
export type ReadResults<T extends ReadQueries> = BatchResponse<T>;

const tracer = trace.getTracer("acme.native-postgres");

/** Scoped read-only batches have their own reserved share of the list budget, never the save/export connections. */
export class ReadBatchPool extends Pool {
  private readonly _waitMs: number;

  public constructor(url: string, max: number, waitMs: number, statementTimeoutMs: number | null) {
    super({
      url,
      max,
      acquireTimeoutMillis: 0,
      options: "-c role=dealership_api_user",
      temporal: "string",
      ...(statementTimeoutMs === null ? {} : { statementTimeout: statementTimeoutMs }),
      plugins: [
        {
          name: "acme-otel",
          onQueryStart(info) {
            return tracer.startSpan("postgresql.query", {
              kind: SpanKind.CLIENT,
              attributes: { "db.system.name": "postgresql", "db.namespace": info.database, "db.query.text": info.sql },
            });
          },
          onQueryEnd(state, _info, metrics) {
            const span = state as Span;
            span.setAttribute("db.response.returned_rows", metrics.rowCount ?? 0);
            span.end();
          },
          onQueryError(state, _info, error) {
            const span = state as Span;
            // Query text has placeholders; database errors can contain customer values, so omit their messages.
            span.setStatus({ code: SpanStatusCode.ERROR });
            span.setAttribute("error.type", error.name);
            span.end();
          },
        },
      ],
    });
    this._waitMs = waitMs;
  }

  /** Drizzle builds lazy pool queries here: carry the caller's signal into every statement in the batch. */
  public override query(text: string, params: unknown[] = [], options: QueryOptions = {}) {
    return super.query(text, params, { ...options, signal: currentRequest()?.signal ?? options.signal });
  }

  /** Spend the request's cumulative wait, return late leases unused, and never execute an abandoned queued read. */
  public override async acquire(): ReturnType<Pool["acquire"]> {
    return tracer.startActiveSpan(
      "postgresql.pool.acquire",
      { kind: SpanKind.CLIENT, attributes: { "db.system.name": "postgresql" } },
      async (span) => {
        try {
          return await this.acquireForRequestAsync();
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      },
    );
  }

  private async acquireForRequestAsync(): ReturnType<Pool["acquire"]> {
    const request = currentRequest();
    request?.signal.throwIfAborted();
    if (request) request.connectBy ??= performance.now() + this._waitMs;
    const waitMs = request ? Math.max(100, request.connectBy! - performance.now()) : this._waitMs;
    const connecting = super.acquire();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new DatabaseBusyError(Math.round(waitMs))), waitMs);
      abort = () => reject(request!.signal.reason);
      request?.signal.addEventListener("abort", abort, { once: true });
    });
    try {
      return await Promise.race([connecting, expired]);
    } catch (error) {
      void connecting.then(
        (late) => this.release(late),
        () => null,
      );
      throw error;
    } finally {
      clearTimeout(timer);
      if (abort) request?.signal.removeEventListener("abort", abort);
    }
  }

  public async readAsync<T extends ReadQueries>(build: (db: ReadDatabase) => T): Promise<ReadResults<T>> {
    currentRequest()?.signal.throwIfAborted();
    const scope = currentDataScope();
    const db = drizzle({ client: this });
    const queries = build(db);
    return tracer.startActiveSpan("postgresql.read_batch", { kind: SpanKind.CLIENT }, async (span) => {
      try {
        const results = await db.batch(
          [
            db.execute(
              sql`select set_config('app.dealer_id',${scope?.dealerId ?? ""},true), set_config('app.location_id',${scope?.locationId ?? ""},true), set_config('app.user_id',${scope?.userId ?? ""},true)`,
            ),
            ...queries,
          ],
          { readOnly: true },
        );
        return results.slice(1) as ReadResults<T>;
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        span.end();
      }
    });
  }
}
