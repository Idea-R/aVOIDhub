/**
 * Soak run: plays many seeds without a browser and checks that no run breaks a rule or gets stuck.
 *
 *   node verify/balance/soak/run.mjs [--seeds=3] [--from=5001] [--only=random/none] [--seconds=2400] [--jobs=4] [--out=folder]
 *   node verify/balance/soak/run.mjs --replay=folder/random-none-5003.json
 *
 * Each run is fixed by its player, aid and seed. A run with findings is written to --out with every command
 * and the step it was given on; --replay sends exactly those commands again. Exits 1 if anything was found.
 * 'sturdy' and 'maw' runs are helped by the harness so that they reach late regions; see worker.ts.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../..');
const args = Object.fromEntries(process.argv.slice(2).map(a => { const [k, ...v] = a.replace(/^--/, '').split('='); return [k, v.join('=')]; }));
const GROUPS = ['ordinary/none', 'slow/none', 'careless/none', 'random/none', 'ordinary/sturdy', 'random/sturdy', 'ordinary/maw', 'random/maw'];
const groups = args.only ? args.only.split(',') : GROUPS;
const seeds = Array.from({ length: Number(args.seeds || 3) }, (_, i) => Number(args.from || 5001) + i);
const seconds = Number(args.seconds || 2400), jobs = Math.max(1, Math.min(4, Number(args.jobs || 4)));

const bundle = mkdtempSync(join(tmpdir(), 'rail-soak-')), out = args.out ? resolve(args.out) : null, started = Date.now(), rows = [];
if (out) mkdirSync(out, { recursive: true });
try {
  await build({ configFile: false, root, logLevel: 'error', build: { ssr: join(here, 'worker.ts'), outDir: bundle, emptyOutDir: true, copyPublicDir: false, target: 'node20',
    rollupOptions: { output: { entryFileNames: 'worker.mjs' } } } });
  const work = argv => new Promise((ok, fail) => {
    const child = spawn(process.execPath, [join(bundle, 'worker.mjs'), ...argv], { stdio: ['ignore', 'pipe', 'inherit'] });
    let text = '';
    child.stdout.on('data', d => { text += d; });
    child.on('error', fail);
    child.on('close', code => { if (code) fail(new Error(`worker exited ${code}: ${argv[0].slice(0, 200)}`)); else { rows.push(...text.trim().split('\n').map(l => JSON.parse(l))); ok(); } });
  });
  if (args.replay) await work(['replay', resolve(args.replay)]);
  else {
    const queue = groups.flatMap(g => { const [player, aid] = g.split('/'); return seeds.map(seed => [{ player, aid, seed, seconds }]); });
    await Promise.all(Array.from({ length: jobs }, async () => { while (queue.length) await work([JSON.stringify(queue.shift())]); }));
  }
} finally { rmSync(bundle, { recursive: true, force: true }); }

rows.sort((a, b) => `${a.player}/${a.aid}/${a.seed}`.localeCompare(`${b.player}/${b.aid}/${b.seed}`));
const add = (into, from) => { for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n; return into; };
const table = [];
for (const g of new Set(rows.map(r => `${r.player}/${r.aid}`))) {
  const r = rows.filter(x => `${x.player}/${x.aid}` === g), ends = {};
  for (const x of r) add(ends, { [x.end]: 1 });
  table.push({ group: g, runs: r.length, simHours: +(r.reduce((a, x) => a + x.seconds, 0) / 3600).toFixed(2), furthest: Math.max(...r.map(x => x.col)), withFindings: r.filter(x => x.findings.length).length, ends: Object.entries(ends).map(([k, n]) => `${n} ${k}`).join('; ') });
}
console.table(table);
console.log('commands', JSON.stringify(rows.reduce((a, r) => add(a, r.used), {})));
console.log('seen', JSON.stringify(rows.reduce((a, r) => add(a, r.seen), {})));
const bad = rows.filter(r => r.findings.length), rules = {};
for (const r of bad) {
  for (const f of r.findings) (rules[f.rule] ??= []).push(`${r.player}/${r.aid} ${r.seed} @step ${f.step} t=${f.t}s c${f.col} ${f.phase}: ${f.detail}${f.times > 1 ? ` (x${f.times})` : ''}`);
  if (out) writeFileSync(join(out, `${r.player}-${r.aid}-${r.seed}.json`), JSON.stringify({ player: r.player, aid: r.aid, seed: r.seed, limit: r.limit, findings: r.findings, actions: r.actions }));
}
for (const [rule, list] of Object.entries(rules)) { console.log(`\n${rule}: ${list.length} runs`); for (const l of list.slice(0, Number(args.show || 5))) console.log(`  ${l}`); }
console.log(`\n${rows.length} runs, ${(rows.reduce((a, r) => a + r.seconds, 0) / 3600).toFixed(1)} h simulated, ${bad.length} with findings, ${((Date.now() - started) / 1000).toFixed(0)}s wall`);
process.exitCode = bad.length ? 1 : 0;
