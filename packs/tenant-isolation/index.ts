import type {
  CorrectnessPack,
  Evidence,
  Goal,
  ProjectInputs,
  RawDivergence,
  ViolationSpec,
} from "../../engine/types";
import { analyze as runAnalyze } from "./analyze";
import { closure as buildClosure } from "./closure";
import { schemaEvidence as buildSchemaEvidence, scopeHints as buildScopeHints } from "./evidence";

/**
 * Tenant-Isolation Pack — the defensible core (spec §5.3–§5.4). See docs/DESIGN.md.
 * The engine drives it; it knows nothing about the engine.
 */
export class TenantIsolationPack implements CorrectnessPack {
  readonly class = "tenant_isolation" as const;

  schemaEvidence(inputs: ProjectInputs): Evidence[] {
    return buildSchemaEvidence(inputs);
  }

  scopeHints(inputs: ProjectInputs): string[] {
    return buildScopeHints(inputs);
  }

  closure(goals: Goal[], inputs: ProjectInputs): ViolationSpec[] {
    return buildClosure(goals, inputs);
  }

  analyze(specs: ViolationSpec[], goals: Goal[], inputs: ProjectInputs): Promise<RawDivergence[]> {
    return runAnalyze(specs, goals, inputs);
  }
}

export const tenantIsolationPack = new TenantIsolationPack();

export * from "./schema";
export * from "./types";
