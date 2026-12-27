import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import pg from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import {
  battingTeamForInnings,
  buildInningsSummaryFallback,
  computeRunRate,
  extractNumbers,
  fallbackCommentary,
  formatOvers,
  parseInningsSummaryJson,
} from './lib/match-logic.mjs';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3000);
const jwtSecret = process.env.JWT_SECRET || 'local-development-only-change-me';
const inningsOvers = Math.max(1, Number(process.env.INNINGS_OVERS || 20));
const maxLegalBallsPerInnings = inningsOvers * 6;
const databaseUrl = process.env.DATABASE_URL || 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const pgSslMode = (process.env.PGSSLMODE || '').toLowerCase();
const useSsl = pgSslMode === 'require' || pgSslMode === 'verify-full' || /[?&]sslmode=(require|verify-full)/i.test(databaseUrl);
const pool = new Pool({
  connectionString: databaseUrl,
  ...(useSsl ? { ssl: { rejectUnauthorized: pgSslMode === 'verify-full' } } : {}),
});
const app = express();
const socketsByMatch = new Map();
const chatRate = new Map();
const teamABatters = ['A. Sharma', 'R. Iyer', 'S. Gill', 'K. Rahul', 'H. Pandya', 'R. Jadeja', 'S. Yadav'];
const teamBBatters = ['T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis', 'J. Inglis', 'P. Cummins'];
const teamABowlers = ['J. Bumrah', 'M. Shami', 'M. Siraj', 'K. Yadav', 'H. Pandya'];
const teamBBowlers = ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa'];
const allBatters = [...new Set([...teamABatters, ...teamBBatters])];
const abuseWords = ['fuck', 'shit', 'bitch', 'bastard', 'cunt'];

app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/docs', express.static(path.join(__dirname, 'docs')));
app.get('/done.html', (_req, res) => res.sendFile(path.join(__dirname, 'done.html')));

function tokenFor(user) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: String(user.id), role: user.role, name: user.name, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7 })).toString('base64url');
  const signature = crypto.createHmac('sha256', jwtSecret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

function verifyToken(value) {
  if (!value || typeof value !== 'string') return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  if (!header || !payload || !signature) return null;
  const expected = crypto.createHmac('sha256', jwtSecret).update(`${header}.${payload}`).digest();
  let actual;
  try { actual = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp < Date.now() / 1000) return null;
    if (!claims.sub) return null;
    return claims;
  } catch { return null; }
}

async function auth(req, res, next) {
  const header = req.get('authorization');
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  const claims = verifyToken(match?.[1]);
  if (!claims) return res.status(401).json({ error: 'Authentication required' });
  const result = await pool.query('SELECT id, email, name, role FROM users WHERE id = $1', [claims.sub]);
  if (!result.rowCount) return res.status(401).json({ error: 'User no longer exists' });
  req.user = result.rows[0];
  next();
}

function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin role required' });
  next();
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function passwordMatches(password, encoded) {
  const [scheme, salt, expectedHex] = encoded.split('$');
  if (scheme !== 'scrypt' || !salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function publicUser(row) {
  return { id: Number(row.id), email: row.email, name: row.name, role: row.role };
}

function ballEvent(ball, commentary) {
  return {
    type: 'ball', seq: Number(ball.seq), matchId: ball.match_id, innings: ball.innings,
    over: ball.over_number, ball: ball.ball_in_over, batter: ball.batter, bowler: ball.bowler,
    batterRuns: ball.batter_runs, extras: ball.extras, extraType: ball.extra_type,
    legal: ball.is_legal, wicket: ball.is_wicket, dismissal: ball.dismissal,
    commentary: commentary?.text || null, createdAt: ball.created_at,
  };
}

function summaryEvent(row) {
  return {
    type: 'innings_summary',
    matchId: row.match_id,
    innings: Number(row.innings),
    battingTeam: row.batting_team,
    runs: Number(row.runs),
    wickets: Number(row.wickets),
    legalBalls: Number(row.legal_balls),
    overs: formatOvers(row.legal_balls),
    runRate: computeRunRate(row.runs, row.legal_balls),
    summary: row.summary,
    highlights: Array.isArray(row.highlights) ? row.highlights : [],
    source: row.source || 'fallback',
    createdAt: row.created_at,
  };
}

function pruneChatRate(now) {
  if (chatRate.size < 500) return;
  for (const [userId, timestamps] of chatRate.entries()) {
    const active = timestamps.filter(at => now - at < 10_000);
    if (active.length) chatRate.set(userId, active);
    else chatRate.delete(userId);
  }
}

async function askModel(system, prompt, timeoutMs = 5000, maxTokens = 100) {
  const base = process.env.AI_BASE_URL;
  const key = process.env.AI_API_KEY;
  const model = process.env.AI_MODEL;
  if (!base || !key || !model) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const payload = { model, temperature: 0.2, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }] };
  if (base.includes('openrouter.ai')) payload.reasoning = { enabled: false };
  try {
    const response = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body.choices?.[0]?.message?.content?.trim() || null;
  } catch { return null; } finally { clearTimeout(timeout); }
}

async function createCommentary(ball) {
  const fallback = fallbackCommentary(ball);
  const totalRuns = Number(ball.batter_runs) + Number(ball.extras);
  const generated = await askModel(
    'Write one concise cricket commentary line (max 18 words) using only the supplied delivery facts. Do not add field positions, context, or statistics. If extraType is "wide" or "no-ball", mention the extra run and never call it a dot ball.',
    JSON.stringify({
      batter: ball.batter,
      bowler: ball.bowler,
      batterRuns: ball.batter_runs,
      extras: ball.extras,
      extraType: ball.extra_type,
      isLegal: ball.is_legal,
      totalRuns,
      wicket: ball.is_wicket,
      dismissal: ball.dismissal,
    }),
  );
  const text = generated ? generated.replace(/[\r\n]+/g, ' ').slice(0, 220) : fallback;
  await pool.query('INSERT INTO ball_commentary(ball_id, text) VALUES ($1,$2) ON CONFLICT (ball_id) DO UPDATE SET text=EXCLUDED.text', [ball.id, text]);
  await broadcast(ball.match_id, { type: 'commentary', seq: Number(ball.seq), text });
  return ballEvent(ball, { text });
}

async function broadcast(matchId, event) {
  for (const client of socketsByMatch.get(matchId) || []) {
    if (client.readyState === WebSocket.OPEN && client.bufferedAmount < 1_000_000) {
      if (client._bufferLive) client._bufferLive(event);
      else client.send(JSON.stringify(event));
    }
  }
}

async function currentScore(matchId, innings = null) {
  if (innings !== null) {
    const result = await pool.query(`SELECT $2::int AS innings, COALESCE(SUM(batter_runs + extras),0)::int AS runs,
      COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
      COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
      COALESCE(MAX(seq),0)::int AS seq
      FROM balls WHERE match_id=$1 AND innings=$2`, [matchId, innings]);
    return result.rows[0] || { innings, runs: 0, wickets: 0, legal_balls: 0, seq: 0 };
  }
  const result = await pool.query(`SELECT innings, COALESCE(SUM(batter_runs + extras),0)::int AS runs,
    COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
    COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls, COALESCE(MAX(seq),0)::int AS seq
    FROM balls WHERE match_id=$1 GROUP BY innings ORDER BY innings DESC LIMIT 1`, [matchId]);
  return result.rows[0] || { innings: 1, runs: 0, wickets: 0, legal_balls: 0, seq: 0 };
}

async function scoreOver(matchId, innings, overNumber) {
  const total = await pool.query('SELECT COALESCE(SUM(batter_runs + extras),0)::int AS runs FROM balls WHERE match_id=$1 AND innings=$2 AND over_number=$3', [matchId, innings, overNumber]);
  const actualRuns = Number(total.rows[0].runs);
  const actual = actualRuns <= 5 ? '0-5' : actualRuns <= 10 ? '6-10' : '11+';
  await pool.query(`UPDATE predictions SET points=CASE WHEN bucket=$4 THEN 10 WHEN abs(CASE bucket WHEN '0-5' THEN 0 WHEN '6-10' THEN 1 ELSE 2 END - CASE $4 WHEN '0-5' THEN 0 WHEN '6-10' THEN 1 ELSE 2 END)=1 THEN 3 ELSE 0 END
    WHERE match_id=$1 AND innings=$2 AND over_number=$3`, [matchId, innings, overNumber, actual]);
}

async function buildInningsFacts(matchId, innings) {
  const matchResult = await pool.query('SELECT team_a, team_b FROM matches WHERE id=$1', [matchId]);
  const match = matchResult.rows[0] || { team_a: 'Team A', team_b: 'Team B' };
  const battingTeam = battingTeamForInnings(match.team_a, match.team_b, innings);
  const totals = await pool.query(`SELECT COALESCE(SUM(batter_runs + extras),0)::int AS runs,
    COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
    COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
    COUNT(*) FILTER (WHERE batter_runs = 4)::int AS fours,
    COUNT(*) FILTER (WHERE batter_runs = 6)::int AS sixes
    FROM balls WHERE match_id=$1 AND innings=$2`, [matchId, innings]);
  const topBatter = await pool.query(`SELECT batter AS name, SUM(batter_runs)::int AS runs
    FROM balls WHERE match_id=$1 AND innings=$2 GROUP BY batter ORDER BY runs DESC, batter ASC LIMIT 1`, [matchId, innings]);
  const topBowler = await pool.query(`SELECT bowler AS name, COUNT(*)::int AS wickets
    FROM balls WHERE match_id=$1 AND innings=$2 AND is_wicket GROUP BY bowler ORDER BY wickets DESC, bowler ASC LIMIT 1`, [matchId, innings]);
  const biggestOver = await pool.query(`SELECT over_number AS over, SUM(batter_runs + extras)::int AS runs
    FROM balls WHERE match_id=$1 AND innings=$2 GROUP BY over_number ORDER BY runs DESC, over_number ASC LIMIT 1`, [matchId, innings]);
  return {
    matchId,
    innings: Number(innings),
    battingTeam,
    runs: Number(totals.rows[0].runs),
    wickets: Number(totals.rows[0].wickets),
    legalBalls: Number(totals.rows[0].legal_balls),
    fours: Number(totals.rows[0].fours),
    sixes: Number(totals.rows[0].sixes),
    topBatter: topBatter.rowCount ? topBatter.rows[0] : null,
    topBowler: topBowler.rowCount ? topBowler.rows[0] : null,
    biggestOver: biggestOver.rowCount ? biggestOver.rows[0] : null,
  };
}

async function generateInningsSummary(matchId, innings) {
  const facts = await buildInningsFacts(matchId, innings);
  const fallback = buildInningsSummaryFallback(facts);
  const inserted = await pool.query(`INSERT INTO innings_summaries(match_id, innings, batting_team, runs, wickets, legal_balls, summary, highlights, source)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'fallback')
    ON CONFLICT(match_id, innings) DO NOTHING
    RETURNING *`, [matchId, facts.innings, facts.battingTeam, facts.runs, facts.wickets, facts.legalBalls, fallback.summary, JSON.stringify(fallback.highlights)]);
  if (!inserted.rowCount) return null;
  await broadcast(matchId, summaryEvent(inserted.rows[0]));

  // Enrich asynchronously with LLM while validating all numeric facts stay grounded.
  (async () => {
    const raw = await askModel(
      'Return ONLY a valid JSON object {"summary":"...","highlights":["...","...","..."]} with exactly 3 highlights using ONLY the supplied innings stats. Do not invent any number, player, or event.',
      JSON.stringify({
        innings: facts.innings,
        battingTeam: facts.battingTeam,
        runs: facts.runs,
        wickets: facts.wickets,
        overs: formatOvers(facts.legalBalls),
        runRate: computeRunRate(facts.runs, facts.legalBalls).toFixed(2),
        fours: facts.fours,
        sixes: facts.sixes,
        topBatter: facts.topBatter,
        topBowler: facts.topBowler,
        biggestOver: facts.biggestOver,
      }),
      6000,
      260,
    );
    const verified = parseInningsSummaryJson(raw, facts);
    if (!verified) return;
    const updated = await pool.query(`UPDATE innings_summaries SET summary=$3, highlights=$4::jsonb, source='ai'
      WHERE match_id=$1 AND innings=$2 RETURNING *`, [matchId, facts.innings, verified.summary, JSON.stringify(verified.highlights)]);
    if (updated.rowCount) await broadcast(matchId, summaryEvent(updated.rows[0]));
  })().catch(error => console.error('innings summary generation failed:', error.message));

  return summaryEvent(inserted.rows[0]);
}

async function addBall(matchId = 'demo') {
  const client = await pool.connect();
  let ball;
  let endedPreviousInnings = null;
  let completedCurrentInnings = null;
  let overToScore = null;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [matchId]);
    const latestSeqRes = await client.query('SELECT COALESCE(MAX(seq),0)::int AS seq, COALESCE(MAX(innings),1)::int AS innings FROM balls WHERE match_id=$1', [matchId]);
    const seq = Number(latestSeqRes.rows[0].seq) + 1;
    let innings = Number(latestSeqRes.rows[0].innings);

    const scoreRes = await client.query(`SELECT COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
      COUNT(*) FILTER (WHERE is_wicket)::int AS wickets
      FROM balls WHERE match_id=$1 AND innings=$2`, [matchId, innings]);
    let legalBefore = Number(scoreRes.rows[0].legal_balls);
    let wicketsBefore = Number(scoreRes.rows[0].wickets);

    // If the latest innings already reached its over/wicket limit, finalize it and advance innings.
    if (legalBefore >= maxLegalBallsPerInnings || wicketsBefore >= 10) {
      endedPreviousInnings = innings;
      innings += 1;
      legalBefore = 0;
      wicketsBefore = 0;
    }

    const overNumber = Math.floor(legalBefore / 6) + 1;
    const ballInOver = (legalBefore % 6) + 1;
    const legalityRoll = Math.random();
    const isLegal = legalityRoll >= 0.07;
    const wicket = isLegal && Math.random() > 0.92;
    let batterRuns = 0;
    const runRoll = Math.random();
    if (isLegal && !wicket) batterRuns = runRoll < 0.25 ? 0 : runRoll < 0.58 ? 1 : runRoll < 0.74 ? 2 : runRoll < 0.9 ? 4 : 6;
    const extraType = isLegal ? null : 'wide';
    const extras = isLegal ? 0 : 1;
    const battingPool = innings % 2 === 1 ? teamABatters : teamBBatters;
    const bowlingPool = innings % 2 === 1 ? teamBBowlers : teamABowlers;
    const batter = battingPool[Math.floor(Math.random() * battingPool.length)];
    const bowler = bowlingPool[Math.floor(Math.random() * bowlingPool.length)];

    const inserted = await client.query(`INSERT INTO balls(match_id,seq,innings,over_number,ball_in_over,batter,bowler,batter_runs,extras,extra_type,is_legal,is_wicket,dismissal)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`, [matchId, seq, innings, overNumber, ballInOver, batter, bowler, batterRuns, extras, extraType, isLegal, wicket, wicket ? 'caught' : null]);
    ball = inserted.rows[0];
    const commentary = fallbackCommentary(ball);
    await client.query('INSERT INTO ball_commentary(ball_id,text,status) VALUES($1,$2,$3)', [ball.id, commentary, 'ready']);
    await client.query('COMMIT');

    const legalAfter = legalBefore + (isLegal ? 1 : 0);
    const wicketsAfter = wicketsBefore + (wicket ? 1 : 0);
    const inningsEnded = legalAfter >= maxLegalBallsPerInnings || wicketsAfter >= 10;
    if ((isLegal && legalAfter > 0 && legalAfter % 6 === 0) || inningsEnded) {
      overToScore = { innings, overNumber };
    }
    if (inningsEnded) completedCurrentInnings = innings;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  if (endedPreviousInnings !== null) {
    await generateInningsSummary(matchId, endedPreviousInnings).catch(error => console.error('previous innings summary failed:', error.message));
  }
  await broadcast(matchId, ballEvent(ball, { text: fallbackCommentary(ball) }));
  createCommentary(ball).catch(error => console.error('commentary generation failed:', error.message));
  if (overToScore) await scoreOver(matchId, overToScore.innings, overToScore.overNumber);
  if (completedCurrentInnings !== null) {
    await generateInningsSummary(matchId, completedCurrentInnings).catch(error => console.error('innings summary failed:', error.message));
  }
  return ball;
}

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ status: 'ok' }); }
  catch { res.status(503).json({ status: 'unavailable' }); }
});

app.post('/api/auth/signup', async (req, res) => {
  const { email, password, name } = req.body || {};
  if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email) || typeof password !== 'string' || password.length < 8 || password.length > 200 || typeof name !== 'string' || !name.trim() || name.length > 80) return res.status(400).json({ error: 'Provide a valid email, name, and password of at least 8 characters.' });
  try {
    const result = await pool.query('INSERT INTO users(email,name,password_hash,role) VALUES($1,$2,$3,\'fan\') RETURNING id,email,name,role', [email.toLowerCase(), name.trim(), hashPassword(password)]);
    const user = publicUser(result.rows[0]);
    res.status(201).json({ token: tokenFor(user), user });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Email is already registered.' });
    throw error;
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (typeof email !== 'string' || typeof password !== 'string') return res.status(400).json({ error: 'Email and password are required.' });
  const result = await pool.query('SELECT id,email,name,role,password_hash FROM users WHERE email=$1', [email.toLowerCase()]);
  if (!result.rowCount || !passwordMatches(password, result.rows[0].password_hash)) return res.status(401).json({ error: 'Email or password is incorrect.' });
  const user = publicUser(result.rows[0]);
  res.json({ token: tokenFor(user), user });
});

app.get('/api/auth/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));

app.get('/api/matches', async (_req, res) => {
  const result = await pool.query(`WITH latest AS (
      SELECT match_id, MAX(innings)::int AS current_innings, MAX(seq)::int AS seq
      FROM balls GROUP BY match_id
    )
    SELECT m.id, m.team_a AS "teamA", m.team_b AS "teamB", m.status,
      COALESCE(l.current_innings, 1)::int AS innings,
      COALESCE(l.seq, 0)::int AS seq,
      COALESCE(SUM(b.batter_runs + b.extras), 0)::int AS runs,
      COUNT(b.id) FILTER (WHERE b.is_wicket)::int AS wickets,
      COUNT(b.id) FILTER (WHERE b.is_legal)::int AS "legalBalls"
    FROM matches m
    LEFT JOIN latest l ON l.match_id = m.id
    LEFT JOIN balls b ON b.match_id = m.id AND b.innings = COALESCE(l.current_innings, 1)
    GROUP BY m.id, l.current_innings, l.seq
    ORDER BY m.id`);
  res.json(result.rows.map(match => ({
    ...match,
    battingTeam: battingTeamForInnings(match.teamA, match.teamB, match.innings),
    overs: formatOvers(match.legalBalls),
    runRate: computeRunRate(match.runs, match.legalBalls),
    maxOvers: inningsOvers,
  })));
});

app.get('/api/matches/:id/balls', async (req, res) => {
  const since = Number(req.query.since || 0);
  if (!Number.isSafeInteger(since) || since < 0) return res.status(400).json({ error: 'since must be a non-negative integer.' });
  const requestedLimit = req.query.limit !== undefined ? Number(req.query.limit) : 5000;
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 50000) {
    return res.status(400).json({ error: 'limit must be an integer between 1 and 50000.' });
  }
  const result = await pool.query(`SELECT b.*, c.text AS commentary FROM balls b LEFT JOIN ball_commentary c ON c.ball_id=b.id
    WHERE b.match_id=$1 AND b.seq>$2 ORDER BY b.seq ASC LIMIT $3`, [req.params.id, since, requestedLimit]);
  res.json({ balls: result.rows.map(ball => ballEvent(ball, { text: ball.commentary })) });
});

app.get('/api/matches/:id/summaries', async (req, res) => {
  const result = await pool.query('SELECT * FROM innings_summaries WHERE match_id=$1 ORDER BY innings DESC LIMIT 20', [req.params.id]);
  res.json({ summaries: result.rows.map(summaryEvent) });
});

app.post('/api/matches/:id/predictions', auth, async (req, res) => {
  const { innings, over, bucket } = req.body || {};
  if (!Number.isInteger(innings) || innings < 1 || !Number.isInteger(over) || over < 1 || !['0-5', '6-10', '11+'].includes(bucket)) return res.status(400).json({ error: 'innings, over, and a valid runs bucket are required.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [req.params.id]);
    const stats = await client.query(`SELECT COALESCE(MAX(over_number),0)::int AS latest_over,
      COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls,
      COUNT(*) FILTER (WHERE is_wicket)::int AS wickets
      FROM balls WHERE match_id=$1 AND innings=$2`, [req.params.id, innings]);
    const latestOver = Number(stats.rows[0].latest_over);
    if (Number(stats.rows[0].legal_balls) >= maxLegalBallsPerInnings || Number(stats.rows[0].wickets) >= 10) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Innings ${innings} is already complete.` });
    }
    const nextOver = latestOver + 1;
    if (over !== nextOver) { await client.query('ROLLBACK'); return res.status(409).json({ error: `Predictions are open for over ${nextOver}.` }); }
    const result = await client.query('INSERT INTO predictions(user_id,match_id,innings,over_number,bucket) VALUES($1,$2,$3,$4,$5) RETURNING id,innings,over_number AS "over",bucket,points', [req.user.id, req.params.id, innings, over, bucket]);
    await client.query('COMMIT');
    res.status(201).json({ prediction: result.rows[0] });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'You already predicted this over.' });
    throw error;
  } finally { client.release(); }
});

app.get('/api/matches/:id/leaderboard', async (req, res) => {
  const result = await pool.query(`SELECT u.id,u.name,COALESCE(SUM(p.points),0)::int AS points,COUNT(p.id)::int AS predictions
    FROM users u JOIN predictions p ON p.user_id=u.id WHERE p.match_id=$1 GROUP BY u.id ORDER BY points DESC,u.name ASC LIMIT 100`, [req.params.id]);
  res.json({ leaderboard: result.rows });
});

app.post('/api/matches/:id/chat', auth, async (req, res) => {
  const { text } = req.body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 500) return res.status(400).json({ error: 'Message must be 1 to 500 characters.' });
  const now = Date.now();
  pruneChatRate(now);
  const recent = (chatRate.get(req.user.id) || []).filter(at => now - at < 10_000);
  if (recent.length >= 5) return res.status(429).json({ error: 'Slow down and try again shortly.' });
  const flagged = abuseWords.some(word => new RegExp(`(^|\\W)${word}(\\W|$)`, 'i').test(text));
  const modelVerdict = await askModel('You moderate live cricket fan chat. Reply exactly ALLOW or BLOCK. Block hateful, threatening, or abusive content; allow normal sports banter.', text, 5000);
  if (flagged || modelVerdict?.toUpperCase().includes('BLOCK')) return res.status(422).json({ error: 'Message blocked by moderation.' });
  recent.push(now); chatRate.set(req.user.id, recent);
  const result = await pool.query(`INSERT INTO chat_messages(user_id,match_id,text) VALUES($1,$2,$3)
    RETURNING id,text,created_at AS "createdAt"`, [req.user.id, req.params.id, text.trim()]);
  const message = { type: 'chat', ...result.rows[0], user: { id: req.user.id, name: req.user.name } };
  await broadcast(req.params.id, message);
  res.status(201).json({ message });
});

app.get('/api/matches/:id/chat', async (req, res) => {
  const result = await pool.query(`SELECT c.id,c.text,c.created_at AS "createdAt",u.id AS "userId",u.name
    FROM chat_messages c JOIN users u ON u.id=c.user_id WHERE c.match_id=$1 ORDER BY c.created_at DESC LIMIT 50`, [req.params.id]);
  res.json({ messages: result.rows.reverse().map(row => ({ id: row.id, text: row.text, createdAt: row.createdAt, user: { id: row.userId, name: row.name } })) });
});

app.post('/api/matches/:id/ask', async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question || question.length > 500) return res.status(400).json({ error: 'Question must be 1 to 500 characters.' });
  const scoreRow = await currentScore(req.params.id);
  const innings = Number(scoreRow.innings || 1);
  const matchRes = await pool.query('SELECT team_a, team_b FROM matches WHERE id=$1', [req.params.id]);
  const battingTeam = matchRes.rowCount ? battingTeamForInnings(matchRes.rows[0].team_a, matchRes.rows[0].team_b, innings) : 'The batting side';
  const q = question.toLowerCase();
  const overMatch = /\bover\s+(\d+)\b/.exec(q);
  const matchedBatter = allBatters.find(name => {
    const surname = name.split(/\s+/).at(-1).toLowerCase();
    return q.includes(name.toLowerCase()) || new RegExp(`\\b${surname}\\b`).test(q);
  });

  let answer = null;
  let preserveNames = [];

  if (/summar|highlight|recap|previous innings|last innings/.test(q)) {
    const summaryRes = await pool.query('SELECT * FROM innings_summaries WHERE match_id=$1 ORDER BY innings DESC LIMIT 1', [req.params.id]);
    answer = summaryRes.rowCount
      ? `${summaryRes.rows[0].summary} Highlights: ${summaryRes.rows[0].highlights.join(' ')}`
      : 'There is no completed innings summary stored yet.';
  } else if (overMatch) {
    const overNum = Number(overMatch[1]);
    const overStats = await pool.query(`SELECT COALESCE(SUM(batter_runs+extras),0)::int AS runs,
      COUNT(*) FILTER(WHERE is_wicket)::int AS wickets,
      COUNT(*) FILTER(WHERE is_legal)::int AS legal_balls
      FROM balls WHERE match_id=$1 AND innings=$2 AND over_number=$3`, [req.params.id, innings, overNum]);
    const row = overStats.rows[0];
    answer = Number(row.legal_balls) > 0 || Number(row.runs) > 0
      ? `In innings ${innings}, over ${overNum} produced ${row.runs} run${row.runs === 1 ? '' : 's'} and ${row.wickets} wicket${row.wickets === 1 ? '' : 's'}.`
      : `There is no stored data for over ${overNum} in innings ${innings}.`;
  } else if (matchedBatter && /run|score|how many|batter|four|six/.test(q)) {
    const batterStats = await pool.query(`SELECT COALESCE(SUM(batter_runs),0)::int AS runs,
      COUNT(*) FILTER(WHERE batter_runs=4)::int AS fours,
      COUNT(*) FILTER(WHERE batter_runs=6)::int AS sixes,
      COUNT(*)::int AS balls
      FROM balls WHERE match_id=$1 AND innings=$2 AND batter=$3`, [req.params.id, innings, matchedBatter]);
    const row = batterStats.rows[0];
    preserveNames = [matchedBatter];
    answer = Number(row.balls) > 0
      ? `${matchedBatter} has scored ${row.runs} run${row.runs === 1 ? '' : 's'} (${row.fours} fours, ${row.sixes} sixes) in innings ${innings}.`
      : `${matchedBatter} has not faced a delivery in innings ${innings} yet.`;
  } else if (/six|four|boundar/.test(q)) {
    const bStats = await pool.query(`SELECT COUNT(*) FILTER(WHERE batter_runs=4)::int AS fours,
      COUNT(*) FILTER(WHERE batter_runs=6)::int AS sixes
      FROM balls WHERE match_id=$1 AND innings=$2`, [req.params.id, innings]);
    const { fours, sixes } = bStats.rows[0];
    answer = `In innings ${innings}, there have been ${fours} four${fours === 1 ? '' : 's'} and ${sixes} six${sixes === 1 ? '' : 'es'} (${Number(fours) + Number(sixes)} boundaries total).`;
  } else if (/top scor|most run|highest scor/.test(q)) {
    const players = await pool.query(`SELECT batter AS name,SUM(batter_runs)::int AS runs FROM balls WHERE match_id=$1 AND innings=$2 GROUP BY batter ORDER BY runs DESC LIMIT 1`, [req.params.id, innings]);
    if (players.rowCount && players.rows[0].runs > 0) {
      preserveNames = [players.rows[0].name];
      answer = `${players.rows[0].name} is the top scorer in innings ${innings} with ${players.rows[0].runs} runs.`;
    } else {
      answer = 'The stored match data does not have a top scorer yet.';
    }
  } else if (/score|how many run|total run/.test(q)) {
    answer = `${battingTeam} are ${scoreRow.runs} for ${scoreRow.wickets} after ${formatOvers(scoreRow.legal_balls)} overs in innings ${innings}.`;
    preserveNames = [battingTeam];
  } else if (/run rate/.test(q)) {
    answer = scoreRow.legal_balls
      ? `The current run rate in innings ${innings} is ${computeRunRate(scoreRow.runs, scoreRow.legal_balls).toFixed(2)} runs per over.`
      : 'The stored match data does not have a run rate yet.';
  } else if (/how many wicket|wicket count|team wicket/.test(q)) {
    answer = `${battingTeam} have lost ${scoreRow.wickets} wicket${scoreRow.wickets === 1 ? '' : 's'} in innings ${innings}.`;
    preserveNames = [battingTeam];
  } else if (/wicket|most dismiss/.test(q)) {
    const top = await pool.query(`SELECT bowler AS name,COUNT(*)::int AS wickets FROM balls WHERE match_id=$1 AND innings=$2 AND is_wicket GROUP BY bowler ORDER BY wickets DESC LIMIT 1`, [req.params.id, innings]);
    if (top.rowCount) {
      preserveNames = [top.rows[0].name];
      answer = `${top.rows[0].name} has taken ${top.rows[0].wickets} wicket${top.rows[0].wickets === 1 ? '' : 's'} in innings ${innings}.`;
    } else {
      answer = 'There are no wickets in the stored match data yet.';
    }
  } else if (/last ball|latest ball|last delivery|what happened/.test(q)) {
    const latest = await pool.query(`SELECT b.*,c.text AS commentary FROM balls b LEFT JOIN ball_commentary c ON c.ball_id=b.id WHERE b.match_id=$1 ORDER BY b.seq DESC LIMIT 1`, [req.params.id]);
    answer = latest.rowCount ? latest.rows[0].commentary || fallbackCommentary(latest.rows[0]) : 'There are no stored deliveries yet.';
  }

  if (!answer) {
    answer = 'The stored match data cannot answer that yet. Try the current score, run rate, top scorer, wickets, boundaries, a specific batter, an over number, the latest delivery, or the innings summary.';
  } else if (process.env.AI_API_KEY && !/summar|highlight|recap|previous innings|last innings/.test(q)) {
    const sourceNumbers = extractNumbers(answer);
    const formatted = await askModel('Rewrite the supplied match fact as one short sentence. Preserve every number and proper name exactly. Add no facts, names, or numbers.', answer, 5000);
    const resultNumbers = extractNumbers(formatted);
    const numbersMatch = formatted && sourceNumbers.every(value => resultNumbers.includes(value)) && resultNumbers.every(value => sourceNumbers.includes(value));
    const namesMatch = preserveNames.every(name => formatted?.includes(name));
    if (numbersMatch && namesMatch) answer = formatted;
  }
  res.json({ answer });
});

app.post('/api/matches/:id/simulate', auth, adminOnly, async (req, res) => {
  const match = await pool.query('SELECT id FROM matches WHERE id=$1', [req.params.id]);
  if (!match.rowCount) return res.status(404).json({ error: 'Match not found.' });
  const ball = await addBall(req.params.id);
  res.status(201).json({ ball: ballEvent(ball, { text: fallbackCommentary(ball) }) });
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Internal server error.' });
});

async function initialize() {
  const schema = await fs.readFile(path.join(__dirname, 'db/schema.sql'), 'utf8');
  await pool.query(schema);
  await pool.query(`INSERT INTO matches(id,team_a,team_b,status) VALUES('demo','India','Australia','live') ON CONFLICT(id) DO NOTHING`);
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    await pool.query(`INSERT INTO users(email,name,password_hash,role) VALUES($1,$2,$3,'admin') ON CONFLICT(email) DO NOTHING`, [process.env.ADMIN_EMAIL.toLowerCase(), process.env.ADMIN_NAME || 'Krikbuzz Admin', hashPassword(process.env.ADMIN_PASSWORD)]);
  }
}

async function main() {
  await initialize();
  const server = app.listen(port, () => console.log(`Krikbuzz Live listening on http://localhost:${port}`));
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.pathname !== '/ws' || !url.searchParams.get('matchId')) { socket.destroy(); return; }
    wss.handleUpgrade(request, socket, head, client => wss.emit('connection', client, request, url));
  });
  wss.on('connection', async (client, _request, url) => {
    const matchId = url.searchParams.get('matchId');
    const since = Math.max(0, Number(url.searchParams.get('since') || 0));
    if (!Number.isSafeInteger(since)) { client.close(1008, 'Invalid sequence'); return; }
    const buffer = [];
    let replaying = true;
    let last = since;
    const set = socketsByMatch.get(matchId) || new Set();
    set.add(client); socketsByMatch.set(matchId, set);
    client._bufferLive = item => { if (replaying) buffer.push(item); else if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(item)); };
    client.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        if (message.type === 'ping') client.send(JSON.stringify({ type: 'pong', at: Date.now() }));
      } catch { client.close(1003, 'Invalid message'); }
    });
    client.on('close', () => { set.delete(client); if (!set.size) socketsByMatch.delete(matchId); });
    try {
      const result = await pool.query(`SELECT b.*,c.text AS commentary FROM balls b LEFT JOIN ball_commentary c ON c.ball_id=b.id
        WHERE b.match_id=$1 AND b.seq>$2 ORDER BY b.seq ASC`, [matchId, since]);
      for (const row of result.rows) {
        if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(ballEvent(row, { text: row.commentary })));
        last = Number(row.seq);
      }
    } catch { client.close(1011, 'Replay unavailable'); return; }
    buffer.sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
    for (const item of buffer) {
      if (item.type === 'ball' && Number(item.seq) <= last) continue;
      if (item.type === 'ball') last = Number(item.seq);
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(item));
    }
    replaying = false;
  });
  const simulatorInterval = Math.min(3000, Math.max(1000, Number(process.env.SIMULATOR_INTERVAL_MS || 2500)));
  const timer = setInterval(() => addBall('demo').catch(error => console.error('simulator error:', error.message)), simulatorInterval);
  timer.unref();
  server.on('close', () => { clearInterval(timer); });
}

main().catch(error => { console.error('startup failed:', error); process.exit(1); });
