import { storePageUrl } from "@t3tools/client-runtime/app-store";
import * as Atom from "effect/reactivity/Atom";
import { Platform } from "react-native";

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

export const storePlatform = Platform.OS === "ios" ? "ios" : "android";

/** Store update offers are disabled in the trulyopen fork, which publishes no mobile builds. */
export const storeUpdateAtom = Atom.make<string | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:store-update"),
);

export function installStoreUpdateChecks(): () => void {
  return () => {};
}

export function openStorePage(): void {
  void tryOpenExternalUrl(storePageUrl(storePlatform));
}
