import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import pluralize from 'pluralize';
import { foldAnswerNames, isLiteralAnswer } from './answer-format.js';
import { matchesAnswerSpelling, normalize, VALID_TIERS } from './puzzles.js';

const revision = '91fe939e9c1259813ee817e95239629c5badf8ec';
const source = 'https://raw.githubusercontent.com/wolfgarbe/SymSpell/' + revision + '/SymSpell/';
const unigram = ['frequency_dictionary_en_82_765.txt', 'c604e1121e398ae7c7fbf777f11e0a0f2fa66eda932cb9fba1321466cf3acd7b'];
const bigram = ['frequency_bigramdictionary_en_243_342.txt', 'fd892a160184101dd7ae807ac5a302d01fcea1c47304181a8ed7ed9c94545bcd'];
const alphabet = 'abcdefghijklmnopqrstuvwxyz';
const regionalSpellings = new Map([
  ['chilli', 'chili'], ['chillies', 'chilies'],
  ['colour', 'color'], ['colours', 'colors'], ['coloured', 'colored'], ['colouring', 'coloring'],
  ['hoody', 'hoodie'], ['jewellery', 'jewelry'], ['jewelleries', 'jewelries'],
  ['watercolour', 'watercolor'], ['watercolours', 'watercolors'],
]);
const fixedPlurals = new Set([
  'arms', 'axes', 'binoculars', 'blues', 'clothes', 'contents', 'customs', 'dice', 'glasses', 'goggles', 'greens',
  'headphones', 'jeans', 'means', 'news', 'pliers', 'scissors', 'shorts', 'spectacles', 'tongs', 'trousers',
  'tweezers', 'woods', 'works',
]);
const spellingPrompt = /\b(?:anagrams?|letters?|plural|singular|rhymes?|syllables?|words?)\b/i;
const preservedPrompts = [
  /\b(?:titles?|songs?|albums?|films?|movies?|books?|novels?|anime|manga|tv shows?|series|games?|bands?|teams?)\b/i,
  /\b(?:actors?|actress(?:es)?|singers?|writers?|authors?|artists?|athletes?|philosophers?|celebrit(?:y|ies)|characters?)\b/i,
  /\b(?:compan(?:y|ies)|brands?|countr(?:y|ies)|cit(?:y|ies)|surnames?|given names?)\b/i,
  /^(?:name|give|list|identify) (?:a |an |one )?(?:person|someone|somebody)\b/i,
];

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

function correctionDistance(input, variant) {
  const limit = input.length >= 9 && variant.length >= 9 ? 2 : 1;
  if (Math.abs(input.length - variant.length) > limit) return Infinity;
  const distance = editDistance(input, variant);
  return distance <= limit ? distance : Infinity;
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
  }
  result.delete(word);
  return result;
}

function adjacentSwaps(word) {
  const swaps = new Set();
  for (let index = 1; index < word.length; index += 1) {
    if (word[index - 1] === word[index]) continue;
    swaps.add(word.slice(0, index - 1) + word[index] + word[index - 1] + word.slice(index + 1));
  }
  return swaps;
}

export async function loadSpeller(directory) {
  await mkdir(directory, { recursive: true });
  const [words, pairs] = await Promise.all([loadCounts(directory, unigram), loadCounts(directory, bigram)]);
  for (const [variant, canonical] of regionalSpellings) {
    if (words.has(variant) && !words.has(canonical)) words.set(canonical, words.get(variant));
  }
  const prepared = new WeakMap();

  function singularNoun(head) {
    if (!/^[a-z]+$/.test(head) || fixedPlurals.has(head)) return head;
    const singular = pluralize.singular(head);
    if (singular === head) return head;
    const knownSingular = words.has(singular);
    const knownPlural = words.has(head);
    if (!knownSingular && !knownPlural && singular.length < 6) return head;
    const regularEnding = /(?:s|x|z|ch|sh)$/.test(singular) ? 'es' : 's';
    const regular = head === pluralize.plural(singular) || head === singular + regularEnding;
    const alternative = knownSingular && knownPlural && pluralize.isPlural(head);
    return regular || alternative ? singular : head;
  }

  function canonicalKey(question, key, equivalent) {
    const exact = equivalent.get(key);
    if (exact) return exact;
    if (isLiteralAnswer(question) || spellingPrompt.test(question.prompt)) return key;
    key = foldAnswerNames(key);
    if (preservedPrompts.some((pattern) => pattern.test(question.prompt))) return equivalent.get(key) ?? key;
    const tokens = key.split(' ');
    const last = tokens.length - 1;
    tokens[last] = singularNoun(singularNoun(tokens[last]));
    const form = tokens.map((token) => regionalSpellings.get(token) ?? token).join(' ');
    return equivalent.get(form) ?? form;
  }

  function frequency(phrase) {
    const tokens = phrase.split(' ');
    const individual = tokens.reduce((total, word) => total + Math.log1p(words.get(word) ?? 0), 0) / tokens.length;
    const context = tokens.slice(1).reduce((total, word, index) =>
      total + Math.log1p(pairs.get(tokens[index] + ' ' + word) ?? 0), 0);
    return individual + context / tokens.length;
  }

  function entries(question) {
    if (!prepared.has(question)) {
      const equivalent = new Map();
      const hints = new Map();
      for (const { name, aliases } of question.equivalentAnswers ?? []) {
        const key = normalize(name);
        equivalent.set(key, key);
        const forms = hints.get(key) ?? new Set();
        for (const alias of aliases.map(normalize)) {
          equivalent.set(alias, key);
          if (alias !== key) forms.add(alias);
        }
        hints.set(key, forms);
      }
      const aliases = new Map();
      for (const answer of question.answers) {
        for (const name of [answer.name, ...(answer.aliases ?? [])]) aliases.set(normalize(name), answer);
      }
      for (const [key, answer] of [...aliases]) {
        const canonical = canonicalKey(question, key, equivalent);
        if (!aliases.has(canonical)) aliases.set(canonical, answer);
      }
      prepared.set(question, { aliases, equivalent, hints });
    }
    return prepared.get(question);
  }

  return {
    canonical(question, key) {
      return canonicalKey(question, key, entries(question).equivalent);
    },
    equivalents(question, key) {
      return [...(entries(question).hints.get(key) ?? [])];
    },
    lookup(question, key) {
      const { aliases, equivalent } = entries(question);
      const known = aliases.get(key);
      if (known) return { known, candidates: [] };

      const tokens = key.split(' ');
      const last = tokens.at(-1);
      const singular = singularNoun(last);
      const numberVariant = singular === last ? [] : [[...tokens.slice(0, -1), singular].join(' ')];
      const looksSpelled = tokens.every((word) => words.has(word) || !/^[a-z]+$/.test(word));
      const nearby = new Map();
      const nearbyEquivalents = new Map();
      if (key.length >= 4) {
        for (const [alias, answer] of aliases) {
          const distance = correctionDistance(key, alias);
          const existing = nearby.get(answer.name);
          if (distance < (existing?.distance ?? Infinity)) nearby.set(answer.name, { answer, distance });
        }
        for (const [alias, canonical] of equivalent) {
          const distance = correctionDistance(key, alias);
          if (canonical !== key && distance < (nearbyEquivalents.get(canonical) ?? Infinity)) {
            nearbyEquivalents.set(canonical, distance);
          }
        }
      }
      const ranked = [...nearby.values()].sort((a, b) => a.distance - b.distance
        || frequency(normalize(b.answer.name)) - frequency(normalize(a.answer.name)));

      // A dictionary word can also be a valid rare answer. Let the judge read it first.
      if (!looksSpelled && ranked.length === 1 && ranked[0].distance === 1
          && ![...nearbyEquivalents.values()].includes(1)) {
        return { known: ranked[0].answer, candidates: [] };
      }

      const suggestions = [];
      for (const [index, token] of tokens.entries()) {
        if (!/^[a-z]{4,24}$/.test(token)) continue;
        const count = words.get(token) ?? 0;
        const swaps = adjacentSwaps(token);
        const variants = count && tokens.length === 1 ? swaps : new Set([...swaps, ...oneEdit(token)]);
        const addSuggestion = (replacement, transposed) => {
          const phrase = [...tokens];
          phrase[index] = replacement;
          const value = phrase.join(' ');
          const score = frequency(value);
          if (!count || score > frequency(key)) suggestions.push({ value, transposed, score });
        };
        for (const word of variants) {
          const transposed = swaps.has(word);
          if ((words.get(word) ?? 0) > count * 12) addSuggestion(word, transposed);
          if (count || !transposed || words.has(word)) continue;
          for (let split = 4; split <= word.length - 4; split += 1) {
            const left = word.slice(0, split);
            const right = word.slice(split);
            if (words.has(left) && words.has(right)) addSuggestion(left + ' ' + right, true);
          }
        }
      }
      suggestions.sort((a, b) => Number(b.transposed) - Number(a.transposed) || b.score - a.score
        || a.value.localeCompare(b.value));
      const nearBank = [...ranked.map(({ answer, distance }) => [answer.name, distance]), ...nearbyEquivalents]
        .sort((a, b) => a[1] - b[1] || frequency(normalize(b[0])) - frequency(normalize(a[0])));
      const candidates = [...new Set([...nearBank.map(([name]) => name), ...numberVariant,
        ...suggestions.map(({ value }) => value)])]
        .filter((candidate) => matchesAnswerSpelling(question, candidate)).slice(0, 5);
      return { known: null, candidates };
    },
    anchors(question) {
      const ranked = [...question.answers].sort((a, b) => frequency(normalize(b.name)) - frequency(normalize(a.name)));
      return VALID_TIERS.flatMap((tier) => ranked.filter((answer) => answer.tier === tier).slice(0, 2))
        .map(({ name, tier }) => ({ name, tier }));
    },
  };
}
