// Open the Issue pane in a workspace's Crew tab when it doesn't have one.
//
// Safe to run again: a pane with the `wfl-host` token, or a pane whose foreground runs
// the host, stops it. It runs without a Linear key. It closes a pane only when that pane
// is a stale Issue pane: the label starts with `Issue`, the cwd is the plugin root, and
// the only foreground process is a shell.
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCmd } from './exec.js';
import {
  callJson, callVoid, paneCloseArgs, paneListArgs, paneProcessInfoArgs, paneResizeArgs,
  pluginPaneOpenArgs, tabListArgs, workspaceGetArgs, workspaceListArgs,
} from './native.js';
import { parsePaneId } from './pane.js';

export const HOST_TOKEN = 'wfl-host';
export const HOST_ENTRYPOINT = 'host';
export const PLUGIN_ID = 'tdi.worktree-from-linear';
const PLUGIN_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HOST_SCRIPT = 'bin/slot-host.js';
const GUARD_ROUTES = 'linear-ember,linear-hsys';
const GUARD_REFUSED = 3;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'mksh', 'tcsh', 'csh', 'nu']);
const COMMAND_MS = 5000;
const GUARD_MS = 20000;
const HOST_WAIT_MS = 5000;
const HOST_POLL_MS = 250;
// The open call doesn't take a ratio. 0.25 moves the split from 0.5 to 0.75.
const RESIZE_AMOUNT = 0.25;

const sleepMs = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

const procName = (proc) => String(proc?.name || proc?.argv0 || '').split('/').pop().replace(/^-/, '');
const runsHost = (info) => (info?.foreground_processes ?? [])
  .some((proc) => Array.isArray(proc?.argv) && proc.argv.some((arg) => typeof arg === 'string' && arg.endsWith(HOST_SCRIPT)));
const onlyShell = (info) => {
  const procs = info?.foreground_processes ?? [];
  return procs.length === 1 && SHELLS.has(procName(procs[0]));
};

// The guard of `agent-service-env` refuses a Linear route in a guarded task with exit 3.
// It finds the task by HERDR_WORKSPACE_ID or by cwd, so both name the target workspace.
// A Mac without dot doesn't have the guard. Returns null when the open may go on, else the
// result for ensureHost. A check that doesn't answer 0 or 3 stops the open too.
export function checkGuard({ workspaceId, cwd, env, exec }) {
  const bin = join(env.HOME || homedir(), 'dot', 'bin', 'agent-service-env');
  if (!existsSync(bin)) return null;
  const res = exec(bin, ['status', GUARD_ROUTES], {
    cwd: cwd || undefined, env: { ...env, HERDR_WORKSPACE_ID: workspaceId }, timeout: GUARD_MS,
  });
  if (res?.status === 0 && !res.timedOut) return null;
  if (res?.status === GUARD_REFUSED) return { status: 'guarded' };
  const why = res?.timedOut ? `timed out after ${GUARD_MS / 1000} s` : `exited ${res?.status}`;
  const detail = String(res?.stderr ?? '').trim().split('\n')[0].slice(0, 120);
  return { status: 'failed', error: `the guard check for ${workspaceId} ${why}${detail ? `: ${detail}` : ''}` };
}

/**
 * Make sure the Crew tab of `workspaceId` has an Issue pane.
 *
 * Returns { status } with one of: present, starting, opened, no-tab, guarded, failed.
 */
export async function ensureHost(workspaceId, {
  env = process.env, exec = runCmd, settings = {}, pluginRoot = PLUGIN_ROOT,
  guard = checkGuard, sleep = sleepMs, now = Date.now, waitMs = HOST_WAIT_MS,
} = {}) {
  const herdrBin = env.HERDR_BIN_PATH || 'herdr';
  const call = (args) => callJson(exec, herdrBin, args, { timeoutMs: COMMAND_MS });
  const fail = (error) => ({ status: 'failed', error });
  const tabLabel = settings.issueTabLabel;
  if (typeof tabLabel !== 'string' || !tabLabel) return { status: 'no-tab' };

  const tabs = call(tabListArgs(workspaceId));
  if (!tabs.ok) return fail(tabs.error);
  const tab = (tabs.result.tabs ?? []).find((t) => t?.workspace_id === workspaceId
    && typeof t.label === 'string' && t.label.startsWith(tabLabel));
  if (!tab) return { status: 'no-tab' };

  const listPanes = () => {
    const reply = call(paneListArgs(workspaceId));
    if (!reply.ok) return reply;
    return { ok: true, panes: (reply.result.panes ?? []).filter((p) => p?.tab_id === tab.tab_id) };
  };
  const hosted = (panes) => panes.find((p) => p.tokens?.[HOST_TOKEN]);
  let listed = listPanes();
  if (!listed.ok) return fail(listed.error);
  if (hosted(listed.panes)) return { status: 'present', paneId: hosted(listed.panes).pane_id };

  const infos = new Map();
  for (const pane of listed.panes) {
    const reply = call(paneProcessInfoArgs(pane.pane_id));
    if (reply.ok) infos.set(pane.pane_id, reply.result.process_info);
  }
  const starting = listed.panes.find((p) => runsHost(infos.get(p.pane_id)));
  if (starting) {
    const deadline = now() + waitMs;
    while (now() < deadline) {
      await sleep(HOST_POLL_MS);
      listed = listPanes();
      if (listed.ok && hosted(listed.panes)) return { status: 'present', paneId: hosted(listed.panes).pane_id };
    }
    return { status: 'starting', paneId: starting.pane_id };
  }

  const workspace = call(workspaceGetArgs(workspaceId));
  const wsInfo = workspace.ok ? workspace.result.workspace ?? {} : {};
  const root = canonical(pluginRoot);
  const stale = listed.panes.filter((p) => typeof p.label === 'string' && p.label.startsWith('Issue')
    && root !== null && canonical(p.foreground_cwd || p.cwd) === root && onlyShell(infos.get(p.pane_id)));
  const live = listed.panes.filter((p) => !stale.includes(p));
  const orchestrator = live.find((p) => p.pane_id === wsInfo.tokens?.crew_orchestrator_pane)
    ?? live.find((p) => typeof p.label === 'string' && p.label.startsWith('Orchestrator'))
    ?? live[0];
  if (!orchestrator) return fail(`the ${tabLabel} tab of ${workspaceId} doesn't have a pane to split`);
  const checkout = wsInfo.worktree?.checkout_path || orchestrator.cwd || orchestrator.foreground_cwd;
  if (typeof checkout !== 'string' || !checkout) return fail(`cannot find the checkout of ${workspaceId}`);

  const refused = guard({ workspaceId, cwd: checkout, env, exec });
  if (refused) return refused;

  for (const pane of stale) callVoid(exec, herdrBin, paneCloseArgs(pane.pane_id), { timeoutMs: COMMAND_MS });

  const opened = callJson(exec, herdrBin, pluginPaneOpenArgs(PLUGIN_ID, HOST_ENTRYPOINT, {
    targetPane: orchestrator.pane_id, direction: 'down', env: { HERDR_WFP_CWD: checkout },
  }), { timeoutMs: COMMAND_MS });
  if (!opened.ok) return fail(opened.error);
  const paneId = parsePaneId(JSON.stringify({ result: opened.result }));
  if (!paneId) return fail('herdr plugin pane open returned no pane id');
  callVoid(exec, herdrBin, paneResizeArgs(paneId, 'down', RESIZE_AMOUNT), { timeoutMs: COMMAND_MS });
  return { status: 'opened', paneId };
}

// Every workspace, for the startup hook.
export function listWorkspaceIds({ env = process.env, exec = runCmd } = {}) {
  const reply = callJson(exec, env.HERDR_BIN_PATH || 'herdr', workspaceListArgs(), { timeoutMs: COMMAND_MS });
  if (!reply.ok) throw new Error(reply.error);
  return (reply.result.workspaces ?? []).map((w) => w?.workspace_id).filter((id) => typeof id === 'string' && id);
}
