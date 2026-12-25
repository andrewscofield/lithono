import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkProjectConventions } from '../src/framework/cli/check-conventions.ts';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const cliPath = join(repoRoot, 'cli/index.ts');
const tsxBin = join(repoRoot, 'node_modules/.bin/tsx');

function withTempProject(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'lithono-cli-check-'));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('checkProjectConventions reports zero warnings on an idiomatic Lithono project', () => {
  withTempProject((root) => {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/components/sample-card'), { recursive: true });
    mkdirSync(join(root, 'src/assets/icons'), { recursive: true });

    writeFileSync(join(root, 'src/assets/icons/check.svg'), '<svg viewBox="0 0 24 24"></svg>');
    writeFileSync(
      join(root, 'src/pages/page.html'),
      '<main><sample-card></sample-card><lithono-icon name="check"></lithono-icon></main>'
    );
    writeFileSync(
      join(root, 'src/components/sample-card/sample-card.html'),
      '<div>${this.label}</div>'
    );
    writeFileSync(
      join(root, 'src/components/sample-card/sample-card.ts'),
      `import { LithonoElement } from 'lithono/client';
import { property } from 'lit/decorators.js';

export default class SampleCard extends LithonoElement {
  @property({ type: String }) label = 'Hello';
}
`
    );

    assert.deepEqual(checkProjectConventions(root), []);
  });
});

test('checkProjectConventions flags all 5 anti-patterns', () => {
  withTempProject((root) => {
    mkdirSync(join(root, 'src/components/bad-widget'), { recursive: true });

    // 1. missing-pages (no src/pages/*.html)
    // 2. inline-svg + file-too-large in component HTML
    const bigHtml = ['<svg viewBox="0 0 24 24"></svg>', ...Array(305).fill('<p>line</p>')].join('\n');
    writeFileSync(join(root, 'src/components/bad-widget/bad-widget.html'), bigHtml);

    // 3. manual-render-root + inline-render-helper in component TS
    writeFileSync(
      join(root, 'src/components/bad-widget/bad-widget.ts'),
      `import { LithonoElement, html } from 'lithono/client';

export default class BadWidget extends LithonoElement {
  createRenderRoot() {
    return this;
  }

  renderModal() {
    return html\`<div>Modal</div>\`;
  }
}
`
    );

    const rules = checkProjectConventions(root).map((warning) => warning.rule);
    assert.ok(rules.includes('missing-pages'));
    assert.ok(rules.includes('file-too-large'));
    assert.ok(rules.includes('inline-svg'));
    assert.ok(rules.includes('manual-render-root'));
    assert.ok(rules.includes('inline-render-helper'));
  });
});

test('lithono check exits 0 with soft warnings by default and exits 1 with --strict', () => {
  withTempProject((root) => {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    writeFileSync(join(root, 'src/pages/page.html'), '<svg viewBox="0 0 24 24"></svg>');

    const soft = spawnSync(tsxBin, [cliPath, 'check'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(soft.status, 0, soft.stderr);
    assert.match(soft.stderr + soft.stdout, /inline-svg/);

    const strict = spawnSync(tsxBin, [cliPath, 'check', '--strict'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(strict.status, 1);
    assert.match(strict.stderr, /lithono check --strict failed: 1 warning\(s\)/);
  });
});

test('checkProjectConventions flags when(), redundant Boolean() conditions, and whole-file conditional wrappers', () => {
  withTempProject((root) => {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/components/noisy-card'), { recursive: true });
    mkdirSync(join(root, 'src/components/clean-card'), { recursive: true });

    writeFileSync(join(root, 'src/pages/page.html'), '<main><noisy-card></noisy-card><clean-card></clean-card></main>');
    writeFileSync(
      join(root, 'src/components/noisy-card/noisy-card.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class NoisyCard extends LithonoElement {
  item: { title: string } | null = null;
}
`
    );
    writeFileSync(
      join(root, 'src/components/noisy-card/noisy-card.html'),
      '${when(Boolean(this.item), () => html`<article>${this.item?.title}</article>`)}'
    );

    writeFileSync(
      join(root, 'src/components/clean-card/clean-card.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class CleanCard extends LithonoElement {
  item: { title: string; year?: string } | null = null;
  shouldRender(): boolean {
    return Boolean(this.item);
  }
}
`
    );
    writeFileSync(
      join(root, 'src/components/clean-card/clean-card.html'),
      '<article><h2>${this.item?.title}</h2><span hidden="${!this.item?.year}">${this.item?.year}</span></article>'
    );

    const warnings = checkProjectConventions(root);
    const noisyRules = warnings
      .filter((w) => w.file === 'src/components/noisy-card/noisy-card.html')
      .map((w) => w.rule);
    const cleanWarnings = warnings.filter((w) => w.file.includes('clean-card'));

    assert.ok(noisyRules.includes('prefer-ternary-or-hidden'));
    assert.ok(noisyRules.includes('redundant-boolean-condition'));
    assert.ok(noisyRules.includes('prefer-should-render'));
    assert.deepEqual(cleanWarnings, []);
  });
});

test('checkProjectConventions flags redundant static root = light on LithonoElement but allows shadow and host', () => {
  withTempProject((root) => {
    mkdirSync(join(root, 'src/pages'), { recursive: true });
    mkdirSync(join(root, 'src/components/redundant-root'), { recursive: true });
    mkdirSync(join(root, 'src/components/shadow-card'), { recursive: true });
    mkdirSync(join(root, 'src/components/host-enhancer'), { recursive: true });

    writeFileSync(join(root, 'src/pages/page.html'), '<main><redundant-root></redundant-root></main>');
    writeFileSync(
      join(root, 'src/components/redundant-root/redundant-root.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class RedundantRoot extends LithonoElement {
  static root = 'light' as const;
}
`
    );
    writeFileSync(
      join(root, 'src/components/shadow-card/shadow-card.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class ShadowCard extends LithonoElement {
  static root = 'shadow' as const;
}
`
    );
    writeFileSync(
      join(root, 'src/components/host-enhancer/host-enhancer.ts'),
      `import { LithonoElement } from 'lithono/client';
export default class HostEnhancer extends LithonoElement {
  static root = 'host' as const;
}
`
    );

    const warnings = checkProjectConventions(root);
    assert.deepEqual(
      warnings.map((w) => [w.file, w.rule]),
      [['src/components/redundant-root/redundant-root.ts', 'redundant-light-root']]
    );
  });
});
