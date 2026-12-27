// Read-only, opt-in diagnostic. It never selects an endpoint for the proxy or starts an indexer.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

const anchor = 47808826;
const diamond = "0xd1a0d188e861ed9d15773a2f3574a2e94134ba8f";
const pinto = "0xb170000aeefa790fa61d6e837d1035906839a3c8";
const metadata = '_meta{deployment hasIndexingErrors block{number}} version(id:"subgraph"){chain subgraphName}';
const cidPattern = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;

function scaled(value, places) {
  assert.ok(typeof value === "string" && /^\d+(\.\d+)?$/.test(value), "Invalid unsigned decimal");
  const [whole, frac = ""] = value.split(".");
  assert.ok(frac.length <= places, "Unexpected precision");
  return BigInt(whole + frac.padEnd(places, "0"));
}

const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const incentivization = "0xbb4f656853bc420ad6e4321622c07eefb4ed40e3f91b35553ce14a6dff4c0981";
const internalBalance = "0x18e1ea4139e68413d7d08aa752e71568e36b2c5bf940893314c2c5b01eaa0c42";
const indexedDiamond = "0x" + "0".repeat(24) + diamond.slice(2);
const indexedPinto = "0x" + "0".repeat(24) + pinto.slice(2);
const zero = "0x" + "0".repeat(64);
const word = (s) => typeof s === "string" && /^0x[0-9a-f]{64}$/.test(s);
const account = (s) => typeof s === "string" && /^0x0{24}[0-9a-f]{40}$/.test(s);
const quantity = (s) => typeof s === "string" && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(s);

// The incentive fixes market cap before any later transfers, even within
// the same transaction. Count all supply changes against both archive reads.
function supplyAtIncentive(logs, height, prior, end, incentive) {
  assert.ok(Array.isArray(logs) && logs.length, "Missing Sunrise logs");
  let net = 0n;
  let after = 0n;
  let priced = false;
  const mints = new Map();
  const credits = new Map();
  const transactions = new Set();
  let lastLog = -1n;
  let lastTx = -1n;
  let hash;
  for (const log of logs) {
    assert.ok(
      log.removed === false &&
        log.blockNumber === height &&
        word(log.blockHash) &&
        log.blockHash !== zero &&
        log.blockHash === logs[0].blockHash &&
        word(log.transactionHash) &&
        log.transactionHash !== zero &&
        quantity(log.logIndex) &&
        quantity(log.transactionIndex) &&
        Array.isArray(log.topics) &&
        word(log.data),
      "Malformed or inconsistent Sunrise log"
    );
    const index = BigInt(log.logIndex);
    const tx = BigInt(log.transactionIndex);
    assert.ok(index > lastLog && tx >= lastTx, "Unordered Sunrise logs");
    if (tx !== lastTx) {
      assert.ok(!transactions.has(log.transactionHash), "Repeated Sunrise transaction");
      hash = log.transactionHash;
      transactions.add(hash);
      mints.clear();
      credits.clear();
    }
    assert.equal(log.transactionHash, hash, "Inconsistent Sunrise transaction");
    lastLog = index;
    lastTx = tx;

    const [topic, from, to] = log.topics;
    const amount = BigInt(log.data);
    if (log.address === diamond && topic === internalBalance) {
      // Internal rewards first mint to the diamond, then credit the beneficiary.
      assert.ok(log.topics.length === 3 && account(from) && account(to), "Malformed internal credit");
      if (to === indexedPinto && BigInt.asIntN(256, amount) === incentive) {
        // Only mints already observed in this transaction can fund this credit.
        credits.set(from, (credits.get(from) ?? 0) + (mints.get(indexedDiamond) ?? 0));
      }
    } else if (log.address === diamond) {
      assert.ok(
        !priced &&
          topic === incentivization &&
          log.topics.length === 2 &&
          account(from) &&
          from !== zero &&
          amount === incentive,
        "Wrong or duplicate Incentivization"
      );
      assert.equal((mints.get(from) ?? 0) + (credits.get(from) ?? 0), 1, "Expected one matching incentive mint");
      priced = true;
    } else {
      assert.ok(
        log.address === pinto &&
          topic === transfer &&
          log.topics.length === 3 &&
          account(from) &&
          account(to) &&
          !(from === zero && to === zero),
        "Invalid PINTO transfer"
      );
      if (from === zero && amount === incentive) mints.set(to, (mints.get(to) ?? 0) + 1);
      const change = from === zero ? amount : to === zero ? -amount : 0n;
      net += change;
      assert.ok(prior + net >= 0n, "Negative PINTO supply");
      if (priced) after += change;
    }
  }
  assert.ok(priced, "Missing Incentivization");
  assert.equal(prior + net, end, "Sunrise logs disagree with Base supply");
  return end - after;
}

export async function checkHistory({ candidate, token, rpc, cid }, mode, request = fetch) {
  assert.ok(["sunrise", "history"].includes(mode) && cidPattern.test(cid), "Expected mode and a pinned deployment CID");
  for (const endpoint of [candidate, token, rpc]) {
    assert.ok(endpoint && new URL(endpoint).protocol === "https:", "Configure three HTTPS endpoints");
  }
  const post = async (url, payload) => {
    const response = await request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(20000)
    });
    assert.ok(response.ok, "Provider request failed");
    const body = await response.json();
    assert.ok(!body.errors && !body.error, "Provider rejected a query");
    return body;
  };
  let tokenCid;
  async function index(name, fields, minBlock) {
    const replay = name === "pintostalk";
    const { data } = await post(replay ? candidate : token, { query: "{" + metadata + " " + fields + "}" });
    const meta = data?._meta;
    assert.ok(
      meta?.hasIndexingErrors === false && Number.isSafeInteger(meta.block.number) && meta.block.number >= minBlock,
      "Index error or stale height"
    );
    assert.ok(data.version?.chain === "base" && data.version.subgraphName === name, "Wrong index or chain");
    if (!replay) tokenCid ??= meta.deployment;
    assert.ok(
      cidPattern.test(meta.deployment) && meta.deployment === (replay ? cid : tokenCid),
      "Unexpected deployment"
    );
    return data;
  }
  async function read(to, data, block) {
    const params = [{ to, data }, "0x" + block.toString(16)];
    const { result } = await post(rpc, { jsonrpc: "2.0", id: 1, method: "eth_call", params });
    assert.ok(/^0x[a-f0-9]{64}$/i.test(result), "Missing historical contract value");
    return BigInt(result);
  }
  async function page(first, last, block) {
    const range = `first:${last - first + 1},block:{number:${block}},orderBy:season,orderDirection:asc`;
    const where = `season_gte:${first},season_lte:${last}`;
    const rows = `seasons(${range},where:{${where}})`;
    const replay = await index(
      "pintostalk",
      `${rows}{season sunriseBlock beans price marketCap incentiveBeans}
      fields:fieldHourlySnapshots(${range},where:{field:"${diamond}",${where}}){
        season temperature deltaTemperature podRate unharvestablePods
      }`,
      block
    );
    const reference = await index("pinto", rows + "{season beanHourlySnapshot{supply}}", block);
    for (const list of [replay.seasons, replay.fields, reference.seasons]) {
      assert.ok(
        list.length === last - first + 1 && list.every((item, i) => item.season === first + i),
        "Missing or duplicate Season in " + first + "–" + last
      );
    }
    for (const [i, row] of replay.seasons.entries()) {
      assert.ok(
        /^[1-9]\d*$/.test(row.beans) && row.beans === reference.seasons[i].beanHourlySnapshot?.supply,
        "Supply mismatch in Season " + row.season
      );
    }
    return replay;
  }
  const chain = await post(rpc, { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
  assert.ok(chain.result === "0x2105", "Expected Base");
  const {
    seasons: [prior, opening],
    fields: [previous, current]
  } = await page(13973, 13974, anchor);
  assert.ok(
    opening.sunriseBlock === String(anchor) && opening.incentiveBeans === "7316018",
    "Wrong Sunrise or incentive"
  );
  const supply = await read(pinto, "0x18160ddd", anchor); // totalSupply()
  assert.equal(BigInt(opening.beans), supply, "Opening supply differs from PINTO");
  const temperature = await read(diamond, "0x7907091f", anchor); // maxTemperature()
  assert.equal(scaled(current.temperature, 6), temperature, "Temperature differs from Base");
  assert.ok(
    scaled(current.deltaTemperature, 6) === 500000n && temperature - scaled(previous.temperature, 6) === 500000n,
    "Missing Temperature change"
  );
  const price = scaled(opening.price, 6);
  assert.ok(price > 0n && price * supply === scaled(opening.marketCap, 12), "Wrong opening market cap");
  assert.ok(/^\d+$/.test(previous.unharvestablePods), "Missing Pod balance");
  const expected = Number(previous.unharvestablePods) / Number(prior.beans);
  assert.ok(
    /^\d+(\.\d+)?$/.test(current.podRate) && Math.abs(expected - Number(current.podRate)) < 1e-12,
    "Wrong opening Pod Rate"
  );
  if (mode === "sunrise") return { through: 13974, block: anchor };

  const latest = await index(
    "pintostalk",
    "seasons(first:1,orderBy:season,orderDirection:desc){season sunriseBlock}",
    anchor
  );
  const through = latest.seasons[0].season - 1;
  const block = Number(latest.seasons[0].sunriseBlock) - 1;
  assert.ok(
    Number.isSafeInteger(block) &&
      block > anchor &&
      block < latest._meta.block.number &&
      Number.isSafeInteger(through) &&
      through >= 13976 &&
      through < 100000,
    "Replay has not passed the recovery window"
  );
  let lastSeason;
  let lastField;
  let previousBlock = 0;
  for (let first = 13973; first <= through; first += 500) {
    const data = await page(first, Math.min(first + 499, through), block);
    for (const [i, row] of data.seasons.entries()) {
      const height = Number(row.sunriseBlock);
      assert.ok(
        Number.isSafeInteger(height) && height > previousBlock && height <= block,
        "Invalid Sunrise block for Season " + row.season
      );
      const field = data.fields[i];
      if (lastField) {
        // The preceding close remains the denominator even across pagination boundaries.
        const ratio = Number(lastField.unharvestablePods) / Number(lastSeason.beans);
        assert.ok(
          /^\d+$/.test(lastField.unharvestablePods) &&
            /^\d+(\.\d+)?$/.test(field.podRate) &&
            Math.abs(Number(field.podRate) - ratio) < 1e-12,
          "Pod Rate mismatch in Season " + row.season
        );
        const delta = field.deltaTemperature;
        assert.ok(typeof delta === "string", "Missing Temperature change");
        const signed = delta.startsWith("-") ? -scaled(delta.slice(1), 6) : scaled(delta, 6);
        assert.equal(
          scaled(field.temperature, 6) - scaled(lastField.temperature, 6),
          signed,
          "Temperature mismatch in Season " + row.season
        );
      }
      previousBlock = height;
      lastSeason = row;
      lastField = field;
    }
  }
  assert.equal(
    scaled(lastField.temperature, 6),
    await read(diamond, "0x7907091f", block),
    "Closing Temperature differs from Base"
  );
  // Reconcile both sides of the latest Sunrise block with Base.
  const start = block + 1;
  const {
    seasons: [recent],
    fields: [recentField]
  } = await page(through + 1, through + 1, start);
  assert.equal(recent.sunriseBlock, String(start), "Latest Sunrise changed");
  const recentPrice = scaled(recent.price, 6);
  const cap = scaled(recent.marketCap, 12);
  const incentive = scaled(recent.incentiveBeans, 0);
  assert.ok(recentPrice > 0n && incentive > 0n, "Missing recent price or incentive");
  const priorSupply = await read(pinto, "0x18160ddd", block);
  const endSupply = await read(pinto, "0x18160ddd", start);
  assert.equal(priorSupply, BigInt(lastSeason.beans), "Wrong prior closing supply");
  assert.equal(endSupply, BigInt(recent.beans), "Wrong recent block-end supply");
  let pricedSupply = endSupply;
  if (endSupply !== priorSupply + incentive || recentPrice * endSupply !== cap) {
    const height = "0x" + start.toString(16);
    const params = [
      {
        fromBlock: height,
        toBlock: height,
        address: [pinto, diamond],
        topics: [[transfer, incentivization, internalBalance]]
      }
    ];
    const { result } = await post(rpc, { jsonrpc: "2.0", id: 1, method: "eth_getLogs", params });
    pricedSupply = supplyAtIncentive(result, height, priorSupply, endSupply, incentive);
  }
  assert.equal(recentPrice * pricedSupply, cap, "Wrong recent market cap");
  assert.equal(
    scaled(recentField.temperature, 6),
    await read(diamond, "0x7907091f", start),
    "Wrong recent opening Temperature"
  );
  assert.ok(
    /^\d+$/.test(lastField.unharvestablePods) &&
      /^\d+(\.\d+)?$/.test(recentField.podRate) &&
      Math.abs(Number(recentField.podRate) - Number(lastField.unharvestablePods) / Number(lastSeason.beans)) < 1e-12,
    "Wrong recent opening Pod Rate"
  );
  return { through, block };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await checkHistory(
      {
        candidate: process.env.PINTO_REPLAY_URL,
        token: process.env.PINTO_TOKEN_INDEX_URL,
        rpc: process.env.BASE_RPC_URL,
        cid: process.argv[3]
      },
      process.argv[2]
    );
    console.log("Checked through Season", result.through, "at Base block", result.block);
  } catch (error) {
    // Never print a transport error that could contain provider credentials.
    console.error(
      error.code === "ERR_ASSERTION"
        ? error.message
        : "History check failed. Verify endpoints and archive availability."
    );
    process.exitCode = 1;
  }
}
