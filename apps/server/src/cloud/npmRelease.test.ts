import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as NpmRelease from "./npmRelease.ts";

const stable = "0.1.18";
const nightly = "0.1.18-nightly.20261231.1";
const releaseJson = (
  tags: ReadonlyArray<string | { readonly tag: string; readonly draft?: boolean }>,
) =>
  JSON.stringify(
    tags.map((entry) => {
      const tag = typeof entry === "string" ? entry : entry.tag;
      const draft = typeof entry === "string" ? false : (entry.draft ?? false);
      return { tag_name: `v${tag}`, draft };
    }),
  );

const makeService = (handle: HttpClient.HttpClient["execute"]) =>
  NpmRelease.make().pipe(Effect.provideService(HttpClient.HttpClient, HttpClient.make(handle)));

it.effect.each([
  { spec: "latest", tags: [nightly, stable], expected: stable },
  { spec: "nightly", tags: [stable, nightly], expected: nightly },
  { spec: stable, tags: [stable], expected: stable },
  { spec: "9.9.9", tags: [stable], expected: null },
])("resolves $spec from the fork GitHub Releases index", (fixture) =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService((request) => {
      urls.push(request.url);
      const url = new URL(request.url);
      if (url.pathname.includes("/releases/tags/")) {
        const tag = decodeURIComponent(url.pathname.split("/").pop()?.replace(/^v/, "") ?? "");
        const match = fixture.tags.includes(tag) ? tag : undefined;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            match === undefined
              ? new Response("not found", { status: 404 })
              : new Response(releaseJson([match]).replace(/^\[|\]$/g, "")),
          ),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(releaseJson(fixture.tags))),
      );
    });
    expect(yield* service.get({ spec: fixture.spec })).toEqual(
      fixture.expected === null ? null : { version: fixture.expected },
    );
    const exact = !["latest", "nightly"].includes(fixture.spec);
    expect(urls).toEqual([
      exact
        ? `https://api.github.com/repos/Wjq1024/t3code/releases/tags/v${fixture.spec}`
        : "https://api.github.com/repos/Wjq1024/t3code/releases?per_page=100&page=1",
    ]);
    expect(urls.join("\n")).not.toContain("registry.npmjs.org");
  }),
);

it.effect("does not return a draft release", () =>
  Effect.gen(function* () {
    const service = yield* makeService((request) => {
      const url = new URL(request.url);
      const response = url.pathname.includes("/releases/tags/")
        ? new Response(JSON.stringify({ tag_name: `v${stable}`, draft: true }))
        : new Response(releaseJson([{ tag: stable, draft: true }]));
      return Effect.succeed(HttpClientResponse.fromWeb(request, response));
    });
    expect(yield* service.get({ spec: "latest" })).toBeNull();
    expect(yield* service.get({ spec: stable })).toBeNull();
  }),
);

it.effect("pages through the release index until it finds the requested track", () =>
  Effect.gen(function* () {
    const urls: string[] = [];
    const service = yield* makeService((request) => {
      urls.push(request.url);
      const page = new URL(request.url).searchParams.get("page");
      const tags = page === "1" ? [nightly] : [stable];
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(releaseJson(tags))));
    });
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: stable });
    expect(urls).toEqual([
      "https://api.github.com/repos/Wjq1024/t3code/releases?per_page=100&page=1",
      "https://api.github.com/repos/Wjq1024/t3code/releases?per_page=100&page=2",
    ]);
  }),
);

it.effect("caches successful lookups for one minute and retries failures", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* makeService((request) => {
      calls += 1;
      if (calls === 1) {
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response("not-json", { status: 500 })),
        );
      }
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, new Response(releaseJson([stable]))),
      );
    });
    expect(Result.isFailure(yield* service.get({ spec: "latest" }).pipe(Effect.result))).toBe(true);
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: stable });
    expect(calls).toBe(2);
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: stable });
    expect(calls).toBe(2);
    yield* TestClock.adjust("1 minute");
    expect(yield* service.get({ spec: "latest" })).toEqual({ version: stable });
    expect(calls).toBe(3);
  }),
);

it.effect("reports an unreachable release source and times out stalled responses", () =>
  Effect.gen(function* () {
    const unavailable = yield* makeService((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response("error", { status: 503 }))),
    ).pipe(Effect.flatMap((service) => service.get({ spec: "latest" }).pipe(Effect.result)));
    expect(Result.isFailure(unavailable)).toBe(true);
    if (Result.isFailure(unavailable)) {
      expect(unavailable.failure).toBeInstanceOf(ServerNpmReleaseError);
    }

    const service = yield* makeService((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(new ReadableStream()))),
    );
    const stalled = yield* service.get({ spec: "latest" }).pipe(Effect.result, Effect.forkChild);
    yield* TestClock.adjust("15 seconds");
    expect(Result.isFailure(yield* Fiber.join(stalled))).toBe(true);
  }),
);

it.effect("rejects invalid release specs before calling the release source", () =>
  Effect.gen(function* () {
    let calls = 0;
    const service = yield* makeService(() => {
      calls += 1;
      return Effect.die("invalid specs must not request the release source");
    });
    expect(
      Result.isFailure(
        yield* service.get({ spec: "--registry=https://example.com" }).pipe(Effect.result),
      ),
    ).toBe(true);
    expect(calls).toBe(0);
  }),
);
