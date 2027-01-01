import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "./config.ts";

it.layer(NodeServices.layer)("server config directories", (it) => {
  it.effect("creates the state, log, attachment, and cache directories", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-config-dirs-" });
      const paths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);

      yield* ServerConfig.ensureServerDirectories(paths);

      expect(yield* fs.exists(paths.stateDir)).toBe(true);
      expect(yield* fs.exists(paths.logsDir)).toBe(true);
      expect(yield* fs.exists(paths.attachmentsDir)).toBe(true);
      expect(yield* fs.exists(paths.providerStatusCacheDir)).toBe(true);
    }),
  );
});
