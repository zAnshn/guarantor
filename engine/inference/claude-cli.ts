import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InferenceProvider, InferenceRequest } from "./provider";

/**
 * Real inverse-planner backed by the local `claude` CLI (Claude Code), which uses
 * the user's Claude subscription — no API key needed. This is how the spike
 * exercises the actual SPEC §2 mechanism (a strong independent model doing inverse
 * planning) without the Anthropic SDK.
 *
 * The §7 prompt is delivered with zero shell-escaping: the system prompt goes to a
 * temp file via `--system-prompt-file` (full replacement of the agent system
 * prompt), and the user prompt is piped on stdin. Output is the `result` field of
 * the `--output-format json` envelope; the client then extracts the GoalModel JSON
 * from it.
 *
 * Independence (§7) holds: the builder under test is a separate AI app builder;
 * the analyzer's planner is Claude, recorded as the provider id for auditing.
 * Note: unlike the mock, this is NON-deterministic — kill-test runs using it will
 * vary run-to-run.
 */
export class ClaudeCliInferenceProvider implements InferenceProvider {
  readonly id: string;
  readonly independent = true;
  private readonly bin: string;
  private readonly model: string;

  constructor(opts: { model?: string; bin?: string } = {}) {
    this.model = opts.model ?? process.env.GUARANTOR_INFERENCE_MODEL ?? "claude-opus-4-8";
    this.bin = opts.bin ?? process.env.GUARANTOR_CLAUDE_BIN ?? (process.platform === "win32" ? "claude.exe" : "claude");
    this.id = `claude-cli:${this.model}`;
  }

  async infer(req: InferenceRequest): Promise<string> {
    const dir = mkdtempSync(path.join(os.tmpdir(), "guarantor-inf-"));
    const sysFile = path.join(dir, "system.txt");
    writeFileSync(sysFile, req.system, "utf8");
    try {
      const stdout = execFileSync(
        this.bin,
        ["-p", "--system-prompt-file", sysFile, "--output-format", "json", "--model", this.model],
        { input: req.user, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 180_000 },
      );
      const envelope = JSON.parse(stdout) as { result?: string; is_error?: boolean; subtype?: string };
      if (envelope.is_error || typeof envelope.result !== "string") {
        throw new Error(`claude CLI returned an error envelope (subtype=${envelope.subtype}): ${stdout.slice(0, 500)}`);
      }
      return envelope.result;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

/** Whether the `claude` CLI is invocable (used by the "auto" provider resolution). */
export function claudeCliAvailable(bin?: string): boolean {
  const candidate = bin ?? process.env.GUARANTOR_CLAUDE_BIN ?? (process.platform === "win32" ? "claude.exe" : "claude");
  try {
    execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}
