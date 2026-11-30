import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { createDecider } from '../src/decision.js';
import { createGame } from '../src/game.js';
import { publicCard } from '../src/bot.js';
import { dateKey, loadPuzzles, READ_SECONDS, ROUNDS } from '../src/puzzles.js';
import { loadSpeller } from '../src/spelling.js';
import { openStore } from '../src/store.js';

const config = loadConfig({
  DECISION_API_KEY: 'test-key',
  ROUND_SECONDS: '35',
});
const puzzles = loadPuzzles(config.puzzlePath);
const speller = await loadSpeller(join(config.dataDir, 'spelling'));
const day = '2030-01-01';
const tomorrow = '2030-01-02';
const channel = 'test-channel';
const readMs = READ_SECONDS * 1000;

function setup(t, decide = async () => assert.fail('A curated or cached guess called the judge')) {
  let time = Date.parse(day + 'T01:00:00Z');
  const store = openStore(':memory:');
  t.after(() => store.close());
  const game = createGame({ config, puzzles, store, speller, decide, now: () => time });
  return { store, game, jump: (ms) => { time += ms; } };
}

test('shares the daily slate and scores a corrected curated answer once', async (t) => {
  const { game, jump } = setup(t);
  const state = game.context(game.today(), 'player1', channel);
  const peer = game.context(game.today(), 'player2', channel);
  assert.equal(state.questions.length, ROUNDS);
  assert.deepEqual(state.questions, peer.questions);
  const opened = game.startRound(state);
  assert.ok(opened.dive.deadline > 0);
  jump(readMs - 1);
  assert.equal((await game.submit(opened, 'sewwing')).dive.round, 0);
  assert.equal(game.skip(opened).dive.round, 0);
  jump(1);
  const scored = await game.submit(opened, 'sewwing');
  assert.equal(scored.dive.round, 1);
  assert.deepEqual(scored.dive.results[0], { tier: 'drift', answer: 'sewing', correction: 'sewwing' });
  const stale = await game.submit(opened, 'sewing');
  assert.equal(stale.changed, false);
  assert.equal(stale.dive.points, 1);
});

test('invalid answers permit another attempt and timing out advances exactly one scan', async (t) => {
  const { game, jump } = setup(t, async () => ({ tier: 'miss', answer: '' }));
  const state = game.startRound(game.context(day, 'player1', channel));
  jump(readMs);
  const rejected = await game.submit(state, 'pocket compass');
  assert.equal(rejected.dive.round, 0);
  assert.match(rejected.notice, /didn’t fit/);
  jump(36_000);
  const expired = await game.submit(rejected, 'sewing');
  assert.equal(expired.dive.round, 1);
  assert.equal(expired.dive.results[0].cause, 'timeout');
  assert.equal(game.expire(expired).dive.round, 1);
});

test('a slow rejection preserves all the time left when the answer was submitted', async (t) => {
  let resolveJudge;
  const pending = new Promise((resolve) => { resolveJudge = resolve; });
  const { game, store, jump } = setup(t, () => pending);
  const opened = game.startRound(game.context(day, 'player1', channel));
  jump(readMs + 25_000);
  const ruling = game.submit(opened, 'wrench');
  const checking = store.readDive(day, 'player1');
  assert.equal(checking.deadline - checking.check_started, 10_000);
  jump(45_000);
  assert.equal(game.expire({ ...opened, dive: checking }).dive.round, 0);
  resolveJudge({ tier: 'miss', answer: '' });
  const rejected = await ruling;
  assert.equal(rejected.dive.round, 0);
  assert.equal(rejected.dive.check_started, null);
  assert.equal(rejected.dive.deadline - opened.dive.deadline, 45_000);
  jump(9_999);
  assert.equal(game.expire(rejected).dive.round, 0);
  jump(1);
  assert.equal(game.expire(rejected).dive.round, 1);
});

test('deduplicates concurrent rulings and caches completed checks', async (t) => {
  let count = 0;
  let resolveJudge;
  const pending = new Promise((resolve) => { resolveJudge = resolve; });
  const { game, jump } = setup(t, async () => { count += 1; return pending; });
  const open = (user) => game.startRound(game.context(day, user, channel));
  const [player1, player2, player3] = ['player1', 'player2', 'player3'].map(open);
  jump(readMs);
  const first = game.submit(player1, 'hem tape');
  const second = game.submit(player2, 'Hem Tape!');
  resolveJudge({ tier: 'vent', answer: 'hem tape' });
  const results = await Promise.all([first, second]);
  assert.equal(count, 1);
  assert.deepEqual(results[0].dive.results, results[1].dive.results);
  assert.equal((await game.submit(player3, 'hem tape')).dive.points, 6);
  assert.equal(count, 1);
});

test('new answers reach the provider beyond the former request caps', async (t) => {
  let calls = 0;
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const { game, jump } = setup(t, () => { calls += 1; return pending; });
  const open = (user) => game.startRound(game.context(day, user, channel));
  const players = Array.from({ length: 12 }, (_, i) => open('player' + i));
  jump(readMs);
  const simultaneous = players.map((state, i) => game.submit(state, 'sample guess ' + i));
  assert.equal(calls, 12);
  release({ tier: 'miss', answer: '' });
  let [state] = await Promise.all(simultaneous);
  for (let i = 12; i < 162; i += 1) {
    state = await game.submit(state, 'sample guess ' + i);
    assert.match(state.notice, /didn’t fit/);
  }
  assert.equal(calls, 162);
});

test('tracks personal and same-channel crew streaks and ignores zero-score runs', async (t) => {
  const { game, store, jump } = setup(t);
  const finish = async (date, user, score) => {
    let current = game.context(date, user, channel);
    const open = () => {
      current = game.startRound(current);
      jump(readMs);
    };
    if (score) {
      open();
      current = await game.submit(current, current.questions[0].answers[0].name);
    }
    while (current.dive.round < ROUNDS) {
      open();
      current = game.skip(current);
    }
    return current.dive;
  };
  const finished = await finish(day, 'player1', true);
  assert.equal(finished.streak, 1);
  const card = publicCard(finished, 'player1', 1);
  assert.match(card.embeds[0].toJSON().title, /crew streak/);
  assert.equal(card.components[0].toJSON().components[0].custom_id, 'kg:launch');
  assert.equal((await finish(day, 'player2', true)).streak, 1);
  assert.equal(store.crew(channel, day).finisher, 'player1');
  const queued = store.dueReports(Number.MAX_SAFE_INTEGER);
  assert.deepEqual(queued.map(({ user }) => user).sort(), ['player1', 'player2']);
  store.markReported(queued[0]);
  store.markReported(queued[0]);
  assert.equal(store.standings(day).length, 1);
  jump(86_400_000);
  assert.equal((await finish(game.today(), 'player1', true)).streak, 2);
  assert.equal((await finish(game.today(), 'player2', false)).streak, 0);
  assert.equal(store.crew(channel, game.today()).streak, 2);
  assert.equal(store.stats(game.today(), 'player2').active_streak, 0);
});

test('the daily puzzle rolls over at midnight UTC+8', () => {
  assert.equal(dateKey(config.timeZone, new Date(day + 'T15:59:59.999Z')), day);
  assert.equal(dateKey(config.timeZone, new Date(day + 'T16:00:00Z')), tomorrow);
});

test('resetting one puzzle replaces its slate and archives its active runs', async (t) => {
  const { game, store } = setup(t);
  const current = game.startRound(game.context(day, 'player1', channel));
  const other = game.startRound(game.context(tomorrow, 'player1', channel));
  const [first, ...rest] = puzzles.forDay(tomorrow);
  const next = [{ ...first, prompt: 'What could you use to attach a patch to a jacket?' }, ...rest];
  assert.deepEqual(store.resetEdition(day, next, Date.now()), { changed: true, runs: 1 });
  const replacement = game.context(day, 'player1', channel);
  assert.notEqual(replacement.edition, current.edition);
  assert.deepEqual(replacement.questions, next);
  assert.equal(replacement.dive.deadline, null);
  assert.equal(game.context(tomorrow, 'player1', channel).dive.deadline, other.dive.deadline);
  assert.equal(store.resetEdition(day, next, Date.now()).changed, false);
});

test('a published question uses revised judging rules and retries a cached rejection', async (t) => {
  const date = day;
  const scheduled = puzzles.forDay(date);
  const round = scheduled.findIndex(({ id }) => id === 'sample-freezer-label');
  const old = scheduled.map((question, index) => index === round
    ? { ...question, rule: 'Accept frozen meal portions.', version: 'previous-freezer-rule' }
    : question);
  let lookupCount = 0;
  const { game, store, jump } = setup(t, async ({ question, answer }) => {
    lookupCount += 1;
    assert.equal(question.rule, scheduled[round].rule);
    assert.equal(answer, 'herb butter');
    return { tier: 'trench', answer };
  });
  store.edition(date, old);
  store.remember('v2:previous-freezer-rule', 'herb butter', '', { tier: 'miss', answer: '' });
  let state = game.context(date, 'player1', channel);
  const edition = state.edition;
  for (let i = 0; i < round; i += 1) {
    state = game.startRound(state);
    jump(readMs);
    state = game.skip(state);
  }
  state = game.startRound(state);
  jump(readMs);
  const resumed = game.context(date, 'player1', channel);
  assert.equal(resumed.edition, edition);
  assert.equal(resumed.dive.deadline, state.dive.deadline);
  assert.deepEqual(store.edition(date, scheduled), old);
  const scored = await game.submit(resumed, 'herb butter');
  assert.deepEqual(scored.dive.results[round], { tier: 'trench', answer: 'herb butter', correction: null });
  assert.equal(lookupCount, 1);
});

test('chooses answer fit and the selected spelling’s rarity across providers', async () => {
  const question = puzzles.forDay(day)[0];
  for (const provider of ['openai', 'jev', 'venice', 'openrouter', 'openai-chat']) {
    const settings = loadConfig({ DECISION_PROVIDER: provider, DECISION_API_KEY: 'test-key' }).decision;
    const judge = createDecider(settings, async (url, request) => {
      assert.equal(url, settings.url);
      assert.equal(request.headers.Authorization, 'Bearer test-key');
      const body = JSON.parse(request.body);
      const choices = { fit: 'correction_1', rarity_as_written: 'drift', rarity_correction_1: 'vent' };
      if (provider === 'openai') {
        assert.equal(body.model, 'gpt-6-luna');
        const fit = body.questions.find(({ name }) => name === 'fit');
        const rarity = body.questions.find(({ name }) => name === 'rarity_correction_1');
        assert.equal(fit.type, 'choice');
        assert.ok(fit.choices.some(({ value }) => value === 'correction_1'));
        assert.ok(rarity.choices.every(({ value }) => value !== 'rejected'));
        return Response.json({ answers: Object.entries(choices).map(([name, choice]) => ({ name, type: 'choice', choice })) });
      }
      if (provider === 'openai-chat') {
        assert.equal(body.response_format.type, 'json_object');
        return Response.json({ choices: [{ message: { content: JSON.stringify(choices) } }] });
      }
      assert.equal(body.questions.fit.type, 'choice');
      assert.ok(body.questions.fit.criteria.correction_1);
      assert.ok(body.questions.rarity_correction_1.criteria.vent);
      return Response.json({ answers: Object.fromEntries(Object.entries(choices).map(([name, choice]) => [name, { type: 'choice', choice }])) });
    });
    const result = await judge({ question, answer: 'hemmin tape', candidates: ['hemming tape'], anchors: [] });
    assert.deepEqual(result, { tier: 'vent', answer: 'hemming tape' });
  }
});

test('checks explicit letter counts and suffixes before charging the judge', async () => {
  const animals = puzzles.forDay(day).find(({ id }) => id === 'sample-four-letter-animal');
  const rocks = puzzles.forDay(day).find(({ id }) => id === 'sample-stone-ending');
  const settings = loadConfig({ DECISION_API_KEY: 'test-key' }).decision;
  let requests = 0;
  const judge = createDecider(settings, async (_url, request) => {
    requests += 1;
    const body = JSON.parse(request.body);
    assert.deepEqual(JSON.parse(body.input).readings, { correction_1: 'seal' });
    assert.deepEqual(JSON.parse(body.input).submission, 'seeal');
    assert.deepEqual(body.questions[0].choices.map(({ value }) => value), ['rejected', 'correction_1']);
    return Response.json({ answers: [
      { name: 'fit', type: 'choice', choice: 'correction_1' },
      { name: 'rarity_correction_1', type: 'choice', choice: 'vent' },
    ] });
  });
  assert.deepEqual(await judge({ question: animals, answer: 'tiger' }), { tier: 'miss', answer: '' });
  assert.deepEqual(await judge({ question: rocks, answer: 'marble' }), { tier: 'miss', answer: '' });
  assert.equal(requests, 0);
  assert.deepEqual(await judge({ question: animals, answer: 'seeal', candidates: ['whale', 'seal'] }),
    { tier: 'vent', answer: 'seal' });
});
