import type { Messages } from "./en";

export const de: Messages = {
  layout: {
    defaultTitle: "T3 Code",
    defaultDescription: "T3 Code. Die beste Art, deine Agenten zu steuern.",
    socialImageAlt:
      "T3 Code: Die beste Art, deine Agenten zu steuern. Claude Code, Codex, OpenCode, Grok Build, Muse Code, Antigravity",
    homeLabel: "Startseite von T3 Code",
    docs: "Doku",
    webApp: "Upstream-Web (Telemetrie)",
    webAppWarning:
      "app.t3.codes ist ein separater Upstream-Webclient mit Upstream-Telemetrie. Nutze stattdessen deine lokale Web-App.",
    download: "Download",
    starsLabel: "T3 Code auf GitHub einen Stern geben, {stars} Sterne",
    githubStars: "{stars} GitHub-Sterne",
    language: "Sprache",
    mitLicensed: "MIT-lizenziert",
    terms: "Nutzungsbedingungen",
    privacy: "Datenschutz",
    security: "Sicherheit",
  },
  home: {
    title: "T3 Code | Die beste Art, deine Agenten zu steuern",
    description: "T3 Code. Die beste Art, deine Agenten zu steuern.",
    heroTitle: ["Die beste Art,", "deine Agenten", "zu steuern."],
    heroSub: "Gemacht für deine Rechner, deine Agenten und {subs}. T3 Code funktioniert mit allem.",
    heroSubs: "deine Abos",
    downloadForMac: "Für macOS herunterladen",
    downloadForWindows: "Für Windows herunterladen",
    downloadForLinux: "Für Linux herunterladen",
    desktop: "Desktop",
    heroSource: "Klau unseren Code",
    appOfTheYear: "App des Jahres",
    sourceLink: "Klau unseren Code (legal)",
    screenshotAlt:
      "T3 Code führt Subagenten von Claude, Codex, Muse und Gemini in einem Thread aus",
    endorsementsTitle: "Toleriert von über {users} Devs",
    harnessTitle: ["Eigenes Abo", "mitbringen."],
    googleSignIn: "Google-Anmeldung",
    browserSignIn: "Anmeldung im Browser",
    phoneAlt: "T3 Code auf einem Handy mit Agenten-Threads von drei Rechnern",
    phonesTitle: ["Deine Agenten immer erreichbar,", "auf jedem Gerät"],
    phoneCaptions: {
      threads: "Alle Agenten, alle Rechner, ein Posteingang.",
      thread: "Sprich mit dem Agenten, nicht mit dem Laptop.",
      review: "Lies jede Zeile, bevor sie rausgeht.",
      terminal: "Ein echtes Terminal, wo immer du bist.",
    },
    phoneNote:
      "Die Screenshots zeigen die Upstream-App für Mobilgeräte. Dieser Fork veröffentlicht keine mobilen Builds; die Upstream-Apps im App Store und bei Google Play behalten die Upstream-Telemetrie.",
    liveActivityAlt: "Live-Aktivität auf dem Sperrbildschirm: 3 aktive Agenten, 2 brauchen dich",
    relayTitle: ["Nutze alle deine Agenten und", "alle deine Rechner zusammen"],
    relayPrompt:
      "Dein Vorschlag gefällt mir. Lass {astra} ihn prüfen und {neon} ihn auf {mac} bauen",
    relayMachines: { phone: "Dein Handy", linux: "Linux-Rechner" },
    relaySteps: {
      ask: "Bittet Astra um ein Review",
      review: "Findet eine Lücke im Plan",
      fix: "Behebt sie und gibt an Neon ab",
      build: "Baut es",
      done: "Gebaut und bereit zum Testen.",
    },
    relayDone: "Fertig",
    openTitle: "Wenn dir etwas nicht gefällt, forke es.",
    openLead: "Jede Zeile ist Open Source.",
    openPoints: [
      { lead: "Ändere die UI.", rest: "Gestalte jede Oberfläche nach deinem Geschmack." },
      { lead: "Füge einen Agenten hinzu.", rest: "Binde eigene Tools, Modelle und Abläufe ein." },
      {
        lead: "Veröffentliche deinen eigenen Build.",
        rest: "Hoste ihn selbst oder veröffentliche ihn unter deinem eigenen Namen.",
      },
    ],
    ctaTitle: ["Deine Agenten verdienen", "Besseres als ein Terminal."],
  },
  download: {
    title: "T3 Code für macOS, Windows und Linux herunterladen | T3 Code",
    description:
      "Lade den telemetriefreien trulyopen-Fork von T3 Code für macOS, Windows oder Linux über die GitHub-Releases-Seite herunter. Die iOS- und Android-Apps im App Store und bei Google Play sind Upstream-Builds und behalten die Upstream-Telemetrie.",
    breadcrumb: "Download",
    heading: "T3 Code herunterladen",
    intelNote: "Mac mit Intel-Chip? {link}.",
    intelLink: "Lade den x64-Build herunter",
    linuxNote:
      "Desktop-Auto-Updates sind in diesem Fork deaktiviert. Lade ein neueres .deb- oder AppImage-Paket von der GitHub-Releases-Seite des Forks herunter und aktualisiere manuell.",
    mobile: "Mobil",
    iphoneIpad: "iPhone & iPad",
    mobileStoreWarning:
      "Dieser Fork veröffentlicht keine mobilen Builds. Die Apps im App Store und bei Google Play sind Upstream-Builds mit Upstream-Telemetrie.",
    terminal: "Terminal",
    allBuilds: "Alle Builds findest du auf der {link}",
    releasesPage: "GitHub-Releases-Seite",
    builtAgo: "Erstellt {age}",
    releasesFallback: "Releases",
  },
};
