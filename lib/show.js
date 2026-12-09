import { readSettings } from './config.js';
import { validListId } from './issue-list.js';
import { callJson } from './native.js';
import { deliverToHost, readWorktreeWorkspace } from './slot.js';
import { runCmd } from './exec.js';

export function showArgs(args) {
  const values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!['--workspace', '--issue'].includes(flag) || values.has(flag)
        || typeof value !== 'string' || !value || /[\x00-\x20\x7f]/.test(value)) {
      throw new Error('usage: show.js --workspace ID --issue IDENTIFIER');
    }
    values.set(flag, value);
  }
  if (!values.has('--workspace') || !validListId(values.get('--issue'))) {
    throw new Error('usage: show.js --workspace ID --issue IDENTIFIER');
  }
  return { workspaceId: values.get('--workspace'), identifier: values.get('--issue') };
}

export function readIssueWorkspace(workspaceId, { env = process.env, exec = runCmd } = {}) {
  if (typeof workspaceId !== 'string' || !workspaceId || /[\x00-\x20\x7f]/.test(workspaceId)) {
    throw new Error('worktree-from-linear: show requires a valid invoking workspace ID');
  }
  const herdrBin = env.HERDR_BIN_PATH || 'herdr';
  const result = callJson(exec, herdrBin, ['workspace', 'get', workspaceId], { timeoutMs: 5000 });
  if (!result.ok) throw new Error(result.error);
  if (result.result.workspace?.workspace_id !== workspaceId) throw new Error('worktree-from-linear: native workspace identity changed');
  const stdout = JSON.stringify({ result: result.result });
  const workspace = readWorktreeWorkspace(stdout);
  if (!workspace.ok) throw new Error(workspace.error);
  return { stdout, ...workspace };
}

export async function showIssueInWorkspace(workspace, identifier,
  { env = process.env, exec = runCmd, deliver = deliverToHost } = {}) {
  const settings = readSettings(env.HERDR_PLUGIN_CONFIG_DIR || '');
  const delivered = await deliver(workspace.workspaceId, identifier, { env, exec, settings });
  if (!delivered.ok) throw new Error(`worktree-from-linear: issue details not delivered: ${delivered.error}`);
  return 0;
}

export async function showIssue(args, options = {}) {
  const { workspaceId, identifier } = showArgs(args);
  return showIssueInWorkspace(readIssueWorkspace(workspaceId, options), identifier, options);
}
