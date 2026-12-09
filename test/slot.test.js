import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverToHost, readWorktreeWorkspace } from '../lib/slot.js';

const WS = 'w9';
const TAB = 'w9:t1';
const CHECKOUT = '/wt/bit-1';

const tab = (over = {}) => ({ tab_id: TAB, workspace_id: WS, number: 1, label: 'Crew', focused: true, pane_count: 4, agent_status: 'unknown', ...over });
const pane = (over = {}) => ({ pane_id: 'w9:p2', tab_id: TAB, workspace_id: WS, terminal_id: 't', focused: false, agent_status: 'unknown', revision: 0, label: 'Issue', ...over });

const worktreeStdout = (over = {}) => JSON.stringify({
  id: 'cli:worktree:create',
  result: {
    type: 'worktree_created',
    workspace: { workspace_id: WS, number: 8, label: 'BIT-1', focused: true, pane_count: 4, tab_count: 1, active_tab_id: TAB, agent_status: 'unknown' },
    tab: tab(),
    root_pane: pane({ pane_id: 'w9:p1', label: 'Orchestrator' }),
    worktree: { path: CHECKOUT, label: 'bit-1', is_bare: false, is_detached: false, is_prunable: false, is_linked_worktree: true },
    ...over,
  },
});

// A herdr whose `pane list` returns `panes` for every workspace it is asked about.
function herdr(panes) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push(args);
    if (args[0] === 'pane' && args[1] === 'list') {
      return { status: 0, stdout: JSON.stringify({ result: { type: 'pane_list', panes } }), stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  return { exec, calls };
}

test('delivery writes the show token on the wfl-host pane of the given workspace only', async () => {
  const fake = herdr([
    pane({ pane_id: 'w8:p3', workspace_id: 'w8', tokens: { 'wfl-host': '1' } }),
    pane({ pane_id: 'w9:p1', label: 'Orchestrator' }),
    pane({ pane_id: 'w9:p3', tokens: { 'wfl-host': '1' } }),
  ]);
  const result = await deliverToHost(WS, 'BIT-1', { env: {}, exec: fake.exec, ensure: () => assert.fail('a host exists') });
  assert.deepEqual(result, { ok: true, paneId: 'w9:p3' });
  const writes = fake.calls.filter((args) => args[1] === 'report-metadata');
  assert.equal(writes.length, 1);
  assert.equal(writes[0][2], 'w9:p3');
  assert.ok(writes[0].includes('wfl-show=BIT-1'));
});

test('without a host the call runs ensure once, waits, and returns not ok', async () => {
  const fake = herdr([pane({ pane_id: 'w9:p1', label: 'Orchestrator' })]);
  const ensured = [];
  let clock = 0;
  const result = await deliverToHost(WS, 'BIT-1', {
    env: {}, exec: fake.exec, ensure: async (id) => { ensured.push(id); return { status: 'opened', paneId: 'w9:p9' }; },
    now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs: 2000, pollMs: 500,
  });
  assert.equal(result.ok, false);
  assert.match(result.error, /didn't start within 2000 ms/);
  assert.deepEqual(ensured, [WS]);
  assert.equal(fake.calls.some((args) => args[1] === 'report-metadata'), false);
});

test('readWorktreeWorkspace takes the workspace from the reply, and rejects an incoherent one', () => {
  const good = readWorktreeWorkspace(worktreeStdout());
  assert.deepEqual(good, { ok: true, workspaceId: WS, checkoutPath: CHECKOUT });
  assert.match(readWorktreeWorkspace('not json').error, /unparseable/);
  assert.match(readWorktreeWorkspace('{"result":{}}').error, /no workspace id/);
  const foreignTab = worktreeStdout({ tab: tab({ workspace_id: 'w8' }) });
  assert.match(readWorktreeWorkspace(foreignTab).error, /tab belongs to w8/);
  const foreignPane = worktreeStdout({ root_pane: pane({ workspace_id: 'w8' }) });
  assert.match(readWorktreeWorkspace(foreignPane).error, /root pane belongs to w8/);
});

test('readWorktreeWorkspace demands an absolute checkout path from the reply', () => {
  assert.match(readWorktreeWorkspace(worktreeStdout({ worktree: { path: 'wt/bit-1' } })).error, /absolute checkout/);
  assert.match(readWorktreeWorkspace(worktreeStdout({ worktree: {} })).error, /absolute checkout/);
  // The older reply shape carries it under the workspace instead.
  const nested = JSON.stringify({ result: {
    workspace: { workspace_id: WS, worktree: { checkout_path: CHECKOUT } },
  } });
  assert.equal(readWorktreeWorkspace(nested).checkoutPath, CHECKOUT);
});

test('a delivery runs the ensure steps again until Plus names the Crew tab', async () => {
  let hosted = false;
  const exec = (cmd, args) => {
    if (args[0] === 'pane' && args[1] === 'list') {
      const panes = hosted ? [pane({ pane_id: 'w9:p9', tokens: { 'wfl-host': '1' } })] : [];
      return { status: 0, stdout: JSON.stringify({ result: { type: 'pane_list', panes } }), stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  const results = [{ status: 'no-tab' }, { status: 'no-tab' }, { status: 'opened', paneId: 'w9:p9' }];
  let clock = 0;
  const result = await deliverToHost(WS, 'BIT-1', {
    env: {}, exec, settings: { issueTabLabel: 'Crew' },
    ensure: async () => { const next = results.shift(); hosted = next.status === 'opened'; return next; },
    now: () => clock, sleep: async (ms) => { clock += ms; }, waitMs: 10000, pollMs: 500,
  });
  assert.deepEqual(result, { ok: true, paneId: 'w9:p9' });
  assert.equal(results.length, 0);
});
