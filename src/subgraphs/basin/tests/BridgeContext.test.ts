import { Address, BigInt, DataSourceContext } from "@graphprotocol/graph-ts";
import { dataSourceMock, test } from "matchstick-as/assembly/index";
import { releaseActive, releaseAddress, releaseProxy } from "../../../../scripts/base-74696501/bridge-context";

const previous = BigInt.fromI32(69998925);
const activation = BigInt.fromI32(69998926);
const price = Address.fromString("0x38675f7ea2416f3214c4a83215d11ebdb0230838");
const stable2 = Address.fromString("0xdea2f49b2db14c1bc30685529ff09251ef342397");

test("contextless Base bridge has Stable2 and Price on the first block without a Version row", () => {
  dataSourceMock.setNetwork("base");
  assert(!releaseActive(previous));
  assert(releaseActive(activation));
  assert(releaseActive(BigInt.fromI32(74696501)));
  assert(releaseAddress("pintoPriceAddress")!.equals(price));
  assert(releaseAddress("pintoStable2Address")!.equals(stable2));
  assert(releaseAddress("unknown") === null);
  assert(releaseProxy(price) === null);
  dataSourceMock.resetValues();
});

test("the bridge never overrides explicit contexts or enables another chain", () => {
  dataSourceMock.setNetwork("arbitrum-one");
  assert(!releaseActive(activation));
  assert(releaseAddress("pintoStable2Address") === null);
  assert(releaseAddress("pintoPriceAddress") === null);
  const context = new DataSourceContext();
  context.setBigInt("pintoUpgradeBlock", BigInt.fromI32(74696501));
  context.setBytes("pintoPriceAddress", Address.zero());
  dataSourceMock.setNetworkAndContext("base", context);
  assert(!releaseActive(activation));
  assert(releaseActive(BigInt.fromI32(74696501)));
  assert(releaseAddress("pintoPriceAddress")!.equals(Address.zero()));
  assert(releaseAddress("pintoStable2Address") === null);
  dataSourceMock.resetValues();
});
