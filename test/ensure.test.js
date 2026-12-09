import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureHost } from '../lib/ensure.js';
import { main as ensureHostMain } from '../bin/ensure-host.js';
import { runCmd } from '../lib/exec.js';

const WS = 'w9';
const TAB = 'w9:t1';
const SETTINGS = { issueTabLabel: 'Crew' };

function tempDir(t, prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const shell = { foreground_processes: [{ pid: 7, name: 'zsh', argv0: '-zsh', argv: ['-zsh'] }] };
const busy = { foreground_processes: [{ pid: 7, name: 'zsh', argv: ['-zsh'] }, { pid: 8, name: 'vim', argv: ['vim', 'notes'] }] };

// A herdr with one Crew tab. `panes` lists each pane with its process info.
function herdr(panes, { checkout = '/wt/bit-1' } = {}) {
  const calls = [];
  const exec = (cmd, args, opts) => {
    if (cmd !== 'herdr') return runCmd(cmd, args, opts);
    calls.push(args);
    const ok = (result) => ({ status: 0, stdout: JSON.stringify({ result }), stderr: '' });
    const key = args.slice(0, 2).join(' ');
    if (key === 'tab list') return ok({ type: 'tab_list', tabs: [{ tab_id: TAB, workspace_id: WS, label: 'Crew · BIT-1' }] });
    if (key === 'pane list') return ok({ type: 'pane_list', panes: panes.map(({ info, ...pane }) => ({ tab_id: TAB, workspace_id: WS, ...pane })) });
    if (key === 'pane process-info') return ok({ type: 'pane_process_info', process_info: panes.find((p) => p.pane_id === args[3])?.info });
    if (key === 'workspace get') return ok({ type: 'workspace_info', workspace: { workspace_id: WS, tokens: { crew_orchestrator_pane: 'w9:p1' }, worktree: { checkout_path: checkout } } });
    if (key === 'plugin pane') return ok({ type: 'plugin_pane_opened', plugin_pane: { pane: { pane_id: 'w9:p9' } } });
    return { status: 0, stdout: '', stderr: '' };
  };
  return { exec, calls };
}

test('a pane with the host token stops the open', async () => {
  const fake = herdr([
    { pane_id: 'w9:p1', label: 'Orchestrator', cwd: '/wt/bit-1', info: shell },
    { pane_id: 'w9:p3', label: 'Issue · BIT-1', cwd: '/plugin', tokens: { 'wfl-host': '1' }, info: shell },
  ]);
  const result = await ensureHost(WS, { env: { HOME: '/nowhere' }, exec: fake.exec, settings: SETTINGS, guard: () => null });
  assert.deepEqual(result, { status: 'present', paneId: 'w9:p3' });
  assert.equal(fake.calls.some((args) => args[0] === 'plugin' || args[1] === 'close'), false);
});

test('a pane that runs the host script without the token yet waits, then returns starting', async () => {
  const hostRun = { foreground_processes: [{ pid: 9, name: 'node', argv: ['node', '/plugin/bin/slot-host.js'] }] };
  const fake = herdr([
    { pane_id: 'w9:p1', label: 'Orchestrator', cwd: '/wt/bit-1', info: shell },
    { pane_id: 'w9:p3', label: 'Issue', cwd: '/plugin', info: hostRun },
  ]);
  let clock = 0;
  const slept = [];
  const result = await ensureHost(WS, {
    env: { HOME: '/nowhere' }, exec: fake.exec, settings: SETTINGS, guard: () => null,
    now: () => clock, sleep: async (ms) => { slept.push(ms); clock += ms; }, waitMs: 1000,
  });
  assert.deepEqual(result, { status: 'starting', paneId: 'w9:p3' });
  assert.equal(slept.reduce((a, b) => a + b, 0), 1000);
  assert.equal(fake.calls.some((args) => args[0] === 'plugin' || args[1] === 'close'), false);
});

test('a stale Issue shell closes only when its label, the plugin root cwd and a lone shell all match', async (t) => {
  const root = tempDir(t, 'wfl-root-');
  const other = tempDir(t, 'wfl-other-');
  const fake = herdr([
    { pane_id: 'w9:p1', label: 'Orchestrator · BIT-1', cwd: '/wt/bit-1', info: shell },
    { pane_id: 'w9:p3', label: 'Issue', cwd: root, info: shell },
    { pane_id: 'w9:p4', label: 'Issue / Utility', cwd: other, info: shell },
    { pane_id: 'w9:p5', label: 'Notes', cwd: root, info: shell },
    { pane_id: 'w9:p6', label: 'Issue', cwd: root, info: busy },
    { pane_id: 'w9:p7', label: 'Issue', cwd: root, foreground_cwd: other, info: shell },
  ]);
  await ensureHost(WS, { env: { HOME: '/nowhere' }, exec: fake.exec, settings: SETTINGS, pluginRoot: root, guard: () => null });
  const closed = fake.calls.filter((args) => args[1] === 'close').map((args) => args[2]);
  assert.deepEqual(closed, ['w9:p3']);
});

test('the pane opens below the orchestrator with the workspace checkout, and the split moves', async (t) => {
  const root = tempDir(t, 'wfl-root-');
  const fake = herdr([{ pane_id: 'w9:p1', label: 'Orchestrator · BIT-1', cwd: '/wt/bit-1', info: shell }]);
  // A Plus quick action that runs bin/show.js passes its own plugin ID in the environment.
  const env = { HOME: '/nowhere', HERDR_PLUGIN_ID: 'cloudmanic.herdr-plus' };
  const result = await ensureHost(WS, { env, exec: fake.exec, settings: SETTINGS, pluginRoot: root, guard: () => null });
  assert.deepEqual(result, { status: 'opened', paneId: 'w9:p9' });
  const open = fake.calls.find((args) => args[0] === 'plugin');
  assert.equal(open[open.indexOf('--plugin') + 1], 'tdi.worktree-from-linear');
  assert.equal(open[open.indexOf('--entrypoint') + 1], 'host');
  assert.equal(open[open.indexOf('--target-pane') + 1], 'w9:p1');
  assert.equal(open[open.indexOf('--direction') + 1], 'down');
  assert.ok(open.includes('HERDR_WFP_CWD=/wt/bit-1'));
  assert.equal(open.includes('--cwd'), false);
  const resize = fake.calls.find((args) => args[1] === 'resize');
  assert.equal(resize[resize.indexOf('--pane') + 1], 'w9:p9');
});

test('a guard refusal for the workspace stops the open and closes nothing', async (t) => {
  const home = tempDir(t, 'wfl-home-');
  const root = tempDir(t, 'wfl-root-');
  mkdirSync(join(home, 'dot', 'bin'), { recursive: true });
  writeFileSync(join(home, 'dot', 'bin', 'agent-service-env'), `#!/bin/sh
[ "$1 $2" = 'status linear-ember,linear-hsys' ] || exit 91
[ "$HERDR_WORKSPACE_ID" = ${WS} ] && exit 3
exit 0
`, { mode: 0o700 });
  const fake = herdr([
    { pane_id: 'w9:p1', label: 'Orchestrator', cwd: '/wt/bit-1', info: shell },
    { pane_id: 'w9:p3', label: 'Issue', cwd: root, info: shell },
  ], { checkout: root });
  const result = await ensureHost(WS, { env: { HOME: home, PATH: '/usr/bin:/bin', HERDR_WORKSPACE_ID: 'w1' }, exec: fake.exec, settings: SETTINGS, pluginRoot: root });
  assert.deepEqual(result, { status: 'guarded' });
  assert.equal(fake.calls.some((args) => args[0] === 'plugin' || args[1] === 'close' || args[1] === 'resize'), false);
});

test('a guard check that exits with another code stops the open and states the reason', async (t) => {
  const home = tempDir(t, 'wfl-home-');
  const root = tempDir(t, 'wfl-root-');
  mkdirSync(join(home, 'dot', 'bin'), { recursive: true });
  writeFileSync(join(home, 'dot', 'bin', 'agent-service-env'), `#!/bin/sh
echo 'MISSING LINEAR_KEY: agent-service-env run linear-ember' >&2
exit 1
`, { mode: 0o700 });
  const fake = herdr([
    { pane_id: 'w9:p1', label: 'Orchestrator', cwd: '/wt/bit-1', info: shell },
    { pane_id: 'w9:p3', label: 'Issue', cwd: root, info: shell },
  ], { checkout: root });
  const result = await ensureHost(WS, { env: { HOME: home, PATH: '/usr/bin:/bin' }, exec: fake.exec, settings: SETTINGS, pluginRoot: root });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /guard check for w9 exited 1: MISSING LINEAR_KEY/);
  assert.equal(fake.calls.some((args) => args[0] === 'plugin' || args[1] === 'close'), false);
});

test('ensure-host prints one line for each workspace, a missing tab label included', async () => {
  const results = {
    w1: { status: 'present', paneId: 'w1:p3' },
    w2: { status: 'no-tab' },
    w3: { status: 'failed', error: 'herdr is down' },
  };
  const lines = [];
  const code = await ensureHostMain({
    argv: ['--all'], env: {}, list: () => Object.keys(results), ensure: async (id) => results[id], log: (line) => lines.push(line),
  });
  assert.equal(code, 1);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /w1: the Issue pane is w1:p3/);
  assert.match(lines[1], /w2: .*doesn't set issueTabLabel/);
  assert.match(lines[2], /w3: .*herdr is down/);
});
