// Diagnostic manifest only. Do not deploy it under a production tag.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { addBlueprints } from "./add-blueprints.mjs";
import { prepareRelease } from "./prepare-release.mjs";

const launch = 22622961;
const diamond = "0xd1a0d188e861ed9d15773a2f3574a2e94134ba8f";
const token = "0xb170000aeefa790fa61d6e837d1035906839a3c8";

// A graft at 74,696,500 would inherit any gap at 47,808,826. Reconstruct
// the original events, including the balance changes before the missing Sunrise.
export function replayManifest(prepared) {
  const manifest = structuredClone(prepared);
  assert.ok(!manifest.graft && !manifest.features?.includes("grafting"), "Replay requires complete history");
  assert.equal(manifest.indexerHints.prune, "never");
  const sources = manifest.dataSources;
  assert.ok(sources.every((s) => s.network === "base" && s.mapping.apiVersion === "0.0.7"));
  assert.ok(!sources.some((s) => s.name === "RepairRewards"), "Graft repair cannot run on fresh state");
  assert.equal(sources.find((s) => s.name === "InitVersion")?.source.startBlock, launch);

  const events = [
    ["Season", diamond, "Sunrise(indexed uint256)", "handleSunrise"],
    ["Season", diamond, "Incentivization(indexed address,uint256)", "handleIncentive"],
    ["Season", diamond, "WellOracle(indexed uint32,address,int256,bytes)", "handleWellOracle"],
    ["Field", diamond, "TemperatureChange(indexed uint256,uint256,int32,uint256)", "handleTemperatureChange"],
    ["Bean", token, "Transfer(indexed address,indexed address,uint256)", "handleBeanTransfer"]
  ];
  for (const [name, address, event, handler] of events) {
    const matches = sources.filter((s) => s.source.address?.toLowerCase() === address &&
      s.mapping.eventHandlers?.some((h) => h.event === event && h.handler === handler));
    assert.equal(matches.length, 1, "Missing or duplicate " + handler);
    assert.equal(matches[0].name, name);
    assert.equal(matches[0].source.startBlock, launch, "Late start for " + name);
    assert.equal(matches[0].source.endBlock, undefined, "Truncated history for " + name);
  }

  // Current reward handlers create Farmers and canonical keys at event time.
  // The one-off repair assumes a specific 1.13.1 graft and cannot be reused.
  addBlueprints(manifest);
  const rewards = sources.filter((s) => s.mapping.eventHandlers?.some((e) => e.handler === "handleOperatorReward"));
  assert.equal(rewards.length, 10);
  assert.equal(new Set(rewards.map((s) => s.source.address.toLowerCase())).size, 10);
  return manifest;
}

export async function prepareReplay(directory) {
  const config = resolve(dirname(fileURLToPath(import.meta.url)), "release.base-auto-convert.json");
  // Reuse the release generator's validated inputs, relative paths and refusal
  // to overwrite a previous build. Only the extra file below is for replay.
  await prepareRelease(config, directory);
  const prepared = YAML.parse(await readFile(resolve(directory, "beanstalk.yaml"), "utf8"));
  const output = resolve(directory, "pintostalk-replay.yaml");
  await writeFile(output, YAML.stringify(replayManifest(prepared)), { flag: "wx" });
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 3, "Usage: node scripts/prepare-pintostalk-replay.mjs NEW_OUTPUT_DIRECTORY");
  console.log("Prepared diagnostic Pintostalk replay manifest:", await prepareReplay(process.argv[2]));
}
