import Constants from "expo-constants";
import { Observe } from "expo-observe";

const appVariant: unknown = Constants.expoConfig?.extra?.appVariant;

// Trulyopen fork: mobile crash reporting is not sent to T3's relay or any remote collector.
export const crashReportingAvailable = false;

export async function setCrashReportsEnabled(_enabled: boolean) {
  Observe.configure({
    dispatchingEnabled: false,
    errorHandlingEnabled: false,
    ...(typeof appVariant === "string" ? { environment: appVariant } : {}),
  });
}

void setCrashReportsEnabled(false);
