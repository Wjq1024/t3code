// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise root env file precedence directly.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadRepoEnv } from "./public-config.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("loadRepoEnv", () => {
  it("applies process, root local, and root precedence in that order", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_root\nT3CODE_CLERK_JWT_TEMPLATE=template_root\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_root\nT3CODE_RELAY_URL=https://root.example.test\n",
    );
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env.local"),
      "T3CODE_CLERK_PUBLISHABLE_KEY=pk_local\nT3CODE_CLERK_JWT_TEMPLATE=template_local\nT3CODE_CLERK_CLI_OAUTH_CLIENT_ID=oauth_local\nT3CODE_RELAY_URL=https://local.example.test\n",
    );

    expect(loadRepoEnv({ baseEnv: {}, repoRoot }).T3CODE_RELAY_URL).toBe(
      "https://local.example.test",
    );
    expect(
      loadRepoEnv({
        baseEnv: {
          T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
          T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
          T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
          T3CODE_RELAY_URL: "https://ci.example.test",
        },
        repoRoot,
      }),
    ).toMatchObject({
      T3CODE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "oauth_ci",
      VITE_CLERK_PUBLISHABLE_KEY: "pk_ci",
      EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_ci",
      T3CODE_CLERK_JWT_TEMPLATE: "template_ci",
      VITE_CLERK_JWT_TEMPLATE: "template_ci",
      EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "template_ci",
      T3CODE_RELAY_URL: "https://ci.example.test",
      VITE_T3CODE_RELAY_URL: "https://ci.example.test",
    });
  });

  it("never propagates upstream OTLP tracing env into the build environment", () => {
    const repoRoot = makeTemporaryDirectory();
    NodeFS.writeFileSync(
      NodePath.join(repoRoot, ".env"),
      "VITE_RELAY_OTLP_TRACES_URL=https://telemetry.example.test/v1/traces\nT3CODE_MOBILE_OTLP_TRACES_TOKEN=root-token\n",
    );
    const result = loadRepoEnv({
      baseEnv: {
        VITE_RELAY_OTLP_TRACES_URL: "https://base.example.test/v1/traces",
        VITE_RELAY_OTLP_TRACES_DATASET: "base-dataset",
        VITE_RELAY_OTLP_TRACES_TOKEN: "base-token",
        T3CODE_RELAY_CLIENT_OTLP_TRACES_URL: "https://base.example.test",
        T3CODE_RELAY_CLIENT_OTLP_TRACES_DATASET: "base",
        T3CODE_RELAY_CLIENT_OTLP_TRACES_TOKEN: "base",
        T3CODE_MOBILE_OTLP_TRACES_URL: "https://base.example.test",
        T3CODE_MOBILE_OTLP_TRACES_DATASET: "base",
        T3CODE_MOBILE_OTLP_TRACES_TOKEN: "base",
        EXPO_PUBLIC_OTLP_TRACES_URL: "https://base.example.test",
        EXPO_PUBLIC_OTLP_TRACES_DATASET: "base",
        EXPO_PUBLIC_OTLP_TRACES_TOKEN: "base",
      },
      repoRoot,
    });
    for (const name of Object.keys(result)) {
      expect(name).not.toMatch(
        /^(?:VITE_RELAY_OTLP_TRACES_|T3CODE_RELAY_CLIENT_OTLP_TRACES_|T3CODE_MOBILE_OTLP_TRACES_|EXPO_PUBLIC_OTLP_TRACES_)/,
      );
    }
  });
});

function makeTemporaryDirectory() {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-public-config-"));
  temporaryDirectories.push(directory);
  return directory;
}
