// Proof that no plugin path can type into a pane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as native from '../lib/native.js';

test('no argument builder in the plugin can produce an input command', () => {
  const builders = Object.entries(native).filter(([name, value]) => typeof value === 'function' && name.endsWith('Args'));
  assert.ok(builders.length >= 4, 'the wire module still builds arguments');
  assert.equal(Object.keys(native).includes('paneRunArgs'), false, 'pane run has no builder at all');
  for (const [name, build] of builders) {
    const argv = build('w9:p2', 'tdi.worktree-from-linear', {}, []);
    for (const verb of ['run', 'send-input', 'send-keys', 'paste']) {
      assert.equal(argv.includes(verb), false, `${name} produced: ${argv.join(' ')}`);
    }
  }
});

test('the command-building code is deleted from the source, not left dormant', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const slot = await import('../lib/slot.js');
  for (const gone of ['buildViewerCommand', 'shellQuote', 'VIEWER_SCRIPT']) {
    assert.equal(gone in slot, false, `lib/slot.js still exports ${gone}`);
  }
  // Comments in these files discuss what was removed and why; the check is about code.
  const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .filter((line) => !/^\s*(\/\/|\*)/.test(line)).join('\n');
  for (const file of [
    'lib/slot.js', 'lib/native.js', 'lib/run.js', 'lib/host.js', 'lib/ensure.js',
    'bin/issue.js', 'bin/slot-host.js', 'bin/ensure-host.js', 'bin/open.js', 'bin/picker.js',
  ]) {
    const code = stripComments(readFileSync(join(root, file), 'utf8'));
    for (const pattern of [/buildViewerCommand/, /shellQuote/, /'send-input'/, /'send-keys'/, /\['pane',\s*'run'/]) {
      assert.equal(pattern.test(code), false, `${file} still contains ${pattern}`);
    }
  }
});
