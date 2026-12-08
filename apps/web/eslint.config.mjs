import { FlatCompat } from "@eslint/eslintrc";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
const compat = new FlatCompat({
  baseDirectory: currentDirectory,
});

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      ".next-launch*/**",
      "out/**",
      "build/**",
      "dist/**",
      "coverage/**",
      "next-env.d.ts",
      // Routes Workflow generates at build time (src/workflows/).
      "src/app/.well-known/workflow/**",
      // PDF.js files copied in by next.config.ts for the source viewer.
      "public/pdfjs/**",
    ],
  },
  ...compat.extends("next/core-web-vitals"),
];

export default eslintConfig;
