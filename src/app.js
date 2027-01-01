import {
  parseCsv,
  toCsv,
  runRacingModel,
  parseSportsbetText,
  mergeSportsbetIntoCard,
  detectRaceHeaderFromPaste,
  setRatingsLookup,
  isScratchedStatus,
  safeNum,
} from "./engine.js";
import { DEFAULT_CARD_CSV } from "./demo-card.js";
import {
  syncFeeds,
  loadCachedFeeds,
  mergeDailyCardsSafely,
  formatSyncTime,
} from "./sync.js";

const CARD_KEY = "racing_lab_card_v1";
const CFG_KEY = "racing_lab_cfg_v1";
const LEDGER_KEY = "racing_lab_ledger_v1";

const DEFAULT_CFG = { bankroll: 1000, kellyFrac: 0.10, minEvPct: 3.0, maxStakePct: 2.0 };

function loadCard() {
  try {
    const raw = localStorage.getItem(CARD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {}
  return parseCsv(DEFAULT_CARD_CSV);
}

function loadCfg() {
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (raw) return { ...DEFAULT_CFG, ...JSON.parse(raw) };
  } catch {}
  return { ...DEFAULT_CFG };
}

function loadLedger() {
  try {
    const raw = localStorage.getItem(LEDGER_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

let rawCard = loadCard();
let cfg = loadCfg();
let ledger = loadLedger();
let activeFilter = "TOP_VALUE";
let activeTab = "card";
let oddsBackup = {};
let latestDailyCardsFeed = null;
const manualPastedRaceIds = new Set();

const el = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function saveCard() {
  try { localStorage.setItem(CARD_KEY, JSON.stringify(rawCard)); } catch {}
}
function saveCfg() {
  try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch {}
}
function saveLedger() {
  try { localStorage.setItem(LEDGER_KEY, JSON.stringify(ledger)); } catch {}
}

function updateSyncPill(status, updatedAt) {
  const pill = el("syncStatusPill");
  if (!pill) return;
  pill.classList.remove("online", "offline");
  if (status === "synced") {
    const hm = formatSyncTime(updatedAt);
    pill.classList.add("online");
    pill.textContent = hm ? `🟢 Synced (${hm})` : "🟢 Synced";
  } else if (status === "offline") {
    pill.classList.add("offline");
    pill.textContent = "🟠 Offline (cached)";
  } else {
    pill.textContent = "⏳ Syncing…";
  }
}

async function runFeedSync({ userInitiated = false, forceLoadCards = false } = {}) {
  const btn = el("syncFeedBtn");
  if (btn) btn.disabled = true;
  if (userInitiated) updateSyncPill("syncing");
  try {
    const res = await syncFeeds();
    if (res.ratings) setRatingsLookup(res.ratings);
    if (res.dailyCards) latestDailyCardsFeed = res.dailyCards;
    updateSyncPill(res.status, res.updatedAt || res.syncedAt);

    let cardMsg = "";
    if (res.dailyCards && Array.isArray(res.dailyCards.races) && res.dailyCards.races.length > 0) {
      const merged = mergeDailyCardsSafely(rawCard, res.dailyCards, manualPastedRaceIds, forceLoadCards);
      if (merged.loadedRaces.length > 0) {
        rawCard = merged.card;
        oddsBackup = {};
        saveCard();
        if (forceLoadCards) {
          manualPastedRaceIds.clear();
          activeFilter = `R${merged.loadedRaces[0]}`;
          setTab("card");
        }
        cardMsg = ` · loaded ${merged.loadedRaces.length} race(s)`;
      }
    }

    renderCardView();
    if (userInitiated) {
      if (res.online) {
        showToast(`🟢 Feed synced${cardMsg || " (ratings up to date)"}!`);
      } else {
        showToast("🟠 Offline — using cached ratings & local card.");
      }
    }
  } catch {
    updateSyncPill("offline");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function showToast(msg) {
  const t = el("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(showToast._tid);
  showToast._tid = setTimeout(() => t.classList.remove("show"), 3200);
}

function setTab(tab) {
  activeTab = tab;
  el("tabCardBtn").classList.toggle("active", tab === "card");
  el("tabPasteBtn").classList.toggle("active", tab === "paste");
  el("tabLedgerBtn").classList.toggle("active", tab === "ledger");
  el("viewCard").style.display = tab === "card" ? "block" : "none";
  el("viewPaste").style.display = tab === "paste" ? "block" : "none";
  el("viewLedger").style.display = tab === "ledger" ? "block" : "none";
  if (tab === "paste" && activeFilter.startsWith("R")) {
    const activeRid = Number(activeFilter.slice(1));
    if (activeRid >= 1 && activeRid <= 15) el("pasteRaceId").value = String(activeRid);
  }
}

function syncControls() {
  el("bankrollInput").value = String(cfg.bankroll);
  el("kellySlider").value = String(cfg.kellyFrac);
  el("kellyVal").textContent = `${cfg.kellyFrac.toFixed(2)}×`;
  el("minEvSlider").value = String(cfg.minEvPct);
  el("minEvVal").textContent = `${cfg.minEvPct.toFixed(1)}%`;
  el("maxCapSlider").value = String(cfg.maxStakePct);
  el("maxCapVal").textContent = `${cfg.maxStakePct.toFixed(1)}%`;
}

function renderCardView() {
  const scored = runRacingModel(rawCard, cfg);

  // KPIs
  const raceOvs = new Map();
  scored.forEach((r) => {
    if (Number.isFinite(r.race_overround_pct) && !raceOvs.has(r.race_id)) {
      raceOvs.set(r.race_id, r.race_overround_pct);
    }
  });
  const ovVals = [...raceOvs.values()];
  const avgOv = ovVals.length ? ovVals.reduce((a, b) => a + b, 0) / ovVals.length : NaN;
  const valCnt = scored.filter((r) => Number.isFinite(r.fair_book_edge_pct) && r.fair_book_edge_pct >= 6.0).length;
  const liveRows = scored.filter((r) => r.kelly_stake > 0);
  const liveOutlay = liveRows.reduce((a, r) => a + r.kelly_stake, 0);
  const targOutlay = scored.reduce((a, r) => a + (r.target_kelly_stake || 0), 0);

  el("kpiOverround").textContent = Number.isFinite(avgOv) ? `${avgOv.toFixed(1)}%` : "N/A";
  el("kpiFairVal").textContent = String(valCnt);
  el("kpiLiveEv").textContent = `${liveRows.length} ($${liveOutlay.toFixed(2)})`;
  el("kpiTargOutlay").textContent = `$${targOutlay.toFixed(2)}`;

  // Filter pills
  const raceIds = [...new Set(scored.map((r) => r.race_id))].sort((a, b) => a - b);
  el("quickFilterStrip").querySelectorAll(".filter-pill").forEach((b) => {
    b.classList.toggle("active", b.dataset.filter === activeFilter);
  });
  const rStrip = el("raceFilterStrip");
  rStrip.innerHTML = raceIds
    .map((rid) => {
      const sample = scored.find((r) => r.race_id === rid);
      const t = sample?.race_time ? ` ${sample.race_time}` : "";
      const active = activeFilter === `R${rid}` ? " active" : "";
      return `<button class="filter-pill${active}" data-filter="R${rid}" type="button">R${rid}${esc(t)}</button>`;
    })
    .join("");
  rStrip.querySelectorAll(".filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      activeFilter = b.dataset.filter;
      if (activeFilter.startsWith("R")) {
        const rid = Number(activeFilter.slice(1));
        if (rid >= 1 && rid <= 15) el("pasteRaceId").value = String(rid);
      }
      renderCardView();
    });
  });

  // Filtered view
  let view = scored;
  const metaBanner = el("raceMetaBanner");
  if (activeFilter === "TOP_VALUE") {
    view = scored.filter((r) => Number.isFinite(r.fair_book_edge_pct) && r.fair_book_edge_pct >= 6.0);
    view.sort((a, b) => b.fair_book_edge_pct - a.fair_book_edge_pct);
    metaBanner.style.display = "block";
    metaBanner.textContent = `🔥 Showing ${view.length} Fair-Book Value runner(s) rated ≥ +6.0% above vig-stripped market.`;
  } else if (activeFilter === "LIVE_EV") {
    view = scored.filter((r) => r.kelly_stake > 0);
    view.sort((a, b) => b.ev_pct - a.ev_pct);
    metaBanner.style.display = "block";
    metaBanner.textContent = view.length
      ? `💰 ${view.length} Live Fixed +EV play(s) beating ${cfg.minEvPct.toFixed(1)}% min edge ($${liveOutlay.toFixed(2)} total 0.10× outlay).`
      : `No runners currently exceed +${cfg.minEvPct.toFixed(1)}% Live Fixed EV (check 🔥 Top Value for Target Min +EV prices!).`;
  } else if (activeFilter.startsWith("R")) {
    const rid = Number(activeFilter.slice(1));
    view = scored.filter((r) => r.race_id === rid);
    const first = view[0];
    metaBanner.style.display = first ? "block" : "none";
    if (first) {
      const ov = Number.isFinite(first.race_overround_pct) ? `Book ${first.race_overround_pct}%` : "";
      const venueTxt = first.venue ? `${first.venue}` : "";
      const clsTxt = first.race_class && !(first.race_name || "").toLowerCase().includes(first.race_class.toLowerCase())
        ? `(${first.race_class})`
        : "";
      const raceTitle = [first.race_name || `Race ${rid}`, clsTxt].filter(Boolean).join(" ");
      const parts = [
        venueTxt,
        `R${rid}${first.race_time ? ` ${first.race_time}` : ""}`,
        raceTitle,
        first.distance_m ? `${first.distance_m}m` : "",
        first.track_cond || "",
        ov,
      ].filter(Boolean);
      metaBanner.textContent = parts.join(" · ");
    }
  } else {
    metaBanner.style.display = "none";
  }

  const list = el("runnerList");
  if (view.length === 0) {
    list.innerHTML = `<div class="card hint" style="text-align:center;">No runners match this filter. Try <strong>📋 All Races</strong> or lower Min +EV%!</div>`;
    return;
  }

  list.innerHTML = view
    .map((r) => {
      const scr = isScratchedStatus(r.status);
      const isLive = r.kelly_stake > 0;
      const isVal = Number.isFinite(r.fair_book_edge_pct) && r.fair_book_edge_pct >= 6.0;
      const cls = scr ? "scratched" : isLive ? "live-ev value-hit" : isVal ? "value-hit" : "";
      const badge = scr
        ? `<span class="edge-badge scr">${esc(r.status)}</span>`
        : isLive
        ? `<span class="edge-badge gold">LIVE +${r.ev_pct.toFixed(1)}% EV</span>`
        : isVal
        ? `<span class="edge-badge pos">FB +${r.fair_book_edge_pct.toFixed(1)}%</span>`
        : `<span class="edge-badge neg">FB ${Number.isFinite(r.fair_book_edge_pct) ? `${r.fair_book_edge_pct >= 0 ? "+" : ""}${r.fair_book_edge_pct.toFixed(1)}%` : "–"}</span>`;

      const ftags = r.factors
        ? r.factors.split(",").map((f) => f.trim()).filter(Boolean).map((f) => `<span class="ftag">${esc(f)}</span>`).join("")
        : "";

      const stakeTxt = r.kelly_stake > 0
        ? `$${r.kelly_stake.toFixed(2)} (Live)`
        : r.target_kelly_stake > 0
        ? `$${r.target_kelly_stake.toFixed(2)} (Targ)`
        : "$0";

      return `
        <div class="runner-card ${cls}">
          <div class="r-head">
            <div>
              <div class="r-title">R${r.race_id} #${Number.isFinite(r.tab_no) ? r.tab_no : "?"} ${esc(r.runner)}</div>
              <div class="r-sub">BP ${Number.isFinite(r.barrier) ? r.barrier : "–"} · ${Number.isFinite(r.weight_kg) ? `${r.weight_kg}kg` : ""} · ${esc(r.jockey || "TBA")} · ${esc(r.style || r.speed_map || "No Speed Map")}${Number.isFinite(safeNum(r.sb_rating)) ? ` · SB ${Math.round(safeNum(r.sb_rating))}` : ""}</div>
            </div>
            ${badge}
          </div>
          ${scr ? "" : `
          <div class="r-metrics">
            <div class="rm"><span>Live / Open</span><strong>$${Number.isFinite(r.odds) ? r.odds.toFixed(2) : "–"}${Number.isFinite(r.open_odds) ? ` / ${r.open_odds.toFixed(1)}` : ""}</strong></div>
            <div class="rm"><span>Fair / Min+EV</span><strong>$${Number.isFinite(r.fair_odds) ? r.fair_odds.toFixed(2) : "–"} / $${Number.isFinite(r.min_ev_odds) ? r.min_ev_odds.toFixed(2) : "–"}</strong></div>
            <div class="rm"><span>Model %</span><strong>${Number.isFinite(r.model_prob) ? `${(r.model_prob * 100).toFixed(1)}%` : "–"}</strong></div>
            <div class="rm"><span>Kelly Stake</span><strong>${stakeTxt}</strong></div>
          </div>`}
          ${ftags ? `<div class="r-factors">${ftags}</div>` : ""}
          <div class="r-actions">
            <input class="odds-edit" type="number" min="1.01" max="501" step="0.1" value="${Number.isFinite(r.odds) ? r.odds : ""}" placeholder="Odds" data-odds-idx="${r._rowIdx}" aria-label="Live odds" />
            <button class="pill-btn" data-apply-idx="${r._rowIdx}" type="button">Set Odds</button>
            <button class="pill-btn ${scr ? "good" : "danger"}" data-scr-idx="${r._rowIdx}" type="button">${scr ? "↩ Unscratch" : "✕ SCR"}</button>
            ${scr ? "" : `<button class="pill-btn good" data-bet-idx="${r._rowIdx}" style="margin-left:auto;" type="button">+ Log Bet</button>`}
          </div>
        </div>
      `;
    })
    .join("");

  // Wire inline actions
  list.querySelectorAll("[data-apply-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.applyIdx);
      const inp = list.querySelector(`[data-odds-idx="${idx}"]`);
      const val = safeNum(inp?.value);
      if (!Number.isFinite(val) || val < 1.01) { showToast("Enter valid decimal odds (>= 1.01)"); return; }
      rawCard[idx].odds = val;
      if (isScratchedStatus(rawCard[idx].status)) rawCard[idx].status = "Active";
      saveCard();
      renderCardView();
      showToast(`Updated ${rawCard[idx].runner} → $${val.toFixed(2)}`);
    });
  });

  list.querySelectorAll("[data-scr-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.scrIdx);
      const row = rawCard[idx];
      if (isScratchedStatus(row.status)) {
        row.status = "Active";
        row.scratched = false;
        if (!Number.isFinite(safeNum(row.odds)) && Number.isFinite(oddsBackup[idx])) {
          row.odds = oddsBackup[idx];
          row.liveOdds = oddsBackup[idx];
        }
        delete oddsBackup[idx];
        showToast(`Restored ${row.runner} to Active`);
      } else {
        oddsBackup[idx] = safeNum(row.odds);
        row.status = "Scratched";
        row.scratched = true;
        row.liveOdds = null;
        showToast(`Scratched ${row.runner} — race overround & fair odds recalculated!`);
      }
      saveCard();
      renderCardView();
    });
  });

  list.querySelectorAll("[data-bet-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.betIdx);
      const row = scored.find((r) => r._rowIdx === idx);
      if (!row) return;
      const defaultStake = row.kelly_stake > 0 ? row.kelly_stake : (row.target_kelly_stake > 0 ? row.target_kelly_stake : 10);
      const stakeStr = prompt(`Stake ($) for R${row.race_id} ${row.runner} @ $${row.odds.toFixed(2)}:`, String(defaultStake));
      if (stakeStr === null) return;
      const stake = Math.max(0.5, Number(stakeStr) || defaultStake);
      ledger.unshift({
        id: "bet_" + Date.now(),
        race_id: row.race_id,
        runner: row.runner,
        odds: row.odds,
        stake,
        status: "pending", // pending | won | lost
        ts: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      });
      saveLedger();
      renderLedger();
      showToast(`📒 Logged $${stake.toFixed(2)} on ${row.runner} @ $${row.odds.toFixed(2)}!`);
    });
  });
}

function renderLedger() {
  el("ledgerCount").textContent = String(ledger.length);
  let staked = 0;
  let pnl = 0;
  let w = 0, l = 0, p = 0;
  ledger.forEach((b) => {
    staked += b.stake;
    if (b.status === "won") { w++; pnl += b.stake * (b.odds - 1); }
    else if (b.status === "lost") { l++; pnl -= b.stake; }
    else { p++; }
  });
  const settledStake = ledger.filter((b) => b.status !== "pending").reduce((a, b) => a + b.stake, 0);
  const roi = settledStake > 0 ? (pnl / settledStake) * 100 : 0;

  el("ledStaked").textContent = `$${staked.toFixed(2)}`;
  el("ledPnl").textContent = `${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}`;
  el("ledPnl").className = pnl >= 0 ? "pos" : "";
  el("ledRoi").textContent = `${roi >= 0 ? "+" : ""}${roi.toFixed(1)}%`;
  el("ledRecord").textContent = `${w}-${l}-${p}`;

  const list = el("ledgerList");
  if (!ledger.length) {
    list.innerHTML = `<div class="hint" style="text-align:center;padding:12px 0;">No bets logged yet — tap <strong>+ Log Bet</strong> on any runner on the Race Card!</div>`;
    return;
  }
  list.innerHTML = ledger
    .map((b) => {
      const badge = b.status === "won"
        ? `<span class="edge-badge pos">WON +$${(b.stake * (b.odds - 1)).toFixed(2)}</span>`
        : b.status === "lost"
        ? `<span class="edge-badge scr">LOST -$${b.stake.toFixed(2)}</span>`
        : `<span class="edge-badge gold">PENDING</span>`;
      return `
        <div class="runner-card">
          <div class="r-head">
            <div>
              <div class="r-title">R${b.race_id} ${esc(b.runner)}</div>
              <div class="r-sub">$${b.stake.toFixed(2)} @ $${Number(b.odds).toFixed(2)} · Logged ${esc(b.ts || "")}</div>
            </div>
            ${badge}
          </div>
          <div class="r-actions">
            <button class="pill-btn good" data-led-st="won" data-led-id="${b.id}" type="button">✅ Won</button>
            <button class="pill-btn danger" data-led-st="lost" data-led-id="${b.id}" type="button">❌ Lost</button>
            <button class="pill-btn" data-led-st="pending" data-led-id="${b.id}" type="button">⏳ Open</button>
            <button class="pill-btn danger" data-led-del="${b.id}" style="margin-left:auto;" type="button">🗑️</button>
          </div>
        </div>
      `;
    })
    .join("");

  list.querySelectorAll("[data-led-st]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const b = ledger.find((x) => x.id === btn.dataset.ledId);
      if (b) b.status = btn.dataset.ledSt;
      saveLedger();
      renderLedger();
    });
  });
  list.querySelectorAll("[data-led-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      ledger = ledger.filter((x) => x.id !== btn.dataset.ledDel);
      saveLedger();
      renderLedger();
    });
  });
}

function bindEvents() {
  el("tabCardBtn").addEventListener("click", () => setTab("card"));
  el("tabPasteBtn").addEventListener("click", () => setTab("paste"));
  el("tabLedgerBtn").addEventListener("click", () => setTab("ledger"));

  el("syncFeedBtn").addEventListener("click", () => runFeedSync({ userInitiated: true, forceLoadCards: false }));
  el("loadDailyCardsBtn").addEventListener("click", async () => {
    await runFeedSync({ userInitiated: false, forceLoadCards: true });
    if (!latestDailyCardsFeed || !Array.isArray(latestDailyCardsFeed.races) || latestDailyCardsFeed.races.length === 0) {
      showToast("ℹ️ Daily cards feed is currently empty — push races to data/daily_cards.json or paste from Sportsbet.");
    } else {
      showToast(`📥 Loaded daily cards${latestDailyCardsFeed.meeting ? ` (${latestDailyCardsFeed.meeting})` : ""}!`);
    }
  });

  el("toggleGuideBtn").addEventListener("click", () => {
    const g = el("guideCard");
    g.style.display = g.style.display === "none" ? "block" : "none";
  });
  el("closeGuideBtn").addEventListener("click", () => { el("guideCard").style.display = "none"; });

  el("toggleControlsBtn").addEventListener("click", () => {
    const body = el("controlsBody");
    const open = body.style.display === "none";
    body.style.display = open ? "block" : "none";
    el("toggleControlsBtn").textContent = open ? "Hide" : "Show";
  });

  el("quickFilterStrip").querySelectorAll(".filter-pill").forEach((b) => {
    b.addEventListener("click", () => {
      activeFilter = b.dataset.filter;
      renderCardView();
    });
  });

  // Live staking sliders
  el("bankrollInput").addEventListener("input", (e) => {
    cfg.bankroll = Math.max(10, Number(e.target.value) || 1000);
    saveCfg();
    renderCardView();
  });
  el("kellySlider").addEventListener("input", (e) => {
    cfg.kellyFrac = Number(e.target.value);
    el("kellyVal").textContent = `${cfg.kellyFrac.toFixed(2)}×`;
    saveCfg();
    renderCardView();
  });
  el("minEvSlider").addEventListener("input", (e) => {
    cfg.minEvPct = Number(e.target.value);
    el("minEvVal").textContent = `${cfg.minEvPct.toFixed(1)}%`;
    saveCfg();
    renderCardView();
  });
  el("maxCapSlider").addEventListener("input", (e) => {
    cfg.maxStakePct = Number(e.target.value);
    el("maxCapVal").textContent = `${cfg.maxStakePct.toFixed(1)}%`;
    saveCfg();
    renderCardView();
  });

  // Sportsbet Paste Parser (auto-detects R\d+ from pasted header, defaults to active race, auto-switches after parse)
  el("pasteRawInput").addEventListener("input", () => {
    const hdr = detectRaceHeaderFromPaste(el("pasteRawInput").value);
    if (hdr.raceId) el("pasteRaceId").value = String(hdr.raceId);
  });

  el("parsePasteBtn").addEventListener("click", () => {
    const rawTxt = el("pasteRawInput").value;
    const hdr = detectRaceHeaderFromPaste(rawTxt);
    const rid = hdr.raceId || Math.max(1, Number(el("pasteRaceId").value) || 1);
    el("pasteRaceId").value = String(rid);
    const replace = el("pasteReplaceChk").checked;
    const parsed = parseSportsbetText(rawTxt, rid);
    if (!parsed.length) {
      showToast("No runners detected — paste Sportsbet list like '3. Pleasure Artist (8) W: 61.0kg ... 10.00 9.50 9.00 8.50 2.20 TO'");
      return;
    }
    rawCard = mergeSportsbetIntoCard(rawCard, parsed, rid, replace);
    manualPastedRaceIds.add(rid);
    oddsBackup = {};
    saveCard();
    activeFilter = `R${rid}`;
    setTab("card");
    renderCardView();
    const nScr = parsed.filter((r) => isScratchedStatus(r.status)).length;
    const hdrBits = [hdr.distanceM ? `${hdr.distanceM}m` : "", hdr.trackCondition || ""].filter(Boolean).join(" · ");
    const hdrLabel = `${hdr.venue ? `${hdr.venue} ` : ""}R${rid}${hdrBits ? ` (${hdrBits})` : ""}`;
    showToast(`✅ ${hdrLabel}: parsed ${parsed.length} runners (${parsed.length - nScr} active, ${nScr} SCR) — recalculated!`);
  });
  el("clearPasteBtn").addEventListener("click", () => { el("pasteRawInput").value = ""; });

  // CSV upload / export / reset
  el("csvUploadInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const txt = await file.text();
    const parsed = parseCsv(txt);
    if (!parsed.length) { showToast("CSV was empty or invalid!"); return; }
    rawCard = parsed;
    oddsBackup = {};
    saveCard();
    activeFilter = "TOP_VALUE";
    setTab("card");
    renderCardView();
    showToast(`📂 Loaded ${parsed.length} runners from ${file.name}!`);
    e.target.value = "";
  });

  el("exportScoredCsvBtn").addEventListener("click", () => {
    const scored = runRacingModel(rawCard, cfg);
    const csv = toCsv(scored);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "racing_lab_scored_card.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("💾 Exported scored CSV!");
  });

  el("resetDemoBtn").addEventListener("click", () => {
    rawCard = parseCsv(DEFAULT_CARD_CSV);
    oddsBackup = {};
    saveCard();
    activeFilter = "TOP_VALUE";
    setTab("card");
    renderCardView();
    showToast("🔄 Reset to default 8-race Canterbury demo card!");
  });

  el("clearLedgerBtn").addEventListener("click", () => {
    if (!ledger.length || !confirm("Clear all logged bets?")) return;
    ledger = [];
    saveLedger();
    renderLedger();
    showToast("Bet ledger cleared!");
  });

  // Feedback
  let fbRate = "🔥 Mint!";
  document.querySelectorAll(".fb-rate").forEach((b) => {
    b.addEventListener("click", () => {
      fbRate = b.dataset.rate;
      document.querySelectorAll(".fb-rate").forEach((x) => {
        x.style.borderColor = x === b ? "#f59e0b" : "";
        x.style.color = x === b ? "#fde68a" : "";
      });
    });
  });
  const mkFb = () => `🏇 Racing Lab Feedback\nRating: ${fbRate}\nNotes: ${(el("fbNoteInput").value || "").trim() || "(None)"}`;
  el("btnShareFeedback").addEventListener("click", async () => {
    const text = mkFb();
    try { if (navigator.share) { await navigator.share({ title: "Racing Lab Feedback", text }); showToast("✅ Shared!"); return; } } catch {}
    try { await navigator.clipboard.writeText(text); showToast("📋 Feedback copied!"); } catch {}
  });
  el("btnCopyFeedback").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(mkFb()); showToast("📋 Feedback copied!"); } catch {}
  });
}

// Immediately hydrate any cached offline ratings before initial render, then network-first sync
const cachedOnBoot = loadCachedFeeds();
if (cachedOnBoot.ratings) setRatingsLookup(cachedOnBoot.ratings);
if (cachedOnBoot.dailyCards) latestDailyCardsFeed = cachedOnBoot.dailyCards;

syncControls();
bindEvents();
renderCardView();
renderLedger();
runFeedSync({ userInitiated: false, forceLoadCards: false });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
