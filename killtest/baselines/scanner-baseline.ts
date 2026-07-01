import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { BaselineResult } from "../types";

export interface ScannerOutcome extends BaselineResult {
  /** False when no scanner could be run; the result is then empty and reported as not-run. */
  ran: boolean;
  tools: string[];
  note: string;
}

/**
 * Baseline A — Security scanners (spec §9.2): Semgrep (+ Snyk if available). Runs
 * Semgrep with its OFF-THE-SHELF registry rules (`--config auto`) — NOT a custom
 * tenant rule, which would be cheating. The honest question is what a stock
 * scanner flags; on these fixtures it flags nothing tenant-isolation-specific
 * (tenant isolation is app intent, not a fixed vulnerability pattern). When no
 * scanner can run, returns ran=false with an empty flag set rather than
 * fabricating results (spec §12).
 */
export function runScannerBaseline(projectPath: string): ScannerOutcome {
  const tools: string[] = [];
  const flagged = new Set<string>();
  const notes: string[] = [];

  const semgrep = resolveSemgrep();
  if (semgrep) {
    tools.push("semgrep");
    const { locations, ok, err } = runSemgrep(semgrep, projectPath);
    if (ok) for (const loc of locations) flagged.add(loc);
    else notes.push(`semgrep error: ${err}`);
  } else {
    notes.push("semgrep not found");
  }

  if (hasBinary("snyk")) {
    tools.push("snyk");
    notes.push("snyk present but requires auth+network; not run headlessly");
  } else {
    notes.push("snyk not found / not authenticated");
  }

  const ran = flagged.size > 0 || (tools.includes("semgrep") && notes.every((n) => !n.startsWith("semgrep error")));
  return {
    name: "snyk+semgrep",
    flaggedLocations: [...flagged],
    ran: tools.includes("semgrep"),
    tools,
    note: tools.includes("semgrep")
      ? `Ran semgrep --config auto (off-the-shelf rules). ${notes.join("; ")}.`
      : `Not run: no scanner available. ${notes.join("; ")}.`,
  };
}

/** Find a working semgrep: env override, PATH, or the active Python's Scripts dir. */
function resolveSemgrep(): string[] | null {
  const candidates: string[][] = [];
  if (process.env.GUARANTOR_SEMGREP_BIN) candidates.push([process.env.GUARANTOR_SEMGREP_BIN]);
  candidates.push([process.platform === "win32" ? "semgrep.exe" : "semgrep"]);
  candidates.push(["semgrep"]);
  const scriptsDir = pythonScriptsDir();
  if (scriptsDir) candidates.push([path.join(scriptsDir, process.platform === "win32" ? "semgrep.exe" : "semgrep")]);

  for (const cmd of candidates) {
    try {
      execFileSync(cmd[0]!, [...cmd.slice(1), "--version"], { stdio: "ignore", timeout: 20_000 });
      return cmd;
    } catch {
      // try next
    }
  }
  return null;
}

function pythonScriptsDir(): string | undefined {
  for (const py of ["python", "python3"]) {
    try {
      const out = execFileSync(py, ["-c", "import sysconfig;print(sysconfig.get_path('scripts'))"], {
        encoding: "utf8",
        timeout: 20_000,
      });
      const dir = out.trim();
      if (dir && fs.existsSync(dir)) return dir;
    } catch {
      // try next
    }
  }
  return undefined;
}

function runSemgrep(cmd: string[], projectPath: string): { locations: string[]; ok: boolean; err?: string } {
  try {
    const out = execFileSync(
      cmd[0]!,
      [...cmd.slice(1), "scan", "--config", "auto", "--json", "--quiet", projectPath],
      { encoding: "utf8", maxBuffer: 128 * 1024 * 1024, timeout: 300_000, stdio: ["ignore", "pipe", "ignore"] },
    );
    const parsed = JSON.parse(out) as { results?: { path: string; start?: { line?: number } }[] };
    return {
      ok: true,
      locations: (parsed.results ?? []).map(
        (r) => `${path.relative(projectPath, r.path).replaceAll("\\", "/")}:${r.start?.line ?? 0}`,
      ),
    };
  } catch (e) {
    return { ok: false, locations: [], err: e instanceof Error ? e.message.slice(0, 200) : String(e) };
  }
}

function hasBinary(name: string): boolean {
  try {
    execFileSync(name, ["--version"], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}
