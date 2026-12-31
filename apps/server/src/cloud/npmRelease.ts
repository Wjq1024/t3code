import {
  ServerNpmReleaseError,
  ServerNpmReleaseInput,
  type ServerNpmRelease,
} from "@t3tools/contracts/server";
import {
  cliReleaseIndexPageUrl,
  cliReleaseTagUrl,
  newestCliReleaseVersion,
  type CliReleaseChannel,
} from "@t3tools/shared/cliRelease";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optional(Schema.Boolean),
});
const ReleaseIndex = Schema.Array(Release);
const decodeReleaseIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseIndex));
const decodeRelease = Schema.decodeUnknownEffect(Schema.fromJsonString(Release));
const decodeInput = Schema.decodeUnknownEffect(ServerNpmReleaseInput);

const RELEASE_INDEX_TIMEOUT = Duration.seconds(15);
const RELEASE_INDEX_MAX_PAGES = 10;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export class NpmRelease extends Context.Service<
  NpmRelease,
  {
    readonly get: (
      input: ServerNpmReleaseInput,
    ) => Effect.Effect<ServerNpmRelease | null, ServerNpmReleaseError>;
  }
>()("t3/cloud/npmRelease") {}

/** Resolve release metadata from the fork's GitHub Releases index, never from upstream npm. */
export const make = Effect.fn("NpmRelease.make")(function* () {
  const http = yield* HttpClient.HttpClient;
  const lookup = Effect.fn("NpmRelease.lookup")(function* (spec: string) {
    const unreachable = new ServerNpmReleaseError({
      reason: "The fork release index could not be reached.",
    });
    const invalid = new ServerNpmReleaseError({
      reason: "The fork release index had an unexpected shape.",
    });
    const fetch = (url: string) =>
      HttpClientRequest.get(url).pipe(
        HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
        http.execute,
        Effect.flatMap((response) =>
          response.text.pipe(Effect.map((body) => ({ status: response.status, body }))),
        ),
        Effect.mapError(() => unreachable),
        Effect.timeoutOrElse({
          duration: RELEASE_INDEX_TIMEOUT,
          orElse: () => Effect.fail(unreachable),
        }),
      );
    if (spec !== "latest" && spec !== "nightly") {
      const response = yield* fetch(cliReleaseTagUrl(spec));
      if (response.status === 404) return null;
      if (response.status < 200 || response.status >= 300) return yield* unreachable;
      const release = yield* decodeRelease(response.body).pipe(Effect.mapError(() => invalid));
      if (release.tag_name !== `v${spec}` || release.draft === true) return null;
      return { version: spec };
    }
    const channel: CliReleaseChannel = spec === "nightly" ? "nightly" : "stable";
    for (let page = 1; page <= RELEASE_INDEX_MAX_PAGES; page += 1) {
      const response = yield* fetch(cliReleaseIndexPageUrl(page));
      if (response.status < 200 || response.status >= 300) return yield* unreachable;
      const releases = yield* decodeReleaseIndex(response.body).pipe(
        Effect.mapError(() => invalid),
      );
      const version = newestCliReleaseVersion(releases, channel);
      if (version !== undefined) return { version };
      if (releases.length === 0) break;
    }
    return null;
  });
  const cache = yield* Cache.makeWith(lookup, {
    capacity: 32,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero),
  });
  return NpmRelease.of({
    get: Effect.fn("NpmRelease.get")(function* (input) {
      const { spec } = yield* decodeInput(input).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- RPC wire error with no cause field; the reason already names the invalid input
          () => new ServerNpmReleaseError({ reason: "Invalid release version or track." }),
        ),
      );
      if (spec === "latest" || spec === "nightly" || EXACT_VERSION.test(spec)) {
        return yield* Cache.get(cache, spec);
      }
      return yield* new ServerNpmReleaseError({ reason: "Invalid release version or track." });
    }),
  });
});

export const layer = Layer.effect(NpmRelease, make());
