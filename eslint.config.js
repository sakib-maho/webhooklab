import tsParser from "@typescript-eslint/parser";
import tsPlugin from "@typescript-eslint/eslint-plugin";

export default [
  { ignores: ["**/dist/**", "node_modules/**", "pnpm-lock.yaml"] },
  {
    files: ["**/*.ts"],
    languageOptions: { parser: tsParser, parserOptions: { ecmaVersion: "latest", sourceType: "module" } },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      "no-debugger": "error",
      "no-duplicate-imports": "error",
      "@typescript-eslint/no-explicit-any": "error"
    }
  }
];
