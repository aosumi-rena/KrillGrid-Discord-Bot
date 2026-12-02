import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createActivityAuth, HttpError } from './activity-auth.js';
import { formatAnswer } from './answer-format.js';
import { MAX_ANSWER, MAX_POINTS, METRES_PER_POINT, ROUNDS, TIERS } from './puzzles.js';
import { root } from './config.js';

export const descentGraceMs = 2500;
const staticRoot = join(root, 'dist');
const mime = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  webp: 'image/webp', png: 'image/png', woff: 'font/woff', woff2: 'font/woff2', svg: 'image/svg+xml',
};
const publicTiers = Object.fromEntries(Object.entries(TIERS).map(([key, { label, points, tile, color }]) =>
  [key, { label, points, tile, color: '#' + color.toString(16).padStart(6, '0') }]));
const previewPlayer = { user: 'preview-diver', channel: 'preview-dive' };
const csp = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:",
  "font-src 'self'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'",
  'frame-ancestors https://discord.com https://*.discord.com https://discordapp.com https://*.discordapp.com https://*.discordsays.com',
].join('; ');

function sendJson(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Send a JSON request.');
  }
  const limit = 4096;
  if (Number(request.headers['content-length']) > limit) throw new HttpError(413, 'Request is too large.');
  let length = 0;
  const chunks = [];
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw new HttpError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new HttpError(400, 'Invalid request.');
  }
}

function view(state, config, store, now) {
  const { dive, edition, questions, notice, channel } = state;
  const results = dive.results.map((result, index) => result.answer
    ? { ...result, answer: formatAnswer(result.answer, questions[index]) } : result);
  return {
    day: dive.day, edition, round: dive.round, points: dive.points, results,
    opensAt: dive.answer_opens, deadline: dive.deadline, serverTime: now(),
    streak: dive.streak, crewStreak: store.crew(channel, dive.day)?.streak ?? null,
    prompt: dive.deadline !== null ? questions[dive.round]?.prompt : null,
    notice,
    timeZone: config.timeZone,
  };
}

export function createActivityServer({ config, game, store, bot, preview = false, now = Date.now, auth: suppliedAuth }) {
  const auth = suppliedAuth ?? createActivityAuth({ config, bot, now });
  const busy = new Set();
  const staticFiles = new Map();

  async function staticPage(path, request, response) {
    const name = path === '/' ? 'index.html' : path.slice(1);
    if (name.includes('..') || !/^(?:index\.html|app\.(js|css)|assets\/[a-zA-Z0-9_./-]+)$/.test(name)) {
      throw new HttpError(404, 'Page not found.');
    }
    const type = mime[name.split('.').at(-1)];
    if (!type) throw new HttpError(404, 'Page not found.');
    if (!staticFiles.has(name)) {
      try {
        staticFiles.set(name, await readFile(join(staticRoot, name)));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        throw new HttpError(404, 'Page not found.');
      }
    }
    const bytes = staticFiles.get(name);
    response.writeHead(200, {
      'Content-Type': type, 'Content-Length': bytes.length, 'Content-Security-Policy': csp,
      'Cache-Control': name.startsWith('assets/') ? 'public, max-age=3600' : 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : bytes);
  }

  async function handle(request, response) {
    const receivedAt = now();
    const path = new URL(request.url, 'http://localhost').pathname;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (!path.startsWith('/api/')) {
      if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
      await staticPage(path, request, response);
      return;
    }
    const method = request.method;
    if (method === 'GET' && path === '/api/config') {
      const appId = config.discordSecret ? bot.scope()?.appId ?? null : null;
      const oauthRedirectReady = !preview && appId ? await bot.oauthRedirectReady?.() ?? null : null;
      sendJson(response, 200, {
        appId, oauthRedirectReady, preview, tiers: publicTiers,
        rounds: ROUNDS, maxPoints: MAX_POINTS, metresPerPoint: METRES_PER_POINT,
        roundSeconds: config.roundSeconds, answerLength: MAX_ANSWER, day: game.today(), timeZone: config.timeZone,
      });
      return;
    }
    if (method === 'POST' && path === '/api/discord/exchange' && !preview) {
      sendJson(response, 200, await auth.exchange(await readJson(request)));
      return;
    }
    if (method === 'POST' && path === '/api/discord/connect' && !preview) {
      const { ticket } = await readJson(request);
      sendJson(response, 200, await auth.connect(ticket));
      return;
    }

    const routes = new Set(['GET /api/state', 'GET /api/logbook', 'POST /api/round', 'POST /api/answer', 'POST /api/skip', 'POST /api/timeout']);
    if (!routes.has(method + ' ' + path)) throw new HttpError(404, 'Page not found.');
    const player = preview ? previewPlayer : await auth.player(request.headers.authorization);
    const day = game.today();
    const { user, channel } = player;
    if (path === '/api/logbook') {
      const entries = store.standings(day);
      const names = await Promise.allSettled(entries.map(async (entry, index) => {
        const username = entry.user === user && player.username
          ? player.username : await bot.username(entry.user);
        if (typeof username !== 'string' || !username) throw new Error('Discord username unavailable.');
        return { username, rank: index + 1, points: entry.points };
      }));
      const standings = names.flatMap((name) => name.status === 'fulfilled' ? [name.value] : []);
      sendJson(response, 200, { stats: store.stats(day, user), standings, standingsIncomplete: standings.length !== entries.length });
      return;
    }

    const body = method === 'POST' ? await readJson(request) : null;
    if (busy.has(user)) throw new HttpError(409, 'Your answer is still being checked.');
    busy.add(user);
    try {
      let state = game.context(day, user, channel);
      const current = body?.day === day && body.edition === state.edition && body.round === state.dive.round;
      const deadline = state.dive.deadline;
      if (current && path === '/api/timeout') {
        if (deadline !== null && receivedAt >= deadline) {
          const draft = validAnswer(body, { optional: true });
          state = draft && receivedAt <= deadline + descentGraceMs
            ? await game.submit(state, draft, receivedAt, { final: true })
            : game.expire(state, receivedAt);
        }
      } else if (current && path === '/api/answer' && deadline !== null) {
        state = receivedAt > deadline + descentGraceMs
          ? game.expire(state, receivedAt)
          : await game.submit(state, validAnswer(body), receivedAt, { final: receivedAt >= deadline });
      } else {
        state = game.expire(state, receivedAt - descentGraceMs);
        if (current && !state.changed && state.dive.round < ROUNDS) {
          if (path === '/api/round') state = game.startRound(state);
          if (path === '/api/skip') state = game.skip(state, receivedAt);
        }
      }
      sendJson(response, 200, view(state, config, store, now));
      if (!preview && state.dive.round === ROUNDS) bot.announce(state.dive);
    } finally {
      busy.delete(user);
    }
  }

  return createServer({ requestTimeout: 25_000, headersTimeout: 10_000 }, (request, response) => {
    handle(request, response).catch((error) => {
      if (!(error instanceof HttpError)) console.error('Activity request failed.', error.code ?? error.name);
      if (!response.headersSent) {
        sendJson(response, error.status ?? 500, { error: error.status ? error.message : 'The dive could not be loaded.' });
      }
    });
  });
}

function validAnswer(body, { optional = false } = {}) {
  if (typeof body.answer !== 'string' || body.answer.length > MAX_ANSWER || (!optional && !body.answer.trim())) {
    throw new HttpError(400, 'Enter one answer before sending.');
  }
  return body.answer.trim();
}
