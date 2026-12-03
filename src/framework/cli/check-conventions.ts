import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ts from 'typescript-parser';
import { listPageHtml } from '../compiler/files.ts';
import { findDuplicateComponentTags } from '../compiler/fragments.ts';
import { compileComponentRender, compileHtmlModule } from '../compiler/html.ts';
import { analyzeModule } from '../compiler/parser.ts';
import { extractExpressions, freeIdents } from '../compiler/scope.ts';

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

function instanceMemberNames(classNode: ts.ClassDeclaration): Set<string> {
  const names = new Set<string>();
  const isStatic = (node: ts.Node) =>
    ts.canHaveModifiers(node) &&
    Boolean(ts.getModifiers(node)?.some((mod) => mod.kind === ts.SyntaxKind.StaticKeyword));
  for (const member of classNode.members) {
    if (isStatic(member)) continue;
    if (
      (ts.isPropertyDeclaration(member) ||
        ts.isMethodDeclaration(member) ||
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member)) &&
      member.name &&
      ts.isIdentifier(member.name)
    ) {
      names.add(member.name.text);
    } else if (ts.isConstructorDeclaration(member)) {
      for (const param of member.parameters) {
        const hasPropMod =
          ts.canHaveModifiers(param) &&
          Boolean(
            ts.getModifiers(param)?.some(
              (mod) =>
                mod.kind === ts.SyntaxKind.PublicKeyword ||
                mod.kind === ts.SyntaxKind.PrivateKeyword ||
                mod.kind === ts.SyntaxKind.ProtectedKeyword ||
                mod.kind === ts.SyntaxKind.ReadonlyKeyword
            )
          );
        if (hasPropMod && ts.isIdentifier(param.name)) {
          names.add(param.name.text);
        }
      }
    }
  }
  return names;
}

function compiledRenderBody(renderMethod: string): string {
  const start = renderMethod.indexOf('html`');
  const end = renderMethod.lastIndexOf('`');
  if (start === -1 || end <= start + 4) return '';
  return renderMethod.slice(start + 5, end);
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

  for (const duplicate of findDuplicateComponentTags(root)) {
    warnings.push({
      file: 'src/components',
      rule: 'duplicate-component-tag',
      message: `Duplicate custom element tag <${duplicate.tag}> defined in multiple folders: ${duplicate.dirs.join(', ')}. Custom element tag names must be globally unique across src/components/.`,
    });
  }

  const pageHtmlSet = new Set(pageHtmlFiles);
  for (const rel of htmlFiles) {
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
    if (/<svg[\s>]/i.test(source)) {
      warnings.push({
        file: rel,
        rule: 'inline-svg',
        message:
          'Raw <svg> in template duplicates markup in compiled bundles. Move the SVG to src/assets/icons/<name>.svg and use <lithono-icon name="...">.',
      });
    }
    if (/<lithono-(?:if|each)(?=[\s>])/i.test(source)) {
      warnings.push({
        file: rel,
        rule: 'deprecated-control-tag',
        message:
          '<lithono-if> and <lithono-each> are deprecated. Templates are Lit html`` literals: use ${when(cond, () => html`...`)} / ${cond ? html`...` : nothing} and ${items.map((item) => html`...`)} / ${repeat(...)}.',
      });
    }
    if (/\$\{[^}]*&&\s*html\s*`/.test(source)) {
      warnings.push({
        file: rel,
        rule: 'falsy-and-template',
        message:
          'Avoid `${cond && html`...`}` in templates: Lit renders `false` and `0` as text. Use `${when(cond, () => html`...`)}` or `${cond ? html`...` : nothing}`.',
      });
    }
    if (pageHtmlSet.has(rel)) {
      try {
        const compiled = compileHtmlModule(abs, source);
        if (compiled.loaderKeys.length > 0) {
          warnings.push({
            file: rel,
            rule: 'deprecated-loader-shorthand',
            message: `Implicit loader shorthand (${compiled.loaderKeys.join(', ')}) is deprecated in route templates. Use explicit \`data.<key>\` (e.g. \`data.${compiled.loaderKeys[0]}\`).`,
          });
        }
      } catch {
        // Syntax errors are reported by the template compilation pass.
      }
    } else {
      const siblingTs = abs.replace(/\.html$/, '.ts');
      if (existsSync(siblingTs)) {
        try {
          const tsSource = readFileSync(siblingTs, 'utf8');
          const analysis = analyzeModule(tsSource, siblingTs);
          if (analysis.classNode) {
            const members = instanceMemberNames(analysis.classNode);
            if (members.size > 0) {
              const compiled = compileComponentRender(abs, source);
              const body = compiledRenderBody(compiled.renderMethod);
              const missingThis = new Set<string>();
              for (const expr of extractExpressions(body)) {
                for (const ident of freeIdents(expr)) {
                  if (members.has(ident)) missingThis.add(ident);
                }
              }
              if (missingThis.size > 0) {
                const list = [...missingThis].sort();
                warnings.push({
                  file: rel,
                  rule: 'missing-component-this',
                  message: `Unbound identifier(s) (${list.join(', ')}) match members on ${basename(siblingTs)}. Use \`this.${list[0]}\` inside component templates.`,
                });
              }
            }
          }
        } catch {
          // Syntax errors are reported by the template/TS validation pass.
        }
      }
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
