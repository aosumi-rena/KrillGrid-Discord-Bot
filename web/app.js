import { DiscordSDK } from '@discord/embedded-app-sdk';
import '@fontsource/pixelify-sans/latin-600.css';
import './app.css';
import { createOcean } from './ocean.js';
import { createSounds } from './sounds.js';

const frameParams = new URLSearchParams(location.search);
const discordMobile = frameParams.has('frame_id') && frameParams.get('platform') === 'mobile';
if (discordMobile) {
  document.documentElement.dataset.discordMobile = '';
}

const element = (id) => document.getElementById(id);
const scene = element('scene');
const form = element('answer-form');
const answer = element('answer');
const submit = element('submit');
const skip = element('skip');
const nextQuestion = element('next');
const sounds = createSounds(element('sound-toggle'));
const touchKeyboard = () => discordMobile || matchMedia('(pointer: coarse)').matches;
const views = [...document.querySelectorAll('[data-view]')];
const phases = ['surface', 'round', 'ruling', 'report'];
const formatNumber = new Intl.NumberFormat('en-US');
const formatDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const redirectSetupMessage = 'Discord sign-in needs an OAuth2 redirect set by the app owner.';
const metres = (value) => formatNumber.format(value) + ' m';
const days = (count) => count === 1 ? '1 day' : count + ' days';
const ocean = createOcean({
  panorama: element('panorama'), canvas: element('ocean-effects'),
  depth: element('depth'),
});

let config = null;
let state = null;
let session = null;
let busy = false;
let view = 'dive';
let phase = 'surface';
let clockOffset = 0;
let pausedRemaining = null;
let reading = false;
let expiredDraft = null;
let timeoutRetryAt = 0;
let logbookLoad = 0;
let connecting = false;
let retrySignIn = false;
let discord;
let signIn;

function node(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function text(id, value) {
  const target = element(id);
  const content = String(value);
  if (target.textContent !== content) target.textContent = content;
}

function badge(tier) {
  const square = node('span', 'tier-color');
  if (tier) square.style.setProperty('--rarity', tier.color);
  square.setAttribute('aria-hidden', 'true');
  return square;
}

function changeView(page) {
  view = page;
  for (const button of views) {
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  render();
  if (page === 'logbook') loadLogbook();
  if (page === 'dive') focusAnswer();
}

function focusAnswer() {
  if (phase === 'round' && !form.hidden && !submit.disabled) focusDesktop(answer);
}

function focusDesktop(control) {
  if (view === 'dive' && !touchKeyboard() && matchMedia('(pointer: fine)').matches) {
    control.focus({ preventScroll: true });
  }
}

async function api(path, body) {
  const headers = {};
  if (session) headers.Authorization = 'Bearer ' + session;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('./api/' + path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(22_000),
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'The dive station is unreachable.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function drawLegend(id) {
  const rows = Object.entries(config.tiers).filter(([key]) => key !== 'miss').map(([, tier]) => {
    const li = node('li');
    li.append(badge(tier), node('span', '', tier.label), node('span', '', '+' + metres(tier.points * config.metresPerPoint)));
    return li;
  });
  element(id).replaceChildren(...rows);
}

function drawLogs() {
  if (!config) return;
  const records = state?.results ?? [];
  const progress = [];
  for (let index = 0; index < config.rounds; index += 1) {
    const result = records[index];
    const tier = result && config.tiers[result.tier];
    const current = index === records.length;
    const row = node('li');
    if (current) row.setAttribute('aria-current', 'step');
    if (tier) row.style.setProperty('--rarity', tier.color);
    row.setAttribute('aria-label', 'Question ' + (index + 1) + ', ' + (tier?.label ?? (current ? 'current' : 'pending')));
    progress.push(row);
  }
  element('progress').replaceChildren(...progress);
}

function drawRuling() {
  const result = state.results.at(-1);
  const tier = config.tiers[result.tier];
  element('ruling').style.setProperty('--rarity', tier.color);
  text('ruling-scan', 'Question ' + state.round + ' of ' + config.rounds);
  text('tier-name', tier.label);
  element('tier').hidden = result.tier === 'miss';
  text('ruling-depth', (tier.points ? '+' : '') + metres(tier.points * config.metresPerPoint));
  text('ruling-answer', result.answer || (result.cause === 'skip' ? 'Question skipped' : 'Time’s up'));
  text('correction', result.correction ? 'Corrected from “' + result.correction + '”'
    : result.attempt ? (result.issue ?? 'Didn’t fit') + ' · “' + result.attempt + '”' : '');
  text('next', state.round === config.rounds ? 'See results' : 'Next question');
}

function drawReport() {
  text('report-depth', metres(state.points * config.metresPerPoint));
  text('report-score', state.points + ' / ' + config.maxPoints + ' points');
  text('report-streak', 'Personal streak · ' + days(state.streak));
  text('crew-streak', state.crewStreak ? 'Crew streak · ' + days(state.crewStreak) : '');
  const rows = state.results.map((result) => {
    const tier = config.tiers[result.tier];
    const li = node('li', 'report-row');
    li.append(badge(tier), node('b', '', result.answer || tier.label),
      node('small', '', tier.label + ' · +' + metres(tier.points * config.metresPerPoint)));
    return li;
  });
  element('report-list').replaceChildren(...rows);
}

function render() {
  const shownPhase = view === 'dive' ? phase : 'document';
  scene.dataset.phase = shownPhase;
  element('dive-view').hidden = view !== 'dive';
  element('logbook').hidden = view !== 'logbook';
  element('guide').hidden = view !== 'guide';
  for (const name of phases) element(name).hidden = name !== phase;
  element('dive-hud').hidden = shownPhase !== 'round' && shownPhase !== 'ruling';
  text('begin', retrySignIn ? 'Retry sign-in' : 'Start dive');
  element('begin').disabled = busy || connecting;
  nextQuestion.disabled = busy;
  if (phase === 'round') {
    text('round-label', 'Question ' + (state.round + 1) + ' of ' + config.rounds);
    text('question', state.prompt);
    updateTimer();
  }
  if (phase === 'ruling') drawRuling();
  if (phase === 'report') drawReport();
  ocean.update((state?.points ?? 0) * (config?.metresPerPoint ?? 0), shownPhase);
}

function showEdition(day) {
  element('edition').dateTime = day;
  text('edition', formatDate.format(new Date(day + 'T00:00:00Z')));
}

function useState(next, { initial = false, showNewResult = false } = {}) {
  const previous = state;
  const samePuzzle = previous?.day === next.day && previous?.edition === next.edition;
  const newRound = !samePuzzle || previous.round !== next.round || !previous.deadline;
  const newResult = showNewResult && samePuzzle && next.round > previous.round;
  state = next;
  clockOffset = next.serverTime - Date.now();
  if (next.deadline !== null) {
    if (newRound) {
      answer.value = '';
      expiredDraft = null;
      timeoutRetryAt = 0;
    }
    phase = 'round';
  } else if (newResult) phase = 'ruling';
  else if (next.round === config.rounds) phase = 'report';
  else phase = next.round > 0 ? 'ruling' : 'surface';
  if (initial) ocean.update(state.points * config.metresPerPoint, phase, { instant: true });
  showEdition(next.day);
  text('surface-status', '');
  text('round-status', next.notice ?? '');
  text('ruling-status', '');
  drawLogs();
  render();
  if (newRound) focusAnswer();
}

async function play(action, extra = {}) {
  if (busy || !state || (reading && phase === 'round' && ['answer', 'skip', 'timeout'].includes(action))) return;
  if (action !== 'timeout') sounds.unlock();
  const checking = action === 'answer' || action === 'timeout';
  if (checking) pausedRemaining = Math.max(0, state.deadline - (Date.now() + clockOffset));
  busy = true;
  const status = phase === 'surface' ? 'surface-status' : phase === 'ruling' ? 'ruling-status'
    : 'round-status';
  const checkingMessage = action === 'timeout' ? (extra.answer ? 'Checking your last answer…' : '') : 'Checking…';
  text(status, checking ? checkingMessage : '');
  render();
  try {
    const payload = { day: state.day, edition: state.edition, round: state.round, ...extra };
    const data = await api(action, payload);
    pausedRemaining = null;
    useState(data, { showNewResult: true });
    if (data.day === payload.day && data.edition === payload.edition) {
      if (data.round > payload.round) {
        const tier = data.results.at(-1).tier;
        sounds.play(tier === 'miss' ? 'empty' : tier === 'trench' || tier === 'lantern' ? 'rare' : 'accepted');
      } else if (action === 'round' && data.deadline !== null) sounds.play('dive');
      else if (action === 'answer' && data.notice) sounds.play('retry');
    }
  } catch (error) {
    text(status, error.message);
    if (error.status === 401 || error.status === 403) {
      session = null;
      state = null;
      phase = 'surface';
      retrySignIn = true;
      element('surface').dataset.connection = 'failed';
      text('surface-status', error.message);
      drawLogs();
    }
    if (action === 'timeout') timeoutRetryAt = Date.now() + 1000;
  } finally {
    pausedRemaining = null;
    busy = false;
    render();
    if (action === 'round') focusAnswer();
    if (phase === 'ruling' && ['answer', 'timeout', 'skip'].includes(action)) {
      focusDesktop(nextQuestion);
    }
    if (phase === 'round' && action === 'answer' && state?.notice && !touchKeyboard()
        && answer.value.trim() === extra.answer) {
      focusAnswer();
      if (document.activeElement === answer) answer.select();
    }
  }
}

function updateTimer() {
  const serverNow = Date.now() + clockOffset;
  const readRemaining = state.opensAt ? state.opensAt - serverNow : 0;
  reading = readRemaining > 0;
  const remaining = pausedRemaining ?? state.deadline - serverNow;
  const seconds = Math.max(0, Math.ceil((reading ? readRemaining : remaining) / 1000));
  const proportion = Math.max(0, Math.min(1, remaining / (config.roundSeconds * 1000)));
  text('timer-prefix', reading ? 'Starts in ' : '');
  text('time-left', seconds);
  const urgent = String(!reading && seconds <= 6);
  element('timer').dataset.urgent = urgent;
  element('time-bar').parentElement.dataset.urgent = urgent;
  element('time-bar').style.setProperty('--remaining', String(proportion));
  const locked = reading || busy || remaining <= 0;
  if (form.hidden !== reading) form.hidden = reading;
  if (submit.disabled !== locked) submit.disabled = locked;
  if (skip.disabled !== locked) skip.disabled = locked;
  return remaining;
}

function tick() {
  if (!state?.deadline || phase !== 'round') return;
  const wasReading = reading;
  const remaining = updateTimer();
  if (wasReading && !reading) focusAnswer();
  if (remaining > 0 || busy) return;
  expiredDraft ??= answer.value.trim();
  if (Date.now() >= timeoutRetryAt) play('timeout', { answer: expiredDraft });
}

async function loadLogbook() {
  const stamp = ++logbookLoad;
  text('logbook-status', 'Loading your dives…');
  try {
    await ensureSignIn();
    const { stats, standings, standingsIncomplete } = await api('logbook');
    if (stamp !== logbookLoad) return;
    text('logbook-status', standingsIncomplete ? 'Some Discord usernames couldn’t be loaded. Reopen Stats to retry.' : '');
    const entries = [
      ['Dives completed', stats.completed],
      ['Current streak', days(stats.active_streak)],
      ['Best streak', days(stats.best_streak ?? 0)],
      ['Deepest dive', metres((stats.best_points ?? 0) * config.metresPerPoint)],
    ];
    element('logbook-stats').replaceChildren(...entries.map(([label, value]) => {
      const row = node('div');
      row.append(node('dt', '', label), node('dd', '', value));
      return row;
    }));
    const board = standings.map((item) => {
      const row = node('li', '', item.username + ' · ' + metres(item.points * config.metresPerPoint));
      row.value = item.rank;
      return row;
    });
    element('standings').replaceChildren(...(board.length || standingsIncomplete ? board : [node('li', '', 'No results posted today.')]));
  } catch (error) {
    if (stamp === logbookLoad) text('logbook-status', error.message);
  }
}

async function connectDiscord({ appId, oauthRedirectReady }) {
  if (!frameParams.has('frame_id')) {
    throw new Error('Run /krillgrid in Discord to join the dive.');
  }
  if (!appId) throw new Error('This Activity is waiting for its Discord configuration.');
  if (oauthRedirectReady === false) throw new Error(redirectSetupMessage);
  discord ??= new DiscordSDK(appId, { disableConsoleLogOverride: true });
  let timeout;
  try {
    await Promise.race([discord.ready(), new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('Discord couldn’t connect. Reopen the Activity.')), 10_000);
    })]);
  } finally {
    clearTimeout(timeout);
  }
  const { code } = await discord.commands.authorize({
    client_id: appId, response_type: 'code', state: '', prompt: 'none', scope: ['identify'],
  });
  const { ticket, accessToken } = await api('discord/exchange', { code, instanceId: discord.instanceId });
  const identity = await discord.commands.authenticate({ access_token: accessToken });
  if (!identity) throw new Error('Discord couldn’t authenticate the Activity.');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      session = (await api('discord/connect', { ticket })).session;
      return;
    } catch (error) {
      if (error.status !== 403 || attempt === 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
}

async function loadConfig() {
  config = await api('config');
  showEdition(config.day);
  const zoneLabel = config.timeZone === 'Asia/Singapore' ? 'UTC+8' : config.timeZone;
  text('reset-label', 'New questions at midnight ' + zoneLabel + '.');
  answer.maxLength = config.answerLength;
  drawLegend('guide-tiers');
  drawLogs();
}

async function ensureSignIn() {
  if (!config) await loadConfig();
  if (config.preview || session) return;
  signIn ??= (async () => {
    await loadConfig();
    await connectDiscord(config);
  })().finally(() => { signIn = null; });
  await signIn;
}

function signInError(error) {
  element('surface').dataset.connection = 'failed';
  retrySignIn = new URLSearchParams(location.search).has('frame_id');
  const message = error.message ?? '';
  if (message === redirectSetupMessage || /redirect[_ ]uri/i.test(message)) {
    text('surface-status', redirectSetupMessage);
  } else if (/oauth2|invalid_request/i.test(message)) {
    text('surface-status', 'Discord sign-in failed. Try signing in again.');
  } else {
    text('surface-status', message || 'KrillGrid couldn’t connect. Try again.');
  }
}

async function load() {
  connecting = true;
  render();
  try {
    await loadConfig();
  } catch (error) {
    signInError(error);
  } finally {
    connecting = false;
    render();
  }
}

async function startDive() {
  if (connecting) return;
  sounds.unlock();
  connecting = true;
  retrySignIn = false;
  element('surface').dataset.connection = 'connecting';
  text('surface-status', 'Connecting to Discord…');
  render();
  try {
    await ensureSignIn();
    if (!state) useState(await api('state'), { initial: true });
    element('surface').dataset.connection = 'ready';
    if (phase === 'surface') await play('round');
    if (view === 'logbook') void loadLogbook();
  } catch (error) {
    signInError(error);
  } finally {
    connecting = false;
    render();
  }
}

function fitMobileViewport() {
  const viewport = window.visualViewport;
  if (!viewport || !touchKeyboard()) return;
  const root = document.documentElement;
  let frame = 0;
  let width = 0;
  let restingHeight = 0;
  let appliedHeight = 0;
  let artworkLocked = false;

  function measure() {
    frame = 0;
    if (viewport.scale !== 1 || viewport.height <= 0) return;
    const height = Math.round(viewport.height);
    const nextWidth = Math.round(viewport.width);
    const typing = document.activeElement === answer;
    if (width !== nextWidth || (!typing && (!artworkLocked || height >= restingHeight - 3))) {
      width = nextWidth;
      restingHeight = height;
      artworkLocked = false;
      scene.style.removeProperty('--ocean-height');
    }
    if (typing && !artworkLocked) {
      artworkLocked = true;
      scene.style.setProperty('--ocean-height', scene.clientHeight + 'px');
    }
    if (height !== appliedHeight) {
      appliedHeight = height;
      root.style.setProperty('--available-height', height + 'px');
    }
    root.toggleAttribute('data-keyboard-open', artworkLocked && restingHeight - height >= 90);
  }

  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
  viewport.addEventListener('resize', schedule);
  answer.addEventListener('focus', schedule);
  answer.addEventListener('blur', schedule);
  measure();
}

for (const button of views) button.addEventListener('click', () => changeView(button.dataset.view));
for (const button of document.querySelectorAll('[data-back]')) button.addEventListener('click', () => changeView('dive'));
element('begin').addEventListener('click', startDive);
nextQuestion.addEventListener('click', () => {
  if (state.round !== config.rounds) play('round');
  else {
    sounds.unlock();
    sounds.play('complete');
    phase = 'report';
    render();
  }
});
skip.addEventListener('click', () => play('skip'));
submit.addEventListener('pointerdown', (event) => {
  if (event.button === 0 && touchKeyboard() && document.activeElement === answer) event.preventDefault();
});
answer.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  if (!event.repeat && !submit.disabled) form.requestSubmit(submit);
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (submit.disabled || form.hidden) return;
  const draft = answer.value.trim();
  if (draft) play('answer', { answer: draft });
  else text('round-status', 'Enter one answer before sending.');
});
setInterval(tick, 75);
fitMobileViewport();
load();
