import type { APIRoute } from "astro";

import { ANDROID_PLAY_STORE_URL, GITHUB_REPOSITORY_URL, IOS_APP_STORE_URL } from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# T3 Code

> ${SITE_TAGLINE}. T3 Code is free, MIT-licensed, and built by T3 Tools Inc. It runs Claude Code, Codex, Grok Build, Muse Code, OpenCode, Antigravity, and other coding agents from one desktop, web, and mobile app.

The trulyopen fork publishes its telemetry-free desktop and CLI builds only from ${GITHUB_REPOSITORY_URL}/releases. Upstream npm packages, upstream t3.codes installers, and the upstream iOS App Store and Google Play apps belong to upstream T3 Code and retain upstream telemetry; they are not fork builds.

## Fork links

- [Documentation](${absoluteUrl("/docs")}): the user guide; its own index for agents is ${absoluteUrl("/docs/llms.txt")}
- [Download T3 Code](${GITHUB_REPOSITORY_URL}/releases/latest): macOS, Windows, and Linux fork installers
- [Web app](https://app.t3.codes): connect to a T3 Code server from a browser
- [Source code](${GITHUB_REPOSITORY_URL}): the MIT-licensed fork repository
- [Releases](${GITHUB_REPOSITORY_URL}/releases): fork release builds and changelogs
- [iOS app (upstream telemetry-enabled build)](${IOS_APP_STORE_URL})
- [Android app (upstream telemetry-enabled build)](${ANDROID_PLAY_STORE_URL})

## Policies

- [Security policy](${GITHUB_REPOSITORY_URL}/blob/trulyopen/apps/marketing/src/pages/security-policy.astro)
- [Privacy policy](${GITHUB_REPOSITORY_URL}/blob/trulyopen/apps/marketing/src/pages/privacy-policy.astro)
- [Terms of service](${GITHUB_REPOSITORY_URL}/blob/trulyopen/apps/marketing/src/pages/terms-of-service.astro)
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
