import { execFileSync } from "node:child_process";
import type { Trajectory } from "../engine/types";
import { mineTrajectoryFromLog, type MineOptions } from "./parse";

/** Raw `git log` with diffs in the NUL-delimited format `parseGitLog` expects. */
export function gitLog(repoPath: string, maxCommits = 400): string {
  return execFileSync(
    "git",
    ["-C", repoPath, "log", "-p", "--no-merges", "--no-color", `-n${maxCommits}`, "--format=%x00%H%x00%s%x00%b%x00"],
    { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
  );
}

/** Mine a trajectory of corrections from a repo's git history (the productization entry point). */
export function mineTrajectory(repoPath: string, opts?: MineOptions): Trajectory {
  return mineTrajectoryFromLog(gitLog(repoPath), opts);
}
