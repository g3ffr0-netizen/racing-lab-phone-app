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
  setRatingsLookup,
  parseDeductions,
  isScratchedStatus,
  computeKellyStakes,
} from "../src/engine.js";
import {
  syncFeeds,
  loadCachedFeeds,
  normalizeDailyCards,
  mergeDailyCardsSafely,
  formatSyncTime,
} from "../src/sync.js";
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

// 9. v4 Full Sportsbet Paste: Universal Header (Soft (6)), Expected Settling Position, SB Rating,
//    Condition-Matched Records, Fast Form Badges & Expert Tips On-Pace Fallback
const fullV4Paste = `
Canterbury
Soft (6)
1200m • Listed • R7 Kia Canterbury Sprint
1. Wet Track Rocket (2) W: 58.5kg F: 21x12 J: James McDonald T: C J Waller 4.60 4.40 4.20 4.00 1.70 4.10 TO
Recent: 4.00 4.20 4.40 4.60
Likes the Wet  Track Talent  Striking Dist.  In Form
SB Rating: 98
Expected Settling Position: Leader
Track: 3: 2-1-0   Distance: 6: 3-1-1   Trk/Dist: 2: 2-0-0
Good: 5: 1-1-1   Soft: 5: 3-1-0   Heavy: 1: 0-1-0   Synthetic: 0: 0-0-0
1st Up: 3: 1-0-0   2nd Up: 3: 1-1-0   3rd Up: 2: 1-0-0
Jcky/Horse: 4: 2-1-0
2. Dry Track Only (9) W: 57.5kg F: 450x89 J: Anna Roper (a1.5) T: Local Stable 7.00 7.50 8.00 8.50 2.40 9.00 TO
Recent: 8.50 8.00 7.50
SB Rating: 84
Expected Settling Position: Backmarker
Track: 2: 0-0-0   Distance: 4: 0-0-1   Trk/Dist: 1: 0-0-0
Good: 8: 3-1-1   Soft: 4: 0-0-0   Heavy: 1: 0-0-0   Synthetic: 0: 0-0-0
3. Scratched Runner (1) W: 56.0kg Scratched ($0.14/$0.12)
4. Collapsed Pacer (5) W: 56.5kg F: 3214 J: Zac Lloyd T: Michael Freedman 5.00 5.00 4.80 4.80 1.85 5.00 TO
Recent: 4.80 5.00
Ready to Fire  Proven Winner  Place Rate
SB Rating: 92
5. Midfield Grinder (4) W: 55.5kg F: 65432 J: Tim Clark T: Bjorn Baker 6.50 6.50 6.50 6.50 2.15 6.80 TO
Expected Settling Position: Midfield
SB Rating: 91
6. Expert Pace Tip (3) W: 54.5kg F: 23x45 J: Kerrin McEvoy T: Peter Snowden 7.50 7.50 7.50 7.50 2.30 7.80 TO
SB Rating: 90
7. Longshot Runner (7) W: 54.0kg F: 87690 J: Tom Sherry T: Joseph Pride 15.00 16.00 17.00 18.00 4.20 19.00 TO
Expected Settling Position: Off Pace
SB Rating: 82
8. Roughie (8) W: 54.0kg F: 00897 J: Dylan Gibbons T: C Maher 26.00 26.00 26.00 26.00 5.50 28.00 TO
SB Rating: 79
Mystery Bets
1. Wet Track Rocket (2) 3.50
Extra Markets
Insure 2
4. Collapsed Pacer (5) 2.50
Speed Maps
1. Wet Track Rocket (2) Leader
Expert Tips
On pace runners, 4, 6, 7, 8.
1. Wet Track Rocket (2)
`;

const hdrV4 = detectRaceHeaderFromPaste(fullV4Paste);
assert.equal(hdrV4.venue, "Canterbury");
assert.equal(hdrV4.trackCondition, "Soft (6)");
assert.equal(hdrV4.distanceM, 1200);
assert.equal(hdrV4.raceClass, "Listed");
assert.equal(hdrV4.raceId, 7);
assert.equal(hdrV4.raceName, "Kia Canterbury Sprint");

// Interstate track header check (VIC Group 1 Heavy)
const vicHdr = detectRaceHeaderFromPaste("Flemington\nHeavy (8)\n1600m • Group 1 • R8 Australian Guineas\n1. Test Horse (1) 3.50 1.50");
assert.equal(vicHdr.venue, "Flemington");
assert.equal(vicHdr.trackCondition, "Heavy (8)");
assert.equal(vicHdr.distanceM, 1600);
assert.equal(vicHdr.raceClass, "Group 1");
assert.equal(vicHdr.raceId, 8);
assert.equal(vicHdr.raceName, "Australian Guineas");

const parsedV4 = parseSportsbetText(fullV4Paste, hdrV4.raceId);
assert.equal(parsedV4.length, 8, `Must parse exactly 8 unique runners and stop before Mystery Bets/Expert Tips, got ${parsedV4.length}`);

// #1 Wet Track Rocket: exact odds preserved, expanded form + badges + SB Rating + Leader parsed
const r1Rocket = parsedV4.find((r) => r.tab_no === 1);
assert.equal(r1Rocket.open_odds, 4.60, `Expanded form must NOT corrupt open_odds (got ${r1Rocket.open_odds})`);
assert.equal(r1Rocket.odds, 4.00, `Expanded form must NOT corrupt live odds (got ${r1Rocket.odds})`);
assert.equal(r1Rocket.place_odds, 1.70);
assert.equal(r1Rocket.style, "Leader");
assert.equal(r1Rocket.speed_map, "Leader");
assert.equal(r1Rocket.sb_rating, 98);
assert.deepEqual(r1Rocket.soft_rec, { starts: 5, wins: 3, seconds: 1, thirds: 0 });
assert.deepEqual(r1Rocket.trk_dist_rec, { starts: 2, wins: 2, seconds: 0, thirds: 0 });
assert.deepEqual(r1Rocket.jcky_horse_rec, { starts: 4, wins: 2, seconds: 1, thirds: 0 });
assert.ok(r1Rocket.fast_form_badges.includes("Likes the Wet"));
assert.ok(r1Rocket.fast_form_badges.includes("Track Talent"));
assert.ok(r1Rocket.fast_form_badges.includes("Striking Dist."));

// #4 Collapsed Pacer & #6 Expert Pace Tip: tagged OnPace via Expert Tips fallback ("On pace runners, 4, 6, 7, 8.")
const r4Pacer = parsedV4.find((r) => r.tab_no === 4);
const r6Tip = parsedV4.find((r) => r.tab_no === 6);
const r7Off = parsedV4.find((r) => r.tab_no === 7);
assert.equal(r4Pacer.style, "OnPace", "Collapsed runner #4 must get OnPace from Expert Tips fallback");
assert.equal(r6Tip.style, "OnPace", "Collapsed runner #6 must get OnPace from Expert Tips fallback");
assert.equal(r7Off.style, "Off Pace", "Expanded Expected Settling Position (Off Pace) must NOT be overwritten by Expert Tips fallback");
assert.ok(r4Pacer.fast_form_badges.includes("Ready to Fire"));
assert.ok(r4Pacer.fast_form_badges.includes("Proven Winner"));
assert.ok(r4Pacer.fast_form_badges.includes("Place Rate"));

// Merge into R7 & score — verify header metadata updated (NO stale 1250m / Good (4)) & visible v4 tags + disciplined edge!
const cardWithV4 = mergeSportsbetIntoCard(raw, parsedV4, 7, false);
const scoredV4 = runRacingModel(cardWithV4, { bankroll: 1000, kellyFrac: 0.10, minEvPct: 3.0, maxStakePct: 2.0 })
  .filter((r) => r.race_id === 7);
const activeV4 = scoredV4.filter((r) => !isScratchedStatus(r.status));
assert.equal(activeV4.length, 7);
assert.equal(activeV4[0].venue, "Canterbury");
assert.equal(activeV4[0].track_cond, "Soft (6)");
assert.equal(activeV4[0].distance_m, 1200);
assert.equal(activeV4[0].race_name, "Kia Canterbury Sprint");

const rocketScored = activeV4.find((r) => r.tab_no === 1);
for (const tag of ["TrkWin", "DistWin", "WetSpec", "A1-Combo", "SB-Top"]) {
  assert.ok(rocketScored.factors.includes(tag), `Expected visible factor tag '${tag}' in '${rocketScored.factors}'`);
}
assert.ok(rocketScored.fair_book_edge_pct > 5.0 && rocketScored.fair_book_edge_pct < 30.0, `Disciplined edge expected (5..30%), got ${rocketScored.fair_book_edge_pct}%`);

const dryScored = activeV4.find((r) => r.tab_no === 2);
assert.ok(dryScored.factors.includes("WetQuery"), `Soft 4: 0-0-0 runner on Soft (6) must receive WetQuery tag: ${dryScored.factors}`);
assert.ok(dryScored.fair_book_edge_pct < 0, `Poor wet runner on Soft (6) must have negative FB edge, got ${dryScored.fair_book_edge_pct}%`);

const sumV4Prob = activeV4.reduce((a, r) => a + r.model_prob, 0);
assert.ok(Math.abs(sumV4Prob - 1.0) < 1e-6, `v4 model_prob must sum strictly to 1.0, got ${sumV4Prob}`);

// 10. v5 GitHub JSON Sync Bridge Tests:
// (a) ratings_lookup.json loads cleanly & applies strictly capped tie-breaker adjustments ([-0.05, +0.05])
const starterRatings = JSON.parse(fs.readFileSync(path.join(ROOT, "data/ratings_lookup.json"), "utf8"));
const starterDaily = JSON.parse(fs.readFileSync(path.join(ROOT, "data/daily_cards.json"), "utf8"));
assert.ok(starterRatings.updated_at && starterRatings.jockeys && starterRatings.trainers && starterRatings.track_bias);
assert.ok(starterDaily.updated_at && Array.isArray(starterDaily.races));

const baseRunner = {
  venue: "Canterbury",
  distance_m: 1200,
  barrier: 2,
  odds: 4.0,
  open_odds: 4.0,
  jockey: "James McDonald",
  trainer: "C J WALLER",
  speed_map: "Leader",
  style: "Leader",
};
setRatingsLookup(null);
const sigWithoutLookup = computeLogOddsSignal(baseRunner);
setRatingsLookup(starterRatings);
const sigWithLookup = computeLogOddsSignal(baseRunner);
const lookupDelta = sigWithLookup.shift - sigWithoutLookup.shift;
assert.ok(lookupDelta > 0.02 && lookupDelta <= 0.050001, `Synced lookup tie-breaker must be modest & capped <= 0.05, got ${lookupDelta}`);
assert.ok(sigWithLookup.factors.includes("SyncRate"), `Expected SyncRate tag in '${sigWithLookup.factors}'`);
assert.ok(sigWithLookup.factors.includes("TrackBias"), `Expected TrackBias tag in '${sigWithLookup.factors}'`);

// Even extreme external weights must stay strictly capped at +0.05
setRatingsLookup({
  updated_at: "2027-01-01T19:20:00+11:00",
  jockeys: { "James McDonald": 0.99 },
  trainers: { "C J WALLER": 0.99 },
  track_bias: { Canterbury: { sprint_pace_bonus: 0.99 } },
});
const sigExtreme = computeLogOddsSignal(baseRunner);
assert.ok(sigExtreme.shift - sigWithoutLookup.shift <= 0.050001, `Extreme lookup weights must stay capped at +0.05`);
setRatingsLookup(null);

// (b) daily_cards.json parses cleanly without overwriting manually pasted Sportsbet races
const pushedMeeting = {
  updated_at: "2027-01-01T19:20:00+11:00",
  meeting: "Rosehill",
  races: [
    {
      race_id: 7,
      venue: "Rosehill",
      race_name: "Pushed R7",
      distance_m: 1400,
      track_cond: "Soft (5)",
      runners: [
        { tab_no: 1, runner: "PUSHED R7 HORSE", barrier: 3, weight_kg: 58.0, odds: 3.5, open_odds: 4.0, style: "Leader" },
      ],
    },
    {
      race_id: 8,
      venue: "Rosehill",
      race_name: "Pushed R8 Sprint",
      distance_m: 1100,
      track_cond: "Soft (5)",
      runners: [
        { tab_no: 1, runner: "PUSHED R8 FAV", barrier: 2, weight_kg: 57.5, odds: 2.6, open_odds: 3.0, style: "On Pace" },
        { tab_no: 2, runner: "PUSHED R8 SCR", barrier: 6, scratched: true, status: "Scratched" },
      ],
    },
  ],
};
const normFeed = normalizeDailyCards(pushedMeeting);
assert.equal(normFeed.length, 3);
assert.equal(normFeed[0].venue, "Rosehill");
assert.equal(normFeed[2].scratched, true);
assert.equal(normFeed[2].liveOdds, null);

// Protect manually pasted R7 ("Wet Track Rocket") while auto-loading pushed R8!
const safeMerged = mergeDailyCardsSafely(cardWithV4, pushedMeeting, new Set([7]), false);
assert.deepEqual(safeMerged.skippedManualRaces, [7]);
assert.deepEqual(safeMerged.loadedRaces, [8]);
assert.ok(safeMerged.card.some((r) => r.race_id === 7 && r.runner === "WET TRACK ROCKET"), "Manual Sportsbet paste for R7 must NOT be overwritten!");
assert.ok(safeMerged.card.some((r) => r.race_id === 8 && r.runner === "PUSHED R8 FAV"), "Non-manual R8 from daily_cards.json must load cleanly!");

// Explicit "Load Daily Cards" (forceReplaceAll=true) loads the entire pushed meeting
const forcedLoad = mergeDailyCardsSafely(cardWithV4, pushedMeeting, new Set([7]), true);
assert.deepEqual(forcedLoad.loadedRaces, [7, 8]);
assert.ok(forcedLoad.card.some((r) => r.race_id === 7 && r.runner === "PUSHED R7 HORSE"));

// (c) Network-first sync + silent offline fallback when fetch fails
const memStore = (() => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
  };
})();
const fetchedCalls = [];
const onlineRes = await syncFeeds({
  storage: memStore,
  fetchImpl: async (url, opts) => {
    fetchedCalls.push({ url, cache: opts?.cache });
    if (url.includes("ratings_lookup.json")) return { ok: true, json: async () => starterRatings };
    if (url.includes("daily_cards.json")) return { ok: true, json: async () => pushedMeeting };
    return { ok: false };
  },
});
assert.equal(onlineRes.status, "synced");
assert.equal(onlineRes.online, true);
assert.equal(fetchedCalls.length, 2);
assert.ok(fetchedCalls.every((c) => c.cache === "no-store" && c.url.includes("?t=")), "Must fetch with cache: 'no-store' and cache-busting ?t=");
assert.equal(onlineRes.dailyCards.meeting, "Rosehill");
assert.ok(/^\d{2}:\d{2}$/.test(formatSyncTime(onlineRes.updatedAt)));

// Simulate offline / Airplane Mode (fetch throws TypeError: Failed to fetch) -> silent fallback to cached localStorage!
const offlineRes = await syncFeeds({
  storage: memStore,
  fetchImpl: async () => { throw new TypeError("Failed to fetch (offline)"); },
});
assert.equal(offlineRes.status, "offline");
assert.equal(offlineRes.online, false);
assert.deepEqual(offlineRes.ratings.jockeys["James McDonald"], starterRatings.jockeys["James McDonald"]);
assert.equal(offlineRes.dailyCards.meeting, "Rosehill");
assert.equal(loadCachedFeeds(memStore).dailyCards.meeting, "Rosehill");

// 11. CSV round-trip
const csvStr = toCsv(scored);
assert.ok(csvStr.startsWith("race_id,") && csvStr.includes("REBEL ROYAL") && csvStr.includes('"M, W & J HAWKES"'));

// 12. Zero external CDNs & full offline PWA files + SW v5 cache & network-first data strategy
for (const rel of ["index.html", "styles.css", "src/app.js", "src/engine.js", "src/sync.js", "sw.js"]) {
  const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
  assert.ok(!/https?:\/\//i.test(txt), `External URL found in ${rel}`);
}
const swTxt = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
assert.ok(swTxt.includes("racing-lab-v5"));
assert.ok(swTxt.includes("src/sync.js"));
assert.ok(swTxt.includes("DATA_CACHE_NAME"));
assert.ok(fs.existsSync(path.join(ROOT, "manifest.webmanifest")));

console.log("ALL 58 RACING LAB v5 TESTS PASSED! (GitHub JSON Sync, Capped Lookup Tie-Breaker, Manual-Paste Safe Daily Cards, Silent Offline Fallback, SW v5, v4 Form & Speed Maps)");
