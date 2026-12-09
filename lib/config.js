import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIdentifier } from './linear.js';

const DEFAULTS = { issueLimit: 500, recentDoneHours: 24, fzfLayout: 'down', showIssueDetails: false };

function apiKeyEnvName(config, repoRoot, identifier) {
  // An issue's team is explicit context; do not infer its workspace from Git.
  // Once a team map is configured, unknown teams fail rather than trying keys.
  if (identifier && config.linearApiKeyEnvByTeam !== undefined) {
    const issue = parseIdentifier(String(identifier).trim());
    if (!issue) throw new Error('worktree-from-linear: invalid issue identifier');
    const team = issue.teamKey.toUpperCase();
    const map = config.linearApiKeyEnvByTeam;
    const name = map && !Array.isArray(map) && Object.hasOwn(map, team) ? map[team] : null;
    if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
      throw new Error(`worktree-from-linear: configure issue team routing for ${team} in linearApiKeyEnvByTeam`);
    }
    return name;
  }
  const hasRepoRouting = config.linearApiKeyEnvByPath !== undefined
    || config.linearApiKeyEnvDefault !== undefined;
  if (!hasRepoRouting) return 'LINEAR_API_KEY';

  const normalizedRoot = typeof repoRoot === 'string' ? repoRoot.toLowerCase() : null;
  const rules = Array.isArray(config.linearApiKeyEnvByPath) ? config.linearApiKeyEnvByPath : [];
  const match = rules.find((rule) => (
    rule
    && normalizedRoot !== null
    && typeof rule.contains === 'string'
    && typeof rule.env === 'string'
    && normalizedRoot.includes(rule.contains.toLowerCase())
  ));
  return match?.env || config.linearApiKeyEnvDefault;
}

// The settings that a keyless process reads. It doesn't look up a key.
export function readSettings(configDir) {
  let parsed = {};
  if (!configDir) return { ...DEFAULTS };
  try {
    parsed = JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`worktree-from-linear: invalid config.json: ${err.message}`);
  }
  return { ...DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
}

// Every environment variable name that the config can route a Linear request to.
export function linearKeyNames(config) {
  const names = new Set([
    ...Object.values(config.linearApiKeyEnvByTeam ?? {}),
    ...(Array.isArray(config.linearApiKeyEnvByPath) ? config.linearApiKeyEnvByPath.map((rule) => rule?.env) : []),
    config.linearApiKeyEnvDefault,
  ].filter((name) => typeof name === 'string' && name));
  if (!names.size) names.add('LINEAR_API_KEY');
  return [...names];
}

export function loadConfig(configDir, repoRoot, env = process.env, identifier = '') {
  let parsed = {};
  if (configDir) {
    let text = null;
    try {
      text = readFileSync(join(configDir, 'config.json'), 'utf8');
    } catch {
      text = null;
    }
    if (text !== null) {
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        throw new Error(`worktree-from-linear: invalid config.json: ${err.message}`);
      }
    }
  }
  const config = { ...DEFAULTS, ...parsed };
  if (!Number.isFinite(config.recentDoneHours) || config.recentDoneHours < 0) {
    throw new Error('worktree-from-linear: recentDoneHours must be a finite number of hours, 0 or greater');
  }
  const envName = apiKeyEnvName(config, repoRoot, identifier);
  const linearApiKey = config.linearApiKey
    || (typeof envName === 'string' && envName ? env[envName] : undefined);
  if (typeof linearApiKey !== 'string' || !linearApiKey) {
    const environment = typeof envName === 'string' && envName
      ? envName
      : 'configured Linear API key';
    throw new Error(
      `worktree-from-linear: set linearApiKey in config.json or the ${environment} environment variable (Linear personal API key)`
    );
  }
  return { ...config, linearApiKey };
}
