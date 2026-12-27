import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkReplayRewards } from "./check-replay-rewards.mjs";

const options = {
  parent: "https://parent.invalid",
  candidate: "https://replay.invalid",
  rpc: "https://base.invalid",
  cid: "Qm" + "a".repeat(44)
};
const { selfTips, laterTips } = JSON.parse(readFileSync(new URL("./pintostalk-reward-evidence.json", import.meta.url)));
const token = "0xb170000aeefa790fa61d6e837d1035906839a3c8";
const topic = "0x408e1cf750fb12fedd00b39d133c795337a3e4838483ddd54b95a2a406c74700";
const hex = (n) => "0x" + n.toString(16);
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const legacy = (row) => ({ ...row, id: row.id.replace("-0-", "-<\u0014-") });

function row(id) {
  return {
    id: id + "-0-" + token,
    farmer: { id },
    rewardToken: token,
    rewardType: 0,
    publisherExecutions: 0,
    operatorExecutions: 0,
    publisherPosAmount: "0",
    publisherNegAmount: "0",
    operatorPosAmount: "0",
    operatorNegAmount: "0"
  };
}

// Build synthetic responses around the exact transactions. The first seven
// accounts include all five self-tip owners and the two existing later operators.
function fixture() {
  const owners = [...new Set(selfTips.map((tip) => tip.publisher))];
  const other = Array.from({ length: 57 }, (_, i) => "0x" + (i + 1).toString(16).padStart(40, "0"));
  const base = [...owners, laterTips[0].operator, laterTips[1].operator, ...other].map(row);
  Object.assign(base[7], { publisherExecutions: 2460, publisherPosAmount: "1321321128" });
  Object.assign(base[8], { operatorExecutions: 2460, operatorPosAmount: "1321321128" });
  const version = {
    chain: "base",
    subgraphName: "pintostalk",
    protocolAddress: "0xd1a0d188e861ed9d15773a2f3574a2e94134ba8f"
  };
  const parent = {
    _meta: {
      deployment: "QmVcRqDBDUY2tEBQMzNhjscGy34UZGW6B9wGF3v3YoBPUp",
      block: { number: 74696500 },
      hasIndexingErrors: false
    },
    version: { ...version, versionNumber: "1.13.1" },
    farmers: base.slice(0, 49).map((r) => r.farmer)
  };
  for (const { block, publisher, amount } of selfTips) {
    const account = base[owners.indexOf(publisher)];
    parent["at" + (block - 1)] = account.operatorExecutions ? [{ ...account }] : [];
    account.operatorExecutions++;
    account.operatorPosAmount = String(Number(account.operatorPosAmount) + Number(amount));
    parent["at" + block] = [{ ...account }];
  }
  const raw = base.map(({ farmer, ...r }) => r);
  for (let i = 9; i < 20; i++) raw[i] = legacy(raw[i]);
  raw.push({ ...legacy(raw[8]), operatorExecutions: 1, operatorPosAmount: "1" });
  raw[8].operatorExecutions--;
  raw[8].operatorPosAmount = "1321321127";
  parent.tractorRewards = raw;

  // A correct replay accounts for each side independently, even for self-tips.
  const checkpoint = structuredClone(base);
  for (const r of checkpoint.slice(0, 5)) {
    r.publisherExecutions = r.operatorExecutions;
    r.publisherPosAmount = r.operatorPosAmount;
  }
  const later = structuredClone(checkpoint);
  later.push(row(laterTips[4].operator));
  later[4].publisherExecutions += 8;
  later[4].publisherPosAmount = "60000000";
  for (const i of [5, 6, 64])
    Object.assign(later[i], {
      operatorExecutions: i === 64 ? 4 : 2,
      operatorPosAmount: i === 64 ? "24000000" : "12000000"
    });
  const replay = {
    _meta: { deployment: options.cid, block: { number: 75630781 }, hasIndexingErrors: false },
    version: { ...version, versionNumber: "1.13.4" },
    at74696500: structuredClone(checkpoint).reverse(),
    at74696501: checkpoint,
    at75630781: later
  };

  const tips = [...selfTips, ...laterTips];
  const receipts = tips.map((tip) => {
    const tx = { transactionHash: tip.transactionHash, blockNumber: hex(tip.block), blockHash: tip.blockHash };
    return {
      ...tx,
      status: "0x1",
      logs: [
        {
          ...tx,
          removed: false,
          logIndex: hex(tip.logIndex),
          address: tip.emitter,
          topics: [topic, "0x" + word(tip.publisher), "0x" + word(tip.operator)],
          data: "0x" + word(0) + word(token) + word(tip.amount)
        }
      ]
    };
  });
  const calls = [];
  const request = async (url, { method, redirect, body }) => {
    assert.equal(method, "POST");
    assert.equal(redirect, "error");
    const payload = JSON.parse(body);
    calls.push(payload);
    const response = (data) => ({ ok: true, json: async () => data });
    if (url === options.rpc) {
      if (payload.method === "eth_chainId") return response({ result: "0x2105" });
      assert.equal(payload.method, "eth_getTransactionReceipt");
      return response({ result: receipts[tips.findIndex((tip) => tip.transactionHash === payload.params[0])] });
    }
    assert.match(payload.query, /^\{_meta/);
    assert.doesNotMatch(payload.query, /mutation|subscription/);
    return response({ data: url === options.parent ? parent : replay });
  };
  return { request, parent, replay, receipts, calls, base };
}

test("checks the source, eight historical self-tips and eight later tips at all three checkpoints", async () => {
  const f = fixture();
  assert.deepEqual(await checkReplayRewards(options, f.request), {
    sourceRows: 65,
    accounts: 64,
    restored: 15,
    laterAccounts: 65,
    through: 75630781,
    receiptsVerified: 16
  });
  const [replay, rows, farmers, history] = f.calls.filter((call) => call.query);
  assert.match(rows.query, /tractorRewards\(first:100,block:\{number:74696500\}/);
  assert.doesNotMatch(rows.query, /farmer/);
  assert.match(farmers.query, /farmers\(first:100,block:\{number:74696500\}/);
  assert.equal(farmers.query.match(/0x[0-9a-f]{40}/g).length, 64);
  for (const block of [74696500, 74696501, 75630781]) {
    assert.ok(replay.query.includes("at" + block + ":tractorRewards(first:100,block:{number:" + block + "})"));
  }
  assert.equal(replay.query.match(/farmer\{id\}/g).length, 3);
  assert.doesNotMatch(replay.query, /creationBlock/);
  for (const { block } of selfTips)
    for (const n of [block - 1, block])
      assert.ok(history.query.includes("at" + n + ":tractorRewards(first:2,block:{number:" + n + "}"));
  assert.equal(f.calls.filter((call) => call.method === "eth_getTransactionReceipt").length, 16);
});

for (const [label, corrupt] of [
  ["unexpected parent CID", (f) => (f.parent._meta.deployment = options.cid)],
  ["parent totals changed", (f) => f.parent.tractorRewards[0].publisherExecutions++],
  ["wrong malformed population", (f) => (f.parent.tractorRewards[9].id = f.replay.at74696501[9].id)],
  ["wrong parent Farmer population", (f) => f.parent.farmers.pop()],
  ["duplicate source Farmer", (f) => (f.parent.farmers[0] = f.parent.farmers[1])],
  ["wrong candidate CID", (f) => (f.replay._meta.deployment = f.parent._meta.deployment)],
  ["old release", (f) => (f.replay.version.versionNumber = "1.13.3")],
  ["different Base network", (f) => (f.replay.version.chain = "eth")],
  ["wrong contract", (f) => (f.replay.version.protocolAddress = token)],
  ["index errors", (f) => (f.replay._meta.hasIndexingErrors = true)],
  ["stale replay", (f) => f.replay._meta.block.number--],
  ["uncorrected 1.13.1 ledger", (f) => (f.replay.at74696500 = f.base)],
  ["duplicated self-tip operator credit", (f) => f.replay.at74696501[0].operatorExecutions++],
  ["source already credits publisher", (f) => f.parent.at29115470[0].publisherExecutions++],
  ["missing source delta", (f) => (f.parent.at29115470 = [])],
  ["wrong source delta amount", (f) => (f.parent.at29115470[0].operatorPosAmount = "500001")],
  ["lost before row", (f) => f.replay.at74696500.pop()],
  ["unrepaired Farmer", (f) => (f.replay.at74696501[52].farmer = null)],
  ["wrong later Farmer", (f) => (f.replay.at75630781[1].farmer = f.replay.at75630781[2].farmer)],
  ["malformed replay key", (f) => (f.replay.at74696501[9].id = f.parent.tractorRewards[9].id)],
  ["duplicate later row", (f) => f.replay.at75630781.push(f.replay.at75630781[0])],
  ["wrong reward type", (f) => (f.replay.at74696501[0].rewardType = 1)],
  ["missing zero amount", (f) => (f.replay.at74696500[0].publisherNegAmount = null)],
  [
    "reassigned early balance",
    (f) => {
      f.replay.at74696501[1].publisherExecutions--;
      f.replay.at74696501[2].publisherExecutions++;
    }
  ],
  ["missing new operator", (f) => f.replay.at75630781.pop()],
  ["wrong later totals", (f) => (f.replay.at75630781[4].publisherPosAmount = "60000001")],
  [
    "shifted tip with conserved totals",
    (f) => {
      f.replay.at75630781[5].operatorPosAmount = "12000001";
      f.replay.at75630781[64].operatorPosAmount = "23999999";
    }
  ],
  ["removed log", (f) => (f.receipts[0].logs[0].removed = true)],
  ["duplicate log", (f) => f.receipts[0].logs.push(f.receipts[0].logs[0])],
  ["wrong log index", (f) => (f.receipts[10].logs[0].logIndex = "0x1")],
  ["failed receipt", (f) => (f.receipts[0].status = "0x0")],
  ["missing receipt", (f) => (f.receipts[15] = null)],
  ["wrong block hash", (f) => (f.receipts[0].blockHash = f.receipts[1].blockHash)],
  ["wrong transaction", (f) => (f.receipts[12].logs[0].transactionHash = f.receipts[0].transactionHash)],
  ["wrong participant", (f) => (f.receipts[15].logs[0].topics[2] = "0x" + word(1))],
  ["unknown emitter", (f) => (f.receipts[0].logs[0].address = token)],
  ["unexpected reward token", (f) => (f.receipts[0].logs[0].data = hex(0).padEnd(194, "0"))],
  ["missing tip", (f) => f.receipts[0].logs.pop()],
  ["future receipt", (f) => (f.receipts[1].blockNumber = hex(75630782))]
])
  test("rejects " + label, async () => {
    const f = fixture();
    corrupt(f);
    await assert.rejects(checkReplayRewards(options, f.request), { code: "ERR_ASSERTION" });
  });

test("never accepts a partial check, including a failed receipt call or wrong RPC network", async () => {
  const f = fixture();
  await assert.rejects(checkReplayRewards({ ...options, rpc: undefined }, f.request), /HTTPS/);
  await assert.rejects(
    checkReplayRewards(options, async () => ({ ok: true, json: async () => ({ errors: [{}] }) })),
    /rejected/
  );
  for (const result of [{ result: "0x1" }, { error: { code: -1 } }]) {
    const request = (url, opts) =>
      url === options.rpc ? { ok: true, json: async () => result } : f.request(url, opts);
    await assert.rejects(checkReplayRewards(options, request), /Base|rejected/);
  }
});
