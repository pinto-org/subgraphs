// Exchange 1.3.1 ONLY. The bridge build copies this over PintoRelease.ts.
// Grafting at 69,998,925 inherits the old Well templates with no context.
// Supply the same Base release settings as the new static sources from the
// first replayed block, independent of the order of the Version handler.
import { Address, BigInt, dataSource } from "@graphprotocol/graph-ts";

const UPGRADE_BLOCK = BigInt.fromI32(69998926);
const PRICE = Address.fromString("0x38675f7ea2416f3214c4a83215d11ebdb0230838");
const STABLE2 = Address.fromString("0xdea2f49b2db14c1bc30685529ff09251ef342397");

export function releaseAddress(key: string): Address | null {
  const context = dataSource.context();
  if (context.isSet(key)) return Address.fromBytes(context.getBytes(key));
  if (context.entries.length != 0 || dataSource.network() != "base") return null;
  if (key == "pintoPriceAddress") return PRICE;
  if (key == "pintoStable2Address") return STABLE2;
  return null;
}

export function releaseActive(block: BigInt): boolean {
  const context = dataSource.context();
  if (context.isSet("pintoUpgradeBlock")) return block.ge(context.getBigInt("pintoUpgradeBlock"));
  return context.entries.length == 0 && dataSource.network() == "base" && block.ge(UPGRADE_BLOCK);
}

export function releaseProxy(bored: Address): Address | null {
  const context = dataSource.context();
  if (!context.isSet("pintoBoredWells")) return null;
  const entries = context.getString("pintoBoredWells").split(",");
  for (let i = 0; i < entries.length; i++) {
    const pair = entries[i].split("=");
    if (pair.length == 2 && Address.fromString(pair[0]).equals(bored)) return Address.fromString(pair[1]);
  }
  return null;
}
