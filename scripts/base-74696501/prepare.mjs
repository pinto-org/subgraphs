import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from 'yaml';
import { prepareRelease } from '../prepare-release.mjs';
import { addBlueprints, BLUEPRINT_START_BLOCK } from '../add-blueprints.mjs';

const output = '.release-manifests/base-74696501';
const block = 74696501;
assert.equal(block, BLUEPRINT_START_BLOCK);
const usdc = '0x3e1133ac082716ddc3114bbefeed8b1731ea9cb1';
const boreMap = [
  ['0xcce5e2be5a9cabe720c74f9109882efd53b9aa9c', usdc],
  ['0x613865ad9d67d284a0985a5b7d7574058458e558', '0x3e111115a82df6190e36adf0d552880663a4dbf1'],
  ['0x708cc27c9ea9f9bad6d9b43261d27730d4904b68', '0x3e11226fe3d85142b734abce6e58918d5828d1b4'],
  ['0x06755615792fb9a6dff4196012302bb2bccd1263', usdc]
];
const proof = {
  pintoPumpUpgradeBlock: { type: 'BigInt', data: String(block) },
  pintoPumpUpgradeTx: { type: 'Bytes', data: '0xdf9864c812293a967230d3d028852c90c27790adea49e802008f3c9ee5338a79' },
  pintoPumpBoredWells: { type: 'String', data: boreMap.map(p => p.join('=')).join(',') }
};
mkdirSync('.release-manifests', { recursive: true });
await prepareRelease('scripts/release.base-auto-convert.json', output);
for (const project of ['beanstalk', 'basin']) {
  const file = output + '/' + project + '.yaml';
  const m = YAML.parse(readFileSync(file, 'utf8'));
  const isExchange = project === 'basin';
  const version = structuredClone(m.dataSources.find(s => s.name === 'InitVersion'));
  assert.deepEqual(version.mapping.blockHandlers[0].filter, {kind:'once'});
  version.name = isExchange ? 'PumpRelease' : 'RepairRewards';
  version.source.startBlock = version.source.endBlock = block;
  version.mapping.file = '../../src/subgraphs/' + project + '/src/handlers/' + version.name + '.ts';
  version.mapping.blockHandlers[0].handler = isExchange ? 'handlePumpRelease' : 'repairRewards';
  version.mapping.entities = isExchange ? ['Version'] : ['Version','Farmer','TractorReward'];
  m.features = ['grafting'];
  m.graft = {
    base: isExchange ? 'QmZJPH2uihLjC78AexbyjHRP1T9Rtw5rmNU63rwXprMBix' : 'QmVcRqDBDUY2tEBQMzNhjscGy34UZGW6B9wGF3v3YoBPUp',
    block: block - 1
  };
  if (isExchange) {
    const aquifer = m.dataSources.find(s => s.name === 'Aquifer');
    assert.equal(aquifer.source.address.toLowerCase(), '0xba51aa60b3b8d9a36cc748a62aa56801060183f8');
    assert.ok(boreMap.every(([a,b]) => /^0x[0-9a-f]{40}$/.test(a) && aquifer.context.pintoBoredWells.data.includes('=' + b)));
    assert.equal(new Set(boreMap.map(([a]) => a)).size, 4);
    aquifer.context = {...aquifer.context, ...proof};
    version.context = {expectedVersion:{type:'String',data:'1.4.1'}};
  } else {
    addBlueprints(m);
  }
  m.dataSources.push(version);
  assert.ok(m.dataSources.every(d => d.network === 'base' && d.mapping.apiVersion === '0.0.7'));
  assert.equal(m.indexerHints.prune, 'never');
  writeFileSync(file,YAML.stringify(m));
}
