// The issue host in a real pty, with herdr and Linear replaced. A stub herdr binary logs
// its calls. Linear is a fetch replaced inside the host process. No herdr server runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLEAR } from '../lib/viewer.js';
import { PTY_WRAPPER, ptyAvailable, until } from './pty.mjs';
import { main } from '../bin/slot-host.js';

const PANE = 'w9:p2';
const HOST_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'slot-host.js');

async function fakeHostView(t, { reenter = false } = {}) {
  const configDir = tempDir(t, 'wfl-view-cfg-');
  const checkout = tempDir(t, 'wfl-view-wt-');
  const alpha = { identifier: 'IC-1', title: 'Alpha', url: 'https://linear.app/a/issue/IC-1' };
  const beta = { identifier: 'IC-2', title: 'Beta', url: 'https://linear.app/a/issue/IC-2' };
  let current = { ids: ['IC-1', 'IC-2'], selected: 'IC-1', issues: new Map([['IC-1', alpha], ['IC-2', beta]]), override: null, error: '' };
  let onUpdate;
  let key;
  let out = '';
  const events = [];
  const fullIds = [];
  const opened = [];
  const renames = [];
  const host = {
    checkout,
    view: () => current,
    setFull: (id) => {
      fullIds.push(id);
      if (reenter) onUpdate(current);
    },
    startList: () => onUpdate(current),
    close: () => {},
  };
  const code = await main({
    env: { HERDR_PANE_ID: PANE, HERDR_PLUGIN_CONFIG_DIR: configDir, HERDR_WFP_CWD: checkout },
    install: () => {},
    start: (options) => { onUpdate = options.onListUpdate; return host; },
    stamp: () => 'stamp',
    every: () => null,
    exec: (command, args) => { renames.push([command, ...args]); return { status: 0 }; },
    show: (issue, options) => {
      assert.equal(options.onKey, key);
      events.push(['render', issue.identifier, issue.title]);
      return () => events.push(['stop', issue.identifier, issue.title]);
    },
    holdInput: (onKey) => { key = onKey; },
    open: (issue) => { if (issue) opened.push(issue.url); },
    output: { columns: 80, write: (text) => { out += text; } },
  });
  assert.equal(code, 0);
  return {
    alpha, beta, events, fullIds, opened, renames,
    screen: () => lastScreen(out),
    key: (value) => key(value),
    update: (patch = {}) => { current = { ...current, ...patch }; onUpdate(current); },
  };
}

test('a full view switch stops the old render once and renders the selected issue once', async (t) => {
  const view = await fakeHostView(t, { reenter: true });
  view.key(0x0d);
  view.update({ selected: 'IC-2' });
  view.update();
  assert.deepEqual(view.events, [['render', 'IC-1', 'Alpha'], ['stop', 'IC-1', 'Alpha'], ['render', 'IC-2', 'Beta']]);
  assert.deepEqual(view.fullIds, ['IC-1', 'IC-2']);
  assert.equal(view.renames.at(-1).at(-1), 'Issue · IC-2');
  view.key(0x6f);
  assert.deepEqual(view.opened, [view.beta.url]);
});

test('the full view redraws changed JSON once and leaves equal JSON on screen', async (t) => {
  const view = await fakeHostView(t);
  view.key(0x0d);
  view.update({ selected: 'IC-2' });
  const changed = { ...view.beta, title: 'Beta revised' };
  view.update({ issues: new Map([['IC-2', changed]]) });
  view.update({ issues: new Map([['IC-2', { ...changed }]]) });
  assert.deepEqual(view.events, [
    ['render', 'IC-1', 'Alpha'], ['stop', 'IC-1', 'Alpha'], ['render', 'IC-2', 'Beta'],
    ['stop', 'IC-2', 'Beta'], ['render', 'IC-2', 'Beta revised'],
  ]);
  assert.deepEqual(view.fullIds, ['IC-1', 'IC-2']);
});

test('a full view switch clears old details and waits for the selected issue', async (t) => {
  const view = await fakeHostView(t);
  view.key(0x0d);
  view.update({ selected: 'IC-2', issues: new Map([['IC-1', view.alpha]]) });
  assert.equal(view.screen(), 'Loading IC-2...\n');
  assert.deepEqual(view.events, [['render', 'IC-1', 'Alpha'], ['stop', 'IC-1', 'Alpha']]);
  assert.deepEqual(view.fullIds, ['IC-1', 'IC-2']);
  view.key(0x6f);
  assert.deepEqual(view.opened, []);
  view.update({ issues: new Map([['IC-2', view.beta]]) });
  view.update();
  assert.deepEqual(view.events.at(-1), ['render', 'IC-2', 'Beta']);
  assert.equal(view.events.length, 3);
  view.key(0x6f);
  assert.deepEqual(view.opened, [view.beta.url]);
});

test('null selection stops the full render and returns to ready text', async (t) => {
  const view = await fakeHostView(t);
  view.key(0x0d);
  view.update({ selected: null, ids: [], issues: new Map() });
  assert.deepEqual(view.events, [['render', 'IC-1', 'Alpha'], ['stop', 'IC-1', 'Alpha']]);
  assert.deepEqual(view.fullIds, ['IC-1', null]);
  assert.match(view.screen(), /Ready in/);
  view.key(0x6f);
  assert.deepEqual(view.opened, []);
  view.update();
  assert.equal(view.events.length, 2);
});

for (const exitKey of [0x1b, 0x0d, 0x71]) {
  for (const loading of [false, true]) {
    test(`key ${exitKey} leaves the switched full view with loading=${loading}`, async (t) => {
      const view = await fakeHostView(t);
      view.key(0x0d);
      view.update({ selected: 'IC-2', ...(loading ? { issues: new Map() } : {}) });
      view.key(exitKey);
      assert.deepEqual(view.fullIds, ['IC-1', 'IC-2', null]);
      assert.match(view.screen(), /▸ IC-2/);
      const events = [...view.events];
      view.update({ issues: new Map([['IC-2', view.beta]]) });
      assert.deepEqual(view.events, events, 'late details do not reopen the full view');
      assert.equal(view.events.filter(([event, id]) => event === 'stop' && id === 'IC-1').length, 1);
      assert.equal(view.events.filter(([event, id]) => event === 'stop' && id === 'IC-2').length, loading ? 0 : 1);
    });
  }
}


function tempDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function issueCheckout(t, ids) {
  const checkout = tempDir(t, 'wfl-e2e-list-');
  const git = (...args) => {
    const result = spawnSync('git', ['-C', checkout, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '-q');
  git('config', 'extensions.worktreeConfig', 'true');
  const setIds = (values) => {
    git('config', '--worktree', '--unset-all', 'harkness.issues');
    for (const id of values) git('config', '--worktree', '--add', 'harkness.issues', id);
  };
  for (const id of ids) git('config', '--worktree', '--add', 'harkness.issues', id);
  return { checkout, setIds };
}

function lastScreen(output) {
  return output.slice(output.lastIndexOf(CLEAR) + CLEAR.length);
}

// A stand-in for the herdr CLI that only records what it was asked to do. The host reaches
// herdr exclusively through HERDR_BIN_PATH, so an empty log proves no native call happened.
function stubHerdr(t, { body = 'exit 0' } = {}) {
  const dir = tempDir(t, 'wfl-e2e-stub-');
  const bin = join(dir, 'herdr-stub');
  const log = join(dir, 'calls.log');
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\ncase "$1 $2" in\n  'pane report-metadata') [ "$#" -ge 5 ] || exit 2 ;;\n  'pane rename') [ "$#" -eq 4 ] || exit 2 ;;\n  'pane get') [ "$#" -eq 3 ] || exit 2; printf '%s\\n' '{"result":{"type":"pane_info","pane":{"pane_id":"'"$3"'","focused":false}}}'; exit 0 ;;\n  *) exit 2 ;;\nesac\n${body}\n`);
  chmodSync(bin, 0o755);
  return { bin, log, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []) };
}

// A Linear answer installed inside the host process. NODE_OPTIONS rather than a command
// line flag on purpose: the driver identifies a host by its exact OS argv, and a node
// option on the command line would (correctly) make it unrecognizable.
function fakeLinear(issues) {
  return `globalThis.fetch = async (_url, options) => {
    const issues = ${JSON.stringify(issues)};
    const data = { issues: { nodes: issues } };
    const query = JSON.parse(options.body).query;
    for (const match of query.matchAll(/i([0-9]+): issues\\(first: 1, filter: \\{ team: \\{ key: \\{ eq: "([A-Z0-9]+)" \\} \\}, number: \\{ eq: ([0-9]+) \\} \\}\\)/g)) {
      const issue = issues.find((entry) => entry.identifier === match[2] + '-' + match[3]);
      data['i' + match[1]] = { nodes: issue ? [issue] : [] };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ data }) };
  };`;
}

const failingLinear = 'globalThis.fetch = async () => { throw new Error("network is down"); };';

// The same Linear stand-in, reading its issues from a file at every request, so a test can
// change an issue while the host runs. The probe for `updatedAt` and the full fetch are
// the same GraphQL shape with different fields, so one answer serves both.
function fakeLinearFile(path) {
  return `import { readFileSync } from 'node:fs';
  globalThis.fetch = async (_url, options) => {
    const issues = JSON.parse(readFileSync(${JSON.stringify(path)}, 'utf8'));
    const data = {};
    const query = JSON.parse(options.body).query;
    for (const match of query.matchAll(/i([0-9]+): issues\\(first: 1, filter: \\{ team: \\{ key: \\{ eq: "([A-Z0-9]+)" \\} \\}, number: \\{ eq: ([0-9]+) \\} \\}\\)/g)) {
      const issue = issues.find((entry) => entry.identifier === match[2] + '-' + match[3]);
      data['i' + match[1]] = { nodes: issue ? [issue] : [] };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ data }) };
  };`;
}

// python's pty.spawn relays this process's stdin into the pty and stops only when BOTH
// the pty and that stdin reach EOF, so a test that never intends to type closes stdin
// immediately; one that does, closes it with the keystroke.
// Every host of one user on one Mac shares one fetcher directory. A test host gets its
// own, so the hosts of these tests never meet a real one, or each other's.
function hostProcess(t, { configDir, checkout, herdrBin, api, pane = PANE, keepStdin = false, path = '/usr/bin:/bin',
  sharedDir = tempDir(t, 'wfl-e2e-shared-') }) {
  const child = spawn('python3', ['-c', PTY_WRAPPER, process.execPath, HOST_SCRIPT], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      PATH: path,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      HERDR_BIN_PATH: herdrBin,
      HERDR_PANE_ID: pane,
      HERDR_PLUGIN_CONFIG_DIR: configDir,
      HERDR_PLUGIN_STATE_DIR: tempDir(t, 'wfl-e2e-state-'),
      HERDR_WFP_CWD: checkout,
      WFL_SHARED_DIR: sharedDir,
      KEY_IC: 'synthetic-ic',
      NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(api)}`,
    },
  });
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { err += c; });
  const exit = new Promise((res) => child.on('exit', (code, signal) => res({ code, signal })));
  if (!keepStdin) child.stdin.end();
  const owned = { pid: null };
  const hostPid = () => {
    const match = /CHILDPID:(\d+)/.exec(err);
    if (match) owned.pid = Number(match[1]);
    return owned.pid;
  };
  t.after(() => {
    for (const pid of [child.pid, owned.pid]) {
      try { if (pid) process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  });
  return { child, out: () => out, err: () => err, exit, owned, hostPid,
    type: (value) => child.stdin.write(value),
    // `q` in the list only prints a hint now. A signal ends the host the way a pane close does.
    stop: () => { child.stdin.end(); process.kill(hostPid(), 'SIGTERM'); } };
}

test('full view keeps list keys and shows changes after Enter or Esc', async (t) => {
  if (!ptyAvailable()) return t.skip('python3 pty module unavailable');
  const stub = stubHerdr(t);
  const configDir = tempDir(t, 'wfl-e2e-cfg-');
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ linearApiKeyEnvByTeam: { IC: 'KEY_IC' } }));
  const { checkout, setIds } = issueCheckout(t, ['IC-1', 'IC-2']);
  const binDir = tempDir(t, 'wfl-e2e-open-');
  const openLog = join(binDir, 'open.log');
  for (const command of ['open', 'xdg-open']) {
    writeFileSync(join(binDir, command), `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(openLog)}\n`);
    chmodSync(join(binDir, command), 0o755);
  }
  const host = hostProcess(t, {
    configDir, checkout, herdrBin: stub.bin, keepStdin: true, path: `${binDir}:/usr/bin:/bin`,
    api: fakeLinear([
      { identifier: 'IC-1', title: 'Alpha', url: 'https://linear.app/a/issue/IC-1' },
      { identifier: 'IC-2', title: 'Beta', url: 'https://linear.app/a/issue/IC-2' },
      { identifier: 'IC-3', title: 'Gamma', url: 'https://linear.app/a/issue/IC-3' },
    ]),
  });
  const screen = () => lastScreen(host.out());
  assert.ok(await until(() => screen().includes('▸ IC-1')), host.out() + host.err());
  assert.ok(await until(() => host.hostPid()), host.err());
  assert.ok(await until(() => screen().includes('Alpha') && screen().includes('Beta')), host.out() + host.err());

  host.type('\r');
  assert.ok(await until(() => screen().includes('Alpha') && !screen().includes('▸ IC-1')), host.out());
  host.type('jk');
  host.type('\r');
  assert.ok(await until(() => screen().includes('▸ IC-1')), host.out());
  host.type('j');
  assert.ok(await until(() => screen().includes('▸ IC-2')), host.out());

  host.type('\r');
  assert.ok(await until(() => screen().includes('Beta') && !screen().includes('▸ IC-2')), host.out());
  const selectedFirst = () => stub.calls().filter((call) => call === `pane rename ${PANE} Issue · IC-1`).length;
  const beforeUpdate = selectedFirst();
  setIds(['IC-1', 'IC-3']);
  assert.ok(await until(() => selectedFirst() > beforeUpdate), stub.calls().join(' | '));
  assert.ok(await until(() => screen().includes('Alpha') && !screen().includes('Beta') && !screen().includes('▸')), host.out());
  host.type('o');
  assert.ok(await until(() => existsSync(openLog)), host.out() + host.err());
  assert.equal(readFileSync(openLog, 'utf8').trim(), 'https://linear.app/a/issue/IC-1');
  host.type('\x1b');
  assert.ok(await until(() => screen().includes('▸ IC-1') && screen().includes('IC-3') && !screen().includes('IC-2')), host.out());
  host.stop();
  assert.deepEqual(await host.exit, { code: 0, signal: null }, host.out() + host.err());
});

test('q in the list prints the close hint and the host keeps running', async (t) => {
  if (!ptyAvailable()) return t.skip('python3 pty module unavailable');
  const stub = stubHerdr(t);
  const configDir = tempDir(t, 'wfl-e2e-cfg-');
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ linearApiKeyEnvByTeam: { IC: 'KEY_IC' } }));
  const { checkout } = issueCheckout(t, ['IC-1']);
  const host = hostProcess(t, {
    configDir, checkout, herdrBin: stub.bin, keepStdin: true,
    api: fakeLinear([{ identifier: 'IC-1', title: 'Alpha', url: 'https://linear.app/a/issue/IC-1' }]),
  });
  assert.ok(await until(() => lastScreen(host.out()).includes('▸ IC-1')), host.out() + host.err());
  assert.ok(await until(() => host.hostPid()), host.err());
  host.type('q');
  assert.ok(await until(() => host.out().includes('This pane stays open. Close it with the Herdr pane close key.')), host.out());
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  assert.doesNotThrow(() => process.kill(host.hostPid(), 0), 'the host is still running');
  host.stop();
  assert.deepEqual(await host.exit, { code: 0, signal: null }, host.out() + host.err());
});

test('r fetches now, and the full view redraws when its issue changed', async (t) => {
  if (!ptyAvailable()) return t.skip('python3 pty module unavailable');
  const stub = stubHerdr(t);
  const configDir = tempDir(t, 'wfl-e2e-cfg-');
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ linearApiKeyEnvByTeam: { IC: 'KEY_IC' } }));
  const { checkout } = issueCheckout(t, ['IC-1']);
  const sharedDir = tempDir(t, 'wfl-e2e-shared-');
  const fixture = join(tempDir(t, 'wfl-e2e-linear-'), 'issues.json');
  const publish = (title, updatedAt) => writeFileSync(fixture, JSON.stringify([
    { identifier: 'IC-1', updatedAt, title, url: 'https://linear.app/a/issue/IC-1', description: `Body of ${title}` },
  ]));
  publish('Alpha', '2026-10-24T10:00:00.000Z');
  const host = hostProcess(t, { configDir, checkout, herdrBin: stub.bin, keepStdin: true, sharedDir, api: fakeLinearFile(fixture) });
  const screen = () => lastScreen(host.out());
  assert.ok(await until(() => screen().includes('▸ IC-1') && screen().includes('Alpha')), host.out() + host.err());
  assert.ok(await until(() => host.hostPid()), host.err());

  // Full view. A change in Linear reaches it with r, and the screen is redrawn from the top.
  host.type('\r');
  assert.ok(await until(() => screen().includes('Body of Alpha') && !screen().includes('▸ IC-1')), host.out());
  publish('Alpha, second draft', '2026-10-24T11:00:00.000Z');
  host.type('r');
  assert.ok(await until(() => screen().includes('Body of Alpha, second draft') && !screen().includes('▸')), host.out());

  // Back in the list, r does the same for the list rows.
  host.type('\x1b');
  assert.ok(await until(() => screen().includes('▸ IC-1') && screen().includes('Alpha, second draft')), host.out());
  publish('Alpha, third draft', '2026-10-24T12:00:00.000Z');
  host.type('r');
  assert.ok(await until(() => screen().includes('▸ IC-1') && screen().includes('Alpha, third draft')), host.out());
  assert.equal(screen().includes('Fetcher:'), false, 'the shared directory was usable');

  // The shared directory holds the lock, this host's interest and the cache, and no key.
  const names = readdirSync(sharedDir).sort();
  assert.deepEqual(names, [`host-${host.owned.pid}.json`, 'issues.json', 'leader.json']);
  for (const name of names) assert.equal(readFileSync(join(sharedDir, name), 'utf8').includes('synthetic-ic'), false, name);
  assert.equal(JSON.parse(readFileSync(join(sharedDir, 'issues.json'), 'utf8')).issues['IC-1'].issue.title, 'Alpha, third draft');
  host.stop();
  assert.deepEqual(await host.exit, { code: 0, signal: null }, host.out() + host.err());
  assert.deepEqual(readdirSync(sharedDir), ['issues.json'], 'a quitting host removes its lock and interest');
});

test('glow completion and resize keep the full-view handler', async (t) => {
  if (!ptyAvailable()) return t.skip('python3 pty module unavailable');
  const stub = stubHerdr(t);
  const configDir = tempDir(t, 'wfl-e2e-cfg-');
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ linearApiKeyEnvByTeam: { IC: 'KEY_IC' } }));
  const { checkout } = issueCheckout(t, ['IC-1', 'IC-2']);
  const binDir = tempDir(t, 'wfl-e2e-glow-');
  writeFileSync(join(binDir, 'glow'), `#!${process.execPath}\nprocess.stdout.write('GLOW_MARKER\\n');\n`);
  chmodSync(join(binDir, 'glow'), 0o755);
  const host = hostProcess(t, {
    configDir, checkout, herdrBin: stub.bin, keepStdin: true, path: `${binDir}:/usr/bin:/bin`,
    api: `${fakeLinear([{ identifier: 'IC-1', title: 'Alpha' }, { identifier: 'IC-2', title: 'Beta' }])}\nprocess.on('SIGUSR1', () => process.stdout.emit('resize'));`,
  });
  const screen = () => lastScreen(host.out());
  assert.ok(await until(() => screen().includes('Alpha') && screen().includes('Beta')), host.out() + host.err());
  assert.ok(await until(() => host.hostPid()), host.err());

  host.type('\r');
  assert.ok(await until(() => host.out().includes('GLOW_MARKER')), host.out() + host.err());
  process.kill(host.owned.pid, 'SIGUSR1');
  assert.ok(await until(() => (host.out().match(/GLOW_MARKER/g) || []).length === 2), host.out() + host.err());
  host.type('\r');
  assert.ok(await until(() => screen().includes('▸ IC-1')), host.out());
  host.type('j');
  assert.ok(await until(() => screen().includes('▸ IC-2')), host.out());
  process.kill(host.owned.pid, 'SIGUSR1');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal((host.out().match(/GLOW_MARKER/g) || []).length, 2, 'the old full view stays closed');
  host.type('\r');
  assert.ok(await until(() => (host.out().match(/GLOW_MARKER/g) || []).length === 3), host.out());
  host.stop();
  assert.deepEqual(await host.exit, { code: 0, signal: null }, host.out() + host.err());
});

test('a renderer that hangs is given up on, and never outlives the host', async (t) => {
  if (!ptyAvailable()) return t.skip('python3 pty module unavailable');
  const stub = stubHerdr(t);
  const configDir = tempDir(t, 'wfl-e2e-cfg-');
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ linearApiKeyEnvByTeam: { IC: 'KEY_IC' } }));
  const { checkout } = issueCheckout(t, ['IC-72']);

  // A `glow` that takes the terminal and never gives it back. While it runs, this process
  // has stdin paused — so without a bound on the render, `q` would never be read and the
  // pane could not be closed.
  const binDir = tempDir(t, 'wfl-e2e-bin-');
  const glowPid = join(binDir, 'glow.pid');
  writeFileSync(join(binDir, 'glow'), `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(glowPid)}, String(process.pid));\nprocess.on('SIGTERM', () => {});\nprocess.on('SIGHUP', () => {});\nsetInterval(() => {}, 1000);\n`);
  chmodSync(join(binDir, 'glow'), 0o755);

  const host = hostProcess(t, {
    configDir, checkout, herdrBin: stub.bin, keepStdin: true, path: `${binDir}:/usr/bin:/bin`,
    api: fakeLinear([{ identifier: 'IC-72', title: 'Rendered by a hung renderer', description: 'body' }]),
  });
  assert.ok(await until(() => lastScreen(host.out()).includes('▸ IC-72')), host.out() + host.err());
  assert.ok(await until(() => host.hostPid()), host.err());

  host.type('\r');
  // The hung renderer really did start, and really is still running.
  assert.ok(await until(() => existsSync(glowPid)), 'the fake glow was started');
  const renderer = Number(readFileSync(glowPid, 'utf8').trim());
  t.after(() => { try { process.kill(renderer, 'SIGKILL'); } catch { /* already gone */ } });
  assert.doesNotThrow(() => process.kill(renderer, 0), 'precondition: it is hanging, not finished');

  // The render deadline passes: the plain panel is printed instead and the terminal comes
  // back, so the issue is on screen and the pane is usable again.
  assert.ok(await until(() => /Rendered by a hung renderer/.test(host.out()), 20000), host.out());

  // Stop during the kill grace while this renderer ignores SIGTERM. It must
  // remain owned even though fallback presentation has already completed.
  host.stop();
  const exit = await host.exit;
  assert.deepEqual(exit, { code: 0, signal: null }, host.out() + host.err());
  // The renderer it owned is gone with it, rather than left holding a pty forever.
  assert.ok(await until(() => { try { process.kill(renderer, 0); return false; } catch { return true; } }, 5000),
    `renderer ${renderer} outlived the host`);
});
