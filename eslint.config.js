// Only the React hooks rules. Typecheck and tests miss stale closures and conditional hooks; these
// two rules catch them. Style is deliberately not linted, and no other rules belong here unless the
// task is about tooling. Install once: npm install -D eslint eslint-plugin-react-hooks @typescript-eslint/parser
import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";

export default [
  { ignores: ["dist/**", "node_modules/**", ".harness/**", "coverage/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
];
