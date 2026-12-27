/**
 * Zone-two balance probe. Bundles the current sim once, so later edits cannot change a run in
 * progress, then plays the seeds across at most 6 child processes.
 *
 *   node verify/balance/run.mjs [--policy=ordinary|slow|careless|all] [--set=tuning|heldout|both]
 *                               [--seeds=1,2,3] [--col=80] [--seconds=2400] [--jobs=6] [--json=file] [--heed]
 *
 * --heed: scripted players act on the Iron Wagon notice. Use --col=99 to include that fight.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=')]; }));
// Fixed before any tuning. The first five are the seeds of the September recovery probe.
const SETS = {
  tuning: [12345, 42, 2026, 7331, 91, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014, 1015, 1016, 1017, 1018, 1019],
  heldout: [2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024],
};
const sets = args.seeds ? { custom: args.seeds.split(',').map(Number) }
  : !args.set || args.set === 'both' ? SETS : { [args.set]: SETS[args.set] };
const policies = !args.policy || args.policy === 'all' ? ['ordinary', 'slow', 'careless'] : [args.policy];
const col = args.col ?? '80', seconds = args.seconds ?? '2400', jobs = Math.max(1, Math.min(6, Number(args.jobs ?? 6)));

const hash = f => createHash('sha256').update(readFileSync(join(root, f))).digest('hex').slice(0, 10);
const sources = Object.fromEntries(['src/core/config.ts', 'src/sim/waves.ts', 'src/sim/expedition.ts', 'src/sim/bosses.ts', 'verify/balance/player.ts'].map(f => [f, hash(f)]));
const out = mkdtempSync(join(tmpdir(), 'rail-balance-'));
const started = Date.now();
const rows = [];
try {
  await build({ configFile: false, root, logLevel: 'error', build: { ssr: join(here, 'worker.ts'), outDir: out, emptyOutDir: true, copyPublicDir: false, target: 'node20',
    rollupOptions: { output: { entryFileNames: 'worker.mjs' } } } });
  const queue = policies.flatMap(policy => Object.values(sets).flat().map(seed => ({ policy, seed })));
  const play = ({ policy, seed }) => new Promise((ok, fail) => {
    const child = spawn(process.execPath, [join(out, 'worker.mjs'), policy, col, seconds, 'heed' in args ? 'heed' : '-', String(seed)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', d => { text += d; });
    child.on('error', fail);
    child.on('close', code => { if (code) fail(new Error(`seed ${seed} (${policy}) exited ${code}`)); else { rows.push(JSON.parse(text)); ok(); } });
  });
  await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length) await play(queue.shift()); }));
} finally { rmSync(out, { recursive: true, force: true }); }

const median = xs => { const a = xs.filter(x => x !== null).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
const summary = [];
for (const policy of policies) for (const [set, seeds] of Object.entries(sets)) {
  const r = seeds.map(seed => rows.find(x => x.seed === seed && x.policy === policy));
  console.log(`\n${policy} / ${set}`);
  for (const x of r) {
    const f = x.firstLoss, st = Object.entries(x.starved).map(([k, v]) => `${k}@${v.t}s/c${v.col}(${v.seconds}s)`).join(' ');
    console.log(`${String(x.seed).padStart(6)} ${x.reached ? 'REACHED' : 'failed '} c${x.col} ${x.seconds}s left ${x.carsLeft} lost ${x.carsLost} (z2 ${x.carsLostZone2}) `
      + `first ${f ? `${f.type}/${f.source}@${f.t}s/c${f.col}` : '-'} void ${x.minVoid}/z2 ${x.minVoidZone2} starved ${st || '-'}${x.defeat ? ` :: ${x.defeat}` : ''}`);
  }
  summary.push({ policy, set, runs: r.length, enteredZone2: r.filter(x => x.zone2).length, reached: r.filter(x => x.reached).length,
    crashed: r.filter(x => x.crash).length, noZone2Loss: r.filter(x => x.reached && x.carsLostZone2 === 0).length, z2CarsLost: r.reduce((a, x) => a + x.carsLostZone2, 0),
    z1CarsLost: r.reduce((a, x) => a + x.carsLostZone1, 0), medianCarsLeft: median(r.map(x => x.carsLeft)),
    coalOut: r.filter(x => x.starved.coal).length, ammoOut: r.filter(x => x.starved.ammo).length, medianMinVoidZ2: median(r.map(x => x.minVoidZone2)) });
}
console.table(summary);
const wagon = policies.flatMap(policy => Object.entries(sets).map(([set, seeds]) => {
  const f = rows.filter(r => r.policy === policy && seeds.includes(r.seed)).flatMap(r => r.fights).filter(x => x.type === 'boss_wagon');
  const n = o => f.filter(x => x.outcome === o).length;
  const share = (a, k) => { const t = f.reduce((s, x) => s + Object.values(x[a]).reduce((p, q) => p + q, 0), 0); return t ? Math.round(100 * f.reduce((s, x) => s + (x[a][k] ?? 0), 0) / t) : 0; };
  return { policy, set, fights: f.length, killed: n('killed'), outran: n('outran'), defeat: n('defeat'), noCannon: f.filter(x => !x.start.cannon).length,
    hurtLoco: f.filter(x => x.start.loco < x.start.locoMax * 0.7).length, medianSeconds: median(f.map(x => x.seconds)), 'gun%': share('damage', 'shell'), 'ram%': share('damage', 'bossRam'), 'gun% on loco': share('loco', 'shell') };
}));
if (wagon.some(w => w.fights)) { console.log('Iron Wagon fights'); console.table(wagon); }
console.log(`end column ${col}; ${((Date.now() - started) / 1000).toFixed(0)}s wall; sources ${JSON.stringify(sources)}`);
console.log('Scripted-player results are not human win rates.');
if (args.json) writeFileSync(args.json, JSON.stringify({ sources, col, summary, rows }, null, 1));
