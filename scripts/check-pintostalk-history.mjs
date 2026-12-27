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
  // Market cap is fixed by the incentive handler. A later burn can change
  // the closing supply, so compare at the exact newest Sunrise block.
  const start = block + 1;
  const {
    seasons: [recent],
    fields: [recentField]
  } = await page(through + 1, through + 1, start);
  assert.equal(recent.sunriseBlock, String(start), "Latest Sunrise changed");
  const recentPrice = scaled(recent.price, 6);
  assert.ok(
    recentPrice > 0n && recentPrice * BigInt(recent.beans) === scaled(recent.marketCap, 12),
    "Wrong recent market cap"
  );
  assert.equal(BigInt(recent.beans), await read(pinto, "0x18160ddd", start), "Wrong recent opening supply");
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
