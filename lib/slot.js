// Delivery to the Issue pane of one workspace, by pane token.
//
// The writer finds the pane with the `wfl-host` token in the given workspace and sets
// `wfl-show=<ID>` on it. The host reads that token on its next poll, shows the issue and
// clears the token. Nothing here types into a pane. It runs without a Linear key.
import { isAbsolute } from 'node:path';
import { runCmd } from './exec.js';
import { ensureHost, HOST_TOKEN } from './ensure.js';
import { validListId } from './issue-list.js';
import { callJson, callVoid, paneListArgs, reportMetadataArgs } from './native.js';

export const SHOW_TOKEN = 'wfl-show';
export const SHOW_SOURCE = 'wfl:show';
const COMMAND_MS = 5000;
const WAIT_MS = 10000;
const POLL_MS = 500;

const sleepMs = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export function readWorktreeWorkspace(stdout) {
  let result;
  try {
    result = JSON.parse(stdout)?.result;
  } catch {
    return { ok: false, error: 'herdr worktree reply was unparseable' };
  }
  const workspaceId = result?.workspace?.workspace_id;
  if (typeof workspaceId !== 'string' || !workspaceId) {
    return { ok: false, error: 'herdr worktree reply carried no workspace id' };
  }
  // The reply also names the tab and root pane it made. If those disagree about which
  // workspace they belong to, the reply is not describing one coherent workspace and no
  // id in it can be trusted as a delivery target.
  for (const [field, value] of [['tab', result.tab], ['root pane', result.root_pane]]) {
    if (value && value.workspace_id !== workspaceId) {
      return { ok: false, error: `herdr worktree reply's ${field} belongs to ${value.workspace_id}` };
    }
  }
  // The checkout the host must be running in has to come from this reply. Falling back to
  // the host's own claim would let a host in an unrelated checkout answer for this one.
  const path = result?.worktree?.path ?? result?.workspace?.worktree?.checkout_path;
  if (typeof path !== 'string' || !path || !isAbsolute(path)) {
    return { ok: false, error: 'herdr worktree reply carried no absolute checkout path' };
  }
  return { ok: true, workspaceId, checkoutPath: path };
}

function findHost(exec, herdrBin, workspaceId) {
  const reply = callJson(exec, herdrBin, paneListArgs(workspaceId), { timeoutMs: COMMAND_MS });
  if (!reply.ok) return reply;
  const pane = (reply.result.panes ?? []).find((p) => p?.workspace_id === workspaceId && p.tokens?.[HOST_TOKEN]);
  return { ok: true, paneId: pane?.pane_id ?? null };
}

/**
 * Show `identifier` in the Issue pane of `workspaceId`.
 *
 * Without a host it runs the ensure steps and waits up to `waitMs` for the token. It runs
 * the steps again while the workspace doesn't have the Crew tab yet.
 * Returns { ok, paneId } or { ok: false, error }.
 */
export async function deliverToHost(workspaceId, identifier, {
  env = process.env, exec = runCmd, settings = {}, ensure = ensureHost,
  sleep = sleepMs, now = Date.now, waitMs = WAIT_MS, pollMs = POLL_MS,
} = {}) {
  if (!validListId(identifier)) return { ok: false, error: `${identifier} is not a Linear issue ID` };
  const herdrBin = env.HERDR_BIN_PATH || 'herdr';
  let found = findHost(exec, herdrBin, workspaceId);
  if (!found.ok) return found;
  if (!found.paneId) {
    const deadline = now() + waitMs;
    let ensured = await ensure(workspaceId, { env, exec, settings });
    // After a pick that made the worktree, Plus can name the Crew tab after this call.
    while (ensured.status === 'no-tab' && settings.issueTabLabel && now() < deadline) {
      await sleep(pollMs);
      ensured = await ensure(workspaceId, { env, exec, settings });
    }
    if (ensured.status === 'guarded') return { ok: false, error: `${workspaceId} reads Linear through task-act, so it doesn't have an Issue pane` };
    if (ensured.status === 'no-tab') return { ok: false, error: `${workspaceId} doesn't have a ${settings.issueTabLabel || 'Crew'} tab for the Issue pane` };
    if (ensured.status === 'failed') return { ok: false, error: ensured.error };
    for (;;) {
      found = findHost(exec, herdrBin, workspaceId);
      if (found.ok && found.paneId) break;
      if (now() >= deadline) return { ok: false, error: `the Issue pane in ${workspaceId} didn't start within ${waitMs} ms` };
      await sleep(pollMs);
    }
  }
  const written = callVoid(exec, herdrBin, reportMetadataArgs(found.paneId, SHOW_SOURCE, { [SHOW_TOKEN]: identifier }),
    { timeoutMs: COMMAND_MS });
  return written.ok ? { ok: true, paneId: found.paneId } : written;
}
