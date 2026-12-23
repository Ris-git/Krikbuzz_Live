import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, test } from 'node:test';
import WebSocket from 'ws';

const port = 3101;
const base = `http://127.0.0.1:${port}`;
let server;
let serverOutput = '';

test('required API, authorization, demo feed, prediction, and replay contract', { timeout: 20_000 }, async t => {
  server = spawn(process.execPath, ['--env-file-if-exists=.env', 'server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), SIMULATOR_INTERVAL_MS: '60000' },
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

  const health = await fetch(`${base}/api/health`).then(response => response.json());
  assert.deepEqual(health, { status: 'ok' });

  const matchesResponse = await fetch(`${base}/api/matches`);
  const matches = await matchesResponse.json();
  assert.equal(matchesResponse.status, 200);
  assert.ok(matches.some(match => match.id === 'demo'));

  let history;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const historyResponse = await fetch(`${base}/api/matches/demo/balls?since=0`);
    history = await historyResponse.json();
    if (history.balls.length) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(history.balls.length > 0);
  assert.ok(history.balls.every((ball, index, balls) => index === 0 || ball.seq > balls[index - 1].seq));
  const since = history.balls.at(-2).seq;
  const catchup = await fetch(`${base}/api/matches/demo/balls?since=${since}`).then(response => response.json());
  assert.ok(catchup.balls.every(ball => ball.seq > since));

  const email = `contract-${Date.now()}@example.test`;
  const signupResponse = await fetch(`${base}/api/auth/signup`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'ContractCheck123!', name: 'Contract Fan' }),
  });
  const signup = await signupResponse.json();
  assert.equal(signupResponse.status, 201);
  assert.equal(signup.user.role, 'fan');

  const loginResponse = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'ContractCheck123!' }),
  });
  const login = await loginResponse.json();
  assert.equal(loginResponse.status, 200);
  assert.equal(login.user.id, signup.user.id);
  const fanHeaders = { 'content-type': 'application/json', authorization: `Bearer ${login.token}` };

  const over = Math.max(...history.balls.map(ball => ball.over)) + 1;
  const predictionResponse = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST', headers: fanHeaders,
    body: JSON.stringify({ innings: 1, over, bucket: '6-10' }),
  });
  assert.equal(predictionResponse.status, 201);
  const duplicateResponse = await fetch(`${base}/api/matches/demo/predictions`, {
    method: 'POST', headers: fanHeaders,
    body: JSON.stringify({ innings: 1, over, bucket: '0-5' }),
  });
  assert.equal(duplicateResponse.status, 409);

  const leaderboardResponse = await fetch(`${base}/api/matches/demo/leaderboard`);
  assert.equal(leaderboardResponse.status, 200);
  assert.ok(Array.isArray((await leaderboardResponse.json()).leaderboard));

  const blockedChat = await fetch(`${base}/api/matches/demo/chat`, {
    method: 'POST', headers: fanHeaders, body: JSON.stringify({ text: 'you are shit' }),
  });
  assert.equal(blockedChat.status, 422);

  const askResponse = await fetch(`${base}/api/matches/demo/ask`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'Who is the top scorer?' }),
  });
  assert.equal(askResponse.status, 200);
  assert.equal(typeof (await askResponse.json()).answer, 'string');

  const fanSimulate = await fetch(`${base}/api/matches/demo/simulate`, {
    method: 'POST', headers: fanHeaders, body: '{}',
  });
  assert.equal(fanSimulate.status, 403);

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && !process.env.ADMIN_PASSWORD.startsWith('replace-')) {
    const adminLoginResponse = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
    });
    const adminLogin = await adminLoginResponse.json();
    assert.equal(adminLoginResponse.status, 200);
    assert.equal(adminLogin.user.role, 'admin');
    const adminSimulate = await fetch(`${base}/api/matches/demo/simulate`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${adminLogin.token}` }, body: '{}',
    });
    assert.equal(adminSimulate.status, 201);
  } else {
    t.diagnostic('Admin simulation check skipped: set a usable ADMIN_EMAIL and ADMIN_PASSWORD in .env.');
  }

  const latest = await fetch(`${base}/api/matches/demo/balls?since=0`).then(response => response.json());
  const replaySince = latest.balls.at(-4).seq - 1;
  const replayed = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${replaySince}`);
    const messages = [];
    const timeout = setTimeout(() => { socket.close(); reject(new Error('WebSocket replay timed out.')); }, 3000);
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.type !== 'ball') return;
      messages.push(message.seq);
      if (messages.length === 3) { clearTimeout(timeout); socket.close(); resolve(messages.slice(0, 3)); }
    });
    socket.on('error', error => { clearTimeout(timeout); reject(error); });
  });
  assert.deepEqual(replayed, [replaySince + 1, replaySince + 2, replaySince + 3]);
});

after(async () => {
  if (!server || server.exitCode !== null) return;
  server.kill('SIGTERM');
  await once(server, 'exit');
});
