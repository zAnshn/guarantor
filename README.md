# Intent Guarantor

**A tenant-isolation gate for Next.js + Supabase/Prisma/Drizzle apps.** It answers one narrow,
high-severity question about a multi-tenant codebase: *does this code let one tenant read or write
another tenant's rows?* — the cross-tenant data-leak / IDOR bug class that is #1 on the
[OWASP API Top 10](https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/)
and that generic scanners routinely miss.

It is a **specialist, not a general scanner.** All of its power comes from understanding *one* data
layer (Supabase/Postgres, Prisma, Drizzle) and *one* bug class deeply enough to follow the dataflow.
Point it at a Django app or a Go service and it correctly stays silent — it has nothing to say there.

> **Status: open-source tool + a validated research result — not a commercial product.**
> This began as a spike to kill-or-confirm one hypothesis (`docs/SPEC.md §2`): *does inferring a
> team's latent isolation intent catch violations that a security scanner AND a rules-plus-tests
> baseline both miss?* The hypothesis is **confirmed** (`docs/RESULTS.md`). What survives as genuinely
> novel is the deterministic **`sweep`** below; the rest is an honest, measured demonstration. See
> [Honest positioning](#honest-positioning) before adopting it for anything load-bearing.

## Two ways to run it

### 1. `guarantor sweep` — differential enforcement (deterministic, no LLM, CI-native)

> *"You scoped this query by `workspace_id` in commit X — here are the 6 sibling endpoints you didn't."*

The sweep mines a fix commit's BEFORE→AFTER shape and finds the **unfixed siblings** still matching the
old, vulnerable shape. No LLM, no API key, no hand-authored rules — your team's own remediation history
*is* the rule. This is the piece with no direct equivalent in other tools (Semgrep/CodeQL flag against
generic rules; none learns your committed fix shape).

```bash
guarantor sweep <repo> --scope apps/web/src/app/api --sarif guarantor.sarif
```

### 2. `guarantor analyze` — goal inference (the research thesis; needs an LLM)

Infers the intended tenant boundary from a trajectory of user corrections + the schema (via inverse
planning), derives what each goal forbids, and flags violations — including ones that depend on the
*corrections*, not the column names (the `docs/SPEC.md §2` moat).

```bash
guarantor analyze <repo> --trajectory corrections.json --provider anthropic --sarif out.sarif
```

Both commands emit **SARIF 2.1.0** (`--sarif`), so findings surface in the GitHub **Security** tab and
as inline PR annotations; there's also a human-readable terminal report and `--json`. Findings are
ranked by severity and carry an actionable `fix:` hint.

## GitHub Action

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }              # the sweep mines git history
- uses: zAnshn/guarantor@v1             # pin to a tag/SHA in real use
  with: { scope: apps/web/src/app/api }
- uses: github/codeql-action/upload-sarif@v3
  with: { sarif_file: guarantor.sarif }
```

## What it catches (and what it doesn't)

- **Catches:** cross-tenant reads/writes where a query trusts a client-supplied id, drops the tenant
  filter, mass-assigns the tenant key (`{ tenant_id: me, ...req.body }`), or uses a service-role client
  that bypasses RLS. On a frozen, adjudicated corpus these are **100% incremental over Semgrep
  `--config auto`** (which reports *zero* tenant-isolation findings on the same apps).
- **Sweet spot:** immature / AI-generated / solo-built Supabase SaaS that treat client input as trusted.
- **Weak on:** well-architected apps whose isolation is *interprocedural* (a membership guard at the
  call site the static pass can't see) or *RLS-based* — there it produces false positives. And it does
  **not** run outside the Supabase/Prisma/Drizzle stack.

Full, honest, anonymized numbers: **[`docs/RESULTS.md`](docs/RESULTS.md)**.

## Architecture

Class-agnostic **Engine** + class-specific **Pack** (`docs/DESIGN.md`):

```
engine/                 ingest, GoalModel + zod, inverse-planning prompt, inference providers
                        (mock | claude-cli | anthropic), ranking, pipeline, SARIF
packs/tenant-isolation/ the defensible core: SQL/Prisma/Drizzle schema parse + tenant-key inference;
                        3 ORM front-ends (supabase.from / prisma.model / drizzle db.select) -> one
                        AccessPath model; principal-derivation taint; THE FIREWALL (analyze.ts learns
                        tenant facts ONLY from the goal-derived spec, never the schema directly);
                        opt-in LLM adjudicator
packs/pii-egress/       a second correctness class, to show the Engine/Pack seam generalizes
mining/                 differential enforcement: mine a fix's shape -> flag unfixed siblings
cli/                    `guarantor analyze` + `guarantor sweep`, both with --sarif
killtest/               kill-test harness + the deterministic gold scorer (the wild-app labels are
                        private — see below)
fixtures/               synthetic apps that pin every behavior end-to-end
```

**The firewall** (`docs/DESIGN.md §0.1`) is what keeps the evaluation honest: `analyze()` learns the
tenant key, scoped tables, and sensitive fields *only* through the goal-inferred spec — never from the
schema directly. So ablating the goals genuinely blinds the analyzer, which makes the goals-on /
goals-off diff a real moat measurement rather than a rigged one.

## Quickstart

```bash
npm install
npm test            # unit + fixture tests
npm run typecheck

npm run build       # single-file esbuild bundle -> dist/guarantor.js
node dist/guarantor.js sweep   <repo> --sarif out.sarif
node dist/guarantor.js analyze <repo> --trajectory <file> --provider mock
```

Requirements: Node 20+. The **sweep** is fully deterministic and needs nothing else. For the LLM modes,
either install the `claude` CLI (and use `--provider claude-cli`) or set `ANTHROPIC_API_KEY`
(`--provider anthropic`). The inverse-planner should be a *different* model than any AI builder under
test (`docs/SPEC.md §7`).

## Honest positioning

This repo is deliberately published as **open source + a research artifact**, not pitched as a startup,
and that's a considered call:

- The **bug class is real and growing** (AI code generators ship multi-tenant apps with IDOR/RLS gaps at
  scale), but as a standalone product a "Supabase IDOR linter" is squeezed from both sides: free
  platform guardrails and cheap DAST scanners below, and well-funded horizontal SAST (now adding
  AI-assisted IDOR detection) above — with a structural willingness-to-pay mismatch, since the apps it's
  most precise on are the least likely to pay.
- The genuinely **un-served idea is the `sweep`** (differential enforcement over a repo's own fix
  history). That's a capability worth having in the open, and the honest home for it.
- As a **research result**, the thesis held up under adversarial evaluation on a frozen corpus adjudicated
  by LLM agents under a fixed rubric, with the failure modes measured and reported, not hidden.

So: use the `sweep` as a free CI guardrail if you ship multi-tenant Supabase/Next.js; read
`docs/RESULTS.md` if you care about the method and its measured limits. Don't expect an "audit any repo"
tool — it isn't one, and doesn't pretend to be.

## A note on the evaluation corpus

The precision/recall numbers come from a frozen corpus of **real third-party GitHub
apps**, adjudicated by LLM agents under a fixed rubric and not by hand. Those raw labels name and quote code from repositories whose vulnerabilities were **never
coordinated-disclosed to their authors**, so they are **intentionally kept private** — publishing them
would be an attack map for live apps. This repo ships the tool, the synthetic fixtures, and the
**aggregate, anonymized** results (`docs/RESULTS.md`); the wild-app labels are not included.

## Docs

| File | What |
|---|---|
| [`docs/SPEC.md`](docs/SPEC.md) | the brief + the §2 hypothesis |
| [`docs/DESIGN.md`](docs/DESIGN.md) | the pack design + the firewall invariant |
| [`docs/RESULTS.md`](docs/RESULTS.md) | anonymized, honest evaluation results + limits |
| [`docs/ROADMAP.md`](docs/ROADMAP.md) | the method-improvement roadmap |

## License

[MIT](LICENSE).
