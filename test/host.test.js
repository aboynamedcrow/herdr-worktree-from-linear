import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveHostContext } from '../lib/host.js';

const PANE = 'w9:p2';

function tempDir(t, prefix = 'wfl-host-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a host refuses to run without knowing exactly which pane it is in', () => {
  // There is deliberately no "the focused pane" fallback, because the focused pane belongs
  // to whoever last clicked.
  const noPane = resolveHostContext({ HERDR_PLUGIN_CONFIG_DIR: '/cfg', HERDR_WFP_CWD: '/' });
  assert.equal(noPane.ok, false);
  assert.match(noPane.error, /HERDR_PANE_ID/);
  assert.equal(resolveHostContext({ HERDR_FOCUSED_PANE: PANE, HERDR_PLUGIN_CONFIG_DIR: '/cfg', HERDR_WFP_CWD: '/' }).ok, false);
  assert.equal(resolveHostContext({ HERDR_PANE_ID: '--cwd', HERDR_PLUGIN_CONFIG_DIR: '/cfg', HERDR_WFP_CWD: '/' }).ok, false);
  assert.equal(resolveHostContext({ HERDR_PANE_ID: PANE, HERDR_PLUGIN_CONFIG_DIR: 'relative', HERDR_WFP_CWD: '/' }).ok, false);
});

test('a host takes its pane, config and canonical checkout from its pane environment', (t) => {
  const dir = tempDir(t);
  const context = resolveHostContext({ HERDR_PANE_ID: PANE, HERDR_PLUGIN_CONFIG_DIR: '/cfg', HERDR_WFP_CWD: dir });
  assert.equal(context.ok, true, context.error);
  assert.equal(context.paneId, PANE);
  assert.equal(context.configDir, '/cfg');
  assert.equal(context.checkout, realpathSync(dir));
  assert.equal(resolveHostContext({ HERDR_PANE_ID: PANE, HERDR_PLUGIN_CONFIG_DIR: '/cfg', HERDR_WFP_CWD: join(dir, 'gone') }).ok, false);
  assert.equal(resolveHostContext({ HERDR_PANE_ID: PANE, HERDR_PLUGIN_CONFIG_DIR: '/cfg' }).ok, false);
});
