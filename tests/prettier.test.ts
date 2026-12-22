import assert from 'node:assert/strict';
import { test } from 'node:test';
import prettier from 'prettier';
import lithonoPrettier from '../src/framework/prettier.ts';

const opts = {
  parser: 'html' as const,
  plugins: [lithonoPrettier],
  singleQuote: true,
  printWidth: 100,
  htmlWhitespaceSensitivity: 'ignore' as const,
};

test('lithono/prettier compacts short html`` ternaries, aligns nested interpolations, and is idempotent', async () => {
  const source = `<article class="tile">
  <div class="poster-wrapper">
    \${this.canSelect
      ? html\`
          <button type="button" class="select-button" @click="\${this.toggleSelect}">
            \${this.isSelected ? html\`<lithono-icon name="check" size="13"></lithono-icon>\` : nothing}
          </button>
        \`
      : nothing}
  </div>
  <div class="body">
    \${this.year ? html\`<span class="year">\${this.year}</span>\` : nothing}
  </div>
</article>
`;

  const first = await prettier.format(source, opts);
  const second = await prettier.format(first, opts);

  assert.equal(first, second, 'formatting must be strictly idempotent');
  assert.match(first, /    \$\{this\.year \? html`<span class="year">\$\{this\.year\}<\/span>` : nothing\}/);
  assert.match(first, /              \$\{this\.isSelected\n                \? html`<lithono-icon name="check" size="13"><\/lithono-icon>`\n                : nothing\}/);
  // Ensure nested ${ block is never dedented below its enclosing button indentation
  assert.doesNotMatch(first, /\n      this\.isSelected/);
});
