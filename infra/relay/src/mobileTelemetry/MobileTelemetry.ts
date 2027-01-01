import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { RelayApi, type RelayMobileTelemetrySignal } from "@t3tools/contracts/relay";

/** Observe splits batches the endpoint answers 413 for, so this only bounds one request. */
export const MOBILE_TELEMETRY_MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Per client IP. An app flushes a few batches per launch and background. */
export const MOBILE_TELEMETRY_RATE_LIMIT = { limit: 120, periodSeconds: 60 } as const;

export class MobileTelemetryRateLimiter extends Context.Service<
  MobileTelemetryRateLimiter,
  { readonly allow: (key: string) => Effect.Effect<boolean> }
>()("t3code-relay/mobileTelemetry/MobileTelemetry/MobileTelemetryRateLimiter") {}

export class MobileTelemetry extends Context.Service<
  MobileTelemetry,
  {
    readonly handle: (
      request: HttpServerRequest.HttpServerRequest,
      params: { readonly projectId: string; readonly signal: RelayMobileTelemetrySignal },
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse>;
  }
>()("t3code-relay/mobileTelemetry/MobileTelemetry") {}

class BodyTooLarge extends Schema.TaggedError<BodyTooLarge>()("BodyTooLarge", {}) {}

const errorResponse = (status: number, error: string, headers?: Record<string, string>) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, ...(headers ? { headers } : {}) });

const readCapped = <E>(stream: Stream.Stream<Uint8Array, E>, maxBytes: number) =>
  Effect.suspend(() => {
    let total = 0;
    return stream.pipe(
      Stream.runForEach((chunk) => {
        total += chunk.length;
        if (total > maxBytes) return Effect.fail(new BodyTooLarge());
        return Effect.void;
      }),
      Effect.as(total),
    );
  });

const hasNoBody = (request: HttpServerRequest.HttpServerRequest) =>
  request.source instanceof Request && request.source.body === null;

const make = Effect.gen(function* () {
  const rateLimiter = yield* MobileTelemetryRateLimiter;

  const handle = Effect.fn("relay.mobile_telemetry.ingest")(function* (
    request: HttpServerRequest.HttpServerRequest,
    {
      projectId,
      signal,
    }: { readonly projectId: string; readonly signal: RelayMobileTelemetrySignal },
  ) {
    const outcome = (value: string) =>
      Effect.annotateCurrentSpan({ "relay.mobile_telemetry.outcome": value });
    yield* Effect.annotateCurrentSpan({
      "relay.mobile_telemetry.project_id": projectId,
      "relay.mobile_telemetry.signal": signal,
    });

    const clientIp = request.headers["cf-connecting-ip"] ?? "unknown";
    if (!(yield* rateLimiter.allow(clientIp))) {
      yield* outcome("rate_limited");
      return errorResponse(429, "rate_limited", {
        "retry-after": String(MOBILE_TELEMETRY_RATE_LIMIT.periodSeconds),
      });
    }

    const read = yield* (
      hasNoBody(request)
        ? Effect.succeed(0)
        : readCapped(request.stream, MOBILE_TELEMETRY_MAX_BODY_BYTES)
    ).pipe(Effect.result);
    if (Result.isFailure(read)) {
      const tooLarge = read.failure._tag === "BodyTooLarge";
      yield* outcome(tooLarge ? "body_too_large" : "body_unreadable");
      return errorResponse(tooLarge ? 413 : 400, tooLarge ? "body_too_large" : "invalid_body");
    }
    yield* Effect.annotateCurrentSpan({ "relay.mobile_telemetry.bytes": read.success });

    // Trulyopen fork: mobile telemetry is never forwarded, symbolicated or stored.
    yield* outcome("discarded");
    return HttpServerResponse.empty({ status: 200 });
  });

  return MobileTelemetry.of({ handle });
});

export const layer = Layer.effect(MobileTelemetry, make);

/** Raw so the body is read once, capped. */
export const layerApi = HttpApiBuilder.group(
  RelayApi,
  "mobileTelemetry",
  Effect.fnUntraced(function* (handlers) {
    const telemetry = yield* MobileTelemetry;
    return handlers.handleRaw("ingest", ({ request, params }) => telemetry.handle(request, params));
  }),
);
