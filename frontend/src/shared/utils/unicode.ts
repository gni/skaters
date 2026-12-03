type GraphemeSegmenter = {
  segment(value: string): Iterable<{ segment: string }>;
};

type GraphemeSegmenterConstructor = new (
  locales?: string | readonly string[],
  options?: { granularity: 'grapheme' },
) => GraphemeSegmenter;

const Segmenter = (Intl as typeof Intl & { Segmenter?: GraphemeSegmenterConstructor }).Segmenter;
const graphemeSegmenter = Segmenter
  ? new Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function firstGraphemeFallback(value: string): string {
  const points = Array.from(value);
  const first = points[0];
  if (!first) return '';

  const regionalIndicator = /[\u{1F1E6}-\u{1F1FF}]/u;
  const extension = /[\p{M}\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/u;
  let result = first;
  let index = 1;

  if (regionalIndicator.test(first) && points[1] && regionalIndicator.test(points[1])) {
    result += points[1];
    index = 2;
  }

  while (index < points.length) {
    const next = points[index];
    if (extension.test(next)) {
      result += next;
      index += 1;
      continue;
    }
    if (next === '\u200D' && points[index + 1]) {
      result += next + points[index + 1];
      index += 2;
      continue;
    }
    break;
  }

  return result;
}

export function firstGrapheme(value: string): string {
  if (!value) return '';
  if (!graphemeSegmenter) return firstGraphemeFallback(value);
  const first = graphemeSegmenter.segment(value)[Symbol.iterator]().next();
  return first.done ? '' : first.value.segment;
}

export function normalizeSearch(value: string): string {
  return value.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').toLowerCase().trim();
}
