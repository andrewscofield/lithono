import type { Parser, ParserOptions, Plugin, Printer } from 'prettier';

interface LithonoFormattedNode {
  type: 'lithono-formatted';
  value: string;
}

const FORWARDED_OPTION_KEYS = [
  'printWidth',
  'tabWidth',
  'useTabs',
  'semi',
  'singleQuote',
  'quoteProps',
  'trailingComma',
  'bracketSpacing',
  'bracketSameLine',
  'arrowParens',
  'htmlWhitespaceSensitivity',
  'endOfLine',
  'singleAttributePerLine',
] as const;

function isFullDocumentHtml(text: string): boolean {
  return /^\s*(<!doctype|<html\b)/i.test(text);
}

function buildSubOptions(
  options: ParserOptions,
  parser: 'typescript' | 'html'
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    parser,
    plugins: [],
  };

  const record = options as unknown as Record<string, unknown>;
  for (const key of FORWARDED_OPTION_KEYS) {
    if (record[key] !== undefined) {
      next[key] = record[key];
    }
  }

  return next;
}

function findMatchingInterpolationClose(lines: string[], openIndex: number): number {
  let braceDepth = 1;
  let inSingle = false;
  let inDouble = false;
  let inBlockComment = false;
  let templateDepth = 0;
  const templateBraceStack: number[] = [];

  for (let lineIdx = openIndex + 1; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    let inLineComment = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      const next = line[i + 1] ?? '';

      if (inLineComment) break;
      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }
      if (inSingle) {
        if (ch === '\\') i++;
        else if (ch === "'") inSingle = false;
        continue;
      }
      if (inDouble) {
        if (ch === '\\') i++;
        else if (ch === '"') inDouble = false;
        continue;
      }

      if (templateDepth > 0 && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '`') {
          templateDepth--;
          templateBraceStack.pop();
          continue;
        }
        if (ch === '$' && next === '{') {
          braceDepth++;
          i++;
          continue;
        }
        continue;
      }

      if (ch === '/' && next === '/') {
        inLineComment = true;
        break;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === "'") {
        inSingle = true;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
        continue;
      }
      if (ch === '`') {
        templateDepth++;
        templateBraceStack.push(braceDepth);
        continue;
      }
      if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        braceDepth--;
        if (braceDepth === 0) {
          return lineIdx;
        }
      }
    }
  }

  return -1;
}

function alignNestedInterpolations(lines: string[]): string[] {
  const result = [...lines];
  for (let i = 0; i < result.length; i++) {
    const openMatch = /^([ \t]+)\$\{$/.exec(result[i]!);
    if (!openMatch) continue;
    const closeIdx = findMatchingInterpolationClose(result, i);
    if (closeIdx === -1) continue;
    const closeMatch = /^([ \t]*)\}$/.exec(result[closeIdx]!);
    if (!closeMatch) continue;

    const openIndent = openMatch[1]!;
    const closeIndent = closeMatch[1]!;
    if (closeIndent.length >= openIndent.length) continue;

    const shift = openIndent.slice(0, openIndent.length - closeIndent.length);
    for (let j = i + 1; j <= closeIdx; j++) {
      if (result[j]!.trim().length > 0) {
        result[j] = `${shift}${result[j]}`;
      }
    }
  }
  return result;
}

function extractSingleLineTemplateBranch(
  lines: string[],
  start: number,
  prefix: '?' | ':'
): { text: string; nextIndex: number } | null {
  const line = lines[start]?.trim();
  if (!line || !line.startsWith(prefix)) return null;
  const rest = line.slice(1).trim();

  if (rest === 'nothing') {
    return { text: 'nothing', nextIndex: start + 1 };
  }

  if (rest === 'html`') {
    const content = lines[start + 1]?.trim();
    const close = lines[start + 2]?.trim();
    if (
      content &&
      close === '`' &&
      !content.includes('`') &&
      content.startsWith('<') &&
      content.endsWith('>')
    ) {
      return { text: `html\`${content}\``, nextIndex: start + 3 };
    }
  }

  if (rest.startsWith('html`') && rest.endsWith('`') && !rest.slice(5, -1).includes('`')) {
    return { text: rest, nextIndex: start + 1 };
  }

  return null;
}

function compactShortTernaries(lines: string[], options: ParserOptions): string[] {
  const printWidth = options.printWidth ?? 80;
  const indentUnit = options.useTabs ? '\t' : ' '.repeat(options.tabWidth ?? 2);
  const out: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const openMatch = /^([ \t]*)\$\{$/.exec(lines[i]!);
    if (!openMatch) {
      out.push(lines[i]!);
      continue;
    }

    const closeIdx = findMatchingInterpolationClose(lines, i);
    if (closeIdx === -1 || !/^[ \t]*\}$/.test(lines[closeIdx]!)) {
      out.push(lines[i]!);
      continue;
    }

    const indent = openMatch[1]!;
    const cond = lines[i + 1]?.trim();
    if (!cond || cond.includes('`') || cond.startsWith('?') || cond.startsWith(':')) {
      out.push(lines[i]!);
      continue;
    }

    const trueBranch = extractSingleLineTemplateBranch(lines, i + 2, '?');
    if (!trueBranch) {
      out.push(lines[i]!);
      continue;
    }

    const falseBranch = extractSingleLineTemplateBranch(lines, trueBranch.nextIndex, ':');
    if (!falseBranch || falseBranch.nextIndex !== closeIdx) {
      out.push(lines[i]!);
      continue;
    }

    const oneLine = `${indent}\${${cond} ? ${trueBranch.text} : ${falseBranch.text}}`;
    if (oneLine.length <= printWidth) {
      out.push(oneLine);
      i = closeIdx;
      continue;
    }

    const line1 = `${indent}\${${cond}`;
    const line2 = `${indent}${indentUnit}? ${trueBranch.text}`;
    const line3 = `${indent}${indentUnit}: ${falseBranch.text}}`;
    if (line1.length <= printWidth && line2.length <= printWidth && line3.length <= printWidth) {
      out.push(line1, line2, line3);
      i = closeIdx;
      continue;
    }

    out.push(lines[i]!);
  }

  return out;
}

function unwrapLitTemplate(formatted: string, options: ParserOptions): string {
  const eol = formatted.includes('\r\n') ? '\r\n' : '\n';
  const lines = formatted.split(/\r?\n/);

  if (lines[0]?.trim() === 'html`') {
    lines.shift();
  }

  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') {
    lines.pop();
  }

  if (lines.length > 0 && (lines[lines.length - 1]?.trim() === '`;' || lines[lines.length - 1]?.trim() === '`')) {
    lines.pop();
  }

  const indentUnit = options.useTabs ? '\t' : ' '.repeat(options.tabWidth ?? 2);
  const dedented = lines.map((line) => (line.startsWith(indentUnit) ? line.slice(indentUnit.length) : line));

  if (dedented.length === 0) {
    return '';
  }

  const aligned = alignNestedInterpolations(dedented);
  const compacted = compactShortTernaries(aligned, options);

  return compacted.join(eol) + eol;
}

const lithonoHtmlParser: Parser<LithonoFormattedNode> = {
  async parse(text: string, options: ParserOptions): Promise<LithonoFormattedNode> {
    const prettier = await import('prettier');

    if (isFullDocumentHtml(text)) {
      const formatted = await prettier.format(text, buildSubOptions(options, 'html'));
      return { type: 'lithono-formatted', value: formatted };
    }

    const wrapped = `html\`\n${text}\n\`;\n`;
    const formatted = await prettier.format(wrapped, buildSubOptions(options, 'typescript'));
    return {
      type: 'lithono-formatted',
      value: unwrapLitTemplate(formatted, options),
    };
  },
  astFormat: 'lithono-html',
  locStart: () => 0,
  locEnd: (node) => node.value.length,
};

const lithonoHtmlPrinter: Printer<LithonoFormattedNode> = {
  print(path) {
    return path.node.value;
  },
};

const plugin: Plugin<LithonoFormattedNode> = {
  parsers: {
    html: lithonoHtmlParser,
  },
  printers: {
    'lithono-html': lithonoHtmlPrinter,
  },
};

export default plugin;
