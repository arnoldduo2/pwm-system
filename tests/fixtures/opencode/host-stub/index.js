// Stand-in for the package OpenCode provides to its plugins.
const same = (value) => value;
export const Plugin = { define: same };
export const Skill = {
  ID: { make: same },
  Name: { make: same },
  Info: { fields: { path: { make: same } } },
};
