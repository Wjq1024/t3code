import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ServerConfig from "./config.ts";

it.layer(NodeServices.layer)("server config cleanup", (it) => {
  it.effect("removes the legacy telemetry identity file during directory setup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-config-cleanup-" });
      const paths = yield* ServerConfig.deriveServerPaths(baseDir, undefined);
      const legacy = path.join(paths.stateDir, ["anonymous", "id"].join("-"));
      yield* fs.makeDirectory(paths.stateDir, { recursive: true });
      yield* fs.writeFileString(legacy, "legacy-id\n");

      yield* ServerConfig.ensureServerDirectories(paths);

      expect(yield* fs.exists(legacy)).toBe(false);
    }),
  );
});
