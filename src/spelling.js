import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { matchesAnswerSpelling, normalize, TIERS } from './puzzles.js';

const revision = '91fe939e9c1259813ee817e95239629c5badf8ec';
const source = 'https://raw.githubusercontent.com/wolfgarbe/SymSpell/' + revision + '/SymSpell/';
const unigram = ['frequency_dictionary_en_82_765.txt', 'c604e1121e398ae7c7fbf777f11e0a0f2fa66eda932cb9fba1321466cf3acd7b'];
const bigram = ['frequency_bigramdictionary_en_243_342.txt', 'fd892a160184101dd7ae807ac5a302d01fcea1c47304181a8ed7ed9c94545bcd'];
const alphabet = 'abcdefghijklmnopqrstuvwxyz';

async function loadCounts(directory, [name, checksum]) {
  const path = join(directory, name);
  const matches = (bytes) => createHash('sha256').update(bytes).digest('hex') === checksum;
  let bytes = await readFile(path).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!bytes || !matches(bytes)) {
    const response = await fetch(source + name, { signal: AbortSignal.timeout(45_000) });
    if (!response.ok) throw new Error('Could not download spelling data (HTTP ' + response.status + ').');
    bytes = Buffer.from(await response.arrayBuffer());
    if (!matches(bytes)) throw new Error('Spelling data failed its checksum: ' + name);
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temporary, bytes);
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  return new Map(bytes.toString('utf8').trim().split(/\r?\n/).map((line) => {
    const split = line.lastIndexOf(' ');
    return [line.slice(0, split), Number(line.slice(split + 1))];
  }));
}

// Optimal string alignment counts a neighboring transposition as one edit.
function editDistance(left, right) {
  let twoBack;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let col = 1; col <= right.length; col += 1) {
      current[col] = Math.min(previous[col] + 1, current[col - 1] + 1,
        previous[col - 1] + Number(left[row - 1] !== right[col - 1]));
      if (row > 1 && col > 1 && left[row - 1] === right[col - 2] && left[row - 2] === right[col - 1]) {
        current[col] = Math.min(current[col], twoBack[col - 2] + 1);
      }
    }
    twoBack = previous;
    previous = current;
  }
  return previous[right.length];
}

function oneEdit(word) {
  const result = new Set();
  for (let index = 0; index <= word.length; index += 1) {
    const head = word.slice(0, index);
    const tail = word.slice(index);
    for (const letter of alphabet) {
      result.add(head + letter + tail);
      if (tail) result.add(head + letter + tail.slice(1));
    }
    if (tail) result.add(head + tail.slice(1));
    if (tail.length >= 2) result.add(head + tail[1] + tail[0] + tail.slice(2));
  }
  result.delete(word);
  return result;
}

export async function loadSpeller(directory) {
  await mkdir(directory, { recursive: true });
  const [words, pairs] = await Promise.all([loadCounts(directory, unigram), loadCounts(directory, bigram)]);
  const prepared = new WeakMap();

  function frequency(phrase) {
    const tokens = phrase.split(' ');
    const individual = tokens.reduce((total, word) => total + Math.log1p(words.get(word) ?? 0), 0) / tokens.length;
    const context = tokens.slice(1).reduce((total, word, index) =>
      total + Math.log1p(pairs.get(tokens[index] + ' ' + word) ?? 0), 0);
    return individual + context / tokens.length;
  }

  function entries(question) {
    if (!prepared.has(question)) {
      const aliases = new Map();
      for (const answer of question.answers) {
        for (const name of [answer.name, ...(answer.aliases ?? [])]) aliases.set(normalize(name), answer);
      }
      prepared.set(question, aliases);
    }
    return prepared.get(question);
  }

  return {
    lookup(question, key) {
      const aliases = entries(question);
      const known = aliases.get(key);
      if (known) return { known, candidates: [] };

      const tokens = key.split(' ');
      const looksSpelled = tokens.every((word) => words.has(word) || !/^[a-z]+$/.test(word));
      const nearby = new Map();
      if (key.length >= 4) {
        for (const [alias, answer] of aliases) {
          const limit = alias.length >= 9 && key.length >= 9 ? 2 : 1;
          if (Math.abs(alias.length - key.length) > limit) continue;
          const distance = editDistance(key, alias);
          if (distance > limit) continue;
          const existing = nearby.get(answer.name);
          if (!existing || distance < existing.distance) nearby.set(answer.name, { answer, distance });
        }
      }
      const ranked = [...nearby.values()].sort((a, b) => a.distance - b.distance
        || frequency(normalize(b.answer.name)) - frequency(normalize(a.answer.name)));

      // A dictionary word can also be a valid rare answer. Let the judge read it first.
      if (!looksSpelled && ranked.length === 1 && ranked[0].distance === 1) {
        return { known: ranked[0].answer, candidates: [] };
      }

      const suggestions = [];
      for (const [index, token] of tokens.entries()) {
        if (!/^[a-z]{4,24}$/.test(token) || words.has(token)) continue;
        const variants = [...oneEdit(token)].filter((word) => words.has(word)).map((word) => {
          const phrase = [...tokens];
          phrase[index] = word;
          return phrase.join(' ');
        });
        suggestions.push(...variants);
      }
      suggestions.sort((a, b) => frequency(b) - frequency(a) || a.localeCompare(b));
      const candidates = [...new Set([...ranked.map(({ answer }) => answer.name), ...suggestions])]
        .filter((candidate) => matchesAnswerSpelling(question, candidate)).slice(0, 5);
      return { known: null, candidates };
    },
    anchors(question) {
      return [...question.answers]
        .sort((a, b) => TIERS[a.tier].points - TIERS[b.tier].points
          || frequency(normalize(b.name)) - frequency(normalize(a.name)))
        .slice(0, 12)
        .map(({ name, tier }) => ({ name, tier }));
    },
  };
}
