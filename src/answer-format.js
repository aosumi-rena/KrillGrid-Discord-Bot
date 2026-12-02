import { normalize } from './puzzles.js';

const cardGameName = /(?<![\p{L}\p{N}])wei(?:ss|ß|β)[ -]+schwarz(?![\p{L}\p{N}])/giu;
const cardNames = /^weiss schwarz cards?$/;
const commonNames = new Map([
  ['bbc', 'BBC'], ['cd', 'CD'], ['dj', 'DJ'], ['dvd', 'DVD'], ['gimp', 'GIMP'], ['gps', 'GPS'], ['hdmi', 'HDMI'], ['led', 'LED'],
  ['mri', 'MRI'], ['nfc', 'NFC'], ['qr', 'QR'], ['tv', 'TV'], ['unesco', 'UNESCO'], ['usb', 'USB'], ['vr', 'VR'],
  ['wi fi', 'Wi-Fi'], ['wifi', 'Wi-Fi'],
  ['iphone', 'iPhone'], ['ipad', 'iPad'], ['ipod', 'iPod'], ['macbook', 'MacBook'],
  ['ebay', 'eBay'], ['paypal', 'PayPal'], ['playstation', 'PlayStation'], ['youtube', 'YouTube'],
  ['chevre', 'Chèvre'], ['dominos', 'Domino’s'], ['hersheys', 'Hershey’s'], ['loreal', 'L’Oréal'],
  ['mcdonalds', 'McDonald’s'], ['pokemon', 'Pokémon'], ['sauteing', 'Sautéing'],
  ['c 3po', 'C-3PO'], ['spongebob squarepants', 'SpongeBob SquarePants'], ['san sebastian', 'San Sebastián'],
  ['coca cola', 'Coca-Cola'], ['luka doncic', 'Luka Dončić'], ['lee teng hui', 'Lee Teng-hui'],
  ['five nights at freddys', 'Five Nights at Freddy’s'], ['ford f 150', 'Ford F-150'], ['new years day', 'New Year’s Day'],
  ['ant man', 'Ant-Man'], ['nintendo ds', 'Nintendo DS'], ['spider man', 'Spider-Man'],
  ['the amazing spider man', 'The Amazing Spider-Man'],
  ['twenty one', 'Twenty-One'],
]);
const smallWords = new Set([
  'a', 'an', 'and', 'as', 'at', 'by', 'da', 'de', 'del', 'du', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'van', 'von', 'vs',
]);
const romanNumeral = /^(?:ii|iii|iv|vi{1,3}|ix|xi{1,3}|xiv|xvi{1,3}|xix|xx)$/i;
const dottedInitials = /^(?:\p{L}\.){2,}\p{L}?$/u;

export const isLiteralAnswer = (question) => question?.letterCount !== undefined || question?.answerSuffix !== undefined;
export const foldAnswerNames = (value) => value.replace(cardGameName, 'weiss schwarz');

export function formatAnswer(answer, question, typed) {
  if (!answer) return answer;
  const literal = isLiteralAnswer(question);
  const source = typed?.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!literal && source && cardNames.test(foldAnswerNames(normalize(answer)))) {
    const card = foldAnswerNames(normalize(source));
    if (cardNames.test(card)) return card.endsWith('cards') ? 'Weiß Schwarz Cards' : 'Weiß Schwarz Card';
  }
  const useTypedTypography = source && /^[\p{Ll}\p{N} ]+$/u.test(answer)
    && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ’'&+./:\-‐‑–—]*$/u.test(source)
    && normalize(source) === normalize(answer);
  const display = useTypedTypography ? source.toLowerCase() : answer;
  if (!literal) {
    const styled = display.replace(cardGameName, 'Weiß Schwarz');
    const wholeName = commonNames.get(normalize(styled));
    if (wholeName) return wholeName;
    return titleCase(styled, commonNames);
  }
  return titleCase(display);
}

function titleCase(display, names) {
  const words = display.split(/\s+/u);
  return words.map((word, index) => {
    const known = names?.get(normalize(word));
    if (known) return known;
    if (dottedInitials.test(word) || (names && index > 0 && romanNumeral.test(word))) return word.toUpperCase();
    const lower = word.toLowerCase();
    if (index > 0 && index < words.length - 1 && smallWords.has(lower) && !words[index - 1].endsWith(':')) return lower;
    if (/\p{Ll}.*\p{Lu}/u.test(word)) return word;
    return word.replace(/(^|[-‐‑–—/])(\p{L}[\p{L}\p{M}\p{N}]*)/gu, (_, prefix, part) => {
      const knownPart = names?.get(normalize(part));
      if (knownPart) return prefix + knownPart;
      const [letter, ...rest] = part;
      const capital = letter.toUpperCase();
      return prefix + (Array.from(capital).length === 1 ? capital : letter) + rest.join('');
    });
  }).join(' ');
}
