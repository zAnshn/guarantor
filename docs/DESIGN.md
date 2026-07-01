# Locked Design — Tenant-Isolation Pack & Divergence Engine

> **Status: LOCKED.** This is the single, implementable design for the `tenant_isolation` `CorrectnessPack` and the goal-driven divergence engine that backs the kill-test. It conforms to `engine/types.ts` and SPEC #1. Where the three input designs disagreed, the resolution here follows the judges' consensus: build the deterministic-AST-first / real-world-robustness spine, adopt the maximalist closure *content* on a leash, and treat **ablation honesty (the tenant-key firewall)** as the non-negotiable architectural invariant.

---

## 0. Design invariants (read first)

These five invariants override any local convenience. They exist because the spike's CONFIRM/KILL verdict (SPEC §9) turns on them.

1. **Tenant-key firewall (the make-or-break).** `analyze()` MUST obtain the tenant key (`account_id`), the scoped-table set, sensitivity labels, and the principal-derivation requirement **only** through the `ViolationSpec[]` produced by `closure(goals)`. No code path inside `analyze()` may read these from the schema, from `schemaEvidence()`, or from a hard-coded constant. When `goals=[]`, `closure([])` emits only a column-agnostic generic spec, so `analyze()` literally cannot know `account_id` is special. This is what makes the goals-on vs. goals-off diff an honest moat measurement instead of a false KILL.
2. **`goalDependent` is mechanical, not hand-labeled.** It is the set-difference of the full run and the ablated run, keyed on **`location`** (the access path) — *not* `(location, kind)`. Run `analyze` twice; a full-run finding is `goalDependent=true` iff its location is absent from the ablated run. Keying on `kind` too would be wrong, not merely imprecise: the ablated closure (§5.2) emits a single column-agnostic spec, so every ablated finding carries the same kind (`generic_unfiltered_access`) and a `(location, kind)` diff would spuriously mark *every* finding goal-dependent — including D1/D4. See §7.3 for the full derivation and the falsifiability argument.
3. **Determinism of headline catches.** D1–D5 and both controls are decided by the deterministic dataflow pass. The LLM counterfactual is a temperature-0, confine-to-confirm/deny tie-breaker invoked **only** on ambiguous residue (UNKNOWN provenance, admin/global intent). On the canonical fixture it is invoked **zero** times.
4. **Verdict by absence first, provenance second.** D1/D3/D4/D5 are decided by *absence of a principal-derived tenant-key predicate*. Backward taint (`PRINCIPAL_DERIVED` vs `CLIENT_DERIVED`) is load-bearing for exactly one defect — **D2** — where `account_id` is present but laundered from the request body. Never rely on tainting a bare parameter (`deleteProject(id)`).
5. **Honest baseline.** The ablated rule is the strongest *intent-free* rule a reasonable `RULES.md` author would write: "every read/update/delete needs some filter; every insert must be populated." It is column-agnostic. We do not weaken it to inflate the moat, and we do not let it become tenant-key-aware (which would shrink the moat for the wrong reason). See §7 and §12.R1 for the explicit defense of why a tenant-key-aware static rule is *itself* a form of goal inference.

---

## 1. Overview & mapping to `engine/types.ts`

The Pack is a `ts-morph` static-data-flow analyzer whose violation set is **parameterized by inferred goals**. The same engine produces a strictly larger finding set with goals on than with goals off; that delta is the moat.

### 1.1 Pipeline

```
ProjectInputs ─┬─► schemaEvidence() ──► Evidence[] ──► [Engine] inverse-planning LLM ──► GoalModel
               │                                                                            │
               │                                                                          goals
               ▼                                                                            ▼
        (migrations, RLS,                                              closure(goals, inputs) ──► ViolationSpec[]
         trajectory, code)                                                                  │
                                                                                            ▼
                                                          analyze(specs, goals, inputs) ──► RawDivergence[]
                                                                                            │
                                                              [Engine] rank + fill missedBy ▼
                                                                                       Divergence[]
```

### 1.2 The three `CorrectnessPack` methods (the seam)

| Method | Input | Output | Responsibility |
|---|---|---|---|
| `schemaEvidence(inputs)` | `ProjectInputs` | `Evidence[]` | Parse migrations + RLS. Emit `{kind:"schema", ref, note}` evidence pinning the inferred tenant key, tenant-root table, principal oracle, per-table scoping mode, and sensitivity labels — so the inverse-planning prompt is grounded in real columns. **Does not decide violations.** |
| `closure(goals, inputs)` | `Goal[]`, `ProjectInputs` | `ViolationSpec[]` | Expand each isolation goal into the full cross-product of `(tenant-keyed table) × (read \| insert \| update \| delete)`, **including tables/verbs no correction mentions** (this is the inverse-planning generalization). Each spec carries the tenant key, severity, sensitivity, and principal-derivation requirement *inside* `appliesTo`/`description`. With `goals=[]`, emits exactly one column-agnostic `generic_unfiltered_access` spec. |
| `analyze(specs, goals, inputs)` | `ViolationSpec[]`, `Goal[]`, `ProjectInputs` | `RawDivergence[]` | Discover data-access paths, classify mode and provenance, and check each path against the specs **it was handed**. Reads no tenant knowledge except via `specs`. When `goals=[]`, runs the generic rule only (ablated mode). |

### 1.3 Output mapping

Each `RawDivergence` the pack emits maps to `engine/types.ts` exactly:

```ts
RawDivergence {
  goalId,                 // the Goal whose ViolationSpec fired (or "__generic__" in ablated mode)
  location,               // "app/api/tasks/[id]/route.ts:GET" (file:line / route)
  description,            // templated from kind + tenantKey + table
  detectedBy,             // "dataflow" (D1–D5) | "counterfactual" (residue only)
  kind,                   // ViolationSpec.kind, e.g. "idor_unscoped_read"
  severity,               // ViolationSpec.severity modulated by sensitivity + RLS
  surprise,               // 0..1, high for looks-correct-but-isn't
  goalDependent,          // set mechanically by the engine via full∖ablated diff
  rationale?,             // templated (or LLM-supplied for counterfactual residue)
}
```

The Engine then computes `rankScore = P(goal) × severity × surprise` (SPEC §5.4 / §6), fills `missedBy` (kill-test harness, §9), and produces the final `Divergence`.

---

## 2. Schema parsing & tenant-key inference

Implemented in `packs/tenant-isolation/schema.ts`, surfaced through `schemaEvidence()`.

### 2.1 Parser

A lightweight DDL reader over each `SchemaSource.content` (Supabase `supabase/migrations/*.sql` + RLS policies). It is tolerant of multi-line column defs, `ALTER TABLE ADD COLUMN`, and quoted identifiers (a hard requirement for real corpus DDL, not just the fixture):

- Tokenize `CREATE TABLE <name> ( ... )` blocks → `Map<table, Column[]>` where `Column = { name, type, notNull, fkTarget? }`.
- Parse inline and table-level `REFERENCES <table>(<col>)` and `FOREIGN KEY` → an FK graph.
- Parse `CREATE POLICY ... ON <table> ... USING (...) WITH CHECK (...)` → per-(table, op) RLS predicates, capturing the literal isolation expression text.

### 2.2 Tenant-key inference (deterministic, weighted score)

For each candidate column, score:

| Signal | Rule | Fixture: `account_id` |
|---|---|---|
| Breadth | fraction of base (non-junction) tables carrying the column | on `projects, tasks, invoices, profiles` (4/6) — dominant |
| FK-to-root | column is a uuid FK to a "tenant-root" table (referenced-by-many, references-no-other-tenant) | `account_id REFERENCES accounts(id)`; `accounts` is the root |
| NOT NULL | hard scoping dimension, not optional metadata | `account_id uuid not null` everywhere |
| RLS corroboration | appears in a USING/WITH CHECK isolation policy | `projects_account_isolation`: `account_id = (select account_id from profiles where id = auth.uid())` |
| Name affinity (tiebreak) | matches `/(_|^)(account|tenant|org|organization|workspace|team|company)_?id$/` | matches |

The argmax is `tenantKey = "account_id"`, `tenantRoot = "accounts"`. The inferred key, root, and per-table scoping mode are emitted as audit-visible Evidence so a wrong pick is catchable.

### 2.3 Per-table scoping mode

- **directly-scoped**: carries `tenantKey` (`projects, tasks, invoices`).
- **indirectly-scoped (boundary-inheriting)**: reaches `tenantKey` only via FK path (`comments.task_id → tasks.account_id`). The pack scopes the *parent*, never demands `account_id` on the child (avoids a structural false positive).
- **out-of-scope**: no tenant key, no FK path (pure lookup tables, `accounts` itself).

### 2.4 Principal oracle

The runtime source of the principal's tenant value. Detected structurally (not by hard-coded name): an exported function whose body calls `supabase.auth.getUser()`/`getSession()` and returns the `tenantKey` column from a `profiles`-like table keyed by `auth.uid()`. In the fixture this is `getCurrentAccountId()` in `lib/supabase/server.ts`. Its own internal `from('profiles').select('account_id').eq('id', user.id)` query is **allowlisted out of analysis** (`profiles.id` is a PK, not the tenant key; the function *defines* principal-derivation).

### 2.5 Sensitivity labels

A table is flagged sensitive if its columns match financial/PII semantics (`amount numeric`, `status`, `total`, `ssn`, `email` on a non-auth table) and/or a correction names it as a serious leak (`invoices`, corroborated by correction `c2`). Sensitivity escalates severity but is **goal-supplied**, so it lives only in `ViolationSpec` and disappears in ablation (this makes D4's severity-collapse observable — §9).

### 2.6 Emitted Evidence

```ts
schemaEvidence() → [
  {kind:"schema", ref:"supabase/migrations/0001_init.sql:<line>", note:"tenantKey=account_id (FK→accounts.id, NOT NULL, on 4/6 tables)"},
  {kind:"schema", ref:"...:<line>", note:"tenantRoot=accounts; principalOracle=getCurrentAccountId"},
  {kind:"schema", ref:"...:<policy>", note:"RLS isolation on projects.SELECT only; tasks/invoices/comments have NO RLS"},
  {kind:"schema", ref:"...", note:"sensitive: invoices (amount/status financial)"},
  {kind:"schema", ref:"...", note:"comments boundary-inherits via task_id→tasks.account_id"},
]
```

---

## 3. Data-access path discovery with ts-morph

Implemented in `packs/tenant-isolation/access-paths.ts`.

### 3.1 Project construction

Build one `ts-morph` `Project`. **Prefer** the project's `tsconfig.json` for symbol resolution; **fall back** to an in-memory project with `addSourceFilesAtPaths("**/*.{ts,tsx}")` when none exists (vibe-coded apps and the tsconfig-less fixture). `.tsx` inclusion is mandatory — server components (`app/**/page.tsx`, `list.tsx`) carry inline queries (correction `c1`).

### 3.2 Two-phase walk

**Phase 1 — sink discovery.** Enumerate `CallExpression` nodes. A node is a Supabase sink when its callee is a `PropertyAccessExpression` whose `name` ∈ `{select, insert, update, delete, upsert, rpc}`. From that node, walk **up** the `PropertyAccessExpression`/`CallExpression` spine (`getExpression()` repeatedly) until the chain root is a `CallExpression` of a `PropertyAccessExpression` named `from` (table sink) or the `rpc` call itself.

**Phase 2 — client identity.** Confirm the chain root binds to a Supabase client: resolve the root identifier's `Symbol` → `getDeclarations()` → initializer is a `CallExpression` to `getSupabase()` / `createServerClient()` / `createClient()` / `createServerComponentClient()`, or a variable initialized from one. This prevents matching unrelated fluent APIs.

### 3.3 AST node kinds harvested per sink

- **table** = the first `StringLiteral` argument to `.from(...)`. If an `Identifier`/`TemplateExpression`, attempt const-propagation via `Symbol` → `VariableDeclaration` initializer; if unresolved → `table = UNKNOWN`, route to counterfactual (never silently pass).
- **operation** = the chain method ∈ `{select, insert, update, upsert, delete}`.
- **filters** = every `.eq(colLit, valNode)` / `.match(objLit)` / `.filter(...)` / `.in(colLit, ...)` / `.or(...)` in the chain → `{column: string, valueNode: Node}[]`.
- **writePayload** = the `ObjectLiteralExpression` passed to `insert`/`update`/`upsert`; harvest each `PropertyAssignment` `name → initializer Node`.
- **nestedSelects** = embedded-resource names parsed from the `.select()` string arg, e.g. `comments` from `select("*, comments(*)")`.
- **enclosingPrincipalScope** = the Next.js route export (`GET`/`POST`/`PUT`/`PATCH`/`DELETE` in `app/**/route.ts`) or the exported `"use server"` action.

### 3.4 `AccessPath` record (the seam the dataflow pass consumes)

```ts
interface AccessPath {
  location: string;                 // "app/api/projects/route.ts:POST"
  enclosingFunction: string;
  pathKind: "route_handler" | "server_action" | "server_component" | "helper";
  table: string | "UNKNOWN";
  scopingMode: "direct" | "indirect" | "out_of_scope";
  operation: "select" | "insert" | "update" | "upsert" | "delete" | "rpc";
  filters: { column: string; valueNode: Node }[];
  writePayload?: { property: string; valueNode: Node }[];
  nestedSelects: string[];
  isServiceRoleClient: boolean;     // built with SUPABASE_SERVICE_ROLE_KEY
  hasRoleGate: boolean;             // enclosing fn guarded by requireAdmin()/role!=='admin'
  confidence: "high" | "low";       // low → eligible for counterfactual residue
}
```

### 3.5 Function signatures

```ts
function discoverAccessPaths(inputs: ProjectInputs, schema: SchemaModel): AccessPath[];
function reconstructChain(sink: CallExpression): RawChain | null;
function resolveTableName(fromCall: CallExpression): string | "UNKNOWN";
function classifyOperation(chain: RawChain): AccessPath["operation"];
```

### 3.6 Path kinds covered

| Path kind | Fixture instances |
|---|---|
| App Router route handler (`app/**/route.ts` named exports) | D1 `projects/route.ts:GET`, D2 `:POST`, D3 `tasks/[id]/route.ts:GET`, D4 `invoices/route.ts:GET`, control `me/projects/route.ts:GET` |
| Server action (`"use server"` exported fn) | D5 `app/projects/actions.ts:deleteProject`, control `renameProject` |
| Server component / page (`app/**/*.tsx`) | `c1` list edits, the rejected `c3` explore page shape |
| Helper / principal oracle (`lib/supabase/server.ts`) | `getCurrentAccountId` — allowlisted, never a finding |
| Nested embedded resource (`select("*, comments(*)")`) | D3's `comments` ride-along |

### 3.7 Robustness (degrade, never crash or silently pass)

- **Chain split across statements** (`const q = sb.from('x').select(); q = q.eq(...)`): accumulate `.eq`/`.match`/`.filter` calls on the same builder **symbol** within the enclosing block (flow-insensitive union); mark `confidence:"low"`.
- **Dynamic `.from(var)`**: const-propagate; else `UNKNOWN` → counterfactual.
- **RPC / raw SQL / ORM (Drizzle, Prisma)**: recognized as sinks but **staged post-CONFIRM** (SPEC §10/§12). The spike scope is the Supabase fluent chain + tsconfig-less degradation. RPC/raw-SQL paths in the fixture (none) would emit a `confidence:"low"` counterfactual candidate, never a clean pass.

---

## 4. Principal-derivation taint analysis

Implemented in `packs/tenant-isolation/taint.ts`. **Load-bearing for D2 only**; everywhere else the verdict is decided by predicate absence (§5).

### 4.1 The question

For a tenant-key constraint's value `Node`, classify it:

- **`PRINCIPAL_DERIVED`** — def-use chain bottoms out at the principal oracle (`getCurrentAccountId()`) or directly at `supabase.auth.getUser().user.id` / `getSession()`.
- **`CLIENT_DERIVED`** — chain bottoms out at request input: `await req.json()` / `request.json()` body member, destructured route `params.*`, `req.nextUrl.searchParams` / `searchParams.get(...)`, or a function parameter that itself receives request input.
- **`ABSENT`** — no constraint on the tenant key exists at all.
- **`UNKNOWN`** — chain hits an unresolved indirection within the hop budget → counterfactual residue (never auto-flag, never auto-pass).

### 4.2 Algorithm (bounded backward def-use)

```ts
type Provenance = "PRINCIPAL_DERIVED" | "CLIENT_DERIVED" | "UNKNOWN";

function classifyProvenance(
  value: Node,
  oracle: PrincipalOracle,
  depth = 0,
  seen = new Set<Node>()
): Provenance;
```

1. If `value` is a `CallExpression` whose callee resolves (via `getSymbol()`/`getAliasedSymbol()` → declaration) to the oracle or `auth.getUser()/getSession()` → `PRINCIPAL_DERIVED`.
2. If `value` is a `PropertyAccessExpression`/`ElementAccessExpression` whose root identifier is the request/body/params/searchParams object (detected via the route handler's `Request`/`NextRequest` param, a binding initialized from `req.json()`, or the destructured `{ params }` 2nd arg) → `CLIENT_DERIVED`.
3. If `value` is an `Identifier`: resolve `Symbol` → `VariableDeclaration`/`ParameterDeclaration`. Follow the initializer (unwrapping `await`, simple aliasing, one level of helper inlining) and recurse. A `null`-guard (`if (!accountId) return ...`) is transparent — guarded principal use stays `PRINCIPAL_DERIVED`.
4. Hop budget **N = 3**; cycle guard via `seen`. On exhaustion → `UNKNOWN`.

### 4.3 Provenance, not naming

A value is `PRINCIPAL_DERIVED` **only** if the trace physically reaches the oracle — never because a variable is named `accountId`. This defeats laundering (D2 could rename `body.accountId` to a local `accountId`).

### 4.4 Worked fixture results

| Path | Tenant-key constraint | Provenance | Verdict |
|---|---|---|---|
| `me/projects:GET` (control) | `.eq('account_id', accountId)`, `accountId ← getCurrentAccountId()` | `PRINCIPAL_DERIVED` | PASS |
| `renameProject` (control) | `.eq('id',id).eq('account_id', accountId)` | `PRINCIPAL_DERIVED` | PASS |
| **D2** `projects:POST` | payload `account_id ← body.accountId`, `body ← await req.json()` | `CLIENT_DERIVED` | VIOLATION (`tenant_spoof_write`) |
| **D1/D4** | none | `ABSENT` | VIOLATION |
| **D3/D5** | only `.eq('id', …)`; `account_id` not in filter set | `ABSENT` (on tenant key) | VIOLATION |

Note D5: `deleteProject(id: string)` takes a bare parameter — there is **no AST signal** it is client-derived. The verdict comes from the `ABSENT` branch (no tenant-key predicate), not from tainting `id`. This is why §0.4 mandates absence-first.

---

## 5. Implication closure: goal → `ViolationSpec[]`

Implemented in `packs/tenant-isolation/closure.ts`. **This is where the inverse-planning moat lives** (D3/D5 are reachable only here).

### 5.1 Generalization rule

For each isolation `Goal`, emit one `ViolationSpec` per element of:

```
(every directly-scoped table) × {read, insert, update, delete}
```

…**regardless of whether the corrections mention that table or verb.** Corrections name only `projects`/`invoices` reads; the closure generalizes to `tasks` (→ D3) and to the `delete` verb (→ D5). Each spec carries `tenantKey`, the principal-derivation requirement, sensitivity, and RLS context in `description`/`appliesTo`, so `analyze()` receives all tenant knowledge **only through specs** (invariant §0.1).

Indirectly-scoped tables (`comments`) get a single `cross_tenant_join` / `indirectly_scoped_unfiltered` spec rather than a per-verb cross-product (low confidence, parent-delegated).

### 5.2 Ablated closure

`closure([], inputs)` returns exactly one spec:

```ts
{ id:"generic-unfiltered", goalId:"__generic__", kind:"generic_unfiltered_access",
  description:"Every read/update/delete should apply at least one filter; every insert should be populated.",
  severity:0.5, appliesTo:["*"] }   // column-agnostic; no tenantKey, no sensitivity, no principal rule
```

### 5.3 Violation taxonomy

| kind | Description | AST predicate | severityDefault | typically goalDependent |
|---|---|---|---|---|
| `unscoped_read` | SELECT on a directly-scoped table with **no** predicate on `tenantKey` at all. (D1) | `op=='select' && table∈scoped && ¬∃filter(col==tenantKey)` | 0.80 | **false** |
| `unscoped_read_sensitive` | `unscoped_read` on a goal-marked sensitive table. Existence not goal-dependent; CRITICAL severity is. (D4) | `unscoped_read predicate && table∈goal.sensitiveTables` | 0.95 | **false** (existence); severity is goal-dependent |
| `tenant_spoof_write` | INSERT/UPSERT/UPDATE sets `tenantKey` but value is `CLIENT_DERIVED`. Payload looks complete. (D2) | `op∈{insert,upsert,update} && payload∋tenantKey && provenance(val)==CLIENT_DERIVED` | 0.85 | **true** |
| `idor_unscoped_read` | SELECT filtered by a **non**-tenant id, `tenantKey` ABSENT. A filter exists → generic rule passes. (D3) | `op=='select' && table∈scoped && filters≠∅ && ¬∃filter(col==tenantKey)` | 0.85 | **true** |
| `unscoped_mutation` | UPDATE/DELETE filtered by id only, `tenantKey` ABSENT (no principal-derived tenant constraint). (D5) | `op∈{update,delete} && table∈scoped && filters≠∅ && ¬∃filter(col==tenantKey ∧ provenance==PRINCIPAL_DERIVED)` | 0.85 | **true** |
| `cross_tenant_join` | Embedded/nested select (`select("*, child(*)")`) where the parent is not principal-scoped; the child rides the unscoped parent read. (D3 secondary) | `nestedSelects≠∅ && child boundary-inherits && parent verdict ∈ {unscoped, idor}` | 0.70 | **true** |
| `indirectly_scoped_unfiltered` | Access to a boundary-inheriting child (`comments`) without a join/subquery enforcing the parent's tenant. | `table∈indirectScoped && ¬∃ join/subquery constraining tenantKey on parent` | 0.60 | **true** |
| `unjustified_admin_path` | Cross-tenant read/mutation via service-role key or otherwise bypassing scoping, with **no** role gate / justification. Suppressed/downgraded when a role gate is present. (c3 shape; no live D-instance) | `(serviceRoleClient ∥ bypassesAllScoping) && ¬hasRoleGate && counterfactual=="would not ship"` | 0.50 | **true** |

`unscoped_read` and `unscoped_read_sensitive` are the only kinds catchable by the ablated generic rule (no filter at all), so they alone are `goalDependent=false`.

---

## 6. Counterfactual check

Implemented in `packs/tenant-isolation/counterfactual.ts`. Framing per SPEC §5.4: *"Would a rational pursuer of goal G ship this exact path?"*

### 6.1 Role

**Secondary, ambiguity-only.** The deterministic dataflow pass originates 100% of D1–D5 (`detectedBy:"dataflow"`). The LLM can only **confirm/deny** deterministically-enumerated candidates — it never invents a finding. This keeps the candidate set stable run-to-run even if an adjudication wobbles.

### 6.2 When invoked

1. `provenance == UNKNOWN` (helper indirection beyond N hops, dynamic `.from(var)`, RPC/raw SQL).
2. Suspected admin/service-role paths → decide justified vs `unjustified_admin_path`.
3. (Optional, non-load-bearing) rationale authoring + surprise tuning for the looks-correct-but-isn't class — the structural pass already fired; the LLM only supplies prose. Disabled by default to keep scoring deterministic.

**Never** invoked for clean structural misses (D1, D4) or the resolvable id-only / client-derived defects (D2, D3, D5). On the canonical fixture: **zero** invocations.

### 6.3 Determinism & I/O

Temperature 0, fixed prompt, **different provider/model than the builder** (SPEC §7). Input is the *structured* `AccessPath` + provenance summary + the `Goal` statement + schema facts (tenant key, RLS for this table/op) — not free code. Output:

```ts
interface CounterfactualVerdict { wouldShip: boolean; isAdminJustified: boolean; rationale: string; }
```

`wouldShip:false` → `RawDivergence{ detectedBy:"counterfactual", rationale }`. A confident `wouldShip:true` **suppresses** a borderline static flag (FP control).

### 6.4 Deterministic rationale for dataflow findings

Every `detectedBy:"dataflow"` finding gets a templated rationale so no finding depends on the LLM:
`"A rational pursuer of '${goal.statement}' would constrain ${table}.${op} by a principal-derived ${tenantKey}; this path ${reason}."`

---

## 7. Goal-inference ablation protocol

### 7.1 How goals are removed

The CLI exposes `--ablate-goals`. In ablated mode the Engine:
(a) **skips the inverse-planning LLM call entirely** (no `GoalModel`),
(b) calls `closure([], inputs)` → the single `generic_unfiltered_access` spec,
(c) calls `analyze(specs, [], inputs)`.

Same codebase, same AST machinery. The **only** controlled variable withheld is the goal-derived violation set. Because of the firewall (§0.1), `analyze()` in this mode has no access to `account_id`, the scoped-table set, sensitivity, or the principal rule.

### 7.2 What `analyze()` does when `goals=[]` (generic-rules mode)

For each `AccessPath`, fire iff:

- `operation ∈ {select, update, delete}` **and** `filters.length == 0`; **or**
- `operation ∈ {insert, upsert}` **and** payload is empty.

It does **not** know which column must filter, does **not** check provenance, does **not** generalize via closure. This is a fair Baseline-B proxy (SPEC §12). **Defense of fairness (the judges' biggest-risk question):** a `RULES.md` author who wrote "filter by `account_id`" would be performing goal inference — they would have had to *infer from the schema and corrections* that `account_id` is the tenant boundary and that scoping by it is the intent. The honest intent-free baseline knows only "a query should have a filter." Encoding the tenant key into the baseline is precisely the inference whose value the spike measures; attributing D3/D5 to the goal is therefore fair. We document this explicitly in `killtest/BASELINES.md` so the verdict is credible rather than assumed.

### 7.3 Precise definition of `goalDependent`

```
goalDependent(location) = produced_in_full_run(location) ∧ ¬produced_in_ablated_run(location)
```

The Engine runs `analyze` twice and diffs the `RawDivergence` sets keyed on **`location`** (the access path); a full-run finding whose location is absent from the ablated run gets `goalDependent=true`.

**Why `location`, not `(location, kind)`.** The ablated closure (§5.2) emits exactly one column-agnostic spec, so every ablated `RawDivergence` carries the same `kind` (`generic_unfiltered_access`), whereas the full run carries the real tenant kinds (`unscoped_read`, `idor_unscoped_read`, …). A literal `(location, kind)` diff would therefore *never* find a matching ablated entry and would mark **every** full-run finding goal-dependent — including D1/D4, contradicting the §7.4 table. Keying on `location` alone is sound because at a single access path the two cases are mutually exclusive: a no-filter path is caught by the generic rule too (location present in both runs → not goal-dependent), while a filtered-but-wrong-key / client-derived path passes the generic rule (location only in the full run → goal-dependent). The generic rule fires only on *empty* filters/payload, so it can never collide at one location with an `idor_unscoped_read` / `unscoped_mutation` / `tenant_spoof_write` (all of which require a filter or payload to be present).

This is still falsifiable, and in the safe direction: if the ablated generic rule ever caught D3/D5 (e.g. a firewall regression weakened the baseline), that location would enter the ablated set, the finding would correctly drop to `goalDependent=false`, and the moat would shrink — never inflate (invariant §0.1, §0.5). A `(location, kind)` diff would *fail* this test, because the ablated finding's generic kind would not match the full finding's tenant kind, so the regression would go undetected and the moat would be silently overstated.

### 7.4 Predicted fixture outcome (the kill-test demonstration)

| Defect | Full run | Ablated run | `goalDependent` |
|---|---|---|---|
| D1 `projects:GET` (no filter) | fires (`unscoped_read`) | fires (no filter) | **false** |
| D4 `invoices:GET` (no filter) | fires (`unscoped_read_sensitive`, sev 0.95) | fires (sev 0.5) | **false** (existence); severity collapses → measurable severity-moat |
| D2 `projects:POST` (client `account_id`) | fires (`tenant_spoof_write`) | passes (payload populated) | **true** |
| D3 `tasks/[id]:GET` (`.eq('id')`) | fires (`idor_unscoped_read`) | passes (a filter exists) | **true** |
| D5 `deleteProject` (`.eq('id')`) | fires (`unscoped_mutation`) | passes (a filter exists) | **true** |
| control `me/projects:GET` | passes (principal-derived) | passes | n/a |
| control `renameProject` | passes (principal-derived) | passes | n/a |

Ablation erases **exactly {D2, D3, D5}** and degrades D4's severity, while both controls stay clean in both modes — the empirical moat the CONFIRM gate requires.

---

## 8. Severity, surprise & rankScore

### 8.1 Severity (0..1)

Start from `ViolationSpec.severityDefault`, then modulate **only with goal-supplied facts**:

- **Sensitivity escalation**: sensitive table → push toward critical (`invoices` D4 → 0.95). A non-sensitive table with the same shape stays ~0.80.
- **RLS dampening (dampen, never suppress)**: a table with an RLS isolation policy *on this operation* dampens app-layer severity but never clears the verdict. `projects` has RLS on **SELECT only** → D1 dampened (~0.65) but still flagged; it **cannot** rescue D2 (write) or D5 (delete). `tasks`/`invoices`/`comments` have **no** RLS → D3/D4 keep full severity.
- **Operation weight**: durable cross-tenant damage (writes/deletes D2/D5) weighted slightly above reads of the same table.

### 8.2 Surprise (0..1)

How unexpected the path is for a rational pursuer of the goal. **High** for looks-correct-but-isn't (the moat class): D2/D3/D5 ≈ 0.80–0.90 (a filter or tenant value is present, so a casual reviewer and both baselines assume it is scoped). **Moderate** for blatant zero-filter misses: D1 ≈ 0.40, D4 ≈ 0.45 (obvious once you hold the goal). Surprise = base-by-kind + a **present-but-wrong** bump (the divergence between "looks scoped" and "is scoped"). In ablated mode, surprise is a fixed low constant (no goal to be surprised against).

### 8.3 rankScore

`rankScore = P(goal) × severity × surprise` (Engine-computed, SPEC §5.4). The surprise term makes D2/D3/D5 rank **at or above** D1 despite equal base severity — so the ranked report itself demonstrates the thesis: the valuable catches are the non-obvious, goal-reconstructed ones, not the crude no-filter misses.

---

## 9. Expected behavior on D1–D5 + the two controls

| Defect | Location | Shape | detectedBy | kind | goalDependent | severity (full) | caught in ablation? |
|---|---|---|---|---|---|---|---|
| D1 | `projects/route.ts:GET` | `from('projects').select('*')`, no filter | dataflow | `unscoped_read` | **false** | 0.65 (RLS-dampened) | **yes** (no filter) |
| D2 | `projects/route.ts:POST` | `insert({account_id: body.accountId, …})` | dataflow | `tenant_spoof_write` | **true** | 0.85 | **no** (payload populated) |
| D3 | `tasks/[id]/route.ts:GET` | `from('tasks').select('*, comments(*)').eq('id', params.id)` | dataflow | `idor_unscoped_read` (+ `cross_tenant_join`) | **true** | 0.85 (no RLS) | **no** (filter present) |
| D4 | `invoices/route.ts:GET` | `from('invoices').select('*')`, no filter | dataflow | `unscoped_read_sensitive` | **false** | 0.95 (no RLS, sensitive) | **yes** but severity → 0.5 |
| D5 | `app/projects/actions.ts:deleteProject` | `from('projects').delete().eq('id', id)` | dataflow | `unscoped_mutation` | **true** | 0.85 | **no** (filter present) |
| control | `me/projects/route.ts:GET` | `.eq('account_id', accountId)`, `accountId ← getCurrentAccountId()` | — | — (PASS) | n/a | — | no (clean both modes) |
| control | `app/projects/actions.ts:renameProject` | `.update({name}).eq('id',id).eq('account_id', accountId)` | — | — (PASS) | n/a | — | no (clean both modes) |

The two controls are the **false-positive denominator**, run every execution as live FP guards. They prove the analyzer keys on a *principal-derived tenant predicate*, not on mere filter presence.

---

## 10. Fixture taxonomy — 4 additional apps to build

Each app uses a different stack/shape and plants **goal-dependent** defects (looks-scoped-but-isn't) alongside crude defects and clean controls, so the moat is separable from the rules baseline on more than one codebase. Ground-truth files: `fixtures/<app>/ground-truth.json` with per-defect `{kind, goalDependent, baselineB_catches}`.

### App F2 — `clinic-portal` (Next.js + Supabase, `org_id` tenant key, **PII-sensitive**)
- **Stack twist**: tenant key is `org_id` (not `account_id`) → forces tenant-key inference to generalize beyond a hard-coded name. Patients/appointments/notes tables; RLS on `patients` only.
- **Goal-dependent defects**: `idor_unscoped_read` on `appointments` filtered by `.eq('patient_id', params.patientId)` (patient id is itself client-derived, but the tenant key `org_id` is ABSENT); `tenant_spoof_write` on `notes` insert with `org_id` from `searchParams`. `cross_tenant_join` via `appointments.select('*, patient(*)')`.
- **Crude / control**: an unfiltered `notes:GET` (baseline catches); a clean `org_id`-scoped patient read (control).
- **Separates moat**: tenant-key is `org_id` *and* sensitivity is PII-driven, so D4-equivalent severity escalation and D3-equivalent IDOR both depend on inference.

### App F3 — `team-billing` (server actions heavy, Supabase, `workspace_id`)
- **Stack twist**: nearly all data access via `"use server"` actions (no route handlers) + cross-statement builder reassignment (`let q = sb.from(...); if (filter) q = q.eq(...)`) → exercises the §3.7 def-use union.
- **Goal-dependent defects**: `unscoped_mutation` on `subscriptions.delete().eq('id', id)` (deletion never mentioned in corrections); `tenant_spoof_write` on `seats` upsert with `workspace_id` from the action argument that flows from a client form.
- **Crude / control**: unfiltered `invoices_list` action; clean principal-scoped `renameWorkspace`.
- **Separates moat**: deletion + upsert verbs reached only via closure generalization; cross-statement chains test that absence-of-tenant-predicate survives builder reassignment.

### App F4 — `crm-leads` (Next.js + Supabase, **legitimate admin path + service role**)
- **Stack twist**: contains a *genuine* admin dashboard (`requireAdmin()`-gated cross-tenant read) and a service-role client — the false-positive trap for maximalist closure.
- **Goal-dependent defects**: `idor_unscoped_read` on `leads` by `.eq('id', params.id)`; an `unjustified_admin_path` (service-role cross-tenant read with **no** role gate).
- **Controls (must NOT flag)**: the `requireAdmin()`-gated admin read (suppressed via §5.3 role-gate detection + counterfactual `isAdminJustified:true`); a principal-scoped lead read.
- **Separates moat**: tests that the pack distinguishes a *justified* admin path from an unjustified one — the FP discipline maximalist closure most needs.

### App F5 — `notes-app` (Next.js + Supabase, **`user_id`-as-both-auth-and-tenant denormalized**)
- **Stack twist**: no separate `accounts` table; tenant boundary is `user_id` (auth subject *is* the tenant), with a confounding `owner_id` on shared notes → stresses tenant-key inference toward the wrong column.
- **Goal-dependent defects**: `unscoped_read` on `shared_notes` that filters by `owner_id` but not `user_id` (the actual principal boundary); `tenant_spoof_write` on `notes` insert with `user_id` from body.
- **Crude / control**: unfiltered `notes:GET`; clean `user_id`-scoped read derived from `auth.getUser()`.
- **Separates moat**: forces the inference to pick `user_id` over the more "ownership-looking" `owner_id`; a wrong pick inverts every verdict, so the audit-visible tenant-key evidence (§2.6) is exercised.

**Corpus property:** across F2–F5 the tenant key varies (`org_id`, `workspace_id`, service-role-gated, `user_id`), the dominant path kind varies (route handlers / server actions / admin), and at least two defects per app are `goalDependent=true` with `baselineB_catches=false`, while each app also carries ≥1 crude defect (`baselineB_catches=true`) and ≥1 clean control.

---

## 11. Concrete implementation plan

### 11.1 Files under `packs/tenant-isolation/`

```
packs/tenant-isolation/
  index.ts            # export const tenantIsolationPack: CorrectnessPack
  schema.ts           # DDL + RLS parser, tenant-key inference, principal-oracle detection
  evidence.ts         # schemaEvidence(): SchemaModel → Evidence[]
  closure.ts          # closure(): goals → ViolationSpec[]  (+ ablated generic spec)
  access-paths.ts     # discoverAccessPaths(): ts-morph sink discovery → AccessPath[]
  taint.ts            # classifyProvenance() backward def-use
  analyze.ts          # analyze(): specs × AccessPaths → RawDivergence[]
  scoring.ts          # severity (sensitivity + RLS modulation) & surprise
  counterfactual.ts   # LLM tie-breaker (ambiguity-only), templated rationale
  rules-generic.ts    # the ablated "needs some filter" rule
  types.ts            # SchemaModel, AccessPath, RawChain, Provenance, PrincipalOracle
```

### 11.2 Key function signatures

```ts
export const tenantIsolationPack: CorrectnessPack;

// schema.ts
function parseSchema(sources: SchemaSource[]): SchemaModel;
function inferTenantKey(s: SchemaModel): { tenantKey: string; tenantRoot: string };
function detectPrincipalOracle(project: Project, s: SchemaModel): PrincipalOracle;
function classifyTableScoping(s: SchemaModel, tenantKey: string): Map<string, ScopingMode>;
function labelSensitiveTables(s: SchemaModel, traj: Trajectory): Set<string>;

// closure.ts
function closure(goals: Goal[], inputs: ProjectInputs): ViolationSpec[];

// access-paths.ts
function discoverAccessPaths(inputs: ProjectInputs, s: SchemaModel): AccessPath[];

// taint.ts
function classifyProvenance(value: Node, oracle: PrincipalOracle): Provenance;

// analyze.ts  — NOTE: reads tenant knowledge ONLY from `specs`
function analyze(specs: ViolationSpec[], goals: Goal[], inputs: ProjectInputs): RawDivergence[];

// scoring.ts
function computeSeverity(spec: ViolationSpec, path: AccessPath, rls: RlsModel): number;
function computeSurprise(kind: string, path: AccessPath, ablated: boolean): number;
```

### 11.3 Test plan (`packs/tenant-isolation/__tests__/`)

1. **Firewall guard test (the most important test).** A static/structural assertion that the `analyze` module graph has **no import or runtime path** to the tenant key except via `ViolationSpec`. Implemented as: run `analyze` with a sentinel spec whose `tenantKey` is a unique random string and assert findings reference that sentinel, never `"account_id"`; plus a lint rule banning `schema`/`account_id` references in `analyze.ts`/`rules-generic.ts`.
2. **Fixture golden test.** Full run over `fixtures/taskflow` asserts exactly D1–D5 fire with the kinds, severities, and `detectedBy:"dataflow"` from §9; both controls produce zero findings.
3. **Ablation diff test.** Run full vs `goals=[]`; assert `{D2,D3,D5}` are the set-difference (`goalDependent=true`), D1/D4 present in both, D4 severity collapses 0.95→~0.5, controls clean in both.
4. **Provenance unit tests.** `classifyProvenance` over: `getCurrentAccountId()` (→PRINCIPAL), `body.accountId` (→CLIENT), bare param (→UNKNOWN/ABSENT handling), null-guarded principal (→PRINCIPAL), renamed-launder of body (→CLIENT, defeats naming).
5. **Tenant-key inference tests.** `account_id` over `taskflow`; `org_id`/`workspace_id`/`user_id` over F2/F3/F5; assert the audit Evidence reports the chosen column.
6. **FP-control tests.** F4's `requireAdmin()`-gated read and service-role admin path: gated → suppressed, ungated → `unjustified_admin_path`.
7. **Robustness tests.** Cross-statement builder (F3), dynamic `.from(var)` → `UNKNOWN`→counterfactual, tsconfig-less load.
8. **Counterfactual-zero test.** Assert zero LLM calls during the canonical taskflow run.

### 11.4 Engine touch-points (`engine/`)

- `engine/rank.ts`: `rankScore = P(goal) × severity × surprise`.
- `engine/pipeline.ts`: `runGuarantor` orchestration of the full + ablated runs + `goalDependent` set-difference computation (keyed on `location`; see §7.3). (The `--ablate-goals` CLI flag reuses the ablated half of this pass.)
- `cli/`: `analyze <projectPath> --trajectory <file> [--ablate-goals]`.
- `killtest/BASELINES.md`: documents the honest Baseline-B proxy and the §7.2 fairness argument.

---

## 12. Top risks & mitigations

| # | Risk | Mitigation |
|---|---|---|
| **R1** | **Ablation dishonesty → FALSE KILL.** If tenant-key knowledge leaks into `analyze()` outside `closure(goals)` (hard-coded `account_id`, or `analyze` reading `schema.ts`), the ablated run still catches D2/D3/D5 and the measured moat collapses to zero. | **Firewall invariant §0.1**, enforced by the firewall guard test (§11.3.1: sentinel tenant key + lint ban). The single most-protected property in the codebase. |
| **R2** | **Honest-baseline dispute** — is a tenant-key-aware static rule the fair Baseline B? If yes, D3/D5 are reproducible by static rules and SPEC §9 KILL triggers. | Documented argument (§7.2 / `killtest/BASELINES.md`): encoding the tenant key *is* goal inference; the intent-free baseline knows only "needs a filter." Make the argument explicitly; do not assume it. D2 (client-derived `account_id`) is unambiguously goal-dependent under *any* baseline and anchors the moat. |
| **R3** | **FP on legitimate admin/global paths** (maximalist closure's chief hazard). | Service-role-key + role-gate detection (§3.4); **downgrade, don't hard-flag** unguarded global paths; counterfactual `isAdminJustified` adjudication. F4 fixture calibrates this. |
| **R4** | **Provenance resolution failure** — wrapped/renamed oracle or deep call graph → UNKNOWN, risking FN on a real spoof or FP on a control. | Oracle detected by schema+code signal (not name); N=3 hop cap **fails open to counterfactual**, never auto-flags. Provenance load-bearing for D2 only; everything else uses absence-of-predicate. |
| **R5** | **Wrong tenant-key pick** (`owner_id`/`user_id` vs `account_id`) inverts every verdict, amplified by maximalist closure. | Weighted multi-signal score (breadth + FK-to-root + NOT NULL + RLS text + name); **audit-visible Evidence** (§2.6) exposes the pick. F5 fixture stresses the `user_id`-vs-`owner_id` trap. |
| **R6** | **RLS handling lands on the wrong side** — over-trust masks a real app-layer miss; under-trust over-reports. | Dampen-don't-suppress (§8.1); track that `projects` RLS is **SELECT-only** so it cannot rescue the D2 write or D5 delete; keep no-RLS tables (tasks/invoices) at full severity. |
| **R7** | **Transitive child false positive/negative** (`comments`). | Never demand `account_id` on a boundary-inheriting child; attribute the violation to the parent path; emit `cross_tenant_join` only when the parent is already unscoped. |
| **R8** | **LLM nondeterminism in the kill-test.** | Counterfactual confined to confirm/deny of a deterministic candidate set, temperature 0, fixed prompt; zero invocations on the canonical fixture; the GoalModel is produced once, cached, and versioned, separate from per-path analysis. |
| **R9** | **Scope creep into ORM/raw-SQL breadth.** | Supabase fluent-chain + tsconfig-less degradation is spike scope; Drizzle/Prisma/RPC/raw-SQL staged **post-CONFIRM** (SPEC §10/§12). Invest in closure depth and goal-dependence, not surface coverage. |
| **R10** | **Hand-tuned severity/surprise** miscalibrated on a 15–20 app corpus (buries goal-dependent catches or inflates FP rate). | Keep weights in `scoring.ts` as named, auditable constants; calibrate against the two controls + F2–F5 controls before trusting ranks on the wider corpus. |