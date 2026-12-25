import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { parseFragment } from 'parse5';
import MagicString from 'magic-string';
import ts from 'typescript-parser';
import type { DefaultTreeAdapterMap } from 'parse5';
import { classNameFromTag, kindFromBase, tagFromPageFile, type RouteKindName } from './tags.ts';
import {
  collectLitHelpers,
  collectLoaderKeys,
  collectReferencedPageScope,
  collectThisProperties,
  extractExpressions,
  LIT_DIRECTIVE_MODULES,
  PAGE_SCOPE,
} from './scope.ts';
import { tagFromModuleId } from '../element-id.ts';
import { cssPublicPath } from './files.ts';
import {
  analyzeModule,
  diagnostic,
  escapeLiteral,
  interpolations,
  maskExpressions,
  parseJavaScript,
  parseModule,
} from './parser.ts';
import {
  generatedText,
  joinText,
  originalText,
  replaceText,
  sliceText,
  sourceMap,
  type MappedText,
} from './maps.ts';
import {
  assertFragmentExpressions,
  fragmentFilesForTag,
  isHtmlCssFragment,
  omitUnboundFragmentMapped,
  projectRootFromFile,
  resolveElementImport,
  rewriteFragmentMapped,
} from './fragments.ts';
import { ICON_VIRTUAL_PREFIX, resolveIconPath } from './icons.ts';
import { LITHONO_SCOPE_ATTR } from './css-scope.ts';
import { getBuildCache } from './build-cache.ts';

type ChildNode = DefaultTreeAdapterMap['childNode'];
type Element = DefaultTreeAdapterMap['element'];
type Template = DefaultTreeAdapterMap['template'];

export type CompileKind = RouteKindName | 'component';

export interface CompiledHtml {
  code: string;
  map: object | null;
  tagName: string;
  hydrate: boolean;
  loaderKeys: string[];
  clientDataKeys?: string[] | null;
  watchFiles: string[];
  childTags: string[];
  hydrationReasons?: string[];
  registration?: { kind: string; tagName: string; className?: string };
  dependencies?: { imports: string[]; styles: string[]; files: string[] };
}

interface CompileOptions {
  file: string;
  kind: CompileKind;
  hydrateOverride?: boolean;
  hasActions?: boolean;
  hasRevalidatingActions?: boolean;
  cssUrl?: string | null;
}

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const IDENT = /^[A-Za-z_$][\w$]*$/;

function isElement(node: ChildNode): node is Element {
  return (
    node.nodeName !== '#text' && node.nodeName !== '#comment' && node.nodeName !== '#documentType'
  );
}

function isTemplate(node: ChildNode): node is Template {
  return node.nodeName === 'template';
}

function getAttr(el: Element, name: string): string | undefined {
  return el.attrs.find((attr) => attr.name === name)?.value;
}

function isCustomElementTag(tag: string): boolean {
  return tag.includes('-');
}

function isEmpty(el: Element): boolean {
  if (el.childNodes.length === 0) return true;
  return el.childNodes.every(
    (child) => child.nodeName === '#text' && !('value' in child && String(child.value).trim())
  );
}

type IslandBindSpec = string | { p: string; d: unknown };

interface TransformContext {
  kind: CompileKind;
  extraExprs: string[];
  loopVars: Set<string>;
  fromFile: string;
  fragmentStyles: Set<string>;
  watchFiles: Set<string>;
  expanding: Set<string>;
  childTags: Set<string>;
  icons: Map<string, string>;
  needsRepeat: boolean;
  hasEvents: boolean;
  hasPropertyBindings: boolean;
  hasNativePropertyBindings: boolean;
  hasDynamicCustomPropertyBindings: boolean;
  hasActionFormOrState: boolean;
  allowIslandBinds: boolean;
  stampedIslandBinds: boolean;
  islandDataKeys: Set<string>;
}

function parseJsonFallbackLiteral(
  node: ts.Expression
): { ok: true; value: unknown } | { ok: false } {
  if (ts.isParenthesizedExpression(node)) return parseJsonFallbackLiteral(node.expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { ok: true, value: node.text };
  }
  if (ts.isNumericLiteral(node)) return { ok: true, value: Number(node.text) };
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return { ok: true, value: -Number(node.operand.text) };
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { ok: true, value: true };
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { ok: true, value: false };
  if (node.kind === ts.SyntaxKind.NullKeyword) return { ok: true, value: null };
  if (ts.isArrayLiteralExpression(node) && node.elements.length === 0)
    return { ok: true, value: [] };
  if (ts.isObjectLiteralExpression(node) && node.properties.length === 0)
    return { ok: true, value: {} };
  return { ok: false };
}

function extractDotChain(node: ts.Expression): string[] | null {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) {
    return extractDotChain(node.expression);
  }
  if (ts.isIdentifier(node)) return [node.text];
  if (ts.isPropertyAccessExpression(node)) {
    const base = extractDotChain(node.expression);
    if (!base) return null;
    return [...base, node.name.text];
  }
  if (
    ts.isElementAccessExpression(node) &&
    (ts.isStringLiteral(node.argumentExpression) || ts.isNumericLiteral(node.argumentExpression))
  ) {
    const base = extractDotChain(node.expression);
    if (!base) return null;
    return [...base, node.argumentExpression.text];
  }
  return null;
}

function extractBootDataPath(
  rawExpr: string,
  kind: CompileKind,
  loopVars: Set<string>
): { spec: IslandBindSpec; dataKey?: string } | null {
  if (kind !== 'page' && kind !== 'layout') return null;
  let ast: ts.SourceFile;
  try {
    ast = parseModule(`const __e = (${rawExpr}\n);`, 'bind.ts');
  } catch {
    return null;
  }
  const stmt = ast.statements[0];
  if (!stmt || !ts.isVariableStatement(stmt)) return null;
  let expr = stmt.declarationList.declarations[0]?.initializer;
  if (!expr) return null;
  while (ts.isParenthesizedExpression(expr)) expr = expr.expression;

  let fallback: { has: boolean; value?: unknown } = { has: false };
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
  ) {
    const parsedRight = parseJsonFallbackLiteral(expr.right);
    if (!parsedRight.ok) return null;
    fallback = { has: true, value: parsedRight.value };
    expr = expr.left;
  }

  const chain = extractDotChain(expr);
  if (!chain || chain.length === 0) return null;
  const root = chain[0]!;
  if (loopVars.has(root) || root === 'this' || root === 'url' || root === 'children') return null;

  let path: string;
  let dataKey: string | undefined;
  if (root === 'data') {
    if (chain.length < 2) return null;
    dataKey = chain[1]!;
    const prefix = kind === 'layout' ? '$layout' : 'data';
    path = [prefix, ...chain.slice(1)].join('.');
  } else if (root === 'params' || root === 'actions') {
    if (chain.length < 2) return null;
    path = chain.join('.');
  } else if (!PAGE_SCOPE.has(root)) {
    dataKey = root;
    const prefix = kind === 'layout' ? '$layout' : 'data';
    path = [prefix, ...chain].join('.');
  } else {
    return null;
  }

  return {
    spec: fallback.has ? { p: path, d: fallback.value } : path,
    ...(kind === 'page' && dataKey ? { dataKey } : {}),
  };
}

function exprReferencesActionState(rawExpr: string): boolean {
  return (
    /\bthis\.failure\b/.test(rawExpr) ||
    /\bactions\.[A-Za-z_$][\w$]*\.(?:error|values|issue)\b/.test(rawExpr)
  );
}

const VIRTUAL_TAGS = new Set(['lithono-if', 'lithono-each', 'lithono-icon', 'slot']);

const ICON_PROP_MAP: Record<string, string> = {
  size: 'size',
  color: 'color',
  class: 'class',
  width: 'width',
  height: 'height',
  style: 'style',
  id: 'id',
  title: 'title',
  role: 'role',
  hidden: 'hidden',
  'aria-label': 'ariaLabel',
  'aria-labelledby': 'ariaLabelledby',
  'aria-hidden': 'ariaHidden',
};

const BOOLEAN_ATTRS = new Set([
  'checked',
  'selected',
  'disabled',
  'required',
  'hidden',
  'readonly',
  'multiple',
  'autofocus',
  'toolautosubmit',
]);

function unwrapExpr(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith('${') && trimmed.endsWith('}')) {
    return trimmed.slice(2, -1).trim();
  }
  return trimmed;
}

interface SiblingIconContext {
  file: string;
  classNode: ts.ClassDeclaration;
  typeAliases: Map<string, ts.TypeNode>;
}

function loadSiblingIconContext(htmlFile: string): SiblingIconContext | undefined {
  if (!htmlFile.endsWith('.html')) return undefined;
  const tsFile = htmlFile.replace(/\.html$/, '.ts');
  if (!existsSync(tsFile)) return undefined;
  try {
    const src = readFileSync(tsFile, 'utf8');
    const ast = parseModule(src, tsFile);
    const analysis = analyzeModule(src, tsFile);
    if (!analysis.classNode) return undefined;
    const typeAliases = new Map<string, ts.TypeNode>();
    for (const stmt of ast.statements) {
      if (ts.isTypeAliasDeclaration(stmt)) {
        typeAliases.set(stmt.name.text, stmt.type);
      }
    }
    return { file: tsFile, classNode: analysis.classNode, typeAliases };
  } catch {
    return undefined;
  }
}

function extractIconsFromTypeNode(
  typeNode: ts.TypeNode,
  typeAliases: Map<string, ts.TypeNode>,
  seen = new Set<string>()
): string[] | null {
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return extractIconsFromTypeNode(typeNode.type, typeAliases, seen);
  }
  if (ts.isLiteralTypeNode(typeNode)) {
    if (ts.isStringLiteral(typeNode.literal)) {
      return typeNode.literal.text ? [typeNode.literal.text] : [];
    }
    if (typeNode.literal.kind === ts.SyntaxKind.NullKeyword) return [];
    return null;
  }
  if (
    typeNode.kind === ts.SyntaxKind.UndefinedKeyword ||
    typeNode.kind === ts.SyntaxKind.NullKeyword
  ) {
    return [];
  }
  if (ts.isUnionTypeNode(typeNode)) {
    const out: string[] = [];
    for (const member of typeNode.types) {
      const part = extractIconsFromTypeNode(member, typeAliases, seen);
      if (part === null) return null;
      out.push(...part);
    }
    return out;
  }
  if (ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
    const name = typeNode.typeName.text;
    if (seen.has(name)) return null;
    const alias = typeAliases.get(name);
    if (!alias) return null;
    seen.add(name);
    return extractIconsFromTypeNode(alias, typeAliases, seen);
  }
  return null;
}

function collectFunctionReturns(body: ts.Block): ts.Expression[] | null {
  const returns: ts.Expression[] = [];
  let hasEmptyReturn = false;
  function visit(node: ts.Node): void {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isClassDeclaration(node) ||
      ts.isClassExpression(node)
    ) {
      return;
    }
    if (ts.isReturnStatement(node)) {
      if (node.expression) returns.push(node.expression);
      else hasEmptyReturn = true;
      return;
    }
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(body, visit);
  if (returns.length === 0 && !hasEmptyReturn) return null;
  return returns;
}

function extractIconsFromExpression(
  node: ts.Expression,
  siblingCtx?: SiblingIconContext,
  seenMembers = new Set<string>()
): string[] | null {
  if (ts.isParenthesizedExpression(node)) {
    return extractIconsFromExpression(node.expression, siblingCtx, seenMembers);
  }
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    const fromType = siblingCtx
      ? extractIconsFromTypeNode(node.type, siblingCtx.typeAliases)
      : extractIconsFromTypeNode(node.type, new Map());
    if (fromType && fromType.length > 0) return fromType;
    return extractIconsFromExpression(node.expression, siblingCtx, seenMembers);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text ? [node.text] : [];
  }
  if (
    node.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  ) {
    return [];
  }
  if (ts.isConditionalExpression(node)) {
    const left = extractIconsFromExpression(node.whenTrue, siblingCtx, seenMembers);
    const right = extractIconsFromExpression(node.whenFalse, siblingCtx, seenMembers);
    if (left === null || right === null) return null;
    return [...left, ...right];
  }
  if (
    siblingCtx &&
    ts.isPropertyAccessExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ThisKeyword
  ) {
    const memberName = node.name.text;
    if (seenMembers.has(memberName)) return null;
    seenMembers.add(memberName);
    for (const member of siblingCtx.classNode.members) {
      if (!member.name || !ts.isIdentifier(member.name) || member.name.text !== memberName) {
        continue;
      }
      if (ts.isGetAccessorDeclaration(member)) {
        if (member.type) {
          return extractIconsFromTypeNode(member.type, siblingCtx.typeAliases);
        }
        if (member.body) {
          const returns = collectFunctionReturns(member.body);
          if (!returns) return null;
          const out: string[] = [];
          for (const ret of returns) {
            const part = extractIconsFromExpression(ret, siblingCtx, seenMembers);
            if (part === null) return null;
            out.push(...part);
          }
          return out;
        }
      }
      if (ts.isPropertyDeclaration(member)) {
        if (member.type) {
          return extractIconsFromTypeNode(member.type, siblingCtx.typeAliases);
        }
        if (member.initializer) {
          return extractIconsFromExpression(member.initializer, siblingCtx, seenMembers);
        }
      }
    }
  }
  if (
    siblingCtx &&
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
  ) {
    const methodName = node.expression.name.text;
    if (seenMembers.has(methodName)) return null;
    seenMembers.add(methodName);
    for (const member of siblingCtx.classNode.members) {
      if (
        ts.isMethodDeclaration(member) &&
        member.name &&
        ts.isIdentifier(member.name) &&
        member.name.text === methodName
      ) {
        if (member.type) {
          const fromType = extractIconsFromTypeNode(member.type, siblingCtx.typeAliases);
          if (fromType && fromType.length > 0) return fromType;
        }
        if (member.body) {
          const returns = collectFunctionReturns(member.body);
          if (!returns) return null;
          const out: string[] = [];
          for (const ret of returns) {
            const part = extractIconsFromExpression(ret, siblingCtx, seenMembers);
            if (part === null) return null;
            out.push(...part);
          }
          return out;
        }
      }
    }
  }
  return null;
}

function resolveDynamicIconNames(
  expr: string,
  fromFile: string
): { names: string[]; watchedFile?: string } | null {
  try {
    const ast = parseModule(`const __icon = (${expr}\n);`, 'icon-expr.ts');
    const decl = ast.statements[0];
    if (!decl || !ts.isVariableStatement(decl)) return null;
    const init = decl.declarationList.declarations[0]?.initializer;
    if (!init) return null;
    const siblingCtx = loadSiblingIconContext(fromFile);
    const names = extractIconsFromExpression(init, siblingCtx);
    if (!names || names.length === 0) return null;
    return {
      names: [...new Set(names)],
      watchedFile: siblingCtx?.file,
    };
  } catch {
    return null;
  }
}

function stampFragmentScopeMapped(input: MappedText, tagName: string): MappedText {
  const source = input.text;
  const masked = maskExpressions(source, 'fragment.html').replace(
    /<(\/?)(lithono-if|lithono-each)(?=[\s>])/g,
    (_, slash: string, name: string) => `<${slash}${'template'.padEnd(name.length)}`
  );
  const context = parseFragment('<template></template>').childNodes[0] as Template;
  const ast = parseFragment(context, masked, { sourceCodeLocationInfo: true });
  const insertions: number[] = [];

  function walkTopLevel(nodes: ChildNode[]): void {
    for (const node of nodes) {
      if (isTemplate(node)) {
        const offset = node.sourceCodeLocation?.startOffset;
        const directive =
          offset == null
            ? undefined
            : /^<(lithono-if|lithono-each)(?=[\s>])/.exec(source.slice(offset))?.[1];
        if (directive) walkTopLevel(node.content.childNodes);
        continue;
      }
      if (!isElement(node)) continue;
      if (VIRTUAL_TAGS.has(node.nodeName)) continue;
      if (node.attrs.some((attr) => attr.name === LITHONO_SCOPE_ATTR)) continue;
      const startTag = node.sourceCodeLocation?.startTag;
      if (!startTag) continue;
      const closeAt = startTag.endOffset - 1;
      const insertAt =
        closeAt > startTag.startOffset && source[closeAt - 1] === '/' ? closeAt - 1 : closeAt;
      insertions.push(insertAt);
    }
  }

  walkTopLevel(ast.childNodes);
  if (insertions.length === 0) return input;
  const attrText = ` ${LITHONO_SCOPE_ATTR}=${JSON.stringify(tagName)}`;
  let result = input;
  for (const pos of insertions.sort((a, b) => b - a)) {
    result = replaceText(result, pos, pos, generatedText(attrText));
  }
  return result;
}

function repeatKeyExpr(as: string, key: string): string {
  if (IDENT.test(key)) return `${as}[${JSON.stringify(key)}] ?? index`;
  throw new Error(`Lithono: <lithono-each key> must be a property name, got "${key}"`);
}

function transformBody(
  source: string,
  kind: CompileKind,
  outer?: TransformContext,
  fromFile = '',
  provenance?: MappedText,
  isNestedTemplate = false,
  allowIslandBinds = false
): {
  html: string;
  extraExprs: string[];
  loopVars: Set<string>;
  fragmentStyles: Set<string>;
  watchFiles: Set<string>;
  childTags: Set<string>;
  icons: Map<string, string>;
  needsRepeat: boolean;
  hasEvents: boolean;
  hasPropertyBindings: boolean;
  hasNativePropertyBindings: boolean;
  hasDynamicCustomPropertyBindings: boolean;
  hasActionFormOrState: boolean;
  stampedIslandBinds: boolean;
  islandDataKeys: Set<string>;
  ms: MagicString;
  mapped: MappedText;
} {
  const ctx: TransformContext = outer ?? {
    kind,
    extraExprs: [],
    loopVars: new Set(),
    fromFile,
    fragmentStyles: new Set(),
    watchFiles: new Set(),
    expanding: new Set(),
    childTags: new Set(),
    icons: new Map(),
    needsRepeat: false,
    hasEvents: false,
    hasPropertyBindings: false,
    hasNativePropertyBindings: false,
    hasDynamicCustomPropertyBindings: false,
    hasActionFormOrState: false,
    allowIslandBinds,
    stampedIslandBinds: false,
    islandDataKeys: new Set(),
  };

  for (const s of interpolations(source, fromFile || ctx.fromFile)) {
    if (exprReferencesActionState(s.expression)) {
      ctx.hasActionFormOrState = true;
    }
  }

  const input = provenance ?? originalText(source, fromFile || ctx.fromFile);
  const spans = interpolations(source, fromFile || ctx.fromFile);
  // Structural directives must behave like inert templates during HTML parsing.
  // Custom tags are discarded in selects and foster-parented out of tables.
  // Pad the shorter name so original offsets/maps remain exact.
  const masked = maskExpressions(source, fromFile || ctx.fromFile).replace(
    /<(\/?)(lithono-if|lithono-each)(?=[\s>])/g,
    (_, slash: string, name: string) => `<${slash}${'template'.padEnd(name.length)}`
  );
  const context = parseFragment('<template></template>').childNodes[0] as Template;
  const ast = parseFragment(context, masked, {
    sourceCodeLocationInfo: true,
  });
  const ops: { start: number; end: number; text: string; mapped?: MappedText }[] = [];

  function walk(nodes: ChildNode[]): void {
    for (const node of nodes) {
      if (isTemplate(node)) {
        const offset = node.sourceCodeLocation?.startOffset;
        const directive =
          offset == null
            ? undefined
            : /^<(lithono-if|lithono-each)(?=[\s>])/.exec(source.slice(offset))?.[1];
        if (directive) {
          node.nodeName = directive as 'template';
          node.childNodes = node.content.childNodes;
        }
      }
      if (isTemplate(node)) {
        const ifExpr = getAttr(node, 'if');
        const eachExpr = getAttr(node, 'each');
        if (ifExpr || eachExpr) {
          throw new Error(
            'Lithono: <template if> / <template each> are gone. Use <lithono-if when="..."> and <lithono-each items="..." as="item">'
          );
        }
        walk(node.content.childNodes);
        continue;
      }

      if (!isElement(node)) continue;

      const loc = node.sourceCodeLocation;
      if (
        node.attrs.some(
          (attr) =>
            attr.name.startsWith('@') ||
            attr.name === 'data-url-param' ||
            attr.name === 'data-action'
        )
      )
        ctx.hasEvents = true;
      if (node.attrs.some((attr) => attr.name.startsWith('.'))) {
        ctx.hasPropertyBindings = true;
        if (!isCustomElementTag(node.nodeName) || VIRTUAL_TAGS.has(node.nodeName)) {
          ctx.hasNativePropertyBindings = true;
        }
      }
      if (node.nodeName === 'form') {
        ctx.hasActionFormOrState = true;
      }
      // HTML must never tokenize JavaScript quotes, angle brackets or whitespace.
      // Recover expression-bearing attribute values from their original spans.
      for (const attr of node.attrs) {
        const attrLoc = loc?.attrs?.[attr.name];
        if (
          !attrLoc ||
          !spans.some((span) => span.start >= attrLoc.startOffset && span.end <= attrLoc.endOffset)
        )
          continue;
        const original = source.slice(attrLoc.startOffset, attrLoc.endOffset);
        let value = original.slice(original.indexOf('=') + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        )
          value = value.slice(1, -1);
        attr.value = value;
      }

      const fail: (message: string) => never = (message) => {
        throw diagnostic(fromFile || ctx.fromFile, source, loc?.startOffset ?? 0, message);
      };
      const fragment = fragmentFilesForTag(node.nodeName, ctx.fromFile);
      if (fragment && loc?.startTag && loc.endTag) {
        if (ctx.expanding.has(node.nodeName)) {
          fail(`fragment <${node.nodeName}> includes itself`);
        }
        ctx.watchFiles.add(fragment.htmlFile);
        if (fragment.cssHref) ctx.fragmentStyles.add(fragment.cssHref);
        const cssFile = fragment.htmlFile.replace(/\.html$/, '.css');
        if (existsSync(cssFile)) ctx.watchFiles.add(cssFile);
        ctx.expanding.add(node.nodeName);
        const bindings = new Map<string, string>();
        const bindingMappings = new Map<string, MappedText>();
        for (const attr of node.attrs) {
          if (!IDENT.test(attr.name)) continue;
          const val = attr.value;
          const valSpans = interpolations(val, fromFile || ctx.fromFile);
          if (
            valSpans.length === 1 &&
            val.trim().startsWith('${') &&
            val.trim().endsWith('}') &&
            valSpans[0]!.start === val.indexOf('${') &&
            valSpans[0]!.end === val.lastIndexOf('}') + 1
          ) {
            const expr = valSpans[0]!.expression.trim();
            bindings.set(attr.name, expr);
            const attrLoc = loc.attrs?.[attr.name];
            if (attrLoc) {
              const start = source.indexOf(expr, attrLoc.startOffset);
              if (start >= 0 && start + expr.length <= attrLoc.endOffset)
                bindingMappings.set(attr.name, sliceText(input, start, start + expr.length));
            }
            ctx.extraExprs.push(expr);
          } else if (valSpans.length > 0) {
            let expr = '`';
            let pos = 0;
            for (const span of valSpans) {
              expr += escapeLiteral(val.slice(pos, span.start));
              const inner = span.expression.trim();
              ctx.extraExprs.push(inner);
              expr += `\${${inner}}`;
              pos = span.end;
            }
            expr += escapeLiteral(val.slice(pos)) + '`';
            bindings.set(attr.name, expr);
          } else {
            bindings.set(attr.name, JSON.stringify(val));
          }
        }
        const fragmentSource = readFileSync(fragment.htmlFile, 'utf8');
        assertFragmentExpressions(fragmentSource, fragment.htmlFile);
        const pruned = omitUnboundFragmentMapped(
          originalText(fragmentSource, fragment.htmlFile),
          bindings
        );
        const scopedPruned = fragment.cssHref
          ? stampFragmentScopeMapped(pruned, node.nodeName)
          : pruned;
        const bound = rewriteFragmentMapped(
          scopedPruned,
          bindings,
          sliceText(input, loc.startTag.endOffset, loc.endTag.startOffset),
          bindingMappings
        );
        const nested = transformBody(bound.text, kind, ctx, fragment.htmlFile, bound);
        ctx.expanding.delete(node.nodeName);
        ops.push({
          start: loc.startOffset,
          end: loc.endOffset,
          text: nested.html,
          mapped: nested.mapped,
        });
        continue;
      }

      if (node.nodeName === 'lithono-icon') {
        if (!loc?.startTag || !loc.endTag) {
          fail(
            '<lithono-icon> requires an explicit closing tag: <lithono-icon name="..."></lithono-icon>'
          );
        }
        const nameAttr = getAttr(node, 'name');
        if (nameAttr == null || !nameAttr.trim()) {
          fail('<lithono-icon> requires a static name="..." attribute');
        }
        const trimmedName = nameAttr.trim();
        const nameSpans = interpolations(trimmedName, fromFile || ctx.fromFile);
        const isDynamicName =
          nameSpans.length === 1 &&
          trimmedName.startsWith('${') &&
          trimmedName.endsWith('}') &&
          nameSpans[0]!.start === 0 &&
          nameSpans[0]!.end === trimmedName.length;

        const propEntries: string[] = [];
        for (const attr of node.attrs) {
          if (attr.name === 'name') continue;
          const propKey = ICON_PROP_MAP[attr.name];
          if (!propKey) continue;
          const val = attr.value;
          const valSpans = interpolations(val, fromFile || ctx.fromFile);
          if (
            valSpans.length === 1 &&
            val.trim().startsWith('${') &&
            val.trim().endsWith('}') &&
            valSpans[0]!.start === val.indexOf('${') &&
            valSpans[0]!.end === val.lastIndexOf('}') + 1
          ) {
            const expr = unwrapExpr(val);
            ctx.extraExprs.push(expr);
            propEntries.push(`${propKey}: ${expr}`);
          } else if (valSpans.length > 0) {
            for (const expr of extractExpressions(val)) ctx.extraExprs.push(expr);
            const escaped = val.replaceAll('`', '\\`');
            propEntries.push(`${propKey}: \`${escaped}\``);
          } else if (attr.name === 'hidden') {
            propEntries.push(`hidden: ${val === 'false' ? 'false' : 'true'}`);
          } else {
            propEntries.push(`${propKey}: ${JSON.stringify(val)}`);
          }
        }
        const propsArg = propEntries.length ? `{ ${propEntries.join(', ')} }` : '';

        if (isDynamicName) {
          const expr = unwrapExpr(trimmedName);
          const resolved = resolveDynamicIconNames(expr, fromFile || ctx.fromFile);
          if (!resolved) {
            fail(
              `<lithono-icon name="\${${expr}}"> could not be narrowed to static icon names. Use a string-literal ternary (e.g. "\${cond ? 'user' : 'film'}") or type the sibling .ts getter/property as a string-literal union (e.g. "'user' | 'film'").`
            );
          }
          if (resolved.watchedFile) ctx.watchFiles.add(resolved.watchedFile);
          ctx.extraExprs.push(expr);
          const projectRoot = projectRootFromFile(fromFile || ctx.fromFile);
          const entries: string[] = [];
          for (const iconName of resolved.names) {
            let iconPath: string;
            try {
              iconPath = resolveIconPath(projectRoot, iconName);
            } catch (error) {
              fail(
                error instanceof Error ? error.message.replace(/^Lithono:\s*/, '') : String(error)
              );
            }
            ctx.watchFiles.add(iconPath);
            let ident = ctx.icons.get(iconName);
            if (!ident) {
              ident = `__lithonoIcon_${ctx.icons.size}`;
              ctx.icons.set(iconName, ident);
            }
            entries.push(`${JSON.stringify(iconName)}: ${ident}`);
          }
          const call = `({ ${entries.join(', ')} }[${expr}]?.(${propsArg}) ?? nothing)`;
          ops.push({
            start: loc.startOffset,
            end: loc.endOffset,
            text: `\${${call}}`,
          });
          continue;
        }

        const iconName = trimmedName;
        let iconPath: string;
        try {
          iconPath = resolveIconPath(projectRootFromFile(fromFile || ctx.fromFile), iconName);
        } catch (error) {
          fail(error instanceof Error ? error.message.replace(/^Lithono:\s*/, '') : String(error));
        }
        ctx.watchFiles.add(iconPath);
        let ident = ctx.icons.get(iconName);
        if (!ident) {
          ident = `__lithonoIcon_${ctx.icons.size}`;
          ctx.icons.set(iconName, ident);
        }
        const call = propsArg ? `${ident}(${propsArg})` : `${ident}()`;
        ops.push({
          start: loc.startOffset,
          end: loc.endOffset,
          text: `\${${call}}`,
        });
        continue;
      }

      if (isCustomElementTag(node.nodeName) && !VIRTUAL_TAGS.has(node.nodeName)) {
        ctx.childTags.add(node.nodeName);
      }

      if (node.nodeName === 'lithono-if' || node.nodeName === 'lithono-each') {
        if (!loc?.startTag || !loc.endTag) {
          fail(`<${node.nodeName}> is missing source locations`);
        }
        const inner = source.slice(loc.startTag.endOffset, loc.endTag.startOffset);
        const nested = transformBody(
          inner,
          kind,
          ctx,
          fromFile,
          sliceText(input, loc.startTag.endOffset, loc.endTag.startOffset),
          isNestedTemplate
        );

        if (node.nodeName === 'lithono-if') {
          const whenRaw = getAttr(node, 'when');
          if (whenRaw == null || !whenRaw.trim()) {
            fail('<lithono-if> needs a when="..." expression');
          }
          const whenExpr = unwrapExpr(whenRaw);
          ctx.extraExprs.push(whenExpr);
          ops.push({
            start: loc.startOffset,
            end: loc.endOffset,
            text: `\${${whenExpr} ? html\`${nested.html}\` : nothing}`,
          });
        } else {
          const itemsRaw = getAttr(node, 'items');
          if (itemsRaw == null || !itemsRaw.trim()) {
            fail('<lithono-each> needs an items="..." expression');
          }
          const itemsExpr = unwrapExpr(itemsRaw);
          ctx.extraExprs.push(itemsExpr);
          const as = getAttr(node, 'as')?.trim() || 'item';
          if (!IDENT.test(as)) {
            fail(`<lithono-each as> must be an identifier, got "${as}"`);
          }
          ctx.loopVars.add(as);
          try {
            parseJavaScript(`let ${as};`, 'loop.js');
          } catch {
            fail(`<lithono-each as> must be a valid JavaScript binding, got "${as}"`);
          }
          ctx.loopVars.add('index');
          const key = getAttr(node, 'key')?.trim();
          const itemsList = `Array.isArray(${itemsExpr}) ? ${itemsExpr} : []`;
          if (key) {
            ctx.needsRepeat = true;
            ops.push({
              start: loc.startOffset,
              end: loc.endOffset,
              text: `\${repeat(${itemsList}, (${as}, index) => ${repeatKeyExpr(as, key)}, (${as}, index) => html\`${nested.html}\`)}`,
            });
          } else {
            ops.push({
              start: loc.startOffset,
              end: loc.endOffset,
              text: `\${(${itemsList}).map((${as}, index) => html\`${nested.html}\`)}`,
            });
          }
        }
        const op = ops.at(-1)!;
        const nestedAt = op.text.lastIndexOf('`') - nested.html.length;
        op.mapped = joinText(
          generatedText(op.text.slice(0, nestedAt)),
          nested.mapped,
          generatedText(op.text.slice(nestedAt + nested.html.length))
        );
        const exprAttr = node.nodeName === 'lithono-if' ? 'when' : 'items';
        const exprLoc = loc.attrs?.[exprAttr];
        const expr = unwrapExpr(getAttr(node, exprAttr)!);
        if (exprLoc) {
          const originalStart = source.indexOf(expr, exprLoc.startOffset);
          if (originalStart >= 0 && originalStart + expr.length <= exprLoc.endOffset) {
            let start = 0;
            while ((start = op.text.indexOf(expr, start)) !== -1 && start < nestedAt) {
              op.mapped.origins.splice(
                start,
                expr.length,
                ...input.origins.slice(originalStart, originalStart + expr.length)
              );
              start += expr.length;
            }
          }
        }
        continue;
      }

      // Lit's hydratable SSR cannot place child parts in raw-text elements.
      // Keep a normal property part for browser updates and a reflected payload
      // for the SSR adapter to serialize as native textarea default text.
      if (node.nodeName === 'textarea' && loc?.startTag && loc.endTag) {
        const start = loc.startTag.endOffset;
        const end = loc.endTag.startOffset;
        const contentSpans = spans.filter((span) => span.start >= start && span.end <= end);
        if (contentSpans.length) {
          ctx.hasNativePropertyBindings = true;
          const literal = (text: string) => {
            const fragment = parseFragment(`<textarea>_${text}</textarea>`);
            const textarea = fragment.childNodes[0] as DefaultTreeAdapterMap['element'];
            const child = textarea.childNodes[0] as DefaultTreeAdapterMap['textNode'];
            return JSON.stringify(child.value.slice(1));
          };
          const pieces: string[] = [];
          let cursor = start;
          for (const span of contentSpans) {
            if (span.start > cursor) pieces.push(literal(source.slice(cursor, span.start)));
            pieces.push(`(${source.slice(span.start + 2, span.end - 1)})`);
            cursor = span.end;
          }
          if (cursor < end) pieces.push(literal(source.slice(cursor, end)));
          const value = `['', ${pieces.join(', ')}].join('')`;
          ctx.extraExprs.push(value);
          ops.push({ start, end, text: '' });
          ops.push({
            start: start - 1,
            end: start - 1,
            text: ` data-lithono-textarea=\${${value}} .value=\${${value}}`,
          });
        }
      }
      if (loc?.attrs) {
        const isIslandCandidate =
          !isNestedTemplate &&
          (kind === 'page' || kind === 'layout') &&
          isCustomElementTag(node.nodeName) &&
          !VIRTUAL_TAGS.has(node.nodeName) &&
          !fragment;
        const elementBindMap: Record<string, IslandBindSpec> = {};
        const elementDataKeys: string[] = [];

        for (const attr of node.attrs) {
          const attrLoc = loc.attrs[attr.name];
          if (!attrLoc) continue;
          let value = attr.value;
          if (!value.startsWith('${') || !value.endsWith('}')) continue;
          const original = source.slice(attrLoc.startOffset, attrLoc.endOffset);
          const eq = original.indexOf('=');
          if (eq === -1) continue;
          const rawAttrName = original.slice(0, eq).trim();
          const isOptionSelected = attr.name === 'selected' && node.nodeName === 'option';
          if (isOptionSelected) ctx.hasNativePropertyBindings = true;
          const name = isOptionSelected
            ? '.selected'
            : BOOLEAN_ATTRS.has(attr.name)
              ? `?${attr.name}`
              : original.slice(0, eq);
          // Selection is live state: changing defaultSelected via an attribute
          // cannot restore a select after the user has changed its selection.
          // nothing omits false on the server and clears the boolean in the client.
          if (isOptionSelected) value = `\${(${unwrapExpr(value)}) ? true : nothing}`;
          const attrSpans = spans.filter(
            (span) => span.start >= attrLoc.startOffset && span.end <= attrLoc.endOffset
          );
          if (attrSpans.length !== 1) {
            if (rawAttrName.startsWith('.') && isCustomElementTag(node.nodeName)) {
              ctx.hasDynamicCustomPropertyBindings = true;
            }
            continue;
          }
          if (
            rawAttrName.startsWith('.') &&
            isCustomElementTag(node.nodeName) &&
            !VIRTUAL_TAGS.has(node.nodeName)
          ) {
            if (!isIslandCandidate) {
              ctx.hasDynamicCustomPropertyBindings = true;
            } else {
              const extracted = extractBootDataPath(attrSpans[0]!.expression, kind, ctx.loopVars);
              if (extracted) {
                elementBindMap[rawAttrName.slice(1)] = extracted.spec;
                if (extracted.dataKey) elementDataKeys.push(extracted.dataKey);
              } else {
                ctx.hasDynamicCustomPropertyBindings = true;
              }
            }
          } else if (
            isIslandCandidate &&
            kind === 'layout' &&
            !rawAttrName.startsWith('@') &&
            !rawAttrName.startsWith('?') &&
            !BOOLEAN_ATTRS.has(attr.name)
          ) {
            const extracted = extractBootDataPath(attrSpans[0]!.expression, kind, ctx.loopVars);
            if (extracted) {
              elementBindMap[`@${rawAttrName}`] = extracted.spec;
            }
          }
          ops.push({
            start: attrLoc.startOffset,
            end: attrLoc.endOffset,
            text: `${name}=${value}`,
            mapped: isOptionSelected
              ? generatedText(`${name}=${value}`)
              : joinText(
                  generatedText(`${name}=`),
                  sliceText(input, attrSpans[0]!.start, attrSpans.at(-1)!.end)
                ),
          });
        }

        if (
          ctx.allowIslandBinds &&
          isIslandCandidate &&
          loc.startTag &&
          Object.keys(elementBindMap).length > 0
        ) {
          const endTagChar = source[loc.startTag.endOffset - 1];
          const slashBefore = source[loc.startTag.endOffset - 2] === '/';
          const insertOffset =
            endTagChar === '>'
              ? loc.startTag.endOffset - (slashBefore ? 2 : 1)
              : loc.startTag.endOffset;
          for (const key of elementDataKeys) ctx.islandDataKeys.add(key);
          ctx.stampedIslandBinds = true;
          const encoded = JSON.stringify(elementBindMap)
            .replaceAll('&', '&amp;')
            .replaceAll("'", '&#39;');
          ops.push({
            start: insertOffset,
            end: insertOffset,
            text: ` data-lithono-bind='${encoded}'`,
          });
        }
      }
      if (
        (kind === 'layout' || kind === 'page' || kind === 'not-found' || kind === 'error') &&
        node.nodeName === 'slot' &&
        loc
      ) {
        ops.push({ start: loc.startOffset, end: loc.endOffset, text: '${children}' });
        continue;
      }

      if (
        isCustomElementTag(node.nodeName) &&
        !VOID_TAGS.has(node.nodeName) &&
        isEmpty(node) &&
        loc?.endTag &&
        resolveElementImport(node.nodeName, ctx.fromFile)
      ) {
        const inner = source.slice(
          loc.startTag?.endOffset ?? loc.startOffset,
          loc.endTag.startOffset
        );
        if (!inner.includes('renderLight')) {
          ops.push({
            start: loc.endTag.startOffset,
            end: loc.endTag.startOffset,
            text: '${renderLight()}',
          });
        }
      }

      if (node.childNodes.length) walk(node.childNodes);
    }
  }

  walk(ast.childNodes);

  // Recursively compile nested Lit `html` tagged templates inside `${...}` spans
  // so event hydration, child tags, renderLight, boolean attrs, icons, and fragments
  // behave identically inside standard JS control flow (`? :`, `when()`, `.map()`, `repeat()`).
  const EXPR_PREFIX = 'const __expression = (';
  for (const span of spans) {
    if (ops.some((op) => span.start >= op.start && span.end <= op.end)) continue;
    if (!/\bhtml\s*`/.test(span.expression)) continue;
    const exprAst = parseModule(`${EXPR_PREFIX}${span.expression}\n);`, 'expression.ts');
    const exprOffset = span.start + 2;
    const visitExpr = (node: ts.Node): void => {
      if (
        ts.isTaggedTemplateExpression(node) &&
        ts.isIdentifier(node.tag) &&
        node.tag.text === 'html'
      ) {
        const tplStart = node.template.getStart(exprAst) - EXPR_PREFIX.length + 1;
        const tplEnd = node.template.getEnd() - EXPR_PREFIX.length - 1;
        if (
          tplStart >= 1 &&
          tplEnd >= tplStart &&
          span.expression[tplStart - 1] === '`' &&
          span.expression[tplEnd] === '`'
        ) {
          const innerSource = span.expression.slice(tplStart, tplEnd);
          const absStart = exprOffset + tplStart;
          const absEnd = exprOffset + tplEnd;
          const nested = transformBody(
            innerSource,
            kind,
            ctx,
            fromFile,
            sliceText(input, absStart, absEnd),
            true
          );
          if (nested.html !== innerSource) {
            ops.push({
              start: absStart,
              end: absEnd,
              text: nested.html,
              mapped: nested.mapped,
            });
          }
          return;
        }
      }
      ts.forEachChild(node, visitExpr);
    };
    ts.forEachChild(exprAst, visitExpr);
  }

  ops.sort((a, b) => a.start - b.start);
  const ms = new MagicString(source);
  const mapOps = [...ops];
  for (const op of ops) {
    if (op.start === op.end) ms.appendLeft(op.start, op.text);
    else ms.overwrite(op.start, op.end, op.text);
  }
  // Escape only literal source text in outer HTML files, never JS expressions or nested JS templates.
  let cursor = 0;
  const protectedSpans = [...spans, ...ops].sort((a, b) => a.start - b.start);
  function escapeRange(start: number, end: number): void {
    if (isNestedTemplate) return;
    for (let i = start; i < end; i++) {
      if (source[i] === '\\' && source.slice(i + 1, i + 3) === '${') {
        ms.overwrite(i, i + 3, '\\${');
        i += 2;
      } else if (source[i] === '\\' || source[i] === '`') {
        const text = escapeLiteral(source[i]!);
        ms.overwrite(i, i + 1, text);
        mapOps.push({
          start: i,
          end: i + 1,
          text,
          mapped: { text, origins: Array(text.length).fill(input.origins[i]) },
        });
      }
    }
  }
  for (const span of protectedSpans) {
    if (span.start > cursor) escapeRange(cursor, span.start);
    cursor = Math.max(cursor, span.end);
  }
  escapeRange(cursor, source.length);
  const html = ms.toString();
  let mapped = input;
  for (const op of mapOps.sort((a, b) => b.start - a.start))
    mapped = replaceText(mapped, op.start, op.end, op.mapped ?? generatedText(op.text));
  return {
    html,
    extraExprs: ctx.extraExprs,
    loopVars: ctx.loopVars,
    fragmentStyles: ctx.fragmentStyles,
    watchFiles: ctx.watchFiles,
    childTags: ctx.childTags,
    icons: ctx.icons,
    needsRepeat: ctx.needsRepeat,
    hasEvents: ctx.hasEvents,
    hasPropertyBindings: ctx.hasPropertyBindings,
    hasNativePropertyBindings: ctx.hasNativePropertyBindings,
    hasDynamicCustomPropertyBindings: ctx.hasDynamicCustomPropertyBindings,
    hasActionFormOrState: ctx.hasActionFormOrState,
    stampedIslandBinds: ctx.stampedIslandBinds,
    islandDataKeys: ctx.islandDataKeys,
    ms,
    mapped,
  };
}

function siblingTsHydrate(file: string): {
  hydrate?: boolean;
  hasActions: boolean;
  hasRevalidatingActions: boolean;
} {
  const tsFile = file.replace(/\.html$/, '.ts');
  if (!existsSync(tsFile)) return { hasActions: false, hasRevalidatingActions: false };
  const src = readFileSync(tsFile, 'utf8');
  const { hydrate, hasActions, hasRevalidatingActions } = analyzeModule(src, tsFile);
  return {
    hydrate,
    hasActions,
    hasRevalidatingActions,
  };
}

function siblingCssHref(file: string): string | null {
  return cssPublicPath(file) ?? null;
}

export function compileHtmlModule(file: string, source: string, kind?: CompileKind): CompiledHtml {
  const root = projectRootFromFile(file);
  const buildCache = getBuildCache(root);
  const cacheKey = buildCache ? `${file}\0${kind ?? ''}\0${source}` : '';
  const cached = buildCache?.compiledHtml.get(cacheKey);
  if (cached) return cached;

  const result = compileHtmlModuleUncached(file, source, kind);
  buildCache?.compiledHtml.set(cacheKey, result);
  return result;
}

function compileHtmlModuleUncached(file: string, source: string, kind?: CompileKind): CompiledHtml {
  if (isHtmlCssFragment(file)) {
    const tagName = tagFromModuleId(file);
    assertFragmentExpressions(source, file);
    const cssHref = siblingCssHref(file);
    const scopedSource = cssHref
      ? stampFragmentScopeMapped(originalText(source, file), tagName).text
      : source;
    const {
      html: body,
      watchFiles,
      fragmentStyles,
      childTags,
    } = transformBody(scopedSource, 'component', undefined, file);
    const styles = [...new Set([...(cssHref ? [cssHref] : []), ...fragmentStyles])];
    const code = `export const tagName = ${JSON.stringify(tagName)};\nexport const hydrate = false;\nexport const lithonoStyles = ${JSON.stringify(styles)};\nexport const lithonoChildTags = ${JSON.stringify([...childTags])};\nexport const fragment = ${JSON.stringify(body)};\n`;
    parseJavaScript(code, `${file}.generated.js`);
    return {
      code,
      map: null,
      tagName,
      hydrate: false,
      loaderKeys: [],
      watchFiles: [...watchFiles, file],
      childTags: [...childTags],
      hydrationReasons: ['inlined HTML/CSS fragment'],
      registration: { kind: 'inline fragment', tagName },
      dependencies: { imports: [], styles, files: [...watchFiles, file] },
    };
  }
  const base = basename(file, '.html');
  const resolvedKind: CompileKind =
    kind ?? kindFromBase(base) ?? (file.includes('/src/components/') ? 'component' : 'page');
  const fromTs =
    resolvedKind === 'component'
      ? { hasActions: false, hasRevalidatingActions: false }
      : siblingTsHydrate(file);
  return compileHtml(source, {
    file,
    kind: resolvedKind,
    hydrateOverride: fromTs.hydrate,
    hasActions: fromTs.hasActions,
    hasRevalidatingActions: fromTs.hasRevalidatingActions,
    cssUrl: siblingCssHref(file),
  });
}

export function compileHtml(source: string, options: CompileOptions): CompiledHtml {
  try {
    return compileHtmlInternal(source, options);
  } catch (error) {
    if (error instanceof Error && /^Lithono: .*:\d+:\d+:/.test(error.message)) throw error;
    throw diagnostic(
      options.file,
      source,
      0,
      error instanceof Error ? error.message : String(error)
    );
  }
}

function compileHtmlInternal(source: string, options: CompileOptions): CompiledHtml {
  const { file, kind } = options;
  const allowInitialIslandBinds =
    (kind === 'page' || kind === 'layout') && options.hydrateOverride !== true;
  let transformed = transformBody(
    source,
    kind,
    undefined,
    file,
    undefined,
    false,
    allowInitialIslandBinds
  );
  const eventBindings = transformed.hasEvents;
  const hasRevalidatingActions = options.hasRevalidatingActions ?? Boolean(options.hasActions);
  const earlyScope =
    kind === 'component' ? new Set<string>() : collectReferencedPageScope(transformed.html);
  const needsActionHydration =
    hasRevalidatingActions && (transformed.hasActionFormOrState || earlyScope.has('actions'));
  const needsPropertyHydration =
    kind === 'component'
      ? transformed.hasPropertyBindings
      : transformed.hasNativePropertyBindings || transformed.hasDynamicCustomPropertyBindings;
  const compilerHydrate = eventBindings || needsPropertyHydration || needsActionHydration;
  const hydrate = options.hydrateOverride ?? compilerHydrate;

  if (hydrate && transformed.stampedIslandBinds) {
    transformed = transformBody(source, kind, undefined, file, undefined, false, false);
  }

  const {
    html: body,
    fragmentStyles,
    watchFiles,
    childTags,
    icons,
    needsRepeat,
    islandDataKeys,
    ms,
    mapped,
  } = transformed;
  const iconIdents = new Set(icons.values());
  const loaderKeys = (kind === 'component' ? [] : collectLoaderKeys(body)).filter(
    (key) => !iconIdents.has(key)
  );
  const referencedScope =
    kind === 'component' ? new Set<string>() : collectReferencedPageScope(body);
  const clientDataKeys: string[] | null =
    kind === 'page' && !hydrate ? [...islandDataKeys].sort() : null;

  const tagName = kind === 'component' ? tagFromModuleId(file) : tagFromPageFile(file, kind);
  const className = `Generated${classNameFromTag(tagName) || 'Element'}`;
  const baseClass =
    kind === 'component' ? 'LithonoElement' : kind === 'layout' ? 'LithonoLayout' : 'LithonoPage';
  const thisProps = kind === 'component' ? collectThisProperties(body) : [];

  const helpers = collectLitHelpers(body);
  const needsNothing = helpers.core.has('nothing');
  const needsNoChange =
    (kind === 'layout' && referencedScope.has('children')) || helpers.core.has('noChange');
  const needsRenderLight = helpers.core.has('renderLight');
  const directives = new Set(helpers.directives);
  if (needsRepeat) directives.add('repeat');
  const clientImports = [
    'html',
    ...(needsNothing ? ['nothing'] : []),
    ...(needsNoChange ? ['noChange'] : []),
    ...(needsRenderLight ? ['renderLight'] : []),
    ...[...directives].sort(),
    baseClass,
    'redefineCustomElement',
  ];

  const scopeLines: string[] = [];
  if (kind !== 'component') {
    if (referencedScope.has('params')) scopeLines.push('    const params = this.params;');
    if (referencedScope.has('url')) scopeLines.push('    const url = this.pageUrl;');
    if (kind === 'layout') {
      if (referencedScope.has('children')) {
        scopeLines.push('    const children = this.pageChildren ?? noChange;');
      }
    } else if (referencedScope.has('actions')) {
      scopeLines.push('    const actions = this.actionMap;');
    }
    if (referencedScope.has('data') || loaderKeys.length > 0) {
      scopeLines.push('    const data = this.data ?? {};');
    }
    for (const key of loaderKeys) {
      scopeLines.push(`    const ${key} = data[${JSON.stringify(key)}];`);
    }
  }
  const scopePrelude = scopeLines.length > 0 ? `${scopeLines.join('\n')}\n` : '';

  const cssHref = options.cssUrl;
  const hasOwnCss = Boolean(cssHref) && kind !== 'layout';
  const styles = [...new Set([...(cssHref ? [cssHref] : []), ...fragmentStyles])];
  const stylesLiteral = JSON.stringify(styles);

  const childTagList = [...childTags].filter((tag) => tag !== tagName);
  const childImportSpecs = childTagList
    .map((tag) => resolveElementImport(tag, file))
    .filter((spec): spec is string => Boolean(spec));
  const childImports = childImportSpecs.map((spec) => `import ${JSON.stringify(spec)};`).join('\n');
  const iconImports = [...icons.entries()]
    .map(
      ([name, ident]) => `import ${ident} from ${JSON.stringify(`${ICON_VIRTUAL_PREFIX}${name}`)};`
    )
    .join('\n');
  const extraImports = [childImports, iconImports].filter(Boolean).join('\n');
  const childTagsLiteral = JSON.stringify(childTagList);

  const componentStatics =
    kind === 'component' && thisProps.length > 0
      ? `  static properties = {\n${thisProps
          .map((prop) => {
            const attr = prop.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
            const def =
              attr !== prop
                ? `{ type: String, attribute: ${JSON.stringify(attr)} }`
                : '{ type: String }';
            return `    ${prop}: ${def},`;
          })
          .join('\n')}\n  };\n`
      : '';

  const clientDataKeysExport =
    kind === 'page'
      ? `export const lithonoClientDataKeys = ${JSON.stringify(clientDataKeys)};\n`
      : '';
  const clientDataKeysStatic =
    kind === 'page' ? `  static lithonoClientDataKeys = lithonoClientDataKeys;\n` : '';

  const preamble = `import { ${clientImports.join(', ')} } from 'lithono/client';
${extraImports ? `${extraImports}\n` : ''}
export const tagName = ${JSON.stringify(tagName)};
export const hydrate = ${hydrate ? 'true' : 'false'};
export const lithonoStyles = ${stylesLiteral};
export const lithonoScope = ${hasOwnCss ? 'true' : 'false'};
export const lithonoChildTags = ${childTagsLiteral};
${clientDataKeysExport}
export default class ${className} extends ${baseClass} {
  static tagName = tagName;
  static hydrate = hydrate;
  static lithonoStyles = lithonoStyles;
  static lithonoScope = lithonoScope;
  static lithonoChildTags = lithonoChildTags;
${clientDataKeysStatic}${componentStatics}
  render() {
${kind === 'component' ? '' : scopePrelude}    return html\``;

  const footer = `\`;
  }
}

redefineCustomElement(tagName, ${className});
`;

  ms.prepend(preamble).append(footer);
  const output = joinText(generatedText(preamble), mapped, generatedText(footer));
  parseJavaScript(ms.toString(), `${file}.generated.js`, output);

  return {
    code: ms.toString(),
    map: sourceMap(output),
    tagName,
    hydrate,
    loaderKeys,
    clientDataKeys,
    watchFiles: [
      ...watchFiles,
      file,
      ...(existsSync(file.replace(/\.html$/, '.ts')) ? [file.replace(/\.html$/, '.ts')] : []),
    ],
    childTags: childTagList,
    hydrationReasons:
      options.hydrateOverride !== undefined
        ? [`explicit hydrate = ${options.hydrateOverride}`]
        : [
            ...(eventBindings ? ['event bindings'] : []),
            ...(needsPropertyHydration ? ['property bindings'] : []),
            ...(needsActionHydration ? ['exported actions'] : []),
            ...(!compilerHydrate ? ['static template'] : []),
          ],
    registration: { kind: 'redefineCustomElement', tagName, className },
    dependencies: {
      imports: [
        ...childImportSpecs,
        ...[...icons.keys()].map((name) => `${ICON_VIRTUAL_PREFIX}${name}`),
      ],
      styles,
      files: [
        ...watchFiles,
        file,
        ...(existsSync(file.replace(/\.html$/, '.ts')) ? [file.replace(/\.html$/, '.ts')] : []),
      ],
    },
  };
}

export function compileComponentRender(
  file: string,
  source: string
): {
  renderMethod: string;
  imports: string[];
  childTags: string[];
  fragmentStyles: string[];
  mappedRender: MappedText;
} {
  const {
    html: body,
    fragmentStyles,
    childTags,
    icons,
    needsRepeat,
    mapped,
  } = transformBody(source, 'component', undefined, file);
  const helpers = collectLitHelpers(body);
  const coreLit = ['html', 'nothing', ...(helpers.core.has('noChange') ? ['noChange'] : [])];
  const needsRenderLight = helpers.core.has('renderLight');
  const directives = new Set(helpers.directives);
  if (needsRepeat) directives.add('repeat');
  const tagName = tagFromModuleId(file);
  const childTagList = [...childTags].filter((tag) => tag !== tagName);
  const imports = [`import { ${coreLit.join(', ')} } from 'lit';`];
  for (const directive of [...directives].sort()) {
    const mod = LIT_DIRECTIVE_MODULES[directive];
    if (mod) imports.push(`import { ${directive} } from '${mod}';`);
  }
  if (needsRenderLight) {
    imports.push(`import { renderLight } from 'lithono/client';`);
  }
  for (const tag of childTagList) {
    const spec = resolveElementImport(tag, file);
    if (spec) imports.push(`import ${JSON.stringify(spec)};`);
  }
  for (const [name, ident] of icons.entries()) {
    imports.push(`import ${ident} from ${JSON.stringify(`${ICON_VIRTUAL_PREFIX}${name}`)};`);
  }
  const renderPrefix =
    "function () { if (typeof this.shouldRender === 'function' && !this.shouldRender()) return nothing; return html`";
  parseJavaScript(
    `${imports.join('\n')}\nconst __render = ${renderPrefix}${body}\`; };`,
    `${file}.generated.js`
  );
  return {
    imports,
    renderMethod: `${renderPrefix}${body}\`; }`,
    mappedRender: joinText(generatedText(renderPrefix), mapped, generatedText('`; }')),
    childTags: childTagList,
    fragmentStyles: [...fragmentStyles],
  };
}

export function isTrioHtml(file: string): boolean {
  const posix = file.replaceAll('\\', '/').split('?')[0] ?? file;
  if (!posix.endsWith('.html')) return false;
  const base = basename(posix, '.html');
  if (posix.includes('/src/pages/')) {
    return Boolean(kindFromBase(base));
  }
  if (posix.includes('/src/components/')) {
    if (isHtmlCssFragment(posix) || isHtmlCssFragment(file)) return false;
    const dir = basename(dirname(posix));
    return base === dir || isCustomElementTag(base);
  }
  return false;
}
