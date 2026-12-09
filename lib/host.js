// The issue host: the process in the plugin's `host` pane.
//
// Herdr starts it in the Crew tab through the key wrapper. It reads its pane from
// HERDR_PANE_ID, its checkout from HERDR_WFP_CWD and its config from
// HERDR_PLUGIN_CONFIG_DIR. List mode (lib/list-mode.js) reads the checkout's issue list
// and the pane's tokens. Nothing in this module writes to the terminal.
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createListMode } from './list-mode.js';

// The wrapper loop in herdr-plugin.toml starts the host again on this exit code only.
export const RESTART_CODE = 75;
export const STAMP_MS = 60000;
// A leader restarts on a Linear 401 at most one time in this period, to read new keys.
export const AUTH_RESTART_MS = 600000;
const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PANE_ID = /^[A-Za-z0-9][A-Za-z0-9:_.-]{0,63}$/;

export function resolveHostContext(env = {}) {
  const paneId = env.HERDR_PANE_ID || '';
  const configDir = env.HERDR_PLUGIN_CONFIG_DIR || '';
  const checkout = env.HERDR_WFP_CWD || '';
  if (!PANE_ID.test(paneId)) return { ok: false, error: 'issue host needs HERDR_PANE_ID naming the pane it runs in' };
  if (!isAbsolute(configDir)) return { ok: false, error: 'issue host needs an absolute HERDR_PLUGIN_CONFIG_DIR' };
  if (!isAbsolute(checkout)) return { ok: false, error: 'issue host needs an absolute HERDR_WFP_CWD' };
  try {
    return { ok: true, paneId, configDir, checkout: realpathSync(checkout) };
  } catch (err) {
    return { ok: false, error: `issue host cannot resolve ${checkout}: ${err.message}` };
  }
}

// The package version and the newest mtime of the host code. A pin move changes the
// files in place, so a running host compares this stamp to find new code.
export function codeStamp(root = PLUGIN_ROOT) {
  let version = '';
  try { version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version ?? ''; } catch { /* no version */ }
  let newest = 0;
  const files = [join(root, 'bin', 'slot-host.js')];
  try {
    for (const name of readdirSync(join(root, 'lib'))) if (name.endsWith('.js')) files.push(join(root, 'lib', name));
  } catch { /* no lib */ }
  for (const file of files) {
    try { newest = Math.max(newest, statSync(file).mtimeMs); } catch { /* removed file */ }
  }
  return `${version}:${newest}`;
}

// True when this host may exit for a 401 now. Every host of the plugin shares the stamp
// file. A host that started before the last stamp still has the key from before that
// restart, so it restarts once and leaves the stamp. Otherwise the stamp limits the
// restarts to one per period, so a key that stays bad doesn't restart hosts in a loop.
export function claimAuthRestart(stateDir, { now = Date.now(), startedAt = now, periodMs = AUTH_RESTART_MS } = {}) {
  if (!stateDir || !isAbsolute(stateDir)) return false;
  const file = join(stateDir, 'auth-restart');
  let last = 0;
  try { last = Number(readFileSync(file, 'utf8')) || 0; } catch { /* never restarted */ }
  if (startedAt < last) return true;
  if (now - last < periodMs) return false;
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    writeFileSync(file, String(now), { mode: 0o600 });
  } catch {
    return false;
  }
  return true;
}

export function startHost({ paneId, configDir, checkout, onListUpdate, listOptions = {}, listModeFactory = createListMode }) {
  const list = listModeFactory({ checkout, configDir, paneId, ...listOptions, onUpdate: onListUpdate });
  return {
    paneId,
    checkout,
    startList: () => list.start(),
    select: (delta) => list.select(delta),
    view: () => list.view(),
    // The full view's id, or null when the list is on screen.
    setFull: (identifier) => list.setFull(identifier),
    // `r`: fetch now, through the shared fetcher.
    refresh: () => list.refresh(),
    close: () => list.close(),
  };
}

// The default executor for the label call. It discards output, because a stray line
// from herdr must not land in the middle of a rendered issue.
export function spawnSyncExec(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', stdio: 'ignore', killSignal: 'SIGKILL', ...opts });
  return {
    status: res.status ?? 1,
    stdout: '',
    stderr: res.error ? String(res.error.message) : '',
    timedOut: res.error?.code === 'ETIMEDOUT',
  };
}
