const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const EXT_ID = 'lithono.ide';
const VERSION = require('./package.json').version;
const SOURCE = __dirname;
const DEST_NAME = `${EXT_ID}-${VERSION}`;
const TARGET_ROOTS = [
  path.join(os.homedir(), '.cursor', 'extensions'),
  path.join(os.homedir(), '.antigravity-ide', 'extensions'),
  path.join(os.homedir(), '.vscode', 'extensions'),
];

let installed = 0;

for (const extDir of TARGET_ROOTS) {
  const registryPath = path.join(extDir, 'extensions.json');
  if (!fs.existsSync(registryPath)) continue;

  const dest = path.join(extDir, DEST_NAME);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(SOURCE, dest, {
    recursive: true,
    filter: (file) => !file.endsWith('install.cjs'),
  });

  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
  const next = registry.filter((entry) => entry.identifier?.id !== EXT_ID);
  next.push({
    identifier: { id: EXT_ID },
    version: VERSION,
    location: {
      $mid: 1,
      path: dest,
      scheme: 'file',
    },
    relativeLocation: DEST_NAME,
  });
  fs.writeFileSync(registryPath, JSON.stringify(next));
  console.log(`Installed ${EXT_ID} → ${dest}`);
  installed += 1;
}

if (installed === 0) {
  console.error('No supported IDE extensions directory found.');
  process.exit(1);
}
