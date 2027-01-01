// Racing Lab — Pure 0.10x Kelly Analytics, Vig Stripper, Bounded Log-Odds & Sportsbet Parser
// Exact JS port of canterbury_racing_app_v2.py — zero dependencies, 100% offline.

export const ELITE_JOCKEYS = [
  "James McDonald", "Zac Lloyd", "Tim Clark", "Jason Collett",
  "Tyler Schiller", "Kerrin McEvoy", "Tom Sherry", "Rachel King", "Dylan Gibbons",
  "Nash Rawiller", "Hugh Bowman", "Tommy Berry", "Chad Schofield", "Joshua Parr",
  "Craig Williams", "Blake Shinn", "Mark Zahra", "Damian Lane", "Jamie Kah", "Jamie Melham",
  "Ben Melham", "Ethan Brown", "Luke Currie", "Michael Dee", "John Allen",
  "James Orman", "Ryan Maloney", "Angela Jones", "Vlad Duric", "William Pike",
  "Chris Parnham", "Todd Pannell", "Kayla Crowther",
];

export const ELITE_TRAINERS = [
  "C J WALLER", "CHRIS WALLER", "G WATERHOUSE & A BOTT", "GAI WATERHOUSE & ADRIAN BOTT",
  "JOHN O'SHEA & TOM CHARLTON", "C MAHER", "CIARON MAHER",
  "ANNABEL & ROB ARCHIBALD", "ANNABEL NEASHAM", "MICHAEL FREEDMAN",
  "RICHARD & W FREEDMAN", "RICHARD & WILL FREEDMAN", "ANTHONY & SAM FREEDMAN",
  "PETER SNOWDEN", "JOSEPH PRIDE", "BJORN BAKER", "M, W & J HAWKES", "TEAM HAWKES",
  "MICK PRICE & MICHAEL KENT", "BEN, WILL & JD HAYES", "PETER MOODY & KATHERINE COLEMAN",
  "TONY GOLLAN", "JAMES CUMMINGS", "GODOLPHIN", "G & A WILLIAMS", "WILL CLARKEN",
];

export const KNOWN_VENUES = [
  "Royal Randwick", "Randwick", "Rosehill Gardens", "Rosehill", "Canterbury Park", "Canterbury",
  "Warwick Farm", "Kensington", "Kembla Grange", "Newcastle", "Gosford", "Wyong", "Hawkesbury",
  "Scone", "Tamworth", "Grafton", "Coffs Harbour", "Wagga", "Albury", "Goulburn", "Muswellbrook",
  "Port Macquarie", "Nowra", "Orange", "Bathurst", "Dubbo", "Mudgee", "Taree", "Lismore", "Ballina",
  "Flemington", "Caulfield", "Moonee Valley", "The Valley", "Sandown Hillside", "Sandown Lakeside",
  "Sandown", "Pakenham", "Cranbourne", "Mornington", "Geelong", "Ballarat", "Bendigo", "Sale",
  "Seymour", "Werribee", "Kilmore", "Warrnambool", "Moe", "Bairnsdale", "Wangaratta", "Echuca",
  "Eagle Farm", "Doomben", "Gold Coast", "Sunshine Coast", "Ipswich", "Toowoomba", "Rockhampton",
  "Townsville", "Cairns", "Mackay", "Beaudesert", "Gatton", "Dalby",
  "Morphettville Parks", "Morphettville", "Murray Bridge", "Gawler", "Balaklava", "Oakbank",
  "Strathalbyn", "Mount Gambier",
  "Ascot", "Belmont", "Pinjarra", "Bunbury", "Northam", "Kalgoorlie", "Geraldton", "Albany",
  "Hobart", "Launceston", "Devonport", "Canberra", "Darwin", "Alice Springs",
  "Ellerslie", "Te Rapa", "Trentham", "Riccarton", "Hastings", "Otaki",
];

const DEDUCTION_RE = /\$(\d+(?:\.\d+)?)(?:\s*\/\s*\$(\d+(?:\.\d+)?))?/i;
const TAB_LINE_RE = /^\s*(\d{1,2})\s+([A-Za-z][A-Za-z0-9'’\-\s()]{1,35}?)\s+(?:(\d{1,2})\s+)?\$?(\d+(?:\.\d+)?)(?:\s+\$?(\d+(?:\.\d+)?))?\s*$/;
const WEIGHT_RE = /\b(\d{2}(?:\.\d)?)\s*kg\b/i;
const CLAIM_RE = /\(a\s*(\d+(?:\.\d)?)\)/i;
const FORM_RE = /^([0-9xX]{2,8})$/;
const PRICE_LINE_RE = /^\$?\d{1,3}(?:\.\d{1,2})?(?:\s+\$?\d{1,3}(?:\.\d{1,2})?)*$/;
const PRICE_TOKEN_RE = /\$?(\d{1,3}(?:\.\d{1,2})?)/g;

export function safeNum(val, fallback = NaN) {
  if (val === null || val === undefined || val === "") return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function normName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function isScratchedStatus(status) {
  const s = String(status || "").trim().toLowerCase();
  return s.startsWith("scratched") || s === "scr";
}

export function parseDeductions(status, flucs = "") {
  for (const text of [String(status || ""), String(flucs || "")]) {
    const m = DEDUCTION_RE.exec(text);
    if (m) {
      const winD = Number(m[1]);
      const plcD = m[2] !== undefined ? Number(m[2]) : winD;
      return [Number.isFinite(winD) ? winD : 0, Number.isFinite(plcD) ? plcD : 0];
    }
  }
  return [0, 0];
}

function clip(val, lo, hi) {
  return Math.max(lo, Math.min(hi, val));
}

function roundTo(val, dp) {
  const f = 10 ** dp;
  return Math.round(val * f) / f;
}

function normalizeProbs(weights) {
  const clean = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
  const total = clean.reduce((a, b) => a + b, 0);
  if (total <= 0) return clean.map(() => 0);
  return clean.map((w) => w / total);
}

let activeRatingsLookup = null;

/**
 * Load or clear synced ratings_lookup.json (jockeys, trainers, track_bias).
 * Keeps total lookup tie-breaker strictly capped in [-0.05, +0.05] so the vig-stripped market stays anchor.
 */
export function setRatingsLookup(lookup) {
  if (!lookup || typeof lookup !== "object") {
    activeRatingsLookup = null;
    return null;
  }
  activeRatingsLookup = {
    updated_at: lookup.updated_at || null,
    jockeys: lookup.jockeys && typeof lookup.jockeys === "object" ? lookup.jockeys : {},
    trainers: lookup.trainers && typeof lookup.trainers === "object" ? lookup.trainers : {},
    track_bias: lookup.track_bias && typeof lookup.track_bias === "object" ? lookup.track_bias : {},
  };
  return activeRatingsLookup;
}

export function getRatingsLookup() {
  return activeRatingsLookup;
}

function lookupEntityRating(mapObj, rawName) {
  if (!mapObj || !rawName) return 0;
  const hay = String(rawName).trim().toLowerCase();
  if (!hay) return 0;
  for (const [k, v] of Object.entries(mapObj)) {
    const key = String(k || "").trim().toLowerCase();
    if (!key) continue;
    if (hay === key || hay.includes(key)) {
      const rawVal = typeof v === "number" ? v : (v && typeof v === "object" ? safeNum(v.rating ?? v.bonus ?? v.weight, 0) : 0);
      return Number.isFinite(rawVal) ? clip(rawVal, -0.04, 0.04) : 0;
    }
  }
  return 0;
}

function lookupTrackBias(biasMap, venue, dist, isFrontPace, isBackmarker, barrier) {
  if (!biasMap || !venue) return 0;
  const vHay = String(venue).trim().toLowerCase();
  if (!vHay) return 0;
  for (const [k, entry] of Object.entries(biasMap)) {
    const key = String(k || "").trim().toLowerCase();
    if (!key || !entry || typeof entry !== "object") continue;
    if (vHay === key || vHay.includes(key) || key.includes(vHay)) {
      if (dist <= 1250 && isFrontPace && Number.isFinite(safeNum(entry.sprint_pace_bonus))) {
        return clip(Number(entry.sprint_pace_bonus), -0.04, 0.04);
      }
      if (dist <= 1250 && isBackmarker && barrier >= 8 && Number.isFinite(safeNum(entry.wide_back_penalty))) {
        return clip(Number(entry.wide_back_penalty), -0.04, 0.04);
      }
      if (Number.isFinite(safeNum(entry.rating))) {
        return clip(Number(entry.rating), -0.04, 0.04);
      }
      return 0;
    }
  }
  return 0;
}

function hasWinningRecord(rec) {
  return Boolean(rec && Number.isFinite(rec.wins) && rec.wins >= 1);
}

function hasStrongSurfaceRecord(rec) {
  if (!rec || !Number.isFinite(rec.starts) || rec.starts <= 0) return false;
  if (rec.wins >= 1) return true;
  const placed = (rec.wins || 0) + (rec.seconds || 0) + (rec.thirds || 0);
  return rec.starts >= 2 && placed / rec.starts >= 0.5;
}

function hasPoorSurfaceRecord(rec) {
  if (!rec || !Number.isFinite(rec.starts) || rec.starts < 3) return false;
  const placed = (rec.wins || 0) + (rec.seconds || 0) + (rec.thirds || 0);
  return placed === 0;
}

/**
 * Bounded log-odds adjustment (strictly clipped to [-0.35, +0.35]) + human-readable factor tags.
 * Anchored to vig-stripped market implied probability with modest, disciplined v4 weights.
 */
export function computeLogOddsSignal(row, raceCtx = null) {
  let s = 0.0;
  const tags = [];
  const pushTag = (t) => { if (!tags.includes(t)) tags.push(t); };

  const odds = safeNum(row.odds);
  const openOdds = safeNum(row.open_odds);
  if (Number.isFinite(openOdds) && openOdds > 1.0 && Number.isFinite(odds) && odds > 1.0) {
    const flucS = clip(Math.log(openOdds / odds) * 0.30, -0.22, 0.22);
    s += flucS;
    if (flucS >= 0.06) pushTag(`Firmer(${openOdds.toFixed(1)}->${odds.toFixed(1)})`);
    else if (flucS <= -0.06) pushTag(`Drift(${openOdds.toFixed(1)}->${odds.toFixed(1)})`);
  }

  const rfsRaw = safeNum(row.runs_from_spell);
  const rfs = Number.isFinite(rfsRaw) && rfsRaw >= 1 ? Math.round(rfsRaw) : NaN;
  if (Number.isFinite(rfs)) {
    if (rfs === 2) { s += 0.06; pushTag("2nd-Up"); }
    else if (rfs === 3) { s += 0.06; pushTag("3rd-Up"); }
    else if (rfs >= 4 && rfs <= 6) { s += 0.04; pushTag("PeakFit"); }
    else if (rfs >= 10) { s -= 0.06; pushTag(`LongPrep(${rfs})`); }
    else if (rfs >= 7) { s -= 0.02; pushTag(`LatePrep(${rfs})`); }
  }

  // Expanded form up-status specialist tie-breaker
  if (rfs === 1 && hasWinningRecord(row.first_up_rec)) { s += 0.035; pushTag("1stUpWin"); }
  else if (rfs === 2 && hasWinningRecord(row.second_up_rec)) { s += 0.025; pushTag("2ndUpWin"); }
  else if (rfs === 3 && hasWinningRecord(row.third_up_rec)) { s += 0.025; pushTag("3rdUpWin"); }

  const lastFin = safeNum(row.last_finish);
  if (Number.isFinite(lastFin) && Math.round(lastFin) === 1) {
    s += 0.07;
    pushTag("LastWin");
  }

  const sm = String(row.style || row.speed_map || "").trim();
  const smNorm = sm.toLowerCase().replace(/[^a-z]/g, "");
  const isFrontPace = smNorm === "leader" || smNorm === "pace" || smNorm === "onpace";
  const isLeader = smNorm === "leader";
  const isBackmarker = smNorm === "backmarker";
  const dist = safeNum(row.distance_m, 1250.0);
  const barrier = safeNum(row.barrier, 6.0);
  if (dist <= 1250.0 && isFrontPace) {
    s += 0.06;
    const paceLabel = isLeader ? "Leader" : smNorm === "onpace" ? "OnPace" : "Pace";
    pushTag(`Sprint${paceLabel}`);
  } else if (dist <= 1250.0 && isBackmarker && barrier >= 8.0) {
    s -= 0.05;
    pushTag("WideBack");
  } else if (dist >= 1600.0 && isLeader && barrier <= 4.0) {
    s += 0.03;
    pushTag("RailLeader");
  }

  // Track & Distance records + Fast Form badges
  const tcdw = String(row.tcdw || "");
  const badges = Array.isArray(row.fast_form_badges) ? row.fast_form_badges : [];
  const hasBadge = (label) => badges.some((b) => String(b).toLowerCase() === label.toLowerCase());

  const hasTrkWin =
    tcdw.includes("C") || tcdw.includes("T") ||
    hasWinningRecord(row.trk_dist_rec) ||
    hasWinningRecord(row.track_rec) ||
    hasBadge("Track Talent");
  if (hasTrkWin) {
    s += 0.05;
    pushTag("TrkWin");
  }

  const hasDistWin =
    tcdw.includes("D") ||
    hasWinningRecord(row.trk_dist_rec) ||
    hasWinningRecord(row.dist_rec) ||
    hasBadge("Striking Dist.");
  if (hasDistWin) {
    s += 0.04;
    pushTag("DistWin");
  }

  // Condition-matched surface scoring (Good / Soft / Heavy / Synthetic)
  const condStr = String(row.track_cond || row.trackCondition || "").toLowerCase();
  const isHeavy = condStr.includes("heavy");
  const isSoft = condStr.includes("soft");
  const isWet = isHeavy || isSoft;
  const isSynth = condStr.includes("synth");
  const isGood = condStr.includes("good") || condStr.includes("firm");

  if (isWet) {
    const wetRec = isHeavy ? row.heavy_rec : row.soft_rec;
    const altWetRec = isHeavy ? row.soft_rec : row.heavy_rec;
    if (hasStrongSurfaceRecord(wetRec) || hasBadge("Likes the Wet") || hasWinningRecord(altWetRec)) {
      s += 0.05;
      pushTag("WetSpec");
    } else if (hasPoorSurfaceRecord(wetRec)) {
      s -= 0.04;
      pushTag("WetQuery");
    }
  } else if (isSynth) {
    if (hasStrongSurfaceRecord(row.synth_rec)) {
      s += 0.04;
      pushTag("SynthSpec");
    } else if (hasPoorSurfaceRecord(row.synth_rec)) {
      s -= 0.03;
    }
  } else if (isGood && row.good_rec && row.good_rec.starts >= 2 && row.good_rec.wins >= 1) {
    if (row.good_rec.wins / row.good_rec.starts >= 0.30) {
      s += 0.025;
      pushTag("GoodSpec");
    }
  }

  // Elite Jockey/Trainer OR Proven Jockey/Horse combination
  const joc = String(row.jockey || "").toLowerCase();
  const trn = String(row.trainer || "").toUpperCase();
  const elitePair =
    ELITE_JOCKEYS.some((j) => joc.includes(j.toLowerCase())) &&
    ELITE_TRAINERS.some((t) => trn.includes(t));
  const provenJh =
    row.jcky_horse_rec &&
    row.jcky_horse_rec.wins >= 1 &&
    (row.jcky_horse_rec.wins >= 2 || (row.jcky_horse_rec.starts > 0 && row.jcky_horse_rec.wins / row.jcky_horse_rec.starts >= 0.25));
  if (elitePair || provenJh) {
    s += 0.05;
    pushTag("A1-Combo");
  }

  // Modest, capped Fast Form badge bonus (<= +0.05 combined so badges don't overwhelm the market)
  let badgeBonus = 0;
  if (hasBadge("Ready to Fire")) { badgeBonus += 0.025; pushTag("ReadyToFire"); }
  if (hasBadge("In Form")) { badgeBonus += 0.025; pushTag("InForm"); }
  if (hasBadge("Proven Winner")) { badgeBonus += 0.02; pushTag("ProvenWin"); }
  if (hasBadge("Place Rate")) { badgeBonus += 0.015; pushTag("PlaceRate"); }
  s += Math.min(0.05, badgeBonus);

  // SB Rating relative to active field (only fires when Sportsbet SB Rating is parsed)
  const sbVal = safeNum(row.sb_rating);
  if (Number.isFinite(sbVal) && sbVal >= 50) {
    const maxSb = raceCtx && Number.isFinite(raceCtx.maxSbRating) ? raceCtx.maxSbRating : sbVal;
    const medSb = raceCtx && Number.isFinite(raceCtx.medianSbRating) ? raceCtx.medianSbRating : 90;
    if ((sbVal >= maxSb - 2 && sbVal >= 90) || sbVal >= Math.max(96, medSb + 5)) {
      s += 0.04;
      pushTag("SB-Top");
    } else if (raceCtx && Number.isFinite(raceCtx.medianSbRating) && sbVal <= medSb - 8) {
      s -= 0.02;
    }
  }

  const allow = safeNum(row.allowance_kg);
  if (Number.isFinite(allow) && allow >= 1.5) {
    const claimBonus = clip(0.02 * allow, 0.03, 0.06);
    s += claimBonus;
    pushTag(`Claim-${allow.toFixed(1)}kg`);
  }

  // Synced offline ratings_lookup.json capped tie-breaker (strictly bounded to [-0.05, +0.05])
  const lookup = (raceCtx && raceCtx.ratingsLookup) || activeRatingsLookup;
  if (lookup) {
    const jocAdj = lookupEntityRating(lookup.jockeys, row.jockey);
    const trnAdj = lookupEntityRating(lookup.trainers, row.trainer);
    const biasAdj = lookupTrackBias(lookup.track_bias, row.venue, dist, isFrontPace, isBackmarker, barrier);
    const totalLookupAdj = clip(jocAdj + trnAdj + biasAdj, -0.05, 0.05);
    if (Math.abs(totalLookupAdj) >= 0.005) {
      s += totalLookupAdj;
      if (jocAdj >= 0.015 || trnAdj >= 0.015) pushTag("SyncRate");
      if (Math.abs(biasAdj) >= 0.01) pushTag("TrackBias");
    }
  }

  return { shift: clip(s, -0.35, 0.35), factors: tags.join(", ") };
}

/**
 * Conservative fractional Kelly staking with per-runner & proportional per-race exposure caps.
 */
export function computeKellyStakes(
  probs,
  odds,
  edgeMask,
  { bankroll = 1000, kellyFrac = 0.10, maxStakePct = 2.0, maxRaceExposurePct = 5.0 } = {}
) {
  const n = probs.length;
  if (n === 0) return [];
  const bank = Math.max(0, safeNum(bankroll, 0));
  const kFrac = Math.max(0, safeNum(kellyFrac, 0));
  const maxSingle = (bank * Math.max(0, safeNum(maxStakePct, 2.0))) / 100.0;
  const maxRace = (bank * Math.max(0, safeNum(maxRaceExposurePct, 5.0))) / 100.0;
  if (bank <= 0 || kFrac <= 0 || maxSingle <= 0) return new Array(n).fill(0);

  const raw = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const p = probs[i];
    const o = odds[i];
    const b = o - 1.0;
    if (edgeMask[i] && Number.isFinite(p) && Number.isFinite(o) && p > 0 && p < 1 && b > 1e-6) {
      const fk = Math.max(0, (p * b - (1 - p)) / b);
      const st = Math.min(bank * kFrac * fk, maxSingle);
      raw[i] = Number.isFinite(st) && st > 0 ? st : 0;
    }
  }
  const tot = raw.reduce((a, b) => a + b, 0);
  if (maxRace > 0 && tot > maxRace) {
    const scale = maxRace / tot;
    return raw.map((v) => Math.floor(v * scale * 100) / 100);
  }
  return raw.map((v) => roundTo(v, 2));
}

/**
 * Score an entire multi-race card (array of runner objects).
 */
export function runRacingModel(
  rows,
  {
    bankroll = 1000,
    kellyFrac = 0.10,
    minEvPct = 3.0,
    maxStakePct = 2.0,
    maxRaceExposurePct = 5.0,
    fairEdgeTriggerPct = 6.0,
  } = {}
) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const minEv = Math.max(0, safeNum(minEvPct, 3.0)) / 100.0;
  const fairTrigger = Math.max(0, safeNum(fairEdgeTriggerPct, 6.0)) / 100.0;

  // Group by race_id preserving numeric sort order
  const groups = new Map();
  rows.forEach((r, idx) => {
    const rid = Number.isFinite(Number(r.race_id)) ? Number(r.race_id) : 1;
    if (!groups.has(rid)) groups.set(rid, []);
    groups.get(rid).push({ ...r, _rowIdx: idx, race_id: rid, status: r.status || "Active", flucs: r.flucs || "" });
  });

  const sortedRaceIds = [...groups.keys()].sort((a, b) => a - b);
  const out = [];

  for (const rid of sortedRaceIds) {
    const grp = groups.get(rid);
    const activeIdx = [];
    grp.forEach((r, i) => {
      const odds = safeNum(r.odds);
      const openOdds = safeNum(r.open_odds);
      r.odds = odds;
      r.open_odds = openOdds;
      const scr = isScratchedStatus(r.status);
      const [wd, pd] = scr ? parseDeductions(r.status, r.flucs) : [0, 0];
      r.win_deduction = wd;
      r.place_deduction = pd;
      r.race_overround_pct = NaN;
      r.mkt_fair_prob = NaN;
      r.model_prob = NaN;
      r.fair_odds = NaN;
      r.min_ev_odds = NaN;
      r.ev_pct = NaN;
      r.fair_book_edge_pct = NaN;
      r.kelly_stake = 0;
      r.target_kelly_stake = 0;
      r.factors = "";
      if (!scr && Number.isFinite(odds) && odds > 1.0) activeIdx.push(i);
    });

    const nAct = activeIdx.length;
    if (nAct > 0) {
      const oddsArr = activeIdx.map((i) => grp[i].odds);
      const rawImp = oddsArr.map((o) => 1.0 / o);
      const overround = rawImp.reduce((a, b) => a + b, 0);
      const ovPct = roundTo(overround * 100.0, 1);
      grp.forEach((r) => { r.race_overround_pct = ovPct; });

      const baseP = normalizeProbs(rawImp);
      const sbVals = activeIdx
        .map((i) => safeNum(grp[i].sb_rating))
        .filter((v) => Number.isFinite(v) && v >= 50)
        .sort((a, b) => a - b);
      const raceCtx = sbVals.length >= 2
        ? {
            maxSbRating: sbVals[sbVals.length - 1],
            medianSbRating: sbVals[Math.floor(sbVals.length / 2)],
          }
        : null;

      const shifts = [];
      const factorsArr = [];
      for (const i of activeIdx) {
        const res = computeLogOddsSignal(grp[i], raceCtx);
        shifts.push(res.shift);
        factorsArr.push(res.factors);
      }

      let normP;
      if (nAct === 1) {
        normP = [1.0];
      } else {
        const adjP = baseP.map((bp, k) => {
          const pLogit = clip(bp, 1e-4, 1.0 - 1e-4);
          const logit = Math.log(pLogit / (1.0 - pLogit));
          return 1.0 / (1.0 + Math.exp(-clip(logit + shifts[k], -12.0, 12.0)));
        });
        normP = normalizeProbs(adjP);
      }

      const fairOdds = normP.map((p) => (p > 0 ? 1.0 / p : NaN));
      const minEvOdds = normP.map((p) => (p > 0 ? (1.0 + minEv) / p : NaN));
      const evArr = normP.map((p, k) => p * oddsArr[k] - 1.0);
      const fbEdge = normP.map((p, k) => (baseP[k] > 0 ? (p - baseP[k]) / baseP[k] : NaN));

      const liveStakes = computeKellyStakes(
        normP,
        oddsArr,
        evArr.map((e) => e >= minEv),
        { bankroll, kellyFrac, maxStakePct, maxRaceExposurePct }
      );
      const targStakes = computeKellyStakes(
        normP,
        minEvOdds,
        fbEdge.map((e) => Number.isFinite(e) && e >= fairTrigger),
        { bankroll, kellyFrac, maxStakePct, maxRaceExposurePct }
      );

      activeIdx.forEach((gi, k) => {
        const r = grp[gi];
        r.mkt_fair_prob = baseP[k];
        r.model_prob = normP[k];
        r.fair_odds = Number.isFinite(fairOdds[k]) ? roundTo(fairOdds[k], 2) : NaN;
        r.min_ev_odds = Number.isFinite(minEvOdds[k]) ? roundTo(minEvOdds[k], 2) : NaN;
        r.ev_pct = roundTo(evArr[k] * 100.0, 1);
        r.fair_book_edge_pct = Number.isFinite(fbEdge[k]) ? roundTo(fbEdge[k] * 100.0, 1) : NaN;
        r.kelly_stake = liveStakes[k];
        r.target_kelly_stake = targStakes[k];
        r.factors = factorsArr[k];
      });
    }
    grp.forEach((r) => out.push(r));
  }
  return out;
}

/**
 * RFC-4180 compliant CSV parser (handles quoted commas like "M, W & J HAWKES").
 */
export function parseCsv(csvText) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const text = String(csvText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length < 2) return [];
  const headers = nonEmpty[0].map((h) => h.trim());
  const numCols = new Set([
    "race_id", "distance_m", "tab_no", "age", "runs_from_spell", "last_finish",
    "weight_kg", "allowance_kg", "barrier", "odds", "place_odds", "open_odds",
  ]);
  return nonEmpty.slice(1).map((cols) => {
    const obj = {};
    headers.forEach((h, idx) => {
      const raw = (cols[idx] ?? "").trim();
      if (numCols.has(h)) {
        obj[h] = raw === "" ? NaN : Number(raw);
      } else {
        obj[h] = raw;
      }
    });
    return obj;
  });
}

export function toCsv(rows, columns = null) {
  if (!rows || rows.length === 0) return "";
  const cols = columns || [
    "race_id", "race_time", "race_name", "distance_m", "track_cond", "tab_no", "runner",
    "status", "barrier", "weight_kg", "allowance_kg", "jockey", "trainer", "speed_map",
    "open_odds", "odds", "place_odds", "race_overround_pct", "fair_odds", "min_ev_odds",
    "model_prob", "fair_book_edge_pct", "ev_pct", "kelly_stake", "target_kelly_stake", "factors",
  ];
  const esc = (v) => {
    if (v === null || v === undefined || (typeof v === "number" && !Number.isFinite(v))) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(",")];
  rows.forEach((r) => lines.push(cols.map((c) => esc(r[c])).join(",")));
  return lines.join("\n");
}

const KNOWN_VENUES_SORTED = [...KNOWN_VENUES].sort((a, b) => b.length - a.length);
const HEADER_SKIP_VENUE_RE = /^(?:racing|home|win|place|fixed|tote|flucs?|odds|back|next|form|tips|speed\s*maps?|extra\s*markets|mystery\s*bets|same\s*race\s*multi|live|results?|all\s*races|todays?\s*racing|thoroughbreds?)$/i;

/**
 * Auto-parse universal Sportsbet race header (any state/track):
 * Extracts venue, trackCondition (e.g. "Soft (6)"), distanceM, raceClass (e.g. "Listed", "BM78"),
 * raceId, raceName, and raceTime from header lines before the first runner.
 */
export function detectRaceHeaderFromPaste(rawText) {
  const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let raceId = null;
  let distanceM = null;
  let venue = "";
  let trackCondition = "";
  let raceClass = "";
  let raceName = "";
  let raceTime = "";

  const headerLines = [];
  for (let i = 0; i < Math.min(lines.length, 20); i++) {
    const ln = lines[i];
    if (/^\s*\d{1,2}\s*[.)]\s+[A-Za-z]/.test(ln)) break;
    if (TAB_LINE_RE.test(ln) && !/^(?:race |r\d)/i.test(ln)) break;
    headerLines.push(ln);
  }

  for (const ln of headerLines) {
    // 1. Track condition ("Soft (6)", "Good (4)", "Heavy 8", "Firm (2)", "Synthetic")
    if (!trackCondition) {
      const mCondNum = /\b(Firm|Good|Soft|Heavy)\s*\(?\s*([1-9]|10)\s*\)?\b/i.exec(ln);
      if (mCondNum) {
        const word = mCondNum[1][0].toUpperCase() + mCondNum[1].slice(1).toLowerCase();
        trackCondition = `${word} (${mCondNum[2]})`;
      } else if (/^(?:track\s*(?:cond(?:ition)?|rating)?\s*[:\-]?\s*)?(Synthetic|Firm|Good|Soft|Heavy)\s*$/i.test(ln)) {
        const mSolo = /(Synthetic|Firm|Good|Soft|Heavy)/i.exec(ln);
        if (mSolo) trackCondition = mSolo[1][0].toUpperCase() + mSolo[1].slice(1).toLowerCase();
      } else if (/\bSynthetic\b/i.test(ln) && !/\bPakenham\s+Synthetic\b/i.test(ln)) {
        trackCondition = "Synthetic";
      }
    }

    // 2. Race time ("19:30", "3:15pm")
    if (!raceTime) {
      const mTime = /\b(\d{1,2}:\d{2}(?:\s*[ap]m)?)\b/i.exec(ln);
      if (mTime) raceTime = mTime[1].trim();
    }

    // 3. Distance ("1200m", "1900 m")
    if (distanceM === null) {
      const mD = /\b(\d{3,4})\s*m\b/i.exec(ln);
      if (mD) {
        const d = Number(mD[1]);
        if (d >= 800 && d <= 4000) distanceM = d;
      }
    }

    // 4. Class ("Listed", "Group 1", "BM78", "Maiden", "Class 2", "Open", etc.)
    if (!raceClass) {
      const mCls = /\b(Group\s*[123]|G[123]|Listed|BM\s*\d{2,3}|Benchmark\s*\d{2,3}|Class\s*\d|CL\d|Open\s*(?:Hcp|Handicap|Plate)?|Maiden|Mdn|2YO|3YO\+?|3YO|F&M|C&G|Restricted\s*\d*)\b/i.exec(ln);
      if (mCls) raceClass = mCls[1].replace(/\s+/g, " ").trim();
    }

    // 5. Race number + Race name ("1200m • Listed • R7 Kia Canterbury Sprint" or "Race 5 - ...")
    if (raceId === null) {
      const mR = /\b(?:R|Race\s*)(\d{1,2})\b/i.exec(ln);
      if (mR) {
        const n = Number(mR[1]);
        if (n >= 1 && n <= 15) {
          raceId = n;
          const afterR = ln.slice(mR.index + mR[0].length)
            .replace(/^[\s\-–—:|•·]+/, "")
            .split(/[•|]/)[0]
            .replace(/\b\d{3,4}\s*m\b/gi, "")
            .replace(/\b\d{1,2}:\d{2}(?:\s*[ap]m)?\b/gi, "")
            .trim();
          if (afterR && afterR.length >= 3) {
            raceName = afterR;
          }
        }
      }
    }

    // 6. Venue (match known AU/NZ tracks cleanly)
    if (!venue) {
      const lnLower = ln.toLowerCase();
      for (const v of KNOWN_VENUES_SORTED) {
        const reV = new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
        if (reV.test(lnLower)) {
          venue = v;
          break;
        }
      }
    }
  }

  // Fallback venue heuristic for regional/unlisted tracks (short capitalized standalone line before R# / condition)
  if (!venue) {
    for (const ln of headerLines) {
      if (ln.length < 3 || ln.length > 36) continue;
      if (/\d/.test(ln) || /[•|:]/.test(ln)) continue;
      if (HEADER_SKIP_VENUE_RE.test(ln)) continue;
      if (/^(?:Firm|Good|Soft|Heavy|Synthetic)\b/i.test(ln)) continue;
      if (/^[A-Z][A-Za-z'\-\s]+$/.test(ln)) {
        venue = ln.trim();
        break;
      }
    }
  }

  // Clean synthetic track condition if venue itself is e.g. "Pakenham Synthetic"
  if (!trackCondition && /\bSynthetic\b/i.test(headerLines.join(" "))) {
    trackCondition = "Synthetic";
  }

  return {
    raceId,
    distanceM,
    distance: distanceM,
    venue,
    trackCondition,
    track_cond: trackCondition,
    raceClass,
    raceName,
    race_name: raceName,
    raceTime,
    race_time: raceTime,
  };
}

function deriveFormStats(formStr) {
  const clean = String(formStr || "").trim().toLowerCase();
  if (!clean || !/[0-9]/.test(clean)) return { runs_from_spell: NaN, last_finish: NaN };
  const lastCh = clean[clean.length - 1];
  const lastFinish = /[0-9]/.test(lastCh) ? (lastCh === "0" ? 10 : Number(lastCh)) : NaN;
  const parts = clean.split("x");
  const tail = parts[parts.length - 1] || "";
  const runsSinceSpell = (tail.match(/[0-9]/g) || []).length;
  return { runs_from_spell: runsSinceSpell + 1, last_finish: lastFinish };
}

function normalizeSettlingStyle(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/[\-_]+/g, " ").replace(/\s+/g, " ");
  if (!s) return "";
  if (/\blead(?:er|ing)?\b/.test(s)) return "Leader";
  if (/\bon\s*pace\b/.test(s)) return "On Pace";
  if (/\boff\s*pace\b/.test(s)) return "Off Pace";
  if (/\b(?:off\s*)?mid\s*field\b/.test(s)) return "Midfield";
  if (/\b(?:back\s*marker|back|rear|tail)\b/.test(s)) return "Backmarker";
  if (/\b(?:pace|handy|forward)\b/.test(s)) return "Pace";
  return "";
}

function parseRecordStats(text, labelPattern) {
  // Format A: "Track: 3: 1-1-0" or "Soft 5: 2-1-0" or "Trk/Dist: 2-1-0-0"
  const reA = new RegExp(`${labelPattern}\\s*[:\\-]?\\s*(\\d{1,3})\\s*[:\\-]\\s*(\\d{1,2})\\s*[-–]\\s*(\\d{1,2})\\s*[-–]\\s*(\\d{1,2})\\b`, "i");
  const mA = reA.exec(text);
  if (mA) {
    return {
      starts: Number(mA[1]),
      wins: Number(mA[2]),
      seconds: Number(mA[3]),
      thirds: Number(mA[4]),
    };
  }
  // Format B: "Track: 1-1-0 (3)"
  const reB = new RegExp(`${labelPattern}\\s*[:\\-]?\\s*(\\d{1,2})\\s*[-–]\\s*(\\d{1,2})\\s*[-–]\\s*(\\d{1,2})\\s*\\((\\d{1,3})\\)`, "i");
  const mB = reB.exec(text);
  if (mB) {
    return {
      starts: Number(mB[4]),
      wins: Number(mB[1]),
      seconds: Number(mB[2]),
      thirds: Number(mB[3]),
    };
  }
  return null;
}

const FAST_FORM_BADGE_SPECS = [
  { label: "Likes the Wet", re: /\blikes?\s+the\s+wet\b/i },
  { label: "Track Talent", re: /\btrack\s+talent\b/i },
  { label: "Striking Dist.", re: /\bstriking\s+dist\.?\b/i },
  { label: "Ready to Fire", re: /\bready\s+to\s+fire\b/i },
  { label: "In Form", re: /\bin\s+form\b/i },
  { label: "Proven Winner", re: /\bproven\s+winner\b/i },
  { label: "Place Rate", re: /\bplace\s+rate\b/i },
];

/**
 * Scan the Expert Tips footer (if present in paste) for "On pace runners, 4, 6, 7, 8."
 * Returns a Set of saddlecloth numbers without ever creating extra runners.
 */
export function extractExpertTipsOnPace(rawText) {
  const txt = String(rawText || "");
  const out = new Set();
  const idx = txt.search(/\bexpert\s+tips\b/i);
  const scope = idx >= 0 ? txt.slice(idx) : txt;
  const re = /\bon[\s\-]?pace\s+runners?[,:\s\-–]+([0-9,\s&and]+?)(?:[.;\n]|$)/gi;
  let m;
  while ((m = re.exec(scope)) !== null) {
    for (const nm of m[1].matchAll(/\b(\d{1,2})\b/g)) {
      const n = Number(nm[1]);
      if (n >= 1 && n <= 24) out.add(n);
    }
  }
  return out;
}

const EXPANDED_FORM_START_RE = /^(?:expected\s+settling\s+position|settling\s*:|speed\s*map\s*:|sb\s*rating\b|career\s*:|track\s*:|distance\s*:|trk\/dist|track\/dist|good\s*:|soft\s*:|heavy\s*:|synthetic\s*:|1st\s*up|2nd\s*up|3rd\s*up|jcky\/horse|jockey\/horse|last\s*5|form\s*guide|likes?\s+the\s+wet|track\s+talent|striking\s+dist|ready\s+to\s+fire|in\s+form|proven\s+winner|place\s+rate|\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b)/i;

/**
 * Parse copy-pasted Sportsbet desktop/mobile race text into clean runner objects.
 * - Auto-parses universal race header (venue, trackCondition, distance, class, raceName).
 * - Keeps all v3 hardening: truncates before Mystery Bets/Extra Markets/Insure 2/Speed Maps/Expert Tips
 *   and deduplicates by saddlecloth number (first occurrence only).
 * - Separates live/open odds parsing strictly from expanded form (Expected Settling Position,
 *   Fast Form badges, condition-matched records, SB Rating) and ignores Recent:/TO/Tote & scratching deductions.
 * - Falls back to Expert Tips "On pace runners, ..." when no expanded settling position is present.
 */
export function parseSportsbetText(rawText, raceId = 1) {
  const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];

  const headerInfo = detectRaceHeaderFromPaste(rawText);
  const expertOnPace = extractExpertTipsOnPace(rawText);
  const effectiveRaceId = Number(raceId) || headerInfo.raceId || 1;
  const numberedStartRe = /^\s*(\d{1,2})\s*[.)]\s+(.+)$/;
  const barrierSplitRe = /^([A-Za-z0-9][A-Za-z0-9'’\-\s()]*?)\s*\((\d{1,2})\)(?:\s+(.*))?$/;
  const stopSectionRe = /\b(?:mystery\s+bets|extra\s+markets|insure\s*[23]|speed\s+maps?|expert\s+tips)\b/i;

  const blocks = [];
  for (const ln of lines) {
    // Once we have started collecting runners, truncate before Sportsbet extra-market / tips sections
    // (Guard: "Speed Map: Leader" inside expanded runner form has a colon, whereas section header is "Speed Maps")
    if (blocks.length > 0 && stopSectionRe.test(ln) && !/^speed\s*map\s*:/i.test(ln)) {
      break;
    }

    // Check compact single-line format ("1 HORSE NAME 4.50 1.80")
    const mCompact = TAB_LINE_RE.exec(ln);
    if (mCompact && !/^(race |barrier |j:|t:|w:|f:|recent:|sb\s*rating|track|distance|good|soft|heavy|synthetic|1st\s*up|2nd\s*up|3rd\s*up)/i.test(ln)) {
      const tabNo = Number(mCompact[1]);
      const rname = mCompact[2].trim().toUpperCase();
      const bp = mCompact[3] ? Number(mCompact[3]) : NaN;
      const rest = [mCompact[4], ...(mCompact[5] ? [mCompact[5]] : [])];
      blocks.push({ tabNo, rname, bp, body: rest });
      continue;
    }

    // Check numbered runner header (standalone "1. REBEL ROYAL (1)" and desktop "3. Pleasure Artist (8) W: 61.0kg ...")
    // Guard against expanded-form date/record lines like "1st Up..." (already rejected by \d+[.)])
    const mNum = numberedStartRe.exec(ln);
    if (mNum && /[A-Za-z]/.test(mNum[2])) {
      const tabNo = Number(mNum[1]);
      const restStr = mNum[2].trim();
      let rawName = restStr;
      let bp = NaN;
      let inlineRest = "";

      const mBp = barrierSplitRe.exec(restStr);
      if (mBp && !/\b(?:W:|F:|J:|T:|Scratched\b|SCR\b)/i.test(mBp[1])) {
        rawName = mBp[1].trim();
        bp = Number(mBp[2]);
        inlineRest = (mBp[3] || "").trim();
      } else {
        const mMetaStart = /\b(?:W:|F:|J:|T:|Scratched\b|SCR\b)|\s+(?:\$\d{1,3}(?:\.\d{1,2})?|\d{1,3}\.\d{1,2})\b/i.exec(restStr);
        if (mMetaStart) {
          rawName = restStr.slice(0, mMetaStart.index).trim();
          inlineRest = restStr.slice(mMetaStart.index).trim();
        }
      }

      const body = [];
      if (inlineRest) body.push(inlineRest);
      blocks.push({ tabNo, rname: rawName.toUpperCase(), bp, body });
      continue;
    }

    if (blocks.length > 0) {
      blocks[blocks.length - 1].body.push(ln);
    }
  }

  // Deduplicate by saddlecloth number (keep first occurrence only so extra markets can never duplicate runners)
  const seenTabNos = new Set();
  const uniqueBlocks = blocks.filter((b) => {
    if (Number.isFinite(b.tabNo)) {
      if (seenTabNos.has(b.tabNo)) return false;
      seenTabNos.add(b.tabNo);
    }
    return true;
  });

  return uniqueBlocks.map(({ tabNo, rname, bp, body }) => {
    // 1. Price body: strictly BEFORE "Recent:" and BEFORE any expanded-form / badge / past-run lines
    const priceBody = [];
    for (const rawLine of body) {
      if (EXPANDED_FORM_START_RE.test(rawLine)) break;
      const mRec = /\brecent\s*:/i.exec(rawLine);
      if (mRec) {
        const before = rawLine.slice(0, mRec.index).trim();
        if (before) priceBody.push(before);
        break;
      }
      priceBody.push(rawLine);
    }

    // 2. Form body: ALL lines of the runner block with "Recent: ..." fluc tails stripped
    const formBody = body
      .map((rawLine) => rawLine.replace(/\brecent\s*:.*$/i, "").trim())
      .filter(Boolean);

    const joined = priceBody.join(" ");
    const formJoined = formBody.join(" ");
    const isScr = /\b(scratched|scr)\b/i.test(joined);
    let status = isScr ? "Scratched" : "Active";
    let winDed = 0;
    let placeDed = 0;
    if (isScr) {
      const mDed = DEDUCTION_RE.exec(joined);
      if (mDed) {
        const dTxt = mDed[2] ? `$${mDed[1]}/$${mDed[2]}` : `$${mDed[1]}`;
        status = `Scratched (${dTxt} ded)`;
        winDed = Number(mDed[1]) || 0;
        placeDed = mDed[2] !== undefined ? Number(mDed[2]) || winDed : winDed;
      }
    }

    // Extract inline/multiline W:, F:, J:, T: metadata from priceBody
    let jockey = "";
    let trainer = "";
    let weightKg = NaN;
    let allowanceKg = 0;
    let formStr = "";
    let flucsStr = "";

    const mW = WEIGHT_RE.exec(joined);
    if (mW) weightKg = Number(mW[1]);
    const mC = CLAIM_RE.exec(joined);
    if (mC) allowanceKg = Number(mC[1]);
    if (!Number.isFinite(bp)) {
      const mB = /\b(?:barrier|bp|gate)\s*[:#]?\s*(\d{1,2})\b/i.exec(joined);
      if (mB) bp = Number(mB[1]);
    }
    const mFormTag = /\bF:\s*([0-9xX]{1,10})\b/i.exec(joined);
    if (mFormTag) {
      formStr = mFormTag[1];
    } else {
      for (const bln of priceBody) {
        if (!/^(win|place|fixed|fluc|scr)/i.test(bln) && FORM_RE.test(bln) && /\d/.test(bln) && !/^\d{1,2}$/.test(bln)) {
          formStr = bln;
          break;
        }
      }
    }
    const mJ = /\bJ:\s*([^|]+?)(?=\s+\b(?:T:|W:|F:|Scratched\b|SCR\b)|\s+\$?\d+(?:\.\d{1,2})\b|$)/i.exec(joined);
    if (mJ) jockey = mJ[1].trim();
    const mT = /\bT:\s*([^|]+?)(?=\s+\b(?:J:|W:|F:|Scratched\b|SCR\b)|\s+\$?\d+(?:\.\d{1,2})\b|$)/i.exec(joined);
    if (mT) trainer = mT[1].trim().toUpperCase();

    // Extract Speed Map / Expected Settling Position from formBody (fallback to Expert Tips OnPace)
    let style = "";
    const mSettle = /(?:expected\s+settling\s+position|settling(?:\s+position)?|speed\s*map)\s*[:\-]?\s*(leader|on[\s\-]?pace|off[\s\-]?pace|off[\s\-]?midfield|mid[\s\-]?field|backmarker|pace|handy|rear|back)/i.exec(formJoined);
    if (mSettle) {
      style = normalizeSettlingStyle(mSettle[1]);
    }
    if (!style && expertOnPace.has(tabNo)) {
      style = "OnPace";
    }

    // Extract Fast Form Badges (available even when form is collapsed!)
    const fastFormBadges = [];
    for (const spec of FAST_FORM_BADGE_SPECS) {
      if (spec.re.test(formJoined)) fastFormBadges.push(spec.label);
    }

    // Extract Expanded Form Condition/Track/Distance/Up/Jcky-Horse records & SB Rating
    const trackRec = parseRecordStats(formJoined, "\\bTrack(?!\\s*\\/\\s*Dist|\\s*&\\s*Dist)");
    const distRec = parseRecordStats(formJoined, "(?<!\\/)\\bDist(?:ance)?\\b");
    const trkDistRec = parseRecordStats(formJoined, "\\b(?:Trk\\/Dist|Track\\/Dist|Track\\s*&\\s*Dist)");
    const goodRec = parseRecordStats(formJoined, "\\bGood\\b");
    const softRec = parseRecordStats(formJoined, "\\bSoft\\b");
    const heavyRec = parseRecordStats(formJoined, "\\bHeavy\\b");
    const synthRec = parseRecordStats(formJoined, "\\bSynth(?:etic)?\\b");
    const firstUpRec = parseRecordStats(formJoined, "\\b1st\\s*Up\\b");
    const secondUpRec = parseRecordStats(formJoined, "\\b2nd\\s*Up\\b");
    const thirdUpRec = parseRecordStats(formJoined, "\\b3rd\\s*Up\\b");
    const jckyHorseRec = parseRecordStats(formJoined, "\\b(?:Jcky\\/Horse|Jockey\\/Horse|J\\/H)");

    let sbRating = NaN;
    const mSb = /\bSB\s*Rating\s*[:\-]?\s*(\d{2,3}(?:\.\d)?)\b/i.exec(formJoined);
    if (mSb) {
      const sv = Number(mSb[1]);
      if (sv >= 40 && sv <= 150) sbRating = sv;
    }

    // Extract prices strictly for active runners from priceBody ONLY
    let winOdds = NaN;
    let placeOdds = NaN;
    let openOdds = NaN;

    if (!isScr) {
      const prices = [];
      for (const bln of priceBody) {
        if (bln.includes("->")) {
          flucsStr = bln;
          continue;
        }
        // Standalone "TO" / "Tote" line following a multi-line Tote price -> drop the trailing Tote price & stop
        if (/^(?:TO|Tote)\b/i.test(bln.trim())) {
          if (prices.length === 3 || prices.length >= 6) prices.pop();
          break;
        }
        // Strip Tote price immediately before TO/Tote ("... 9.00 TO") and anything after TO/Tote
        const beforeTo = bln
          .replace(/(?:^|\s)\$?\d{1,3}(?:\.\d{1,2})?\s+\b(?:TO|Tote)\b.*$/i, "")
          .split(/\b(?:TO|Tote)\b/i)[0];
        // Case A: standalone price line (e.g. "2.30" or "2.30 1.20")
        if (PRICE_LINE_RE.test(beforeTo.trim()) && !/\bkg\b/i.test(beforeTo) && !/\bcareer\b/i.test(beforeTo)) {
          for (const m of beforeTo.matchAll(PRICE_TOKEN_RE)) {
            const v = Number(m[1]);
            if (v >= 1.01 && v <= 501.0) prices.push(v);
          }
          continue;
        }
        // Case B: inline Sportsbet desktop/mobile row — strip metadata prefix and read trailing decimal/$ prices
        const stripped = beforeTo
          .replace(/\bW:\s*\d{2}(?:\.\d)?\s*kg\b/gi, " ")
          .replace(/\b\d{2}(?:\.\d)?\s*kg\b/gi, " ")
          .replace(/\(a\s*\d+(?:\.\d)?\)/gi, " ")
          .replace(/\bF:\s*[0-9xX]+\b/gi, " ")
          .replace(/\b(?:barrier|bp|gate)\s*[:#]?\s*\d{1,2}\b/gi, " ");
        const trailingMatch = /(?:^|\s)((?:(?:\$\d{1,3}(?:\.\d{1,2})?|\d{1,3}\.\d{1,2})(?:\s+(?:\$\d{1,3}(?:\.\d{1,2})?|\d{1,3}\.\d{1,2}))*))\s*$/.exec(stripped);
        if (trailingMatch) {
          for (const m of trailingMatch[1].matchAll(/\$?(\d{1,3}(?:\.\d{1,2})?)/g)) {
            const v = Number(m[1]);
            if (v >= 1.01 && v <= 501.0) prices.push(v);
          }
        }
      }

      if (prices.length >= 4) {
        // Sportsbet Flucs ON: [Open, Fluc1, Fluc2, Win Fixed, Place Fixed, ...]
        openOdds = prices[0];
        winOdds = prices[3];
        placeOdds = prices.length >= 5 ? prices[4] : NaN;
        if (!flucsStr) {
          flucsStr = prices.slice(0, 4).map((v) => v.toFixed(2)).join(" -> ");
        }
      } else if (prices.length === 3) {
        openOdds = prices[0];
        winOdds = prices[1];
        placeOdds = prices[2];
      } else if (prices.length === 2) {
        // Sportsbet Flucs hidden: [Win Fixed, Place Fixed] -> openOdds = liveOdds
        winOdds = prices[0];
        openOdds = prices[0];
        placeOdds = prices[1];
      } else if (prices.length === 1) {
        winOdds = prices[0];
        openOdds = prices[0];
      }

      if (flucsStr && !Number.isFinite(openOdds)) {
        const mOpen = /\$?(\d{1,3}(?:\.\d{1,2})?)/.exec(flucsStr);
        if (mOpen) {
          const ov = Number(mOpen[1]);
          if (ov >= 1.01 && ov <= 501.0) openOdds = ov;
        }
      }
      if (!Number.isFinite(openOdds) && Number.isFinite(winOdds)) openOdds = winOdds;
    }

    const formStats = deriveFormStats(formStr);

    return {
      race_id: effectiveRaceId,
      venue: headerInfo.venue || "",
      race_time: headerInfo.raceTime || "",
      race_name: headerInfo.raceName || "",
      raceName: headerInfo.raceName || "",
      race_class: headerInfo.raceClass || "",
      distance_m: headerInfo.distanceM ?? undefined,
      distance: headerInfo.distanceM ?? undefined,
      track_cond: headerInfo.trackCondition || "",
      trackCondition: headerInfo.trackCondition || "",
      tab_no: tabNo,
      runner: rname,
      barrier: bp,
      weight_kg: weightKg,
      allowance_kg: allowanceKg,
      jockey,
      trainer,
      form: formStr,
      runs_from_spell: formStats.runs_from_spell,
      last_finish: formStats.last_finish,
      speed_map: style || "No Speed Map",
      style: style || "No Speed Map",
      fast_form_badges: fastFormBadges,
      track_rec: trackRec,
      dist_rec: distRec,
      trk_dist_rec: trkDistRec,
      good_rec: goodRec,
      soft_rec: softRec,
      heavy_rec: heavyRec,
      synth_rec: synthRec,
      first_up_rec: firstUpRec,
      second_up_rec: secondUpRec,
      third_up_rec: thirdUpRec,
      jcky_horse_rec: jckyHorseRec,
      sb_rating: sbRating,
      scratched: isScr,
      status,
      win_deduction: winDed,
      place_deduction: placeDed,
      odds: isScr ? NaN : winOdds,
      liveOdds: isScr || !Number.isFinite(winOdds) ? null : winOdds,
      place_odds: isScr ? NaN : placeOdds,
      open_odds: isScr ? NaN : openOdds,
      openOdds: isScr || !Number.isFinite(openOdds) ? null : openOdds,
      flucs: isScr ? "" : flucsStr,
    };
  });
}

/**
 * Merge parsed Sportsbet runners into card for `raceId`.
 * - Matches strictly by normalized horse name (NEVER merges different horses by saddlecloth/tab_no!).
 * - If `replaceRace` is true OR pasted horse names do not match existing runners in `raceId`,
 *   performs a full clean replace wiping all stale names, open_odds, speed_map, tcdw & form tags,
 *   and applies parsed race header metadata (venue, distance, trackCondition, raceName, raceClass).
 */
export function mergeSportsbetIntoCard(cardRows, parsedRows, raceId, replaceRace = false) {
  if (!parsedRows || parsedRows.length === 0) return cardRows.map((r) => ({ ...r }));
  const rid = Number(raceId) || 1;
  const base = cardRows.map((r) => ({ ...r }));
  const raceIndices = [];
  base.forEach((r, idx) => { if (Number(r.race_id) === rid) raceIndices.push(idx); });
  const hasRace = raceIndices.length > 0;

  const byName = new Map();
  raceIndices.forEach((idx) => {
    byName.set(normName(base[idx].runner), idx);
  });

  let nameMatchCount = 0;
  for (const prow of parsedRows) {
    if (byName.has(normName(prow.runner))) nameMatchCount++;
  }

  const hdrVenue = parsedRows.find((p) => String(p.venue || "").trim())?.venue || "";
  const hdrCond = parsedRows.find((p) => String(p.track_cond || p.trackCondition || "").trim())?.track_cond || "";
  const hdrName = parsedRows.find((p) => String(p.race_name || p.raceName || "").trim())?.race_name || "";
  const hdrClass = parsedRows.find((p) => String(p.race_class || "").trim())?.race_class || "";
  const hdrTime = parsedRows.find((p) => String(p.race_time || "").trim())?.race_time || "";
  const detectedDist = parsedRows.find((p) => Number.isFinite(safeNum(p.distance_m)))?.distance_m;

  // Full clean replace whenever requested, race doesn't exist, or pasted horses don't match existing field
  const shouldReplace = replaceRace || !hasRace || nameMatchCount === 0 || nameMatchCount < Math.ceil(parsedRows.length * 0.4);
  if (shouldReplace) {
    const others = base.filter((r) => Number(r.race_id) !== rid);
    const added = parsedRows.map((p) => {
      const distVal = Number.isFinite(safeNum(p.distance_m)) ? Number(p.distance_m) : (Number.isFinite(safeNum(detectedDist)) ? Number(detectedDist) : 1250);
      const condVal = String(p.track_cond || hdrCond || "").trim() || "Good (4)";
      const nameVal = String(p.race_name || hdrName || "").trim() || `Race ${rid}`;
      const styleVal = String(p.style || p.speed_map || "").trim() || "No Speed Map";
      return {
        tcdw: "",
        ...p,
        race_id: rid,
        venue: String(p.venue || hdrVenue || "").trim(),
        race_time: String(p.race_time || hdrTime || "").trim(),
        race_name: nameVal,
        raceName: nameVal,
        race_class: String(p.race_class || hdrClass || "").trim(),
        distance_m: distVal,
        distance: distVal,
        track_cond: condVal,
        trackCondition: condVal,
        speed_map: styleVal,
        style: styleVal,
      };
    });
    return [...others, ...added];
  }

  // Same-race Smart Merge (strictly by horse name — preserves speed_map & tcdw unless newly parsed, updates header/odds cleanly)
  const first = base[raceIndices[0]] || {};
  const mergedDist = Number.isFinite(safeNum(detectedDist)) ? Number(detectedDist) : safeNum(first.distance_m, 1250);
  const mergedCond = hdrCond || first.track_cond || "Good (4)";
  const mergedName = hdrName || first.race_name || `Race ${rid}`;
  const mergedVenue = hdrVenue || first.venue || "";
  const mergedClass = hdrClass || first.race_class || "";
  const mergedTime = hdrTime || first.race_time || "";

  // Update race-level header metadata across existing runners if paste supplied newer header fields
  for (const idx of raceIndices) {
    if (hdrVenue) base[idx].venue = hdrVenue;
    if (hdrCond) { base[idx].track_cond = hdrCond; base[idx].trackCondition = hdrCond; }
    if (hdrName) { base[idx].race_name = hdrName; base[idx].raceName = hdrName; }
    if (hdrClass) base[idx].race_class = hdrClass;
    if (hdrTime) base[idx].race_time = hdrTime;
    if (Number.isFinite(safeNum(detectedDist))) { base[idx].distance_m = Number(detectedDist); base[idx].distance = Number(detectedDist); }
  }

  const templateMeta = {
    venue: mergedVenue,
    race_time: mergedTime,
    race_name: mergedName,
    raceName: mergedName,
    race_class: mergedClass,
    distance_m: mergedDist,
    distance: mergedDist,
    track_cond: mergedCond,
    trackCondition: mergedCond,
    speed_map: "No Speed Map",
    style: "No Speed Map",
    tcdw: "",
  };

  const appended = [];
  for (const prow of parsedRows) {
    const target = byName.get(normName(prow.runner));
    if (target !== undefined) {
      const dst = base[target];
      dst.status = prow.status;
      dst.scratched = isScratchedStatus(prow.status);
      if (isScratchedStatus(prow.status)) {
        dst.odds = NaN;
        dst.liveOdds = null;
        dst.open_odds = NaN;
        dst.openOdds = null;
        dst.place_odds = NaN;
      } else {
        if (Number.isFinite(safeNum(prow.odds))) {
          dst.odds = Number(prow.odds);
          dst.liveOdds = Number(prow.odds);
        }
        if (Number.isFinite(safeNum(prow.open_odds))) {
          dst.open_odds = Number(prow.open_odds);
          dst.openOdds = Number(prow.open_odds);
        }
        if (Number.isFinite(safeNum(prow.place_odds))) {
          dst.place_odds = Number(prow.place_odds);
        }
      }
      for (const k of ["flucs", "jockey", "trainer", "form"]) {
        if (String(prow[k] || "").trim()) dst[k] = prow[k];
      }
      for (const k of ["barrier", "weight_kg", "runs_from_spell", "last_finish", "sb_rating"]) {
        if (Number.isFinite(safeNum(prow[k]))) dst[k] = Number(prow[k]);
      }
      if (safeNum(prow.allowance_kg, 0) > 0) dst.allowance_kg = Number(prow.allowance_kg);
      if (prow.style && prow.style !== "No Speed Map") {
        dst.speed_map = prow.style;
        dst.style = prow.style;
      }
      if (Array.isArray(prow.fast_form_badges) && prow.fast_form_badges.length > 0) {
        dst.fast_form_badges = prow.fast_form_badges;
      }
      for (const rk of [
        "track_rec", "dist_rec", "trk_dist_rec", "good_rec", "soft_rec", "heavy_rec",
        "synth_rec", "first_up_rec", "second_up_rec", "third_up_rec", "jcky_horse_rec",
      ]) {
        if (prow[rk]) dst[rk] = prow[rk];
      }
    } else {
      appended.push({ ...templateMeta, ...prow, race_id: rid });
    }
  }
  return [...base, ...appended];
}
