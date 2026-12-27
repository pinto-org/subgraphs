# Replaying the missing Pinto Sunrise

The [Season 13,974 Sunrise](https://basescan.org/tx/0xb4273889f50503b09e15625f9ee641adaed413c16e7c4e15cd30db3d3c2c4847#eventlog) occurred in Base block 47,808,826. The public Pintostalk history skipped that Season. The 1.13.3 manifest grafts from block 74,696,500, so a gap in the base deployment would survive that migration. The root cause of the skipped block is unknown.

## Build the 1.13.4 candidate

Use a clean checkout with Node 22.23.0. The 1.13.4 manifest starts at launch, filters the inputs at the original upgrade blocks and records its own version. It has no graft or one-time reward repair. Its read-only check at 47,808,827 stops indexing if the preceding Sunrise, supply, mint or Temperature history is incorrect.

```sh
npm ci --ignore-scripts
node --test scripts/*.test.mjs
mkdir -p .release-manifests
node scripts/prepare-pintostalk-1.13.4.mjs .release-manifests/replay-check
npm run codegen beanstalk
node_modules/.bin/graph build --output-dir .release-manifests/build-pintostalk-1.13.4 .release-manifests/replay-check/pintostalk-1.13.4.yaml
node scripts/package-pintostalk-1.13.4.mjs
```

The expected CID is `QmSsyYxM9nJi5wsQM21Ej6AWGpb4oLY1dhxNgF5GSrLnwC`. Stop on a different CID. The pull-request workflow only compiles, tests and compares the build. A push of the reviewed commit to `release/pintostalk-1.13.4` also pins the package to Ormi IPFS and reads every file back. This does not register a subgraph. Confirm workspace access and billing before starting an isolated Base index. Keep the fallback in service.

## Check the reward history

Set `PINTO_PARENT_URL` to the existing Pintostalk Fast 1.13.1 endpoint, `PINTO_REPLAY_URL` to the candidate, and `BASE_RPC_URL` to a Base endpoint with historical receipts. Keep the parent available for these checks. Use the CID above as `REPLAY_CID`. Run the following command after block 75,630,781 and again through the public route after cutover.

```sh
node scripts/check-replay-rewards.mjs "$REPLAY_CID"
```

The [16 receipt references](../scripts/pintostalk-reward-evidence.json) identify eight self-tips and eight later payments. At each self-tip the old index saved only the operator side. The check confirms that delta against the blocks on either side of the event. It adjusts only the expected publisher balances for those five accounts. The replay derives both sides from the original events.

| Base block                | Accounts | Publisher and operator executions per side | Positive PINTO per side |
| ------------------------- | -------: | -----------------------------------------: | ----------------------: |
| 74,696,500 and 74,696,501 |       64 |                                      2,468 |            1,335.251128 |
| 75,630,781                |       65 |                                      2,476 |            1,383.251128 |

The validator checks each account across all six counters and requires canonical IDs and all 15 missing Farmer relationships. Only the legacy source has 65 rows at the first checkpoint. The last checkpoint includes one new operator. An aggregate match alone is insufficient.

## Prepare a diagnostic build

Use a clean checkout with Node 22 and a fresh output directory.

```sh
npm ci --ignore-scripts
node --test scripts/prepare-release.test.mjs scripts/add-blueprints.test.mjs scripts/prepare-pintostalk-replay.test.mjs scripts/check-pintostalk-history.test.mjs
mkdir -p .release-manifests
node scripts/prepare-pintostalk-replay.mjs .release-manifests/replay-13974
npm run codegen beanstalk
node_modules/.bin/graph build --output-dir .release-manifests/build-replay-13974 .release-manifests/replay-13974/pintostalk-replay.yaml
```

Only `pintostalk-replay.yaml` includes the complete set of replay sources. The other manifests in that directory are intermediate output from the shared generator. These steps compile locally. They do not upload anything or run an indexer.

The replay starts at block 22,622,961 with the existing Base mappings. It applies the Auto Convert and Tractor source boundaries from the two releases. It omits both the late graft and the one-off `RepairRewards` handler, which expects inherited 1.13.1 rows. The diagnostic build retains the source initializer's version. Never use it as the production 1.13.3 deployment.

## Validate an isolated replay

Run a separately approved historical replay against a Base source with complete receipts. Keep public traffic on the existing route during verification. A successful build does not establish that the provider returned the missing logs.

1. First stop just beyond block 47,808,826. Verify the source returned the transaction above, including the Sunrise, transfer, Incentivization and Field 0 TemperatureChange logs. If the receipt or any handler output is missing, investigate the provider, filters and mapping before continuing. Do not synthesize a Season or add a running offset.
2. At the end of each of Seasons 13,973 through 13,976 compare `Season.beans` with `Season.beanHourlySnapshot.supply` on the Pinto token index. Use the last block before the next Sunrise. Compare the Field hourly Temperature with `maxTemperature()` at that same block in units of 10⁻⁶ percentage points. The receipt for 13,974 records 7,316,018 raw incentive units and a 500,000 raw Temperature increase.
3. Compare the opening market cap with the Sunrise price times opening PINTO supply in human units. Compare Pod Rate with unharvestable Pods divided by PINTO supply immediately before Sunrise. Later mints, burns and Sows can change closing balances. Repeat these checks on recent complete Seasons and inspect the intervening history for gaps.
4. At blocks 74,696,500, 74,696,501 and 75,630,781 reconcile Tractor balances by account, reward type and token against the receipts. Confirm the seven new Blueprint emitters, canonical keys and Farmer relations. A full replay creates Farmers at their original events. The old migration's malformed pre-repair IDs and Farmer creation blocks are specific to the graft, so a fresh build needs separate acceptance evidence. Investigate any difference in reward totals, including publisher and operator being the same account.
5. Keep this diagnostic build isolated. Any production release needs its own verified release ID and deployment CID, replay-specific reward checks, a separate routing review, healthy indexing, two advancing samples within 50 blocks of Base head and a recent Sunrise. Recheck public routes after restart before retiring the fallback.

## Check a running replay

Use an approved isolated deployment. Supply its HTTPS query endpoint in `PINTO_REPLAY_URL`, a separate Pinto token index in `PINTO_TOKEN_INDEX_URL`, and a Base archive endpoint in `BASE_RPC_URL`. Set `REPLAY_CID` to the expected deployment CID from the independent build or provider record. Keep the endpoints private.

As soon as the replay passes block 47,808,826, check the two adjacent Season and Field records against PINTO supply and the contract's Max Temperature. This also verifies the incentive, Temperature change, market cap and opening Pod Rate. A failure identifies a checkpoint to investigate against the receipt in step 1.

```sh
node scripts/check-pintostalk-history.mjs sunrise "$REPLAY_CID"
```

After the replay has passed Season 13,976, compare the recorded supply for **every Season** from 13,973 through the last complete Season. It reads in pages of 500 at a common close and checks consecutive Season and Field records, Temperature changes and Pod Rate against each previous close. It verifies closing Max Temperature against Base. At the latest Sunrise it checks opening supply, market cap, Temperature and Pod Rate again. It fails on deployment drift or missing data. Repeat once the replay catches up.

```sh
node scripts/check-pintostalk-history.mjs history "$REPLAY_CID"
```

The market cap uses supply when the Incentivization handler runs. If the incentive alone does not reconcile the supply change or the block-end supply gives a different market cap, the validator reads PINTO transfers and Pinto incentive and internal credit events for that block. It requires a matching mint and checks both block boundaries against Base. For example, [Season 18,395](https://basescan.org/tx/0xf3b1c56eb0f175fc6c888212399dfcfc3499a7df33bcc624e2f838b48d1d4e34#eventlog) recorded the cap at log 112 before a burn at log 162. Use a Base archive endpoint supporting historical contract calls and single-block log queries.

Both commands issue read-only queries. They do not start indexing or approve a cutover. A passing comparison covers only the reported range. The receipt, reward, freshness and public routing checks above remain separate.
