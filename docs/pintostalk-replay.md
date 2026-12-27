# Replaying the missing Pinto Sunrise

The [Season 13,974 Sunrise](https://basescan.org/tx/0xb4273889f50503b09e15625f9ee641adaed413c16e7c4e15cd30db3d3c2c4847#eventlog) occurred in Base block 47,808,826. The public Pintostalk history skipped that Season. The 1.13.3 manifest grafts from block 74,696,500, so a gap in the base deployment would survive that migration. The root cause of the skipped block is unknown.

## Prepare a diagnostic build

Use a clean checkout with Node 22 and a fresh output directory.

```sh
npm ci --ignore-scripts
node --test scripts/prepare-release.test.mjs scripts/add-blueprints.test.mjs scripts/prepare-pintostalk-replay.test.mjs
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
