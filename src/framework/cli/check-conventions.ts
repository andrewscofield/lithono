import { existsSync, globSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import ts from 'typescript-parser';
import { listPageHtml } from '../compiler/files.ts';
import { findDuplicateComponentTags } from '../compiler/fragments.ts';
import { compileComponentRender, compileHtmlModule } from '../compiler/html.ts';
import { analyzeModule, interpolations, parseModule } from '../compiler/parser.ts';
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

function isBooleanCall(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isBooleanCall(node.expression);
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'Boolean' &&
    node.arguments.length === 1
  );
}

function isNothingIdentifier(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isNothingIdentifier(node.expression);
  return ts.isIdentifier(node) && node.text === 'nothing';
}

function isHtmlTaggedTemplate(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return isHtmlTaggedTemplate(node.expression);
  return (
    ts.isTaggedTemplateExpression(node) &&
    ts.isIdentifier(node.tag) &&
    node.tag.text === 'html'
  );
}

function containsBooleanCondition(node: ts.Expression): boolean {
  if (isBooleanCall(node)) return true;
  if (ts.isParenthesizedExpression(node)) return containsBooleanCondition(node.expression);
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    return containsBooleanCondition(node.operand);
  }
  if (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  ) {
    return containsBooleanCondition(node.left) || containsBooleanCondition(node.right);
  }
  return false;
}

function inspectTemplateExpressions(
  source: string,
  file: string
): {
  hasWhenCall: boolean;
  hasRedundantBooleanCondition: boolean;
  isWholeFileConditional: boolean;
} {
  let hasWhenCall = false;
  let hasRedundantBooleanCondition = false;
  let isWholeFileConditional = false;

  const trimmed = source.trim();
  const spans = interpolations(source, file);

  const visitExpr = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'when') {
      hasWhenCall = true;
      const condArg = node.arguments[0];
      if (condArg && containsBooleanCondition(condArg)) {
        hasRedundantBooleanCondition = true;
      }
    }
    if (ts.isConditionalExpression(node)) {
      if (containsBooleanCondition(node.condition)) {
        hasRedundantBooleanCondition = true;
      }
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
      if (isBooleanCall(node.operand)) {
        hasRedundantBooleanCondition = true;
      }
    }
    ts.forEachChild(node, visitExpr);
  };

  for (const span of spans) {
    try {
      const ast = parseModule(`const __expr = (${span.expression}\n);`, 'template-expr.ts');
      const stmt = ast.statements[0];
      if (stmt && ts.isVariableStatement(stmt)) {
        const init = stmt.declarationList.declarations[0]?.initializer;
        if (init) {
          visitExpr(init);
          if (
            spans.length === 1 &&
            trimmed.startsWith('${') &&
            trimmed.endsWith('}') &&
            source.slice(span.start, span.end).trim() === trimmed
          ) {
            const unwrapped = ts.isParenthesizedExpression(init) ? init.expression : init;
            if (
              ts.isConditionalExpression(unwrapped) &&
              ((isHtmlTaggedTemplate(unwrapped.whenTrue) && isNothingIdentifier(unwrapped.whenFalse)) ||
                (isNothingIdentifier(unwrapped.whenTrue) && isHtmlTaggedTemplate(unwrapped.whenFalse)))
            ) {
              isWholeFileConditional = true;
            } else if (
              ts.isCallExpression(unwrapped) &&
              ts.isIdentifier(unwrapped.expression) &&
              unwrapped.expression.text === 'when' &&
              unwrapped.arguments.length <= 2
            ) {
              isWholeFileConditional = true;
            }
          }
        }
      }
    } catch {
      // Syntax errors are reported by the template compiler.
    }
  }

  return { hasWhenCall, hasRedundantBooleanCondition, isWholeFileConditional };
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
          '<lithono-if> and <lithono-each> are deprecated. Templates are Lit html`` literals: use `hidden="${!cond}"` for simple text/decorative elements, `${cond ? html`...` : nothing}` for structural blocks, and `${items.map((item) => html`...`)}` / `${repeat(...)}`.',
      });
    }
    if (/\$\{[^}]*&&\s*html\s*`/.test(source)) {
      warnings.push({
        file: rel,
        rule: 'falsy-and-template',
        message:
          'Avoid `${cond && html`...`}` in templates: Lit renders `false` and `0` as text. Use `hidden="${!cond}"` for simple text/decorative elements or `${cond ? html`...` : nothing}`.',
      });
    }
    const exprChecks = inspectTemplateExpressions(source, abs);
    if (exprChecks.hasWhenCall) {
      warnings.push({
        file: rel,
        rule: 'prefer-ternary-or-hidden',
        message:
          'Avoid `when(...)` in templates. Use `hidden="${!cond}"` for simple text/decorative elements or `${cond ? html`...` : nothing}` for structural, interactive, or media blocks.',
      });
    }
    if (exprChecks.hasRedundantBooleanCondition) {
      warnings.push({
        file: rel,
        rule: 'redundant-boolean-condition',
        message:
          'Avoid redundant `Boolean(...)` wrappers inside template conditions. JavaScript conditionals and Lit `when()` already evaluate truthiness directly.',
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
        if (exprChecks.isWholeFileConditional) {
          warnings.push({
            file: rel,
            rule: 'prefer-should-render',
            message: `Avoid wrapping an entire component template in a conditional. Implement \`shouldRender(): boolean\` in ${basename(siblingTs)} so the template starts directly with HTML.`,
          });
        }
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
          "Avoid overriding createRenderRoot() or custom base classes. Extend LithonoElement (Light DOM is the default; set `static root = 'shadow' | 'host'` only when opting out).",
      });
    }
    const extendsLithono = /\bextends\s+(?:LithonoElement|Lithono\s*\()/.test(source);
    if (extendsLithono && /\bstatic\s+root\b[^=\n]*=\s*['"]light['"]/.test(source)) {
      warnings.push({
        file: rel,
        rule: 'redundant-light-root',
        message:
          "Redundant `static root = 'light'` on LithonoElement (Light DOM is already the default). Omit `static root` unless opting into `'shadow'` or `'host'`.",
      });
    }
    const hasSiblingHtml = existsSync(abs.replace(/\.ts$/, '.html'));
    const isLithonoComponent = hasSiblingHtml || extendsLithono;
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
