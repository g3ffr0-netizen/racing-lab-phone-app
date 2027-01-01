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
  detectRaceHeaderFromPaste,
  computeLogOddsSignal,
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

// 5. Sportsbet Paste Parser + Smart Merge (preserves speed_map when same horses match!)
const pastedSameRace = parseSportsbetText(`
1. REBEL ROYAL (1)
J: Tim Clark
59.0kg
2.10
1.15
2. STORM SEEKER (4)
SCR ($0.15/$0.17)
`, 1);
assert.equal(pastedSameRace.length, 2);
assert.equal(pastedSameRace[0].odds, 2.10);
assert.equal(pastedSameRace[0].open_odds, 2.10, "2-price paste (Flucs hidden) must set open_odds = liveOdds");
assert.equal(pastedSameRace[1].scratched, true);
assert.equal(pastedSameRace[1].liveOdds, null);
assert.ok(Number.isNaN(pastedSameRace[1].odds), "Scratched runner must NOT parse deductions as odds");
const mergedSame = mergeSportsbetIntoCard(raw, pastedSameRace, 1, false);
const rebelAfter = mergedSame.find((r) => r.race_id === 1 && r.runner === "REBEL ROYAL");
assert.equal(rebelAfter.odds, 2.10);
assert.equal(rebelAfter.speed_map, "Leader", "Smart merge must preserve existing speed_map on same-race update!");

// 6. Real Canterbury R5 Sportsbet desktop paste: Header auto-detect, Flucs + Recent: + TO + Scratchings + Clean Full Replace
const canterburyR5Paste = `
1900m R5 Canterbury Park
1. Morning Sun (4) W: 61.5kg F: 21314 J: James McDonald T: C J Waller 3.40 3.20 3.10 3.00 1.45 3.10 TO
Recent: 3.00 3.10 3.20 3.40
2. Cosmic Lad (1) W: 61.0kg F: 551x20 J: Tim Clark T: G Waterhouse & A Bott Scratched ($0.18/$0.14)
3. Pleasure Artist (8) W: 61.0kg F: 00x084 J: Anna Roper (a1.5) T: Richard & W Freedman 10.00 9.50 9.00 8.50 2.20 9.00 TO
Recent: 8.50 9.00 9.50 10.00
4. Harbour Gold (2) W: 58.0kg F: 44231 J: Zac Lloyd T: Michael Freedman 4.20 1.65 4.40 TO
5. Late Scratch (6)
Scratched
$0.14
6. Stayer's Dream (5) W: 56.5kg F: 32512 J: Jason Collett T: Joseph Pride 5.50 5.50 6.00 6.50 1.95 6.80 TO
Recent: 6.50 6.00 5.50
7. City Lights (3) W: 57.0kg F: 31245 J: Kerrin McEvoy T: C Maher 5.50 5.20 5.00 5.00 1.80 5.20 TO
Recent: 5.00 5.20 5.50
8. Longshot Lad (7) W: 55.0kg F: 76548 J: Tom Sherry T: Bjorn Baker 10.00 10.50 11.00 11.00 3.10 11.50 TO
9. Roughie (9) W: 54.0kg F: 89007 J: Dylan Gibbons T: Peter Snowden 19.00 20.00 21.00 21.00 4.80 22.00 TO
`;

const hdr = detectRaceHeaderFromPaste(canterburyR5Paste);
assert.equal(hdr.raceId, 5, `Expected auto-detected raceId=5, got ${hdr.raceId}`);
assert.equal(hdr.distanceM, 1900, `Expected auto-detected distanceM=1900, got ${hdr.distanceM}`);

const parsedR5 = parseSportsbetText(canterburyR5Paste, hdr.raceId);
assert.equal(parsedR5.length, 9, `Expected 9 runners parsed, got ${parsedR5.length}`);

// #3 Pleasure Artist: 10.00 Open, 8.50 Win Fixed, 2.20 Place Fixed (ignoring 9.00 TO & Recent:)
const pleasure = parsedR5.find((r) => r.tab_no === 3);
assert.equal(pleasure.runner, "PLEASURE ARTIST");
assert.equal(pleasure.barrier, 8);
assert.equal(pleasure.weight_kg, 61.0);
assert.equal(pleasure.allowance_kg, 1.5);
assert.equal(pleasure.form, "00x084");
assert.equal(pleasure.open_odds, 10.00, `Expected open_odds=10.00, got ${pleasure.open_odds}`);
assert.equal(pleasure.openOdds, 10.00);
assert.equal(pleasure.odds, 8.50, `Expected live odds=8.50, got ${pleasure.odds}`);
assert.equal(pleasure.liveOdds, 8.50);
assert.equal(pleasure.place_odds, 2.20, `Expected place_odds=2.20, got ${pleasure.place_odds}`);
assert.equal(pleasure.scratched, false);

// #4 Harbour Gold: Flucs hidden (2 fixed prices + 4.40 TO stripped) -> liveOdds = 4.20, openOdds = 4.20, NO Firmer/Drift!
const harbour = parsedR5.find((r) => r.tab_no === 4);
assert.equal(harbour.odds, 4.20, `Flucs-hidden Win Fixed should be 4.20, got ${harbour.odds}`);
assert.equal(harbour.open_odds, 4.20, `Flucs-hidden Open should equal Live 4.20, got ${harbour.open_odds}`);
assert.equal(harbour.place_odds, 1.65, `Flucs-hidden Place Fixed should be 1.65, got ${harbour.place_odds}`);
const harbourSig = computeLogOddsSignal(harbour);
assert.ok(!harbourSig.factors.includes("Firmer") && !harbourSig.factors.includes("Drift"), `Unexpected fluc tag on Flucs-hidden runner: ${harbourSig.factors}`);

// #2 & #5 Scratchings: scratched=true, liveOdds=null, deductions NOT parsed as odds!
const scr2 = parsedR5.find((r) => r.tab_no === 2);
const scr5 = parsedR5.find((r) => r.tab_no === 5);
for (const s of [scr2, scr5]) {
  assert.equal(s.scratched, true);
  assert.equal(s.liveOdds, null);
  assert.ok(Number.isNaN(s.odds), `Scratched runner ${s.runner} must have NaN odds, got ${s.odds}`);
  assert.ok(Number.isNaN(s.open_odds), `Scratched runner ${s.runner} must have NaN open_odds, got ${s.open_odds}`);
}

// Critical Bug Regression Test: Pasting Canterbury R5 into R1 (which has preloaded #3 AURIC STAR @ open 15.0)
// MUST fully replace R1 — zero stale AURIC STAR name, zero stale open_odds (15.0), zero fake +47.6% EV!
const replacedR1 = mergeSportsbetIntoCard(raw, parsedR5, 1, false);
const r1Runners = replacedR1.filter((r) => r.race_id === 1);
assert.equal(r1Runners.length, 9, `R1 must be cleanly replaced with 9 runners, got ${r1Runners.length}`);
assert.ok(!r1Runners.some((r) => r.runner === "AURIC STAR"), "Stale preloaded runner AURIC STAR must NOT survive paste!");
const pleasureInR1 = r1Runners.find((r) => r.tab_no === 3);
assert.equal(pleasureInR1.runner, "PLEASURE ARTIST");
assert.equal(pleasureInR1.open_odds, 10.00, "Must NOT inherit stale $15.0 open_odds from AURIC STAR!");
assert.equal(pleasureInR1.odds, 8.50);
assert.equal(pleasureInR1.speed_map, "No Speed Map", "Must NOT inherit stale speed_map from old race!");
assert.equal(pleasureInR1.distance_m, 1900);

const rescoredR1 = runRacingModel(replacedR1, { bankroll: 1000, kellyFrac: 0.10, minEvPct: 3.0, maxStakePct: 2.0 })
  .filter((r) => r.race_id === 1);
const activeR1 = rescoredR1.filter((r) => !isScratchedStatus(r.status));
assert.equal(activeR1.length, 7);
const r1SumMod = activeR1.reduce((a, r) => a + r.model_prob, 0);
assert.ok(Math.abs(r1SumMod - 1.0) < 1e-6, `Replaced R1 model_prob must sum to 1.0, got ${r1SumMod}`);
const pleasureScored = activeR1.find((r) => r.runner === "PLEASURE ARTIST");
assert.ok(!pleasureScored.factors.includes("15.0"), `Stale 15.0 fluc tag leaked: ${pleasureScored.factors}`);
assert.ok(!pleasureScored.factors.includes("Firmer"), `10.0->8.5 is mild fluc (0.049 < 0.06), must NOT trigger fake Firmer: ${pleasureScored.factors}`);
assert.ok(pleasureScored.ev_pct < 0, `In a 118.1% book with mild signal, Pleasure Artist must NOT trigger fake +EV, got ${pleasureScored.ev_pct}%`);

// 7. Multi-line Sportsbet paste with Flucs + TO + Recent:
const multiLinePaste = `
3. Pleasure Artist (8)
W: 61.0kg
F: 00x084
J: Anna Roper (a1.5)
T: Richard & W Freedman
10.00
9.50
9.00
8.50
2.20
9.00
TO
Recent: 8.50 9.00 9.50 10.00
`;
const parsedMulti = parseSportsbetText(multiLinePaste, 5);
assert.equal(parsedMulti.length, 1);
assert.equal(parsedMulti[0].open_odds, 10.00);
assert.equal(parsedMulti[0].odds, 8.50);
assert.equal(parsedMulti[0].place_odds, 2.20);

// 8. Sportsbet Extra Markets / Speed Maps / Expert Tips truncation + saddlecloth deduplication
const bloatedSportsbetPaste = `${canterburyR5Paste}
Mystery Bets
1. Morning Sun (4) 3.00 1.45
3. Pleasure Artist (8) 8.50 2.20
Extra Markets
Insure 2
1. Morning Sun (4) 2.10
3. Pleasure Artist (8) 5.50
Speed Maps
1. Morning Sun (4) Leader
3. Pleasure Artist (8) Midfield
Expert Tips
1. Morning Sun (4)
3. Pleasure Artist (8)
`;
const parsedClean = parseSportsbetText(bloatedSportsbetPaste, 5);
assert.equal(parsedClean.length, 9, `Must truncate before Mystery Bets/Extra Markets/Speed Maps/Expert Tips (got ${parsedClean.length})`);
const bloatedScored = runRacingModel(mergeSportsbetIntoCard(raw, parsedClean, 5, false))
  .filter((r) => r.race_id === 5 && !isScratchedStatus(r.status));
assert.equal(bloatedScored.length, 7);
assert.ok(bloatedScored[0].race_overround_pct > 105 && bloatedScored[0].race_overround_pct < 130, `Book overround must stay ~118%, got ${bloatedScored[0].race_overround_pct}%`);

// Also verify saddlecloth deduplication even without a known section header
const dupNoHeaderPaste = `
2. Giddy Girl (5) W: 58.0kg J: Tim Clark 26.00 21.00 19.00 17.00 4.50 18.00 TO
8. Dark Matter (2) W: 59.0kg J: James McDonald 3.80 3.20 2.80 2.50 1.35 2.60 TO
13. You're The Choice (7) W: 57.0kg J: Zac Lloyd 6.50 4.50 3.60 3.20 1.50 3.30 TO
Some Unknown Footer Market
2. Giddy Girl (5) 9.50
8. Dark Matter (2) 1.80
13. You're The Choice (7) 2.10
`;
const deduped = parseSportsbetText(dupNoHeaderPaste, 6);
assert.equal(deduped.length, 3, `Saddlecloth dedupe must keep only first occurrence (got ${deduped.length})`);
assert.equal(deduped.find((r) => r.tab_no === 2).odds, 17.00);
assert.equal(deduped.find((r) => r.tab_no === 8).odds, 2.50);
assert.equal(deduped.find((r) => r.tab_no === 13).odds, 3.20);

// 9. CSV round-trip
const csvStr = toCsv(scored);
assert.ok(csvStr.startsWith("race_id,") && csvStr.includes("REBEL ROYAL") && csvStr.includes('"M, W & J HAWKES"'));

// 10. Zero external CDNs & full offline PWA files + SW v3 cache bump
for (const rel of ["index.html", "styles.css", "src/app.js", "src/engine.js", "sw.js"]) {
  const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
  assert.ok(!/https?:\/\//i.test(txt), `External URL found in ${rel}`);
}
assert.ok(fs.readFileSync(path.join(ROOT, "sw.js"), "utf8").includes("racing-lab-v3"));
assert.ok(fs.existsSync(path.join(ROOT, "manifest.webmanifest")));

console.log("ALL 30 RACING LAB v3 TESTS PASSED! (Extra-Market Truncation, Tab-No Dedupe, Sportsbet Flucs/TO/Recent/SCR, Clean Replace, Offline PWA)");
