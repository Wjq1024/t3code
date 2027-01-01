// Polish. Same shape as `en` (see `Messages`). `{name}` placeholders survive translation.
import type { Messages } from "./en";

export const pl: Messages = {
  layout: {
    defaultTitle: "T3 Code",
    defaultDescription: "T3 Code. Najlepszy sposób na zarządzanie agentami.",
    socialImageAlt:
      "T3 Code: najlepszy sposób na zarządzanie agentami. Claude Code, Codex, OpenCode, Grok Build, Muse Code, Antigravity",
    homeLabel: "Strona główna T3 Code",
    docs: "Dokumentacja",
    webApp: "Web upstream (telemetria)",
    webAppWarning:
      "app.t3.codes to oddzielny hostowany klient upstream, który zachowuje telemetrię upstream. Użyj zamiast tego lokalnej aplikacji webowej.",
    download: "Pobierz",
    starsLabel: "Oznacz T3 Code gwiazdką na GitHubie, {stars} gwiazdek",
    githubStars: "{stars} gwiazdek na GitHubie",
    language: "Język",
    mitLicensed: "Licencja MIT",
    terms: "Warunki",
    privacy: "Prywatność",
    security: "Bezpieczeństwo",
  },
  home: {
    title: "T3 Code | Najlepszy sposób na zarządzanie agentami",
    description: "T3 Code. Najlepszy sposób na zarządzanie agentami.",
    heroTitle: ["Najlepszy sposób", "na zarządzanie", "agentami."],
    heroSub:
      "Stworzony dla Twoich komputerów, Twoich agentów i {subs}. T3 Code działa ze wszystkim.",
    heroSubs: "Twoich subskrypcji",
    downloadForMac: "Pobierz na macOS",
    downloadForWindows: "Pobierz na Windows",
    downloadForLinux: "Pobierz na Linuksa",
    desktop: "Komputer",
    heroSource: "Ukradnij nasz kod",
    appOfTheYear: "Aplikacja roku",
    sourceLink: "Ukradnij nasz kod (legalnie)",
    screenshotAlt: "T3 Code uruchamiający subagenty Claude, Codex, Muse i Gemini w jednym wątku",
    endorsementsTitle: "Tolerowany przez ponad {users} programistów",
    harnessTitle: ["Przynieś własną", "subskrypcję."],
    googleSignIn: "Logowanie Google",
    browserSignIn: "Logowanie w przeglądarce",
    phoneAlt: "T3 Code na telefonie z wątkami agentów z trzech maszyn",
    phonesTitle: ["Twoi agenci zawsze pod ręką,", "na każdym urządzeniu"],
    phoneCaptions: {
      threads: "Wszyscy agenci i maszyny w jednej skrzynce.",
      thread: "Rozmawiaj z agentem, nie z laptopem.",
      review: "Przeczytaj każdą linię, zanim ją wydasz.",
      terminal: "Prawdziwy terminal, gdziekolwiek jesteś.",
    },
    phoneNote:
      "Zrzuty ekranu pokazują aplikację mobilną upstream. Ten fork nie publikuje kompilacji mobilnych; aplikacje upstream w App Store i Google Play zachowują telemetrię upstream.",
    liveActivityAlt: "Aktywność na żywo na ekranie blokady: 3 aktywnych agentów, 2 wymaga uwagi",
    relayTitle: ["Używaj wszystkich agentów i", "wszystkich komputerów razem"],
    relayPrompt:
      "Podoba mi się Twoja propozycja. Niech {astra} ją sprawdzi, a {neon} zbuduje na {mac}",
    relayMachines: { phone: "Twój telefon", linux: "PC z Linuksem" },
    relaySteps: {
      ask: "Prosi Astrę o sprawdzenie",
      review: "Znajduje lukę w planie",
      fix: "Poprawia plan i przekazuje go Neon",
      build: "Buduje",
      done: "Możesz wypróbować.",
    },
    relayDone: "Gotowe",
    openTitle: "Nie podoba Ci się coś? Sforkuj to.",
    openLead: "Każda linijka jest open source.",
    openPoints: [
      { lead: "Zmień interfejs.", rest: "Przystosuj każdy ekran do własnego gustu." },
      { lead: "Dodaj agenta.", rest: "Podłącz własne narzędzia, modele i przepływy." },
      {
        lead: "Wydaj własną wersję.",
        rest: "Hostuj ją samodzielnie albo wydaj pod własną nazwą.",
      },
    ],
    ctaTitle: ["Twoi agenci zasługują na coś", "lepszego niż terminal."],
  },
  download: {
    title: "Pobierz T3 Code na macOS, Windows i Linux | T3 Code",
    description:
      "Pobierz wersję trulyopen fork T3 Code bez telemetrii dla macOS, Windows lub Linux ze strony GitHub Releases. Aplikacje iOS i Android ze sklepów to kompilacje upstream, które zachowują telemetrię upstream.",
    breadcrumb: "Pobierz",
    heading: "Pobierz T3 Code",
    intelNote: "Masz Maca z Intelem? {link}.",
    intelLink: "Pobierz wersję x64",
    linuxNote:
      "Automatyczne aktualizacje wersji desktopowej są w tym forku wyłączone. Pobierz nowszy plik .deb lub AppImage ze strony GitHub Releases forka i zaktualizuj ręcznie.",
    mobile: "Mobile",
    iphoneIpad: "iPhone i iPad",
    mobileStoreWarning:
      "Ten fork nie publikuje kompilacji mobilnych. Aplikacje w App Store i Google Play to kompilacje upstream, które zachowują telemetrię upstream.",
    terminal: "Terminal",
    allBuilds: "Wszystkie wersje znajdziesz na: {link}",
    releasesPage: "stronie wydań na GitHubie",
    builtAgo: "Zbudowano {age}",
    releasesFallback: "Wydania",
  },
};
