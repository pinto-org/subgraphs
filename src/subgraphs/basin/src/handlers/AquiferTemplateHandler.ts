import { Bytes, dataSource } from "@graphprotocol/graph-ts";
import { BoreWell } from "../../generated/Basin-ABIs/Aquifer";
import { Well } from "../../generated/templates";
import { Well as WellEntity } from "../../generated/schema";
import { loadOrCreateToken } from "../entities/Token";
import { getActualWell, pumpUpgradeProxy } from "../utils/UpgradeableMapping";
import {
  loadOrCreateAquifer,
  loadOrCreateImplementation,
  loadOrCreatePump,
  loadOrCreateWellFunction
} from "../entities/WellComponents";
import { createWellUpgradeHistoryEntry, loadOrCreateWell } from "../entities/Well";
import { getWhitelistedWells } from "../../../../core/constants/RuntimeConstants";
import { v } from "../utils/constants/Version";
import { loadBeanstalk } from "../entities/Beanstalk";
import { takeWellSnapshots } from "../entities/snapshots/Well";
import { releaseProxy } from "../../../../core/constants/PintoRelease";

export function handleBoreWell(event: BoreWell): void {
  const proxy = pumpUpgradeProxy(event);
  if (proxy !== null) {
    // The original proxy template continues indexing Sync and trades. Read
    // each BoreWell payload in log order: an end-of-block call would return
    // only the second of the two USDC configurations.
    const existing = WellEntity.load(proxy);
    if (existing === null) throw new Error("Pump upgrade requires the existing proxy");
    const tokens = event.params.tokens;
    const currentTokens = existing.tokens;
    assert(currentTokens.length == tokens.length, "Pump upgrade changed token count");
    for (let i = 0; i < tokens.length; i++) {
      assert(currentTokens[i].equals(tokens[i]), "Pump upgrade changed token order");
    }
    setComponents(existing, event);
    existing.save();
    createWellUpgradeHistoryEntry(existing, event.block);
    return;
  }
  // Release implementations may be bored well before the proxy upgrade. Do not
  // create phantom pools or switch the proxy's pricing before its upgrade event.
  if (releaseProxy(event.params.well) !== null) return;
  // Accounts for well proxies here
  const actualAddress = getActualWell(event.params.well);
  Well.createWithContext(actualAddress, dataSource.context());

  let well = loadOrCreateWell(actualAddress, event.params.tokens, event.block);
  setComponents(well, event);

  const tokens: Bytes[] = [];
  for (let i = 0; i < event.params.tokens.length; i++) {
    tokens.push(loadOrCreateToken(event.params.tokens[i]).id);
  }
  well.tokens = tokens;
  well.tokenOrder = tokens;

  // Add to Beanstalk entity if this is a beanstalk well
  if (getWhitelistedWells(v()).includes(actualAddress)) {
    const beanstalk = loadBeanstalk();
    const beanstalkWells = beanstalk.wells;
    if (!beanstalkWells.includes(well.id)) {
      beanstalkWells.push(well.id);
      beanstalk.wells = beanstalkWells;
      beanstalk.save();
      well.isBeanstalk = true;
    }
  }

  takeWellSnapshots(well, event.block);
  well.save();

  // Add to well history
  createWellUpgradeHistoryEntry(well, event.block);
}

function setComponents(well: WellEntity, event: BoreWell): void {
  well.boredWell = event.params.well;
  loadOrCreateAquifer(event.address);
  well.aquifer = event.address;
  loadOrCreateImplementation(event.params.implementation);
  well.implementation = event.params.implementation;

  const targets: Bytes[] = [];
  const data: Bytes[] = [];
  const pumps = event.params.pumps;
  for (let i = 0; i < pumps.length; i++) {
    loadOrCreatePump(pumps[i]);
    targets.push(pumps[i].target);
    data.push(pumps[i].data);
  }
  well.pumps = targets;
  well.pumpData = data;
  loadOrCreateWellFunction(event.params.wellFunction.target);
  well.wellFunction = event.params.wellFunction.target;
  well.wellFunctionData = event.params.wellFunction.data;
}
