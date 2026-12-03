import { firstGrapheme } from '@/shared/utils/unicode';

const lowercaseWords = new Set([
  'à', 'au', 'aux', 'de', 'du', 'des', 'la', 'le', 'les',
  'en', 'et', 'sur', 'sous', 'dans', 'par', 'pour', 'avec',
]);

const acronyms = new Set(['DIY', 'BMX', 'FISE', 'UCPA', 'MJC', 'SNCF', 'RATP']);

function capitalize(word: string): string {
  const first = firstGrapheme(word);
  return first.toLocaleUpperCase('fr-FR') + word.slice(first.length);
}

/** Normalize uppercase source names for display only. Preserve authored casing. */
export function formatParkName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || !/\p{Lu}/u.test(trimmed) || /\p{Ll}/u.test(trimmed)) return trimmed;

  let first = true;
  return trimmed.replace(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu, token => {
    const isFirst = first;
    first = false;
    if (acronyms.has(token)) return token;

    const lower = token.toLocaleLowerCase('fr-FR');
    const elision = /^([dl])(['’])(.+)$/u.exec(lower);
    if (elision) {
      const [, prefix, apostrophe, remainder] = elision;
      const upperRemainder = remainder.toLocaleUpperCase('fr-FR');
      return (isFirst ? capitalize(prefix) : prefix) + apostrophe + (acronyms.has(upperRemainder) ? upperRemainder : capitalize(remainder));
    }

    return !isFirst && lowercaseWords.has(lower) ? lower : capitalize(lower);
  });
}
