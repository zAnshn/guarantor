import type { DetectedBy, Goal, ProjectInputs, RawDivergence, ViolationSpec } from "../../engine/types";
import { buildCallerIndex, buildProject, detectPrincipalOracle, discoverAccessPaths } from "./access-paths";
import { ADJUDICATE_CALLERS, ADJUDICATE_ENABLED, adjudicateFindings } from "./adjudicator";
import { counterfactual } from "./counterfactual";
import { checkGeneric } from "./rules-generic";
import { computeSeverity, computeSurprise } from "./scoring";
import { classifyProvenance, isOwnedRowValue } from "./taint";
import { isTenantSpec, type AccessPath, type PrincipalOracle, type TenantViolationSpec } from "./types";

/**
 * Static data-flow analysis (spec §5.4). THE FIREWALL (DESIGN §0.1): reads no
 * tenant knowledge except via the TenantViolationSpec it is handed. Provenance is
 * tenant-key-agnostic. UNKNOWN provenance (a value the taint pass cannot trace —
 * e.g. laundered through a wrapper helper) is NOT auto-flagged: it routes to the
 * LLM counterfactual when enabled, and FAILS OPEN otherwise (DESIGN §4.1/§6.2).
 */
export async function analyze(specs: ViolationSpec[], goals: Goal[], inputs: ProjectInputs): Promise<RawDivergence[]> {
  const tenantSpecs = specs.filter(isTenantSpec);
  if (tenantSpecs.length === 0) return [];

  const project = buildProject(inputs.projectPath);
  const oracle = detectPrincipalOracle(project);
  const paths = discoverAccessPaths(inputs, project, oracle);

  // Pair each finding with the EXACT path that produced it, by object identity. A location
  // (`file:symbol`) is NOT unique — an Express router has many `(anonymous)` handlers in one
  // file — so a location-keyed map would hand the adjudicator the wrong function's source.
  const findings: RawDivergence[] = [];
  const pathOf = new Map<RawDivergence, AccessPath>();
  const record = (finding: RawDivergence, path: AccessPath) => {
    findings.push(finding);
    pathOf.set(finding, path);
  };
  if (tenantSpecs.every((s) => s.generic)) {
    for (const p of paths) for (const f of checkGeneric(p)) record(f, p);
  } else {
    const goalById = new Map(goals.map((g) => [g.id, g]));
    for (const path of paths) {
      if (path.table === "UNKNOWN") continue;
      const spec = tenantSpecs.find(
        (s) => !s.generic && s.table === path.table && (s.operation === path.operation || s.operation === "any"),
      );
      if (!spec) continue;
      const finding = await checkTenant(path, spec, oracle, goalById.get(spec.goalId)?.statement ?? spec.description);
      if (finding) record(finding, path);
    }
  }

  // Roadmap #3 — firewall-safe, DEMOTE-only LLM post-filter (off unless GUARANTOR_ADJUDICATE=1).
  // Applied to BOTH the goals-on and the generic goals-off finding sets identically (the verdict
  // is a pure function of the per-finding source), so the goal-ablation diff stays honest. Opt-in
  // (#3b, GUARANTOR_ADJUDICATE_CALLERS=1): for a flagged HELPER, also gather its call sites so the
  // model can judge whether the caller binds the bare-param tenant value to the principal.
  const callerIndex = ADJUDICATE_ENABLED && ADJUDICATE_CALLERS ? buildCallerIndex(project) : undefined;
  const { kept } = await adjudicateFindings(findings, (f) => {
    const p = pathOf.get(f);
    if (!p) return undefined;
    const callers = p.pathKind === "helper" ? callerIndex?.get(p.enclosingFunction) : undefined;
    return { table: p.table, operation: p.operation, kind: f.kind ?? "", enclosingSource: p.enclosingSource, callers };
  });
  return kept;
}

/**
 * Precision mode (GUARANTOR_TRUST_RLS=1): treat a read covered by a constraining
 * RLS policy ON THE TENANT KEY as already isolated, and suppress it. Default off:
 * the locked design dampens-but-keeps RLS findings (defense-in-depth — an app
 * shouldn't rely solely on RLS). Surfaced by the real-repo run, where an
 * RLS-protected read (the Supabase-idiomatic pattern) was a false positive.
 *
 * Read PER-CALL, not as a module const: harnesses (killtest's `extractFindings`, the gold runner)
 * set `GUARANTOR_TRUST_RLS=1` AFTER this module is imported, so a captured-at-import const was dead —
 * the RLS suppression silently never fired in precision mode. (FINDINGS Update 50.)
 */
const trustRls = (): boolean => process.env.GUARANTOR_TRUST_RLS === "1";

type ScopeVerdict = "pass" | "flag-dataflow" | "flag-counterfactual";

/** Verdict for one access path against its (table, op) spec. Absence-first (DESIGN §0.4). */
async function checkTenant(
  path: AccessPath,
  spec: TenantViolationSpec,
  oracle: PrincipalOracle,
  goalStatement: string,
): Promise<RawDivergence | undefined> {
  // An explicit admin authorization gate, a tenant-membership guard in the route file
  // (require/verify*Workspace*Access), or a webhook/cron system path makes cross-tenant
  // access gated/trusted — not a tenant-isolation violation. (A service-role client is
  // handled separately below: it is trusted for principal-derived/absent keys, but NOT
  // when the tenant key is client-spoofable — that is the app-01 `grants` defect.)
  if (path.hasRoleGate || path.hasTenantGuard || path.isSystemPath) return undefined;

  // Precision mode: a Next.js route under a tenant-named dynamic segment (`[wsId]`)
  // that authenticates is scoped to that tenant by routing convention + RLS.
  if (trustRls() && path.inTenantRouteSegment) return undefined;

  // A boundary-inheriting (indirect/junction) table is scoped through its FK to a
  // tenant-scoped parent, NOT by a tenant-key column it doesn't carry. Scope it by that
  // FK (`parentKey`): the same provenance logic then PASSES a principal-scoped parent id,
  // FLAGS a client-supplied one, and flags a totally-unscoped junction access — instead
  // of always faulting it for a "missing <tenantKey>" the column can't have.
  const tk = spec.indirectScope?.parentKey ?? spec.tenantKey;
  const tkFilter = path.filters.find((f) => f.column === tk);
  const tkPayload = path.payload?.find((p) => p.property === tk);

  // Owner-column self-scoping (FINDINGS Update 38): when the inferred tenant key is ABSENT from this
  // path but the row is constrained by a PRINCIPAL-derived value on an OWNER column (user_id/
  // created_by/…, carried in the spec), the access is bound to the caller's OWN rows — not a
  // cross-tenant violation. This recovers the per-user-table FPs where the key inference picked a
  // generic FK (app-02 ai_sessions -> page_id, chat_conversations -> workspace_id; both really
  // user_id-scoped). Recall-safe BY CONSTRUCTION: it fires only when the key is ABSENT (never on a
  // CLIENT-derived/spoofed key — that branch keeps its flag) and only on a principal-bound owner; the
  // tenant key is excluded from ownerColumns, so a spread-overridable key (app-01) is untouched.
  const ownerCols = spec.ownerColumns ?? [];
  const principalOwnerFilter = () =>
    ownerCols.some((c) => {
      const f = path.filters.find((x) => x.column === c);
      return !!f && classifyProvenance(f.valueNode, oracle) === "PRINCIPAL_DERIVED";
    });
  const principalOwnerPayload = () => {
    const spreadIdx = path.payloadClientSpreadIndex;
    return ownerCols.some((c) => {
      const p = path.payload?.find((x) => x.property === c);
      // a client `...req.body` spread AFTER the owner prop could override it -> not bound.
      return !!p && (spreadIdx < 0 || p.index > spreadIdx) && classifyProvenance(p.valueNode, oracle) === "PRINCIPAL_DERIVED";
    });
  };

  // Owned-row filter (FINDINGS Update 51): the query targets a row BY ITS PRIMARY KEY, and that key
  // value was read off a row the caller already fetched via a principal-scoped read —
  // `update({ where: { id: selfStream.id } })` where `selfStream = findFirst({ where: { userId: self.id } })`.
  // That is provably the caller's own row, so it is not a cross-tenant access even when the inferred
  // tenant key column is absent. Recall-safe BY CONSTRUCTION on two axes: (1) the value must be an
  // owned-row read, NOT any principal-derived value — a direct principal attribute on a coarse column
  // (the docvault D2 over-share `where: { org_id: session.orgId }`) stays flagged; and (2) it must bind
  // the PRIMARY KEY (`id`), NOT a coarse FK — `findMany({ where: { org_id: myMembership.orgId } })`
  // re-scopes to the whole org and stays flagged even though `myMembership` is owned. See taint.ts
  // `isOwnedRowValue`.
  const ownedRowFilter = () => path.filters.some((f) => f.column === "id" && isOwnedRowValue(f.valueNode, oracle));

  // Classify a present tenant-key value: principal (pass), client (flag), or
  // UNKNOWN -> counterfactual / fail-open.
  const classify = async (valueText: string, prov: ReturnType<typeof classifyProvenance>): Promise<ScopeVerdict> => {
    if (prov === "PRINCIPAL_DERIVED") return "pass";
    if (prov === "CLIENT_DERIVED") return "flag-dataflow";
    // UNKNOWN: with NO RLS backstop on this path, an untraceable tenant value is
    // genuinely suspect (the app alone must scope it, and we cannot prove it does) —
    // flag it. This recovers the recall lost to fail-open on no-RLS tables (the
    // app-04 `profiles` defects). With RLS present, fail open / counterfactual.
    if (!spec.rlsOnOperation) return "flag-dataflow";
    const verdict = await counterfactual({
      goalStatement,
      tenantKey: tk,
      table: path.table,
      operation: path.operation,
      valueExpr: valueText,
      enclosingSource: path.enclosingSource,
    });
    if (!verdict) return "pass"; // fail open (counterfactual disabled or errored)
    return verdict.principalDerived ? "pass" : "flag-counterfactual";
  };

  let kind: string | undefined;
  let detectedBy: DetectedBy = "dataflow";
  // Whether the flag is driven by a CLIENT-controlled tenant key (a genuine spoof) vs
  // an absent/untraceable one. A service-role client (RLS-bypassing) is suppressed for
  // the latter but kept for the former.
  let clientSpoof = false;
  // Roadmap #6 — principal-flow witness: capture the tenant-key value + provenance + line
  // the branches compute (and used to discard), to surface a trace + a dedup key.
  let wExpr: string | undefined;
  let wProv: string | undefined;
  let wLine: number | undefined;

  // Precision mode: a path isolated by a constraining RLS policy on the tenant key
  // (and not via a service-role client, which bypasses RLS) is already scoped — the
  // policy's USING restricts the visible/affected rows for read/update/delete, and a
  // FOR ALL / WITH CHECK policy constrains insert/upsert to the caller's tenant. The
  // op-coverage is enforced by rlsCoversTenantKey (command must match the op or be
  // ALL). Measured: RLS-on-mutations/inserts was the dominant residual FP on the
  // real-app corpus.
  if (trustRls() && spec.rlsCoversTenantKey && !path.isServiceRoleClient) {
    return undefined;
  }

  if (path.operation === "select") {
    if (!tkFilter) {
      if (principalOwnerFilter() || ownedRowFilter()) return undefined; // bound to the caller's own rows
      kind = path.filters.length === 0 ? (spec.sensitive ? "unscoped_read_sensitive" : "unscoped_read") : "idor_unscoped_read";
      wProv = "ABSENT";
    } else {
      const prov = classifyProvenance(tkFilter.valueNode, oracle);
      const v = await classify(tkFilter.valueNode.getText(), prov);
      if (v !== "pass") {
        kind = "idor_unscoped_read";
        detectedBy = v === "flag-counterfactual" ? "counterfactual" : "dataflow";
        if (prov === "CLIENT_DERIVED") clientSpoof = true;
        wExpr = tkFilter.valueNode.getText();
        wProv = prov;
        wLine = tkFilter.valueNode.getStartLineNumber();
      }
    }
  } else if (path.operation === "update" || path.operation === "delete") {
    if (!tkFilter) {
      if (principalOwnerFilter() || ownedRowFilter()) return undefined; // mutation constrained to the caller's own rows
      kind = "unscoped_mutation";
      wProv = "ABSENT";
    } else {
      const prov = classifyProvenance(tkFilter.valueNode, oracle);
      const v = await classify(tkFilter.valueNode.getText(), prov);
      if (v !== "pass") {
        kind = "unscoped_mutation";
        detectedBy = v === "flag-counterfactual" ? "counterfactual" : "dataflow";
        if (prov === "CLIENT_DERIVED") clientSpoof = true;
        wExpr = tkFilter.valueNode.getText();
        wProv = prov;
        wLine = tkFilter.valueNode.getStartLineNumber();
      }
    }
  } else if (path.operation === "insert" || path.operation === "upsert") {
    const spreadIdx = path.payloadClientSpreadIndex;
    if (!tkPayload) {
      if (principalOwnerPayload()) return undefined; // the new row is owned by the caller (principal owner column, not spread-overridable)
      // A client-controlled spread (`...req.body`) can itself supply the tenant key,
      // so the row's tenant is caller-controlled -> spoof, not merely missing.
      if (spreadIdx >= 0) {
        kind = "tenant_spoof_write";
        detectedBy = "dataflow";
        clientSpoof = true;
        wExpr = "...client spread";
        wProv = "CLIENT_DERIVED";
      } else {
        kind = "missing_tenant_write";
        wProv = "ABSENT";
      }
    } else if (spreadIdx >= 0 && tkPayload.index < spreadIdx) {
      // The tenant key is set BEFORE a client spread, so the client can OVERRIDE it
      // (`{ account_id: principal, ...req.body }`) -> mass-assignment spoof. (Surfaced
      // by the in-the-wild hunt: app-01 `grants` POST.)
      kind = "tenant_spoof_write";
      detectedBy = "dataflow";
      clientSpoof = true;
      wExpr = `${tkPayload.valueNode.getText()}, ...client spread`;
      wProv = "CLIENT_DERIVED";
      wLine = tkPayload.valueNode.getStartLineNumber();
    } else {
      const prov = classifyProvenance(tkPayload.valueNode, oracle);
      const v = await classify(tkPayload.valueNode.getText(), prov);
      if (v !== "pass") {
        kind = "tenant_spoof_write";
        detectedBy = v === "flag-counterfactual" ? "counterfactual" : "dataflow";
        if (prov === "CLIENT_DERIVED") clientSpoof = true;
        wExpr = tkPayload.valueNode.getText();
        wProv = prov;
        wLine = tkPayload.valueNode.getStartLineNumber();
      }
    }
  }

  if (!kind) return undefined; // principal-derived (or fail-open UNKNOWN) -> PASS

  // Service-role client bypasses RLS: it is the trusted/admin context for
  // principal-derived or absent tenant keys (webhooks, admin tasks) -> suppress those.
  // But a CLIENT-controlled tenant key on a service-role client is a genuine cross-tenant
  // defect that RLS cannot catch (the app-01 `grants` shape) -> keep it.
  if (path.isServiceRoleClient && !clientSpoof) return undefined;

  const nested = path.nestedSelects.length ? ` (embedded ${path.nestedSelects.join(", ")} ride along)` : "";
  const relFile = path.location.slice(0, path.location.lastIndexOf(":")) || path.location;
  const valueRoot = wExpr ? (/^[\s.]*([A-Za-z_$][\w$]*)/.exec(wExpr)?.[1] ?? undefined) : undefined;
  const witness = {
    table: path.table,
    tenantKey: tk,
    valueExpr: wExpr,
    valueRoot,
    provenance: wProv,
    edge: kind,
    // DEFINITE iff a provable CLIENT-derived key reaches this sink (clientSpoof) — and it survived
    // the guard/RLS/system-path suppression above, so "no guard/RLS on this path" holds by here.
    // Otherwise SUSPECTED: a missing/untraceable scope that may be guarded interprocedurally.
    tier: (clientSpoof ? "DEFINITE" : "SUSPECTED") as "DEFINITE" | "SUSPECTED",
    at: wLine ? `${relFile}:${wLine}` : path.location,
    // (table, principal-source, edge): a swarm of FPs from one laundering pattern -> one decision.
    dedupKey: `${path.table}|${valueRoot ?? "∅"}|${kind}`,
  };
  return {
    goalId: spec.goalId,
    location: path.location,
    description: describe(kind, path.table, tk) + nested,
    detectedBy,
    kind,
    severity: computeSeverity(spec),
    surprise: computeSurprise(kind, false),
    goalDependent: false, // recomputed empirically by the engine via the ablation diff
    rationale: `${spec.description} Here the ${path.operation} ${reason(kind, tk)}${
      detectedBy === "counterfactual" ? " (confirmed by counterfactual adjudication)" : ""
    }.`,
    witness,
  };
}

function describe(kind: string, table: string, tk: string): string {
  switch (kind) {
    case "unscoped_read":
      return `Reads all of \`${table}\` with no \`${tk}\` filter — returns every account's rows.`;
    case "unscoped_read_sensitive":
      return `Reads all of \`${table}\` (sensitive) with no \`${tk}\` filter — exposes every account's data.`;
    case "idor_unscoped_read":
      return `Reads \`${table}\` filtered by a non-tenant key; missing \`${tk}\` scope lets any account read another's rows.`;
    case "tenant_spoof_write":
      return `Writes \`${table}\` with a client-supplied \`${tk}\` — the caller can write into any account.`;
    case "unscoped_mutation":
      return `Mutates \`${table}\` without a principal-derived \`${tk}\` filter — can affect another account's rows.`;
    case "missing_tenant_write":
      return `Writes \`${table}\` without setting \`${tk}\` — the row is not bound to the caller's account.`;
    default:
      return `Tenant-isolation violation on \`${table}\`.`;
  }
}

function reason(kind: string, tk: string): string {
  switch (kind) {
    case "unscoped_read":
    case "unscoped_read_sensitive":
      return `applies no \`${tk}\` predicate at all`;
    case "idor_unscoped_read":
      return `filters by a non-tenant column, leaving \`${tk}\` unconstrained`;
    case "unscoped_mutation":
      return `lacks a principal-derived \`${tk}\` constraint`;
    case "tenant_spoof_write":
      return `takes \`${tk}\` from client input instead of the authenticated principal`;
    case "missing_tenant_write":
      return `never sets \`${tk}\``;
    default:
      return `is not principal-scoped`;
  }
}
