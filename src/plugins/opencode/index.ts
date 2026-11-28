/**
 * The entry OpenCode loads. Built into plugin/opencode/index.js; the host provides
 * `@opencode/plugin`, which is the only package it imports.
 */
import { Plugin, Skill } from "@opencode/plugin";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { HostContext } from "./host-types.js";
import { setup } from "./plugin.js";

export default Plugin.define({
  id: "project-brain",
  setup: (ctx: HostContext) =>
    setup(ctx, {
      pluginDir: path.dirname(fileURLToPath(import.meta.url)),
      skill: (fields) => ({
        ...fields,
        id: Skill.ID.make(fields.id),
        name: Skill.Name.make(fields.name),
        path: Skill.Info.fields.path.make(fields.path),
      }),
    }),
});
