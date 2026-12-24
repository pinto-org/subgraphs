import {UnixFS} from 'ipfs-unixfs'
import {encode} from '@ipld/dag-pb'
import {CID} from 'multiformats/cid'
import {sha256} from 'multiformats/hashes/sha2'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import YAML from 'yaml'
export async function hash(file) {
  const data=fs.readFileSync(file)
  assert.ok(data.length<=262144,file+' exceeds single chunk')
  const node=encode({Data:new UnixFS({type:'file',data}).marshal(),Links:[]})
  return CID.createV0(await sha256.digest(node)).toString()
}
export async function render(folder){
 const m=YAML.parse(fs.readFileSync(folder+'/subgraph.yaml','utf8'))
 const files={}
 async function walk(y) {
   if (!y || typeof y!=='object') return
   for (const [k,v] of Object.entries(y)) {
     if(k==='file' && typeof v==='string'){
       const cid=await hash(folder+'/'+v); files[cid]=folder+'/'+v; y[k]={'/':'/ipfs/'+cid}
     } else await walk(v)
   }
 }
 await walk(m)
 return {m,files}
}

import jsYaml from "js-yaml";
import {execFileSync} from "node:child_process";
import {resolve} from "node:path";
const [kind, expected] = process.argv.slice(2);
assert.ok(['beanstalk','basin','bridge'].includes(kind));
const dir = '.release-manifests/build-'+kind;
const {m,files}=await render(dir);
const isBridge = kind === 'bridge';
const isStalk = kind === 'beanstalk';
assert.deepEqual(m.graft,{base: isStalk ? 'QmVcRqDBDUY2tEBQMzNhjscGy34UZGW6B9wGF3v3YoBPUp' : isBridge ? 'Qma5t3YrguaP1FoghKZs2fMtXuVbpgGThSvR3gqASsZPQW' : 'QmZJPH2uihLjC78AexbyjHRP1T9Rtw5rmNU63rwXprMBix',block:isBridge?69998925:74696500});
const sources=[...m.dataSources,...(m.templates||[])];
assert.ok(sources.every(d=>d.network==='base' && d.mapping.apiVersion==='0.0.7'));
assert.equal(new Set(sources.map(s=>s.name)).size,sources.length);
assert.ok(Object.values(files).every(f=>resolve(f).startsWith(resolve(dir)+'/') && /\.(wasm|graphql|json)$/.test(f)));
for(const f of Object.values(files)) if(f.endsWith('.wasm'))assert.ok(WebAssembly.validate(fs.readFileSync(f)),f);
const hook=m.dataSources.at(-1);
assert.equal(hook.source.startBlock,m.graft.block+1);
assert.equal(hook.source.endBlock,hook.source.startBlock);
assert.equal(hook.mapping.blockHandlers[0].filter.kind,'once');
if(isStalk){
  assert.equal(hook.name,'RepairRewards');
  const targets=sources.filter(s=>s.mapping.eventHandlers?.some(e=>e.handler==='handleOperatorReward'));
  assert.equal(new Set(targets.map(s=>s.source.address.toLowerCase())).size,10);
  assert.equal(targets.filter(s=>s.source.startBlock===74696501).length,7);
}else{
  const aquifer=sources.find(s=>s.name==='Aquifer');
  assert.equal(aquifer.context.pintoPumpBoredWells.data.split(',').length,4);
  assert.equal(m.templates.length,1);
  assert.equal(m.templates[0].name,'Well');
  const template=m.templates[0].mapping;
  assert.ok(template.eventHandlers.some(e=>e.handler==='handlePintoFeeBurned'));
  assert.ok(sources.some(s=>s.mapping.eventHandlers?.some(e=>e.handler==='handleAutoConvertWell')));
  assert.ok(fs.readFileSync(dir+'/schema.graphql','utf8').includes(isBridge?'account: Bytes!':'account: Account!'));
}
const manifest=dir+'/ipfs.yaml';
fs.writeFileSync(manifest,jsYaml.dump(m,{noRefs:true,sortKeys:true,lineWidth:100}));
assert.deepEqual(YAML.parse(fs.readFileSync(manifest,'utf8')),m);
const deployment=await hash(manifest);
files[deployment]=manifest;
console.log(kind,'verified',Object.keys(files).length,'unique files including deployment',deployment);
if(expected){
  assert.equal(deployment,expected,'Local and release manifests must match before publishing');
  const host='https://api.subgraph.ormilabs.com/ipfs/';
  function req(...args){
    return execFileSync('curl',['-fsS','--max-time','60','--retry','2','-A','@graphprotocol/graph-cli@0.96.0',...args]);
  }
  for(const [cid,path] of Object.entries(files)){
    const r=req('-F','file=@'+path,host+'add?pin=true&cid-version=0');
    assert.equal(JSON.parse(r.toString().trim().split('\n').at(-1)).Hash,cid);
    assert.ok(req('-X','POST',host+'cat?arg='+cid).equals(fs.readFileSync(path)),cid);
    console.log('Verified on Ormi IPFS',cid);
  }
  console.log('Ready for registration:',deployment);
}
