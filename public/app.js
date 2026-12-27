const matchId = 'demo';
const tokenKey = 'krikbuzz-token';
let token = sessionStorage.getItem(tokenKey);
let currentUser = null;
let socket = null;
let teamA = 'India';
let teamB = 'Australia';
let currentInnings = 1;
let lastSeq = 0;
let legalBalls = 0;
let currentRuns = 0;
let currentWickets = 0;
let ballHistory = [];
let allLoadedBalls = [];
let feedExpanded = false;
const collapsedFeedCount = 6;
let predictionBucket = '6-10';
let authMode = 'login';

const $ = selector => document.querySelector(selector);
const feedList = $('#feed-list');
const toast = $('#toast');
let toastTimer;

function message(element, text) { element.textContent = text || ''; }
function showToast(text) { toast.textContent = text; toast.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400); }
function api(path, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(path, { ...options, headers }).then(async response => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.error || 'Request failed'), { status: response.status });
    return body;
  });
}
function teamCode(name) { return name.slice(0, 3).toUpperCase(); }

function renderBall(ball, prepend = true) {
  const label = ball.wicket ? 'OUT' : Number(ball.batterRuns) + Number(ball.extras);
  const detail = ball.commentary || `${ball.batter} · ${ball.bowler}`;
  const wrapper = document.createElement('article');
  wrapper.className = 'delivery';
  wrapper.dataset.seq = ball.seq;
  wrapper.innerHTML = `<div class="delivery-over">${ball.over}.${ball.ball}</div><div><p class="delivery-headline"></p><p class="delivery-copy"></p></div><span class="delivery-result"></span>`;
  wrapper.querySelector('.delivery-headline').textContent = detail;
  wrapper.querySelector('.delivery-copy').textContent = `Inn ${ball.innings} · ${ball.batter} faces ${ball.bowler}${ball.dismissal ? ` · ${ball.dismissal}` : ''}`;
  const result = wrapper.querySelector('.delivery-result');
  result.textContent = ball.wicket ? 'OUT' : `${label}${ball.extraType ? ` ${ball.extraType}` : label === 1 ? ' run' : ' runs'}`;
  if (ball.wicket) result.classList.add('wicket'); else if (Number(ball.batterRuns) >= 4) result.classList.add('boundary');
  if (prepend) feedList.prepend(wrapper); else feedList.append(wrapper);
  const maxItems = feedExpanded ? 30 : collapsedFeedCount;
  while (feedList.children.length > maxItems) feedList.lastElementChild.remove();
}

function renderFeedList() {
  feedList.classList.toggle('is-expanded', feedExpanded);
  const toggle = $('#feed-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(feedExpanded));
    toggle.textContent = feedExpanded ? 'Collapse' : `Expand (${Math.min(allLoadedBalls.length, 30)})`;
  }
  feedList.replaceChildren();
  const visibleCount = feedExpanded ? 30 : collapsedFeedCount;
  if (!allLoadedBalls.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No deliveries are stored yet. The demo simulator will add the first ball shortly.';
    feedList.append(empty);
    return;
  }
  for (const ball of allLoadedBalls.slice(-visibleCount).reverse()) renderBall(ball, false);
}

function renderSummary(summary) {
  if (!summary) return;
  const panel = $('#summary-panel');
  panel.classList.remove('is-hidden');
  $('#summary-heading').textContent = `Innings ${summary.innings} summary · ${summary.battingTeam}`;
  $('#summary-badge').textContent = summary.source === 'ai' ? 'AI recap' : 'Match recap';
  $('#summary-text').textContent = summary.summary;
  const list = $('#summary-highlights');
  list.replaceChildren(...(summary.highlights || []).map(text => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
}

function renderScore() {
  for (const selector of ['#runs', '#wickets', '#overs', '#run-rate']) { $(selector).classList.remove('loading-value'); $(selector).removeAttribute('aria-label'); }
  const batting = currentInnings % 2 === 1 ? teamA : teamB;
  const bowling = currentInnings % 2 === 1 ? teamB : teamA;
  $('#batting-team').textContent = batting;
  $('#batting-crest').textContent = teamCode(batting);
  $('#bowling-team').textContent = bowling;
  $('#bowling-crest').textContent = teamCode(bowling);
  $('#innings-label').textContent = `Innings ${currentInnings}`;
  $('#runs').textContent = currentRuns;
  $('#wickets').textContent = currentWickets;
  $('#overs').textContent = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  $('#run-rate').textContent = legalBalls ? (currentRuns / (legalBalls / 6)).toFixed(2) : '0.00';
  $('#score-caption').textContent = `Innings ${currentInnings} · sequence ${lastSeq}`;
  $('#feed-seq').textContent = `Ball ${lastSeq} · sequence is current`;
  $('#last-balls').replaceChildren(...ballHistory.slice(-6).map(ball => {
    const chip = document.createElement('span');
    chip.className = `ball-chip${ball.wicket ? ' out' : Number(ball.batterRuns) >= 4 ? ' big' : ''}`;
    chip.textContent = ball.wicket ? 'W' : Number(ball.batterRuns) + Number(ball.extras) || '·';
    return chip;
  }));
  const targetOver = ballHistory.length ? Number(ballHistory.at(-1).over) + 1 : 1;
  $('#prediction-over').textContent = `Inn ${currentInnings} · Over ${targetOver}`;
}

function applyBall(ball, historical = false) {
  const seq = Number(ball.seq);
  if (!Number.isSafeInteger(seq) || seq <= lastSeq) return;
  const ballInnings = Number(ball.innings || 1);
  if (ballInnings > currentInnings) {
    currentInnings = ballInnings;
    currentRuns = 0;
    currentWickets = 0;
    legalBalls = 0;
    ballHistory = [];
  }
  lastSeq = seq;
  allLoadedBalls.push(ball);
  if (allLoadedBalls.length > 60) allLoadedBalls = allLoadedBalls.slice(-60);
  if (ballInnings === currentInnings) {
    currentRuns += Number(ball.batterRuns || 0) + Number(ball.extras || 0);
    if (ball.wicket) currentWickets += 1;
    if (ball.legal) legalBalls += 1;
    ballHistory.push(ball);
  }
  if (!historical) {
    if (feedList.querySelector('.empty-state')) feedList.replaceChildren();
    renderBall(ball, true);
    const toggle = $('#feed-toggle');
    if (toggle && !feedExpanded) toggle.textContent = `Expand (${Math.min(allLoadedBalls.length, 30)})`;
    $('#match-status').textContent = 'Live · connected';
  }
  renderScore();
}

async function loadHistory() {
  const matches = await api('/api/matches');
  const match = matches.find(item => item.id === matchId);
  if (match) {
    teamA = match.teamA || teamA;
    teamB = match.teamB || teamB;
    currentInnings = Number(match.innings || 1);
    currentRuns = Number(match.runs || 0);
    currentWickets = Number(match.wickets || 0);
    legalBalls = Number(match.legalBalls || 0);
    lastSeq = Number(match.seq || 0);
  }
  const fetchSince = Math.max(0, lastSeq - 200);
  const { balls } = await api(`/api/matches/${matchId}/balls?since=${fetchSince}`);
  allLoadedBalls = balls.slice(-60);
  ballHistory = balls.filter(ball => Number(ball.innings || 1) === currentInnings);
  if (balls.length) lastSeq = Math.max(lastSeq, Number(balls.at(-1).seq));
  renderFeedList();
  renderScore();
}

async function loadSummaries() {
  try {
    const { summaries } = await api(`/api/matches/${matchId}/summaries`);
    if (summaries.length) renderSummary(summaries[0]);
  } catch {}
}

function connectSocket() {
  if (socket) socket.close();
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(`${protocol}//${location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${lastSeq}`);
  socket.addEventListener('open', () => { $('#match-status').textContent = 'Live · connected'; $('#match-live-dot').classList.remove('is-hidden'); });
  socket.addEventListener('message', event => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.type === 'ball') {
      applyBall(data);
      refreshLeaderboard();
    } else if (data.type === 'commentary') {
      const target = allLoadedBalls.find(ball => Number(ball.seq) === Number(data.seq));
      if (target) target.commentary = data.text;
      const node = feedList.querySelector(`[data-seq="${data.seq}"] .delivery-headline`);
      if (node) node.textContent = data.text;
    } else if (data.type === 'chat') appendChat(data);
    else if (data.type === 'innings_summary') renderSummary(data);
  });
  socket.addEventListener('close', () => { $('#match-status').textContent = 'Reconnecting…'; setTimeout(connectSocket, 1200); });
  socket.addEventListener('error', () => socket.close());
}

async function refreshLeaderboard() {
  try {
    const { leaderboard } = await api(`/api/matches/${matchId}/leaderboard`);
    const list = $('#leaderboard');
    list.replaceChildren();
    if (!leaderboard.length) { const empty = document.createElement('li'); empty.className = 'empty-state'; empty.textContent = 'Predictions will appear here.'; list.append(empty); return; }
    leaderboard.forEach((user, index) => {
      const item = document.createElement('li');
      const rank = document.createElement('span'); rank.className = 'rank-number'; rank.textContent = String(index + 1).padStart(2, '0');
      const name = document.createElement('span'); name.className = 'rank-name'; name.textContent = user.name;
      const points = document.createElement('span'); points.className = 'rank-points'; points.textContent = `${user.points} pts`;
      item.append(rank, name, points); list.append(item);
    });
  } catch (error) { showToast(error.message); }
}

async function loadChat() {
  try {
    const { messages } = await api(`/api/matches/${matchId}/chat`);
    const area = $('#chat-messages'); area.replaceChildren();
    if (!messages.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'Keep it friendly. Be the voice of the stands.'; area.append(empty); }
    else messages.forEach(appendChat);
  } catch (error) { message($('#chat-message'), error.message); }
}

function appendChat(item) {
  const area = $('#chat-messages');
  const empty = area.querySelector('.empty-state'); if (empty) empty.remove();
  const line = document.createElement('p'); line.className = 'chat-line';
  const name = document.createElement('strong'); name.textContent = `${item.user?.name || 'Fan'}:`;
  const text = document.createTextNode(` ${item.text}`); line.append(name, text); area.append(line);
  while (area.children.length > 50) area.firstElementChild.remove();
  area.scrollTop = area.scrollHeight;
}

function setSignedIn(user) {
  currentUser = user;
  $('#auth-open').classList.toggle('is-hidden', Boolean(user));
  const menu = $('#user-menu'); menu.classList.toggle('is-hidden', !user); menu.textContent = user ? `${user.name} · sign out` : '';
  $('#chat-auth-hint').textContent = user ? `Signed in as ${user.name}` : 'Sign in to join';
}

$('#auth-open').addEventListener('click', () => $('#auth-dialog').showModal());
$('#user-menu').addEventListener('click', () => { sessionStorage.removeItem(tokenKey); token = null; setSignedIn(null); showToast('Signed out.'); });
document.querySelectorAll('[data-auth-mode]').forEach(button => button.addEventListener('click', () => {
  authMode = button.dataset.authMode;
  document.querySelectorAll('[data-auth-mode]').forEach(item => item.classList.toggle('selected', item === button));
  $('#name-field').classList.toggle('is-hidden', authMode !== 'signup');
  $('#auth-password').autocomplete = authMode === 'signup' ? 'new-password' : 'current-password';
  $('#auth-submit').textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
  $('#auth-title').textContent = authMode === 'signup' ? 'Create your account' : 'Sign in to Krikbuzz';
  message($('#auth-message'), '');
}));

$('#auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  const payload = { email: $('#auth-email').value, password: $('#auth-password').value };
  if (authMode === 'signup') payload.name = $('#auth-name').value;
  try {
    const result = await api(`/api/auth/${authMode === 'signup' ? 'signup' : 'login'}`, { method: 'POST', body: JSON.stringify(payload) });
    token = result.token; sessionStorage.setItem(tokenKey, token); setSignedIn(result.user); $('#auth-dialog').close();
    message($('#auth-message'), ''); showToast(`Welcome, ${result.user.name}.`); loadChat(); refreshLeaderboard();
  } catch (error) { message($('#auth-message'), error.message); }
});

document.querySelectorAll('.bucket').forEach(button => button.addEventListener('click', () => {
  predictionBucket = button.dataset.bucket;
  document.querySelectorAll('.bucket').forEach(item => { item.classList.toggle('selected', item === button); item.setAttribute('aria-pressed', String(item === button)); });
}));

$('#predict-button').addEventListener('click', async () => {
  if (!token) { $('#auth-dialog').showModal(); message($('#auth-message'), 'Sign in to make a prediction.'); return; }
  const over = ballHistory.length ? Number(ballHistory.at(-1).over) + 1 : 1;
  try {
    await api(`/api/matches/${matchId}/predictions`, { method: 'POST', body: JSON.stringify({ innings: currentInnings, over, bucket: predictionBucket }) });
    message($('#prediction-message'), `Prediction locked for innings ${currentInnings}, over ${over}.`); refreshLeaderboard();
  } catch (error) { message($('#prediction-message'), error.message); }
});

$('#chat-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!token) { $('#auth-dialog').showModal(); message($('#auth-message'), 'Sign in to join the fan chat.'); return; }
  const input = $('#chat-text');
  try { await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: JSON.stringify({ text: input.value }) }); input.value = ''; message($('#chat-message'), ''); }
  catch (error) { message($('#chat-message'), error.message); }
});

$('#ask-form').addEventListener('submit', async event => {
  event.preventDefault();
  const wrap = $('#ask-answer-wrap');
  const answer = $('#ask-answer');
  wrap.classList.remove('is-hidden');
  answer.textContent = 'Checking stored match facts…';
  try { const result = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: JSON.stringify({ question: $('#ask-question').value }) }); answer.textContent = result.answer; }
  catch (error) { answer.textContent = error.message; }
});

$('#ask-dismiss').addEventListener('click', () => {
  $('#ask-answer-wrap').classList.add('is-hidden');
});

$('#ask-minimize').addEventListener('click', () => {
  const dock = $('#ask-dock');
  const minimized = dock.classList.toggle('is-minimized');
  const btn = $('#ask-minimize');
  btn.setAttribute('aria-expanded', String(!minimized));
  btn.setAttribute('aria-label', minimized ? 'Open Ask the match' : 'Minimize Ask the match');
  btn.textContent = minimized ? '+' : '–';
});

$('#feed-toggle').addEventListener('click', () => {
  feedExpanded = !feedExpanded;
  renderFeedList();
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    $('#ask-answer-wrap').classList.add('is-hidden');
  }
});

setSignedIn(null);
if (token) {
  try { const { user } = await api('/api/auth/me'); setSignedIn(user); }
  catch { sessionStorage.removeItem(tokenKey); token = null; }
}
await loadHistory().catch(error => {
  $('#match-status').textContent = 'Feed unavailable';
  feedList.replaceChildren();
  const state = document.createElement('div'); state.className = 'empty-state';
  const copy = document.createElement('p'); copy.textContent = `Could not load the live feed: ${error.message}`;
  const retry = document.createElement('button'); retry.className = 'button primary'; retry.textContent = 'Retry';
  retry.addEventListener('click', () => loadHistory().catch(() => { copy.textContent = 'The feed is still unavailable. Check the server and try again.'; }));
  state.append(copy, retry); feedList.append(state);
});
loadSummaries();
connectSocket();
loadChat();
refreshLeaderboard();
setInterval(refreshLeaderboard, 15000);
