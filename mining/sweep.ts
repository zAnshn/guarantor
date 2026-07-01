import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { siblingSweep, type FixSignature, type SiblingFinding } from "./sibling-sweep";

/**
 * The end-to-end differential-enforcement pipeline (`npm run mine --sweep`): for a data-access
 * FIX commit, materialize its before/after trees, extract the BEFORE→AFTER signature, and sweep
 * the CURRENT tree for the unfixed siblings — "you gated X in commit Y, but these still match the
 * old shape." Composes with the LLM regression-classifier (the precision arbiter).
 */
function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

export interface SweepFixResult {
  sha: string;
  subject: string;
  signatures: FixSignature[];
  siblings: SiblingFinding[];
}

/** Sweep one fix commit. `scope` (repo-relative subdir, e.g. "apps/web/src/app/api") narrows the
 *  analysis on a big monorepo; default "" = the whole repo. */
export function sweepFix(repo: string, sha: string, scope = ""): SweepFixResult {
  try {
    git(repo, "config", "core.longpaths", "true"); // Windows deep-path safety
  } catch {
    /* non-fatal */
  }
  const subject = git(repo, "log", "-1", "--format=%s", sha).trim();
  const scopeNorm = scope.replace(/\\/g, "/").replace(/\/+$/, "");
  const touched = git(repo, "diff", "--name-only", `${sha}~1`, sha)
    .split("\n")
    .map((f) => f.trim().replace(/\\/g, "/"))
    .filter(Boolean)
    .filter((f) => !scopeNorm || f.startsWith(`${scopeNorm}/`))
    .map((f) => (scopeNorm ? f.slice(scopeNorm.length + 1) : f));

  const before = mkdtempSync(path.join(tmpdir(), "gx-before-"));
  const after = mkdtempSync(path.join(tmpdir(), "gx-after-"));
  const cleanup = () => {
    for (const w of [before, after]) {
      try {
        git(repo, "worktree", "remove", "--force", w);
      } catch {
        /* ignore */
      }
      rmSync(w, { recursive: true, force: true });
    }
  };
  try {
    git(repo, "worktree", "add", "--detach", "-q", before, `${sha}~1`);
    git(repo, "worktree", "add", "--detach", "-q", after, sha);
    const join = (base: string) => (scopeNorm ? path.join(base, scopeNorm) : base);
    const { signatures, siblings } = siblingSweep({
      beforePath: join(before),
      afterPath: join(after),
      currentPath: join(repo),
      touchedFiles: touched,
    });
    return { sha: sha.slice(0, 8), subject, signatures, siblings };
  } finally {
    cleanup();
  }
}

const DATA_ACCESS_FIX_RE =
  /\.(from|select|eq|insert|update|delete|rpc)\(|create\s+policy|\b(workspace_id|ws_id|org_id|user_id|owner_id|created_by|tenant_id)\b|getPermissions|withoutPermission|rls|policy/i;
const INTENT_FIX_RE = /\b(fix|prevent|restrict|secure|gate|scope|guard|enforce|protect|require)\w*\b.*\b(access|scope|tenant|permission|leak|expos|isolat|privat|owner|guard|gate)/i;

/** Candidate data-access FIX commits to sweep (message + a touched data-access file). */
export function candidateFixCommits(repo: string, cap = 20): Array<{ sha: string; subject: string }> {
  const log = git(repo, "log", "--no-merges", "--format=%H%x09%s", `-n800`).split("\n").filter(Boolean);
  const out: Array<{ sha: string; subject: string }> = [];
  for (const line of log) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const sha = line.slice(0, tab);
    const subject = line.slice(tab + 1);
    if (!INTENT_FIX_RE.test(subject)) continue;
    let diff = "";
    try {
      diff = git(repo, "show", "--no-color", "--format=", "-U0", sha);
    } catch {
      continue;
    }
    if (!DATA_ACCESS_FIX_RE.test(diff)) continue;
    out.push({ sha, subject });
    if (out.length >= cap) break;
  }
  return out;
}

export interface SweepRepoOptions {
  scope?: string;
  /** Limit how many candidate fix commits to sweep (cost control on large repos). */
  maxFixes?: number;
  /** Optional precision arbiter: keep a sibling only if classify(sibling) resolves true. */
  classify?: (s: SiblingFinding) => Promise<boolean>;
}

/** Sweep a repo end-to-end: discover candidate fix commits, sweep each, (optionally) classify. */
export async function sweepRepo(repo: string, opts: SweepRepoOptions = {}): Promise<SweepFixResult[]> {
  const fixes = candidateFixCommits(repo, opts.maxFixes ?? 20);
  const results: SweepFixResult[] = [];
  for (const f of fixes) {
    let r: SweepFixResult;
    try {
      r = sweepFix(repo, f.sha, opts.scope ?? "");
    } catch {
      continue;
    }
    if (r.siblings.length === 0) continue;
    if (opts.classify) {
      const kept: SiblingFinding[] = [];
      for (const s of r.siblings) if (await opts.classify(s)) kept.push(s);
      r = { ...r, siblings: kept };
    }
    if (r.siblings.length > 0) results.push(r);
  }
  return results;
}
