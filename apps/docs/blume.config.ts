import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const DOCS_ROOT = NodePath.resolve(import.meta.dirname, "../../docs/user");

// The sidebar follows the "Documentation index" section of README.md.
function sidebarFromReadme() {
  const readme = NodeFS.readFileSync(NodePath.join(DOCS_ROOT, "README.md"), "utf8");
  const groups: { label: string; items: string[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Documentation index$/i.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
  }
  return ["/", ...groups];
}

const siteOrigin = (process.env.T3CODE_SITE_ORIGIN?.trim() || "https://wjq1024.github.io").replace(
  /\/+$/,
  "",
);

export default defineConfig({
  title: "T3 Code Docs",
  description:
    "How to install, use, and run T3 Code, the open-source control plane for coding agents.",
  logo: { image: "/logo.svg", text: "Code", href: "https://github.com/Wjq1024/t3code" },
  github: { owner: "Wjq1024", repo: "t3code", dir: "apps/docs" },
  theme: { mode: "dark", toggle: false },
  content: { root: DOCS_ROOT },
  navigation: {
    sidebar: sidebarFromReadme(),
    actions: [{ href: "https://github.com/Wjq1024/t3code/releases/latest", label: "Download" }],
    // The footer lists GitHub as a text link, like the marketing site.
    repo: false,
  },
  // Mirrors the marketing footer in apps/marketing/src/layouts/Layout.astro.
  footer: {
    copyright: `© ${new Date().getFullYear()} T3 Tools Inc · MIT licensed`,
    links: [
      { label: "GitHub", href: "https://github.com/Wjq1024/t3code" },
      { label: "Discord", href: "https://discord.gg/jn4EGJjrvv" },
      { label: "Download", href: "https://github.com/Wjq1024/t3code/releases/latest" },
      {
        label: "Terms",
        href: "https://github.com/Wjq1024/t3code/blob/trulyopen/apps/marketing/src/pages/terms-of-service.astro",
      },
      {
        label: "Privacy",
        href: "https://github.com/Wjq1024/t3code/blob/trulyopen/apps/marketing/src/pages/privacy-policy.astro",
      },
      {
        label: "Security",
        href: "https://github.com/Wjq1024/t3code/blob/trulyopen/apps/marketing/src/pages/security-policy.astro",
      },
    ],
  },
  ai: { openInChat: false },
  feedback: false,
  // apps/marketing serves the site-wide robots.txt.
  seo: { robots: false },
  // Served from apps/marketing's output under /docs on the configured fork site.
  deployment: { site: siteOrigin, base: "/docs" },
});
