import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTH_RESTART_MS, claimAuthRestart, resolveHostContext } from '../lib/host.js';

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

test('a 401 restart of one host lets each host that started before it restart once', (t) => {
  const stateDir = tempDir(t);
  const t0 = 1_000_000;
  assert.equal(claimAuthRestart(stateDir, { now: t0, startedAt: t0 - 5000 }), true, 'the first host restarts');
  assert.equal(claimAuthRestart(stateDir, { now: t0 + 1000, startedAt: t0 - 9000 }), true, 'an older host restarts too');
  assert.equal(claimAuthRestart(stateDir, { now: t0 + 2000, startedAt: t0 + 500 }), false, 'a host with the new key waits');
  assert.equal(claimAuthRestart(stateDir, { now: t0 + AUTH_RESTART_MS, startedAt: t0 + 500 }), true, 'after the period it may restart');
});
