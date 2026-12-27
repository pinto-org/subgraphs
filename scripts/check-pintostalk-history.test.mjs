import assert from "node:assert/strict";
import { test } from "node:test";
import { checkHistory } from "./check-pintostalk-history.mjs";

const cid = "Qm" + "a".repeat(44);
const sunrise = 47808826;
const options = {
  candidate: "https://replay.invalid",
  token: "https://token.invalid",
  rpc: "https://base.invalid",
  cid
};
function fixture() {
  const history = Array.from({ length: 503 }, (_, i) => ({
    season: 13973 + i,
    sunriseBlock: String(i === 502 ? 59999901 : sunrise + (i - 1) * 1800),
    beans: String(10000000 + i * 1000000),
    price: "0.05",
    marketCap: i === 502 ? "25.6" : "0.55",
    incentiveBeans: "7316018"
  }));
  const fields = history.map(({ season }, i) => ({
    season,
    temperature: String(100 + i / 2),
    deltaTemperature: "0.5",
    podRate: "4",
    unharvestablePods: String((10 + i) * 4000000)
  }));
  const token = history.map(({ season, beans }) => ({ season, beanHourlySnapshot: { supply: beans } }));
  const calls = [];
  const request = async (url, { body, redirect }) => {
    assert.equal(redirect, "error");
    const payload = JSON.parse(body);
    calls.push(payload);
    const response = (value) => ({ ok: true, json: async () => value });
    if (url === options.rpc) {
      if (payload.method === "eth_chainId") return response({ result: "0x2105" });
      const [call, block] = payload.params;
      const raw =
        call.data === "0x18160ddd"
          ? Number(block) === sunrise
            ? 11000000
            : 512000000
          : Number(block) === sunrise
            ? 100500000
            : Number(block) === 59999901
              ? 351000000
              : 350500000;
      return response({ result: "0x" + raw.toString(16).padStart(64, "0") });
    }
    const query = payload.query;
    const candidate = url === options.candidate;
    const data = {
      _meta: {
        deployment: candidate ? cid : "Qm" + "b".repeat(44),
        hasIndexingErrors: false,
        block: { number: 60000000 }
      },
      version: { chain: "base", subgraphName: candidate ? "pintostalk" : "pinto" }
    };
    if (query.includes("orderDirection:desc")) {
      data.seasons = [{ season: 14475, sunriseBlock: "59999901" }];
    } else {
      const [, first, last] = query.match(/season_gte:(\d+),season_lte:(\d+)/);
      const selected = (row) => row.season >= Number(first) && row.season <= Number(last);
      data.seasons = (candidate ? history : token).filter(selected);
      if (candidate) data.fields = fields.filter(selected);
    }
    return response({ data });
  };
  return { history, fields, token, calls, request };
}

test("the early check stops at the exact Sunrise and makes only read-only requests", async () => {
  const { request, calls } = fixture();
  assert.deepEqual(await checkHistory(options, "sunrise", request), { through: 13974, block: sunrise });
  assert.equal(calls.filter((c) => c.query).length, 2);
  for (const call of calls.filter((c) => c.query)) assert.match(call.query, /block:\{number:47808826\}/);
  assert.deepEqual(
    calls
      .filter((c) => c.method)
      .map((c) => c.method)
      .sort(),
    ["eth_call", "eth_call", "eth_chainId"]
  );
});

test("full comparison uses the same close and correct non-overlapping ranges across pages", async () => {
  const { request, calls } = fixture();
  assert.deepEqual(await checkHistory(options, "history", request), { through: 14474, block: 59999900 });
  const pages = calls.filter((c) => c.query?.includes("number:59999900"));
  assert.equal(pages.length, 4);
  assert.match(pages[0].query, /season_gte:13973,season_lte:14472/);
  assert.match(pages[2].query, /season_gte:14473,season_lte:14474/);
});

for (const [label, corrupt] of [
  ["missing Sunrise", (f) => f.history.splice(1, 1)],
  ["wrong incentive", (f) => (f.history[1].incentiveBeans = "1")],
  ["wrong opening market cap", (f) => (f.history[1].marketCap = "1.1")],
  ["wrong opening Pod Rate", (f) => (f.fields[1].podRate = "504.92")],
  ["skipped Temperature", (f) => (f.fields[1].temperature = "100")],
  ["out-of-order Sunrise block", (f) => (f.history[500].sunriseBlock = f.history[499].sunriseBlock)],
  ["missing later Field", (f) => f.fields.splice(200, 1)],
  ["later supply reset", (f) => (f.history[300].beans = "17561259")],
  ["post-pagination divergence", (f) => (f.token[500].beanHourlySnapshot.supply = "1")],
  ["wrong cross-page Pod Rate", (f) => (f.fields[500].podRate = "42")],
  ["missing earlier Temperature delta", (f) => (f.fields[144].deltaTemperature = "0")],
  ["wrong recent market cap", (f) => (f.history[502].marketCap = "1.1")],
  ["wrong recent opening Temperature", (f) => (f.fields[502].temperature = "99")],
  ["wrong recent opening Pod Rate", (f) => (f.fields[502].podRate = "99")],
  ["wrong recent Temperature", (f) => (f.fields[501].temperature = "350")]
])
  test("rejects " + label, async () => {
    const f = fixture();
    corrupt(f);
    await assert.rejects(checkHistory(options, "history", f.request));
  });

test("rejects deployment changes, unavailable RPC and provider errors", async () => {
  const { request } = fixture();
  for (const rewrite of [
    (body) => {
      if (body.data) body.data._meta.deployment = "wrong";
    },
    (body) => {
      if (body.data) body.data._meta.hasIndexingErrors = true;
    },
    (body) => {
      if (body.data) body.errors = [{}];
    },
    (body) => {
      if (body.result === "0x2105") body.result = "0x1";
    },
    (body) => {
      if (body.result?.length === 66) body.error = {};
    }
  ]) {
    const changed = async (...args) => {
      const response = await request(...args);
      const body = await response.json();
      rewrite(body);
      return { ...response, json: async () => body };
    };
    await assert.rejects(checkHistory(options, "history", changed));
  }
});

test("accepts signed Temperature changes across a page boundary", async () => {
  const f = fixture();
  f.fields[500].temperature = "349";
  f.fields[500].deltaTemperature = "-0.5";
  f.fields[501].deltaTemperature = "1.5";
  await checkHistory(options, "history", f.request);
});
