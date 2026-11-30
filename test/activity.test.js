import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { createActivityAuth } from '../src/activity-auth.js';
import { createActivityServer, descentGraceMs } from '../src/activity-server.js';
import { handleLaunchInteraction } from '../src/bot.js';
import { loadConfig } from '../src/config.js';
import { createGame } from '../src/game.js';
import { loadPuzzles } from '../src/puzzles.js';
import { loadSpeller } from '../src/spelling.js';
import { openStore } from '../src/store.js';

const appId = '134111111111111111';
const guildId = '134222222222222222';
const channelId = '134333333333333333';
const user = '134444444444444444';
const instanceId = 'i-134555555555555555-gc-' + guildId + '-' + channelId;
const bot = { scope: () => ({ appId, guildId }) };
const config = loadConfig({ DISCORD_TOKEN: 'test-bot', DISCORD_CLIENT_SECRET: 'test-client-secret' });

test('the command answers while OAuth is pending and launches after setup', async () => {
  const replies = [];
  let launches = 0;
  const interaction = {
    guildId,
    commandName: 'krillgrid',
    isChatInputCommand: () => true,
    isButton: () => false,
    reply: async (response) => { replies.push(response); },
    launchActivity: async () => { launches += 1; },
  };
  await handleLaunchInteraction(interaction, { scopedGuild: guildId, discordSecret: '' });
  assert.equal(launches, 0);
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /DISCORD_CLIENT_SECRET/);
  assert.equal(replies[0].flags, 64);
  await handleLaunchInteraction(interaction, { scopedGuild: '134999999999999999', discordSecret: '' });
  assert.match(replies[1].content, /configured server/);
  await handleLaunchInteraction(interaction, { scopedGuild: guildId, discordSecret: 'test-client-secret' });
  assert.equal(launches, 1);
  assert.equal(replies.length, 2);
});

test('only a verified member in the selected Discord instance gets a play session', async () => {
  let selectedGuild = '134000000000000000';
  let member = false;
  let present = false;
  let calls = 0;
  let time = 0;
  const auth = createActivityAuth({ config, bot, now: () => time, request: async (url, request) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/activity-instances/' + instanceId)) {
      assert.equal(request.headers.Authorization, 'Bot test-bot');
      return Response.json({
        application_id: appId, location: { guild_id: selectedGuild, channel_id: channelId, kind: 'gc' },
        users: present ? [user] : [],
      });
    }
    if (path.endsWith('/oauth2/token')) {
      calls += 1;
      assert.equal(request.body.get('client_secret'), 'test-client-secret');
      assert.equal(request.body.get('code'), 'test-code');
      return Response.json({ access_token: 'test-access' });
    }
    if (path.endsWith('/users/@me')) return Response.json({ id: user, username: 'actual-name' });
    if (path.endsWith('/guilds/' + guildId + '/members/' + user)) {
      return member ? Response.json({ user: { id: user } }) : new Response('', { status: 404 });
    }
    assert.fail('Unexpected Discord request');
  } });
  const exchange = () => auth.exchange({ code: 'test-code', instanceId });
  await assert.rejects(exchange, { status: 403 });
  assert.equal(calls, 0);
  selectedGuild = guildId;
  await assert.rejects(exchange, { status: 403 });
  member = true;
  const { ticket, accessToken } = await exchange();
  assert.equal(accessToken, 'test-access');
  await assert.rejects(() => auth.connect(ticket), { status: 403 });
  present = true;
  const { session } = await auth.connect(ticket);
  await assert.rejects(() => auth.connect(ticket), { status: 401 });
  assert.equal((await auth.player('Bearer ' + session)).channel, channelId);
  assert.equal((await auth.player('Bearer ' + session)).username, 'actual-name');
  time += 61_000;
  present = false;
  await assert.rejects(() => auth.player('Bearer ' + session), { status: 403 });
});

test('the web API waits for Start and judges the draft sent at zero', async (t) => {
  let time = Date.parse('2030-01-01T01:00:00Z');
  const now = () => time;
  const puzzles = loadPuzzles(config.puzzlePath);
  const speller = await loadSpeller(join(config.dataDir, 'spelling'));
  const store = openStore(':memory:');
  const game = createGame({ config, puzzles, store, speller, decide: () => assert.fail('Paid judge called'), now });
  const server = createActivityServer({ config, game, store, bot, preview: true, now });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function api(path, body) {
    const response = await fetch(origin + '/api/' + path, body && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const initial = await api('state');
  assert.equal(initial.prompt, null);
  assert.equal(initial.questions, undefined);
  const body = (state, extra) => ({ day: state.day, edition: state.edition, round: state.round, ...extra });
  assert.equal((await api('round', body(initial, { edition: 'old' }))).deadline, null);
  assert.equal((await api('state')).deadline, null);
  const round = await api('round', body(initial));
  assert.equal(round.prompt, 'Name a way to join two pieces of fabric.');
  assert.equal(round.opensAt - round.serverTime, 3000);
  assert.equal(round.deadline - round.opensAt, config.roundSeconds * 1000);
  assert.equal((await api('answer', body(round, { answer: 'sewing' }))).round, 0);
  assert.equal((await api('skip', body(round))).round, 0);
  assert.equal((await api('timeout', body(round, { answer: 'sewing' }))).round, 0);
  time = round.deadline + descentGraceMs / 2;
  const scored = await api('timeout', body(round, { answer: 'sewwing' }));
  assert.equal(scored.round, 1);
  assert.equal(scored.results[0].answer, 'sewing');
  const next = await api('round', body(scored));
  assert.match(next.prompt, /rolls downhill/);
  time = next.deadline;
  const expired = await api('timeout', body(next, { answer: '' }));
  assert.equal(expired.round, 2);
  assert.equal(expired.results[1].cause, 'timeout');
});

test('the web API queues every finished dive and shows verified usernames in Stats', async (t) => {
  let time = Date.parse('2030-01-01T01:00:00Z');
  const now = () => time;
  const puzzles = loadPuzzles(config.puzzlePath);
  const speller = await loadSpeller(join(config.dataDir, 'spelling'));
  const store = openStore(':memory:');
  const game = createGame({ config, puzzles, store, speller, decide: () => assert.fail('Paid judge called'), now });
  const sent = [];
  const server = createActivityServer({
    config, game, store, now,
    auth: { player: (user) => ({ user, channel: channelId, ...(user === 'second' ? { username: 'coral' } : {}) }) },
    bot: {
      ...bot,
      username(user) {
        assert.equal(user, 'first');
        return 'octopus';
      },
      announce(dive) {
        const report = store.pendingReport(dive.day, dive.user);
        if (report) {
          sent.push(report);
          store.markReported(report);
        }
      },
    },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  for (const player of ['first', 'second']) {
    async function api(path, state) {
      const headers = { Authorization: player };
      if (state) headers['Content-Type'] = 'application/json';
      const response = await fetch(origin + '/api/' + path, {
        method: state ? 'POST' : 'GET', headers,
        body: state ? JSON.stringify({ day: state.day, edition: state.edition, round: state.round }) : undefined,
      });
      assert.equal(response.status, 200);
      return response.json();
    }
    let state = await api('state');
    for (let i = 0; i < 7; i += 1) {
      const round = await api('round', state);
      time = round.opensAt;
      state = await api('skip', round);
    }
    assert.equal(state.round, 7);
    assert.equal(sent.at(-1).user, player);
    assert.equal(sent.at(-1).channel, channelId);
    await api('state');
    if (player === 'second') {
      const { standings, standingsIncomplete } = await api('logbook');
      assert.deepEqual(new Set(standings.map(({ username }) => username)), new Set(['octopus', 'coral']));
      assert.equal(standingsIncomplete, false);
    }
  }
  assert.equal(sent.length, 2);
});
