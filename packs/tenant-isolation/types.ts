import type { Node } from "ts-morph";
import type { ViolationSpec } from "../../engine/types";

export type ScopingMode = "direct" | "indirect" | "out_of_scope";
export type Operation = "select" | "insert" | "update" | "upsert" | "delete" | "rpc";

/**
 * Where the value used to scope a query came from. The whole D2 verdict turns on
 * PRINCIPAL_DERIVED vs CLIENT_DERIVED. This classification is tenant-key-agnostic
 * (it never looks at the column name) — which column must be principal-derived
 * comes from the ViolationSpec, honoring the tenant-key firewall (DESIGN §0.1).
 */
export type Provenance = "PRINCIPAL_DERIVED" | "CLIENT_DERIVED" | "ABSENT" | "UNKNOWN";

/**
 * The set of functions whose return value is principal-derived: any exported
 * function that transitively reads `supabase.auth.getUser()` / `getSession()`.
 * Detected structurally, NOT by name and NOT by what column it returns.
 */
export interface PrincipalOracle {
  functionNames: Set<string>;
}

export interface FilterConstraint {
  column: string;
  valueNode: Node;
}

export interface PayloadProp {
  property: string;
  valueNode: Node;
  /** Position of this property within the write object literal (for spread-override ordering). */
  index: number;
}

/** A discovered Supabase data-access path (DESIGN §3.4). */
export interface AccessPath {
  location: string; // "app/api/projects/route.ts:POST"
  enclosingFunction: string;
  /** Source of the enclosing function — context for the LLM counterfactual on UNKNOWN residue. */
  enclosingSource: string;
  pathKind: "route_handler" | "server_action" | "server_component" | "helper";
  table: string | "UNKNOWN";
  operation: Operation;
  filters: FilterConstraint[];
  payload?: PayloadProp[];
  /** Position of the LAST client-derived spread (`...req.body`) in the write object, or -1.
   * A tenant key set at an earlier index is client-overridable (mass assignment). */
  payloadClientSpreadIndex: number;
  nestedSelects: string[];
  isServiceRoleClient: boolean;
  hasRoleGate: boolean;
  /** The file establishes a tenant-membership guard (require/verify*Workspace/Org/Account*). */
  hasTenantGuard: boolean;
  /** The file is a Next.js route under a tenant-named dynamic segment (`[wsId]`, `[orgId]`, …). */
  inTenantRouteSegment: boolean;
  /** The file is a webhook / cron / system handler (trusted server->DB sync, not user-facing). */
  isSystemPath: boolean;
  /** Enclosing handler references an auth/session call (generic, for Baseline B's R2). */
  authPresent: boolean;
  confidence: "high" | "low";
}

/**
 * Tenant-specific violation spec. Extends the engine's class-agnostic
 * ViolationSpec with the goal-derived knowledge `analyze()` is permitted to use.
 * `closure()` packs all tenant knowledge in here; `analyze()` reads tenant facts
 * ONLY from this object (never from the schema) — the firewall.
 */
export interface TenantViolationSpec extends ViolationSpec {
  /** The column an access to `table` must be scoped by (from the inferred goal). */
  tenantKey: string;
  /** Owner/self-scope columns the table carries (user_id/created_by/…), EXCLUDING the tenant key.
   * A path whose tenant key is ABSENT but which is constrained by a PRINCIPAL-derived value on one
   * of these is bound to the caller's own rows — not a cross-tenant violation. The firewall channel
   * for owner-column self-scoping (closure fills it from the schema; analyze reads it only here). */
  ownerColumns: string[];
  table: string; // "*" for the generic ablated spec
  operation: Operation | "any";
  sensitive: boolean;
  /** The tenant-key value must trace to the authenticated principal. */
  principalRequired: boolean;
  scopingMode: ScopingMode;
  /** An RLS isolation policy covers this (table, op) — dampens severity only. */
  rlsOnOperation: boolean;
  /** A constraining RLS policy covers this (table, op) AND constrains by THIS tenant key. */
  rlsCoversTenantKey: boolean;
  /** True for the single column-agnostic spec emitted in ablated (goals=[]) mode. */
  generic: boolean;
  /** For an indirect (junction) table: the FK column it is scoped through. When set,
   * analyze scopes the table by `indirectScope.parentKey` instead of `tenantKey` (the
   * junction doesn't carry the tenant key — it inherits isolation via the parent FK). */
  indirectScope?: { parentKey: string; parentTable: string };
}

export function isTenantSpec(s: ViolationSpec): s is TenantViolationSpec {
  return (s as TenantViolationSpec).tenantKey !== undefined;
}
