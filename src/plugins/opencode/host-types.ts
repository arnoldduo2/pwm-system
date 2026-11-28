/**
 * The part of OpenCode's V2 plugin API this plugin uses, typed narrowly from the probe of 2.3.2
 * (docs/design-notes/2026-11-28-opencode-rebuild.md, section 2). Everything a hook receives is
 * `unknown` and checked where it is read.
 */

export interface Registration {
  dispose?(): unknown;
}

export interface McpServerConfig {
  type: "local";
  command: string[];
  cwd: string;
  environment: Record<string, string>;
  codemode: boolean;
}

export interface SkillFields {
  id: string;
  name: string;
  description: string;
  path: string;
  content: string;
}

export interface SessionKey {
  sessionID: string;
}

export type HookRegistrar = (
  name: string,
  hook: (event: unknown) => unknown,
) => Promise<Registration | undefined>;

export interface HostContext {
  location: { directory: string };
  mcp: {
    transform(
      edit: (editor: { set(name: string, config: McpServerConfig): void }) => void,
    ): Promise<unknown>;
  };
  skill: {
    transform(edit: (editor: { add(skill: unknown): void }) => void): Promise<unknown>;
  };
  session: {
    hook: HookRegistrar;
    get(key: SessionKey): Promise<unknown>;
    context(key: SessionKey): Promise<unknown>;
    instructions: {
      entry: {
        put(entry: SessionKey & { key: string; value: string }): Promise<unknown>;
        remove(entry: SessionKey & { key: string }): Promise<unknown>;
      };
    };
  };
  tool: { hook: HookRegistrar };
  event: {
    subscribe(options: { types: string[]; signal: AbortSignal }): AsyncIterable<unknown>;
  };
}
