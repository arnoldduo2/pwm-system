/**
 * Types for the package OpenCode provides to plugins at run time. It is never installed or
 * bundled, so only what index.ts uses is declared.
 */
declare module "@opencode/plugin" {
  interface Brand {
    make(value: string): unknown;
  }
  export const Plugin: {
    define<T>(plugin: T): T;
  };
  export const Skill: {
    ID: Brand;
    Name: Brand;
    Info: { fields: { path: Brand } };
  };
}
