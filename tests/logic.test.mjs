import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  battingTeamForInnings,
  bowlingTeamForInnings,
  bucketDistance,
  bucketFor,
  buildInningsSummaryFallback,
  computeRunRate,
  fallbackCommentary,
  formatOvers,
  parseInningsSummaryJson,
  scorePrediction,
} from '../lib/match-logic.mjs';

test('formatOvers counts legal balls only', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');
});

test('computeRunRate handles zero legal balls and rounds to 2 decimals', () => {
  assert.equal(computeRunRate(5, 0), 0);
  assert.equal(computeRunRate(12, 6), 12);
  assert.equal(computeRunRate(10, 7), 8.57);
});

test('bucket mapping, distance, and prediction scoring', () => {
  assert.equal(bucketFor(0), '0-5');
  assert.equal(bucketFor(5), '0-5');
  assert.equal(bucketFor(6), '6-10');
  assert.equal(bucketFor(10), '6-10');
  assert.equal(bucketFor(11), '11+');
  assert.equal(bucketDistance('0-5', '0-5'), 0);
  assert.equal(bucketDistance('0-5', '6-10'), 1);
  assert.equal(bucketDistance('0-5', '11+'), 2);
  assert.equal(scorePrediction('0-5', 4), 10);
  assert.equal(scorePrediction('6-10', 4), 3);
  assert.equal(scorePrediction('11+', 4), 0);
  assert.equal(scorePrediction('11+', 15), 10);
  assert.equal(scorePrediction('6-10', 15), 3);
  assert.equal(scorePrediction('0-5', 15), 0);
});

test('batting and bowling teams alternate each innings', () => {
  assert.equal(battingTeamForInnings('India', 'Australia', 1), 'India');
  assert.equal(bowlingTeamForInnings('India', 'Australia', 1), 'Australia');
  assert.equal(battingTeamForInnings('India', 'Australia', 2), 'Australia');
  assert.equal(bowlingTeamForInnings('India', 'Australia', 2), 'India');
  assert.equal(battingTeamForInnings('India', 'Australia', 3), 'India');
});

test('fallbackCommentary describes wides, no-balls, boundaries, and wickets accurately', () => {
  assert.match(fallbackCommentary({ batter: 'A. Sharma', bowler: 'M. Starc', batter_runs: 0, extras: 1, extra_type: 'wide', is_wicket: false }), /wide/i);
  assert.match(fallbackCommentary({ batter: 'A. Sharma', bowler: 'M. Starc', batter_runs: 1, extras: 1, extra_type: 'no-ball', is_wicket: false }), /no-ball/i);
  assert.match(fallbackCommentary({ batter: 'A. Sharma', bowler: 'M. Starc', batter_runs: 0, extras: 0, is_wicket: false }), /no run/i);
  assert.match(fallbackCommentary({ batter: 'A. Sharma', bowler: 'M. Starc', batter_runs: 4, extras: 0, is_wicket: false }), /four/i);
  assert.match(fallbackCommentary({ batter: 'A. Sharma', bowler: 'M. Starc', batter_runs: 6, extras: 0, is_wicket: false }), /six/i);
  assert.match(fallbackCommentary({ batter: 'A. Sharma', bowler: 'M. Starc', batter_runs: 0, extras: 0, is_wicket: true, dismissal: 'caught' }), /out/i);
});

test('innings summary fallback always returns 3 grounded highlights', () => {
  const facts = {
    innings: 1,
    battingTeam: 'India',
    runs: 14,
    wickets: 1,
    legalBalls: 6,
    fours: 2,
    sixes: 1,
    topBatter: { name: 'R. Iyer', runs: 10 },
    topBowler: { name: 'M. Starc', wickets: 1 },
    biggestOver: { over: 1, runs: 14 },
  };
  const fallback = buildInningsSummaryFallback(facts);
  assert.match(fallback.summary, /14\/1/);
  assert.equal(fallback.highlights.length, 3);
  assert.match(fallback.highlights[0], /R\. Iyer/);
  assert.match(fallback.highlights[1], /M\. Starc/);
  assert.match(fallback.highlights[2], /over 1/i);
});

test('parseInningsSummaryJson accepts grounded numbers and rejects invented stats', () => {
  const facts = {
    innings: 1,
    battingTeam: 'India',
    runs: 14,
    wickets: 1,
    legalBalls: 6,
    fours: 2,
    sixes: 1,
    topBatter: { name: 'R. Iyer', runs: 10 },
    topBowler: { name: 'M. Starc', wickets: 1 },
    biggestOver: { over: 1, runs: 14 },
  };
  const good = JSON.stringify({
    summary: 'India scored 14/1 in 1.0 overs.',
    highlights: [
      'R. Iyer led with 10 runs.',
      'M. Starc took 1 wicket.',
      'Over 1 had 2 fours and 1 six.',
    ],
  });
  const parsed = parseInningsSummaryJson(good, facts);
  assert.ok(parsed);
  assert.equal(parsed.highlights.length, 3);

  const hallucinated = JSON.stringify({
    summary: 'India scored 14/1 in 1.0 overs.',
    highlights: [
      'R. Iyer smashed 99 runs.',
      'M. Starc took 1 wicket.',
      'Over 1 had 2 fours.',
    ],
  });
  assert.equal(parseInningsSummaryJson(hallucinated, facts), null);
});
