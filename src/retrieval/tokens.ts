/**
 * Deterministic, conservative token estimate: four characters per token, rounded up.
 * No tokenizer dependency, and the same text always gives the same number.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
