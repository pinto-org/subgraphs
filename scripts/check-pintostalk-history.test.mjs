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
function fixture({ ending = 59999901, prior = 511000000n, end = 512000000n, logs = [] } = {}) {
  const history = Array.from({ length: 503 }, (_, i) => ({
    season: 13973 + i,
    sunriseBlock: String(i === 502 ? ending : sunrise + (i - 1) * 1800),
    beans: String(i === 501 ? prior : i === 502 ? end : 10000000 + i * 1000000),
    price: "0.05",
    marketCap: i === 502 ? "25.6" : "0.55",
    incentiveBeans: i === 502 ? "1000000" : "7316018"
  }));
  const fields = history.map(({ season }, i) => ({
    season,
    temperature: String(100 + i / 2),
    deltaTemperature: "0.5",
    podRate: "4",
    unharvestablePods: String(i === 501 ? prior * 4n : (10 + i) * 4000000)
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
      if (payload.method === "eth_getLogs") return response({ result: logs });
      assert.equal(payload.method, "eth_call");
      const [call, block] = payload.params;
      const raw =
        call.data === "0x18160ddd"
          ? Number(block) === sunrise
            ? 11000000
            : Number(block) === ending
              ? end
              : prior
          : Number(block) === sunrise
            ? 100500000
            : Number(block) === ending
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
        block: { number: ending + 99 }
      },
      version: { chain: "base", subgraphName: candidate ? "pintostalk" : "pinto" }
    };
    if (query.includes("orderDirection:desc")) {
      data.seasons = [{ season: 14475, sunriseBlock: String(ending) }];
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
  assert.ok(!calls.some((c) => c.method === "eth_getLogs"));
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

// Exact incentive mint and later burn from Base Season 18395, both in the
// same transaction. A normal transfer between them must not change supply.
const transfer = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const incentivization = "0xbb4f656853bc420ad6e4321622c07eefb4ed40e3f91b35553ce14a6dff4c0981";
const internalBalance = "0x18e1ea4139e68413d7d08aa752e71568e36b2c5bf940893314c2c5b01eaa0c42";
const token = "0xb170000aeefa790fa61d6e837d1035906839a3c8";
const diamond = "0xd1a0d188e861ed9d15773a2f3574a2e94134ba8f";
const recipient = "0x3e111115a82df6190e36adf0d552880663a4dbf1";
const word = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
function event(logIndex, address, topics, amount) {
  return {
    blockNumber: "0x483950b",
    blockHash: "0x2293199264411c890bd16497a8ae3a1b25c7bf5ef2fd36a1474b9e3420e084c7",
    removed: false,
    transactionHash: "0xf3b1c56eb0f175fc6c888212399dfcfc3499a7df33bcc624e2f838b48d1d4e34",
    transactionIndex: "0x1d",
    logIndex: "0x" + logIndex.toString(16),
    address,
    topics,
    data: word(amount)
  };
}

function burnFixture(internal = false, end = 10735029586964n) {
  const logs = [
    event(111, token, [transfer, word(0), word(recipient)], 1244716),
    event(112, diamond, [incentivization, word(recipient)], 1244716),
    event(132, token, [transfer, word(recipient), word(diamond)], 708465371),
    event(162, token, [transfer, word(recipient), word(0)], 3112)
  ];
  if (internal) {
    logs[0].topics[2] = word(diamond);
    logs[0].logIndex = "0x6e";
    logs.splice(1, 0, event(111, diamond, [internalBalance, word(recipient), word(token)], 1244716));
  }
  const f = fixture({ ending: 75732235, prior: 10735028345360n, end, logs });
  Object.assign(f.history.at(-1), { price: "0.054203", incentiveBeans: "1244716", marketCap: "581870.808870889428" });
  return { ...f, logs };
}

test("prices the incentive before the later burn at Base block 75732235", async () => {
  const f = burnFixture();
  await checkHistory(options, "history", f.request);
  assert.deepEqual(
    f.calls.filter((c) => c.method === "eth_getLogs").map((c) => c.params),
    [
      [
        {
          fromBlock: "0x483950b",
          toBlock: "0x483950b",
          address: [token, diamond],
          topics: [[transfer, incentivization, internalBalance]]
        }
      ]
    ]
  );
});

test("accepts an internal incentive only after a matching diamond mint and internal credit", async () => {
  const f = burnFixture(true);
  await checkHistory(options, "history", f.request);
  for (const corrupt of [
    (logs) => logs.splice(1, 1),
    (logs) => (logs[1].topics[1] = word(token)),
    (logs) => (logs[1].topics[2] = word(recipient)),
    (logs) => (logs[1].data = word(1244717)),
    (logs) => (logs[1].address = token),
    (logs) => {
      logs[0].logIndex = "0x6d";
      logs.splice(1, 0, { ...logs[1], logIndex: "0x6e" });
    },
    (logs) => {
      logs[0].logIndex = "0x6f";
      logs[1].logIndex = "0x6e";
      logs.unshift(logs.splice(1, 1)[0]);
    }
  ]) {
    const broken = burnFixture(true);
    corrupt(broken.logs);
    await assert.rejects(checkHistory(options, "history", broken.request));
  }
});

test("checks logs on a cap mismatch even if net mint equals the incentive", async () => {
  const f = burnFixture(false, 10735029590076n);
  // A burn before and an equal mint after the incentive cancel at the block boundary.
  f.logs.unshift(event(110, token, [transfer, word(recipient), word(0)], 3112));
  f.logs.at(-1).topics = [transfer, word(0), word(recipient)];
  f.history.at(-1).marketCap = "581870.808702209692";
  await checkHistory(options, "history", f.request);
  assert.ok(f.calls.some((c) => c.method === "eth_getLogs"));
});

for (const [label, corrupt] of [
  ["block-end cap instead of incentive cap", (f) => (f.history.at(-1).marketCap = "581870.808702209692")],
  [
    "prior supply mismatch against Base",
    (f) => (f.history.at(-2).beans = f.token.at(-2).beanHourlySnapshot.supply = "10735028345361")
  ],
  [
    "end supply mismatch against Base",
    (f) => (f.history.at(-1).beans = f.token.at(-1).beanHourlySnapshot.supply = "10735029586965")
  ],
  ["incorrect incentive in index", (f) => (f.history.at(-1).incentiveBeans = "1")],
  ["empty logs", (f) => (f.logs.length = 0)],
  ["omitted burn", (f) => f.logs.pop()],
  ["wrong burn amount", (f) => (f.logs.at(-1).data = word(3111))],
  ["missing incentive", (f) => f.logs.splice(1, 1)],
  ["second incentive", (f) => f.logs.splice(2, 0, { ...f.logs[1], logIndex: "0x71" })],
  ["wrong emitter", (f) => (f.logs[1].address = recipient)],
  ["wrong token", (f) => (f.logs[0].address = recipient)],
  ["wrong mint recipient", (f) => (f.logs[0].topics[2] = word(diamond))],
  [
    "mint after incentive",
    (f) => {
      f.logs[0].logIndex = "0x71";
      f.logs.splice(1, 0, f.logs.shift());
    }
  ],
  [
    "mint in previous transaction",
    (f) => Object.assign(f.logs[0], { transactionIndex: "0x1c", transactionHash: word(3) })
  ],
  ["wrong log index", (f) => (f.logs.at(-1).logIndex = "0x70")],
  ["removed log", (f) => (f.logs[0].removed = true)],
  ["wrong block", (f) => (f.logs[0].blockNumber = "0x483950a")],
  ["mixed block hashes", (f) => (f.logs[0].blockHash = word(3))],
  ["mixed transaction hashes", (f) => (f.logs[1].transactionHash = word(3))],
  ["noncanonical index", (f) => (f.logs[0].logIndex = "0x06f")],
  ["malformed data", (f) => (f.logs[0].data = "0x12fe2c")],
  ["non-string log data", (f) => (f.logs[0].data = [word(1244716)])],
  ["invalid address", (f) => (f.logs[0].topics[2] = word(2n ** 160n))]
])
  test("rejects " + label, async () => {
    const f = burnFixture();
    corrupt(f);
    await assert.rejects(checkHistory(options, "history", f.request));
  });
