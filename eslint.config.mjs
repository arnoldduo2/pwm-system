import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "plugin/server/**",
      // The separate React app and its build output (the app has its own eslint config).
      "ui/**",
      "plugin/ui/**",
      // Build output of src/plugins/opencode, which is linted.
      "plugin/opencode/**",
      ".project-brain/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.name='eval']", message: "eval is banned." },
        { selector: "NewExpression[callee.name='Function']", message: "new Function is banned." },
      ],
    },
  },
  {
    files: ["scripts/**/*.mjs", "tests/fixtures/**/*.mjs", "*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        fetch: "readonly",
        AbortSignal: "readonly",
        setTimeout: "readonly",
        clearTimeout: "readonly",
      },
    },
  },
);
