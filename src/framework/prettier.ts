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

  return dedented.join(eol) + eol;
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
