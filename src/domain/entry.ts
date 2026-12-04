import * as z from "zod/v4";
import { CommandRule } from "./action.js";

export const ENTRY_TYPES = ["fact", "decision", "procedure", "constraint", "skill"] as const;
export const SCOPES = ["instance", "domain", "project", "area"] as const;
export const STABILITIES = ["bedrock", "decision", "drift"] as const;
export const SOURCES = ["stated", "observed", "inferred"] as const;
export const ENTRY_STATES = ["active", "superseded", "archived", "deleted"] as const;
export const VISIBILITIES = ["shared-on-request", "private"] as const;
export const ARTIFACT_KINDS = ["plan", "workflow", "spec", "report", "other"] as const;

export type EntryType = (typeof ENTRY_TYPES)[number];
export type Scope = (typeof SCOPES)[number];
export type Stability = (typeof STABILITIES)[number];
export type Source = (typeof SOURCES)[number];
export type EntryState = (typeof ENTRY_STATES)[number];
export type Visibility = (typeof VISIBILITIES)[number];
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const Id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,79}$/, "ids are lowercase letters, digits, dot, dash, underscore");

export const ProjectInput = z.object({
  id: Id,
  name: z.string().trim().min(1),
  root: z.string().trim().min(1),
  aliases: z.array(z.string().trim().min(1)).default([]),
  domains: z.array(Id).default([]),
  visibility: z.enum(VISIBILITIES).default("shared-on-request"),
  purpose: z.string().default(""),
});
export type ProjectInput = z.input<typeof ProjectInput>;

export interface ProjectRecord {
  readonly id: string;
  readonly name: string;
  readonly purpose: string;
  readonly visibility: Visibility;
  readonly roots: readonly string[];
  readonly aliases: readonly string[];
  readonly domains: readonly string[];
}

/**
 * A new piece of knowledge. `scopeKey` says which rung it sits on:
 * empty for instance, the domain name for domain, the project id for project,
 * and "<project id>:<path inside the project>" for area.
 */
export const EntryInput = z
  .object({
    id: Id,
    type: z.enum(ENTRY_TYPES),
    scope: z.enum(SCOPES),
    scopeKey: z.string().default(""),
    text: z.string().trim().min(1),
    triggers: z.array(z.string().trim().min(1)).min(1),
    examples: z.array(z.string().trim().min(1)).default([]),
    stability: z.enum(STABILITIES),
    source: z.enum(SOURCES).default("stated"),
    confidence: z.number().int().min(1).max(5).default(5),
    critical: z.boolean().default(false),
    sensitive: z.boolean().default(false),
    verify: z.string().nullable().default(null),
    fits: z.string().nullable().default(null),
    variantOf: Id.nullable().default(null),
    /** Only a constraint. Left out (not null) when there is none, so old content hashes alike. */
    action: CommandRule.optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.action !== undefined && entry.type !== "constraint") {
      ctx.addIssue({ code: "custom", message: "only a constraint carries a command rule" });
    }
    if (entry.scope === "instance" && entry.scopeKey !== "") {
      ctx.addIssue({ code: "custom", message: "an instance entry has no scopeKey" });
    }
    if (entry.scope !== "instance" && entry.scopeKey === "") {
      ctx.addIssue({ code: "custom", message: `a ${entry.scope} entry needs a scopeKey` });
    }
    if (entry.scope === "area" && !/^[^:]+:.+/.test(entry.scopeKey)) {
      ctx.addIssue({ code: "custom", message: 'an area scopeKey is "<project id>:<path>"' });
    }
    if (entry.source === "inferred" && entry.confidence > 3) {
      ctx.addIssue({ code: "custom", message: "an inferred entry cannot exceed confidence 3" });
    }
  });
export type EntryInput = z.input<typeof EntryInput>;
export type ParsedEntryInput = z.output<typeof EntryInput>;

export interface EntryRecord {
  readonly id: string;
  readonly type: EntryType;
  readonly scope: Scope;
  readonly scopeKey: string;
  readonly projectId: string | null;
  readonly state: EntryState;
  readonly supersededBy: string | null;
  readonly variantOf: string | null;
  readonly revision: number;
  readonly text: string;
  readonly triggers: readonly string[];
  readonly examples: readonly string[];
  readonly stability: Stability;
  readonly source: Source;
  readonly confidence: number;
  readonly critical: boolean;
  readonly sensitive: boolean;
  readonly verify: string | null;
  readonly fits: string | null;
  readonly reason: string | null;
  readonly createdAt: string;
  readonly lastConfirmed: string;
  /** The command rule of a constraint, from the current revision. */
  readonly action: CommandRule | null;
}

export interface RevisionRecord {
  readonly entryId: string;
  readonly revision: number;
  readonly text: string;
  readonly status: string;
  readonly reason: string | null;
  readonly contentHash: string;
  readonly createdAt: string;
}

export interface ArtifactRecord {
  readonly id: string;
  readonly projectId: string;
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly phase: string | null;
  readonly originHost: string;
  readonly originPath: string;
  readonly status: "live" | "archived" | "source-missing" | "pointer-only";
  readonly versions: number;
  readonly latestSnapshot: string | null;
  readonly updatedAt: string;
}

/** The project an entry belongs to, derived from its scope key; null for instance and domain. */
export function projectOfScope(scope: Scope, scopeKey: string): string | null {
  if (scope === "project") return scopeKey;
  if (scope === "area") return scopeKey.split(":")[0] ?? null;
  return null;
}

/** Deterministic JSON: object keys sorted, so equal content always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return value === undefined ? "null" : JSON.stringify(value);
}
