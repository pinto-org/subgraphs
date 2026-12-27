import { dataSource, ethereum } from "@graphprotocol/graph-ts";
import { FieldHourlySnapshot, Season, Version } from "../../generated/schema";
import { handleInitVersion as initialize } from "../utils/constants/Version";

// This initializer is used only by the isolated Base replay manifest.
export function handleInitVersion(block: ethereum.Block): void {
  assert(dataSource.network() == "base" && block.number.toI32() == 22622961, "Unexpected replay start");
  initialize(block);
  const v = Version.load("subgraph")!;
  assert(v.chain == "base" && v.subgraphName == "pintostalk", "Expected Base Pintostalk");
  v.versionNumber = "1.13.4";
  v.save();
}

// Check the completed block before processing the next block. A missing
// Sunrise must stop the replay. Never manufacture a Season or offset supply.
export function verifySeasonHistory(block: ethereum.Block): void {
  assert(dataSource.network() == "base" && block.number.toI32() == 47808827, "Unexpected checkpoint");
  const v = Version.load("subgraph")!;
  assert(v.chain == "base" && v.subgraphName == "pintostalk" && v.versionNumber == "1.13.4", "Wrong replay");
  const previous = Season.load("13973");
  const current = Season.load("13974");
  assert(previous !== null && current !== null, "Missing Season 13973 or 13974");
  assert(current!.sunriseBlock.toI32() == 47808826, "Incorrect Sunrise");
  // PINTO.totalSupply() at Base blocks 47,808,825 and 47,808,826.
  assert(previous!.beans.toString() == "10642681298306", "Wrong supply before Sunrise");
  assert(current!.beans.toString() == "10642688614324" && current!.incentiveBeans.toString() == "7316018",
    "Missing or incorrect Sunrise mint");
  const key = "0xd1a0d188e861ed9d15773a2f3574a2e94134ba8f-";
  const prior = FieldHourlySnapshot.load(key + "13973");
  const field = FieldHourlySnapshot.load(key + "13974");
  assert(prior !== null && field !== null, "Missing Field history");
  // maxTemperature() returned 3244500000 and 3245000000 at the same blocks.
  assert(prior!.temperature.toString() == "3244.5" && field!.temperature.toString() == "3245" &&
    field!.deltaTemperature.toString() == "0.5", "Wrong Temperature history");
}
