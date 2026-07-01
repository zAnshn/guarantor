import { defineConfig } from "vitest/config";

// Scope test discovery to THIS project's tests. Without this, Vitest globs
// `**/*.test.ts` across the whole tree and picks up the cloned real repos under
// `.realcorpus/` (e.g. app-17 has thousands of test files).
export default defineConfig({
  test: {
    include: ["engine/**/*.test.ts", "packs/**/*.test.ts", "killtest/**/*.test.ts", "cli/**/*.test.ts", "mining/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**", ".realcorpus/**", "fixtures/**"],
  },
});
