// Generate an isolated replay candidate. No deployment, graft, or mutations of existing manifests.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { prepareReplay } from "./prepare-pintostalk-replay.mjs";
import { checkManifest } from "./package-pintostalk-1.13.4.mjs";

export async function prepareCandidate(directory) {
  const replay = await prepareReplay(directory);
  const manifest = YAML.parse(await readFile(replay, "utf8"));
  const init = manifest.dataSources.find((s) => s.name === "InitVersion");
  const source = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../src/subgraphs/beanstalk/src/handlers/PintoReplay.ts"
  );
  init.mapping.file = relative(resolve(directory), source).split(sep).join("/");
  const check = structuredClone(init);
  check.name = "VerifySeasonHistory";
  check.source.startBlock = check.source.endBlock = 47808827;
  check.mapping.entities = ["Version", "Season", "FieldHourlySnapshot"];
  check.mapping.blockHandlers = [{ handler: "verifySeasonHistory", filter: { kind: "once" } }];
  manifest.dataSources.push(check);
  checkManifest(manifest);
  const path = resolve(directory, "pintostalk-1.13.4.yaml");
  await writeFile(path, YAML.stringify(manifest), { flag: "wx" });
  return path;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  assert.equal(process.argv.length, 3, "Usage: node scripts/prepare-pintostalk-1.13.4.mjs NEW_OUTPUT_DIRECTORY");
  console.log(await prepareCandidate(process.argv[2]));
}
