import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../../src/config/limits.js";
import {
  installOpencodePlugin,
  readBrainMarker,
  uninstallOpencodePlugin,
} from "../../src/install/plugin.js";

const PLUGIN = "project-brain";
const pluginDir = (home: string) => path.join(home, ".config", "opencode", "plugins", PLUGIN);
const brainFile = (home: string) => path.join(pluginDir(home), "brain.json");
const repoRoot = () => path.resolve(import.meta.dirname, "..", "..");
const expectedBundle = path.resolve(repoRoot(), "plugin", "server", "brain.mjs");

describe("installOpencodePlugin / uninstallOpencodePlugin", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pb-opencode-home-"));

  it("installs: copies plugin/opencode/* and writes brain.json naming the bundle and version", () => {
    installOpencodePlugin(home);

    expect(fs.existsSync(pluginDir(home))).toBe(true);
    // The plugin files themselves are copied.
    expect(fs.existsSync(path.join(pluginDir(home), "index.ts"))).toBe(true);
    // brain.json is the version marker.
    const brain = JSON.parse(fs.readFileSync(brainFile(home), "utf8")) as {
      readonly bundle: string;
      readonly version: string;
    };
    expect(brain).toEqual({ bundle: expectedBundle, version: VERSION });
    expect(fs.existsSync(brain.bundle)).toBe(true);
  });

  it("uninstalls: removes the directory only when it carries the marker", () => {
    installOpencodePlugin(home);

    uninstallOpencodePlugin(home);

    expect(fs.existsSync(pluginDir(home))).toBe(false);
  });

  it("reinstall replaces: an older marker is swapped for this build's", () => {
    installOpencodePlugin(home);

    fs.writeFileSync(brainFile(home), JSON.stringify({ bundle: expectedBundle, version: "0.0.1" }));

    installOpencodePlugin(home);

    const marker = readBrainMarker(pluginDir(home));
    expect(marker).toEqual({ bundle: expectedBundle, version: VERSION });
  });

  it("refuses an unmarked directory and leaves it alone", () => {
    fs.mkdirSync(pluginDir(home), { recursive: true });
    fs.writeFileSync(path.join(pluginDir(home), "junk.txt"), "not ours");
    // A brain.json without a version marker is still unmarked.
    fs.writeFileSync(brainFile(home), JSON.stringify({}));

    expect(() => {
      uninstallOpencodePlugin(home);
    }).toThrow(/refus/i);
    expect(fs.existsSync(pluginDir(home))).toBe(true);
  });
});
