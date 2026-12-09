#!/usr/bin/env node
// usage: node bin/ensure-host.js [--workspace ID | --all]
// Without a flag it uses the HERDR_WORKSPACE_ID of the action that started it.
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readSettings } from '../lib/config.js';
import { ensureHost, listWorkspaceIds } from '../lib/ensure.js';

const USAGE = 'usage: node bin/ensure-host.js [--workspace ID | --all]';

function describe(result, settings) {
  switch (result.status) {
    case 'present': return `the Issue pane is ${result.paneId}`;
    case 'starting': return `the Issue pane ${result.paneId} is starting`;
    case 'opened': return `opened the Issue pane ${result.paneId}`;
    case 'guarded': return "this task reads Linear through task-act, so it doesn't get an Issue pane";
    case 'no-tab': return settings.issueTabLabel
      ? `the workspace doesn't have a tab whose label starts with ${settings.issueTabLabel}`
      : 'the plugin config in HERDR_PLUGIN_CONFIG_DIR doesn\'t set issueTabLabel';
    default: return `the Issue pane didn't open: ${result.error}`;
  }
}

export async function main({ argv = process.argv.slice(2), env = process.env, ensure = ensureHost,
  list = listWorkspaceIds, log = (line) => process.stderr.write(`${line}\n`) } = {}) {
  let ids;
  if (argv.length === 1 && argv[0] === '--all') ids = list({ env });
  else if (argv.length === 2 && argv[0] === '--workspace' && argv[1]) ids = [argv[1]];
  else if (argv.length === 0 && env.HERDR_WORKSPACE_ID) ids = [env.HERDR_WORKSPACE_ID];
  else {
    log(USAGE);
    return 2;
  }
  const settings = readSettings(env.HERDR_PLUGIN_CONFIG_DIR || '');
  let failed = false;
  for (const id of ids) {
    const result = await ensure(id, { env, settings });
    if (result.status === 'failed') failed = true;
    log(`worktree-from-linear: ${id}: ${describe(result, settings)}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
