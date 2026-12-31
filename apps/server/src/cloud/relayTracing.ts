// Relay tracing is removed in the trulyopen fork: no traces leave the machine for T3 Connect.

import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { TelemetryTier } from "@t3tools/contracts/settings";
import * as Layer from "effect/Layer";

/** Relay traces are always disallowed in this fork. */
export const allowedFor = (
  _env: Readonly<Record<string, string | undefined>>,
  _policy: ManagedPolicySummary | undefined,
  _configuredTier?: TelemetryTier,
) => false;

export const layerHeadlessRelayClient = Layer.empty;
export const layerServerRelayBroker = Layer.empty;
