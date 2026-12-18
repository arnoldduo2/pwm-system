import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HOSTS, advertisementOf, levelOf } from "../src/install/hosts.js";
import { ANTIGRAVITY_ADVERTISEMENT } from "../src/plugins/antigravity/adapter.js";
import { CODEX_ADVERTISEMENT } from "../src/plugins/codex/adapter.js";
import {
  LIFECYCLE_EVENTS,
  missingCapabilities,
  type CapabilityAdvertisement,
} from "../src/plugins/contract/host-adapter.js";
import { repoRoot } from "./helpers.js";

/**
 * A host's advertisement may say `hook` for an event only if a made-up fixture shows the documented
 * input (tests/fixtures/hosts) AND, for the registry, a recorded live check says it was delivered
 * (docs/evidence/vision-wave5c.md). Hosts with an older record of their own (Claude Code, OpenCode)
 * are outside this rule: their evidence is in the earlier waves' notes.
 */

const FIXTURES = path.join(repoRoot, "tests", "fixtures", "hosts");
const EVIDENCE = path.join(repoRoot, "docs", "evidence", "vision-wave5c.md");
const NEW_HOSTS = ["codex", "antigravity"] as const;

const manifest = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, "manifest.json"), "utf8"),
) as Record<string, Record<string, string>>;

/** The rows of the evidence note's table of recorded checks: `| host | event | delivered |`. */
function recordedChecks(text: string): { host: string; event: string; outcome: string }[] {
  return [
    ...text.matchAll(/^\|\s*(codex|antigravity)\s*\|\s*([a-z-]+)\s*\|\s*([a-z ]+?)\s*\|/gm),
  ].map((m) => ({ host: m[1] ?? "", event: m[2] ?? "", outcome: m[3] ?? "" }));
}

const recorded = recordedChecks(fs.existsSync(EVIDENCE) ? fs.readFileSync(EVIDENCE, "utf8") : "");
const delivered = (host: string, event: string): boolean =>
  recorded.some((r) => r.host === host && r.event === event && r.outcome === "delivered");

/** The hook events of an advertisement that have no fixture. */
function withoutFixture(ad: CapabilityAdvertisement): string[] {
  const files = manifest[ad.hostId] ?? {};
  return LIFECYCLE_EVENTS.filter((event) => ad.events[event] === "hook").filter((event) => {
    const file = files[event];
    return file === undefined || !fs.existsSync(path.join(FIXTURES, file));
  });
}

describe("a hook is advertised only with a fixture", () => {
  it.each([CODEX_ADVERTISEMENT, ANTIGRAVITY_ADVERTISEMENT])(
    "$hostId: every hook event of its adapter has a fixture",
    (ad) => {
      expect(withoutFixture(ad)).toEqual([]);
    },
  );

  it("the check catches an event claimed without one", () => {
    const greedy: CapabilityAdvertisement = {
      ...CODEX_ADVERTISEMENT,
      events: { ...CODEX_ADVERTISEMENT.events, "artifact-written": "hook", "task-end": "hook" },
    };
    expect(withoutFixture(greedy)).toEqual(["artifact-written", "task-end"]);
    const dangling: CapabilityAdvertisement = {
      ...ANTIGRAVITY_ADVERTISEMENT,
      hostId: "antigravity-elsewhere",
    };
    expect(withoutFixture(dangling).length).toBeGreaterThan(0);
  });

  it.each(NEW_HOSTS)(
    "%s: the registry advertises a hook only where a live check recorded it delivered",
    (host) => {
      const ad = advertisementOf(host);
      for (const event of LIFECYCLE_EVENTS) {
        if (ad.events[event] === "hook") {
          expect(delivered(host, event), `${host} ${event}`).toBe(true);
        }
      }
    },
  );

  it.each(NEW_HOSTS)("%s: a level above A needs every hook event recorded as delivered", (host) => {
    if (levelOf(host) === "A") return;
    for (const event of LIFECYCLE_EVENTS) {
      if (advertisementOf(host).events[event] === "hook") {
        expect(delivered(host, event), `${host} ${event}`).toBe(true);
      }
    }
    expect(missingCapabilities(advertisementOf(host))).toEqual([]);
  });

  it("until a live check is recorded, both stay level A and the registry lists no hook", () => {
    for (const host of NEW_HOSTS) {
      const recordedFor = recorded.filter((r) => r.host === host && r.outcome === "delivered");
      if (recordedFor.length > 0) continue;
      expect(levelOf(host), host).toBe("A");
      expect(Object.values(advertisementOf(host).events), host).not.toContain("hook");
      expect(HOSTS.find((h) => h.id === host)?.today, host).toBe("A");
    }
  });

  it("every recorded check names a real event and an allowed outcome", () => {
    for (const r of recorded) {
      expect(LIFECYCLE_EVENTS as readonly string[], r.event).toContain(r.event);
      expect(["delivered", "not delivered", "unknown"], `${r.host} ${r.event}`).toContain(
        r.outcome,
      );
    }
  });
});
