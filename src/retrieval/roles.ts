/** What each role of a team reads about, beyond the words of its task. */
export const ROLE_PROFILES: Readonly<Record<string, readonly string[]>> = {
  architect: ["schema", "architecture", "interface", "constraint"],
  ux: ["design", "interface", "style", "accessibility"],
  reviewer: ["review", "convention", "security"],
  tester: ["test", "verify", "fixture"],
  backend: ["api", "database", "schema"],
  frontend: ["frontend", "component", "style"],
  ops: ["deploy", "release", "environment"],
};

/** The profile name of a role, or null for one nobody defined. */
export function knownRole(role: string | undefined): string | null {
  const name = role?.trim().toLowerCase() ?? "";
  return Object.hasOwn(ROLE_PROFILES, name) ? name : null;
}

export function roleWords(role: string | undefined): readonly string[] {
  const name = knownRole(role);
  return name === null ? [] : (ROLE_PROFILES[name] ?? []);
}
