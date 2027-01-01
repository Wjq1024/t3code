import type { Messages } from "./en";

export const fr: Messages = {
  layout: {
    defaultTitle: "T3 Code",
    defaultDescription: "T3 Code. La meilleure façon de gérer vos agents.",
    socialImageAlt:
      "T3 Code : la meilleure façon de gérer vos agents. Claude Code, Codex, OpenCode, Grok Build, Muse Code, Antigravity",
    homeLabel: "Accueil T3 Code",
    docs: "Docs",
    webApp: "Web upstream (télémétrie)",
    webAppWarning:
      "app.t3.codes est un client web hébergé en amont qui conserve la télémétrie en amont. Utilisez plutôt votre application web locale.",
    download: "Télécharger",
    starsLabel: "Mettre une étoile à T3 Code sur GitHub, {stars} étoiles",
    githubStars: "{stars} étoiles sur GitHub",
    language: "Langue",
    mitLicensed: "Licence MIT",
    terms: "Conditions",
    privacy: "Confidentialité",
    security: "Sécurité",
  },
  home: {
    title: "T3 Code | La meilleure façon de gérer vos agents",
    description: "T3 Code. La meilleure façon de gérer vos agents.",
    heroTitle: ["La meilleure façon", "de gérer", "vos agents."],
    heroSub: "Conçu pour vos ordinateurs, vos agents et {subs}. T3 Code fonctionne avec tout.",
    heroSubs: "vos abonnements",
    downloadForMac: "Télécharger pour macOS",
    downloadForWindows: "Télécharger pour Windows",
    downloadForLinux: "Télécharger pour Linux",
    desktop: "Ordinateur",
    heroSource: "Volez notre code",
    appOfTheYear: "App de l'année",
    sourceLink: "Volez notre code (légalement)",
    screenshotAlt:
      "T3 Code exécutant des sous-agents Claude, Codex, Muse et Gemini dans un même fil",
    endorsementsTitle: "Toléré par plus de {users} devs",
    harnessTitle: ["Apportez votre", "abonnement."],
    googleSignIn: "Connexion Google",
    browserSignIn: "Connexion dans le navigateur",
    phoneAlt: "T3 Code sur un téléphone, avec les fils d'agents de trois machines",
    phonesTitle: ["Vos agents toujours à portée,", "sur tous vos appareils"],
    phoneCaptions: {
      threads: "Tous les agents, toutes les machines, une seule boîte.",
      thread: "Parlez à l'agent, pas à l'ordinateur.",
      review: "Relisez chaque ligne avant qu'elle parte.",
      terminal: "Un vrai terminal, où que vous soyez.",
    },
    phoneNote:
      "Les captures montrent l'application mobile upstream. Ce fork ne publie aucune version mobile ; les applications upstream de l'App Store et de Google Play conservent la télémétrie upstream.",
    liveActivityAlt:
      "Activité en direct sur l'écran verrouillé : 3 agents actifs, 2 demandent votre attention",
    relayTitle: ["Utilisez tous vos agents et", "tous vos ordinateurs ensemble"],
    relayPrompt:
      "J'aime ta proposition. Demande à {astra} de la relire et à {neon} de la coder sur {mac}",
    relayMachines: { phone: "Votre téléphone", linux: "PC Linux" },
    relaySteps: {
      ask: "Demande une relecture à Astra",
      review: "Trouve une faille dans le plan",
      fix: "La corrige et passe le plan à Neon",
      build: "Construit le tout",
      done: "C'est prêt à essayer.",
    },
    relayDone: "Terminé",
    openTitle: "Si quelque chose ne vous plaît pas, forkez-le.",
    openLead: "Chaque ligne est open source.",
    openPoints: [
      { lead: "Changez l'interface.", rest: "Personnalisez chaque écran à votre goût." },
      { lead: "Ajoutez un agent.", rest: "Branchez vos propres outils, modèles et workflows." },
      {
        lead: "Publiez votre propre version.",
        rest: "Hébergez-la vous-même ou distribuez-la sous votre nom.",
      },
    ],
    ctaTitle: ["Vos agents méritent", "mieux qu'un terminal."],
  },
  download: {
    title: "Télécharger T3 Code pour macOS, Windows et Linux | T3 Code",
    description:
      "Téléchargez le fork trulyopen de T3 Code, sans télémétrie, pour macOS, Windows ou Linux depuis sa page GitHub Releases. Les apps iOS et Android des boutiques sont des builds upstream qui conservent la télémétrie upstream.",
    breadcrumb: "Télécharger",
    heading: "Télécharger T3 Code",
    intelNote: "Sur un Mac Intel ? {link}.",
    intelLink: "Téléchargez la version x64",
    linuxNote:
      "Les mises à jour automatiques de bureau sont désactivées dans ce fork. Téléchargez un fichier .deb ou AppImage plus récent depuis la page GitHub Releases du fork et mettez-le à jour manuellement.",
    mobile: "Mobile",
    iphoneIpad: "iPhone et iPad",
    mobileStoreWarning:
      "Ce fork ne publie aucune version mobile. Les applications App Store et Google Play sont des versions upstream qui conservent la télémétrie upstream.",
    terminal: "Terminal",
    allBuilds: "Toutes les versions sont sur la {link}",
    releasesPage: "page des releases GitHub",
    builtAgo: "Compilé {age}",
    releasesFallback: "Versions",
  },
};
