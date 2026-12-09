import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../lib/run.js';
import { issueCache, loadListConfig } from '../lib/cache.js';
import { plusFixture } from './support/plus-fixture.js';

const SAMPLE_NODE = { identifier: 'BIT-1', title: 'Do it', branchName: 'tdi/bit-1-do-it', url: 'u', state: { name: 'Todo' }, assignee: { displayName: 'D' }, team: { key: 'BIT' } };
const SAMPLE = JSON.stringify({ data: { issues: { nodes: [SAMPLE_NODE] } } });
const sampleText = (options) => JSON.parse(options.body).variables.id
  ? JSON.stringify({ data: { issue: SAMPLE_NODE } }) : SAMPLE;
const sampleFetch = async (_url, options) => ({ ok: true, status: 200, text: async () => sampleText(options) });

function keyDir(config = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wfl-run-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ linearApiKey: 'k', ...config }));
  return dir;
}

const backend = plusFixture();
after(() => backend.close());
function fakeExec() {
  const calls = [];
  const exec = (cmd, args = [], opts = {}) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git' && args.includes('--porcelain')) return { status: 0, stdout: `worktree ${args[1]}\nHEAD abc\n`, stderr: '' };
    return backend.reply(cmd, args, opts) || { status: 0, stdout: '', stderr: '' };
  };
  return { exec, calls };
}

test('run delegates identifier and title to the shared policy and applies its choice', async () => {
  const dir = keyDir();
  const { exec, calls } = fakeExec();
  const fetchFn = sampleFetch;
  const code = await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo', HERDR_BIN_PATH: 'herdr' }, exec, fetchFn, select: async (list) => list[0], log: () => {} });
  assert.equal(code, 0);
  const plan = calls.find((c) => c[1] === 'plan-worktree');
  assert.deepEqual(plan.slice(2), ['--cwd', '/repo', '--name', 'Do it', '--issue', 'BIT-1']);
  assert.ok(calls.some((c) => c[1] === 'apply-worktree' && c.includes(backend.plan.fingerprint)));
  assert.equal(calls.some((c) => c.includes('fetch') || c.includes('create')), false);
  rmSync(dir, { recursive: true, force: true });
});

test('run selects the Linear API key using the resolved repo root', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wfl-run-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    linearApiKeyEnvByPath: [{ contains: 'hsys', env: 'LINEAR_API_KEY_MATCH' }],
    linearApiKeyEnvDefault: 'LINEAR_API_KEY_DEFAULT',
  }));
  const { exec: baseExec } = fakeExec();
  const exec = (cmd, args = []) => {
    if (cmd === 'git' && args.includes('--porcelain')) {
      return { status: 0, stdout: 'worktree /repo/HSYS\nHEAD abc\n', stderr: '' };
    }
    return baseExec(cmd, args);
  };
  const fetchFn = async (_url, options) => {
    assert.equal(options.headers.Authorization, 'test-key-1');
    return { ok: true, status: 200, text: async () => '{"data":{"issues":{"nodes":[]}}}' };
  };
  const env = {
    HERDR_PLUGIN_CONFIG_DIR: dir,
    HERDR_WFP_CWD: '/repo/HSYS',
    LINEAR_API_KEY_MATCH: 'test-key-1',
    LINEAR_API_KEY_DEFAULT: 'test-key-default',
  };
  assert.equal(await run({ env, exec, fetchFn, log: () => {} }), 0);
  rmSync(dir, { recursive: true, force: true });
});

// A linked checkout and its main checkout can match different key rules. The key
// follows the invoking checkout, as it did before main-worktree selection.
test('run selects the Linear API key from the linked checkout, not the main worktree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wfl-run-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    linearApiKeyEnvByPath: [{ contains: 'hsys', env: 'LINEAR_API_KEY_MATCH' }],
    linearApiKeyEnvDefault: 'LINEAR_API_KEY_DEFAULT',
  }));
  const { exec: baseExec, calls } = fakeExec();
  const exec = (cmd, args = []) => {
    if (cmd === 'git' && args.includes('--porcelain')) {
      return { status: 0, stdout: 'worktree /repos/shared-api\nHEAD abc\n\nworktree /worktrees/hsys/shared-api\nHEAD def\n', stderr: '' };
    }
    return baseExec(cmd, args);
  };
  const fetchFn = async (_url, options) => {
    assert.equal(options.headers.Authorization, 'test-key-1');
    return { ok: true, status: 200, text: async () => sampleText(options) };
  };
  const env = {
    HERDR_PLUGIN_CONFIG_DIR: dir,
    HERDR_WFP_CWD: '/worktrees/hsys/shared-api',
    HERDR_BIN_PATH: 'herdr',
    LINEAR_API_KEY_MATCH: 'test-key-1',
    LINEAR_API_KEY_DEFAULT: 'test-key-default',
  };
  assert.equal(await run({ env, exec, fetchFn, select: async (list) => list[0], log: () => {} }), 0);
  const plan = calls.find((c) => c[1] === 'plan-worktree');
  assert.deepEqual(plan.slice(2, 4), ['--cwd', '/repos/shared-api']);   // Plus still plans from main.
  rmSync(dir, { recursive: true, force: true });
});

// Native replies in the shape herdr 0.9.0 prints them, for the slot delivery path.
const WS = 'w9';
const TAB = 'w9:t1';
const SLOT = 'w9:p2';
const CHECKOUT = '/wt/bit-1';
const WORKTREE_OUT = JSON.stringify({ result: {
  type: 'worktree_created',
  workspace: { workspace_id: WS, active_tab_id: TAB, label: 'BIT-1', number: 1, focused: true, pane_count: 2, tab_count: 1, agent_status: 'unknown' },
  tab: { tab_id: TAB, workspace_id: WS, label: 'Crew', number: 1, focused: true, pane_count: 2, agent_status: 'unknown' },
  root_pane: { pane_id: 'w9:p1', tab_id: TAB, workspace_id: WS, terminal_id: 't1', focused: true, agent_status: 'unknown', revision: 0, label: 'Orchestrator' },
  worktree: { branch: 'ingwon/bit-1-do-it', path: CHECKOUT, label: 'bit-1', is_bare: false, is_detached: false, is_prunable: false, is_linked_worktree: true },
} });
const SLOT_CONFIG = { showIssueDetails: true, issueTabLabel: 'Crew' };

// git answers plus a herdr whose Crew tab holds the Issue pane. `hosted` sets the host token.
function slotExec({ worktreeExists = false, hosted = true } = {}) {
  const calls = [];
  const options = [];
  const exec = (cmd, args = [], opts = {}) => {
    calls.push([cmd, ...args]);
    options.push(opts);
    if (cmd === 'git' && args.includes('--porcelain')) return { status: 0, stdout: `worktree ${args[1]}\nHEAD abc\n`, stderr: '' };
    const shared = backend.reply(cmd, args, opts, { checkout: worktreeExists, output: WORKTREE_OUT });
    if (shared) return shared;
    if (args[0] === 'tab' && args[1] === 'list') {
      return { status: 0, stdout: JSON.stringify({ result: { type: 'tab_list', tabs: [{ tab_id: TAB, workspace_id: WS, label: 'Crew', number: 1, focused: true, pane_count: 2, agent_status: 'unknown' }] } }), stderr: '' };
    }
    if (args[0] === 'pane' && args[1] === 'list') {
      return { status: 0, stdout: JSON.stringify({ result: { type: 'pane_list', panes: [
        { pane_id: 'w9:p1', tab_id: TAB, workspace_id: WS, terminal_id: 't1', focused: true, agent_status: 'unknown', revision: 0, label: 'Orchestrator' },
        { pane_id: SLOT, tab_id: TAB, workspace_id: WS, terminal_id: 't2', focused: false, agent_status: 'unknown', revision: 0, label: 'Issue',
          tokens: hosted ? { 'wfl-host': '1' } : {} },
      ] } }), stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  return { exec, calls, options };
}

const deliveries = (calls) => calls.filter((c) => c[1] === 'pane' && c[2] === 'report-metadata');

// Nothing this plugin runs may write to a terminal or rearrange a layout.
const FORBIDDEN = ['run', 'send-input', 'send-keys', 'paste', 'split', 'swap', 'move', 'resize', 'zoom', 'close'];
function assertReadOnly(calls) {
  for (const c of calls) {
    for (const verb of FORBIDDEN) assert.equal(c.includes(verb), false, `must not run: ${c.join(' ')}`);
  }
}

async function runWithSlot(dir, { exec, select = async (list) => list[0], log = () => {}, deliver } = {}) {
  return run({
    env: {
      HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo', HERDR_BIN_PATH: 'herdr',
      HERDR_PLUGIN_ID: 'tdi.worktree-from-linear',
    },
    exec,
    ...(deliver ? { deliver } : {}),
    fetchFn: sampleFetch,
    select,
    log,
  });
}

test('run sets the show token on the Issue host of the new workspace', async () => {
  const dir = keyDir(SLOT_CONFIG);
  const { exec, calls } = slotExec();
  const logs = [];
  assert.equal(await runWithSlot(dir, { exec, log: (m) => logs.push(m) }), 0);
  const writes = deliveries(calls);
  assert.equal(writes.length, 1, JSON.stringify(logs));
  assert.equal(writes[0][3], SLOT);
  assert.ok(writes[0].includes('wfl-show=BIT-1'));
  assert.equal(logs.some((m) => /not delivered/.test(m)), false, logs.join(' | '));
  assertReadOnly(calls);
  // The workspace id comes from the worktree reply, never from whoever has focus.
  for (const c of calls.filter((x) => x[1] === 'pane' && x[2] === 'list')) assert.ok(c.includes(WS));
  assert.equal(calls.some((c) => c[2] === 'current'), false);
  rmSync(dir, { recursive: true, force: true });
});

// The old behavior skipped re-opens because it added a pane every time. Delivery targets
// a pane that is already there, so a re-open is exactly as valid as a fresh create.
test('run also delivers when an existing worktree is re-opened', async () => {
  const dir = keyDir(SLOT_CONFIG);
  const { exec, calls } = slotExec({ worktreeExists: true });
  assert.equal(await runWithSlot(dir, { exec }), 0);
  assert.ok(calls.some((c) => c.includes('apply-worktree')), 'shared policy applies the existing checkout');
  assert.equal(deliveries(calls).length, 1, 'the issue was still delivered');
  rmSync(dir, { recursive: true, force: true });
});

// The worktree is already right, so only the issue view is skipped.
test('a failed delivery leaves the worktree alone and reports why', async () => {
  const dir = keyDir(SLOT_CONFIG);
  const { exec, calls, options } = slotExec({ hosted: false });
  const logs = [];
  const deliver = async (workspaceId, identifier) => {
    assert.equal(workspaceId, WS);
    assert.equal(identifier, 'BIT-1');
    return { ok: false, error: `the Issue pane in ${WS} didn't start within 10000 ms` };
  };
  assert.equal(await runWithSlot(dir, { exec, log: (m) => logs.push(m), deliver }), 0);
  assert.ok(logs.some((m) => /created worktree for BIT-1/.test(m)), 'the worktree still succeeded');
  assert.ok(logs.some((m) => /not delivered: the Issue pane in w9/.test(m)), logs.join(' | '));
  assertReadOnly(calls);
  // The notification that reports the failure has a bound: a server that accepts a command
  // and never answers cannot hold the picker open.
  for (const [i, call] of calls.entries()) {
    if (call[0] !== 'herdr' || call[1] !== 'notification') continue;
    assert.equal(typeof options[i].timeout, 'number', `${call.join(' ')} was spawned with no timeout`);
  }
  assert.ok(calls.some((c) => c[1] === 'notification'), 'the failure was notified');
  rmSync(dir, { recursive: true, force: true });
});

test('run does NOT touch the slot unless showIssueDetails is set', async () => {
  const dir = keyDir(); // default: showIssueDetails off
  const { exec, calls } = slotExec();
  assert.equal(await runWithSlot(dir, { exec }), 0);
  assert.equal(calls.some((c) => c[1] === 'pane' || c[1] === 'tab'), false);
  rmSync(dir, { recursive: true, force: true });
});

test('cancelling changes nothing: no worktree, no inventory, no input', async () => {
  const dir = keyDir(SLOT_CONFIG);
  const { exec, calls } = slotExec();
  assert.equal(await runWithSlot(dir, { exec, select: async () => null }), 0);
  assert.equal(calls.some((c) => c[0] === 'herdr'), false);
  assert.equal(calls.some((c) => c.includes('fetch')), false);
  rmSync(dir, { recursive: true, force: true });
});

test('run is a no-op when there are no issues', async () => {
  const dir = keyDir();
  const { exec } = fakeExec();
  const fetchFn = async () => ({ ok: true, status: 200, text: async () => '{"data":{"issues":{"nodes":[]}}}' });
  const logs = [];
  const code = await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo' }, exec, fetchFn, select: async () => null, log: (m) => logs.push(m) });
  assert.equal(code, 0);
  assert.ok(logs.some((m) => /no issues/.test(m)));
  rmSync(dir, { recursive: true, force: true });
});

test('run is a no-op when the user cancels', async () => {
  const dir = keyDir();
  const { exec, calls } = fakeExec();
  const fetchFn = sampleFetch;
  const code = await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo' }, exec, fetchFn, select: async () => null, log: () => {} });
  assert.equal(code, 0);
  assert.equal(calls.some((c) => c.includes('fetch')), false);
  rmSync(dir, { recursive: true, force: true });
});

test('run routes the worktree to the repo mapped to the issue team', async () => {
  const dir = keyDir({ repos: { BIT: '/mapped-repo' } });
  const { exec, calls } = fakeExec();
  const fetchFn = sampleFetch;
  const code = await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo', HERDR_BIN_PATH: 'herdr' }, exec, fetchFn, select: async (list) => list[0], log: () => {} });
  assert.equal(code, 0);
  const create = calls.find((c) => c[1] === 'plan-worktree');
  assert.ok(create.includes('/mapped-repo'));
  assert.ok(!create.includes('/repo'));
  rmSync(dir, { recursive: true, force: true });
});

test('run falls back to the invoking repo for an unmapped team', async () => {
  const dir = keyDir({ repos: { OTHER: '/elsewhere' } });
  const { exec, calls } = fakeExec();
  const fetchFn = sampleFetch;
  const code = await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo', HERDR_BIN_PATH: 'herdr' }, exec, fetchFn, select: async (list) => list[0], log: () => {} });
  assert.equal(code, 0);
  assert.ok(calls.find((c) => c[1] === 'plan-worktree').includes('/repo'));
  rmSync(dir, { recursive: true, force: true });
});

test('run labels the new workspace with the issue identifier', async () => {
  const dir = keyDir();
  const { exec, calls } = fakeExec();
  const fetchFn = sampleFetch;
  await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo', HERDR_BIN_PATH: 'herdr' }, exec, fetchFn, select: async (l) => l[0], log: () => {} });
  const report = calls.find((c) => c.includes('report-metadata'));
  assert.ok(report, 'reports workspace metadata');
  assert.deepEqual(report, ['herdr', 'workspace', 'report-metadata', 'w9',
    '--source', 'plugin:tdi.worktree-from-linear', '--token', 'linear=BIT-1']);
  rmSync(dir, { recursive: true, force: true });
});

test('run still succeeds when the sidebar label cannot be reported', async () => {
  const dir = keyDir();
  const { exec: inner } = fakeExec();
  const exec = (cmd, args = []) => (args[0] === 'workspace'
    ? { status: 2, stdout: '', stderr: 'unrecognized subcommand\n' }
    : inner(cmd, args));
  const fetchFn = sampleFetch;
  const warnings = [];
  const logs = [];
  const code = await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo' }, exec, fetchFn, select: async (l) => l[0], log: (m) => logs.push(m), warn: (m) => warnings.push(m) });
  assert.equal(code, 0);
  assert.match(warnings[0], /sidebar issue label failed/);
  assert.ok(logs.some((m) => /created worktree for BIT-1/.test(m)), 'still reports the worktree it made');
  rmSync(dir, { recursive: true, force: true });
});

test('cancelling the shared candidate picker never applies or delivers', async () => {
  const dir = keyDir(SLOT_CONFIG);
  const { exec, calls } = fakeExec();
  try {
    assert.equal(await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo' }, exec,
      fetchFn: sampleFetch,
      select: async (list) => ({ ...list[0], branchName: undefined }), selectWorktree: async () => null, log: () => {},
    }), 0);
    assert.ok(calls.some((c) => c[1] === 'plan-worktree'));
    assert.equal(calls.some((c) => c[1] === 'apply-worktree' || c[1] === 'pane' || c[1] === 'tab'), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function runQuery(t, { query, row = '', config = {}, missing = false, list = true, cancel = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wfl-query-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    linearApiKeyEnvDefault: 'LIST_KEY', linearApiKeyEnvByTeam: { IC: 'IC_KEY', BIT: 'BIT_KEY' }, ...config,
  }));
  const calls = [];
  const fetches = [];
  const logs = [];
  const env = { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo', HERDR_WFP_MODE: 'start',
    HERDR_WFP_START_PANE: 'w1:p1', TASK_BIN: '/task', LIST_KEY: 'list-only', IC_KEY: 'ic-only', BIT_KEY: 'bit-only' };
  const code = await run({ env, log: (m) => logs.push(m), exec: (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    if (cmd === 'git') return { status: 0, stdout: 'worktree /repo\nHEAD abc\n' };
    if (cmd === 'sh') return { status: 0 };
    if (cmd === 'fzf') return { status: cancel ? 130 : 0, stdout: `${query}\n${row}\n` };
    if (cmd === '/task') return { status: 0, stdout: 'Started' };
    assert.equal(cmd, 'herdr');
    assert.equal(args[0], 'notification');
    assert.ok(opts.timeout > 0);
    return { status: 0 };
  }, fetchFn: async (_url, opts) => {
    const body = JSON.parse(opts.body);
    fetches.push({ body, key: opts.headers.Authorization });
    if (body.variables.id) return { ok: true, text: async () => JSON.stringify(missing
      ? { errors: [{ message: 'Entity not found: Issue' }] }
      : { data: { issue: { identifier: body.variables.id, title: 'Found', branchName: 'found' } } }) };
    return { ok: true, text: async () => list ? SAMPLE : '{"data":{"issues":{"nodes":[]}}}' };
  } });
  return { code, calls, fetches, logs };
}

test('run loads a missing lowercase ID once with its team key', async (t) => {
  const result = await runQuery(t, { query: 'ic-1516', row: 'BIT-1 Do it' });
  assert.equal(result.code, 0);
  assert.deepEqual(result.fetches.map((request) => [request.body.variables.id, request.key]), [[undefined, 'list-only'], ['IC-1516', 'ic-only']]);
  assert.ok(result.calls.some((call) => call[0] === '/task' && call.includes('IC-1516 [M]')));
});

test('run reads a listed full ID with its team key before the highlighted row', async (t) => {
  const result = await runQuery(t, { query: 'bit-1', row: 'OTHER-2 Other' });
  assert.equal(result.code, 0);
  assert.equal(result.fetches.length, 2);
  assert.equal(result.fetches[1].key, 'bit-only');
  assert.ok(result.calls.some((call) => call[0] === '/task' && call.includes('BIT-1 [M]')));
});

test('run handles each bare number rule', async (t) => {
  for (const [config, row, expected] of [
    [{ idTeamKey: 'IC', teamKey: 'BIT' }, '', 'IC-1516'],
    [{ teamKey: 'BIT' }, '', 'BIT-1516'], [{}, '', null],
    [{ idTeamKey: 'IC' }, 'BIT-1 Do it', 'BIT-1'],
  ]) {
    const result = await runQuery(t, { query: '1516', row, config });
    assert.equal(result.code, 0);
    const task = result.calls.find((call) => call[0] === '/task');
    assert.equal(task?.[2] ?? null, expected ? `${expected} [M]` : null);
    assert.equal(result.fetches.length, expected ? 2 : 1);
    if (row) assert.equal(result.fetches[1].key, 'list-only');
  }
});

test('missing issues log and notify without a task or worktree', async (t) => {
  const result = await runQuery(t, { query: 'IC-1516', missing: true });
  assert.equal(result.code, 1);
  assert.deepEqual(result.logs, ['worktree-from-linear: issue IC-1516 not found']);
  assert.ok(result.calls.some((call) => call.includes('notification') && call.includes(result.logs[0])));
  assert.equal(result.calls.some((call) => call[0] === '/task' || call.includes('plan-worktree') || call.includes('apply-worktree')), false);
});

test('unknown team routing fails before an ID request', async (t) => {
  const result = await runQuery(t, { query: 'UNKNOWN-1' });
  assert.equal(result.code, 1);
  assert.match(result.logs[0], /configure issue team routing for UNKNOWN/);
  assert.equal(result.fetches.length, 1);
});

test('empty lists still open the picker and can load an ID', async (t) => {
  const result = await runQuery(t, { query: 'IC-1516', list: false });
  assert.equal(result.code, 0);
  assert.equal(result.fetches.length, 2);
  assert.equal(result.logs[0], 'worktree-from-linear: no issues');
  assert.ok(result.calls.some((call) => call[0] === 'fzf'));
});

test('Esc keeps the cancel result and skips lookup', async (t) => {
  const result = await runQuery(t, { query: 'IC-1516', cancel: true });
  assert.equal(result.code, 0);
  assert.deepEqual(result.logs, ['worktree-from-linear: cancelled']);
  assert.equal(result.fetches.length, 1);
});

async function showHere(t, { hostless = false } = {}) {
  const dir = keyDir({ ...SLOT_CONFIG, showIssueDetails: false });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fake = slotExec({ hosted: !hostless });
  const logs = [];
  const cacheEnv = { HOME: dir };
  const loaded = loadListConfig(dir, '/repo', cacheEnv);
  const cache = issueCache(loaded.config, { env: cacheEnv, workspace: loaded.workspace });
  cache.write([{ identifier: 'BIT-1', title: 'Cached title' }]);
  let listFetches = 0;
  const code = await run({ env: { HOME: dir, HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo',
    HERDR_WFP_MODE: 'show', HERDR_WFP_WORKSPACE: WS,
    HERDR_PLUGIN_CONTEXT_JSON: '{"workspace_id":"wrong","focused_pane_id":"wrong:p1"}' },
    exec: (cmd, args, opts) => {
      assert.equal(args.includes('plan-worktree') || args.includes('apply-worktree'), false);
      if (args[0] === 'workspace' && args[1] === 'get') {
        fake.calls.push([cmd, ...args]);
        assert.equal(args[2], WS);
        return { status: 0, stdout: WORKTREE_OUT };
      }
      return fake.exec(cmd, args, opts);
    }, fetchFn: async (_url, opts) => {
      assert.equal(JSON.parse(opts.body).variables.id, undefined, 'show must not look up the cached row');
      listFetches++;
      return { ok: true, text: async () => SAMPLE };
    },
    select: async (issues, options) => {
      assert.equal(issues[0].title, 'Cached title');
      await options.refresh();
      return issues[0];
    },
    selectWorktree: () => assert.fail('show must not choose a worktree'), log: (m) => logs.push(m),
    ...(hostless ? { deliver: async () => ({ ok: false, error: 'no issue host in w9' }) } : {}),
  });
  assert.equal(listFetches, 1);
  return { code, logs, calls: fake.calls };
}

test('show uses the cached row without an extra read and respects showIssueDetails false', async (t) => {
  const result = await showHere(t);
  assert.equal(result.code, 0, result.logs.join('\n'));
  const writes = deliveries(result.calls);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][3], SLOT);
  assert.ok(writes[0].includes('wfl-show=BIT-1'));
  assert.ok(result.calls.some((call) => call[1] === 'workspace' && call[2] === 'get' && call[3] === WS));
});

test('show delivery failure logs, notifies and returns 1', async (t) => {
  const result = await showHere(t, { hostless: true });
  assert.equal(result.code, 1);
  assert.ok(result.logs.some((message) => /not delivered: no issue host in w9/.test(message)));
  assert.ok(result.calls.some((call) => call[1] === 'notification' && call.includes(result.logs[0])));
  assert.equal(deliveries(result.calls).length, 0);
});

test('show rejects a missing or bad workspace before opening the picker', async () => {
  for (const workspace of [undefined, '', ' ', 'bad\nworkspace']) {
    await assert.rejects(run({ env: { HERDR_WFP_MODE: 'show', HERDR_WFP_WORKSPACE: workspace },
      exec: () => assert.fail('invalid workspace must not call native'),
      select: () => assert.fail('invalid workspace must not open picker'),
      fetchFn: () => assert.fail('invalid workspace must not fetch'),
    }), /valid invoking workspace ID/);
  }
  await assert.rejects(run({ env: { HERDR_WFP_MODE: 'show', HERDR_WFP_WORKSPACE: 'gone' },
    exec: () => ({ status: 1, stderr: 'workspace not found' }),
    select: () => assert.fail('missing workspace must not open picker'),
  }), /workspace not found/);
});

test('a mapped team works outside Git and normalizes a linked mapped checkout', async (t) => {
  const dir = keyDir({ repos: { BIT: '/mapped/linked' } });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { exec: inner, calls } = fakeExec();
  const exec = (cmd, args, opts) => {
    if (cmd === 'git') {
      assert.ok(args.includes('--porcelain'));
      return args[1] === '/outside'
        ? { status: 1, stdout: '', stderr: 'not a repository' }
        : { status: 0, stdout: 'worktree /mapped/main\n\nworktree /mapped/linked\n', stderr: '' };
    }
    return inner(cmd, args, opts);
  };
  assert.equal(await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/outside' }, exec,
    fetchFn: sampleFetch,
    select: async (issues) => issues[0], log: () => {},
  }), 0);
  const plan = calls.find((call) => call[1] === 'plan-worktree');
  assert.equal(plan[plan.indexOf('--cwd') + 1], '/mapped/main');
});

test('a bad mapped path never falls back to the invoking repository', async (t) => {
  const dir = keyDir({ repos: { BIT: 'relative/path' } });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { exec, calls } = fakeExec();
  await assert.rejects(run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo' }, exec,
    fetchFn: sampleFetch,
    select: async (issues) => issues[0], log: () => {},
  }), /explicit invoking checkout/);
  assert.equal(calls.some((call) => call.includes('plan-worktree') || call.includes('apply-worktree')), false);
});

test('workspace issue metadata does not rename Crew labels or replace Crew tokens', async (t) => {
  const dir = keyDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { exec, calls } = fakeExec();
  await run({ env: { HERDR_PLUGIN_CONFIG_DIR: dir, HERDR_WFP_CWD: '/repo' }, exec,
    fetchFn: sampleFetch,
    select: async (issues) => issues[0], log: () => {},
  });
  const reports = calls.filter((call) => call.includes('report-metadata'));
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0], ['herdr', 'workspace', 'report-metadata', 'w9',
    '--source', 'plugin:tdi.worktree-from-linear', '--token', 'linear=BIT-1']);
  assert.equal(calls.some((call) => call.includes('rename') || call.some((arg) => arg.startsWith('crew_'))), false);
});
