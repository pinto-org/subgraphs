// Build the content-addressed manifest locally. This script never publishes files or registers a deployment.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import jsYaml from "js-yaml";
import YAML from "yaml";
import { BLUEPRINTS, BLUEPRINT_START_BLOCK } from "./add-blueprints.mjs";
import { hash, render } from "./ipfs-package.mjs";
import { replayManifest } from "./prepare-pintostalk-replay.mjs";

const version = "1.13.4";
const directory = ".release-manifests/build-pintostalk-" + version;

export function checkManifest(manifest) {
  const sources = manifest.dataSources;
  const named = new Map(sources.map((s) => [s.name, s]));
  assert.equal(named.size, sources.length, "Duplicate source");
  assert.equal(manifest.templates?.length ?? 0, 0, "Unexpected templates");
  // Reapply the replay generator's launch, event, source and no-graft checks.
  const base = sources.filter((s) => !Object.hasOwn(BLUEPRINTS, s.name));
  replayManifest({ ...manifest, dataSources: base });
  const rewards = sources.filter((s) => s.mapping.eventHandlers?.some((e) => e.handler === "handleOperatorReward"));
  assert.equal(rewards.length, 10, "Expected ten reward sources");
  for (const [name, address] of Object.entries(BLUEPRINTS)) {
    const source = named.get(name);
    assert.equal(source?.source.address.toLowerCase(), address, "Wrong " + name + " address");
    assert.equal(source.source.startBlock, BLUEPRINT_START_BLOCK, "Wrong " + name + " start");
    assert.equal(source.source.endBlock, undefined);
    assert.deepEqual(source.mapping.eventHandlers, named.get("TractorHelpersConvertUpV0").mapping.eventHandlers);
  }
  for (const [name, height] of [
    ["AutoConvert", 69998926],
    ["AutoConvertEvents", 69998926],
    ["PintoFeeSettings0", 69649320],
    ["TractorHelpersAutoConvertRelease0", 69649661]
  ]) {
    assert.equal(named.get(name)?.source.startBlock, height, "Wrong boundary for " + name);
  }
  for (const [name, handler, block] of [
    ["InitVersion", "handleInitVersion", 22622961],
    ["VerifySeasonHistory", "verifySeasonHistory", 47808827]
  ]) {
    const source = named.get(name);
    assert.equal(source?.source.startBlock, block, "Wrong start for " + name);
    assert.equal(source.source.endBlock, block, "Wrong end for " + name);
    assert.deepEqual(
      source.mapping.blockHandlers,
      [{ handler, filter: { kind: "once" } }],
      "Wrong handler for " + name
    );
  }
}

export async function packageReplay() {
  const { m, files } = await render(directory);
  checkManifest(m);
  const modules = new Map();
  for (const source of m.dataSources) {
    const cid = source.mapping.file["/"].split("/").at(-1);
    if (!modules.has(cid)) {
      const wasm = readFileSync(files[cid]);
      const exports = WebAssembly.Module.exports(new WebAssembly.Module(wasm));
      modules.set(cid, new Set(exports.filter((e) => e.kind === "function").map((e) => e.name)));
    }
    if (source.name === "InitVersion") {
      // The original diagnostic initializer would still identify itself as 1.13.0.
      assert.ok(readFileSync(files[cid]).includes(Buffer.from(version, "utf16le")), "Wrong compiled initializer");
    }
    for (const entry of [...(source.mapping.blockHandlers ?? []), ...(source.mapping.eventHandlers ?? [])]) {
      assert.ok(modules.get(cid).has(entry.handler), "Missing compiled handler " + entry.handler);
    }
  }
  const yaml = jsYaml.dump(m, { noRefs: true, sortKeys: true, lineWidth: 100 });
  assert.deepEqual(YAML.parse(yaml), m);
  const file = directory + "/ipfs.yaml";
  writeFileSync(file, yaml);
  const cid = await hash(file);
  console.log(
    "Pintostalk",
    version,
    "offline package:",
    Object.keys(files).length + 1,
    "unique files, deployment",
    cid
  );
  return { cid, files: { ...files, [cid]: file } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 2, "Usage: node scripts/package-pintostalk-1.13.4.mjs");
  await packageReplay();
}
