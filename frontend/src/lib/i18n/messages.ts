export type Locale = "en" | "es" | "fr";

export interface LocaleOption {
  code: Locale;
  label: string;
  nativeLabel: string;
}

export const DEFAULT_LOCALE: Locale = "en";

export const SUPPORTED_LOCALES: readonly LocaleOption[] = [
  { code: "en", label: "English", nativeLabel: "English" },
  { code: "es", label: "Spanish", nativeLabel: "Español" },
  { code: "fr", label: "French", nativeLabel: "Français" },
] as const;

export const messages = {
  en: {
    "nav.dashboard": "Dashboard",
    "nav.leagues": "My Leagues",
    "nav.createLeague": "Create League",
    "nav.team": "My Team",
    "nav.leaderboard": "Leaderboard",
    "nav.fixtures": "Fixtures",
    "nav.players": "Players",
    "nav.analytics": "Analytics",
    "nav.profile": "Profile",
    "header.searchPlaceholder": "Search leagues, teams, or players...",
    "header.notifications": "Notifications",
    "header.connectWallet": "Connect Wallet",
    "header.localeLabel": "Language",
    "auth.signIn": "Sign In",
    "auth.createAccount": "Create Account",
    "auth.signOut": "Sign Out",
    "players.title": "Player Browser",
    "players.showingCount": "Showing {{count}} players",
    "fixtures.title": "Matchday Fixtures",
    "fixtures.offlineCache": "Offline cache ({{time}})",
    "leaderboard.title": "Global Leaderboard",
    "common.loading": "Loading...",
    "common.retry": "Retry",
  },
  es: {
    "nav.dashboard": "Panel",
    "nav.leagues": "Mis Ligas",
    "nav.createLeague": "Crear Liga",
    "nav.team": "Mi Equipo",
    "nav.leaderboard": "Clasificación",
    "nav.fixtures": "Calendario",
    "nav.players": "Jugadores",
    "nav.analytics": "Analítica",
    "nav.profile": "Perfil",
    "header.searchPlaceholder": "Buscar ligas, equipos o jugadores...",
    "header.notifications": "Notificaciones",
    "header.connectWallet": "Conectar Billetera",
    "header.localeLabel": "Idioma",
    "auth.signIn": "Iniciar Sesión",
    "auth.createAccount": "Crear Cuenta",
    "auth.signOut": "Cerrar Sesión",
    "players.title": "Explorador de Jugadores",
    "players.showingCount": "Mostrando {{count}} jugadores",
    "fixtures.title": "Partidos de la Jornada",
    "fixtures.offlineCache": "Caché sin conexión ({{time}})",
    "leaderboard.title": "Clasificación Global",
    "common.loading": "Cargando...",
    "common.retry": "Reintentar",
  },
  fr: {
    "nav.dashboard": "Tableau de bord",
    "nav.leagues": "Mes Ligues",
    "nav.createLeague": "Créer une Ligue",
    "nav.team": "Mon Équipe",
    "nav.leaderboard": "Classement",
    "nav.fixtures": "Calendrier",
    "nav.players": "Joueurs",
    "nav.analytics": "Analytique",
    "nav.profile": "Profil",
    "header.searchPlaceholder": "Rechercher ligues, équipes ou joueurs...",
    "header.notifications": "Notifications",
    "header.connectWallet": "Connecter le Portefeuille",
    "header.localeLabel": "Langue",
    "auth.signIn": "Connexion",
    "auth.createAccount": "Créer un Compte",
    "auth.signOut": "Déconnexion",
    "players.title": "Explorateur de Joueurs",
    "players.showingCount": "Affichage de {{count}} joueurs",
    "fixtures.title": "Matchs de la Journée",
    "fixtures.offlineCache": "Cache hors ligne ({{time}})",
    "leaderboard.title": "Classement Global",
    "common.loading": "Chargement...",
    "common.retry": "Réessayer",
  },
} as const;

export type TranslationKey = keyof typeof messages.en;

export function isSupportedLocale(value: unknown): value is Locale {
  return value === "en" || value === "es" || value === "fr";
}

export function resolveLocale(input?: string | null): Locale {
  if (!input || typeof input !== "string") return DEFAULT_LOCALE;
  const normalized = input.trim().toLowerCase();
  if (isSupportedLocale(normalized)) return normalized;
  const base = normalized.split(/[-_]/)[0];
  if (isSupportedLocale(base)) return base;
  return DEFAULT_LOCALE;
}

export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>
): string {
  const dict = messages[locale] ?? messages[DEFAULT_LOCALE];
  const template: string = dict[key] ?? messages[DEFAULT_LOCALE][key] ?? key;
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, token: string) =>
    token in params ? String(params[token]) : `{{${token}}}`
  );
}
