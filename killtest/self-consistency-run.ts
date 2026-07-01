import { createProvider, type ProviderName } from "../engine/inference";
import { extractJsonObject } from "../engine/inference/client";
import { aggregate, buildSelfConsistencyPrompts, scopeKeyForTable, twoProportion, type PromptPair } from "./self-consistency";

/**
 * Roadmap #4 — sample the §7 inverse-planner k times per {corrections, no-corrections}
 * condition and report the scopeKey flip (mode + agreement + two-proportion delta).
 *
 *   GUARANTOR_PROVIDER=claude-cli npx tsx killtest/self-consistency-run.ts fixtures/docvault documents
 *
 * Needs a REAL provider (the mock is trajectory-inert by design, so it can't flip). K via SC_K.
 */
const K = Number(process.env.SC_K ?? "10");
const FIXTURE = process.argv[2] ?? "fixtures/docvault";
const TABLE = process.argv[3] ?? "documents";
const PROVIDER = (process.env.GUARANTOR_PROVIDER ?? "auto") as ProviderName;

async function sampleKeys(prompt: PromptPair, k: number): Promise<Array<string | undefined>> {
  const provider = createProvider(PROVIDER);
  const keys: Array<string | undefined> = [];
  for (let i = 0; i < k; i++) {
    const raw = await provider.infer({
      system: prompt.system,
      user: `${prompt.user}\n\n(independent sample ${i} — reason freshly)`,
      context: { class: "tenant_isolation", corrections: [], schemaEvidence: [], candidateScopes: [] },
    });
    const model = extractJsonObject(raw) as { goals?: unknown } | undefined;
    keys.push(scopeKeyForTable((model ?? {}) as never, TABLE));
  }
  return keys;
}

async function main() {
  const trajPath = `${FIXTURE}/trajectory.json`;
  const prompts = await buildSelfConsistencyPrompts(FIXTURE, trajPath);
  console.log(`# self-consistency on ${FIXTURE} (table=${TABLE}, k=${K}, provider=${PROVIDER}, ${prompts.correctionCount} corrections)\n`);

  const withKeys = await sampleKeys(prompts.withCorrections, K);
  const noKeys = await sampleKeys(prompts.noCorrections, K);

  const aw = aggregate(withKeys);
  const an = aggregate(noKeys);
  console.log(`# withCorrections: mode=${aw.mode} agreement=${aw.agreement.toFixed(2)}  dist=${JSON.stringify(aw.distribution)}`);
  console.log(`# noCorrections:   mode=${an.mode} agreement=${an.agreement.toFixed(2)}  dist=${JSON.stringify(an.distribution)}\n`);
  const flipKey = aw.mode && aw.mode !== an.mode ? aw.mode : (an.mode ?? "");
  if (flipKey) {
    const tp = twoProportion(withKeys, noKeys, flipKey);
    console.log(`# P(scopeKey=${flipKey}): withCorrections ${tp.withCorrections} vs noCorrections ${tp.noCorrections}  delta ${tp.delta >= 0 ? "+" : ""}${tp.delta}`);
    console.log(`# |delta| near 1 => corrections LOAD-BEARING (real trajectory-dependence); near 0 => noise.`);
  }
}

main();
