import { Address, BigInt, ethereum, store } from "@graphprotocol/graph-ts";
import { BEAN_ERC20 } from "../../../../core/constants/raw/PintoBaseConstants";
import { loadFarmer } from "./Beanstalk";
import { ZERO_BI } from "../../../../core/utils/Decimals";
import { Tractor, TractorReward } from "../../generated/schema";

export function loadTractor(): Tractor {
  let tractor = Tractor.load("tractor");
  if (tractor == null) {
    tractor = new Tractor("tractor");
    tractor.totalExecutions = 0;
    tractor.totalPosBeanTips = ZERO_BI;
    tractor.totalNegBeanTips = ZERO_BI;
    tractor.save();
  }
  return tractor as Tractor;
}

export function loadTractorReward(account: Address, rewardType: i32, rewardToken: Address): TractorReward {
  // Some previous WASM builds rendered the i32 enum as non-decimal text.
  // Keep the ERC20 and ERC1155 keys stable across compilers and grafts.
  const typeId = rewardType == 0 ? "0" : rewardType == 1 ? "1" : BigInt.fromI32(rewardType).toString();
  const id = account.toHexString() + "-" + typeId + "-" + rewardToken.toHexString();
  let tractorReward = TractorReward.load(id);
  if (tractorReward == null) {
    tractorReward = new TractorReward(id);
    tractorReward.farmer = account;
    tractorReward.rewardType = rewardType;
    tractorReward.rewardToken = rewardToken;
    tractorReward.publisherExecutions = 0;
    tractorReward.publisherPosAmount = ZERO_BI;
    tractorReward.publisherNegAmount = ZERO_BI;
    tractorReward.operatorExecutions = 0;
    tractorReward.operatorPosAmount = ZERO_BI;
    tractorReward.operatorNegAmount = ZERO_BI;
    tractorReward.save();
  }
  return tractorReward as TractorReward;
}

// One-time reconciliation of inherited 1.13.1 records at the Base graft.
// Only the malformed row gets removed. Tractor totals and snapshots already
// include these rewards. A missing Farmer is created at the repair block.
export function repairPintoReward(account: Address, block: ethereum.Block): void {
  const suffix = BEAN_ERC20.toHexString();
  const legacyId = account.toHexString() + "-<\u0014-" + suffix;
  const legacy = TractorReward.load(legacyId);
  if (legacy == null) {
    assert(TractorReward.load(account.toHexString() + "-0-" + suffix) !== null, "Missing inherited Tractor reward");
  } else {
    assert(
      legacy.rewardType == 0 && legacy.rewardToken.equals(BEAN_ERC20) && legacy.farmer.equals(account),
      "Unexpected inherited Tractor reward"
    );
    const row = loadTractorReward(account, 0, BEAN_ERC20);
    assert(
      row.rewardType == 0 && row.rewardToken.equals(BEAN_ERC20) && row.farmer.equals(account),
      "Unexpected canonical Tractor reward"
    );
    row.publisherExecutions += legacy.publisherExecutions;
    row.operatorExecutions += legacy.operatorExecutions;
    row.publisherPosAmount = row.publisherPosAmount.plus(legacy.publisherPosAmount);
    row.publisherNegAmount = row.publisherNegAmount.plus(legacy.publisherNegAmount);
    row.operatorPosAmount = row.operatorPosAmount.plus(legacy.operatorPosAmount);
    row.operatorNegAmount = row.operatorNegAmount.plus(legacy.operatorNegAmount);
    row.save();
    store.remove("TractorReward", legacyId);
  }
  loadFarmer(account, block);
}
