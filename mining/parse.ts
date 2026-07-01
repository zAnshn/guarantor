import type { Correction, Trajectory } from "../engine/types";

/**
 * Trajectory mining — the productization piece. The inverse planner needs a "trajectory" of
 * user corrections; a team's GIT HISTORY *is* one. A commit that tightens a data-access pattern
 * ("scope documents to the owner, not the org") is exactly a correction (docvault's c2). This
 * turns commits into the same `Trajectory` shape the planner consumes — no hand-authored JSON.
 *
 * The git interaction lives in `mine.ts`; this module is the PURE core (text -> Trajectory),
 * so the heuristic is testable offline.
 */
export interface ParsedCommit {
  sha: string;
  subject: string;
  body: string;
  diff: string;
}

/** Data-access / isolation surface in a diff — the change has to touch the relevant code. */
const DATA_ACCESS_RE =
  /\.(from|select|eq|insert|update|delete|upsert|rpc)\(|create\s+policy|using\s*\(|with\s+check|row\s+level\s+security|\b(workspace_id|org_id|organization_id|tenant_id|account_id|team_id|user_id|owner_id|created_by)\b/i;

/** Intent vocabulary in a commit message — signals the change was a CORRECTION, not a feature. */
const INTENT_RE =
  /\b(scope|scoped|scoping|tenant|isolat\w*|leak\w*|expos\w*|private|public|permission|owner\w*|redact\w*|\bpii\b|secur\w*|unauthor\w*|cross[-\s]?(account|tenant|org|user)|over[-\s]?shar\w*|only .* own|must not|should not|not .* others?|forbid|restrict\w*|authoriz\w*|access control|idor)\b/i;

const REVERT_RE = /^revert\b/i;

/** A scope/column change in the diff itself (org_id -> user_id, removing a sensitive column). */
function diffShowsScopeChange(diff: string): boolean {
  const removedKeys = new Set<string>();
  const addedKeys = new Set<string>();
  const KEY_RE = /\b(workspace_id|org_id|organization_id|tenant_id|account_id|team_id|user_id|owner_id|created_by)\b/gi;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    const set = line.startsWith("+") ? addedKeys : line.startsWith("-") ? removedKeys : undefined;
    if (!set) continue;
    for (const m of line.matchAll(KEY_RE)) set.add(m[1]!.toLowerCase());
  }
  // a boundary key was swapped (present on exactly one side)
  for (const k of removedKeys) if (!addedKeys.has(k)) return true;
  for (const k of addedKeys) if (!removedKeys.has(k)) return true;
  return false;
}

/** Keep only diff hunks (and file headers) that touch the data-access surface; cap the size. */
function trimDiff(diff: string, max = 1200): string {
  const blocks = diff.split(/^(?=diff --git )/m);
  const kept = blocks.filter((b) => DATA_ACCESS_RE.test(b));
  const out = (kept.length ? kept.join("") : diff).trim();
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

export interface ScoredCorrection extends Correction {
  /** How strongly this commit looks like an intent correction (for ranking). */
  score: number;
  sha: string;
}

/** Parse `git log` (the `mine.ts` format) into commits. */
export function parseGitLog(raw: string): ParsedCommit[] {
  // Each commit is emitted as: \0 sha \0 subject \0 body \0 <diff>
  const tokens = raw.split("\x00");
  const commits: ParsedCommit[] = [];
  // tokens[0] is leading junk before the first \0; then groups of 4.
  for (let i = 1; i + 3 < tokens.length; i += 4) {
    commits.push({
      sha: (tokens[i] ?? "").trim(),
      subject: (tokens[i + 1] ?? "").trim(),
      body: (tokens[i + 2] ?? "").trim(),
      diff: tokens[i + 3] ?? "",
    });
  }
  return commits;
}

export interface MineOptions {
  /** Keep at most this many corrections (highest-scoring first). */
  cap?: number;
}

/** Score a commit as an intent correction, or return 0 to drop it. */
function scoreCommit(c: ParsedCommit): number {
  if (!DATA_ACCESS_RE.test(c.diff)) return 0; // must touch the relevant surface
  const msg = `${c.subject}\n${c.body}`;
  let score = 0;
  if (INTENT_RE.test(msg)) score += 2;
  if (diffShowsScopeChange(c.diff)) score += 3; // a boundary swap is the strongest signal
  if (REVERT_RE.test(c.subject)) score += 1;
  return score;
}

/** Turn a git log into a Trajectory of corrections (pure — the testable core). */
export function mineTrajectoryFromLog(raw: string, opts: MineOptions = {}): Trajectory {
  const scored: ScoredCorrection[] = [];
  for (const c of parseGitLog(raw)) {
    const score = scoreCommit(c);
    if (score === 0) continue;
    scored.push({
      id: c.sha.slice(0, 8),
      text: c.body ? `${c.subject}\n${c.body}` : c.subject,
      diff: trimDiff(c.diff),
      // A revert is the team REJECTING the reverted change — negative evidence.
      accepted: !REVERT_RE.test(c.subject),
      score,
      sha: c.sha,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  const cap = opts.cap ?? 12;
  const corrections: Correction[] = scored.slice(0, cap).map(({ id, text, diff, accepted }) => ({ id, text, diff, accepted }));
  return { corrections };
}
