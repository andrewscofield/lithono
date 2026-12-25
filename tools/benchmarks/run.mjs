import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const benchDir = resolve(process.env.LITHONO_BENCHMARKS_DIR ?? join(homedir(), 'Sites/lithono-benchmarks'));
const rawArgs = process.argv.slice(2);
const suite = rawArgs[0] && !rawArgs[0].startsWith('--') ? rawArgs[0] : 'all';

function hasFlag(name) {
  return rawArgs.includes(name);
}

function optionValue(name) {
  const idx = rawArgs.indexOf(name);
  return idx >= 0 && rawArgs[idx + 1] && !rawArgs[idx + 1].startsWith('--')
    ? rawArgs[idx + 1]
    : undefined;
}

if (!existsSync(benchDir)) {
  throw new Error(
    `Benchmark fork not found at ${benchDir}. Set LITHONO_BENCHMARKS_DIR or clone Proa-Labs/framework-benchmarks there.`
  );
}

const smoke = hasFlag('--smoke');
const parityOnly = hasFlag('--parity-only');
const useLocal = hasFlag('--local');
const noBuild = hasFlag('--no-build');
const runtime = optionValue('--runtime') ?? 'default';
const workloads = optionValue('--workloads');
const out = optionValue('--out');

const lithonoEnginesFor = (includeNodeByDefault = false) => {
  if (runtime === 'bun') return ['lithono'];
  if (runtime === 'workerd') return ['lithono-workerd'];
  if (runtime === 'node') return ['lithono-node'];
  if (runtime === 'all') return ['lithono', 'lithono-workerd', 'lithono-node'];
  return includeNodeByDefault
    ? ['lithono', 'lithono-workerd', 'lithono-node']
    : ['lithono', 'lithono-workerd'];
};

function run(command, args, cwd = benchDir) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: process.env });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

function runBun(args) {
  const hasExactBun =
    spawnSync('bun', ['--version'], { encoding: 'utf8' }).stdout?.trim() === '1.4.2';
  if (hasExactBun) {
    run('bun', args, benchDir);
  } else {
    run('mise', ['exec', 'bun@1.4.2', '--', 'bun', ...args], benchDir);
  }
}

if (useLocal) {
  run('node', [join(root, 'tools/benchmarks/sync-local.mjs')], root);
}

const suites = suite === 'all' ? ['ssr', 'streaming', 'cold-start'] : [suite];

for (const current of suites) {
  if (current === 'ssr') {
    const engines = [...lithonoEnginesFor(false), 'nextjs', 'sveltekit', 'astro'];
    const args = ['benchmarks/framework-ssr/run.ts', '--engines', engines.join(',')];
    if (noBuild) args.push('--no-build');
    if (parityOnly) args.push('--parity-only');
    if (smoke) args.push('--smoke');
    if (workloads) args.push('--workloads', workloads);
    if (out && suites.length === 1) args.push('--out', out);
    else if (smoke) args.push('--out', 'benchmarks/framework-ssr/results/local/smoke.json');
    else if (!parityOnly) args.push('--out', 'benchmarks/framework-ssr/results/local/latest-js-cohort.json');
    runBun(args);
  } else if (current === 'streaming') {
    const streamingLithono = lithonoEnginesFor(false).filter((e) => e !== 'lithono-node');
    const engines = [...streamingLithono, 'react', 'marko'];
    const args = ['benchmarks/streaming/run.mjs', '--engines', engines.join(',')];
    if (noBuild) args.push('--no-build');
    if (smoke) {
      args.push('--rates', '20,50', '--duration', '1', '--repeats', '1', '--warmup-requests', '4');
    }
    if (out && suites.length === 1) args.push('--out', out);
    else args.push('--out', `benchmarks/streaming/results/local/${smoke ? 'smoke' : 'latest-js-cohort'}.json`);
    runBun(args);
  } else if (current === 'cold-start') {
    const engines = [...lithonoEnginesFor(false), 'react', 'marko', 'sveltekit'];
    const args = ['benchmarks/cold-start/run.mjs', '--engines', engines.join(',')];
    if (noBuild) args.push('--no-build');
    if (smoke) {
      args.push('--starts', '2', '--warmup-starts', '1');
    } else {
      args.push('--starts', '15', '--warmup-starts', '2');
    }
    if (out && suites.length === 1) args.push('--out', out);
    else args.push('--out', `benchmarks/cold-start/results/local/${smoke ? 'smoke' : 'latest-js-cohort'}.json`);
    runBun(args);
  } else {
    throw new Error(`Unknown benchmark suite: ${current}. Expected ssr, streaming, cold-start, or all.`);
  }
}
