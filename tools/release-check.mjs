import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function readJson(relativePath) {
  return JSON.parse(readFileSync(resolve(root, relativePath), 'utf8'));
}

const rootPkg = readJson('package.json');
const lithonoPkg = readJson('packages/lithono/package.json');
const createPkg = readJson('packages/create-lithono/package.json');
const templatePkg = readJson('packages/create-lithono/template/package.json');

const expectedVersion = lithonoPkg.version;
const failures = [];

if (!expectedVersion) {
  failures.push('packages/lithono/package.json is missing "version".');
}
if (rootPkg.version !== expectedVersion) {
  failures.push(`Root package.json version (${rootPkg.version}) !== packages/lithono (${expectedVersion}).`);
}
if (createPkg.version !== expectedVersion) {
  failures.push(`packages/create-lithono/package.json version (${createPkg.version}) !== packages/lithono (${expectedVersion}).`);
}
if (templatePkg.dependencies?.lithono !== `^${expectedVersion}`) {
  failures.push(`packages/create-lithono/template/package.json dependencies.lithono (${templatePkg.dependencies?.lithono}) !== ^${expectedVersion}.`);
}

for (const [label, pkg] of [
  ['packages/lithono/package.json', lithonoPkg],
  ['packages/create-lithono/package.json', createPkg],
]) {
  if (pkg.publishConfig?.access !== 'public') {
    failures.push(`${label} must set publishConfig.access = "public".`);
  }
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const deps = pkg[field] ?? {};
    for (const [name, range] of Object.entries(deps)) {
      if (String(range).startsWith('workspace:')) {
        failures.push(`${label} ${field}.${name} contains unresolved "${range}".`);
      }
    }
  }
}

for (const [subpath, target] of Object.entries(lithonoPkg.exports ?? {})) {
  const entries = typeof target === 'string' ? [target] : Object.values(target ?? {});
  for (const rel of entries) {
    const abs = resolve(root, 'packages/lithono', String(rel));
    if (!existsSync(abs)) {
      failures.push(`packages/lithono exports["${subpath}"] target missing on disk: ${rel}`);
    }
  }
}

for (const [pkgDir, pkg] of [
  ['packages/lithono', lithonoPkg],
  ['packages/create-lithono', createPkg],
]) {
  for (const [binName, rel] of Object.entries(pkg.bin ?? {})) {
    const abs = resolve(root, pkgDir, String(rel));
    if (!existsSync(abs)) {
      failures.push(`${pkgDir} bin["${binName}"] missing on disk: ${rel}`);
    }
  }
  for (const file of pkg.files ?? []) {
    const abs = resolve(root, pkgDir, String(file));
    if (!existsSync(abs)) {
      failures.push(`${pkgDir} files entry missing on disk: ${file}`);
    }
  }
}

if (failures.length > 0) {
  console.error('Release check failed:\n' + failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}

console.log(`Release check passed for lithono@${expectedVersion} and create-lithono@${expectedVersion}.`);
