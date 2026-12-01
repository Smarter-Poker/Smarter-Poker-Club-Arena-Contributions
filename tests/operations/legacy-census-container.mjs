// Isolated required qualification, never a production host or game operation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureQualificationImage } from './qualification-image.mjs';
import {
  LEGACY_CENSUS_LOCK_NAME,
  buildLegacyCensusDockerArgs,
  withLegacyCensusLock,
} from './legacy-census-isolation.mjs';

const image =
  'node:22-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5';
const witness = randomUUID();
const name = `legacy-census-qualification-${witness}`;
const label = 'smarter-poker.test.legacy-census';
const files = [
  ['../../server/scripts/legacy-engine-checkpoint.mjs', 'legacy-engine-checkpoint.mjs'],
  ['legacy-census-projection.mjs', 'legacy-census-projection.mjs'],
  ['legacy-census-loaded.mjs', 'legacy-census-loaded.mjs'],
  ['legacy-census-interruption.mjs', 'legacy-census-interruption.mjs'],
];
const optionalTarget = new URL('legacy-census-interruption-target.mjs', import.meta.url);
if (existsSync(optionalTarget))
  files.push(['legacy-census-interruption-target.mjs', 'legacy-census-interruption-target.mjs']);
const mounts = files.flatMap(([relative, target]) => {
  const source = fileURLToPath(new URL(relative, import.meta.url));
  assert.ok(existsSync(source), `qualification source missing: ${target}`);
  return ['--mount', `type=bind,source=${source},target=/fixture/${target},readonly`];
});
const program = `
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const os=require('node:os');
assert.equal(process.version,'v22.23.2');
assert.equal(process.platform,'linux');
const deadline=Date.now()+170000;
const results={};
const transientRe=/native census deadline exhausted|unchanged census work allowance exceeded/i;
const pause=(ms)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
for(const scenario of ['projection','interruption','loaded']) {
  const runOnce=()=>{
    const budget=Math.min(65000,deadline-Date.now());
    assert.ok(budget>0,'native qualification deadline');
    return spawnSync(process.execPath,['--max-old-space-size=6144','/fixture/legacy-census-'+scenario+'.mjs','file:///fixture/legacy-engine-checkpoint.mjs'],{
      encoding:'utf8',timeout:budget,killSignal:'SIGKILL',maxBuffer:262144,
      env:{PATH:process.env.PATH,TMPDIR:'/tmp',TZ:'UTC'}
    });
  };
  let child=runOnce();
  if(scenario==='loaded'&&child.error===undefined&&child.signal===null&&child.status!==0&&transientRe.test(String(child.stderr||''))) {
    const loads=os.loadavg().map((n)=>n.toFixed(2)).join(',');
    process.stderr.write('[legacy-census] loaded missed 30000ms deadline on attempt 1 (loadavg='+loads+'); running one isolated retry\\n');
    pause(1500);
    child=runOnce();
  }
  assert.equal(child.error,undefined,scenario+': '+child.error);
  assert.equal(child.signal,null,scenario+': '+child.signal);
  assert.equal(child.status,0,scenario+': '+child.stderr);
  results[scenario]=JSON.parse(child.stdout.trim());
  assert.equal(results[scenario].ok,true,scenario+': native proof did not pass');
}
console.log(JSON.stringify({ok:true,nativeVersion:process.version,platform:process.platform,results}));
`;
// Fetched here, with its own bounded retries, so the registry is never on the proof's clock.
ensureQualificationImage(image);
const dockerArgs = buildLegacyCensusDockerArgs({
  command: [
    'run',
    // Never pull on the proof's clock; ensureQualificationImage fetched it above.
    '--pull',
    'never',
  ],
  name,
  label,
  witness,
  mounts,
  image,
  program,
});
const lockPath = join(tmpdir(), LEGACY_CENSUS_LOCK_NAME);
let result;
withLegacyCensusLock(
  lockPath,
  () => {
    try {
      result = spawnSync('docker', dockerArgs, {
        encoding: 'utf8',
        timeout: 190000,
        killSignal: 'SIGKILL',
        maxBuffer: 524288,
      });
    } finally {
      const owned = spawnSync(
        'docker',
        ['inspect', '--format', `{{index .Config.Labels "${label}"}}`, name],
        { encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL' }
      );
      if (owned.status === 0) {
        assert.equal(owned.stdout.trim(), witness, 'qualification container ownership changed');
        const removed = spawnSync('docker', ['rm', '-f', name], {
          encoding: 'utf8',
          timeout: 10000,
          killSignal: 'SIGKILL',
        });
        assert.equal(removed.status, 0, removed.stderr);
      } else {
        assert.equal(owned.error, undefined, 'qualification cleanup observation unavailable');
        assert.match(
          owned.stderr,
          /No such (?:object|container)/i,
          'qualification cleanup outcome unknown'
        );
      }
    }
  },
  { witness }
);
assert.equal(result.error, undefined, String(result.error));
assert.equal(result.signal, null, result.stderr);
assert.equal(result.status, 0, result.stderr);
const receipt = JSON.parse(result.stdout.trim());
assert.equal(receipt.ok, true);
console.log(JSON.stringify({ ...receipt, image }));
