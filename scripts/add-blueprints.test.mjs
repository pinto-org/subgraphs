import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import YAML from "yaml";
import { configureManifest } from "./prepare-release.mjs";
import { addBlueprints, BLUEPRINTS, BLUEPRINT_START_BLOCK } from "./add-blueprints.mjs";

function prepared() {
  const input = YAML.parse(readFileSync("src/subgraphs/beanstalk/manifests/pinto.yaml", "utf8"));
  const config = JSON.parse(readFileSync("scripts/release.base-auto-convert.json", "utf8"));
  return configureManifest(input, config, "beanstalk");
}

test("Base rewards retain all legacy Helpers and each new Blueprint emits through one source", () => {
  const m = prepared();
  const previous = structuredClone(m.dataSources);
  m.graft = { block: 74696500 };
  assert.equal(addBlueprints(m), m);
  assert.deepEqual(m.dataSources.slice(0, previous.length), previous);
  const rewards = m.dataSources.filter((s) =>
    s.mapping.eventHandlers?.some((e) => e.handler === "handleOperatorReward")
  );
  assert.equal(rewards.length, 10);
  assert.equal(new Set(rewards.map((s) => s.source.address.toLowerCase())).size, 10);
  const blueprints = m.dataSources.slice(previous.length);
  assert.equal(blueprints.length, 7);
  assert.equal(BLUEPRINT_START_BLOCK, 74696501);
  for (const source of blueprints) {
    assert.equal(source.network, "base");
    assert.equal(source.source.address, BLUEPRINTS[source.name]);
    assert.equal(source.source.startBlock, 74696501);
    assert.equal(source.source.endBlock, undefined);
    assert.deepEqual(source.mapping.eventHandlers, [
      { event: "OperatorReward(uint8,indexed address,indexed address,address,int256)", handler: "handleOperatorReward" }
    ]);
    assert.equal(source.source.abi, "TractorHelpers");
    assert.deepEqual(source.context, rewards[0].context);
  }
  assert.throws(() => addBlueprints(m), /Duplicate/);
  assert.equal(m.dataSources.length, previous.length + 7);
});

test("rejects incorrect networks, mutated reward signatures, skipped history and duplicate contracts", () => {
  const m = prepared();
  const source = m.dataSources.find((s) => s.name === "TractorHelpersConvertUpV0");
  const length = m.dataSources.length;
  m.graft = { block: 74696501 };
  assert.throws(() => addBlueprints(m), /graft/);
  delete m.graft;
  source.network = "arbitrum";
  assert.throws(() => addBlueprints(m), /Base/);
  source.network = "base";
  source.source.address = BLUEPRINTS.MowPlantHarvestBlueprint.toUpperCase();
  assert.throws(() => addBlueprints(m), /Duplicate/);
  source.mapping.eventHandlers[0].event = "OperatorReward(uint256)";
  assert.throws(() => addBlueprints(m), /signature/);
  assert.equal(m.dataSources.length, length);
});
