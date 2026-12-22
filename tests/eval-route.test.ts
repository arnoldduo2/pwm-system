import crypto from "node:crypto";
import fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { TUNING } from "../src/config/tuning.js";
import {
  scoreReminders,
  scoreRoutes,
  type RouteResult,
  type RouteScores,
} from "../src/service/eval.js";
import { idsOf } from "../src/service/heldout.js";
import { route } from "../src/service/router.js";
import { remindersOf } from "./eval-world.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";
import {
  routeCases,
  routeJson,
  routeSeed,
  routeSkills,
  routeText,
  routeTriggers,
  seedRoute,
} from "./route-world.js";

/**
 * The route gate (wave 5b): the router on real retrieval over the blind route set, against
 * tests/fixtures/route/baseline.json. No count of wrong lanes may rise and exact matches may not
 * fall. The baseline is written only by hand, with EVAL_WRITE_BASELINE=1. targets.json holds what
 * must be met before the advice line may be switched on: reported here, not gated. Output holds
 * case ids and numbers, never case text.
 */

const BASELINE = new URL("./fixtures/route/baseline.json", import.meta.url);
/** A fixed day, so that entries fading with age cannot move the figures. */
const NOW = () => new Date("2026-12-16T12:00:00.000Z");

const WRONG = ["reflexWrong", "cheapWithCriticalMiss", "routineWhereFull"] as const;

interface Figures extends RouteScores {
  readonly version: 1;
}

/** The files of the set whose text is no longer what manifest.json names. */
function changed(read: (name: string) => string): string[] {
  const files: Record<string, string> = {
    cases: "cases.json",
    skills: "skills.json",
    triggers: "triggers.json",
    facts: "../eval/facts.json",
    factTriggers: "../eval/triggers.json",
  };
  const manifest = routeJson("manifest.json") as Record<string, string>;
  return Object.entries(files).flatMap(([key, name]) => {
    const text = read(name).replaceAll("\r\n", "\n");
    return manifest[key] === crypto.createHash("sha256").update(text).digest("hex") ? [] : [name];
  });
}

const fileText = (name: string): string =>
  name.startsWith("../")
    ? fs.readFileSync(new URL(`./fixtures/route/${name}`, import.meta.url), "utf8")
    : routeText(name);

/** Everything that makes the gate fail. An empty list passes. */
function problems(now: Figures, baseline: Figures | null, altered: readonly string[]): string[] {
  const found = altered.map((name) => `the set has changed: ${name}`);
  if (now.cases === 0) found.push("no cases were run");
  if (baseline === null) {
    return [...found, "There is no baseline: write one by hand with EVAL_WRITE_BASELINE=1."];
  }
  if (typeof baseline.cases !== "number" || typeof baseline.exact !== "number") {
    return [...found, "the baseline has no figures"];
  }
  if (now.cases < baseline.cases) found.push("cases fell");
  if (now.exact < baseline.exact) {
    found.push(`exact lanes fell from ${String(baseline.exact)} to ${String(now.exact)}`);
  }
  for (const key of WRONG) {
    const was = (baseline as Partial<Figures>)[key]?.length;
    if (was === undefined) found.push(`the baseline has no ${key}`);
    else if (now[key].length > was) {
      found.push(`${key} rose from ${String(was)} to ${String(now[key].length)}`);
    }
  }
  return found;
}

/** The bars of targets.json that these figures do not meet. */
function unmet(now: Figures, full: number): string[] {
  const bars = routeJson("targets.json") as {
    maxReflexWrong: number;
    maxCheapWithCriticalMiss: number;
    maxRoutineWhereFullShare: number;
    exact: string;
  };
  // Worded in the file, so a new wording must be read here before it can pass.
  const exact = bars.exact === "better than always-full" && now.exact > full;
  return [
    ...(now.reflexWrong.length <= bars.maxReflexWrong ? [] : ["reflexWrong"]),
    ...(now.cheapWithCriticalMiss.length <= bars.maxCheapWithCriticalMiss
      ? []
      : ["cheapWithCriticalMiss"]),
    ...(now.routineWhereFull.length / Math.max(1, full) <= bars.maxRoutineWhereFullShare
      ? []
      : ["routineWhereFull"]),
    ...(exact ? [] : ["exact"]),
  ];
}

/** Why the advice line may not be on, or nothing. */
const switchedEarly = (on: boolean, now: Figures, full: number): string[] =>
  on ? unmet(now, full) : [];

const readBaseline = (file: URL): Figures | null =>
  fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Figures) : null;

const seed = routeSeed();
const brain = testBrain(NOW);
seedRoute(brain);
const nowhere = tmpDir("pb-route-nowhere-");
const rootOf = new Map(seed.projects.map((p) => [p.id, p.root]));
const packOf = (task: string, project: string | null) =>
  brain.service.getContext({
    task,
    cwd: project === null ? nowhere : (rootOf.get(project) ?? nowhere),
  });
const critical = new Set(seed.entries.filter((e) => e.critical).map((e) => e.id));

const reminders: Parameters<typeof scoreReminders>[1][number][] = [];
const results: RouteResult[] = routeCases().map((c) => {
  const pack = packOf(c.task, c.project);
  reminders.push({ c, ids: idsOf(pack), ...remindersOf(pack) });
  const got = new Set(idsOf(pack));
  const missed = c.mustRetrieve.filter((id) => !got.has(id));
  return {
    id: c.id,
    label: c.lane,
    lane: route(pack).lane,
    missed,
    missedCritical: missed.filter((id) => critical.has(id)),
  };
});
const figures: Figures = { version: 1, ...scoreRoutes(results) };

if (process.env["EVAL_WRITE_BASELINE"] === "1") {
  fs.writeFileSync(BASELINE, `${JSON.stringify(figures, null, 2)}\n`);
}

/** Reported only: a lane never counts a reminder as an entry returned. */
function reminderLine(): string {
  const s = scoreReminders(critical, reminders);
  return (
    `EVAL route reminders: critical_required ${String(s.criticalRequired)} ` +
    `critical_missed ${String(s.criticalMissed)} ` +
    `critical_missed_after_reminders ${String(s.criticalMissedAfterReminders)} ` +
    `lines ${String(s.lines)} tokens ${String(s.tokens)} ` +
    `(per pack: mean ${(s.tokens / reminders.length).toFixed(0)})`
  );
}

/** The figures beside the owner's bars, and each wrong lane with whose fault it looks to be. */
function scorecard(): string[] {
  const full = results.filter((r) => r.label === "full").length;
  const reflex = results.filter((r) => r.label === "reflex").length;
  const bar = (met: boolean) => (met ? "met" : "not met");
  const share = figures.routineWhereFull.length / Math.max(1, full);
  return [
    `EVAL route: cases ${String(figures.cases)} exact ${String(figures.exact)} ` +
      `(always-full ${String(full)}: ${bar(figures.exact > full)}) ` +
      `reflex_wrong ${String(figures.reflexWrong.length)} (${bar(figures.reflexWrong.length === 0)}) ` +
      `cheap_with_critical_miss ${String(figures.cheapWithCriticalMiss.length)} ` +
      `(${bar(figures.cheapWithCriticalMiss.length === 0)}) ` +
      `routine_where_full ${String(figures.routineWhereFull.length)} of ${String(full)} ` +
      `(${bar(share <= 0.1)}) reflex_given ${String(figures.reflexGiven.length)} of ${String(reflex)}`,
    reminderLine(),
    ...results
      .filter((r) => r.lane !== r.label)
      .map(
        (r) =>
          `EVAL route ${r.id}: ${r.label} got ${r.lane}; ` +
          (r.missed.length === 0
            ? "required returned (rule)"
            : `missed ${String(r.missed.length)}, critical ${String(r.missedCritical.length)} (retrieval)`),
      ),
  ];
}

afterAll(cleanup);

describe("the route gate", () => {
  it("is no worse than the committed baseline", () => {
    console.log(scorecard().join("\n"));
    expect(problems(figures, readBaseline(BASELINE), changed(fileText))).toEqual([]);
  });

  it("has the advice line on only if every bar is met", () => {
    const full = results.filter((r) => r.label === "full").length;
    expect(switchedEarly(TUNING.routeShown, figures, full)).toEqual([]);
  });

  it("measured every case", () => {
    expect(figures.cases).toBe(routeCases().length);
    expect(figures.cases).toBeGreaterThanOrEqual(60);
  });

  it("gives no reflex to a task that is word for word about a skill with no record", () => {
    const skill = routeSkills().find((s) => s.id === "scout-skill-add-check-item");
    expect(skill?.runs).toEqual({ success: 0, failure: 0 });
    const pack = packOf(routeTriggers()["scout-skill-add-check-item"]?.[0] ?? "", "scout");
    expect(pack.resolution.matchClass).toBe("known");
    expect(pack.resolution.unresolved).toEqual([]);
    expect(route(pack).lane).toBe("routine");
  });
});

describe("the route gate fails", () => {
  const worse = (change: Partial<Figures>) => problems({ ...figures, ...change }, figures, []);

  it("without a baseline", () => {
    const missing = readBaseline(new URL("./fixtures/route/no-such.json", import.meta.url));
    expect(missing).toBeNull();
    expect(problems(figures, missing, [])).not.toEqual([]);
  });

  it("when no case was run", () => {
    expect(worse({ ...scoreRoutes([]) })).toContain("no cases were run");
  });

  it("when a file of the set has changed", () => {
    const altered = changed((name) => `${fileText(name)}${name === "cases.json" ? " " : ""}`);
    expect(problems(figures, figures, altered)).toEqual(["the set has changed: cases.json"]);
  });

  it("when the advice line is on and a bar is not met", () => {
    const met: Figures = {
      ...figures,
      exact: 30,
      reflexWrong: [],
      cheapWithCriticalMiss: [],
      routineWhereFull: ["a", "b"],
    };
    expect(switchedEarly(true, met, 21)).toEqual([]);
    const short = { ...met, exact: 21, reflexWrong: ["x"], cheapWithCriticalMiss: ["y"] };
    expect(switchedEarly(true, short, 21)).toEqual([
      "reflexWrong",
      "cheapWithCriticalMiss",
      "exact",
    ]);
    expect(switchedEarly(true, { ...met, routineWhereFull: ["a", "b", "c"] }, 21)).toEqual([
      "routineWhereFull",
    ]);
    expect(switchedEarly(false, short, 21)).toEqual([]);
  });

  it("on each thing that got worse", () => {
    expect(worse({ exact: figures.exact - 1 }).join()).toMatch(/exact lanes fell/);
    for (const key of WRONG) {
      expect(worse({ [key]: [...figures[key], "x"] }).join(), key).toContain(`${key} rose`);
    }
  });
});
