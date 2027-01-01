// Source strings. Every other locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "T3 Code",
    defaultDescription: "T3 Code. The best way to manage your agents.",
    socialImageAlt:
      "T3 Code: the best way to manage your agents. Claude Code, Codex, OpenCode, Grok Build, Muse Code, Antigravity",
    homeLabel: "T3 Code home",
    docs: "Docs",
    webApp: "Upstream web (telemetry)",
    webAppWarning:
      "app.t3.codes is a separate upstream hosted web client that retains upstream telemetry. Use your local web app instead.",
    download: "Download",
    starsLabel: "Star T3 Code on GitHub, {stars} stars",
    githubStars: "{stars} GitHub stars",
    language: "Language",
    mitLicensed: "MIT licensed",
    terms: "Terms",
    privacy: "Privacy",
    security: "Security",
  },
  home: {
    title: "T3 Code | The best way to manage your agents",
    description: "T3 Code. The best way to manage your agents.",
    heroTitle: ["The best way to", "manage your", "agents."],
    heroSub: "Built for your computers, your agents, and {subs}. T3 Code works with everything.",
    heroSubs: "your subscriptions",
    downloadForMac: "Download for macOS",
    downloadForWindows: "Download for Windows",
    downloadForLinux: "Download for Linux",
    desktop: "Desktop",
    heroSource: "Steal our code",
    appOfTheYear: "App of the Year",
    sourceLink: "Steal our code (legally)",
    screenshotAlt: "T3 Code running Claude, Codex, Muse, and Gemini subagents in one thread",
    endorsementsTitle: "Tolerated by over {users} devs",
    harnessTitle: ["Bring your", "own sub."],
    googleSignIn: "Google sign-in",
    browserSignIn: "Browser sign-in",
    phoneAlt: "T3 Code on a phone, listing agent threads from three machines",
    phonesTitle: ["Your agents, always within reach,", "from any device"],
    phoneCaptions: {
      threads: "Every agent, every machine, one inbox.",
      thread: "Talk to the agent, not the laptop.",
      review: "Read every line before it ships.",
      terminal: "A real terminal, wherever you are.",
    },
    phoneNote:
      "Screenshots show the upstream mobile app. This fork publishes no mobile builds; upstream App Store and Google Play apps retain upstream telemetry.",
    liveActivityAlt: "Lock Screen Live Activity: 3 active agents, 2 need attention",
    relayTitle: ["Use all your agents and", "all your computers together"],
    relayPrompt: "I like your proposal. Have {astra} review it and {neon} build it on {mac}",
    relayMachines: { phone: "Your phone", linux: "Linux box" },
    relaySteps: {
      ask: "Asks Astra for a review",
      review: "Finds a hole in the plan",
      fix: "Fixes it, then sends it to Neon",
      build: "Builds it",
      done: "It's built and ready to try.",
    },
    relayDone: "Done",
    openTitle: "If you don't like something, fork it.",
    openLead: "Every line is open source.",
    openPoints: [
      { lead: "Change the UI.", rest: "Restyle every surface to match your taste." },
      { lead: "Add an agent.", rest: "Wire in your own tools, models, and flows." },
      { lead: "Ship your own build.", rest: "Self-host it, or ship it under your own name." },
    ],
    ctaTitle: ["Your agents deserve", "better than a terminal."],
  },
  download: {
    title: "Download T3 Code for macOS, Windows, and Linux | T3 Code",
    description:
      "Download the telemetry-free trulyopen fork of T3 Code for macOS, Windows, or Linux from its GitHub Releases page. Upstream iOS and Android store apps are upstream builds that retain upstream telemetry.",
    breadcrumb: "Download",
    heading: "Download T3 Code",
    intelNote: "On an Intel Mac? {link}.",
    intelLink: "Download the x64 build",
    linuxNote:
      "Desktop auto-updates are disabled in this fork. Download a newer .deb or AppImage from the fork's GitHub Releases page and update manually.",
    mobile: "Mobile",
    iphoneIpad: "iPhone & iPad",
    mobileStoreWarning:
      "This fork publishes no mobile builds. The App Store and Google Play apps are upstream builds that retain upstream telemetry.",
    terminal: "Terminal",
    allBuilds: "All builds are on the {link}",
    releasesPage: "GitHub releases page",
    builtAgo: "Built {age}",
    releasesFallback: "Releases",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
