import * as z from "zod/v4";
import { ARTIFACT_KINDS, ENTRY_TYPES, SCOPES, STABILITIES, VISIBILITIES } from "../domain/entry.js";
import type { BrainDb } from "../storage/db.js";
import {
  createEntry,
  getEntry,
  getProject,
  markSuperseded,
  normalisePath,
  saveArtifact,
  saveProject,
} from "../storage/store.js";

/**
 * A seed file: curated, owner-approved knowledge loaded in one go. It is how the store gets its
 * first content, and how the benchmark builds its fixture store. Entries are stored as stated by
 * the owner; nothing here comes from files an agent merely read.
 */
export const SeedFile = z.object({
  version: z.literal(1),
  note: z.string().optional(),
  domains: z.array(z.string()).default([]),
  projects: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        aliases: z.array(z.string()).default([]),
        root: z.string(),
        domains: z.array(z.string()).default([]),
        visibility: z.enum(VISIBILITIES).default("shared-on-request"),
        purpose: z.string().default(""),
      }),
    )
    .default([]),
  entries: z
    .array(
      z.object({
        id: z.string(),
        scope: z.enum(SCOPES),
        scopeKey: z.string().optional(),
        type: z.enum(ENTRY_TYPES),
        stability: z.enum(STABILITIES),
        critical: z.boolean().default(false),
        sensitive: z.boolean().default(false),
        triggers: z.array(z.string()).min(1),
        examples: z.array(z.string()).default([]),
        fact: z.string().min(1),
        status: z.enum(["current", "superseded"]).default("current"),
        supersededBy: z.string().optional(),
        verify: z.string().optional(),
        fits: z.string().optional(),
        variantOf: z.string().optional(),
        /** Fixture switch: store the entry as last confirmed 100 days ago. */
        staleForTest: z.boolean().default(false),
      }),
    )
    .default([]),
  artifacts: z
    .array(
      z.object({
        id: z.string(),
        project: z.string(),
        kind: z.enum(ARTIFACT_KINDS),
        phase: z.string().optional(),
        title: z.string(),
        path: z.string(),
      }),
    )
    .default([]),
});

export interface SeedResult {
  readonly projects: number;
  readonly entriesAdded: number;
  readonly entriesSkipped: number;
  readonly artifacts: number;
}

/** Load a seed. Safe to run twice: entries that already exist are left alone. */
export function applySeed(db: BrainDb, data: unknown): SeedResult {
  const seed = SeedFile.parse(data);
  for (const p of seed.projects) saveProject(db, p);

  let added = 0;
  let skipped = 0;
  const hundredDaysAgo = new Date(db.now().getTime() - 100 * 86_400_000).toISOString();
  // Variants and replacements refer to other entries, so plain entries go in first.
  const ordered = [
    ...seed.entries.filter((e) => e.variantOf === undefined),
    ...seed.entries.filter((e) => e.variantOf !== undefined),
  ];
  for (const e of ordered) {
    if (getEntry(db, e.id) !== null) {
      skipped += 1;
      continue;
    }
    createEntry(
      db,
      {
        id: e.id,
        type: e.type,
        scope: e.scope,
        scopeKey: e.scopeKey ?? "",
        text: e.fact,
        triggers: e.triggers,
        examples: e.examples,
        stability: e.stability,
        critical: e.critical,
        sensitive: e.sensitive,
        verify: e.verify ?? null,
        fits: e.fits ?? null,
        variantOf: e.variantOf ?? null,
        source: "stated",
        confidence: 5,
      },
      e.staleForTest ? { lastConfirmed: hundredDaysAgo } : {},
    );
    added += 1;
  }
  for (const e of seed.entries) {
    if (e.status !== "superseded" || e.supersededBy === undefined) continue;
    if (getEntry(db, e.id)?.state === "active") markSuperseded(db, e.id, e.supersededBy);
  }

  for (const a of seed.artifacts) {
    const project = getProject(db, a.project);
    if (project === null)
      throw new Error(`Seed artifact ${a.id} names unknown project ${a.project}.`);
    const root = project.roots[0] ?? "";
    saveArtifact(db, {
      id: a.id,
      projectId: a.project,
      kind: a.kind,
      title: a.title,
      phase: a.phase ?? null,
      originHost: "",
      originPath: normalisePath(`${root}/${a.path}`),
      status: "live",
      sessionId: null,
      headings: "",
      extract: "",
    });
  }
  return {
    projects: seed.projects.length,
    entriesAdded: added,
    entriesSkipped: skipped,
    artifacts: seed.artifacts.length,
  };
}
