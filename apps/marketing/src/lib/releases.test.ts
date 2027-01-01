import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createLatestReleaseLoader, fetchLatestRelease, RELEASES_URL } from "./releases";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("releases", () => {
  it("points release links at the fork repository", () => {
    expect(RELEASES_URL).toBe("https://github.com/Wjq1024/t3code/releases");
  });

  it("rejects a GitHub API error response instead of returning it as a release", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    vi.stubGlobal("fetch", async () =>
      Response.json({ message: "API rate limit exceeded" }, { status: 403 }),
    );

    await expect(fetchLatestRelease()).rejects.toThrow("403");
  });

  it("fetches the latest release from the fork", async () => {
    let requestedUrl: string | undefined;
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("fetch", async (url: string | URL) => {
      requestedUrl = String(url);
      return Response.json({
        tag_name: "v0.1.18",
        html_url: RELEASES_URL,
        published_at: "",
        assets: [],
      });
    });

    await expect(fetchLatestRelease()).resolves.toMatchObject({ tag_name: "v0.1.18" });
    expect(requestedUrl).toBe("https://api.github.com/repos/Wjq1024/t3code/releases/latest");
  });
});

describe("createLatestReleaseLoader", () => {
  it("ignores an older load's failure once a newer load resolved", async () => {
    const release = {
      tag_name: "v0.1.13",
      html_url: "https://github.com/Wjq1024/t3code/releases/tag/v0.1.13",
      published_at: "2026-12-01T00:00:00Z",
      assets: [
        { name: "T3-Code-0.1.13-x64.exe", browser_download_url: "https://example.com/x64.exe" },
      ],
    };
    const responses = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()];
    let call = 0;
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {} });
    vi.stubGlobal("fetch", () => responses[call++]!.promise);

    const loadLatestRelease = createLatestReleaseLoader();
    const first = loadLatestRelease();
    const second = loadLatestRelease();
    responses[1]!.resolve(Response.json(release));
    await expect(second).resolves.toEqual(release);
    responses[0]!.resolve(new Response("", { status: 503 }));

    await expect(first).resolves.toBeUndefined();
  });
});
