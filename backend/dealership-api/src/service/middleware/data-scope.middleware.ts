import type { IncomingMessage, ServerResponse } from "node:http";
import { Injectable, type NestMiddleware } from "@nestjs/common";
import { runWithDataScope } from "#request-scope/data-scope";

/** Isolates tenant context and prevents a disconnected caller from starting work after a delayed route checkout. */
@Injectable()
export class DataScopeMiddleware implements NestMiddleware {
  public use(_request: IncomingMessage, response: ServerResponse, next: () => void): void {
    const callerGone = new AbortController();
    response.once("close", () => {
      if (!response.writableFinished) {
        callerGone.abort(new Error("The caller went away before the answer was sent."));
      }
    });
    runWithDataScope(next, { signal: callerGone.signal });
  }
}
