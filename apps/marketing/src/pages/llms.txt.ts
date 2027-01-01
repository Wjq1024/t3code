import type { APIRoute } from "astro";

import { GITHUB_REPOSITORY_URL } from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# T3 Code

> ${SITE_TAGLINE}. T3 Code is free, MIT-licensed, and built by T3 Tools Inc. It runs Claude Code, Codex, Grok Build, Muse Code, OpenCode, Antigravity, and other coding agents from one desktop, web, and mobile app.

The trulyopen fork publishes its telemetry-free desktop and CLI builds only from ${GITHUB_REPOSITORY_URL}/releases. Upstream npm packages, upstream t3.codes installers, the upstream hosted web app at https://app.t3.codes, and the upstream iOS App Store and Google Play apps belong to upstream T3 Code and retain upstream telemetry; they are not fork builds. Run the fork locally (or self-host its web build) for the telemetry-free web app.

## Fork links

- [Documentation](${absoluteUrl("/docs")}): the user guide; its own index for agents is ${absoluteUrl("/docs/llms.txt")}
- [Download T3 Code](${GITHUB_REPOSITORY_URL}/releases/latest): macOS, Windows, and Linux fork installers
- [Upstream web app](https://app.t3.codes): separate upstream hosted client that retains upstream telemetry; use the fork's local or self-hosted web app instead
- [Source code](${GITHUB_REPOSITORY_URL}): the MIT-licensed fork repository
- [Releases](${GITHUB_REPOSITORY_URL}/releases): fork release builds and changelogs

Mobile apps: this fork publishes no mobile app builds. The upstream App Store and Google Play apps are upstream builds that retain upstream telemetry and are not fork builds.

## Policies

- [Security policy](${absoluteUrl("/security-policy")})
- [Privacy policy](${absoluteUrl("/privacy-policy")})
- [Terms of service](${absoluteUrl("/terms-of-service")})
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
