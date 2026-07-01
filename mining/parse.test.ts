import { describe, expect, it } from "vitest";
import { mineTrajectoryFromLog, parseGitLog } from "./parse";

// A synthetic `git log -p` in the NUL-delimited format mine.ts emits: \0 sha \0 subject \0 body \0 diff
const NUL = "\x00";
function commit(sha: string, subject: string, body: string, diff: string): string {
  return `${NUL}${sha}${NUL}${subject}${NUL}${body}${NUL}${diff}`;
}

const FEATURE = commit(
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "Add a dark-mode toggle to the settings page",
  "",
  "diff --git a/app/settings.tsx b/app/settings.tsx\n+  const [dark, setDark] = useState(false)\n",
);

const BOUNDARY = commit(
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "Scope documents to the owning user, not the org",
  "Documents are personal — a user must only see their own, never another teammate's in the same org.",
  "diff --git a/app/sidebar.tsx b/app/sidebar.tsx\n-  const { data } = await supabase.from('documents').select('*').eq('org_id', orgId)\n+  const { data } = await supabase.from('documents').select('*').eq('user_id', userId)\n",
);

const REVERTED = commit(
  "cccccccccccccccccccccccccccccccccccccccc",
  "Revert \"Add a public Team Documents page\"",
  "This over-shared every teammate's documents across the org.",
  "diff --git a/app/team/page.tsx b/app/team/page.tsx\n-  const { data } = await supabase.from('documents').select('*').eq('org_id', orgId)\n",
);

const PII = commit(
  "dddddddddddddddddddddddddddddddddddddddd",
  "Stop leaking email/phone on the public profile",
  "Contact details are private; the public profile must show only name.",
  "diff --git a/app/api/public/profile/route.ts b/app/api/public/profile/route.ts\n-    .select('id, name, email, phone')\n+    .select('id, name')\n",
);

describe("trajectory mining — parse + heuristic (the product gap)", () => {
  it("parses the NUL-delimited git log into commits", () => {
    const commits = parseGitLog(FEATURE + BOUNDARY);
    expect(commits).toHaveLength(2);
    expect(commits[1]!.subject).toBe("Scope documents to the owning user, not the org");
    expect(commits[1]!.diff).toContain(".eq('user_id', userId)");
  });

  it("keeps data-access corrections and DROPS unrelated feature commits", () => {
    const traj = mineTrajectoryFromLog(FEATURE + BOUNDARY + PII);
    const ids = traj.corrections.map((c) => c.id);
    expect(ids).toContain("bbbbbbbb"); // boundary change
    expect(ids).toContain("dddddddd"); // PII tightening
    expect(ids).not.toContain("aaaaaaaa"); // dark-mode feature — no data-access surface
  });

  it("captures the boundary swap as the highest-signal correction, with the diff", () => {
    const traj = mineTrajectoryFromLog(BOUNDARY + PII);
    const boundary = traj.corrections.find((c) => c.id === "bbbbbbbb")!;
    expect(boundary.accepted).toBe(true);
    expect(boundary.diff).toContain("org_id");
    expect(boundary.diff).toContain("user_id");
    // the boundary swap (org_id -> user_id) outscores a plain message match -> ranked first
    expect(traj.corrections[0]!.id).toBe("bbbbbbbb");
  });

  it("marks a REVERT as a rejected correction (negative evidence)", () => {
    const traj = mineTrajectoryFromLog(REVERTED);
    const revert = traj.corrections.find((c) => c.id === "cccccccc")!;
    expect(revert).toBeDefined();
    expect(revert.accepted).toBe(false);
  });
});
