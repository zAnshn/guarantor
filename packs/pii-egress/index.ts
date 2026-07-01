import type { CorrectnessPack, Evidence, Goal, ProjectInputs, RawDivergence, ViolationSpec } from "../../engine/types";
import { analyze as runAnalyze } from "./analyze";
import { closure as buildClosure } from "./closure";
import { schemaEvidence as buildSchemaEvidence, scopeHints as buildScopeHints } from "./evidence";

/**
 * PII-Egress Pack — the SECOND correctness class. Same engine, same inverse-planning §7 prompt
 * (class-parameterized), same goal-ablation moat — only the pack is swapped. Proves the
 * spike's architectural bet: the method is class-general, not a tenant-isolation trick.
 */
export class PiiEgressPack implements CorrectnessPack {
  readonly class = "pii_egress" as const;

  schemaEvidence(inputs: ProjectInputs): Evidence[] {
    return buildSchemaEvidence(inputs);
  }

  scopeHints(inputs: ProjectInputs): string[] {
    return buildScopeHints(inputs);
  }

  closure(goals: Goal[], inputs: ProjectInputs): ViolationSpec[] {
    return buildClosure(goals, inputs);
  }

  analyze(specs: ViolationSpec[], goals: Goal[], inputs: ProjectInputs): RawDivergence[] {
    return runAnalyze(specs, goals, inputs);
  }
}

export const piiEgressPack = new PiiEgressPack();

export * from "./types";
