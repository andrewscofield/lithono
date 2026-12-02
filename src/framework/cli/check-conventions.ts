import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listPageHtml } from '../compiler/files.ts';

export interface ConventionWarning {
  file: string;
  rule: string;
  message: string;
}

const SOFT_LINE_LIMIT = 300;

function listPosix(root: string, pattern: string): string[] {
  return globSync(pattern, { cwd: root })
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
}

export function checkProjectConventions(root: string): ConventionWarning[] {
  const warnings: ConventionWarning[] = [];

  const pageHtmlFiles = listPageHtml(root);
  if (pageHtmlFiles.length === 0) {
    warnings.push({
      file: 'src/pages',
      rule: 'missing-pages',
      message:
        'No route templates found under src/pages/. Use Lithono\'s file-based router (src/pages/page.html) instead of a hand-rolled SPA.',
    });
  }

  const componentHtmlFiles = listPosix(root, 'src/components/**/*.html');
  const htmlFiles = [...pageHtmlFiles, ...componentHtmlFiles];

  for (const rel of htmlFiles) {
    const source = readFileSync(join(root, rel), 'utf8');
    const lineCount = source.split('\n').length;
    if (lineCount > SOFT_LINE_LIMIT) {
      warnings.push({
        file: rel,
        rule: 'file-too-large',
        message: `File is ${lineCount} lines (soft limit: ${SOFT_LINE_LIMIT}). Split into smaller trio components under src/components/.`,
      });
    }
    if (/<svg[\s>]/i.test(source)) {
      warnings.push({
        file: rel,
        rule: 'inline-svg',
        message:
          'Raw <svg> in template duplicates markup in compiled bundles. Move the SVG to src/assets/icons/<name>.svg and use <lithono-icon name="...">.',
      });
    }
  }

  const pageTsFiles = listPosix(root, 'src/pages/**/*.ts').filter(
    (file) => !file.endsWith('.d.ts')
  );
  const componentTsFiles = listPosix(root, 'src/components/**/*.ts').filter(
    (file) => !file.endsWith('.d.ts')
  );

  for (const rel of pageTsFiles) {
    const source = readFileSync(join(root, rel), 'utf8');
    const lineCount = source.split('\n').length;
    if (lineCount > SOFT_LINE_LIMIT) {
      warnings.push({
        file: rel,
        rule: 'file-too-large',
        message: `File is ${lineCount} lines (soft limit: ${SOFT_LINE_LIMIT}). Extract shared logic into src/lib/ or src/server/.`,
      });
    }
  }

  for (const rel of componentTsFiles) {
    const abs = join(root, rel);
    const source = readFileSync(abs, 'utf8');
    const lineCount = source.split('\n').length;
    if (lineCount > SOFT_LINE_LIMIT) {
      warnings.push({
        file: rel,
        rule: 'file-too-large',
        message: `File is ${lineCount} lines (soft limit: ${SOFT_LINE_LIMIT}). Split into smaller trio components under src/components/.`,
      });
    }
    if (/\bcreateRenderRoot\s*\(/.test(source)) {
      warnings.push({
        file: rel,
        rule: 'manual-render-root',
        message:
          "Avoid overriding createRenderRoot() or custom base classes. Extend LithonoElement with `static root = 'light' as const;`.",
      });
    }
    const hasSiblingHtml = existsSync(abs.replace(/\.ts$/, '.html'));
    const isLithonoComponent =
      hasSiblingHtml ||
      /\bextends\s+(?:LithonoElement|Lithono\s*\()/.test(source);
    if (
      isLithonoComponent &&
      (/\brender[A-Z]\w*\s*\(/.test(source) || (hasSiblingHtml && /\bhtml\s*`/.test(source)))
    ) {
      warnings.push({
        file: rel,
        rule: 'inline-render-helper',
        message:
          'Avoid JS render helper methods or inline html`...` in trio components. Use the adjacent .html template or extract a child Lit element.',
      });
    }
  }

  return warnings;
}
