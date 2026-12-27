// Publish a pre-verified artifact to Ormi IPFS, with the manifest last.
// This does not register a hosted subgraph or change a route.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { packageReplay } from "./package-pintostalk-1.13.4.mjs";

const expected = "QmSsyYxM9nJi5wsQM21Ej6AWGpb4oLY1dhxNgF5GSrLnwC";
assert.deepEqual(process.argv.slice(2), [expected], "Pass the approved replay CID to publish");
const { cid, files } = await packageReplay();
assert.equal(cid, expected, "Unexpected build");
assert.equal(Object.keys(files).at(-1), expected, "Publish the manifest last");

function request(...args) {
  return execFileSync("curl", [
    "--fail",
    "--silent",
    "--show-error",
    "--max-time",
    "60",
    "--retry",
    "2",
    "--user-agent",
    "@graphprotocol/graph-cli@0.96.0",
    ...args
  ]);
}

const host = "https://api.subgraph.ormilabs.com/ipfs/";
for (const [id, file] of Object.entries(files)) {
  const result = request("--form", "file=@" + file, host + "add?pin=true&cid-version=0");
  assert.equal(JSON.parse(result.toString().trim().split("\n").at(-1)).Hash, id);
  assert.ok(request("--request", "POST", host + "cat?arg=" + id).equals(readFileSync(file)), "Readback failed " + id);
  console.log("Verified Ormi IPFS content", id);
}
