/**
 * Shared word handling for matching a task against stored triggers.
 * Deliberately simple and deterministic: the same text always gives the same tokens.
 */

const STOPWORDS = new Set(
  (
    "a an the this that these those it its is are was were be been being am do does did done " +
    "have has had of to in on at by for from with without into onto over under about as and or " +
    "but if then than so not no yes i me my mine we us our you your he she they them their " +
    "what which who whom whose where when why how can could should would will shall may might " +
    "must just also only very please there here any some all each every both either neither " +
    "up down out off again further once during before after above below between through while " +
    "let lets want need like get got go going still already instead against task tasks"
  ).split(" "),
);

/** Action words. They say what to do, not what about, so they carry little weight in a match. */
const ACTION_WORDS = new Set(
  (
    "add create make build write implement fix change update edit modify remove delete drop " +
    "rename move copy install uninstall configure setup set run start stop restart open close " +
    "show list find search look check explain describe tell give draft design review refactor " +
    "test deploy release push commit merge use using new put place rotate scaffold generate " +
    "translate analyse analyze record register enable disable load save read apply handle"
  )
    .split(" ")
    .map(stem),
);

/** A light stemmer: enough to match plurals and common verb endings, nothing clever. */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  if (w.length > 5 && w.endsWith("ion")) w = w.slice(0, -3);
  if (w.length > 5 && w.endsWith("al")) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

export function isStopword(word: string): boolean {
  return STOPWORDS.has(word);
}

/** Raw lowercase words and numbers, in order, with nothing removed. */
export function words(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** Content tokens: stopwords removed, stemmed, single letters dropped (digits kept). */
export function tokenize(text: string): string[] {
  return words(text)
    .filter((w) => !STOPWORDS.has(w) && (w.length > 1 || /\d/.test(w)))
    .map(stem);
}

export function isActionWord(token: string): boolean {
  return ACTION_WORDS.has(token);
}

/** Tokens that say what the text is about. Falls back to all tokens when there are no others. */
export function topicTokens(tokens: readonly string[]): string[] {
  const topical = tokens.filter((t) => !isActionWord(t));
  return topical.length > 0 ? topical : [...tokens];
}
