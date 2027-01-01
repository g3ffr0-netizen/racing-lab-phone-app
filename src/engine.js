// Racing Lab — Pure 0.10x Kelly Analytics, Vig Stripper, Bounded Log-Odds & Sportsbet Parser
// Exact JS port of canterbury_racing_app_v2.py — zero dependencies, 100% offline.

export const ELITE_JOCKEYS = [
  "James McDonald", "Zac Lloyd", "Tim Clark", "Jason Collett",
  "Tyler Schiller", "Kerrin McEvoy", "Tom Sherry", "Rachel King", "Dylan Gibbons",
];

export const ELITE_TRAINERS = [
  "C J WALLER", "G WATERHOUSE & A BOTT", "JOHN O'SHEA & TOM CHARLTON",
  "C MAHER", "ANNABEL & ROB ARCHIBALD", "MICHAEL FREEDMAN",
  "PETER SNOWDEN", "JOSEPH PRIDE", "BJORN BAKER",
];

const DEDUCTION_RE = /\$(\d+(?:\.\d+)?)(?:\s*\/\s*\$(\d+(?:\.\d+)?))?/i;
const RUNNER_HEADER_RE = /^\s*(\d{1,2})\s*[.)]\s+([A-Za-z][A-Za-z0-9'’\-\s()]{1,45}?)(?:\s*\((\d{1,2})\))?\s*$/;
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

/**
 * Bounded log-odds adjustment (strictly clipped to [-0.35, +0.35]) + human-readable factor tags.
 */
export function computeLogOddsSignal(row) {
  let s = 0.0;
  const tags = [];

  const odds = safeNum(row.odds);
  const openOdds = safeNum(row.open_odds);
  if (Number.isFinite(openOdds) && openOdds > 1.0 && Number.isFinite(odds) && odds > 1.0) {
    const flucS = clip(Math.log(openOdds / odds) * 0.30, -0.22, 0.22);
    s += flucS;
    if (flucS >= 0.06) tags.push(`Firmer(${openOdds.toFixed(1)}->${odds.toFixed(1)})`);
    else if (flucS <= -0.06) tags.push(`Drift(${openOdds.toFixed(1)}->${odds.toFixed(1)})`);
  }

  const rfsRaw = safeNum(row.runs_from_spell);
  if (Number.isFinite(rfsRaw) && rfsRaw >= 1) {
    const rfs = Math.round(rfsRaw);
    if (rfs === 2) { s += 0.06; tags.push("2nd-Up"); }
    else if (rfs === 3) { s += 0.06; tags.push("3rd-Up"); }
    else if (rfs >= 4 && rfs <= 6) { s += 0.04; tags.push("PeakFit"); }
    else if (rfs >= 10) { s -= 0.06; tags.push(`LongPrep(${rfs})`); }
    else if (rfs >= 7) { s -= 0.02; tags.push(`LatePrep(${rfs})`); }
  }

  const lastFin = safeNum(row.last_finish);
  if (Number.isFinite(lastFin) && Math.round(lastFin) === 1) {
    s += 0.07;
    tags.push("LastWin");
  }

  const sm = String(row.speed_map || "").trim();
  const dist = safeNum(row.distance_m, 1250.0);
  const barrier = safeNum(row.barrier, 6.0);
  if (dist <= 1250.0 && (sm === "Leader" || sm === "Pace")) {
    s += 0.06;
    tags.push(`Sprint${sm}`);
  } else if (dist <= 1250.0 && sm === "Backmarker" && barrier >= 8.0) {
    s -= 0.05;
    tags.push("WideBack");
  } else if (dist >= 1600.0 && sm === "Leader" && barrier <= 4.0) {
    s += 0.03;
    tags.push("RailLeader");
  }

  const tcdw = String(row.tcdw || "");
  if (tcdw.includes("C") || tcdw.includes("T")) { s += 0.05; tags.push("TrkWin"); }
  if (tcdw.includes("D")) { s += 0.04; tags.push("DistWin"); }

  const joc = String(row.jockey || "");
  const trn = String(row.trainer || "");
  if (ELITE_JOCKEYS.some((j) => joc.includes(j)) && ELITE_TRAINERS.some((t) => trn.includes(t))) {
    s += 0.05;
    tags.push("A1-Combo");
  }

  const allow = safeNum(row.allowance_kg);
  if (Number.isFinite(allow) && allow >= 1.5) {
    const claimBonus = clip(0.02 * allow, 0.03, 0.06);
    s += claimBonus;
    tags.push(`Claim-${allow.toFixed(1)}kg`);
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
      const shifts = [];
      const factorsArr = [];
      for (const i of activeIdx) {
        const res = computeLogOddsSignal(grp[i]);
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

/**
 * Parse copy-pasted Sportsbet Chrome/phone race text into runner objects.
 */
export function parseSportsbetText(rawText, raceId = 1) {
  const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];

  const blocks = [];
  for (const ln of lines) {
    const mCompact = TAB_LINE_RE.exec(ln);
    if (mCompact && !/^(race |barrier |j:|t:)/i.test(ln)) {
      const tabNo = Number(mCompact[1]);
      const rname = mCompact[2].trim().toUpperCase();
      const bp = mCompact[3] ? Number(mCompact[3]) : NaN;
      const rest = [mCompact[4], ...(mCompact[5] ? [mCompact[5]] : [])];
      blocks.push({ tabNo, rname, bp, body: rest });
      continue;
    }
    const mHdr = RUNNER_HEADER_RE.exec(ln);
    if (mHdr) {
      const tabNo = Number(mHdr[1]);
      let rawName = mHdr[2].trim();
      let bp = mHdr[3] ? Number(mHdr[3]) : NaN;
      const mTail = /\((\d{1,2})\)\s*$/.exec(rawName);
      if (mTail && !Number.isFinite(bp)) {
        bp = Number(mTail[1]);
        rawName = rawName.slice(0, mTail.index).trim();
      }
      blocks.push({ tabNo, rname: rawName.toUpperCase(), bp, body: [] });
    } else if (blocks.length > 0) {
      blocks[blocks.length - 1].body.push(ln);
    }
  }

  return blocks.map(({ tabNo, rname, bp, body }) => {
    const joined = body.join(" | ");
    const isScr = /\b(scratched|scr)\b/i.test(joined);
    let status = isScr ? "Scratched" : "Active";
    if (isScr) {
      const mDed = DEDUCTION_RE.exec(joined);
      if (mDed) {
        const dTxt = mDed[2] ? `$${mDed[1]}/$${mDed[2]}` : `$${mDed[1]}`;
        status = `Scratched (${dTxt} ded)`;
      }
    }
    let jockey = "";
    let trainer = "";
    let weightKg = NaN;
    let allowanceKg = 0;
    let formStr = "";
    let flucsStr = "";
    const prices = [];

    for (const bln of body) {
      const low = bln.toLowerCase();
      if (low.startsWith("j:")) { jockey = bln.slice(2).trim(); continue; }
      if (low.startsWith("t:")) { trainer = bln.slice(2).trim().toUpperCase(); continue; }
      if (bln.includes("->")) { flucsStr = bln; continue; }
      const mW = WEIGHT_RE.exec(bln);
      if (mW && !Number.isFinite(weightKg)) weightKg = Number(mW[1]);
      const mC = CLAIM_RE.exec(bln);
      if (mC) allowanceKg = Number(mC[1]);
      if (!Number.isFinite(bp)) {
        const mB = /\b(?:barrier|bp|gate)\s*[:#]?\s*(\d{1,2})\b/i.exec(bln);
        if (mB) bp = Number(mB[1]);
      }
      if (!formStr && !/^(win|place|fixed|fluc|scr)/i.test(bln)) {
        const mF = FORM_RE.exec(bln);
        if (mF && /\d/.test(bln) && !/^\d{1,2}$/.test(bln)) {
          formStr = mF[1];
          continue;
        }
      }
      if (!isScr && !mW && !low.includes("kg") && !low.includes("career") && PRICE_LINE_RE.test(bln)) {
        for (const m of bln.matchAll(PRICE_TOKEN_RE)) {
          const v = Number(m[1]);
          if (v >= 1.01 && v <= 501.0) prices.push(v);
        }
      }
    }

    const winOdds = !isScr && prices.length >= 1 ? prices[0] : NaN;
    const placeOdds = !isScr && prices.length >= 2 ? prices[1] : NaN;
    let openOdds = NaN;
    if (flucsStr) {
      const mOpen = /\$?(\d{1,3}(?:\.\d{1,2})?)/.exec(flucsStr);
      if (mOpen) {
        const ov = Number(mOpen[1]);
        if (ov >= 1.01 && ov <= 501.0) openOdds = ov;
      }
    }
    if (!Number.isFinite(openOdds) && Number.isFinite(winOdds)) openOdds = winOdds;

    return {
      race_id: Number(raceId) || 1,
      tab_no: tabNo,
      runner: rname,
      barrier: bp,
      weight_kg: weightKg,
      allowance_kg: allowanceKg,
      jockey,
      trainer,
      form: formStr,
      status,
      odds: winOdds,
      place_odds: placeOdds,
      open_odds: openOdds,
      flucs: flucsStr,
    };
  });
}

/**
 * Smart merge parsed Sportsbet runners into existing card (preserving speed maps, form, TCDW).
 */
export function mergeSportsbetIntoCard(cardRows, parsedRows, raceId, replaceRace = false) {
  if (!parsedRows || parsedRows.length === 0) return cardRows.map((r) => ({ ...r }));
  const rid = Number(raceId) || 1;
  const base = cardRows.map((r) => ({ ...r }));
  const hasRace = base.some((r) => Number(r.race_id) === rid);

  if (replaceRace || !hasRace) {
    const others = base.filter((r) => Number(r.race_id) !== rid);
    const added = parsedRows.map((p) => ({
      race_time: "",
      race_name: `Race ${rid}`,
      distance_m: 1250,
      track_cond: "Good (4)",
      speed_map: "No Speed Map",
      tcdw: "",
      ...p,
      race_id: rid,
    }));
    return [...others, ...added];
  }

  const raceIndices = [];
  base.forEach((r, idx) => { if (Number(r.race_id) === rid) raceIndices.push(idx); });
  const byName = new Map();
  const byTab = new Map();
  raceIndices.forEach((idx) => {
    byName.set(normName(base[idx].runner), idx);
    const tn = safeNum(base[idx].tab_no);
    if (Number.isFinite(tn)) byTab.set(Math.round(tn), idx);
  });
  const first = base[raceIndices[0]] || {};
  const templateMeta = {
    race_time: first.race_time || "",
    race_name: first.race_name || `Race ${rid}`,
    distance_m: safeNum(first.distance_m, 1250),
    track_cond: first.track_cond || "Good (4)",
    speed_map: "No Speed Map",
    tcdw: "",
  };

  const appended = [];
  for (const prow of parsedRows) {
    let target = byName.get(normName(prow.runner));
    if (target === undefined && Number.isFinite(safeNum(prow.tab_no))) {
      target = byTab.get(Math.round(Number(prow.tab_no)));
    }
    if (target !== undefined) {
      const dst = base[target];
      dst.status = prow.status;
      if (isScratchedStatus(prow.status)) dst.odds = NaN;
      else if (Number.isFinite(safeNum(prow.odds))) dst.odds = Number(prow.odds);
      if (Number.isFinite(safeNum(prow.place_odds))) dst.place_odds = Number(prow.place_odds);
      for (const k of ["flucs", "jockey", "trainer", "form"]) {
        if (String(prow[k] || "").trim()) dst[k] = prow[k];
      }
      for (const k of ["barrier", "weight_kg"]) {
        if (Number.isFinite(safeNum(prow[k]))) dst[k] = Number(prow[k]);
      }
      if (safeNum(prow.allowance_kg, 0) > 0) dst.allowance_kg = Number(prow.allowance_kg);
    } else {
      appended.push({ ...templateMeta, ...prow, race_id: rid });
    }
  }
  return [...base, ...appended];
}
