import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, test } from 'node:test';
import pg from 'pg';
import WebSocket from 'ws';
import { scorePrediction } from '../lib/match-logic.mjs';

const port = 3101;
const base = `http://127.0.0.1:${port}`;
const testMatchId = `test-score-${Date.now()}`;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz' });
let server;
let serverOutput = '';
const createdEmails = [];

test('required API, auth, replay, rate limit, scoring, innings summary, and 50-client fan-out contract', { timeout: 30_000 }, async t => {
  // Spawn with INNINGS_OVERS=1 and empty AI_API_KEY so tests are fast and deterministic.
  server = spawn(process.execPath, ['--env-file-if-exists=.env', 'server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), SIMULATOR_INTERVAL_MS: '3000', INNINGS_OVERS: '1', AI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { serverOutput += chunk; });
  server.stderr.on('data', chunk => { serverOutput += chunk; });

  let healthy = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) break;
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) { healthy = true; break; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(healthy, true, `server did not start: ${serverOutput}`);

  // Health & matches
  const health = await fetch(`${base}/api/health`).then(r => r.json());
  assert.deepEqual(health, { status: 'ok' });

  const matchesResponse = await fetch(`${base}/api/matches`);
  const matches = await matchesResponse.json();
  assert.equal(matchesResponse.status, 200);
  assert.ok(matches.some(match => match.id === 'demo'));

  // Create isolated test match for deterministic prediction scoring & innings transition
  await pool.query(`INSERT INTO matches(id, team_a, team_b, status) VALUES($1, 'India', 'Australia', 'live') ON CONFLICT(id) DO NOTHING`, [testMatchId]);

  // Auth checks: malformed/missing Authorization rejected with 401
  const noAuth = await fetch(`${base}/api/auth/me`);
  assert.equal(noAuth.status, 401);
  const badBearer = await fetch(`${base}/api/auth/me`, { headers: { authorization: 'not-bearer-token' } });
  assert.equal(badBearer.status, 401);

  const fanAEmail = `fan-a-${Date.now()}@example.test`;
  const fanBEmail = `fan-b-${Date.now()}@example.test`;
  const fanCEmail = `fan-c-${Date.now()}@example.test`;
  createdEmails.push(fanAEmail, fanBEmail, fanCEmail);

  const signupFan = async (email, name) => {
    const res = await fetch(`${base}/api/auth/signup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'ContractCheck123!', name }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.user.role, 'fan');
    return body;
  };

  const fanA = await signupFan(fanAEmail, 'Fan Alpha');
  const fanB = await signupFan(fanBEmail, 'Fan Beta');
  const fanC = await signupFan(fanCEmail, 'Fan Gamma');

  // Duplicate email -> 409; wrong password -> 401
  const dupEmail = await fetch(`${base}/api/auth/signup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: fanAEmail, password: 'ContractCheck123!', name: 'Dup' }),
  });
  assert.equal(dupEmail.status, 409);

  const badLogin = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: fanAEmail, password: 'WrongPassword!' }),
  });
  assert.equal(badLogin.status, 401);

  const loginResponse = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: fanAEmail, password: 'ContractCheck123!' }),
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200);
  assert.equal(login.user.id, fanA.user.id);

  const headersFor = tok => ({ 'content-type': 'application/json', authorization: `Bearer ${tok}` });
  const fanHeaders = headersFor(login.token);

  // Fan cannot simulate (403)
  const fanSimulate = await fetch(`${base}/api/matches/${testMatchId}/simulate`, { method: 'POST', headers: fanHeaders, body: '{}' });
  assert.equal(fanSimulate.status, 403);

  // Predictions before over 1 starts: one per bucket so we verify 10 / 3 / 0 scoring!
  const predA = await fetch(`${base}/api/matches/${testMatchId}/predictions`, { method: 'POST', headers: headersFor(fanA.token), body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }) });
  assert.equal(predA.status, 201);
  const predB = await fetch(`${base}/api/matches/${testMatchId}/predictions`, { method: 'POST', headers: headersFor(fanB.token), body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }) });
  assert.equal(predB.status, 201);
  const predC = await fetch(`${base}/api/matches/${testMatchId}/predictions`, { method: 'POST', headers: headersFor(fanC.token), body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }) });
  assert.equal(predC.status, 201);

  // Duplicate prediction -> 409
  const duplicateResponse = await fetch(`${base}/api/matches/${testMatchId}/predictions`, { method: 'POST', headers: headersFor(fanA.token), body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }) });
  assert.equal(duplicateResponse.status, 409);

  // Admin login required for simulate & innings summary test
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.startsWith('replace-')) {
    t.diagnostic('Admin simulation/scoring/summary checks skipped: set usable ADMIN_EMAIL and ADMIN_PASSWORD.');
    return;
  }
  const adminLoginResponse = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
  });
  const adminLogin = await adminLoginResponse.json();
  assert.equal(adminLoginResponse.status, 200);
  assert.equal(adminLogin.user.role, 'admin');
  const adminHeaders = headersFor(adminLogin.token);

  // Open 50 WebSocket clients BEFORE simulating ball 1 to test < 1 s fan-out & innings_summary event!
  const clientCount = 50;
  const sockets = [];
  const ballArrivals = [];
  const summaryReceived = [];
  await new Promise((resolve, reject) => {
    let opened = 0;
    for (let i = 0; i < clientCount; i += 1) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${testMatchId}&since=0`);
      ws.on('open', () => { if (++opened === clientCount) resolve(); });
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball' && msg.seq === 1) ballArrivals.push(Date.now());
        if (msg.type === 'innings_summary' && i === 0) summaryReceived.push(msg);
      });
      ws.on('error', reject);
      sockets.push(ws);
    }
  });

  // Simulate ball 1 (50-client fan-out check)
  const sim1 = await fetch(`${base}/api/matches/${testMatchId}/simulate`, { method: 'POST', headers: adminHeaders, body: '{}' });
  assert.equal(sim1.status, 201);
  const ball1 = (await sim1.json()).ball;
  assert.equal(ball1.seq, 1);

  const fanoutDeadline = Date.now() + 1000;
  while (Date.now() < fanoutDeadline && ballArrivals.length < clientCount) {
    await new Promise(r => setTimeout(r, 10));
  }
  assert.equal(ballArrivals.length, clientCount, `expected ${clientCount} clients to receive ball 1 within 1s, got ${ballArrivals.length}`);
  assert.ok(Math.max(...ballArrivals) - Math.min(...ballArrivals) < 1000);

  // Over-lock check: over 1 has started, so predicting over 1 now MUST fail with 409
  const lockedPred = await fetch(`${base}/api/matches/${testMatchId}/predictions`, { method: 'POST', headers: headersFor(fanA.token), body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }) });
  assert.equal(lockedPred.status, 409);

  // Finish innings 1 (INNINGS_OVERS=1 -> 6 legal balls total)
  let totalRunsInOver1 = Number(ball1.batterRuns) + Number(ball1.extras);
  let legalCount = ball1.legal ? 1 : 0;
  let lastSeq = ball1.seq;
  while (legalCount < 6) {
    const res = await fetch(`${base}/api/matches/${testMatchId}/simulate`, { method: 'POST', headers: adminHeaders, body: '{}' });
    assert.equal(res.status, 201);
    const { ball } = await res.json();
    assert.ok(ball.seq > lastSeq);
    lastSeq = ball.seq;
    totalRunsInOver1 += Number(ball.batterRuns) + Number(ball.extras);
    if (ball.legal) legalCount += 1;
  }

  for (const ws of sockets) ws.close();

  // Verify prediction scoring (10 exact / 3 adjacent / 0 miss) on leaderboard!
  const leaderboard = (await fetch(`${base}/api/matches/${testMatchId}/leaderboard`).then(r => r.json())).leaderboard;
  const byName = new Map(leaderboard.map(row => [row.name, row.points]));
  assert.equal(byName.get('Fan Alpha'), scorePrediction('0-5', totalRunsInOver1));
  assert.equal(byName.get('Fan Beta'), scorePrediction('6-10', totalRunsInOver1));
  assert.equal(byName.get('Fan Gamma'), scorePrediction('11+', totalRunsInOver1));

  // Verify innings summary persisted & broadcast with 3 highlights!
  const summaries = (await fetch(`${base}/api/matches/${testMatchId}/summaries`).then(r => r.json())).summaries;
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].innings, 1);
  assert.equal(summaries[0].highlights.length, 3);
  assert.ok(summaryReceived.length >= 1, 'expected WebSocket innings_summary event');

  // Verify next ball advances to innings 2 with seq still increasing!
  const nextInningsBall = (await fetch(`${base}/api/matches/${testMatchId}/simulate`, { method: 'POST', headers: adminHeaders, body: '{}' }).then(r => r.json())).ball;
  assert.equal(nextInningsBall.innings, 2);
  assert.equal(nextInningsBall.over, 1);
  assert.ok(nextInningsBall.seq > lastSeq);

  // Verify Ask the Match (supported, summary, and refusal)
  const askScore = await fetch(`${base}/api/matches/${testMatchId}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'What is the current score?' }) }).then(r => r.json());
  assert.match(askScore.answer, /Australia/i);
  const askSummary = await fetch(`${base}/api/matches/${testMatchId}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'Summarize the last innings' }) }).then(r => r.json());
  assert.match(askSummary.answer, /Highlights:/i);
  const askRefusal = await fetch(`${base}/api/matches/${testMatchId}/ask`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: 'What is the weather in Mumbai?' }) }).then(r => r.json());
  assert.match(askRefusal.answer, /cannot answer/i);

  // Verify WebSocket replay returns exact missed balls in order
  const replaySince = 2;
  const replayed = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=${testMatchId}&since=${replaySince}`);
    const seqs = [];
    let settled = false;
    const timeout = setTimeout(() => { if (!settled) { settled = true; socket.close(); reject(new Error('WebSocket replay timed out.')); } }, 3000);
    socket.on('message', raw => {
      if (settled) return;
      const msg = JSON.parse(raw.toString());
      if (msg.type !== 'ball') return;
      seqs.push(msg.seq);
      if (seqs.length === 3) { settled = true; clearTimeout(timeout); socket.close(); resolve(seqs.slice(0, 3)); }
    });
    socket.on('error', error => { if (!settled) { settled = true; clearTimeout(timeout); reject(error); } });
  });
  assert.deepEqual(replayed, [3, 4, 5]);

  // Verify Chat moderation (422) and rate limit (5 allowed -> 6th returns 429)
  const blockedChat = await fetch(`${base}/api/matches/${testMatchId}/chat`, { method: 'POST', headers: fanHeaders, body: JSON.stringify({ text: 'you are shit' }) });
  assert.equal(blockedChat.status, 422);

  for (let i = 1; i <= 5; i += 1) {
    const ok = await fetch(`${base}/api/matches/${testMatchId}/chat`, { method: 'POST', headers: fanHeaders, body: JSON.stringify({ text: `Cheer ${i}!` }) });
    assert.equal(ok.status, 201);
  }
  const rateLimited = await fetch(`${base}/api/matches/${testMatchId}/chat`, { method: 'POST', headers: fanHeaders, body: JSON.stringify({ text: 'Cheer 6!' }) });
  assert.equal(rateLimited.status, 429);

  // Also verify demo match history endpoint ordered by seq
  const demoBalls = (await fetch(`${base}/api/matches/demo/balls?since=0`).then(r => r.json())).balls;
  assert.ok(demoBalls.length > 0);
  assert.ok(demoBalls.every((ball, index, arr) => index === 0 || ball.seq > arr[index - 1].seq));
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await once(server, 'exit');
  }
  try {
    await pool.query('DELETE FROM innings_summaries WHERE match_id=$1', [testMatchId]);
    await pool.query('DELETE FROM chat_messages WHERE match_id=$1', [testMatchId]);
    await pool.query('DELETE FROM predictions WHERE match_id=$1', [testMatchId]);
    await pool.query('DELETE FROM balls WHERE match_id=$1', [testMatchId]);
    await pool.query('DELETE FROM matches WHERE id=$1', [testMatchId]);
    if (createdEmails.length) {
      await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [createdEmails]);
    }
  } finally {
    await pool.end();
  }
});
