import { Plugin } from "@opencode/plugin";
import { setup } from "../../src/plugins/opencode/plugin.ts";

export default Plugin.define({
  id: "opencode-project-brain",
  setup,
});
