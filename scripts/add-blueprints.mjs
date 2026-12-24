import assert from "node:assert/strict";

// Base transaction 0xdf9864c812293a967230d3d028852c90c27790adea49e802008f3c9ee5338a79
// enabled nine Tractor Pipe policies across these seven contracts. Each Blueprint
// requires an active order, so start with the block that enabled the policies.
export const BLUEPRINT_START_BLOCK = 74696501;
export const BLUEPRINTS = Object.freeze({
  ConvertUpBlueprint: "0xfb90d736384f4f8cbcd50a272289d530664a6af7",
  SowBlueprint: "0x0d5ce2b3bc4518a3bb1d87bf082ea2e9cb836b99",
  SowBlueprintReferral: "0x7ce3e74bf8dd4e6ca363ff9dc12318d841be5ad1",
  SowRedemptionBlueprint: "0xe82c3291be858fbe623a76e273d675b9ae049bbb",
  SowTimestampBlueprint: "0x81da894078cd9b0b2605872341ba78f1271b034a",
  SowRedemptionTimestampBlueprint: "0x87ffa775c6c68c452ca6c8baabb381760f0e0845",
  MowPlantHarvestBlueprint: "0x35ac5018678a4b385c7789dfbe1fdfbda300d293"
});

// BlueprintBase and TractorHelpers share the same OperatorReward event ABI.
// Append sources to preserve the earlier orders and the inherited source order.
export function addBlueprints(manifest) {
  const sources = manifest.dataSources;
  const template = sources.find((s) => s.name === "TractorHelpersConvertUpV0");
  assert.ok(sources.every((s) => s.network === "base") && template, "Expected Base Pintostalk manifest");
  assert.ok(!manifest.graft || manifest.graft.block < BLUEPRINT_START_BLOCK, "Late graft would skip rewards");
  assert.equal(template.source.abi, "TractorHelpers");
  assert.equal(template.source.endBlock, undefined);
  assert.deepEqual(
    template.mapping.eventHandlers,
    [
      { event: "OperatorReward(uint8,indexed address,indexed address,address,int256)", handler: "handleOperatorReward" }
    ],
    "Unexpected OperatorReward signature"
  );
  const addresses = new Set(sources.map((s) => s.source.address?.toLowerCase()));
  const additions = Object.entries(BLUEPRINTS).map(([name, address]) => {
    assert.match(address, /^0x[0-9a-f]{40}$/);
    assert.ok(!addresses.has(address) && !sources.some((s) => s.name === name), "Duplicate blueprint " + name);
    addresses.add(address);
    const ds = structuredClone(template);
    ds.name = name;
    ds.source.address = address;
    ds.source.startBlock = BLUEPRINT_START_BLOCK;
    return ds;
  });
  sources.push(...additions);
  return manifest;
}
