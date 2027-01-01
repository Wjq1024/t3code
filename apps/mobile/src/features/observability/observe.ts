// Trulyopen fork: mobile crash reporting is not sent to T3's relay or any remote collector.
export const crashReportingAvailable = false;

const inertCrashReportConfig = {
  dispatchingEnabled: false,
  errorHandlingEnabled: false,
} as const;

export async function setCrashReportsEnabled(_enabled: boolean) {
  void inertCrashReportConfig;
}
