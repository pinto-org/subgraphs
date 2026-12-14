import { Address, BigInt, ethereum } from "@graphprotocol/graph-ts";
import { afterEach, assert, beforeEach, clearStore, describe, newMockEvent, test } from "matchstick-as/assembly/index";
import { PintoFeeBurned } from "../generated/Basin-ABIs/PintoFeeWell";
import { PintoFeeBurnWellTotal, PintoFeeBurnHourlySnapshot, PintoFeeBurnDailySnapshot } from "../generated/schema";
import { handlePintoFeeBurned, handleSwap, handleShift } from "../src/handlers/WellHandler";
import { dayFromTimestamp, hourFromTimestamp } from "../../../core/utils/Dates";
import { BASIN_BLOCK, BEAN_ERC20, WETH } from "../../../core/constants/raw/BeanstalkEthConstants";
import { initL1Version } from "./entity-mocking/MockVersion";
import { mockL1TokenPrices } from "./entity-mocking/MockToken";
import { boreDefaultWell } from "./helpers/Aquifer";
import { mockAddLiquidity, mockSync } from "./helpers/Liquidity";
import { createSwapEvent, createShiftEvent } from "./helpers/Well";
import { WELL, SWAP_ACCOUNT, CURRENT_BLOCK_TIMESTAMP } from "./helpers/Constants";
import { loadWell } from "../src/entities/Well";

const INPUT = BigInt.fromString("1000000000");
const OUTPUT = BigInt.fromString("100000000000000000");
const FEE = BigInt.fromString("2500000");
const START = [BigInt.fromString("50000000000"), BigInt.fromString("20000000000000000000")];

function burn(
  amount: BigInt = FEE,
  address: Address = WELL,
  timestamp: BigInt = CURRENT_BLOCK_TIMESTAMP,
  logIndex: i32 = 100
): void {
  const e = changetype<PintoFeeBurned>(newMockEvent());
  e.address = address;
  e.block.number = BASIN_BLOCK;
  e.block.timestamp = timestamp;
  e.logIndex = BigInt.fromI32(logIndex);
  e.parameters = [new ethereum.EventParam("amount", ethereum.Value.fromUnsignedBigInt(amount))];
  handlePintoFeeBurned(e);
}

function swap(from: Address, to: Address, amountIn: BigInt, amountOut: BigInt): void {
  const event = createSwapEvent(WELL, SWAP_ACCOUNT, from, to, amountIn, amountOut);
  event.block.number = BASIN_BLOCK;
  handleSwap(event);
}

describe("Pinto fee reserves", () => {
  beforeEach(() => {
    initL1Version();
    mockL1TokenPrices();
    boreDefaultWell();
    mockAddLiquidity(START);
  });
  afterEach(() => clearStore());

  test("burn before gross-input Swap is counted exactly once", () => {
    const supply = loadWell(WELL).lpTokenSupply;
    burn();
    assert.entityCount("Trade", 1); // the initial add only
    swap(BEAN_ERC20, WETH, INPUT, OUTPUT);
    assert.bigIntEquals(loadWell(WELL).reserves[0], START[0].plus(INPUT).minus(FEE));
    assert.bigIntEquals(loadWell(WELL).reserves[1], START[1].minus(OUTPUT));
    assert.bigIntEquals(loadWell(WELL).lpTokenSupply, supply);
    assert.entityCount("Trade", 2);
    assert.entityCount("PintoFeeBurnRecord", 1);
  });

  test("burn after Swap updates reserves without a second trade or extra volume", () => {
    swap(WETH, BEAN_ERC20, OUTPUT, INPUT);
    const volume = loadWell(WELL).cumulativeTradeVolumeUSD;
    burn();
    assert.bigIntEquals(loadWell(WELL).reserves[0], START[0].minus(INPUT).minus(FEE));
    assert.bigIntEquals(loadWell(WELL).reserves[1], START[1].plus(OUTPUT));
    assert.assertTrue(loadWell(WELL).cumulativeTradeVolumeUSD.equals(volume));
    assert.entityCount("Trade", 2);
  });

  test("Shift final reserves do not double debit a preceding burn", () => {
    burn();
    const finalReserves = [START[0].plus(INPUT).minus(FEE), START[1].minus(OUTPUT)];
    const event = createShiftEvent(WELL, SWAP_ACCOUNT, finalReserves, WETH, OUTPUT);
    event.block.number = BASIN_BLOCK;
    handleShift(event);
    assert.bigIntEquals(loadWell(WELL).reserves[0], finalReserves[0]);
    assert.bigIntEquals(loadWell(WELL).reserves[1], finalReserves[1]);
    assert.entityCount("Trade", 2);
  });

  test("Sync final reserves do not double debit a preceding burn", () => {
    burn();
    const finalReserves = [START[0].plus(INPUT).minus(FEE), START[1]];
    mockSync(finalReserves);
    assert.bigIntEquals(loadWell(WELL).reserves[0], finalReserves[0]);
    assert.bigIntEquals(loadWell(WELL).reserves[1], finalReserves[1]);
  });

  test("a fee greater than the previous reserve can precede a large gross input", () => {
    const largeFee = START[0].plus(FEE);
    burn(largeFee);
    swap(BEAN_ERC20, WETH, largeFee.times(BigInt.fromI32(1000)), OUTPUT);
    assert.bigIntEquals(loadWell(WELL).reserves[0], START[0].plus(largeFee.times(BigInt.fromI32(999))));
  });

  test("an arbitrary Well cannot emit the fee event into canonical accounting", () => {
    burn(FEE, Address.fromString("0x1111111111111111111111111111111111111111"));
    assert.entityCount("PintoFeeBurnRecord", 0);
    assert.entityCount("PintoFeeBurnWellTotal", 0);
    assert.entityCount("PintoFeeBurnHourlySnapshot", 0);
    assert.entityCount("PintoFeeBurnDailySnapshot", 0);
    assert.bigIntEquals(loadWell(WELL).reserves[0], START[0]);
  });

  test("fee burns accumulate per-Well totals and hourly/daily snapshots across buckets", () => {
    const t0 = BigInt.fromI32(1797206400); // exact UTC midnight
    const t1 = t0.plus(BigInt.fromI32(600)); // same hour + day
    const t2 = t0.plus(BigInt.fromI32(3600)); // next hour, same day
    const t3 = t0.plus(BigInt.fromI32(86400)); // next day

    const f1 = BigInt.fromString("1000000");
    const f2 = BigInt.fromString("2500000");
    const f3 = BigInt.fromString("4000000");
    const f4 = BigInt.fromString("5000000");

    burn(f1, WELL, t0, 101);
    burn(f2, WELL, t1, 102);
    burn(f3, WELL, t2, 103);
    burn(f4, WELL, t3, 104);

    assert.entityCount("PintoFeeBurnRecord", 4);
    assert.entityCount("PintoFeeBurnWellTotal", 1);
    assert.entityCount("PintoFeeBurnHourlySnapshot", 3);
    assert.entityCount("PintoFeeBurnDailySnapshot", 2);

    const total = PintoFeeBurnWellTotal.load(WELL)!;
    assert.bigIntEquals(total.cumulativeBurned, f1.plus(f2).plus(f3).plus(f4));
    assert.i32Equals(total.burnCount, 4);

    const h0 = PintoFeeBurnHourlySnapshot.load(WELL.toHexString() + "-" + hourFromTimestamp(t0).toString())!;
    assert.bigIntEquals(h0.deltaBurned, f1.plus(f2));
    assert.bigIntEquals(h0.cumulativeBurned, f1.plus(f2));
    assert.i32Equals(h0.burnCount, 2);

    const h1 = PintoFeeBurnHourlySnapshot.load(WELL.toHexString() + "-" + hourFromTimestamp(t2).toString())!;
    assert.bigIntEquals(h1.deltaBurned, f3);
    assert.bigIntEquals(h1.cumulativeBurned, f1.plus(f2).plus(f3));
    assert.i32Equals(h1.burnCount, 1);

    const d0 = PintoFeeBurnDailySnapshot.load(WELL.toHexString() + "-" + dayFromTimestamp(t0).toString())!;
    assert.bigIntEquals(d0.deltaBurned, f1.plus(f2).plus(f3));
    assert.bigIntEquals(d0.cumulativeBurned, f1.plus(f2).plus(f3));
    assert.i32Equals(d0.burnCount, 3);

    const d1 = PintoFeeBurnDailySnapshot.load(WELL.toHexString() + "-" + dayFromTimestamp(t3).toString())!;
    assert.bigIntEquals(d1.deltaBurned, f4);
    assert.bigIntEquals(d1.cumulativeBurned, f1.plus(f2).plus(f3).plus(f4));
    assert.i32Equals(d1.burnCount, 1);
  });
});
