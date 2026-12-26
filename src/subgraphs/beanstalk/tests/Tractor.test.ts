import { afterEach, beforeEach, assert, clearStore, describe, test, log } from "matchstick-as/assembly/index";
import { Bytes, BigInt, ethereum, Address, store } from "@graphprotocol/graph-ts";
import { Farmer, TractorReward } from "../generated/schema";
import { loadTractorReward, repairPintoReward } from "../src/entities/Tractor";
import { mockBlock } from "../../../core/tests/event-mocking/Block";
import { initPintoVersion } from "./entity-mocking/MockVersion";
import { v } from "../src/utils/constants/Version";
import { getProtocolToken } from "../../../core/constants/RuntimeConstants";
import { BI_MAX, ZERO_BI } from "../../../core/utils/Decimals";
import { createOperatorRewardEvent, createTractorEvent } from "./event-mocking/Tractor";
import { handleOperatorReward, handleTractor } from "../src/handlers/TractorHandler";

const ADDR1 = Address.fromString("0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266");
const ADDR2 = Address.fromString("0x70997970c51812dc3a010c7d01b50e0d17dc79c8");

const executeTractor = (
  publisher: Address,
  operator: Address,
  reward: BigInt = ZERO_BI,
  token: Address | null = null
): void => {
  if (token === null) {
    token = getProtocolToken(v(), BI_MAX);
  }
  const tractorEvent = createTractorEvent(operator, publisher, Bytes.fromI32(5));
  const rewardEvent = createOperatorRewardEvent(0, publisher, operator, token, reward);
  handleOperatorReward(rewardEvent);
  handleTractor(tractorEvent);
};

describe("Tractor", () => {
  beforeEach(() => {
    initPintoVersion();
  });
  afterEach(() => {
    clearStore();
  });

  test("Tractor execution counter", () => {
    executeTractor(ADDR1, ADDR2);
    executeTractor(ADDR2, ADDR1);
    executeTractor(ADDR2, ADDR1);

    assert.fieldEquals(
      "TractorReward",
      `${ADDR1.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "publisherExecutions",
      "1"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR1.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "operatorExecutions",
      "2"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR2.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "publisherExecutions",
      "2"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR2.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "operatorExecutions",
      "1"
    );
    assert.fieldEquals("Tractor", "tractor", "totalExecutions", "3");
  });

  test("Tracks paid/received rewards", () => {
    executeTractor(ADDR1, ADDR2, BigInt.fromString("5000"));
    executeTractor(ADDR1, ADDR2, BigInt.fromString("8000"));
    executeTractor(ADDR1, ADDR2, BigInt.fromString("-2000"));

    assert.fieldEquals(
      "TractorReward",
      `${ADDR1.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "publisherPosAmount",
      "13000"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR1.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "publisherNegAmount",
      "2000"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR2.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "operatorPosAmount",
      "13000"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR2.toHexString()}-0-${getProtocolToken(v(), BI_MAX).toHexString()}`,
      "operatorNegAmount",
      "2000"
    );
    assert.fieldEquals("Tractor", "tractor", "totalPosBeanTips", "13000");
    assert.fieldEquals("Tractor", "tractor", "totalNegBeanTips", "2000");
  });

  test("a new Blueprint reward resolves both Farmers and preserves existing Farmer properties", () => {
    const token = getProtocolToken(v(), BI_MAX);
    const reward = createOperatorRewardEvent(0, ADDR1, ADDR2, token, BigInt.fromI32(-1000));
    reward.address = Address.fromString("0xfb90d736384f4f8cbcd50a272289d530664a6af7");
    reward.block.number = BigInt.fromI32(74696501);
    handleOperatorReward(reward);
    assert.fieldEquals("Farmer", ADDR1.toHexString(), "creationBlock", "74696501");
    assert.fieldEquals("Farmer", ADDR2.toHexString(), "creationBlock", "74696501");
    const farmer = Farmer.load(ADDR1)!;
    farmer.refereeCount = 3;
    farmer.save();
    reward.block.number = BigInt.fromI32(74696502);
    reward.logIndex = BigInt.fromI32(2);
    handleOperatorReward(reward);
    assert.fieldEquals("Farmer", ADDR1.toHexString(), "creationBlock", "74696501");
    assert.fieldEquals("Farmer", ADDR1.toHexString(), "refereeCount", "3");
    assert.fieldEquals(
      "TractorReward",
      ADDR1.toHexString() + "-0-" + token.toHexString(),
      "publisherNegAmount",
      "2000"
    );
    assert.fieldEquals("TractorReward", ADDR2.toHexString() + "-0-" + token.toHexString(), "operatorNegAmount", "2000");
    assert.fieldEquals("Tractor", "tractor", "totalExecutions", "0");
  });

  test("a publisher receiving their own tip keeps both roles on a single reward row", () => {
    executeTractor(ADDR1, ADDR1, BigInt.fromI32(100));
    executeTractor(ADDR1, ADDR1, BigInt.fromI32(-25));
    executeTractor(ADDR1, ADDR1, ZERO_BI);
    const id = ADDR1.toHexString() + "-0-" + getProtocolToken(v(), BI_MAX).toHexString();
    assert.entityCount("Farmer", 1);
    assert.entityCount("TractorReward", 1);
    assert.fieldEquals("TractorReward", id, "publisherExecutions", "3");
    assert.fieldEquals("TractorReward", id, "operatorExecutions", "3");
    assert.fieldEquals("TractorReward", id, "publisherNegAmount", "25");
    assert.fieldEquals("TractorReward", id, "operatorPosAmount", "100");
    assert.fieldEquals("Tractor", "tractor", "totalPosBeanTips", "100");
    assert.fieldEquals("Tractor", "tractor", "totalNegBeanTips", "25");
  });

  test("a legacy-only operator retains rewards and later tips use the same canonical row", () => {
    const token = getProtocolToken(v(), BI_MAX);
    const id = ADDR2.toHexString() + "-0-" + token.toHexString();
    const legacyId = ADDR2.toHexString() + "-<\u0014-" + token.toHexString();
    const old = loadTractorReward(ADDR2, 0, token);
    old.id = legacyId;
    old.operatorExecutions = 54;
    old.operatorPosAmount = BigInt.fromI32(366430212);
    old.save();
    store.remove("TractorReward", id);
    repairPintoReward(ADDR2, mockBlock(BigInt.fromI32(74696501)));
    assert.entityCount("TractorReward", 1);
    assert.fieldEquals("TractorReward", id, "operatorPosAmount", "366430212");
    executeTractor(ADDR1, ADDR2, BigInt.fromI32(6000000));
    assert.notInStore("TractorReward", legacyId);
    assert.entityCount("TractorReward", 2);
    assert.fieldEquals("TractorReward", id, "operatorExecutions", "55");
    assert.fieldEquals("TractorReward", id, "operatorPosAmount", "372430212");
    assert.stringEquals(loadTractorReward(ADDR2, 1, token).id, ADDR2.toHexString() + "-1-" + token.toHexString());
  });

  test("graft restores missing Farmer and merges a split reward exactly once", () => {
    const token = getProtocolToken(v(), BI_MAX);
    const id = ADDR1.toHexString() + "-0-" + token.toHexString();
    const malformedId = ADDR1.toHexString() + "-<\u0014-" + token.toHexString();
    const row = loadTractorReward(ADDR1, 0, token);
    row.publisherExecutions = 1;
    row.publisherPosAmount = BigInt.fromI32(3);
    row.save();
    const bad = TractorReward.load(id)!;
    bad.id = malformedId;
    bad.publisherExecutions = 2;
    bad.operatorExecutions = 4;
    bad.publisherPosAmount = BigInt.fromI32(5);
    bad.publisherNegAmount = BigInt.fromI32(7);
    bad.operatorPosAmount = BigInt.fromI32(11);
    bad.operatorNegAmount = BigInt.fromI32(13);
    bad.save();
    const block = mockBlock(BigInt.fromI32(74696501));
    repairPintoReward(ADDR1, block);
    repairPintoReward(ADDR1, block);
    assert.entityCount("TractorReward", 1);
    assert.entityCount("Tractor", 0);
    assert.notInStore("TractorReward", malformedId);
    assert.fieldEquals("Farmer", ADDR1.toHexString(), "creationBlock", "74696501");
    assert.fieldEquals("TractorReward", id, "publisherExecutions", "3");
    assert.fieldEquals("TractorReward", id, "operatorExecutions", "4");
    assert.fieldEquals("TractorReward", id, "publisherPosAmount", "8");
    assert.fieldEquals("TractorReward", id, "publisherNegAmount", "7");
    assert.fieldEquals("TractorReward", id, "operatorPosAmount", "11");
    assert.fieldEquals("TractorReward", id, "operatorNegAmount", "13");
  });

  test("Global tractor rewards does not include non-bean tokens", () => {
    executeTractor(ADDR1, ADDR2, BigInt.fromString("5000"));
    assert.fieldEquals("Tractor", "tractor", "totalPosBeanTips", "5000");
    assert.fieldEquals("Tractor", "tractor", "totalNegBeanTips", "0");
    assert.fieldEquals("Tractor", "tractor", "totalExecutions", "1");

    // Execute again with non-bean reward
    executeTractor(ADDR1, ADDR2, BigInt.fromString("12000"), ADDR2);

    assert.fieldEquals("Tractor", "tractor", "totalPosBeanTips", "5000");
    assert.fieldEquals("Tractor", "tractor", "totalNegBeanTips", "0");
    assert.fieldEquals("Tractor", "tractor", "totalExecutions", "2");

    assert.fieldEquals(
      "TractorReward",
      `${ADDR1.toHexString()}-0-${ADDR2.toHexString()}`,
      "publisherPosAmount",
      "12000"
    );
    assert.fieldEquals(
      "TractorReward",
      `${ADDR2.toHexString()}-0-${ADDR2.toHexString()}`,
      "operatorPosAmount",
      "12000"
    );
  });

  // The below was an attempt at decoding the blueprint data. It's not working and appears to have hit a limitation with ethereum.decode
  // test("(not working) Test blueprint data decoding logic", () => {
  //   const advancedFarmSelector = Bytes.fromHexString("0x36bfafbd");
  //   // advancedPipe((address,bytes,bytes)[],uint256)
  //   const advancedPipeSelector = Bytes.fromHexString("0xb452c7ae");
  //   // sowBlueprintv0(uint8[],uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address[],address,int256)
  //   const sowBlueprintV0Selector = Bytes.fromHexString("0xc0b902e8");

  //   // From PublishRequisition event, blueprint.data
  //   const requisition_blueprint_data = Bytes.fromHexString(
  //     "0x36bfafbd0000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000042000000000000000000000000000000000000000000000000000000000000003a4b452c7ae00000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000000000000dee24c99e8df7f0e058f4f48f228cc07db704fc000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000002e000000000000000000000000000000000000000000000000000000000000002443ca8e1b20000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001a000000000000000000000000000000000000000000000000000000000000001200000000000000000000000000000000000000000000000000000000127e0a100000000000000000000000000000000000000000000000000000000000496ed400000000000000000000000000000000000000000000000000000000022de6440000000000000000000000000000000000000000000000000000000002abc8d40000000000000000000000000000000000000000000000000000025c712ac47800000000000000000000000000000000000000000000000008ac7230489e80000000000000000000000000000000000000000000000000000000000000000012c0000000000000000000000000000000000000000000000000de0b6b3a7640000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000ff0000000000000000000000000000000000000000000000000000000000000060000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000186a000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000"
  //   );
  //   const advancedFarm = Bytes.fromUint8Array(requisition_blueprint_data.subarray(4));

  //   const decodedAdvFarm = ethereum.decode("(bytes, bytes)[]", advancedFarm);
  //   if (decodedAdvFarm !== null) {
  //     log.debug("Decoded adv farm", []);
  //     const advancedFarmArray = decodedAdvFarm.toArray();
  //     for (let i = 0; i < advancedFarmArray.length; ++i) {
  //       const advancedFarmTuple = advancedFarmArray[i].toTuple();
  //       const farmCalldata = advancedFarmTuple[0].toBytes();
  //       log.debug("Got advancedFarm calldata {}", [farmCalldata.toHexString()]);

  //       const farmCallSelector = Bytes.fromUint8Array(farmCalldata.subarray(0, 4));
  //       if (farmCallSelector != advancedPipeSelector) {
  //         log.debug("Calldata wasnt for advanced pipe {}", [farmCallSelector.toHexString()]);
  //         continue;
  //       }
  //       const advPipeBytes = Bytes.fromUint8Array(farmCalldata.subarray(4));

  //       const decodedAdvPipe = ethereum.decode("((address,bytes,bytes)[],uint256)", advPipeBytes);
  //       if (decodedAdvPipe !== null) {
  //         log.debug("Decoded adv pipe", []);
  //         const advancedPipeCalls = decodedAdvPipe.toTuple()[0].toArray();
  //         for (let j = 0; j < advancedPipeCalls.length; ++j) {
  //           const pipeCalldata = advancedPipeCalls[i].toTuple()[1].toBytes();
  //           log.debug("Got advancedPipe calldata {}", [pipeCalldata.toHexString()]);

  //           const advPipeSelector = Bytes.fromUint8Array(pipeCalldata.subarray(0, 4));
  //           if (advPipeSelector != sowBlueprintV0Selector) {
  //             log.debug("Calldata wasnt for sow blueprint {}", [advPipeSelector.toHexString()]);
  //             continue;
  //           }
  //           const sowBlueprintBytes = Bytes.fromUint8Array(pipeCalldata.subarray(4));

  //           const decodedSowBlueprintV0 = ethereum.decode(
  //             "(uint8[],uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address[],address,int256)",
  //             sowBlueprintBytes
  //           );
  //           if (decodedSowBlueprintV0 !== null) {
  //             log.debug("Decoded sow blueprint v0", []);
  //             const sowParamsTuple = decodedSowBlueprintV0.toTuple();
  //             const sowAmount = sowParamsTuple[1].toBigInt();
  //             const minTemp = sowParamsTuple[4].toBigInt();
  //             const maxLine = sowParamsTuple[5].toBigInt();

  //             log.debug("Extracted values from order: {} {} {}", [
  //               sowAmount.toString(),
  //               minTemp.toString(),
  //               maxLine.toString()
  //             ]);
  //           }
  //         }
  //       } else {
  //         log.debug("Failed to decode adv pipe {}", [advPipeBytes.toHexString()]);
  //       }
  //     }
  //   }
  // });
});
