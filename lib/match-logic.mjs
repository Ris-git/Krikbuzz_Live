export const BUCKETS = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls) {
  const safe = Math.max(0, Number(legalBalls) || 0);
  return `${Math.floor(safe / 6)}.${safe % 6}`;
}

export function computeRunRate(runs, legalBalls) {
  const safeLegal = Number(legalBalls) || 0;
  if (safeLegal <= 0) return 0;
  return Number(((Number(runs) || 0) / (safeLegal / 6)).toFixed(2));
}

export function bucketFor(runs) {
  const value = Number(runs) || 0;
  return value <= 5 ? '0-5' : value <= 10 ? '6-10' : '11+';
}

export function bucketDistance(a, b) {
  const ia = BUCKETS.indexOf(a);
  const ib = BUCKETS.indexOf(b);
  if (ia === -1 || ib === -1) return Number.POSITIVE_INFINITY;
  return Math.abs(ia - ib);
}

export function scorePrediction(predictedBucket, actualRuns) {
  const actualBucket = bucketFor(actualRuns);
  const distance = bucketDistance(predictedBucket, actualBucket);
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

export function battingTeamForInnings(teamA, teamB, innings) {
  return Number(innings) % 2 === 1 ? teamA : teamB;
}

export function bowlingTeamForInnings(teamA, teamB, innings) {
  return Number(innings) % 2 === 1 ? teamB : teamA;
}

export function fallbackCommentary(ball) {
  if (ball.is_wicket || ball.wicket) {
    return `${ball.batter} is out! ${ball.dismissal || 'The fielding side strikes.'}`;
  }
  const extraType = ball.extra_type || ball.extraType || null;
  const extras = Number(ball.extras || 0);
  const batterRuns = Number(ball.batter_runs ?? ball.batterRuns ?? 0);
  if (extraType === 'wide') {
    return `Wide from ${ball.bowler}, ${extras || 1} extra run${(extras || 1) === 1 ? '' : 's'} added.`;
  }
  if (extraType === 'no-ball') {
    return `No-ball from ${ball.bowler}! ${batterRuns + extras} run${batterRuns + extras === 1 ? '' : 's'} off the delivery.`;
  }
  const runs = batterRuns + extras;
  if (runs === 0) return `${ball.bowler} keeps it tight. No run from ${ball.batter}.`;
  if (runs === 4) return `${ball.batter} finds the boundary for four.`;
  if (runs === 6) return `${ball.batter} launches it for six!`;
  return `${ball.batter} takes ${runs} run${runs === 1 ? '' : 's'} from ${ball.bowler}.`;
}

export function buildInningsSummaryFallback(facts) {
  const overs = formatOvers(facts.legalBalls);
  const runRate = computeRunRate(facts.runs, facts.legalBalls).toFixed(2);
  const summary = `${facts.battingTeam} finished innings ${facts.innings} at ${facts.runs}/${facts.wickets} in ${overs} overs (RR ${runRate}).`;
  const highlights = [
    facts.topBatter && facts.topBatter.runs > 0
      ? `Top scorer: ${facts.topBatter.name} with ${facts.topBatter.runs} runs.`
      : `Team total: ${facts.runs} runs from ${overs} overs.`,
    facts.topBowler && facts.topBowler.wickets > 0
      ? `Top bowler: ${facts.topBowler.name} claimed ${facts.topBowler.wickets} wicket${facts.topBowler.wickets === 1 ? '' : 's'}.`
      : `No wickets fell in innings ${facts.innings}.`,
    facts.biggestOver
      ? `Biggest over: over ${facts.biggestOver.over} produced ${facts.biggestOver.runs} runs (${facts.fours} fours, ${facts.sixes} sixes overall).`
      : `Boundaries hit: ${facts.fours} fours and ${facts.sixes} sixes.`,
  ];
  return { summary, highlights };
}

export function parseInningsSummaryJson(raw, facts) {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return null;
  }
  const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
  const highlights = Array.isArray(parsed.highlights)
    ? parsed.highlights.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 180))
    : [];
  if (!summary || highlights.length !== 3) return null;
  const combined = `${summary} ${highlights.join(' ')}`;
  // Guardrail: ensure key authoritative figures are preserved and not hallucinated away.
  const required = [String(facts.runs), String(facts.wickets)];
  if (!required.every(value => combined.includes(value))) return null;
  const allowedNumbers = new Set(
    [
      facts.innings, facts.runs, facts.wickets, facts.legalBalls,
      Math.floor(facts.legalBalls / 6), facts.legalBalls % 6,
      formatOvers(facts.legalBalls),
      computeRunRate(facts.runs, facts.legalBalls).toFixed(2),
      Number(computeRunRate(facts.runs, facts.legalBalls)),
      facts.fours, facts.sixes,
      facts.topBatter?.runs, facts.topBowler?.wickets,
      facts.biggestOver?.over, facts.biggestOver?.runs,
      1, 2, 3,
    ]
      .filter(v => v !== undefined && v !== null)
      .flatMap(v => {
        const s = String(v);
        return s.includes('.') ? [s, ...s.split('.')] : [s];
      }),
  );
  const foundNumbers = combined.match(/\d+(?:\.\d+)?/g) || [];
  if (foundNumbers.some(num => !allowedNumbers.has(num))) return null;
  return { summary: summary.slice(0, 260), highlights };
}

export function extractNumbers(text) {
  return (String(text || '').match(/\d+(?:\.\d+)?/g) || []);
}
