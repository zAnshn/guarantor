// Bundle the `guarantor` CLI into a single runnable ESM file with a Node shebang.
// Own code is bundled; node_modules deps (commander, ts-morph, dotenv, zod, the Anthropic SDK)
// stay EXTERNAL — they ship as `dependencies` and are installed for consumers. Raw `tsc` emit
// can't produce a runnable binary here because Node ESM needs explicit `.js` import extensions
// that tsc doesn't add; bundling sidesteps that.
import { build } from "esbuild";

await build({
  entryPoints: ["cli/index.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  packages: "external",
  outfile: "dist/guarantor.js",
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "info",
});
console.log("built dist/guarantor.js");
