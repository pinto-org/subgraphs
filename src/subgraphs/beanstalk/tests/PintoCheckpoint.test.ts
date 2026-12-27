import { Address, BigDecimal, BigInt, Bytes, DataSourceContext, ethereum } from "@graphprotocol/graph-ts";
import {
  assert,
  clearStore,
  createMockedFunction,
  dataSourceMock,
  newMockEvent,
  test
} from "matchstick-as/assembly/index";
import {
  BEANSTALK,
  BEANSTALK_PRICE_2,
  BEAN_ERC20,
  PINTO_CBETH,
  PINTO_CBBTC,
  PINTO_USDC,
  PINTO_WSTETH
} from "../../../core/constants/raw/PintoBaseConstants";
import { mockBlock } from "../../../core/tests/event-mocking/Block";
import { ADDRESS_ZERO } from "../../../core/utils/Bytes";
import { FieldHourlySnapshot } from "../generated/schema";
import { Soil, WellOracle } from "../generated/Beanstalk-ABIs/PintoPI15";
import { loadSeason } from "../src/entities/Beanstalk";
import { loadField } from "../src/entities/Field";
import { takeFieldSnapshots } from "../src/entities/snapshots/Field";
import { handleInitVersion, verifySeasonHistory } from "../src/handlers/PintoReplay";
import { handleSunrise, handleWellOracle, handleSoil, handleIncentive } from "../src/handlers/SeasonHandler";
import { handleTemperatureChange } from "../src/handlers/FieldHandler";
import { handleBeanTransfer } from "../src/handlers/TokenHandler";
import { init } from "../src/utils/init/PintoInit";
import { createTemperatureChangeEvent } from "./event-mocking/Field";
import { Transfer } from "../generated/Beanstalk-ABIs/ERC20";
import { createSunriseEvent, createIncentivizationEvent } from "./event-mocking/Season";
import { mockSeasonStruct } from "./utils/Season";

// The fixture includes the Base receipt logs used by the Season and Field checks.
// It omits unrelated gauges, the Silo inventory and unused oracle reserve bytes.
function setLog(event: ethereum.Event, block: ethereum.Block, index: i32, address: Address = BEANSTALK): void {
  event.transaction.hash = Bytes.fromHexString("0xb4273889f50503b09e15625f9ee641adaed413c16e7c4e15cd30db3d3c2c4847");
  event.block = block;
  event.address = address;
  event.logIndex = BigInt.fromI32(index);
}

// Seed only the preceding close. Use the real handlers for the supply, price,
// incentive and Temperature logs. No value from Season 13974 is written directly.
function setup(): void {
  clearStore();
  const context = new DataSourceContext();
  context.setBigInt("pintoUpgradeBlock", BigInt.fromI32(69998926));
  context.setBytes("pintoPriceAddress", Address.fromString("0x38675f7ea2416f3214c4a83215d11ebdb0230838"));
  dataSourceMock.setNetworkAndContext("base", context);
  handleInitVersion(mockBlock(BigInt.fromI32(22622961)));
  init(mockBlock(BigInt.fromI32(22622962)));
  assert.fieldEquals("Version", "subgraph", "versionNumber", "1.13.4");

  const prior = loadSeason(BigInt.fromI32(13973));
  prior.beans = BigInt.fromString("10642681298306");
  prior.sunriseBlock = BigInt.fromI32(47805149);
  prior.createdAt = BigInt.fromI32(1782399645);
  prior.price = BigDecimal.fromString("0.029142");
  prior.save();
  const f = loadField(BEANSTALK);
  f.season = 13973;
  f.temperature = BigDecimal.fromString("3244.5");
  f.unharvestablePods = BigInt.fromString("43189584791166");
  f.harvestableIndex = BigInt.fromString("3155543269527");
  takeFieldSnapshots(f, mockBlock(prior.sunriseBlock, prior.createdAt));
  f.save();

  // Mock only the fields read by the handlers from archive calls at block 47808826.
  const p = new ethereum.Tuple();
  p.push(ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(29047)));
  p.push(ethereum.Value.fromUnsignedBigInt(BigInt.fromString("83891447768")));
  p.push(ethereum.Value.fromSignedBigInt(BigInt.fromString("-1285899828654")));
  p.push(ethereum.Value.fromTupleArray([]));
  createMockedFunction(
    BEANSTALK_PRICE_2,
    "price",
    "price():((uint256,uint256,int256,(address,address[2],uint256[2],uint256,uint256,uint256,uint256,int256,uint256,uint256)[]))"
  ).returns([ethereum.Value.fromTuple(p)]);
  mockSeasonStruct(BEANSTALK, false);
  createMockedFunction(
    BEANSTALK,
    "getBeanToMaxLpGpPerBdvRatioScaled",
    "getBeanToMaxLpGpPerBdvRatioScaled():(uint256)"
  ).returns([ethereum.Value.fromUnsignedBigInt(BigInt.fromString("50000000000000000000"))]);
  createMockedFunction(BEANSTALK, "harvestableIndex", "harvestableIndex(uint256):(uint256)")
    .withArgs([ethereum.Value.fromUnsignedBigInt(BigInt.zero())])
    .returns([ethereum.Value.fromUnsignedBigInt(f.harvestableIndex)]);
}

function replay(skip: i32 = -1): void {
  setup();
  const b = mockBlock(BigInt.fromI32(47808826), BigInt.fromI32(1782406999));
  const season = BigInt.fromI32(13974);
  const incentive = BigInt.fromI32(7316018);
  const sunrise = createSunriseEvent(13974, b);
  setLog(sunrise, b, 187);
  if (skip != 187) handleSunrise(sunrise);

  const wells = [PINTO_CBETH, PINTO_CBBTC, PINTO_USDC, PINTO_WSTETH];
  const deltas = ["0", "-449350813305", "-382602369098", "0"];
  for (let i = 0; i < wells.length; i++) {
    const e = changetype<WellOracle>(newMockEvent());
    setLog(e, b, 188 + i);
    e.parameters = [
      new ethereum.EventParam("season", ethereum.Value.fromUnsignedBigInt(season)),
      new ethereum.EventParam("well", ethereum.Value.fromAddress(wells[i])),
      new ethereum.EventParam("deltaB", ethereum.Value.fromSignedBigInt(BigInt.fromString(deltas[i]))),
      new ethereum.EventParam("cumulativeReserves", ethereum.Value.fromBytes(Bytes.empty()))
    ];
    handleWellOracle(e);
  }

  const temperature = createTemperatureChangeEvent(season, BigInt.fromI32(1027), 500000);
  setLog(temperature, b, 196);
  if (skip != 196) handleTemperatureChange(temperature);
  const soil = changetype<Soil>(newMockEvent());
  setLog(soil, b, 205);
  soil.parameters = [
    new ethereum.EventParam("season", ethereum.Value.fromUnsignedBigInt(season)),
    new ethereum.EventParam("soil", ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(177017689)))
  ];
  handleSoil(soil);
  const mint = changetype<Transfer>(newMockEvent());
  setLog(mint, b, 206, BEAN_ERC20);
  mint.parameters = [
    new ethereum.EventParam("from", ethereum.Value.fromAddress(ADDRESS_ZERO)),
    new ethereum.EventParam("to", ethereum.Value.fromAddress(BEANSTALK)),
    new ethereum.EventParam("value", ethereum.Value.fromUnsignedBigInt(incentive))
  ];
  if (skip != 206) handleBeanTransfer(mint);
  const reward = createIncentivizationEvent("0x12129a6298f1ce9670976cdfea6465bb4371407f", incentive);
  setLog(reward, b, 208);
  if (skip != 208) handleIncentive(reward);
  verifySeasonHistory(mockBlock(BigInt.fromI32(47808827)));
}

test("replay restores Season 13974 with supply, Temperature, market cap and opening Pod Rate", () => {
  replay();
  assert.fieldEquals("Season", "13973", "beans", "10642681298306");
  assert.fieldEquals("Season", "13974", "sunriseBlock", "47808826");
  assert.fieldEquals("Season", "13974", "beans", "10642688614324");
  assert.fieldEquals("Season", "13974", "incentiveBeans", "7316018");
  assert.fieldEquals("Season", "13974", "price", "0.029047");
  assert.fieldEquals("Season", "13974", "marketCap", "309138.176180269228");
  assert.fieldEquals("Season", "13974", "deltaB", "-831953182403");
  const field = FieldHourlySnapshot.load(BEANSTALK.toHexString() + "-13974")!;
  // SeasonMetrics (log 194) records Pod Rate with 18 decimals before the incentive mint.
  assert.assertTrue(field.podRate.toString().startsWith("4.058148842438841435"));
  assert.fieldEquals("FieldHourlySnapshot", field.id, "temperature", "3245");
  assert.fieldEquals("FieldHourlySnapshot", field.id, "deltaTemperature", "0.5");
});
test(
  "rejects missing Sunrise",
  () => {
    replay(187);
  },
  true
);
test(
  "rejects missing TemperatureChange",
  () => {
    replay(196);
  },
  true
);
test(
  "rejects missing mint",
  () => {
    replay(206);
  },
  true
);
test(
  "rejects missing incentive",
  () => {
    replay(208);
  },
  true
);
test(
  "rejects missing Season",
  () => {
    setup();
    verifySeasonHistory(mockBlock(BigInt.fromI32(47808827)));
  },
  true
);
test(
  "rejects the checkpoint on the Sunrise block before the logs have completed",
  () => {
    replay();
    verifySeasonHistory(mockBlock(BigInt.fromI32(47808826)));
  },
  true
);
test(
  "rejects the checkpoint on another network",
  () => {
    replay();
    dataSourceMock.setNetworkAndContext("arbitrum", new DataSourceContext());
    verifySeasonHistory(mockBlock(BigInt.fromI32(47808827)));
  },
  true
);
