// Shared offline file hashing and manifest rendering. No pinning, registration or deployment.
import { UnixFS } from "ipfs-unixfs";
import { encode } from "@ipld/dag-pb";
import { CID } from "multiformats/cid";
import { sha256 } from "multiformats/hashes/sha2";
import fs from "node:fs";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import YAML from "yaml";

export async function hash(file) {
  const data = fs.readFileSync(file);
  assert.ok(data.length <= 262144, file + " exceeds single chunk");
  const node = encode({ Data: new UnixFS({ type: "file", data }).marshal(), Links: [] });
  return CID.createV0(await sha256.digest(node)).toString();
}

export async function render(folder) {
  const base = fs.realpathSync(folder) + sep;
  const m = YAML.parse(fs.readFileSync(folder + "/subgraph.yaml", "utf8"));
  const files = {};
  async function walk(y) {
    if (!y || typeof y !== "object") return;
    for (const [k, v] of Object.entries(y)) {
      if (k === "file") {
        assert.equal(typeof v, "string", "Expected a local compiled artifact");
        const file = fs.realpathSync(resolve(folder, v));
        assert.ok(file.startsWith(base) && /\.(wasm|graphql|json)$/.test(file), "Unexpected compiled artifact");
        const cid = await hash(file);
        files[cid] = file;
        y[k] = { "/": "/ipfs/" + cid };
      } else await walk(v);
    }
  }
  await walk(m);
  return { m, files };
}
