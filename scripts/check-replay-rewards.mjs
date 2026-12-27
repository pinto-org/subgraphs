// Read-only Base Pintostalk reconciliation. Only normalize the 1.13.1 source.
// Never write a correction to the index or relax the checks on the replay.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { BLUEPRINT_START_BLOCK } from "./add-blueprints.mjs";

const { selfTips, laterTips } = JSON.parse(readFileSync(new URL("./pintostalk-reward-evidence.json", import.meta.url)));
const parentCid = "QmVcRqDBDUY2tEBQMzNhjscGy34UZGW6B9wGF3v3YoBPUp";
const diamond = "0xd1a0d188e861ed9d15773a2f3574a2e94134ba8f";
const token = "0xb170000aeefa790fa61d6e837d1035906839a3c8";
const before = BLUEPRINT_START_BLOCK - 1;
const later = 75630781;
const fields = [
  "publisherExecutions",
  "operatorExecutions",
  "publisherPosAmount",
  "publisherNegAmount",
  "operatorPosAmount",
  "operatorNegAmount"
];
const zeros = () => fields.map(() => 0n);
const rewardFields = "id rewardType rewardToken " + fields.join(" ");
const metadata =
  '_meta{deployment hasIndexingErrors block{number}} version(id:"subgraph"){chain subgraphName versionNumber protocolAddress}';
// OperatorReward(uint8,indexed address publisher,indexed address operator,address token,int256 amount)
const topic = "0x408e1cf750fb12fedd00b39d133c795337a3e4838483ddd54b95a2a406c74700";
const hex = (n) => "0x" + n.toString(16);

function balances(rows, block, source = false) {
  assert.ok(Array.isArray(rows) && rows.length < 100, "Missing or truncated rewards at " + block);
  const seen = new Set();
  const result = new Map();
  let malformed = 0;
  for (const row of rows) {
    const account = row.id.slice(0, 42);
    assert.ok(/^0x[0-9a-f]{40}$/.test(account) && !seen.has(row.id), "Invalid or duplicate reward at " + block);
    seen.add(row.id);
    assert.ok(row.rewardType === 0 && row.rewardToken === token, "Unexpected reward type or token");
    if (source && row.id === account + "-<\u0014-" + token) malformed++;
    else assert.equal(row.id, account + "-0-" + token, "Noncanonical reward at " + block);
    if (!source) assert.equal(row.farmer?.id, account, "Missing or wrong Farmer for " + account + " at " + block);
    const values = result.get(account) ?? zeros();
    for (const [i, field] of fields.entries()) {
      const value = row[field];
      assert.ok(
        i < 2 ? Number.isSafeInteger(value) && value >= 0 : typeof value === "string" && /^(0|[1-9]\d*)$/.test(value),
        "Invalid " + field + " at " + block
      );
      values[i] += BigInt(value);
    }
    result.set(account, values);
  }
  if (source && block === before) {
    assert.ok(rows.length === 65 && malformed === 12 && result.size === 64, "Wrong 1.13.1 source population");
    assert.deepEqual(totals(result), [2460n, 2468n, 1321321128n, 0n, 1335251128n, 0n], "Wrong source totals");
  }
  return result;
}

function totals(rows) {
  const sum = zeros();
  for (const values of rows.values()) values.forEach((value, i) => (sum[i] += value));
  return sum;
}

function compare(expected, actual, block) {
  assert.equal(actual.size, expected.size, "Wrong number of reward accounts at " + block);
  for (const [account, values] of expected) {
    for (const [i, field] of fields.entries()) {
      assert.equal(actual.get(account)?.[i], values[i], field + " mismatch for " + account + " at " + block);
    }
  }
}

// Match the exact log on Base, including the block hash and the two indexed addresses.
// Each of these 16 successful transactions has exactly one OperatorReward.
function checkReceipt(receipt, tip) {
  const { block, blockHash, transactionHash, logIndex, publisher, operator, amount, emitter } = tip;
  assert.ok(receipt?.status === "0x1" && Array.isArray(receipt.logs), "Missing or failed receipt at " + block);
  const logs = receipt.logs.filter((log) => log.topics[0] === topic);
  assert.equal(logs.length, 1, "Missing or duplicate OperatorReward at " + block);
  const [log] = logs;
  for (const item of [receipt, log]) {
    assert.ok(
      item.transactionHash === transactionHash && item.blockNumber === hex(block) && item.blockHash === blockHash,
      "Wrong transaction or block at " + block
    );
  }
  assert.ok(
    log.removed === false && log.logIndex === hex(logIndex) && log.address === emitter,
    "Invalid tip log at " + block
  );
  const indexed = (address) => "0x" + "0".repeat(24) + address.slice(2);
  assert.deepEqual(log.topics, [topic, indexed(publisher), indexed(operator)], "Wrong tip participants at " + block);
  const data = "0x" + "0".repeat(88) + token.slice(2) + BigInt(amount).toString(16).padStart(64, "0");
  assert.equal(log.data, data, "Wrong reward type, token or amount at " + block);
}

function historyQuery() {
  return selfTips
    .flatMap(({ block, publisher }) => {
      const keys = JSON.stringify([publisher + "-0-" + token, publisher + "-<\u0014-" + token]);
      return [block - 1, block].map(
        (n) => `at${n}:tractorRewards(first:2,block:{number:${n}},where:{id_in:${keys}}){${rewardFields}}`
      );
    })
    .join(" ");
}

// The legacy self-tip handler saved two copies of the same key. Confirm that
// only the operator side survived at each event before crediting the publisher.
function restorePublisherCounts(expected, history) {
  for (const { block, publisher, operator, amount } of selfTips) {
    assert.ok(block <= before && publisher === operator && expected.has(publisher), "Invalid historical self-tip");
    const [prior, current] = [block - 1, block].map((n) => {
      const rows = balances(history["at" + n], n, true);
      assert.ok(!rows.size || (rows.size === 1 && rows.has(publisher)), "Unexpected self-tip account at " + n);
      return rows.get(publisher) ?? zeros();
    });
    const delta = current.map((value, i) => value - prior[i]);
    assert.deepEqual(delta, [0n, 1n, 0n, 0n, BigInt(amount), 0n], "Expected operator-only increment at " + block);
    const values = expected.get(publisher);
    values[0]++;
    values[2] += BigInt(amount);
  }
  assert.deepEqual(totals(expected), [2468n, 2468n, 1335251128n, 0n, 1335251128n, 0n], "Wrong corrected totals");
}

function addLaterTips(expected) {
  for (const { block, publisher, operator, amount } of laterTips) {
    assert.ok(block > BLUEPRINT_START_BLOCK && block <= later, "Later tip outside interval");
    const from = expected.get(publisher);
    assert.ok(from, "Unexpected later publisher");
    const to = expected.get(operator) ?? zeros();
    from[0]++;
    from[2] += BigInt(amount);
    to[1]++;
    to[4] += BigInt(amount);
    expected.set(operator, to);
  }
  assert.equal(expected.size, 65, "Expected one new operator");
  assert.deepEqual(totals(expected), [2476n, 2476n, 1383251128n, 0n, 1383251128n, 0n], "Wrong later totals");
}

export async function checkReplayRewards({ candidate, parent, cid, rpc }, request = fetch) {
  assert.ok(/^Qm[1-9A-HJ-NP-Za-km-z]{44}$/.test(cid) && cid !== parentCid, "Expected a pinned replay CID");
  for (const url of [parent, candidate, rpc]) {
    assert.ok(url && new URL(url).protocol === "https:", "Configure three HTTPS endpoints");
  }
  async function post(url, payload) {
    const res = await request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(30000)
    });
    assert.ok(res.ok, "Provider request failed");
    const body = await res.json();
    assert.ok(!body.errors && !body.error, "Provider rejected a query");
    return body;
  }
  async function query(source, selection) {
    const { data } = await post(source ? parent : candidate, { query: "{" + metadata + " " + selection + "}" });
    const meta = data?._meta;
    assert.ok(
      meta?.deployment === (source ? parentCid : cid) &&
        meta.hasIndexingErrors === false &&
        Number.isSafeInteger(meta.block.number) &&
        meta.block.number >= (source ? before : later),
      "Wrong deployment, stale index or indexing errors"
    );
    assert.ok(
      data.version?.chain === "base" &&
        data.version.protocolAddress === diamond &&
        data.version.subgraphName === "pintostalk" &&
        data.version.versionNumber === (source ? "1.13.1" : "1.13.4"),
      "Wrong chain, contract, index or version"
    );
    return data;
  }
  const rows = (block) => `tractorRewards(first:100,block:{number:${block}})`;
  const replay = await query(
    false,
    [before, BLUEPRINT_START_BLOCK, later].map((n) => `at${n}:${rows(n)}{${rewardFields} farmer{id}}`).join(" ")
  );
  // Query IDs separately because the source has dangling non-null Farmer relations.
  const reference = await query(true, rows(before) + "{" + rewardFields + "}");
  const expected = balances(reference.tractorRewards, before, true);
  const ids = JSON.stringify([...expected.keys()]);
  const { farmers } = await query(true, `farmers(first:100,block:{number:${before}},where:{id_in:${ids}}){id}`);
  const missing = new Set(expected.keys());
  for (const farmer of farmers) assert.ok(missing.delete(farmer.id), "Unexpected or duplicate source Farmer");
  assert.equal(missing.size, 15, "Expected 15 missing source Farmers");

  const tips = [...selfTips, ...laterTips];
  assert.equal(selfTips.length, 8);
  assert.equal(new Set(selfTips.map((tip) => tip.publisher)).size, 5);
  assert.equal(laterTips.length, 8);
  assert.equal(new Set(tips.map((tip) => tip.transactionHash)).size, 16);
  const call = async (method, params) => (await post(rpc, { jsonrpc: "2.0", id: 1, method, params })).result;
  assert.equal(await call("eth_chainId", []), "0x2105", "Expected Base");
  for (const tip of tips) checkReceipt(await call("eth_getTransactionReceipt", [tip.transactionHash]), tip);

  restorePublisherCounts(expected, await query(true, historyQuery()));
  // All 15 Farmers must resolve at their original events on a clean replay.
  for (const n of [before, BLUEPRINT_START_BLOCK]) compare(expected, balances(replay["at" + n], n), n);
  const accounts = expected.size;
  addLaterTips(expected);
  compare(expected, balances(replay["at" + later], later), later);
  return {
    sourceRows: reference.tractorRewards.length,
    accounts,
    restored: missing.size,
    laterAccounts: expected.size,
    through: later,
    receiptsVerified: tips.length
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await checkReplayRewards({
      candidate: process.env.PINTO_REPLAY_URL,
      parent: process.env.PINTO_PARENT_URL,
      cid: process.argv[2],
      rpc: process.env.BASE_RPC_URL
    });
    console.log(
      "Verified 65 legacy rows, 64 accounts, 15 restored Farmers, 8 self-tips and 8 later tips across 65 accounts through",
      result.through
    );
  } catch (error) {
    // Never print a transport error that could contain provider credentials.
    console.error(
      error.code === "ERR_ASSERTION" ? error.message : "Reward check failed. Verify endpoints and archive availability."
    );
    process.exitCode = 1;
  }
}
