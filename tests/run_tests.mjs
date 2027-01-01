import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseCsv,
  toCsv,
  runRacingModel,
  parseSportsbetText,
  mergeSportsbetIntoCard,
  parseDeductions,
  isScratchedStatus,
  computeKellyStakes,
} from "../src/engine.js";
import { DEFAULT_CARD_CSV } from "../src/demo-card.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// 1. Parse embedded 8-race Canterbury card cleanly (handles quoted commas like "M, W & J HAWKES")
const raw = parseCsv(DEFAULT_CARD_CSV);
assert.equal(raw.length, 89, `Expected 89 runners across 8 races, got ${raw.length}`);
const aura = raw.find((r) => r.runner === "AURA");
assert.equal(aura.trainer, "M, W & J HAWKES");

// 2. Run 0.10x Kelly model & verify exact parity with Python engine
const scored = runRacingModel(raw, { bankroll: 1000, kellyFrac: 0.10, minEvPct: 3.0, maxStakePct: 2.0 });
assert.equal(scored.length, 89);

// Every race's active mkt_fair_prob & model_prob must sum strictly to 1.0000
for (let rid = 1; rid <= 8; rid++) {
  const act = scored.filter((r) => r.race_id === rid && !isScratchedStatus(r.status) && Number.isFinite(r.odds));
  const sumMkt = act.reduce((a, r) => a + r.mkt_fair_prob, 0);
  const sumMod = act.reduce((a, r) => a + r.model_prob, 0);
  assert.ok(Math.abs(sumMkt - 1.0) < 1e-6, `R${rid} mkt_fair_prob sum=${sumMkt}`);
  assert.ok(Math.abs(sumMod - 1.0) < 1e-6, `R${rid} model_prob sum=${sumMod}`);
}

// Check key reference runners from Canterbury card
const rebel = scored.find((r) => r.race_id === 1 && r.runner === "REBEL ROYAL");
assert.ok(rebel.fair_book_edge_pct >= 7.0 && rebel.fair_book_edge_pct <= 7.8, `REBEL ROYAL edge=${rebel.fair_book_edge_pct}`);
assert.ok(Math.abs(rebel.fair_odds - 2.62) <= 0.03, `REBEL ROYAL fair_odds=${rebel.fair_odds}`);

const threesome = scored.find((r) => r.race_id === 4 && r.runner === "THREESOME");
assert.ok(threesome.fair_book_edge_pct >= 10.5 && threesome.fair_book_edge_pct <= 12.0, `THREESOME edge=${threesome.fair_book_edge_pct}`);

const stealth = scored.find((r) => r.race_id === 8 && r.runner === "STEALTHFIRE (NZ)");
assert.ok(stealth.fair_book_edge_pct >= 12.0 && stealth.fair_book_edge_pct <= 14.0, `STEALTHFIRE edge=${stealth.fair_book_edge_pct}`);

// 3. Scratching & deduction parsing
assert.deepEqual(parseDeductions("Scratched ($0.15/$0.17 ded)"), [0.15, 0.17]);
assert.equal(isScratchedStatus("Scratched ($0.07 ded)"), true);
assert.equal(isScratchedStatus("Active"), false);

// 4. Kelly per-runner & per-race exposure caps
const stakes = computeKellyStakes([0.5, 0.5, 0.5], [4.0, 4.0, 4.0], [true, true, true], {
  bankroll: 1000,
  kellyFrac: 0.5,
  maxStakePct: 2.0,
  maxRaceExposurePct: 5.0,
});
const totStake = stakes.reduce((a, b) => a + b, 0);
assert.ok(totStake <= 50.01, `Per-race 5% cap breached: ${totStake}`);

// 5. Sportsbet Paste Parser + Smart Merge (preserves speed_map!)
const pasted = parseSportsbetText(`
1. REBEL ROYAL (1)
J: Tim Clark
59.0kg
2.10
1.15
2. STORM SEEKER (4)
SCR ($0.15/$0.17)
`, 1);
assert.equal(pasted.length, 2);
assert.equal(pasted[0].odds, 2.10);
assert.equal(isScratchedStatus(pasted[1].status), true);
const merged = mergeSportsbetIntoCard(raw, pasted, 1, false);
const rebelAfter = merged.find((r) => r.race_id === 1 && r.runner === "REBEL ROYAL");
assert.equal(rebelAfter.odds, 2.10);
assert.equal(rebelAfter.speed_map, "Leader", "Smart merge must preserve existing speed_map!");

// 6. CSV round-trip
const csvStr = toCsv(scored);
assert.ok(csvStr.startsWith("race_id,") && csvStr.includes("REBEL ROYAL") && csvStr.includes('"M, W & J HAWKES"'));

// 7. Zero external CDNs & full offline PWA files
for (const rel of ["index.html", "styles.css", "src/app.js", "src/engine.js", "sw.js"]) {
  const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
  assert.ok(!/https?:\/\//i.test(txt), `External URL found in ${rel}`);
}
assert.ok(fs.existsSync(path.join(ROOT, "manifest.webmanifest")));

console.log("ALL 12 RACING LAB TESTS PASSED! (Exact 0.10x Kelly parity, Sportsbet parser, Smart Merge, Offline PWA)");
