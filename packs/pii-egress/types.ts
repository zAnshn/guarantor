import type { ViolationSpec } from "../../engine/types";

/**
 * PII-egress violation spec. Like the tenant pack's firewall, `analyze()` learns WHICH
 * columns are sensitive ONLY from this object (filled by `closure(goals)` from the inferred
 * goal's `params.sensitiveFields`), never from the schema directly — so the goals-on/off
 * ablation stays honest.
 */
export interface PiiViolationSpec extends ViolationSpec {
  /** Columns that must not reach a public audience (from the inferred goal). Empty when generic. */
  sensitiveFields: string[];
  /** True for the single class-agnostic spec emitted in ablated (goals=[]) mode. */
  generic: boolean;
}

export function isPiiSpec(s: ViolationSpec): s is PiiViolationSpec {
  return (s as PiiViolationSpec).sensitiveFields !== undefined;
}

export interface TableColumns {
  table: string;
  columns: string[];
}
