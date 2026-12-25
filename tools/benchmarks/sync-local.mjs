import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const benchDir = resolve(process.env.LITHONO_BENCHMARKS_DIR ?? join(homedir(), 'Sites/lithono-benchmarks'));
const restore = process.argv.includes('--restore');
const adapterPaths = [
  'benchmarks/framework-ssr/adapters/lithono',
  'benchmarks/streaming/lithono',
];
const cacheDir = join(benchDir, '.cache/lithono-local');

function run(command, args, cwd = benchDir, env = process.env) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

function bunArgs(args) {
  const hasExactBun =
    spawnSync('bun', ['--version'], { encoding: 'utf8' }).stdout?.trim() === '1.4.2';
  return hasExactBun ? ['bun', args] : ['mise', ['exec', 'bun@1.4.2', '--', 'bun', ...args]];
}

if (!existsSync(benchDir)) {
  throw new Error(
    `Benchmark fork not found at ${benchDir}. Set LITHONO_BENCHMARKS_DIR or clone Proa-Labs/framework-benchmarks there.`
  );
}

if (restore) {
  console.log(`Restoring published npm lithono in ${benchDir}...`);
  const checkoutPaths = [
    ...adapterPaths.map((p) => `${p}/package.json`),
    'bun.lock',
  ];
  run('git', ['checkout', '--', ...checkoutPaths], benchDir);
  rmSync(cacheDir, { recursive: true, force: true });
  const [cmd, args] = bunArgs(['install', '--frozen-lockfile']);
  run(cmd, args, benchDir);
  for (const rel of adapterPaths) {
    const [bCmd, bArgs] = bunArgs(['run', 'build']);
    run(bCmd, bArgs, join(benchDir, rel));
  }
  console.log('Restored pinned npm lithono and rebuilt Lithono benchmark adapters.');
} else {
  console.log('Building packages/lithono in lithono-release...');
  run('pnpm', ['--filter', 'lithono', 'build'], root);
  rmSync(cacheDir, { recursive: true, force: true });
  mkdirSync(cacheDir, { recursive: true });
  run('pnpm', ['pack', '--pack-destination', cacheDir], join(root, 'packages/lithono'));
  const tgz = readdirSync(cacheDir).find((file) => file.startsWith('lithono-') && file.endsWith('.tgz'));
  if (!tgz) throw new Error(`Packed lithono tarball not found in ${cacheDir}`);
  const tarballPath = join(cacheDir, tgz);
  for (const rel of adapterPaths) {
    const pkgPath = join(benchDir, rel, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.dependencies.lithono = `file:${tarballPath}`;
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  const [cmd, args] = bunArgs(['install']);
  run(cmd, args, benchDir);
  for (const rel of adapterPaths) {
    const [bCmd, bArgs] = bunArgs(['run', 'build']);
    run(bCmd, bArgs, join(benchDir, rel));
  }
  console.log(`Synced local lithono tarball (${tarballPath}) and rebuilt Lithono benchmark adapters.`);
}
