// Racing Lab v5 — Network-First GitHub JSON Sync with Silent Offline Fallback
// Fetches ./data/ratings_lookup.json & ./data/daily_cards.json (relative paths for GitHub Pages)
// and caches both in localStorage so the app boots and scores cleanly in Airplane Mode.

import { safeNum, isScratchedStatus } from "./engine.js";

export const RATINGS_CACHE_KEY = "racing_lab_ratings_lookup_v5";
export const CARDS_CACHE_KEY = "racing_lab_daily_cards_v5";
export const SYNC_META_KEY = "racing_lab_sync_meta_v5";

function safeStorageGet(storage, key) {
  try {
    if (!storage || typeof storage.getItem !== "function") return null;
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(storage, key, val) {
  try {
    if (!storage || typeof storage.setItem !== "function") return;
    storage.setItem(key, JSON.stringify(val));
  } catch {}
}

/**
 * Load the last cached ratings lookup, daily cards, and sync metadata from localStorage.
 * Never throws, even if storage is unavailable or contains corrupt JSON.
 */
export function loadCachedFeeds(storage = globalThis.localStorage) {
  const ratings = safeStorageGet(storage, RATINGS_CACHE_KEY);
  const dailyCards = safeStorageGet(storage, CARDS_CACHE_KEY);
  const meta = safeStorageGet(storage, SYNC_META_KEY) || {};
  return {
    ratings: ratings && typeof ratings === "object" ? ratings : null,
    dailyCards: dailyCards && typeof dailyCards === "object" ? dailyCards : null,
    updatedAt: meta.updated_at || ratings?.updated_at || dailyCards?.updated_at || null,
    syncedAt: meta.synced_at || null,
  };
}

/**
 * Normalize a daily_cards.json payload into the flat runner-row format used by engine.js.
 * Supports both:
 *  - Nested races: { meeting, races: [ { race_id, venue, race_name, distance_m, track_cond, runners: [...] } ] }
 *  - Flat runner list: { meeting, races: [ { race_id, tab_no, runner, odds, ... } ] }
 */
export function normalizeDailyCards(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.races) || payload.races.length === 0) {
    return [];
  }
  const defaultVenue = String(payload.meeting || payload.venue || "").trim();
  const rows = [];

  for (const entry of payload.races) {
    if (!entry || typeof entry !== "object") continue;

    // Nested race object containing a `runners` array
    if (Array.isArray(entry.runners)) {
      const rid = Number.isFinite(Number(entry.race_id ?? entry.raceNumber ?? entry.id))
        ? Number(entry.race_id ?? entry.raceNumber ?? entry.id)
        : 1;
      const venue = String(entry.venue || defaultVenue || "").trim();
      const raceName = String(entry.race_name || entry.raceName || `Race ${rid}`).trim();
      const raceClass = String(entry.race_class || entry.raceClass || "").trim();
      const raceTime = String(entry.race_time || entry.raceTime || "").trim();
      const distVal = safeNum(entry.distance_m ?? entry.distance, 1250);
      const trackCond = String(entry.track_cond || entry.trackCondition || "Good (4)").trim();

      for (const r of entry.runners) {
        if (!r || typeof r !== "object" || !String(r.runner || r.name || "").trim()) continue;
        const scr = Boolean(r.scratched) || isScratchedStatus(r.status);
        const liveOdds = scr ? NaN : safeNum(r.odds ?? r.liveOdds);
        const openOdds = scr ? NaN : safeNum(r.open_odds ?? r.openOdds, liveOdds);
        const styleVal = String(r.style || r.speed_map || "No Speed Map").trim();
        rows.push({
          ...r,
          race_id: rid,
          venue,
          race_time: raceTime,
          race_name: raceName,
          raceName,
          race_class: raceClass,
          distance_m: distVal,
          distance: distVal,
          track_cond: trackCond,
          trackCondition: trackCond,
          tab_no: safeNum(r.tab_no ?? r.number ?? r.saddlecloth),
          runner: String(r.runner || r.name).trim().toUpperCase(),
          barrier: safeNum(r.barrier ?? r.bp),
          weight_kg: safeNum(r.weight_kg ?? r.weight),
          allowance_kg: safeNum(r.allowance_kg ?? r.claim, 0),
          jockey: String(r.jockey || "").trim(),
          trainer: String(r.trainer || "").trim().toUpperCase(),
          speed_map: styleVal,
          style: styleVal,
          tcdw: String(r.tcdw || "").trim(),
          status: scr ? (String(r.status || "").trim() || "Scratched") : "Active",
          scratched: scr,
          odds: liveOdds,
          liveOdds: Number.isFinite(liveOdds) ? liveOdds : null,
          open_odds: openOdds,
          openOdds: Number.isFinite(openOdds) ? openOdds : null,
          place_odds: scr ? NaN : safeNum(r.place_odds ?? r.placeOdds),
          sb_rating: safeNum(r.sb_rating ?? r.sbRating),
        });
      }
      continue;
    }

    // Flat runner row inside `races`
    if (String(entry.runner || entry.name || "").trim()) {
      const rid = Number.isFinite(Number(entry.race_id)) ? Number(entry.race_id) : 1;
      const scr = Boolean(entry.scratched) || isScratchedStatus(entry.status);
      const liveOdds = scr ? NaN : safeNum(entry.odds ?? entry.liveOdds);
      const openOdds = scr ? NaN : safeNum(entry.open_odds ?? entry.openOdds, liveOdds);
      const styleVal = String(entry.style || entry.speed_map || "No Speed Map").trim();
      rows.push({
        ...entry,
        race_id: rid,
        venue: String(entry.venue || defaultVenue || "").trim(),
        runner: String(entry.runner || entry.name).trim().toUpperCase(),
        speed_map: styleVal,
        style: styleVal,
        status: scr ? (String(entry.status || "").trim() || "Scratched") : "Active",
        scratched: scr,
        odds: liveOdds,
        liveOdds: Number.isFinite(liveOdds) ? liveOdds : null,
        open_odds: openOdds,
        openOdds: Number.isFinite(openOdds) ? openOdds : null,
      });
    }
  }

  return rows;
}

/**
 * Safely merge daily_cards.json into the active card without overwriting races the user
 * manually pasted this session (unless `forceReplaceAll` is true via "Load Daily Cards").
 */
export function mergeDailyCardsSafely(currentCard, dailyCardsPayload, manualRaceIds = new Set(), forceReplaceAll = false) {
  const feedRows = normalizeDailyCards(dailyCardsPayload);
  if (!feedRows.length) {
    return {
      card: Array.isArray(currentCard) ? currentCard.map((r) => ({ ...r })) : [],
      loadedRaces: [],
      skippedManualRaces: [],
    };
  }

  if (forceReplaceAll) {
    const loadedRaces = [...new Set(feedRows.map((r) => r.race_id))].sort((a, b) => a - b);
    return { card: feedRows, loadedRaces, skippedManualRaces: [] };
  }

  const manualSet = new Set([...manualRaceIds].map((x) => Number(x)));
  const feedByRace = new Map();
  for (const r of feedRows) {
    if (!feedByRace.has(r.race_id)) feedByRace.set(r.race_id, []);
    feedByRace.get(r.race_id).push(r);
  }

  const loadedRaces = [];
  const skippedManualRaces = [];
  const replaceRaceIds = new Set();

  for (const rid of [...feedByRace.keys()].sort((a, b) => a - b)) {
    if (manualSet.has(rid)) {
      skippedManualRaces.push(rid);
    } else {
      replaceRaceIds.add(rid);
      loadedRaces.push(rid);
    }
  }

  const keptExisting = (Array.isArray(currentCard) ? currentCard : [])
    .filter((r) => !replaceRaceIds.has(Number(r.race_id)))
    .map((r) => ({ ...r }));

  const incoming = [];
  for (const rid of loadedRaces) {
    incoming.push(...feedByRace.get(rid));
  }

  const combined = [...keptExisting, ...incoming].sort((a, b) => Number(a.race_id) - Number(b.race_id));
  return { card: combined, loadedRaces, skippedManualRaces };
}

/**
 * Network-first fetch of ./data/ratings_lookup.json & ./data/daily_cards.json with cache-busting
 * and silent fallback to localStorage when offline or unreachable.
 */
export async function syncFeeds({
  fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage,
  basePath = "./data",
} = {}) {
  const ts = Date.now();
  const ratingsUrl = `${basePath}/ratings_lookup.json?t=${ts}`;
  const cardsUrl = `${basePath}/daily_cards.json?t=${ts}`;

  async function fetchJsonSafe(url) {
    if (typeof fetchImpl !== "function") return null;
    try {
      const resp = await fetchImpl(url, { cache: "no-store" });
      if (!resp || !resp.ok) return null;
      const data = await resp.json();
      return data && typeof data === "object" ? data : null;
    } catch {
      return null;
    }
  }

  const [freshRatings, freshCards] = await Promise.all([
    fetchJsonSafe(ratingsUrl),
    fetchJsonSafe(cardsUrl),
  ]);

  const cached = loadCachedFeeds(storage);
  const syncedAny = Boolean(freshRatings || freshCards);

  if (syncedAny) {
    const ratings = freshRatings || cached.ratings;
    const dailyCards = freshCards || cached.dailyCards;
    const syncedAt = new Date().toISOString();
    const updatedAt = freshCards?.updated_at || freshRatings?.updated_at || syncedAt;

    if (freshRatings) safeStorageSet(storage, RATINGS_CACHE_KEY, freshRatings);
    if (freshCards) safeStorageSet(storage, CARDS_CACHE_KEY, freshCards);
    safeStorageSet(storage, SYNC_META_KEY, { updated_at: updatedAt, synced_at: syncedAt });

    return {
      status: "synced",
      online: true,
      ratings,
      dailyCards,
      updatedAt,
      syncedAt,
    };
  }

  return {
    status: "offline",
    online: false,
    ratings: cached.ratings,
    dailyCards: cached.dailyCards,
    updatedAt: cached.updatedAt,
    syncedAt: cached.syncedAt,
  };
}

/**
 * Format an ISO timestamp into compact local HH:MM for the header sync pill.
 */
export function formatSyncTime(isoStr) {
  if (!isoStr) return "";
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "";
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  } catch {
    return "";
  }
}
