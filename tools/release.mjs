import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const VERSION_FILES = [
  'package.json',
  'packages/lithono/package.json',
  'packages/create-lithono/package.json',
  'packages/create-lithono/template/package.json',
];

function usage() {
  console.error(
    [
      'Usage: pnpm release <patch|minor|major|x.y.z> [--dry-run]',
      '',
      'Examples:',
      '  pnpm release patch            # bump patch, verify, commit + tag, publish to npm',
      '  pnpm release minor            # bump minor, verify, commit + tag, publish to npm',
      '  pnpm release major            # bump major, verify, commit + tag, publish to npm',
      '  pnpm release 0.1.1            # set explicit version, verify, commit + tag, publish to npm',
      '  pnpm release patch --dry-run  # run full verification and publish dry-run without changing files or git',
    ].join('\n'),
  );
}

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

function resolveNextVersion(currentVersion, target) {
  const parsed = parseSemver(currentVersion);
  if (!parsed) {
    throw new Error(`Current version "${currentVersion}" is not valid semver.`);
  }
  if (target === 'patch') return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  if (target === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
  if (target === 'major') return `${parsed.major + 1}.0.0`;
  if (parseSemver(target)) return target;
  throw new Error(`Invalid release target "${target}". Expected patch, minor, major, or x.y.z.`);
}

function git(args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    if (allowFailure) return null;
    throw error;
  }
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env });
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status ?? 'unknown'}): ${command} ${args.join(' ')}`);
  }
}

const rawArgs = process.argv.slice(2);
const dryRun = rawArgs.includes('--dry-run');
const positional = rawArgs.filter((arg) => arg !== '--dry-run');

if (positional.includes('--help') || positional.includes('-h')) {
  usage();
  process.exit(0);
}

if (positional.length > 1 || (!dryRun && positional.length === 0)) {
  usage();
  process.exit(1);
}

const target = positional[0] ?? null;
const lithonoPkg = JSON.parse(readFileSync(resolve(root, 'packages/lithono/package.json'), 'utf8'));
const currentVersion = lithonoPkg.version;
const nextVersion = target ? resolveNextVersion(currentVersion, target) : currentVersion;

if (target && nextVersion === currentVersion) {
  console.error(`Target version ${nextVersion} matches current version ${currentVersion}.`);
  process.exit(1);
}

if (dryRun) {
  if (target) {
    console.log(`[dry-run] Would bump lithono & create-lithono: ${currentVersion} -> ${nextVersion}`);
  } else {
    console.log(`[dry-run] Running release verification and publish dry-run for ${currentVersion}`);
  }
  run('pnpm', ['release:verify']);
  run('pnpm', ['--filter', 'lithono', 'publish', '--dry-run', '--no-git-checks']);
  run('pnpm', ['--filter', 'create-lithono', 'publish', '--dry-run', '--no-git-checks']);
  console.log(`[dry-run] Release dry-run passed${target ? ` (ready to release v${nextVersion})` : ''}.`);
  process.exit(0);
}

const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
if (branch !== 'master') {
  console.error(`Releases must be run from the "master" branch (current branch: "${branch}").`);
  process.exit(1);
}

const dirty = git(['status', '--porcelain']);
if (dirty) {
  console.error('Working tree is not clean. Commit or stash your changes before releasing.');
  process.exit(1);
}

const tag = `v${nextVersion}`;
if (git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { allowFailure: true })) {
  console.error(`Git tag "${tag}" already exists.`);
  process.exit(1);
}

const whoami = spawnSync('pnpm', ['whoami'], {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: process.env,
});
if (whoami.status !== 0) {
  console.error('pnpm is not authenticated with npm. Run "pnpm login" (not "npm login") and retry.');
  const detail = (whoami.stderr || whoami.stdout || '').trim();
  if (detail) console.error(detail);
  process.exit(1);
}
console.log(`Authenticated with npm via pnpm as: ${whoami.stdout.trim()}`);

const originals = new Map();
for (const rel of VERSION_FILES) {
  const abs = resolve(root, rel);
  originals.set(abs, readFileSync(abs, 'utf8'));
}

function restoreVersionFiles() {
  for (const [abs, content] of originals) {
    writeFileSync(abs, content, 'utf8');
  }
}

console.log(`Bumping version: ${currentVersion} -> ${nextVersion}`);
try {
  for (const rel of VERSION_FILES) {
    const abs = resolve(root, rel);
    const json = JSON.parse(originals.get(abs));
    if (rel === 'packages/create-lithono/template/package.json') {
      json.dependencies.lithono = `^${nextVersion}`;
    } else {
      json.version = nextVersion;
    }
    writeFileSync(abs, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  }

  run('pnpm', ['release:verify']);
} catch (error) {
  restoreVersionFiles();
  console.error('\nRelease verification failed; version changes have been reverted.');
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const parsedNext = parseSemver(nextVersion);
const publishArgs = ['publish', '--access', 'public'];
if (parsedNext?.prerelease) {
  const prereleaseTag = parsedNext.prerelease.split('.')[0] || 'next';
  publishArgs.push('--tag', prereleaseTag);
}

run('git', ['add', ...VERSION_FILES]);
run('git', ['commit', '-m', `chore(release): ${tag}`]);
run('git', ['tag', '-a', tag, '-m', tag]);

run('pnpm', ['--filter', 'lithono', ...publishArgs]);
run('pnpm', ['--filter', 'create-lithono', ...publishArgs]);

console.log(`\nPublished lithono@${nextVersion} and create-lithono@${nextVersion} and created tag ${tag}.`);
console.log('Push the commit and tag with: git push --follow-tags');
