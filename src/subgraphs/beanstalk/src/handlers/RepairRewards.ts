import { Address, dataSource, ethereum } from "@graphprotocol/graph-ts";
import { Version } from "../../generated/schema";
import { repairPintoReward } from "../entities/Tractor";

// The source is restricted to the first block after the 1.13.1 checkpoint.
// Of 65 rows, 12 used a malformed type segment and 15 farmers were missing.
// Their union is 18 accounts. The other 46 accounts need no writes.
export function repairRewards(block: ethereum.Block): void {
  assert(dataSource.network() == "base" && block.number.toI32() == 74696501, "Unexpected repair block");
  const version = Version.load("subgraph");
  assert(version !== null && version!.chain == "base" && version!.subgraphName == "pintostalk", "Expected Pintostalk");
  assert(version!.versionNumber == "1.13.1", "Unexpected Pintostalk checkpoint");
  const accounts = [
    "0x2f1d7c6b2efbd335981bb8ae9f05ea30ad93092d",
    "0x3c43674dfa916d791614827a50353fe65227b7f3",
    "0x44815c3e2b65e39709e3c9f8540b78874a3b0c3f",
    "0x52cdd9e52c1daa1e25b693c24b48996b7c284bc1",
    "0x56252722978228d34bff32b33a81d46c8ec4e97c",
    "0x59dfec49b7291c64c8bda09635666fd2628cd7d4",
    "0x5fa91319e131bd39de83d31f6679d096801af24c",
    "0x78306b8d45856d0bec9a14924cc7b5ea80fb49d8",
    "0x973f09c1759cb4df65a267f1a9b683ffeb94d75a",
    "0x9c695f16975b57f730727f30f399d110cfc71f10",
    "0xab37beadc3142ecab27fc597c995fef4f7bc1b75",
    "0xbc70dbba6f62d7bef0a058d13302aede6ad4cf65",
    "0xbeef00004af22dec89638e82e42995c07b0e29be",
    "0xbeef000403479e601d887bcca6df462055cc3582",
    "0xbeef000560a477b342bee1ffca6a2d28ec9edc59",
    "0xbeef000655904bcf9a783da439d85c004bedc6f0",
    "0xbeef00069349cee8aee3d97095bd6a0d4b2a9c04",
    "0xca11bde05977b3631167028862be2a173976ca11"
  ];
  for (let i = 0; i < accounts.length; i++) {
    repairPintoReward(Address.fromString(accounts[i]), block);
  }
  version!.versionNumber = "1.13.2";
  version!.save();
}
