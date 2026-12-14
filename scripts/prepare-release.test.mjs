import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { configureManifest, validateRelease, prepareRelease } from "./prepare-release.mjs";

// Illustrative addresses only; never used to prepare or deploy a production release.
const config = () => ({
  chainId: 8453,
  upgradeBlock: 53000000,
  priceAddress: "0x" + "11".repeat(20),
  stable2Address: "0x" + "22".repeat(20),
  feeSettings: [{ address: "0x" + "55".repeat(20), startBlock: 52999980 }],
  boredWells: [{ proxy: "0x3e1133aC082716DDC3114bbEFEeD8B1731eA9cb1", implementation: "0x" + "33".repeat(20) }],
  tractorHelpers: [{ address: "0x" + "44".repeat(20), startBlock: 52999990 }]
});
for (const project of ["beanstalk", "bean", "basin"]) {
  test(`${project}: sources carry context without rewriting history or adding invalid template keys`, () => {
    const source = YAML.parse(readFileSync(`src/subgraphs/${project}/manifests/pinto.yaml`, "utf8"));
    const previous = JSON.stringify(source);
    const prepared = configureManifest(source, config(), project);
    assert.equal(JSON.stringify(source), previous);
    assert.equal(
      prepared.dataSources[0].source.startBlock,
      ["AutoConvert", "AutoConvertEvents"].includes(source.dataSources[0].name)
        ? config().upgradeBlock
        : source.dataSources[0].source.startBlock
    );
    for (const ds of prepared.dataSources) {
      assert.equal(ds.context.pintoUpgradeBlock.data, "53000000");
      assert.equal(ds.context.pintoStable2Address.type, "Bytes");
    }
    for (const template of prepared.templates ?? []) assert.equal(template.context, undefined);
    assert.equal(prepared.dataSources.length, source.dataSources.length + (project === "beanstalk" ? 2 : 0));
  });
}

test("prepared manifests preserve resolvable files and refuse overwriting an existing release", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "pinto-manifest-test-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const input = join(temporary, "illustrative.json");
  const output = join(temporary, "release");
  await writeFile(input, JSON.stringify(config()));
  await prepareRelease(input, output);
  function checkFiles(value) {
    if (Array.isArray(value)) return value.forEach(checkFiles);
    if (!value || typeof value !== "object") return;
    for (const [key, v] of Object.entries(value)) {
      if (key === "file") assert.ok(existsSync(resolve(output, v)), `Missing manifest file ${v}`);
      else checkFiles(v);
    }
  }
  for (const project of ["beanstalk", "bean", "basin"]) {
    checkFiles(YAML.parse(readFileSync(join(output, `${project}.yaml`), "utf8")));
  }
  await assert.rejects(prepareRelease(input, output), { code: "EEXIST" });
});
test("refuses incomplete example rather than inventing deployment defaults", () => {
  assert.throws(() => validateRelease(JSON.parse(readFileSync("scripts/release.example.json"))));
});
for (const invalid of [
  "wrong-chain",
  "fractional-block",
  "zero-address",
  "missing-helper",
  "duplicate-helper",
  "unknown-proxy",
  "duplicate-proxy"
]) {
  test(`rejects ${invalid}`, () => {
    const c = config();
    if (invalid === "wrong-chain") c.chainId = 1337;
    if (invalid === "fractional-block") c.upgradeBlock = 53000000.5;
    if (invalid === "zero-address") c.priceAddress = "0x" + "00".repeat(20);
    if (invalid === "missing-helper") c.tractorHelpers = [];
    if (invalid === "duplicate-helper") c.tractorHelpers.push(c.tractorHelpers[0]);
    if (invalid === "unknown-proxy") c.boredWells[0].proxy = c.priceAddress;
    if (invalid === "duplicate-proxy") c.boredWells.push(c.boredWells[0]);
    assert.throws(() => validateRelease(c));
  });
}

test("fee settings sources start at deployment and cover default and override changes exactly once", () => {
  const source = YAML.parse(readFileSync("src/subgraphs/beanstalk/manifests/pinto.yaml", "utf8"));
  const prepared = configureManifest(source, config(), "beanstalk");
  const settings = prepared.dataSources.filter((s) => s.name.startsWith("PintoFeeSettings"));
  assert.equal(settings.length, 1);
  assert.equal(settings[0].source.startBlock, 52999980);
  assert.equal(settings[0].mapping.eventHandlers.length, 4);
  const duplicate = config();
  duplicate.feeSettings.push(duplicate.feeSettings[0]);
  assert.throws(() => validateRelease(duplicate), /Duplicate fee settings/);
  const missing = config();
  delete missing.feeSettings;
  assert.throws(() => validateRelease(missing), /Missing fee settings/);
});

test("every protocol event in the auto-convert ABI has exactly one matching Beanstalk handler", () => {
  const manifest = YAML.parse(readFileSync("src/subgraphs/beanstalk/manifests/pinto.yaml", "utf8"));
  const abi = JSON.parse(readFileSync("src/core/abis/Beanstalk/Pinto-AutoConvert.json"));
  const covered = manifest.dataSources
    .filter((s) => ["AutoConvert", "AutoConvertEvents"].includes(s.name))
    .flatMap((s) => s.mapping.eventHandlers);
  function type(p) {
    return p.type === "tuple" ? `(${p.components.map(type).join(",")})` : p.type;
  }
  for (const e of abi) {
    if (["PintoFeeWellUpgraded", "WellFunctionReplaced"].includes(e.name)) continue; // Basin owns these.
    const signature = e.name + "(" + e.inputs.map((p) => (p.indexed ? "indexed " : "") + type(p)).join(",") + ")";
    assert.equal(covered.filter((h) => h.event === signature).length, 1, signature);
  }
  assert.equal(
    covered.length,
    abi.filter((e) => !["PintoFeeWellUpgraded", "WellFunctionReplaced"].includes(e.name)).length
  );
  for (const retired of [
    "AutoConvertWellConfigured",
    "AutoConvertExecutionSummary",
    "AutoConvertWellPlan",
    "AutoConvertOracleDetail",
    "SunriseAutoConvertAttempt",
    "AutoConvertFlowObservation",
    "AutoConvertFlowBaseline",
    "AutoConvertPegConfirmed"
  ]) {
    assert(!abi.some((e) => e.name === retired), `Retired companion event ${retired}`);
  }
});

test("post-cut helpers start at their receipt block and Auto Convert starts at the cut", () => {
  const c = config();
  c.tractorHelpers[0].startBlock = c.upgradeBlock + 7;
  for (const project of ["beanstalk", "bean", "basin"]) {
    const source = YAML.parse(readFileSync(`src/subgraphs/${project}/manifests/pinto.yaml`, "utf8"));
    const prepared = configureManifest(source, c, project);
    for (const ds of prepared.dataSources.filter((s) => ["AutoConvert", "AutoConvertEvents"].includes(s.name)))
      assert.equal(ds.source.startBlock, c.upgradeBlock);
    if (project === "beanstalk") {
      const helper = prepared.dataSources.find((s) => s.name === "TractorHelpersAutoConvertRelease0");
      assert.equal(helper.source.startBlock, c.tractorHelpers[0].startBlock);
      assert.ok(helper.source.startBlock > c.upgradeBlock);
    }
  }
});

test("checked-in Base mainnet Auto Convert release config validates and configures all three subgraphs", () => {
  const release = JSON.parse(readFileSync("scripts/release.base-auto-convert.json", "utf8"));
  validateRelease(release);
  assert.equal(release.chainId, 8453);
  assert.equal(release.upgradeBlock, 69998926);
  assert.equal(release.priceAddress, "0x38675f7ea2416f3214c4a83215d11ebdb0230838");
  assert.equal(release.stable2Address, "0xdea2f49b2db14c1bc30685529ff09251ef342397");
  assert.deepEqual(release.boredWells, [
    {
      proxy: "0x3e1133ac082716ddc3114bbefeed8b1731ea9cb1",
      implementation: "0x62480de09c50e953f0c062b792e323216cf85d24"
    },
    {
      proxy: "0x3e111115a82df6190e36adf0d552880663a4dbf1",
      implementation: "0xd3b42ec42218619ee6081eca2d81a2dd487216f5"
    },
    {
      proxy: "0x3e11226fe3d85142b734abce6e58918d5828d1b4",
      implementation: "0xf9896dce7de3e9229562544b5b9556c0807c1183"
    }
  ]);
  assert.deepEqual(release.tractorHelpers, [
    { address: "0xfcddc8ec247b966a7c10fee6ef11954524722f2f", startBlock: 69649661 }
  ]);
  assert.deepEqual(release.feeSettings, [
    { address: "0x3910e6dbcda04671c72ed647a0844bb4af28b625", startBlock: 69649320 }
  ]);

  const expectedBoredWells = [
    "0x62480de09c50e953f0c062b792e323216cf85d24=0x3e1133ac082716ddc3114bbefeed8b1731ea9cb1",
    "0xd3b42ec42218619ee6081eca2d81a2dd487216f5=0x3e111115a82df6190e36adf0d552880663a4dbf1",
    "0xf9896dce7de3e9229562544b5b9556c0807c1183=0x3e11226fe3d85142b734abce6e58918d5828d1b4"
  ].join(",");

  for (const project of ["beanstalk", "bean", "basin"]) {
    const source = YAML.parse(readFileSync(`src/subgraphs/${project}/manifests/pinto.yaml`, "utf8"));
    const prepared = configureManifest(source, release, project);
    for (const ds of prepared.dataSources) {
      assert.equal(ds.context.pintoUpgradeBlock.data, "69998926");
      assert.equal(ds.context.pintoPriceAddress.data, "0x38675f7ea2416f3214c4a83215d11ebdb0230838");
      assert.equal(ds.context.pintoStable2Address.data, "0xdea2f49b2db14c1bc30685529ff09251ef342397");
      assert.equal(ds.context.pintoBoredWells.data, expectedBoredWells);
    }
    if (project === "beanstalk") {
      const helper = prepared.dataSources.find((s) => s.name === "TractorHelpersAutoConvertRelease0");
      assert.equal(helper.source.address, "0xfcddc8ec247b966a7c10fee6ef11954524722f2f");
      assert.equal(helper.source.startBlock, 69649661);
      const settings = prepared.dataSources.find((s) => s.name === "PintoFeeSettings0");
      assert.equal(settings.source.address, "0x3910e6dbcda04671c72ed647a0844bb4af28b625");
      assert.equal(settings.source.startBlock, 69649320);
    }
  }
});
