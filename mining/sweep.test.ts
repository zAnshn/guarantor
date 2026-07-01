import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { candidateFixCommits, sweepFix, sweepRepo } from "./sweep";

function gitAvailable(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const handler = (fn: string, col: string) =>
  `import { createClient } from "@/lib/supabase";\nexport async function ${fn}(id: string) {\n  const supabase = createClient();\n  return supabase.from("documents").select("*").eq("${col}", id);\n}\n`;

/** Build a repo: a.ts + b.ts both scope documents by org_id; a fix scopes a.ts to user_id. */
function buildRepo(): string {
  const repo = mkdtempSync(path.join(tmpdir(), "gx-sweep-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "core.autocrlf=false", ...a], { stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "t@t.t");
  git("config", "user.name", "t");
  mkdirSync(path.join(repo, "app"), { recursive: true });
  writeFileSync(path.join(repo, "app", "a.ts"), handler("readA", "org_id"));
  writeFileSync(path.join(repo, "app", "b.ts"), handler("readB", "org_id"));
  git("add", "-A");
  git("commit", "-q", "-m", "Add document readers");
  writeFileSync(path.join(repo, "app", "a.ts"), handler("readA", "user_id"));
  git("add", "-A");
  git("commit", "-q", "-m", "fix: scope document access to the owning user");
  return repo;
}

describe("sweep orchestrator — end-to-end differential enforcement", () => {
  it.skipIf(!gitAvailable())("sweepFix flags the unfixed sibling of a fix commit, not the fixed path", () => {
    const repo = buildRepo();
    try {
      const r = sweepFix(repo, "HEAD");
      expect(r.signatures.some((s) => s.kind === "scope-tightened")).toBe(true);
      const locs = r.siblings.map((s) => s.location);
      expect(locs.some((l) => l.includes("b.ts:readB"))).toBe(true); // unfixed sibling
      expect(locs.some((l) => l.includes("a.ts:readA"))).toBe(false); // the fixed path
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it.skipIf(!gitAvailable())("candidateFixCommits finds the data-access fix, and sweepRepo + classify filters", async () => {
    const repo = buildRepo();
    try {
      expect(candidateFixCommits(repo).some((c) => /scope document access/.test(c.subject))).toBe(true);

      const all = await sweepRepo(repo, {});
      expect(all.flatMap((r) => r.siblings).some((s) => s.location.includes("b.ts"))).toBe(true);

      // a classify stub that rejects everything -> no findings survive
      const none = await sweepRepo(repo, { classify: async () => false });
      expect(none.flatMap((r) => r.siblings)).toHaveLength(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
