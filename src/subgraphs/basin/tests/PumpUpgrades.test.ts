import { Address, BigInt, Bytes, DataSourceContext, ethereum } from "@graphprotocol/graph-ts";
import { assert as check, clearStore, createMockedFunction, dataSourceMock, test } from "matchstick-as/assembly/index";
import * as Base from "../../../core/constants/raw/PintoBaseConstants";
import { Well, WellUpgradeHistory } from "../generated/schema";
import { handleBoreWell } from "../src/handlers/AquiferTemplateHandler";
import { pumpUpgradeProxy } from "../src/utils/UpgradeableMapping";
import { loadOrCreateWell } from "../src/entities/Well";
import { createBoreWellEvent } from "./helpers/Aquifer";
import { IMPLEMENTATION } from "./helpers/Constants";

// Base receipt order. Use distinct fixture bytes to detect an end-of-block
// overwrite, including both configurations of the same USDC proxy.
const tx = Bytes.fromHexString("0xdf9864c812293a967230d3d028852c90c27790adea49e802008f3c9ee5338a79");
const height = BigInt.fromI32(74696501);
const clones = [
  "0xcce5e2be5a9cabe720c74f9109882efd53b9aa9c",
  "0x613865ad9d67d284a0985a5b7d7574058458e558",
  "0x708cc27c9ea9f9bad6d9b43261d27730d4904b68",
  "0x06755615792fb9a6dff4196012302bb2bccd1263"
];
const proxies = [Base.PINTO_USDC, Base.PINTO_CBETH, Base.PINTO_CBBTC, Base.PINTO_USDC];
const pairs = [Base.USDC, Base.CBETH, Base.CBBTC, Base.USDC];
const newPump = Address.fromString("0x17a6ae8b6c25be3f3b602806e9b4b462a411ddb9");
const originalPump = Address.fromString("0xba51aaaa66dab6c236b356ad713f759c206dcb93");
const stable = Address.fromString("0xdea2f49b2db14c1bc30685529ff09251ef342397");

function component(target: Address, data: Bytes): ethereum.Tuple {
  const tuple = new ethereum.Tuple();
  tuple.push(ethereum.Value.fromAddress(target));
  tuple.push(ethereum.Value.fromBytes(data));
  return tuple;
}

function upgradeContext(): DataSourceContext {
  const context = new DataSourceContext();
  const mappings: string[] = [];
  for (let i = 0; i < clones.length; i++) mappings.push(clones[i] + "=" + proxies[i].toHexString());
  context.setString("pintoPumpBoredWells", mappings.join(","));
  context.setBytes("pintoPumpUpgradeTx", tx);
  context.setBigInt("pintoPumpUpgradeBlock", height);
  return context;
}

test("only the configured Base receipt can update a proxy from a BoreWell event", () => {
  const context = upgradeContext();
  const event = createBoreWellEvent(
    Base.AQUIFER,
    Address.fromString(clones[0]),
    [Base.BEAN_ERC20, Base.USDC],
    component(stable, Bytes.empty()),
    [],
    IMPLEMENTATION,
    Bytes.empty()
  );
  event.transaction.hash = tx;
  event.block.number = height;
  dataSourceMock.setNetwork("base");
  assert(pumpUpgradeProxy(event) === null);
  dataSourceMock.setNetworkAndContext("arbitrum-one", context);
  assert(pumpUpgradeProxy(event) === null);
  dataSourceMock.setNetworkAndContext("base", context);
  assert(pumpUpgradeProxy(event)!.equals(Base.PINTO_USDC));
  event.block.number = BigInt.fromI32(74696500);
  assert(pumpUpgradeProxy(event) === null);
  event.block.number = height;
  event.transaction.hash = Bytes.fromI32(100);
  assert(pumpUpgradeProxy(event) === null);
  event.transaction.hash = tx;
  event.address = IMPLEMENTATION;
  assert(pumpUpgradeProxy(event) === null);
  event.address = Base.AQUIFER;
  event.parameters[0] = new ethereum.EventParam("well", ethereum.Value.fromAddress(IMPLEMENTATION));
  assert(pumpUpgradeProxy(event) === null);
  dataSourceMock.resetValues();
});

test("four atomic pump upgrades preserve three proxies and both USDC history entries", () => {
  dataSourceMock.setNetworkAndContext("base", upgradeContext());
  for (let i = 0; i < clones.length; i++) {
    const proxy = proxies[i];
    const tokens = [Base.BEAN_ERC20, pairs[i]];
    const pump = proxy.equals(Base.PINTO_USDC) ? newPump : originalPump;
    const fn = proxy.equals(Base.PINTO_USDC) ? stable : Base.WELL_CP2;
    const data = Bytes.fromI32(i + 1);
    const event = createBoreWellEvent(
      Base.AQUIFER,
      Address.fromString(clones[i]),
      tokens,
      component(fn, Bytes.empty()),
      [component(pump, data)],
      IMPLEMENTATION,
      Bytes.empty()
    );
    event.block.number = height;
    event.transaction.hash = tx;
    event.logIndex = BigInt.fromI32(i);
    if (i < 3) {
      createMockedFunction(proxy, "name", "name():(string)").withArgs([]).reverts();
      createMockedFunction(proxy, "symbol", "symbol():(string)").withArgs([]).reverts();
      const pre = loadOrCreateWell(proxy, tokens, event.block);
      pre.tokens = [Base.BEAN_ERC20 as Bytes, pairs[i] as Bytes];
      pre.tokenOrder = pre.tokens;
      pre.isBeanstalk = true;
      pre.lpTokenSupply = BigInt.fromI32(200);
      pre.reserves = [BigInt.fromI32(37), BigInt.fromI32(71)];
      pre.save();
    }

    handleBoreWell(event);
    const well = Well.load(proxy)!;
    assert(well.isBeanstalk && well.reserves[0].toI32() == 37 && well.reserves[1].toI32() == 71);
    assert(well.lpTokenSupply.toI32() == 200);
    assert(well.boredWell.equals(event.params.well) && well.implementation.equals(IMPLEMENTATION));
    assert(well.pumps[0].equals(pump) && well.pumpData[0].equals(data) && well.wellFunction.equals(fn));
    assert(Well.load(event.params.well) === null);
  }
  const usdc = Base.PINTO_USDC.toHexString();
  const first = WellUpgradeHistory.load(usdc + "-0")!;
  const last = WellUpgradeHistory.load(usdc + "-1")!;
  assert(first.boredWell.toHexString() == clones[0] && first.pumpData[0].equals(Bytes.fromI32(1)));
  assert(last.boredWell.toHexString() == clones[3] && last.pumpData[0].equals(Bytes.fromI32(4)));
  assert(first.effectiveBlock.equals(height) && last.effectiveBlock.equals(height));
  check.entityCount("WellUpgradeHistory", 4);
  check.entityCount("Well", 3);
  check.entityCount("Trade", 0);
  check.dataSourceCount("Well", 0);
  clearStore();
  dataSourceMock.resetValues();
});
