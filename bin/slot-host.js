#!/usr/bin/env node
// The issue host, in the plugin's `host` pane. Herdr starts it through the key wrapper in
// herdr-plugin.toml, and `bin/ensure-host.js` opens that pane. The pane closes when this
// process exits. Exit code 75 asks the wrapper loop to start it again.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatIssueList } from '../lib/render.js';
import { hold, showIssue, CLEAR } from '../lib/viewer.js';
import {
  RESTART_CODE, STAMP_MS, claimAuthRestart, codeStamp, resolveHostContext, spawnSyncExec, startHost,
} from '../lib/host.js';
import { listKeyAction, openInLinear } from '../lib/list-keys.js';

const BASE_LABEL = 'Issue';
const CLOSE_HINT = 'This pane stays open. Close it with the Herdr pane close key.';

function ready(checkout) {
  return [
    CLEAR,
    'Linear issue host\n\n',
    `Ready in ${checkout}.\n`,
    'Pick a Linear issue (Worktree from Linear) and it will appear here.\n\n',
    'r fetches now. j and k select. Enter opens the full view.\n',
  ].join('');
}

function installHandlers(cleanup) {
  process.on('exit', cleanup);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(0));
}

export async function main({
  env = process.env,
  install = installHandlers,
  start = startHost,
  exec = spawnSyncExec,
  stamp = codeStamp,
  every = setInterval,
  exit = (code) => process.exit(code),
  show = showIssue,
  holdInput = hold,
  open = openInLinear,
  output = process.stdout,
} = {}) {
  const startedAt = Date.now();
  const context = resolveHostContext(env);
  if (!context.ok) {
    process.stderr.write(`${context.error}\n`);
    return 2;
  }
  const herdrBin = env.HERDR_BIN_PATH || 'herdr';
  let host;
  let full = false;
  let fullId = null;
  let shownIssue = null;
  let stopFullRender = null;
  let labelId = null;
  const stopFull = () => {
    const stop = stopFullRender;
    stopFullRender = null;
    shownIssue = null;
    stop?.();
  };
  const showFull = (issue, onKey) => {
    stopFull();
    shownIssue = issue;
    output.write(CLEAR);
    stopFullRender = show(issue, { onKey });
  };
  const render = (view, onKey) => {
    if (view.selected !== labelId) {
      labelId = view.selected;
      const label = `${BASE_LABEL}${labelId ? ` · ${labelId}` : ''}`;
      exec(herdrBin, ['pane', 'rename', context.paneId, label], { timeout: 5000 });
    }
    if (full) {
      const switched = view.selected !== fullId;
      if (switched) {
        fullId = view.selected;
        stopFull();
        if (fullId === null) full = false;
      }
      const next = view.issues.get(fullId);
      if (full) {
        if (next && JSON.stringify(next) !== JSON.stringify(shownIssue)) showFull(next, onKey);
        else if (switched) output.write(`${CLEAR}Loading ${fullId}...\n`);
      }
      // Set the id after drawing. setFull can emit another view synchronously.
      if (switched) void host.setFull(fullId);
      if (full) return;
    }
    output.write(CLEAR);
    output.write(view.ids.length || view.override
      ? formatIssueList(view, output.columns || 80)
      : `${ready(context.checkout).slice(CLEAR.length)}${view.error ? `${view.error}\n` : ''}`);
  };

  const restart = () => {
    host.close();
    exit(RESTART_CODE);
  };
  host = start({
    paneId: context.paneId,
    configDir: context.configDir,
    checkout: context.checkout,
    onListUpdate: (view) => render(view, onKey),
    listOptions: {
      herdrBin,
      env,
      onAuthFailure: () => { if (claimAuthRestart(env.HERDR_PLUGIN_STATE_DIR, { now: Date.now(), startedAt })) restart(); },
    },
  });
  install(() => host.close());
  const started = stamp();
  const stampTimer = every(() => { if (stamp() !== started) restart(); }, STAMP_MS);
  if (typeof stampTimer?.unref === 'function') stampTimer.unref();

  output.write(ready(host.checkout));
  function onKey(key) {
    const action = listKeyAction(key);
    if (action === 'refresh') { void host.refresh(); return; }
    if (full) {
      if (action === 'full' || action === 'quit' || key === 0x1b) {
        full = false;
        fullId = null;
        stopFull();
        void host.setFull(null);
        render(host.view(), onKey);
      } else if (action === 'open') open(shownIssue);
      return;
    }
    if (action === 'quit') { output.write(`\n${CLOSE_HINT}\n`); return; }
    if (action === 'next') host.select(1);
    if (action === 'previous') host.select(-1);
    if (action === 'full') {
      const view = host.view();
      const issue = view?.issues.get(view.selected);
      if (issue) {
        full = true;
        fullId = view.selected;
        showFull(issue, onKey);
        void host.setFull(fullId);
      }
    }
    if (action === 'open') {
      const view = host.view();
      open(view?.issues.get(view.selected));
    }
  }
  holdInput(onKey);
  host.startList();
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().then((code) => { if (code !== 0) process.exit(code); }, (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
}
