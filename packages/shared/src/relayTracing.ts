// Relay tracing is removed in the trulyopen fork. Spans stay local; nothing is exported to T3
// Connect's tracing backend, and the consent helpers stay available for callers that still wire
// them as no-ops.

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";
import * as HttpClient from "effect/http/HttpClient";

export interface RelayClientTracingConfig {
  readonly tracesUrl: string;
  readonly tracesDataset: string;
  readonly tracesToken: string;
}

export interface RelayClientTracingResource {
  readonly serviceName: string;
  readonly serviceVersion?: string;
  readonly runtime: string;
  readonly serviceInstanceId: string;
  readonly client: string;
  readonly component?: string;
  readonly attributes?: Readonly<Record<string, string>> | undefined;
}

export class RelayClientTracer extends Context.Reference(
  "@t3tools/shared/relayTracing/RelayClientTracer",
  {
    defaultValue: () => Option.none<Tracer.Tracer>(),
  },
) {}

/** Local work runs unchanged: no relay tracer is ever installed. */
export const withRelayClientTracing = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => effect;

export const withLocalTracing = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  effect;

/**
 * Whether relay traces may leave, as numbered intervals. Nothing is exported in this fork, so
 * callers can keep using the same interface while all reads resolve to the local tracer.
 */
export interface RelayTracingConsent {
  readonly current: () => number | null;
  readonly update: () => void;
}

export function makeConsent(_isAllowed: () => boolean): RelayTracingConsent {
  return { current: () => null, update: () => {} };
}

export function layer(
  _config: RelayClientTracingConfig | null,
  _resource: RelayClientTracingResource,
  _options?: { readonly consent?: RelayTracingConsent },
): Layer.Layer<never, never, HttpClient.HttpClient> {
  return Layer.succeed(RelayClientTracer, Option.none());
}
