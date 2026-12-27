import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import YAML from "yaml";
import { hash, render } from "./ipfs-package.mjs";
import { checkManifest } from "./package-pintostalk-1.13.4.mjs";
import { prepareReplay } from "./prepare-pintostalk-replay.mjs";

async function fixture(t) {
  const parent = await mkdtemp(join(tmpdir(), "replay-package-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  return parent;
}

test("1.13.4 accepts the complete replay and rejects grafts, missing checkpoints and changed source boundaries", async (t) => {
  const replay = await prepareReplay(join(await fixture(t), "replay"));
  const manifest = YAML.parse(await readFile(replay, "utf8"));
  assert.throws(() => checkManifest(manifest), /VerifySeasonHistory/);
  const check = structuredClone(manifest.dataSources.find((s) => s.name === "InitVersion"));
  check.name = "VerifySeasonHistory";
  check.source.startBlock = check.source.endBlock = 47808827;
  check.mapping.blockHandlers[0].handler = "verifySeasonHistory";
  manifest.dataSources.push(check);
  checkManifest(manifest);
  for (const corrupt of [
    (m) => (m.graft = { block: 74696500 }),
    (m) => (m.dataSources.at(-1).source.startBlock = 47808828),
    (m) => (m.dataSources.at(-1).source.endBlock = undefined),
    (m) => (m.dataSources.at(-1).mapping.blockHandlers[0].filter.kind = "polling"),
    (m) => (m.dataSources.at(-1).mapping.blockHandlers[0].handler = "other"),
    (m) => m.dataSources.find((s) => s.name === "AutoConvert").source.startBlock--,
    (m) => m.dataSources.find((s) => s.name === "SowBlueprint").source.startBlock++,
    (m) => (m.dataSources.find((s) => s.name === "SowBlueprint").source.address = "0x0"),
    (m) => m.dataSources.push(m.dataSources[1]),
    (m) => m.dataSources.push({ ...m.dataSources[1], name: "RepairRewards" })
  ]) {
    const broken = structuredClone(manifest);
    corrupt(broken);
    assert.throws(() => checkManifest(broken));
  }
});

test("offline package deduplicates files and rejects outside references and oversized single chunks", async (t) => {
  const dir = await fixture(t);
  const file = join(dir, "manifest.graphql");
  const write = (s) => writeFile(join(dir, "subgraph.yaml"), s);
  await writeFile(file, "type A { id: ID! }");
  await write("schema: {file: manifest.graphql}\ncopy: {file: ./manifest.graphql}\n");
  const { m, files } = await render(dir);
  const cid = await hash(file);
  assert.equal(m.schema.file["/"], "/ipfs/" + cid);
  assert.deepEqual(m.schema, m.copy);
  assert.deepEqual(Object.keys(files), [cid]);
  const external = join(await fixture(t), "other.graphql");
  await writeFile(external, "other");
  await symlink(external, join(dir, "link.graphql"));
  for (const bad of [external, "link.graphql"]) {
    await write("schema: {file: " + bad + "}\n");
    await assert.rejects(render(dir), /Unexpected compiled artifact/);
  }
  await writeFile(file, Buffer.alloc(262145));
  await assert.rejects(hash(file), /exceeds single chunk/);
});

test("candidate generation preserves the diagnostic and all event sources in order", async (t) => {
  const { prepareCandidate } = await import("./prepare-pintostalk-1.13.4.mjs");
  const { resolve } = await import("node:path");
  const dir = join(await fixture(t), "candidate");
  const file = await prepareCandidate(dir);
  const generated = YAML.parse(await readFile(file, "utf8"));
  const diagnostic = YAML.parse(await readFile(join(dir, "pintostalk-replay.yaml"), "utf8"));
  checkManifest(generated);
  const check = generated.dataSources.pop();
  assert.equal(check.name, "VerifySeasonHistory");
  assert.deepEqual(check.mapping.entities, ["Version", "Season", "FieldHourlySnapshot"]);
  const init = generated.dataSources.find((s) => s.name === "InitVersion");
  assert.equal(init.mapping.file, check.mapping.file);
  assert.equal(resolve(dir, init.mapping.file), resolve("src/subgraphs/beanstalk/src/handlers/PintoReplay.ts"));
  const old = diagnostic.dataSources.find((s) => s.name === "InitVersion");
  assert.notEqual(init.mapping.file, old.mapping.file);
  init.mapping.file = old.mapping.file;
  assert.deepEqual(generated, diagnostic);
  await assert.rejects(prepareCandidate(dir), { code: "EEXIST" });
});
