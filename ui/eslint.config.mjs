import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "dist/**",
      "coverage/**",
      "test-results/**",
      "playwright-report/**",
      "blob-report/**",
    ],
  },
  js.configs.recommended,
  {
    files: ["**/*.ts", "**/*.tsx"],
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
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message: "Store text is shown as text: dangerouslySetInnerHTML is banned.",
        },
        {
          selector: "Property[key.name='dangerouslySetInnerHTML']",
          message: "Store text is shown as text: dangerouslySetInnerHTML is banned.",
        },
        {
          selector: "JSXAttribute[name.name='style']",
          message: "The page's Content-Security-Policy blocks inline styles: use a CSS class.",
        },
      ],
      "no-restricted-properties": [
        "error",
        { property: "innerHTML", message: "Store text is shown as text, never as HTML." },
        { property: "outerHTML", message: "Store text is shown as text, never as HTML." },
        { property: "insertAdjacentHTML", message: "Store text is shown as text, never as HTML." },
        ...["window", "globalThis", "self"].flatMap((object) =>
          ["localStorage", "sessionStorage", "indexedDB"].map((property) => ({
            object,
            property,
            message: "The secret lives in memory only: no browser storage.",
          })),
        ),
        { object: "document", property: "cookie", message: "The page sets and reads no cookie." },
      ],
      "no-restricted-globals": [
        "error",
        { name: "localStorage", message: "The secret lives in memory only." },
        { name: "sessionStorage", message: "The secret lives in memory only." },
        { name: "indexedDB", message: "The secret lives in memory only." },
      ],
    },
  },
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "e2e/**/*.ts"],
    // Tests read storage and cookies to prove nothing was written there, and the end-to-end
    // run reads a control's markup to name it in a failure.
    rules: { "no-restricted-globals": "off", "no-restricted-properties": "off" },
  },
);
