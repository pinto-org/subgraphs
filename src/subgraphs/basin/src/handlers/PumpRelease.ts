import { dataSource, ethereum } from "@graphprotocol/graph-ts";
import { Version } from "../../generated/schema";

export function handlePumpRelease(block: ethereum.Block): void {
  assert(dataSource.network() == "base" && block.number.toI32() == 74696501, "Unexpected release block");
  const row = Version.load("subgraph");
  assert(row !== null && row!.chain == "base" && row!.subgraphName == "exchange", "Expected Exchange");
  const from = dataSource.context().getString("expectedVersion");
  assert(row!.versionNumber == from, "Unexpected Exchange checkpoint");
  assert(from == "1.3.0" || from == "1.4.1", "Unsupported Exchange version");
  row!.versionNumber = from == "1.3.0" ? "1.3.1" : "1.4.2";
  row!.save();
}
