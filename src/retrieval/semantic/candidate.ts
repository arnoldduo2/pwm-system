/**
 * Offline semantic-candidate experiment. This is deliberately not wired into production
 * retrieval: it provides a deterministic synonym-expanded baseline for measuring whether a
 * semantic layer could recover lexical misses before choosing an embedding dependency.
 */
export interface SemanticCandidateRecord {
  readonly id: string;
  readonly text: string;
}

export interface SemanticCandidate {
  readonly id: string;
  readonly score: number;
}

const GROUPS = [
  ["deploy", "release", "ship", "publish", "available"],
  ["customer", "customers", "client", "clients", "user", "users"],
  ["failure", "failed", "broken", "error", "incident", "blocker"],
  ["recover", "recovery", "restore", "repair", "fix"],
  ["procedure", "process", "workflow", "steps", "runbook"],
  ["current", "active", "latest", "present"],
];

const aliases = new Map<string, Set<string>>();
for (const group of GROUPS) {
  const expanded = new Set(group);
  for (const word of group) aliases.set(word, expanded);
}

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);
}

function expanded(text: string): Set<string> {
  const result = new Set<string>();
  for (const token of tokens(text)) {
    result.add(token);
    for (const alias of aliases.get(token) ?? []) result.add(alias);
  }
  return result;
}

export function semanticCandidates(
  query: string,
  records: readonly SemanticCandidateRecord[],
  limit = 8,
): SemanticCandidate[] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error("limit must be positive");
  const queryTokens = expanded(query);
  return records
    .map((record) => {
      const recordTokens = expanded(record.text);
      let overlap = 0;
      for (const token of queryTokens) if (recordTokens.has(token)) overlap++;
      return { id: record.id, score: overlap / Math.max(queryTokens.size, 1) };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit);
}
