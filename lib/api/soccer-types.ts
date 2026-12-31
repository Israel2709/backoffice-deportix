export type SeasonStatus =
  | "upcoming"
  | "current"
  | "finished"
  | "cancelled";

export type MatchBoStatus =
  | "scheduled"
  | "live"
  | "finished"
  | "cancelled";

/** Country catalog entry. MVP keys updates by `name` (or `code`); use that as `id`. */
export interface SoccerCountry {
  id: string;
  name: string;
  code: string | null;
  flag: string | null;
}

/**
 * League for BO UI. `id` is String(BFF league.id) — API-Sports numeric external id
 * when present (Firestore UUID also accepted by BFF `?id=`).
 */
export interface SoccerLeague {
  id: string;
  name: string;
  type: string;
  logo: string | null;
  country_name?: string | null;
  country_code?: string | null;
  name_alt?: string | null;
  logo_alt?: string | null;
  /** Country catalog key (name) for selects — MVP has no country UUID on leagues. */
  country_id?: string | null;
  sport_id?: string;
  /** Sports organization UUID when the league is assigned. */
  organization_id?: string | null;
  organization_name?: string | null;
}

export interface SoccerOrganizationRecord {
  id: string;
  name: string;
  abbreviation?: string | null;
  logo: string | null;
  logo_alt?: string | null;
  country_id: string | null;
  country_name?: string | null;
}

export interface SoccerTeam {
  id: string;
  league_id: string;
  name_short?: string | null;
  name_alt?: string | null;
  country_id?: string | null;
  status?: "active" | "inactive";
  logo_alt?: string | null;
  team: {
    /** Firestore UUID or numeric external id from BFF. */
    id: number | string;
    name: string;
    code: string | null;
    country: string | null;
    logo: string | null;
  };
}

/**
 * Season route id: `${leagueId}:${seasonDocId}` when the API returns a document id
 * (e.g. `262:9c1e…`). Legacy URLs still accept `${leagueId}:${year}`.
 */
export interface SoccerSeason {
  id: string;
  league_id: string;
  year: number;
  name?: string | null;
  /** Firestore season document id, when the BFF includes it. */
  doc_id?: string | null;
  start_date: string | null;
  end_date: string | null;
  current: boolean;
  status?: SeasonStatus;
}

/** Season roster row (`soccer_season_participants`). */
export interface SoccerParticipant {
  id: string;
  season_id: string;
  league_id: string;
  team_id: string;
}

/** Round id = round name (BFF GET `/fixtures/rounds` returns name strings). */
export interface SoccerRound {
  id: string;
  season_id: string;
  league_id: string;
  name: string;
  position: number;
  phase?: string | null;
}

export interface SoccerMatch {
  id: string;
  league_id: string;
  season_id: string;
  home_team_id: string;
  away_team_id: string;
  fixture_date: string;
  status: string;
  bo_status?: MatchBoStatus;
  goals: { home: number | null; away: number | null };
  teams: {
    home: { name: string; logo: string | null };
    away: { name: string; logo: string | null };
  };
  league: { round: string };
}

export interface SoccerStanding {
  id: string;
  team_id: string;
  /** Denormalized from BFF standings payload (available before team lookup). */
  team_name?: string | null;
  team_logo?: string | null;
  season_id: string;
  league_id: string;
  rank?: number;
  played: number;
  goals_for?: number;
  goals_against?: number;
  goal_difference?: number;
  points: number;
  wins: number;
  draws: number;
  losses: number;
}

export function teamDisplayName(team: SoccerTeam): string {
  return team.team?.name ?? "Sin nombre";
}

export function teamCode(team: SoccerTeam): string {
  return (team.team?.code ?? team.name_short ?? "").trim();
}

/** Primary logo, falling back to logo_alt. */
export function teamLogoUrl(team: SoccerTeam): string | null {
  return team.team?.logo?.trim() || team.logo_alt?.trim() || null;
}

export function seasonLabel(season: SoccerSeason): string {
  return season.name?.trim() || String(season.year);
}

export const SEASON_STATUS_LABEL: Record<SeasonStatus, string> = {
  upcoming: "Próxima",
  current: "Vigente",
  finished: "Finalizada",
  cancelled: "Cancelada",
};

export const MATCH_STATUS_LABEL: Record<MatchBoStatus, string> = {
  scheduled: "Programado",
  live: "En curso",
  finished: "Finalizado",
  cancelled: "Cancelado",
};

export function seasonIdFor(leagueId: string, seasonKey: string | number): string {
  return `${leagueId}:${seasonKey}`;
}

export function parseSeasonId(seasonId: string): {
  leagueId: string;
  year: number | null;
  seasonKey: string;
} {
  let raw = seasonId;
  try {
    raw = decodeURIComponent(seasonId);
  } catch {
    raw = seasonId;
  }
  const idx = raw.lastIndexOf(":");
  if (idx <= 0) {
    throw new Error(
      `Invalid season id "${seasonId}". Expected format leagueId:season (e.g. 262:2024).`,
    );
  }
  const leagueId = raw.slice(0, idx);
  const seasonKey = raw.slice(idx + 1).trim();
  if (!leagueId || !seasonKey) {
    throw new Error(
      `Invalid season id "${seasonId}". Expected format leagueId:season (e.g. 262:2024).`,
    );
  }
  const year = /^\d{4}$/.test(seasonKey) ? Number(seasonKey) : null;
  return { leagueId, year, seasonKey };
}
