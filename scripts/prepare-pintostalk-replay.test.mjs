import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import YAML from "yaml";
import { BLUEPRINTS, BLUEPRINT_START_BLOCK } from "./add-blueprints.mjs";
import { prepareReplay, replayManifest } from "./prepare-pintostalk-replay.mjs";

test("prepare a separate replay from launch with both Base release boundaries", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "pintostalk-replay-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, "new");
  const file = await prepareReplay(dir);
  const replay = YAML.parse(await readFile(file, "utf8"));
  const prepared = YAML.parse(await readFile(join(dir, "beanstalk.yaml"), "utf8"));
  const source = (name) => replay.dataSources.find((s) => s.name === name);
  assert.equal(replay.graft, undefined);
  assert.equal(source("RepairRewards"), undefined);
  assert.equal(source("Season").source.startBlock, 22622961);
  assert.equal(source("AutoConvertEvents").source.startBlock, 69998926);
  assert.equal(source("PintoFeeSettings0").source.startBlock, 69649320);
  assert.equal(source("TractorHelpersAutoConvertRelease0").source.startBlock, 69649661);
  assert.equal(resolve(dirname(file), replay.schema.file), resolve("src/subgraphs/beanstalk/schema.graphql"));
  assert.deepEqual(replay.dataSources.slice(0, prepared.dataSources.length), prepared.dataSources);
  for (const [name, address] of Object.entries(BLUEPRINTS)) {
    assert.equal(source(name).source.address, address);
    assert.equal(source(name).source.startBlock, BLUEPRINT_START_BLOCK);
  }
  await assert.rejects(prepareReplay(dir), { code: "EEXIST" });

  for (const corrupt of [
    (m) => (m.graft = { block: 74696500 }),
    (m) => (m.features = ["grafting"]),
    (m) => (m.indexerHints.prune = "auto"),
    (m) => (m.dataSources.find((s) => s.name === "Field").source.startBlock = 47808827),
    (m) => (m.dataSources.find((s) => s.name === "Bean").source.endBlock = 47808825),
    (m) => (m.dataSources.find((s) => s.name === "Season").mapping.eventHandlers = []),
    (m) => m.dataSources.push(m.dataSources.find((s) => s.name === "Season")),
    (m) => (m.dataSources.find((s) => s.name === "PI6Adjustment").name = "RepairRewards")
  ]) {
    const broken = structuredClone(prepared);
    corrupt(broken);
    assert.throws(() => replayManifest(broken));
  }
});
