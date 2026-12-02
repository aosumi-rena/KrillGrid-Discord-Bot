import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const ROUNDS = 7;
export const READ_SECONDS = 3;
export const TIERS = Object.freeze({
  drift: { label: 'Drift', points: 1, color: 0x748ca3, tile: '⬜', guide: 'One of the first answers many players would give' },
  current: { label: 'Current', points: 3, color: 0x49bfc4, tile: '🟦', guide: 'A familiar answer players could readily think of after the obvious ones' },
  vent: { label: 'Vent', points: 6, color: 0x58bd86, tile: '🟩', guide: 'A less expected example still readily recalled by people familiar with the category' },
  trench: { label: 'Trench', points: 10, color: 0xb099ff, tile: '🟪', guide: 'A credible but overlooked, regional, or specialized answer that few players would recall quickly' },
  lantern: { label: 'Lantern', points: 15, color: 0xffbf55, tile: '🟨', guide: 'An exceptional answer for this prompt, such as a specific regional example or a particularly surprising use that very few players would give' },
  miss: { label: 'Empty net', points: 0, color: 0x47516a, tile: '⬛' },
});
export const VALID_TIERS = Object.keys(TIERS).filter((tier) => tier !== 'miss');
export const MAX_POINTS = ROUNDS * TIERS.lantern.points;
export const METRES_PER_POINT = 75;
export const MAX_ANSWER = 64;

export function normalize(value) {
  return value.normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]/gu, '')
    .replace(/[‐‑‒–—−-]/gu, ' ')
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .trim()
    .replace(/ +/g, ' ');
}

export function matchesAnswerSpelling({ letterCount, answerSuffix }, answer) {
  if (letterCount === undefined && answerSuffix === undefined) return true;
  const key = normalize(answer);
  if (letterCount !== undefined && (!/^\p{L}+$/u.test(key) || Array.from(key).length !== letterCount)) return false;
  return answerSuffix === undefined || key.endsWith(answerSuffix);
}

export function isDate(value) {
  return typeof value === 'string'
    && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

export function dateKey(timeZone, at = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const parts = Object.fromEntries(formatter.formatToParts(at).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function previousDay(day) {
  return new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
}

export function loadPuzzles(path) {
  const pack = JSON.parse(readFileSync(path, 'utf8'));
  if (!isDate(pack.rotationStart) || !Array.isArray(pack.rotation) || !pack.rotation.length) {
    throw new Error('The puzzle file needs rotationStart and at least one seven-question set.');
  }
  const seen = new Set();
  const validate = (questions) => {
    if (!Array.isArray(questions) || questions.length !== ROUNDS) {
      throw new Error(`Each puzzle must have exactly ${ROUNDS} questions.`);
    }
    return questions.map((question) => {
      const { id, prompt, rule, answers, letterCount, answerSuffix, equivalentAnswers } = question;
      if (!/^[a-z0-9-]{1,48}$/.test(id) || seen.has(id) || typeof prompt !== 'string'
          || !prompt.trim() || prompt.length > 160 || typeof rule !== 'string' || !rule.trim()
          || !Array.isArray(answers) || answers.length === 0) {
        throw new Error(`Invalid puzzle question: ${id}`);
      }
      if ((letterCount !== undefined && (!Number.isInteger(letterCount) || letterCount < 1 || letterCount > MAX_ANSWER))
          || (answerSuffix !== undefined
            && (typeof answerSuffix !== 'string' || !/^[a-z]+$/.test(answerSuffix) || answerSuffix.length > MAX_ANSWER))) {
        throw new Error(`Invalid spelling condition in ${id}.`);
      }
      seen.add(id);
      const keys = new Map();
      for (const answer of answers) {
        const { name, tier, aliases = [] } = answer;
        if (typeof name !== 'string' || !normalize(name) || name.length > MAX_ANSWER
            || !VALID_TIERS.includes(tier) || !Array.isArray(aliases)) {
          throw new Error(`Invalid curated answer in ${id}.`);
        }
        for (const variant of [name, ...aliases]) {
          const key = typeof variant === 'string' ? normalize(variant) : '';
          if (!key || variant.length > MAX_ANSWER || (keys.has(key) && keys.get(key) !== name)) {
            throw new Error(`Invalid or duplicate answer alias in ${id}.`);
          }
          if (!matchesAnswerSpelling(question, variant)) throw new Error(`An answer fails the spelling condition in ${id}.`);
          keys.set(key, name);
        }
      }
      if (equivalentAnswers !== undefined) {
        if (!Array.isArray(equivalentAnswers)) throw new Error(`Invalid equivalent answers in ${id}.`);
        const claimed = new Map();
        for (const group of equivalentAnswers) {
          const { name, aliases } = group ?? {};
          if (typeof name !== 'string' || !Array.isArray(aliases) || !aliases.length) {
            throw new Error(`Invalid equivalent answers in ${id}.`);
          }
          const canonical = normalize(name);
          for (const variant of [name, ...aliases]) {
            const key = typeof variant === 'string' ? normalize(variant) : '';
            if (!key || variant.length > MAX_ANSWER || !matchesAnswerSpelling(question, variant)
                || (claimed.has(key) && claimed.get(key) !== canonical)) {
              throw new Error(`Invalid or conflicting equivalent answer in ${id}.`);
            }
            claimed.set(key, canonical);
          }
        }
      }
      const version = createHash('sha256').update(JSON.stringify(question)).digest('hex');
      return {
        id, prompt, rule, answers, version,
        ...(letterCount === undefined ? {} : { letterCount }),
        ...(answerSuffix === undefined ? {} : { answerSuffix }),
        ...(equivalentAnswers === undefined ? {} : { equivalentAnswers }),
      };
    });
  };
  const rotation = pack.rotation.map(validate);
  const dated = new Map(Object.entries(pack.dated ?? {}).map(([day, questions]) => {
    if (!isDate(day)) throw new Error(`Invalid scheduled puzzle date: ${day}`);
    return [day, validate(questions)];
  }));
  return {
    forDay(day) {
      const offset = (Date.parse(day) - Date.parse(pack.rotationStart)) / 86_400_000;
      const index = ((offset % rotation.length) + rotation.length) % rotation.length;
      return dated.get(day) ?? rotation[index];
    },
  };
}
