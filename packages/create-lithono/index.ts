#!/usr/bin/env node
import { cpSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dest = process.argv[2] ?? 'lithono-app';
const here = dirname(fileURLToPath(import.meta.url));
const template = join(here, '../template');
if (existsSync(dest)) {
  const isNonEmptyDir = statSync(dest).isDirectory() && readdirSync(dest).length > 0;
  const isFile = !statSync(dest).isDirectory();
  if (isFile || isNonEmptyDir) {
    console.error(
      isFile
        ? `create-lithono: ${dest} already exists and is not a directory`
        : `create-lithono: ${dest} already exists and is not empty`
    );
    process.exit(1);
  }
}
mkdirSync(dest, { recursive: true });
cpSync(template, dest, { recursive: true });
console.log(`Created ${dest}. Next:
  cd ${dest}
  pnpm install
  pnpm dev
`);
