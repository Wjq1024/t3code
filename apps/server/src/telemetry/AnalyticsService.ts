// Product analytics is removed in the trulyopen fork. This inert service keeps the existing
// internal call sites compiling without collecting, persisting, or sending anything.

import {
  TelemetryLockedError,
  type ServerSetTelemetryTierInput,
  type ServerTelemetryStatus,
} from "@t3tools/contracts/server";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as Scope from "effect/Scope";

export interface TelemetryOwner {
  readonly source: "connect" | "device";
  /** `hashTelemetryId` of the source's raw id. */
  readonly ownerId: string;
}

/**
 * An automatic error report: closed codes and app frames, never a message or a stack. Kept only
 * as a type for callers that still describe one.
 */
export interface AnalyticsErrorReport {
  readonly runtime: "server" | "web" | "desktop";
  readonly source: string;
  readonly errorTag: string;
  readonly appFrames?: ReadonlyArray<string> | undefined;
  readonly provider?: string | undefined;
  readonly rawModel?: string | undefined;
}

const OFF_STATUS: ServerTelemetryStatus = {
  effectiveTier: "off",
  configuredTier: "off",
  lockedBy: "environment",
  lockDetail: "trulyopen",
};

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    /** This host's tier and any lock or pause. Always off in this build. */
    readonly status: Effect.Effect<ServerTelemetryStatus>;
    /** Emits the status now and after each change. Nothing changes in this build. */
    readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
    ) => Effect.Effect<boolean>;
    readonly recordError: (report: AnalyticsErrorReport) => Effect.Effect<boolean>;
    readonly setTier: (
      input: ServerSetTelemetryTierInput,
    ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError | ServerSettingsError>;
    readonly flush: Effect.Effect<void>;
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/telemetry/AnalyticsService") {}

const make = Effect.succeed(
  AnalyticsService.of({
    status: Effect.succeed(OFF_STATUS),
    statusChanges: Stream.empty,
    record: Effect.fn("AnalyticsService.record")(() => Effect.succeed(false)),
    recordError: Effect.fn("AnalyticsService.recordError")(() => Effect.succeed(false)),
    setTier: Effect.fn("AnalyticsService.setTier")(function* () {
      return yield* new TelemetryLockedError({
        lockedBy: "environment",
        lockDetail: "trulyopen",
        effectiveTier: "off",
      });
    }),
    flush: Effect.void,
    recordOwners: Effect.fn("AnalyticsService.recordOwners")(function* () {}),
    watchOwners: Effect.fn("AnalyticsService.watchOwners")(function* () {}),
  }),
);

export const layer = Layer.effect(AnalyticsService, make);
