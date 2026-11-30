import { DecisionError } from './decision.js';
import { createHash } from 'node:crypto';
import { dateKey, matchesAnswerSpelling, MAX_ANSWER, normalize, READ_SECONDS, ROUNDS } from './puzzles.js';

const policyVersion = 'v3';

export function createGame({ config, puzzles, store, speller, decide, now = Date.now }) {
  const inFlight = new Map();
  const today = () => dateKey(config.timeZone, new Date(now()));

  function context(day, user, channel) {
    const scheduled = puzzles.forDay(day);
    const published = store.edition(day, scheduled);
    const edition = createHash('sha256').update(JSON.stringify(published)).digest('hex').slice(0, 16);
    const currentById = new Map(scheduled.map((question) => [question.id, question]));
    const questions = published.map((question) => {
      const revision = currentById.get(question.id);
      return revision?.prompt === question.prompt ? revision : question;
    });
    return { questions, edition, dive: store.dive(day, user), channel };
  }

  function record(state, result, at = now()) {
    const { dive, channel } = state;
    const saved = store.record({
      day: dive.day, user: dive.user, round: dive.round, expectedDeadline: dive.deadline,
      expectedCheck: dive.check_started, channel, result, now: at,
    });
    return { ...state, ...saved };
  }

  function expire(state, at = now()) {
    const { dive } = state;
    if (dive.deadline !== null && dive.check_started === null && dive.deadline <= at) {
      return record(state, { tier: 'miss', answer: '', cause: 'timeout' }, at);
    }
    return state;
  }

  async function judge(question, answer) {
    const key = normalize(answer);
    if (!key || answer.length > MAX_ANSWER) return { error: 'Enter a single answer of up to 64 characters.' };
    const { known, candidates } = speller.lookup(question, key);
    if (known) return { tier: known.tier, answer: known.name };
    if (!matchesAnswerSpelling(question, key) && candidates.length === 0) return { tier: 'miss', answer: '' };

    const version = policyVersion + ':' + question.version;
    const cached = store.ruling(version, key);
    if (cached) return cached;
    if (!config.decision.key) return { error: 'The judge is offline. Try another answer or skip.' };

    const flightKey = version + '/' + key;
    if (inFlight.has(flightKey)) return inFlight.get(flightKey);

    const pending = (async () => {
      try {
        // Send normalized data so the cached answer also looks the same for later players.
        const ruling = await decide({ question, answer: key, candidates, anchors: speller.anchors(question) });
        const canonical = ruling.answer ? normalize(ruling.answer) : '';
        const local = canonical && speller.lookup(question, canonical).known;
        const result = local ? { tier: local.tier, answer: local.name } : ruling;
        return store.remember(version, key, canonical, result);
      } catch (error) {
        if (!(error instanceof DecisionError)) throw error;
        console.warn(error.message);
        return { error: 'The judge is temporarily unavailable. Try again or skip.' };
      }
    })();
    inFlight.set(flightKey, pending);
    try {
      return await pending;
    } finally {
      inFlight.delete(flightKey);
    }
  }

  return {
    today,
    context,
    expire,
    startRound(state) {
      const { dive } = state;
      if (dive.deadline !== null || dive.round >= ROUNDS) return state;
      const opensAt = now() + READ_SECONDS * 1000;
      return { ...state, dive: store.openRound(dive, opensAt, opensAt + config.roundSeconds * 1000) };
    },
    skip(state, at = now()) {
      if (state.dive.deadline === null || state.dive.check_started !== null) return state;
      if (state.dive.answer_opens !== null && at < state.dive.answer_opens) return state;
      return record(state, { tier: 'miss', answer: '', cause: 'skip' }, at);
    },
    async submit(state, answer, at = now(), { final = false } = {}) {
      const { dive } = state;
      if (dive.round >= ROUNDS || dive.deadline === null) return state;
      if (dive.answer_opens !== null && at < dive.answer_opens) return state;
      if (!final && dive.deadline <= at) return expire(state, at);
      const paused = store.pauseClock(dive, final ? dive.deadline : at);
      if (!paused.changed) return { ...state, ...paused };
      const checking = { ...state, dive: paused.dive };
      try {
        const result = await judge(state.questions[dive.round], answer.trim());
        if (result.tier && result.tier !== 'miss') {
          const correction = normalize(answer) === normalize(result.answer) ? null : answer.trim();
          return record(checking, { ...result, correction });
        }
        if (final) {
          return record(checking, { tier: 'miss', answer: '', cause: 'timeout', attempt: answer.trim(), issue: result.error });
        }
        return {
          ...state, dive: store.resumeClock(paused.dive, now()),
          notice: result.error ?? 'That answer didn’t fit. Try another.',
        };
      } catch (error) {
        store.resumeClock(paused.dive, now());
        throw error;
      }
    },
  };
}
