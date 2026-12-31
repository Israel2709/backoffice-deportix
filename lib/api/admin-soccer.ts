/**
 * Soccer (fútbol) admin API — Deportix MVP BFF via `/api/proxy`.
 * Envelope `{ response, results, errors }` unwrapped by `bffRequest`.
 * All public functions return `{ data: T }` / `{ data: T[] }` for the BO UI.
 */
import { bffRequest, v1Request } from "./bff-client";
import type { ApiListResponse } from "./types";
import type {
  MatchBoStatus,
  SeasonStatus,
  SoccerCountry,
  SoccerLeague,
  SoccerMatch,
  SoccerOrganizationRecord,
  SoccerParticipant,
  SoccerRound,
  SoccerSeason,
  SoccerStanding,
  SoccerTeam,
} from "./soccer-types";
import {
  parseSeasonId,
  seasonIdFor,
} from "./soccer-types";
import {
  DEFAULT_ORGANIZATION_ID,
  isDefaultOrganizationId,
  navOrganizationsFromCatalog,
  organizationsForSeasonYear,
  type SoccerNavOrganization,
} from "./soccer-structure";

export type { MatchBoStatus, SeasonStatus };
export type { SoccerNavOrganization };

type List<T> = Promise<ApiListResponse<T>>;
type One<T> = Promise<{ data: T }>;

// ─── BFF raw shapes ───────────────────────────────────────────────────────────

type BffCountry = {
  name: string;
  code?: string | null;
  flag?: string | null;
};

type BffSeasonItem = {
  id?: string | null;
  year: number | null;
  name?: string | null;
  start?: string | null;
  end?: string | null;
  current?: boolean;
};

type BffLeagueEntry = {
  league: {
    id: number | string | null;
    name: string | null;
    type?: string | null;
    logo?: string | null;
  };
  country?: {
    name?: string | null;
    code?: string | null;
    flag?: string | null;
  };
  seasons?: BffSeasonItem[];
  organization?: {
    id?: string | null;
    name?: string | null;
    logo?: string | null;
  } | null;
};

type BffOrganization = {
  id: string;
  name: string;
  abbreviation?: string | null;
  logo?: string | null;
  logo_alt?: string | null;
  country?: {
    name?: string | null;
    code?: string | null;
    flag?: string | null;
  } | null;
};

type BffTeamEntry = {
  team: {
    id: number | string;
    name: string;
    code?: string | null;
    country?: string | null;
    logo?: string | null;
  };
  /** Provider / API-Sports id when the BFF keeps Firestore id on team.id. */
  external_id?: number | string | null;
  venue?: Record<string, unknown>;
  league?: {
    id?: number | string | null;
    name?: string | null;
  } | null;
  organization?: {
    id?: string | null;
    name?: string | null;
    logo?: string | null;
  } | null;
};

type BffFixtureTeamSide = {
  id?: number | string | null;
  /** Firestore team id when `id` remains the provider external id. */
  firestore_id?: string | null;
  external_id?: number | string | null;
  name?: string | null;
  logo?: string | null;
};

type BffFixture = {
  fixture?: {
    id?: number | string | null;
    date?: string | null;
    status?: { short?: string | null; long?: string | null; elapsed?: number | null } | string | null;
  };
  league?: {
    id?: number | string | null;
    season?: number | string | null;
    round?: string | null;
  };
  teams?: {
    home?: BffFixtureTeamSide;
    away?: BffFixtureTeamSide;
  };
  goals?: { home?: number | null; away?: number | null };
};

function fixtureTeamId(side: BffFixtureTeamSide | undefined): string {
  if (!side) return "";
  // Prefer Firestore id when the BFF still leaves a provider numeric on `id`.
  const firestore = side.firestore_id?.trim();
  if (firestore) return firestore;
  if (side.id != null && String(side.id).trim() !== "") return String(side.id);
  return "";
}

type BffStandingRow = {
  rank?: number | null;
  team?: { id?: number | string | null; name?: string | null; logo?: string | null };
  points?: number | null;
  goalsDiff?: number | null;
  all?: {
    played?: number | null;
    win?: number | null;
    draw?: number | null;
    lose?: number | null;
    goals?: { for?: number | null; against?: number | null };
  };
};

type BffStandingsEntry = {
  league?: {
    id?: number | string | null;
    season?: number | null;
    standings?: BffStandingRow[][];
  };
};

type V1League = {
  id: string;
  name?: string | null;
  externalId?: string | null;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function asList<T>(value: T | T[] | null | undefined): T[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function firstOf<T>(value: T | T[] | null | undefined): T | undefined {
  const list = asList(value);
  return list[0];
}

function leagueExternalId(entry: BffLeagueEntry): string {
  const raw = entry.league?.id;
  if (raw != null && String(raw) !== "") return String(raw);
  return "";
}

function deriveSeasonStatus(
  season: BffSeasonItem,
): SeasonStatus {
  if (season.current) return "current";
  if (season.end) {
    const end = Date.parse(season.end);
    if (!Number.isNaN(end) && end < Date.now()) return "finished";
  }
  return "upcoming";
}

function mapCountry(c: BffCountry): SoccerCountry {
  const name = c.name ?? "";
  return {
    id: name || c.code || "",
    name,
    code: c.code ?? null,
    flag: c.flag ?? null,
  };
}

function mapLeague(entry: BffLeagueEntry, fallbackId?: string): SoccerLeague {
  const countryName = entry.country?.name ?? null;
  return {
    id: leagueExternalId(entry) || fallbackId || "",
    name: entry.league?.name ?? "",
    type: entry.league?.type ?? "League",
    logo: entry.league?.logo ?? null,
    country_name: countryName,
    country_code: entry.country?.code ?? null,
    country_id: countryName,
    sport_id: "soccer",
    organization_id: entry.organization?.id ?? null,
    organization_name: entry.organization?.name ?? null,
  };
}

function mapOrganization(entry: BffOrganization): SoccerOrganizationRecord {
  const countryName = entry.country?.name ?? null;
  return {
    id: entry.id,
    name: entry.name,
    abbreviation: entry.abbreviation ?? null,
    logo: entry.logo ?? null,
    logo_alt: entry.logo_alt ?? null,
    country_id: countryName,
    country_name: countryName,
  };
}

function mapSeason(
  leagueId: string,
  item: BffSeasonItem,
): SoccerSeason | null {
  if (item.year == null || !Number.isFinite(item.year)) return null;
  const current = Boolean(item.current);
  const docId = item.id?.trim() || null;
  return {
    id: seasonIdFor(leagueId, docId || item.year),
    league_id: leagueId,
    year: item.year,
    name: item.name?.trim() || null,
    doc_id: docId,
    start_date: item.start ?? null,
    end_date: item.end ?? null,
    current,
    status: deriveSeasonStatus(item),
  };
}

function findMappedSeason(
  seasons: SoccerSeason[],
  seasonId: string,
): SoccerSeason | undefined {
  const decoded = (() => {
    try {
      return decodeURIComponent(seasonId);
    } catch {
      return seasonId;
    }
  })();
  const { year, seasonKey } = parseSeasonId(decoded);
  const exact = seasons.find(
    (season) => season.id === decoded || season.doc_id === seasonKey,
  );
  if (exact) return exact;
  if (year == null) return undefined;
  const matches = seasons.filter((season) => season.year === year);
  return matches.find((season) => season.current) ?? matches[0];
}

async function resolveSeasonApiContext(seasonId: string): Promise<{
  leagueId: string;
  year: number;
  seasonRef: string;
  season: SoccerSeason;
}> {
  const { leagueId } = parseSeasonId(seasonId);
  const season = (await getAdminSeason(seasonId)).data;
  return {
    leagueId,
    year: season.year,
    seasonRef: season.doc_id || String(season.year),
    season,
  };
}

export type SoccerTeamWithLeague = SoccerTeam & {
  league_name: string;
  organization_id: string | null;
  organization_name: string | null;
};

/** Fallback when BFF omits external_id but logo is still the API-Sports CDN path. */
function providerIdFromTeamLogo(logo: string | null | undefined): string | null {
  if (!logo) return null;
  const match = /\/(?:football\/)?teams\/(\d+)\./i.exec(logo);
  return match?.[1] ?? null;
}

function mapTeam(entry: BffTeamEntry, leagueId?: string): SoccerTeam {
  const id = String(entry.team.id);
  const fromLeague =
    entry.league?.id != null && String(entry.league.id).trim() !== ""
      ? String(entry.league.id)
      : "";
  // Dual key: SoccerTeam.id = Firestore; team.team.id = provider id when known
  // so standings/matches can resolve EQ 2287 → América.
  const external =
    (entry.external_id != null && String(entry.external_id).trim() !== ""
      ? String(entry.external_id)
      : null) ??
    providerIdFromTeamLogo(entry.team.logo) ??
    String(entry.team.id);
  return {
    id,
    league_id: leagueId || fromLeague,
    name_short: entry.team.code ?? null,
    status: "active",
    team: {
      id: external,
      name: entry.team.name,
      code: entry.team.code ?? null,
      country: entry.team.country ?? null,
      logo: entry.team.logo ?? null,
    },
  };
}

function mapTeamWithLeague(entry: BffTeamEntry): SoccerTeamWithLeague {
  const base = mapTeam(entry);
  return {
    ...base,
    league_name: entry.league?.name?.trim() || "",
    organization_id: entry.organization?.id?.trim() || null,
    organization_name: entry.organization?.name?.trim() || null,
  };
}

const LIVE_SHORT = new Set([
  "1H",
  "HT",
  "2H",
  "ET",
  "BT",
  "P",
  "LIVE",
  "INT",
]);
const FINISHED_SHORT = new Set(["FT", "AET", "PEN"]);
const CANCELLED_SHORT = new Set(["CANC", "ABD", "AWD", "WO"]);

function statusShortOf(fixture: BffFixture): string {
  const status = fixture.fixture?.status;
  if (typeof status === "string") return status;
  return status?.short ?? status?.long ?? "NS";
}

function toBoStatus(short: string): MatchBoStatus {
  const s = short.toUpperCase();
  if (LIVE_SHORT.has(s)) return "live";
  if (FINISHED_SHORT.has(s)) return "finished";
  if (CANCELLED_SHORT.has(s)) return "cancelled";
  return "scheduled";
}

function fromBoStatus(status: MatchBoStatus): string {
  switch (status) {
    case "live":
      return "LIVE";
    case "finished":
      return "FT";
    case "cancelled":
      return "CANC";
    default:
      return "NS";
  }
}

function mapFixture(raw: BffFixture, seasonId: string, leagueId: string): SoccerMatch {
  const short = statusShortOf(raw);
  const id = raw.fixture?.id != null ? String(raw.fixture.id) : "";
  return {
    id,
    league_id: leagueId,
    season_id: seasonId,
    home_team_id: fixtureTeamId(raw.teams?.home),
    away_team_id: fixtureTeamId(raw.teams?.away),
    fixture_date: raw.fixture?.date ?? "",
    status: short,
    bo_status: toBoStatus(short),
    goals: {
      home: raw.goals?.home ?? null,
      away: raw.goals?.away ?? null,
    },
    teams: {
      home: {
        name: raw.teams?.home?.name ?? "",
        logo: raw.teams?.home?.logo ?? null,
      },
      away: {
        name: raw.teams?.away?.name ?? "",
        logo: raw.teams?.away?.logo ?? null,
      },
    },
    league: { round: raw.league?.round ?? "" },
  };
}

function flattenStandings(
  entries: BffStandingsEntry[],
  seasonId: string,
  leagueId: string,
): SoccerStanding[] {
  const byTeam = new Map<string, SoccerStanding>();
  for (const entry of entries) {
    const groups = entry.league?.standings ?? [];
    for (const group of groups) {
      for (const row of group) {
        const teamId = row.team?.id != null ? String(row.team.id) : "";
        if (!teamId) continue;
        const played = row.all?.played ?? 0;
        const wins = row.all?.win ?? 0;
        const draws = row.all?.draw ?? 0;
        const losses = row.all?.lose ?? 0;
        const goalsFor = row.all?.goals?.for ?? 0;
        const goalsAgainst = row.all?.goals?.against ?? 0;
        // Last row wins when the API still returns historical duplicates.
        byTeam.set(teamId, {
          id: `${seasonId}:${teamId}`,
          team_id: teamId,
          team_name: row.team?.name?.trim() || null,
          team_logo: row.team?.logo?.trim() || null,
          season_id: seasonId,
          league_id: leagueId,
          rank: row.rank ?? undefined,
          played: played ?? 0,
          goals_for: goalsFor ?? 0,
          goals_against: goalsAgainst ?? 0,
          goal_difference:
            row.goalsDiff ?? (goalsFor ?? 0) - (goalsAgainst ?? 0),
          points: row.points ?? 0,
          wins: wins ?? 0,
          draws: draws ?? 0,
          losses: losses ?? 0,
        });
      }
    }
  }
  return [...byTeam.values()].sort(
    (a, b) =>
      (a.rank ?? 9999) - (b.rank ?? 9999) ||
      b.points - a.points ||
      a.team_id.localeCompare(b.team_id),
  );
}

/** When BFF league.id is null (manual create without external_id), resolve via v1. */
async function resolveLeagueIdFallback(name: string): Promise<string> {
  try {
    const leagues = await v1Request<V1League[]>(
      `v1/leagues?sport=soccer&pageSize=100&sort=name`,
    );
    const match = (leagues ?? []).find(
      (l) => (l.name ?? "").toLowerCase() === name.toLowerCase(),
    );
    if (match?.externalId) return String(match.externalId);
    if (match?.id) return match.id;
  } catch {
    /* ignore — MVP may omit v1 */
  }
  return "";
}

async function fetchLeagueEntry(id: string): Promise<BffLeagueEntry | null> {
  const response = await bffRequest<BffLeagueEntry[] | BffLeagueEntry>(
    `leagues?id=${encodeURIComponent(id)}`,
  );
  return firstOf(response) ?? null;
}

async function ensureLeagueId(entry: BffLeagueEntry): Promise<string> {
  const id = leagueExternalId(entry);
  if (id) return id;
  const name = entry.league?.name ?? "";
  if (!name) return "";
  return resolveLeagueIdFallback(name);
}

// ─── Countries ────────────────────────────────────────────────────────────────

export async function listAdminCountries(): List<SoccerCountry> {
  const response = await bffRequest<BffCountry[]>("countries");
  return { data: asList(response).map(mapCountry) };
}

export async function createCountry(body: {
  name: string;
  code?: string | null;
  flag?: string | null;
}): One<SoccerCountry> {
  const response = await bffRequest<BffCountry[] | BffCountry>("countries", {
    method: "POST",
    body: JSON.stringify({
      name: body.name,
      code: body.code ?? null,
      flag: body.flag ?? null,
    }),
  });
  const created = firstOf(response);
  if (!created) throw new Error("Country create returned empty response");
  return { data: mapCountry(created) };
}

export async function updateCountry(
  id: string,
  body: Partial<{ name: string; code: string | null; flag: string | null }>,
): One<SoccerCountry> {
  // MVP keys countries by name (id is name or code).
  const response = await bffRequest<BffCountry[] | BffCountry>(
    `countries?name=${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        name: body.name ?? id,
        code: body.code ?? null,
        flag: body.flag ?? null,
      }),
    },
  );
  const updated = firstOf(response);
  if (!updated) throw new Error("Country update returned empty response");
  return { data: mapCountry(updated) };
}

export async function deleteCountry(id: string): Promise<void> {
  await bffRequest(`countries?name=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ─── Leagues ──────────────────────────────────────────────────────────────────

export async function listAdminLeagues(): List<SoccerLeague> {
  const response = await bffRequest<BffLeagueEntry[]>("leagues");
  const data: SoccerLeague[] = [];
  for (const entry of asList(response)) {
    let id = leagueExternalId(entry);
    if (!id && entry.league?.name) {
      id = await resolveLeagueIdFallback(entry.league.name);
    }
    data.push(mapLeague(entry, id));
  }
  return { data };
}

/** Leagues whose country name matches (BFF `country` substring filter). */
export async function listLeaguesForCountry(
  countryName: string,
): List<SoccerLeague> {
  const name = countryName.trim();
  if (!name) return { data: [] };
  const response = await bffRequest<BffLeagueEntry[]>(
    `leagues?country=${encodeURIComponent(name)}`,
  );
  const data: SoccerLeague[] = [];
  for (const entry of asList(response)) {
    const id = leagueExternalId(entry);
    if (!id) continue;
    data.push(mapLeague(entry, id));
  }
  return { data };
}

export async function getAdminLeague(id: string): One<SoccerLeague> {
  const entry = await fetchLeagueEntry(id);
  if (!entry) throw new Error(`League not found: ${id}`);
  const resolved = await ensureLeagueId(entry);
  return { data: mapLeague(entry, resolved || id) };
}

export async function listAdminOrganizations(country?: string): List<SoccerOrganizationRecord> {
  const query = country?.trim()
    ? `organizations?country=${encodeURIComponent(country.trim())}`
    : "organizations";
  try {
    const response = await bffRequest<BffOrganization[] | BffOrganization>(query);
    return { data: asList(response).map(mapOrganization) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/\b404\b/.test(message) || /no encontrada/i.test(message)) {
      return { data: [] };
    }
    throw error;
  }
}

export async function getAdminOrganization(
  id: string,
): One<SoccerOrganizationRecord> {
  if (isDefaultOrganizationId(id)) {
    return {
      data: {
        id: DEFAULT_ORGANIZATION_ID,
        name: "Sin organización",
        abbreviation: null,
        logo: null,
        logo_alt: null,
        country_id: null,
        country_name: null,
      },
    };
  }
  const { data } = await listAdminOrganizations();
  const key = id.trim().toLowerCase();
  const found = data.find((org) => org.id.trim().toLowerCase() === key);
  if (!found) throw new Error(`Organization not found: ${id}`);
  return { data: found };
}

/**
 * Global soccer season years from the seasons catalog
 * (`GET /leagues/seasons` without `league`) — same idea as F1 `GET /formula-1/seasons`.
 */
export async function listAdminSeasonYears(): List<number> {
  const years = await bffRequest<number[]>("leagues/seasons");
  return {
    data: asList(years)
      .filter((year) => Number.isFinite(year))
      .sort((a, b) => b - a),
  };
}

/**
 * Count of soccer leagues with no sports organization
 * (`GET /leagues/unassigned-count` → `[n]`).
 */
export async function countUnassignedLeagues(): Promise<number> {
  const response = await bffRequest<number[]>("leagues/unassigned-count");
  const first = asList(response)[0];
  return Number.isFinite(first) ? Number(first) : 0;
}

/**
 * Organizations for the org-first operación nav, including the
 * "Sin organización deportiva" bucket. Uses the lightweight unassigned
 * count instead of loading every league.
 */
export async function listNavOrganizations(): List<SoccerNavOrganization> {
  const [{ data: orgs }, unassignedCount] = await Promise.all([
    listAdminOrganizations(),
    countUnassignedLeagues(),
  ]);
  return { data: navOrganizationsFromCatalog(orgs, unassignedCount) };
}

/**
 * @deprecated Prefer listNavOrganizations — year is no longer part of the nav.
 * Kept for any leftover season-year callers.
 */
export async function listOrganizationsForSeasonYear(
  year: number,
): List<SoccerNavOrganization> {
  const [leagueResponse, { data: orgs }] = await Promise.all([
    bffRequest<BffLeagueEntry[]>(
      `leagues?season=${encodeURIComponent(String(year))}`,
    ),
    listAdminOrganizations(),
  ]);
  const yearLeagues: SoccerLeague[] = [];
  for (const entry of asList(leagueResponse)) {
    const id = leagueExternalId(entry);
    if (!id) continue;
    yearLeagues.push(mapLeague(entry, id));
  }
  return { data: organizationsForSeasonYear(yearLeagues, orgs) };
}

/** Leagues for an organization (all seasons) — org → liga step. */
export async function listLeaguesForOrganization(
  orgId: string,
): List<SoccerLeague> {
  const query = isDefaultOrganizationId(orgId)
    ? "leagues?unassigned=true"
    : `leagues?organization=${encodeURIComponent(orgId)}`;
  const response = await bffRequest<BffLeagueEntry[]>(query);
  const data = asList(response)
    .map((entry) => {
      const id = leagueExternalId(entry);
      return id ? mapLeague(entry, id) : null;
    })
    .filter((league): league is SoccerLeague => league != null);
  return { data };
}

/**
 * @deprecated Prefer listLeaguesForOrganization — year filter removed from nav.
 */
export async function listLeaguesForOrgSeasonYear(
  orgId: string,
  year: number,
): List<SoccerLeague> {
  if (isDefaultOrganizationId(orgId)) {
    const response = await bffRequest<BffLeagueEntry[]>(
      `leagues?season=${encodeURIComponent(String(year))}`,
    );
    const data = asList(response)
      .map((entry) => {
        const id = leagueExternalId(entry);
        if (!id) return null;
        const league = mapLeague(entry, id);
        if (league.organization_id?.trim()) return null;
        return league;
      })
      .filter((league): league is SoccerLeague => league != null);
    return { data };
  }

  const response = await bffRequest<BffLeagueEntry[]>(
    `leagues?organization=${encodeURIComponent(orgId)}&season=${encodeURIComponent(String(year))}`,
  );
  const data = asList(response)
    .map((entry) => {
      const id = leagueExternalId(entry);
      return id ? mapLeague(entry, id) : null;
    })
    .filter((league): league is SoccerLeague => league != null);
  return { data };
}

export async function createOrganization(body: {
  name: string;
  abbreviation?: string | null;
  logo?: string | null;
  logo_alt?: string | null;
  countryName: string;
}): One<SoccerOrganizationRecord> {
  const name = body.name.trim();
  if (!name) throw new Error("El nombre de la organización es obligatorio.");
  const countryName = body.countryName.trim();
  if (!countryName) throw new Error("El país es obligatorio.");

  const response = await bffRequest<BffOrganization[] | BffOrganization>("organizations", {
    method: "POST",
    body: JSON.stringify({
      name,
      abbreviation: body.abbreviation?.trim() || null,
      logo: body.logo?.trim() || null,
      logo_alt: body.logo_alt?.trim() || null,
      country: { name: countryName, code: null, flag: null },
    }),
  });
  const created = firstOf(response);
  if (!created) throw new Error("Organization create returned empty response");
  return { data: mapOrganization(created) };
}

export async function updateOrganization(
  id: string,
  body: {
    name: string;
    abbreviation?: string | null;
    logo?: string | null;
    logo_alt?: string | null;
  },
): One<SoccerOrganizationRecord> {
  const name = body.name.trim();
  if (!name) throw new Error("El nombre de la organización es obligatorio.");
  const response = await bffRequest<BffOrganization[] | BffOrganization>(
    `organizations?id=${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        name,
        abbreviation: body.abbreviation?.trim() || null,
        logo: body.logo?.trim() || null,
        logo_alt: body.logo_alt?.trim() || null,
      }),
    },
  );
  const updated = firstOf(response);
  if (!updated) throw new Error("Organization update returned empty response");
  return { data: mapOrganization(updated) };
}

export async function deleteOrganization(id: string): Promise<void> {
  await bffRequest(`organizations?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function createLeague(body: {
  name: string;
  name_alt?: string | null;
  country_id?: string | null;
  organization_id?: string | null;
  type?: string;
  logo?: string | null;
  logo_alt?: string | null;
}): One<SoccerLeague> {
  const countryName = body.country_id?.trim() || "World";
  const organizationId = body.organization_id?.trim();
  const response = await bffRequest<BffLeagueEntry[] | BffLeagueEntry>("leagues", {
    method: "POST",
    body: JSON.stringify({
      league: {
        name: body.name,
        type: body.type ?? "League",
        logo: body.logo ?? null,
      },
      country: {
        name: countryName,
        code: null,
        flag: null,
      },
      ...(organizationId ? { organization: { id: organizationId } } : {}),
      seasons: [],
    }),
  });
  const created = firstOf(response);
  if (!created) throw new Error("League create returned empty response");
  const id = (await ensureLeagueId(created)) || leagueExternalId(created);
  return { data: mapLeague(created, id) };
}

export async function updateLeague(
  id: string,
  body: Partial<{
    name: string;
    name_alt: string | null;
    country_id: string | null;
    organization_id: string | null;
    type: string;
    logo: string | null;
    logo_alt: string | null;
  }>,
): One<SoccerLeague> {
  const current = await fetchLeagueEntry(id);
  if (!current) throw new Error(`League not found: ${id}`);

  const seasons = (current.seasons ?? [])
    .filter((s): s is BffSeasonItem & { year: number } => s.year != null)
    .map((s) => ({
      ...(s.id ? { id: s.id } : {}),
      year: s.year,
      name: s.name ?? null,
      start: s.start ?? null,
      end: s.end ?? null,
      current: Boolean(s.current),
    }));

  const organizationId =
    body.organization_id !== undefined
      ? body.organization_id?.trim() || null
      : current.organization?.id ?? null;

  const response = await bffRequest<BffLeagueEntry[] | BffLeagueEntry>(
    `leagues?id=${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        league: {
          name: body.name ?? current.league.name ?? "",
          type: body.type ?? current.league.type ?? "League",
          logo: body.logo !== undefined ? body.logo : (current.league.logo ?? null),
        },
        country: {
          name:
            body.country_id?.trim() ||
            current.country?.name ||
            "World",
          code: current.country?.code ?? null,
          flag: current.country?.flag ?? null,
        },
        ...(organizationId
          ? { organization: { id: organizationId } }
          : { organization: null }),
        seasons,
      }),
    },
  );
  const updated = firstOf(response);
  if (!updated) throw new Error("League update returned empty response");
  return { data: mapLeague(updated, id) };
}

export async function deleteLeague(id: string): Promise<void> {
  await bffRequest(`leagues?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ─── Teams ────────────────────────────────────────────────────────────────────

export type ListSoccerTeamsOpts = {
  countryName?: string | null;
  organizationId?: string | null;
  leagueId?: string | null;
  seasonYear?: number | string | null;
};

function buildTeamsQuery(opts: ListSoccerTeamsOpts): URLSearchParams | null {
  const qs = new URLSearchParams();
  const country = opts.countryName?.trim();
  const organizationId = opts.organizationId?.trim();
  const leagueId = opts.leagueId?.trim();
  if (country) qs.set("country", country);
  if (organizationId) qs.set("organization", organizationId);
  if (leagueId) qs.set("league", leagueId);
  if (opts.seasonYear != null && String(opts.seasonYear).trim() !== "") {
    qs.set("season", String(opts.seasonYear));
  }
  return [...qs.keys()].length ? qs : null;
}

/**
 * `GET /teams` by league (optional season). Prefer {@link listSoccerTeams} when
 * filtering by country / organization.
 */
export async function listAdminTeams(
  leagueId?: string,
  seasonYear?: number | string,
): List<SoccerTeam> {
  if (!leagueId?.trim()) {
    throw new Error(
      "listAdminTeams requiere leagueId. Usa listSoccerTeams() o listTeamsByIds().",
    );
  }
  const qs = buildTeamsQuery({
    leagueId,
    seasonYear: seasonYear ?? null,
  });
  if (!qs) return { data: [] };
  const response = await bffRequest<BffTeamEntry[]>(`teams?${qs.toString()}`);
  return { data: asList(response).map((t) => mapTeam(t, leagueId)) };
}

/**
 * Teams via `GET /teams` with country / organization / league / season
 * (single request; API aggregates across matching leagues).
 */
export async function listSoccerTeams(
  opts: ListSoccerTeamsOpts,
): List<SoccerTeamWithLeague> {
  const qs = buildTeamsQuery(opts);
  if (!qs) return { data: [] };

  const response = await bffRequest<BffTeamEntry[]>(`teams?${qs.toString()}`);
  const data = asList(response)
    .map(mapTeamWithLeague)
    .sort((a, b) =>
      (a.team.name ?? "").localeCompare(b.team.name ?? "", "es"),
    );
  return { data };
}

/** Alias used by Datos maestros · Equipos. */
export async function listTeamsForCountryScope(
  opts: ListSoccerTeamsOpts,
): List<SoccerTeamWithLeague> {
  return listSoccerTeams(opts);
}

/** Season roster in one request: `GET /teams?league=&season=`. */
export async function listSeasonTeams(seasonId: string): List<SoccerTeam> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  return listAdminTeams(leagueId, seasonRef);
}

type V1Team = {
  id: string;
  externalId?: string | null;
  leagueId?: string | null;
  name?: string | null;
  code?: string | null;
  country?: string | null;
  logo?: string | null;
  altLogo?: string | null;
};

function mapV1Team(dto: V1Team, leagueId?: string | null): SoccerTeam {
  return {
    id: dto.id,
    league_id: leagueId ?? dto.leagueId ?? "",
    name_short: dto.code ?? null,
    logo_alt: dto.altLogo ?? null,
    status: "active",
    team: {
      id: dto.externalId?.trim() || dto.id,
      name: dto.name ?? "",
      code: dto.code ?? null,
      country: dto.country ?? null,
      logo: dto.logo ?? null,
    },
  };
}

/** Resolve one soccer team by Firestore id or external_id via `GET /v1/teams/{id}`. */
export async function getAdminTeam(id: string): One<SoccerTeam> {
  const dto = await v1Request<V1Team>(`v1/teams/${encodeURIComponent(id)}`);
  if (!dto?.id) throw new Error(`Team not found: ${id}`);
  return { data: mapV1Team(dto) };
}

/** Fetch teams one-by-id (deduped). Skips missing ids. */
export async function listTeamsByIds(ids: string[]): List<SoccerTeam> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  const settled = await Promise.allSettled(
    unique.map(async (id) => (await getAdminTeam(id)).data),
  );
  const data: SoccerTeam[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") data.push(result.value);
  }
  return { data };
}

export async function createTeam(body: {
  name: string;
  name_short: string;
  abbreviation: string;
  /** Optional catalog league; omit to create without league assignment. */
  league_id?: string | null;
  name_alt?: string | null;
  country_id?: string | null;
  country_name?: string | null;
  logo?: string | null;
  logo_alt?: string | null;
  status?: "active" | "inactive";
}): One<SoccerTeam> {
  const leagueId = body.league_id?.trim() || "";
  const qs = leagueId
    ? `teams?league=${encodeURIComponent(leagueId)}`
    : "teams";
  const response = await bffRequest<BffTeamEntry[] | BffTeamEntry>(qs, {
    method: "POST",
    body: JSON.stringify({
      name: body.name,
      code: body.abbreviation || body.name_short || null,
      country: body.country_name || body.country_id || null,
      logo: body.logo ?? null,
    }),
  });
  const created = firstOf(response);
  if (!created) throw new Error("Team create returned empty response");
  return { data: mapTeam(created, leagueId) };
}

/**
 * Create one catalog team; if several leagues are provided, creates one row per
 * league with the same master data (name/logo/country) so it appears in each.
 */
export async function createTeamForLeagues(
  body: {
    name: string;
    name_short: string;
    abbreviation: string;
    league_ids?: string[];
    name_alt?: string | null;
    country_id?: string | null;
    country_name?: string | null;
    logo?: string | null;
    logo_alt?: string | null;
    status?: "active" | "inactive";
  },
): List<SoccerTeam> {
  const leagueIds = [
    ...new Set(
      (body.league_ids ?? []).map((id) => id.trim()).filter(Boolean),
    ),
  ];
  if (leagueIds.length === 0) {
    const created = await createTeam({ ...body, league_id: null });
    return { data: [created.data] };
  }
  const data: SoccerTeam[] = [];
  for (const leagueId of leagueIds) {
    const created = await createTeam({ ...body, league_id: leagueId });
    data.push(created.data);
  }
  return { data };
}

export async function updateTeam(
  id: string,
  body: Partial<{
    name: string;
    name_short: string;
    abbreviation: string;
    league_id: string;
    name_alt: string | null;
    country_id: string | null;
    country_name: string | null;
    logo: string | null;
    logo_alt: string | null;
    status: "active" | "inactive";
  }>,
): One<SoccerTeam> {
  const patch: Record<string, unknown> = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.abbreviation !== undefined || body.name_short !== undefined) {
    patch.code = body.abbreviation || body.name_short || null;
  }
  if (body.country_name !== undefined || body.country_id !== undefined) {
    patch.country = body.country_name || body.country_id || null;
  }
  if (body.logo !== undefined) patch.logo = body.logo;
  if (body.league_id !== undefined) {
    patch.league = body.league_id?.trim() || null;
  }

  const response = await bffRequest<BffTeamEntry[] | BffTeamEntry>(
    `teams?id=${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
  const updated = firstOf(response);
  if (!updated) throw new Error("Team update returned empty response");
  const leagueId = body.league_id ?? "";
  return { data: mapTeam(updated, leagueId) };
}

export async function deleteTeam(id: string): Promise<void | {
  data: SoccerTeam;
  message?: string;
}> {
  await bffRequest(`teams?id=${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ─── Seasons ──────────────────────────────────────────────────────────────────

export async function listAdminSeasons(leagueId?: string): List<SoccerSeason> {
  if (!leagueId) {
    throw new Error(
      "leagueId is required. Use listAdminSeasonYears() for the global seasons catalog.",
    );
  }

  const entry = await fetchLeagueEntry(leagueId);
  if (entry?.seasons?.length) {
    const data = entry.seasons
      .map((s) => mapSeason(leagueId, s))
      .filter((s): s is SoccerSeason => s != null);
    return { data };
  }

  const years = await bffRequest<number[]>(
    `leagues/seasons?league=${encodeURIComponent(leagueId)}`,
  );
  const data = asList(years)
    .map((year) =>
      mapSeason(leagueId, { year, start: null, end: null, current: false }),
    )
    .filter((s): s is SoccerSeason => s != null);
  return { data };
}

export async function getAdminSeason(id: string): One<SoccerSeason> {
  const { leagueId, year, seasonKey } = parseSeasonId(id);
  const { data } = await listAdminSeasons(leagueId);
  const found = findMappedSeason(data, id);
  if (found) return { data: found };
  return {
    data: {
      id,
      league_id: leagueId,
      year: year ?? 0,
      name: null,
      doc_id: year == null ? seasonKey : null,
      start_date: null,
      end_date: null,
      current: false,
      status: "upcoming",
    },
  };
}

export async function createSeason(body: {
  league_id: string;
  year: number;
  name?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  status?: SeasonStatus;
}): One<SoccerSeason> {
  const name = body.name?.trim() || null;
  const current = body.status === "current";
  await bffRequest(
    `leagues/seasons?league=${encodeURIComponent(body.league_id)}`,
    {
      method: "POST",
      body: JSON.stringify({
        year: body.year,
        name,
        start: body.start_date ?? null,
        end: body.end_date ?? null,
        current,
      }),
    },
  );

  const { data } = await listAdminSeasons(body.league_id);
  const matches = data.filter((season) => season.year === body.year);
  const named = name
    ? matches.filter((season) => (season.name ?? "").trim() === name)
    : matches;
  const dated = named.filter((season) => {
    const startOk =
      !body.start_date ||
      (season.start_date ?? "").slice(0, 10) === body.start_date.slice(0, 10);
    const endOk =
      !body.end_date ||
      (season.end_date ?? "").slice(0, 10) === body.end_date.slice(0, 10);
    return startOk && endOk;
  });
  const created = dated.at(-1) ?? named.at(-1) ?? matches.at(-1);
  if (created) return { data: created };
  return getAdminSeason(seasonIdFor(body.league_id, body.year));
}

export async function updateSeason(
  id: string,
  body: Partial<{
    year: number;
    name: string | null;
    start_date: string | null;
    end_date: string | null;
    status: SeasonStatus;
  }>,
): One<SoccerSeason> {
  const { leagueId } = parseSeasonId(id);
  const existing = await getAdminSeason(id);
  const year = body.year ?? existing.data.year;
  const current =
    body.status != null
      ? body.status === "current"
      : existing.data.current;
  const name =
    body.name !== undefined ? body.name?.trim() || null : existing.data.name ?? null;

  await bffRequest(
    `leagues/seasons?league=${encodeURIComponent(leagueId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({
        ...(existing.data.doc_id ? { id: existing.data.doc_id } : {}),
        year,
        name,
        current,
        start:
          body.start_date !== undefined
            ? body.start_date
            : existing.data.start_date,
        end:
          body.end_date !== undefined
            ? body.end_date
            : existing.data.end_date,
      }),
    },
  );

  return getAdminSeason(
    existing.data.doc_id
      ? seasonIdFor(leagueId, existing.data.doc_id)
      : seasonIdFor(leagueId, year),
  );
}

// ─── Participants (soccer_season_participants via v1) ─────────────────────────

type V1Participant = {
  id: string;
  season_id: string;
  league_id: string;
  team_id: string;
  external_id?: string | null;
};

function mapV1Participant(row: V1Participant, seasonId: string, leagueId: string): SoccerParticipant {
  return {
    id: row.id || `${seasonId}:${row.team_id}`,
    season_id: seasonId,
    league_id: row.league_id || leagueId,
    team_id: row.team_id,
  };
}

/**
 * Season roster from `GET /v1/leagues/{leagueId}/seasons/{year}/participants`.
 * Empty when none were saved — do not invent the full league catalog (that
 * leaked into Partidos before participantes existed).
 */
export async function listParticipants(seasonId: string): List<SoccerParticipant> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  try {
    const rows = await v1Request<V1Participant[] | V1Participant>(
      `v1/leagues/${encodeURIComponent(leagueId)}/seasons/${encodeURIComponent(seasonRef)}/participants`,
    );
    return {
      data: asList(rows).map((row) => mapV1Participant(row, seasonId, leagueId)),
    };
  } catch {
    return { data: [] };
  }
}

/** Replace the full participant set for a competition season. */
export async function replaceParticipants(
  seasonId: string,
  teamIds: string[],
): List<SoccerParticipant> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  const rows = await v1Request<V1Participant[] | V1Participant>(
    `v1/leagues/${encodeURIComponent(leagueId)}/seasons/${encodeURIComponent(seasonRef)}/participants`,
    {
      method: "PUT",
      body: JSON.stringify({ team_ids: teamIds }),
    },
  );
  return {
    data: asList(rows).map((row) => mapV1Participant(row, seasonId, leagueId)),
  };
}

// ─── Rounds ───────────────────────────────────────────────────────────────────

export async function listRounds(seasonId: string): List<SoccerRound> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  const names = await bffRequest<string[]>(
    `fixtures/rounds?league=${encodeURIComponent(leagueId)}&season=${encodeURIComponent(seasonRef)}`,
  );
  return {
    data: asList(names).map((name, index) => ({
      id: name,
      season_id: seasonId,
      league_id: leagueId,
      name,
      position: index + 1,
      phase: null,
    })),
  };
}

/**
 * Batch replace is not available. Creates missing round names via POST;
 * removals/renames are not deleted (BFF DELETE needs Firestore round id).
 */
export async function replaceRounds(
  seasonId: string,
  rounds: Array<{ name: string; position: number; phase?: string | null }>,
): List<SoccerRound> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  const existing = await listRounds(seasonId);
  const existingNames = new Set(existing.data.map((r) => r.name));

  const sorted = [...rounds].sort((a, b) => a.position - b.position);
  for (const round of sorted) {
    if (existingNames.has(round.name)) continue;
    await bffRequest(
      `fixtures/rounds?league=${encodeURIComponent(leagueId)}&season=${encodeURIComponent(seasonRef)}`,
      {
        method: "POST",
        body: JSON.stringify({
          name: round.name,
          position: round.position,
        }),
      },
    );
  }

  // Prefer a fresh list, but if CDN still serves a stale empty/partial
  // response after POST, keep the payload the analyst just saved.
  const listed = await listRounds(seasonId);
  if (listed.data.length >= sorted.length) {
    return {
      data: listed.data.map((row, index) => {
        const fromPayload = sorted.find((r) => r.name === row.name);
        return {
          ...row,
          position: fromPayload?.position ?? row.position ?? index + 1,
          phase: fromPayload?.phase ?? row.phase ?? null,
        };
      }),
    };
  }

  return {
    data: sorted.map((round) => ({
      id: round.name,
      season_id: seasonId,
      league_id: leagueId,
      name: round.name,
      position: round.position,
      phase: round.phase ?? null,
    })),
  };
}

// ─── Matches / fixtures ───────────────────────────────────────────────────────

export async function listSeasonMatches(seasonId: string): List<SoccerMatch> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  const response = await bffRequest<BffFixture[]>(
    `fixtures?league=${encodeURIComponent(leagueId)}&season=${encodeURIComponent(seasonRef)}`,
  );
  return {
    data: asList(response).map((f) => mapFixture(f, seasonId, leagueId)),
  };
}

export async function saveMatchesBatch(
  seasonId: string,
  matches: Array<{
    id?: string;
    home_team_id: string;
    away_team_id: string;
    home_name?: string | null;
    away_name?: string | null;
    fixture_date?: string | null;
    status: MatchBoStatus;
    goals_home?: number | null;
    goals_away?: number | null;
    round_id?: string | null;
    round_name?: string | null;
  }>,
): List<SoccerMatch> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  if (!leagueId.trim()) {
    throw new Error("No se pudo resolver la liga de la temporada.");
  }

  for (const match of matches) {
    const homeId = match.home_team_id?.trim() ?? "";
    const awayId = match.away_team_id?.trim() ?? "";
    if (homeId && awayId && homeId === awayId) {
      throw new Error("Local y visitante deben ser equipos distintos.");
    }

    const body = {
      fixture: {
        date: match.fixture_date || new Date().toISOString(),
        status: {
          short: fromBoStatus(match.status),
          long: match.status,
        },
      },
      league: {
        id: leagueId,
        season: seasonRef,
        round: match.round_name || match.round_id || null,
      },
      teams: {
        home: {
          id: homeId || null,
          ...(homeId && match.home_name ? { name: match.home_name } : {}),
        },
        away: {
          id: awayId || null,
          ...(awayId && match.away_name ? { name: match.away_name } : {}),
        },
      },
      goals: {
        home: match.goals_home ?? null,
        away: match.goals_away ?? null,
      },
    };

    const matchId = match.id?.trim() ?? "";
    if (matchId) {
      await bffRequest(`fixtures/${encodeURIComponent(matchId)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    } else {
      await bffRequest("fixtures", {
        method: "POST",
        body: JSON.stringify(body),
      });
    }
  }

  return listSeasonMatches(seasonId);
}

export async function deleteMatch(
  seasonId: string,
  matchId: string,
): Promise<void> {
  const { leagueId } = parseSeasonId(seasonId);
  const id = matchId.trim();
  if (!id) throw new Error("Falta el id del partido.");
  if (!leagueId.trim()) {
    throw new Error("No se pudo resolver la liga de la temporada.");
  }
  await bffRequest(
    `fixtures/${encodeURIComponent(id)}?league=${encodeURIComponent(leagueId)}`,
    { method: "DELETE" },
  );
}

// ─── Standings ────────────────────────────────────────────────────────────────

export async function listStandings(seasonId: string): List<SoccerStanding> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);
  const response = await bffRequest<BffStandingsEntry[]>(
    `standings?league=${encodeURIComponent(leagueId)}&season=${encodeURIComponent(seasonRef)}`,
  );
  return {
    data: flattenStandings(asList(response), seasonId, leagueId),
  };
}

/**
 * Replace standings: POST each row (BFF list has no Firestore standing ids for PATCH/DELETE).
 * Synthetic ids (`seasonId:teamId`) are not usable for DELETE.
 */
export async function replaceStandings(
  seasonId: string,
  standings: Array<{
    team_id: string;
    rank: number;
    played: number;
    goals_for: number;
    goals_against: number;
    points: number;
    wins?: number;
    draws?: number;
    losses?: number;
  }>,
): List<SoccerStanding> {
  const { leagueId, seasonRef } = await resolveSeasonApiContext(seasonId);

  if (!leagueId.trim()) {
    throw new Error("No se pudo resolver la liga de la temporada.");
  }

  for (const row of standings) {
    const teamId = row.team_id?.trim() ?? "";
    if (!teamId) {
      throw new Error(
        "Hay filas de clasificación sin equipo. Recarga la página o vuelve a asociar participantes.",
      );
    }
    const wins = row.wins ?? 0;
    const draws = row.draws ?? 0;
    const losses = row.losses ?? 0;
    await bffRequest("standings", {
      method: "POST",
      body: JSON.stringify({
        league: { id: leagueId, season: seasonRef },
        team: { id: teamId },
        rank: row.rank,
        points: row.points,
        goalsDiff: row.goals_for - row.goals_against,
        all: {
          played: row.played,
          win: wins,
          draw: draws,
          lose: losses,
          goals: {
            for: row.goals_for,
            against: row.goals_against,
          },
        },
      }),
    });
  }

  return listStandings(seasonId);
}
