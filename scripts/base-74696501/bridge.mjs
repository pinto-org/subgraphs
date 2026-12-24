// Compile in a private staging directory. Do not edit the main Exchange schema:
// the live 1.3.0 endpoint returns a scalar Trade.account and has no Account rows.
import assert from "node:assert/strict";
import {copyFileSync,cpSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
import YAML from "yaml";
const out = ".release-manifests/bridge";
const src = out + "/src/subgraphs/basin";
const source = ".release-manifests/base-74696501/basin.yaml";
const graph = resolve("node_modules/.bin/graph");
const m = YAML.parse(readFileSync(source,"utf8"));
const cut = 69998926;
const aquifer = m.dataSources.find(d=>d.name === "Aquifer");
assert.equal(aquifer.context.pintoUpgradeBlock.data, String(cut));
assert.equal(aquifer.context.pintoStable2Address.data, "0xdea2f49b2db14c1bc30685529ff09251ef342397");
assert.equal(aquifer.context.pintoPriceAddress.data,"0x38675f7ea2416f3214c4a83215d11ebdb0230838");
mkdirSync(out);
cpSync("src/core",out+"/src/core",{recursive:true});
for (const sub of ["src","manifests"]) cpSync("src/subgraphs/basin/"+sub,src+"/"+sub,{recursive:true});
copyFileSync("scripts/base-74696501/bridge-context.ts",out+"/src/core/constants/PintoRelease.ts");
const schema=readFileSync("src/subgraphs/basin/schema.graphql","utf8");
assert.equal(schema.match(/account: Account!/g)?.length,1);
const compatible=schema.replace(/type Account @entity \{[^}]+\}\n\n/,"").replace("account: Account!", "account: Bytes!");
assert.ok(!/type Account @entity|account: Account!/.test(compatible));
writeFileSync(src+"/schema.graphql", compatible);
for (const file of ["handlers/WellHandler.ts","utils/Exchange.ts"]) {
  const path=src+"/src/"+file;
  const code=readFileSync(path,"utf8");
  const calls=code.match(/^  loadOrCreateAccount\(event.transaction.from\);$/gm);
  assert.equal(calls?.length,file.startsWith("handlers")?1:2);
  writeFileSync(path,code.replace(/^import \{ loadOrCreateAccount \} from "\.\.\/entities\/Account";\n/m,"")
                         .replace(/^  loadOrCreateAccount\(event.transaction.from\);\n/gm,""));
}
m.graft={base:"Qma5t3YrguaP1FoghKZs2fMtXuVbpgGThSvR3gqASsZPQW",block:cut-1};
const hook=m.dataSources.at(-1);
assert.equal(hook.name,"PumpRelease");
hook.context.expectedVersion.data="1.3.0";
hook.source.startBlock=hook.source.endBlock=cut;
// Match the names and order of the existing data sources and Well template.
const auto=m.dataSources.shift();
assert.equal(auto.name,"AutoConvert");
assert.equal(auto.source.startBlock,cut);
m.dataSources.splice(-1,0,auto);
assert.deepEqual(m.dataSources.slice(0,5).map(d=>d.name),["InitVersion","InitInit","Aquifer","BeanstalkEvents","LegacySilo-PintoLaunch-PintoPI13"]);
assert.deepEqual(m.templates.map(t=>t.name),["Well"]);
const manifest=YAML.stringify(m).replaceAll("../../src/","./src/");
writeFileSync(out+"/bridge.yaml",manifest);
execFileSync(graph,["codegen","--output-dir",src+"/generated",src+"/manifests/codegen-abis.yaml"],{stdio:'inherit'});
execFileSync(graph,["build","--output-dir",".release-manifests/build-bridge",out+"/bridge.yaml"],{stdio:'inherit'});
