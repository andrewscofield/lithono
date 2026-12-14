import ts from 'typescript-parser';
import { analyzeModule, parseModule } from './parser.ts';

export interface ComponentHmrSignature {
  safeForPrototypePatch: boolean;
  reason?: string;
  hasPrivateMembers: boolean;
  hasCustomElementDecorator: boolean;
  propertySignature: string;
  lifecycleHash: string;
}

const LIFECYCLE_METHODS = new Set([
  'connectedCallback',
  'disconnectedCallback',
  'firstUpdated',
]);

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function containsPrivateIdentifier(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (ts.isPrivateIdentifier(current)) {
      found = true;
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function decoratorName(decorator: ts.Decorator): string | null {
  const expr = decorator.expression;
  const callee = ts.isCallExpression(expr) ? expr.expression : expr;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return null;
}

function hasStaticModifier(node: ts.Node): boolean {
  return (
    ts.canHaveModifiers(node) &&
    Boolean(ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword))
  );
}

/**
 * Inspect a component `.ts` module to determine whether live prototype patching
 * via `redefineCustomElement` is safe or must fall back to a route/page refresh.
 */
export function analyzeComponentForHmr(code: string, file: string): ComponentHmrSignature {
  const ast = parseModule(code, file);
  const analysis = analyzeModule(code, file);
  const classNode = analysis.classNode;

  if (!classNode) {
    return {
      safeForPrototypePatch: false,
      reason: 'no default-exported component class',
      hasPrivateMembers: false,
      hasCustomElementDecorator: analysis.hasCustomElement,
      propertySignature: '',
      lifecycleHash: '',
    };
  }

  const hasPrivateMembers = containsPrivateIdentifier(classNode);
  const hasCustomElementDecorator = analysis.hasCustomElement;
  const propertyEntries: string[] = [];
  const lifecycleEntries: string[] = [];

  for (const member of classNode.members) {
    if (ts.isConstructorDeclaration(member)) {
      lifecycleEntries.push(`constructor:${normalizeText(member.getText(ast))}`);
      continue;
    }

    if (ts.isMethodDeclaration(member) && !hasStaticModifier(member)) {
      const name = ts.isIdentifier(member.name)
        ? member.name.text
        : member.name.getText(ast);
      if (LIFECYCLE_METHODS.has(name)) {
        lifecycleEntries.push(`method:${name}:${normalizeText(member.getText(ast))}`);
      }
      continue;
    }

    if (ts.isPropertyDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
      const name = ts.isIdentifier(member.name) ? member.name.text : member.name.getText(ast);
      if (hasStaticModifier(member)) {
        if (name === 'properties' || name === 'observedAttributes') {
          propertyEntries.push(`static:${name}:${normalizeText(member.getText(ast))}`);
        }
        continue;
      }

      const decorators = ts.canHaveDecorators(member) ? (ts.getDecorators(member) ?? []) : [];
      const reactiveDecorators = decorators
        .map((dec) => ({ name: decoratorName(dec), raw: normalizeText(dec.getText(ast)) }))
        .filter((d) => d.name === 'property' || d.name === 'state');

      if (reactiveDecorators.length > 0) {
        const initText = ts.isPropertyDeclaration(member) && member.initializer
          ? normalizeText(member.initializer.getText(ast))
          : '';
        propertyEntries.push(
          `reactive:${name}:${reactiveDecorators.map((d) => d.raw).join(',')}:${initText}`
        );
      } else if (ts.isPropertyDeclaration(member) && member.initializer) {
        lifecycleEntries.push(`field:${name}:${normalizeText(member.initializer.getText(ast))}`);
      }
    }
  }

  propertyEntries.sort();
  lifecycleEntries.sort();

  let reason: string | undefined;
  if (hasPrivateMembers) reason = 'uses #private fields/methods';
  else if (hasCustomElementDecorator) reason = 'uses @customElement decorator';

  return {
    safeForPrototypePatch: !hasPrivateMembers && !hasCustomElementDecorator,
    ...(reason ? { reason } : {}),
    hasPrivateMembers,
    hasCustomElementDecorator,
    propertySignature: propertyEntries.join('|'),
    lifecycleHash: lifecycleEntries.join('|'),
  };
}

export function canPatchComponentUpdate(
  prev: ComponentHmrSignature | undefined,
  next: ComponentHmrSignature
): { ok: boolean; reason?: string } {
  if (!next.safeForPrototypePatch) {
    return { ok: false, reason: next.reason };
  }
  if (prev && prev.propertySignature !== next.propertySignature) {
    return { ok: false, reason: 'reactive properties or decorators changed' };
  }
  if (prev && prev.lifecycleHash !== next.lifecycleHash) {
    return { ok: false, reason: 'constructor, fields, or lifecycle hooks changed' };
  }
  return { ok: true };
}
