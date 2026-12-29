import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');

test('all inline classic scripts in index.html parse without syntax errors', () => {
  const scripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)]
    .filter(([, attributes]) => !/\\btype\\s*=\\s*["']module["']/i.test(attributes))
    .map(([, attributes, source], index) => ({ attributes, source, index }))
    .filter(({ source }) => source.trim().length > 0);

  assert.ok(scripts.length > 0, 'expected inline classic scripts to validate');
  for (const script of scripts) {
    assert.doesNotThrow(
      () => new vm.Script(script.source, { filename: `index.html:inline-script-${script.index}` }),
      `inline script ${script.index} should be valid JavaScript`
    );
  }
});
