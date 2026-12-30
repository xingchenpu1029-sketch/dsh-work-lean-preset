/**
 * Universal Multi-Plugin Tool Governance Engine for DSH Lean PTC (`work-ptc`).
 *
 * Pure, zero-DSH-dependency logic so it is portable across any DSH installation
 * (Windows / macOS / Linux) and exhaustively unit-testable.
 *
 * Designed for high-plugin-count environments (20–100+ installed plugins / MCP servers):
 *   1. Protects all core coding, filesystem, search, shell, delegation, planning & web tools.
 *   2. Applies configurable allow/deny glob patterns (zero hardcoded personal paths).
 *   3. Enforces a per-namespace tool ceiling (`maxToolsPerNamespace`) so any unknown
 *      bloated MCP server or third-party plugin cannot dump 50–100 tools into `tools:sdk`.
 *   4. Stabilizes the tool catalog against background MCP reconnect churn (preserving KV cache).
 */

/** Core DSH built-in tools that are ALWAYS protected unless explicitly denied in config. */
export const CORE_PROTECTED_TOOLS = new Set([
  'run_code',
  // Filesystem & search
  'read', 'read_file', 'read_image', 'write', 'write_file', 'edit', 'edit_file', 'apply_patch',
  'glob', 'grep', 'find_files', 'list_dir', 'search_files',
  // Shell, jobs & scheduling
  'bash', 'pwsh', 'shell', 'exec',
  'job_list', 'job_output', 'job_stop', 'job_kill', 'job_status',
  'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete',
  // Delegation, teams & orchestration
  'subagent', 'subagent_fork', 'wait_agent', 'send_agent_message', 'list_agents', 'close_agent', 'stop_agent',
  'team_create', 'team_delete', 'team_task_create', 'team_task_list', 'team_task_update', 'team_task_get',
  'team_send_message', 'team_broadcast',
  // Planning, goals, skills, web & docs
  'enter_plan_mode', 'exit_plan_mode',
  'todo_write', 'todo_read',
  'create_goal', 'update_goal', 'get_goal', 'list_goals',
  'ask_user_question',
  'skill', 'load_skill', 'list_skills',
  'web_search', 'web_fetch',
  'present', 'read_document', 'open_document',
  'session_search', 'session_query', 'search_sessions', 'search_session_events',
  'cordis_inspect', 'cordis_status',
  'plugin_list', 'plugin_status', 'plugin_install', 'plugin_enable', 'plugin_disable', 'plugin_remove',
  'load_workspace_dependencies',
]);

/** Built-in default allow patterns (kept even if their parent namespace is denied). */
export const DEFAULT_ALLOW_PATTERNS = Object.freeze([
  // Keep core read-only GitHub inspection tools (hides noisy write/social/activity endpoints)
  'github_get_me',
  'github_search_repositories',
  'github_get_repository',
  'github_get_file_tree',
  'github_get_file_contents',
  'github_list_commits',
  'github_get_commit',
  'github_list_issues',
  'github_get_issue',
  'github_latest_release',
  'github_search_code',
  // Keep read-only memory/recall tools if an AgentSoul MCP server is installed
  'mcp__agent-soul__soul_file',
  'mcp__agent-soul__soul_recall',
  'mcp__agent-soul__soul_echo_search',
  'mcp__agent-soul__soul_echo_semantic_search',
  'mcp__agent-soul__soul_query',
  'mcp__agent-soul__soul_echo_open',
  'mcp__agent-soul__soul_echo_stats',
  'mcp__agent-soul__soul_health',
  'mcp__agent-soul__soul_sessions',
  'mcp__agent-soul__soul_grep',
  // Keep knowledge-canvas tools if present
  'mcp__yulou__yulou_huishu_*',
]);

/**
 * Built-in default deny patterns targeting common high-bloat / non-coding / flapping
 * desktop-automation, social-bot, media-studio, and redundant UI host tools.
 * Users can override or extend via `allowPatterns` / `denyPatterns` in config.
 */
export const DEFAULT_DENY_PATTERNS = Object.freeze([
  // Desktop GUI automation / computer-use bridges (high reconnect churn, unused in coding PTC)
  'mcp__windows__*',
  'windows_desktop',
  'windows_mcp_doctor',
  // Media / image-gen / CV studios
  'studio_*',
  'cv_*',
  // Social / IM / companion bot MCP namespaces
  'mcp__snowluma__*',
  'mcp__snowluma-host__*',
  'mcp__yulou__*',
  'mcp__agent-soul__*',
  // Secondary GitHub endpoints beyond the read-only allowlist above
  'github_*',
  // Misc UI/remote clutter
  'sidebar_open',
  'x_search',
  'remote_list_hosts',
]);

export const DEFAULT_GOVERNANCE_CONFIG = Object.freeze({
  /**
   * Governance mode:
   * - 'balanced' (default): keeps core tools + allowPatterns + normal plugin tools up to per-namespace cap;
   *   hides denyPatterns and caps unknown giant MCP/plugin namespaces automatically.
   * - 'strict': keeps ONLY core tools + explicit allowPatterns (ideal when 50+ plugins are installed).
   * - 'custom': relies exclusively on user-provided allowPatterns / denyPatterns + caps.
   */
  mode: 'balanced',
  /** Include built-in default allow/deny patterns (true by default for zero-config ergonomics). */
  useDefaultRules: true,
  allowPatterns: Object.freeze([]),
  denyPatterns: Object.freeze([]),
  /** Max tools allowed from any single non-core, non-explicitly-allowed namespace (0 = unlimited). */
  maxToolsPerNamespace: 24,
  /** Soft global cap on non-core tools kept across all third-party plugins (0 = unlimited). */
  maxExtraToolsTotal: 64,
});

/** Escape regex metacharacters except `*` (converted to `.*`) and `?` (converted to `.`). */
export function compileGlobPattern(pattern) {
  const raw = String(pattern || '').trim();
  if (!raw) return null;
  if (!raw.includes('*') && !raw.includes('?')) {
    return { raw, exact: raw, regex: null };
  }
  const escaped = raw
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return { raw, exact: null, regex: new RegExp(`^${escaped}$`) };
}

export function compilePatternList(patterns) {
  if (!Array.isArray(patterns)) return [];
  const exactSet = new Set();
  const regexes = [];
  for (const p of patterns) {
    const compiled = compileGlobPattern(p);
    if (!compiled) continue;
    if (compiled.exact !== null) exactSet.add(compiled.exact);
    else if (compiled.regex) regexes.push(compiled.regex);
  }
  return { exactSet, regexes };
}

export function matchesCompiled(toolName, compiled) {
  if (!compiled || typeof toolName !== 'string') return false;
  if (compiled.exactSet.has(toolName)) return true;
  for (let i = 0; i < compiled.regexes.length; i++) {
    if (compiled.regexes[i].test(toolName)) return true;
  }
  return false;
}

/**
 * Group any tool name into a logical namespace for per-plugin budgeting and diagnostics.
 * Examples:
 *   `mcp__github__search_code` -> `mcp:github`
 *   `github_get_issue`         -> `prefix:github`
 *   `read_file`                -> `core`
 */
export function classifyToolNamespace(toolName) {
  if (typeof toolName !== 'string' || !toolName) return 'unknown';
  if (CORE_PROTECTED_TOOLS.has(toolName)) return 'core';
  if (toolName.startsWith('mcp__')) {
    const rest = toolName.slice(5);
    const sep = rest.indexOf('__');
    const server = sep > 0 ? rest.slice(0, sep) : rest;
    return `mcp:${server}`;
  }
  const underscore = toolName.indexOf('_');
  if (underscore > 1) {
    return `prefix:${toolName.slice(0, underscore)}`;
  }
  return 'standalone';
}

/** Score a tool for retention when an unknown giant namespace exceeds `maxToolsPerNamespace`. */
function toolRetentionPriority(toolName) {
  const lower = String(toolName || '').toLowerCase();
  // Prefer lightweight read/inspect/search tools over destructive or noisy tools
  if (/(^|_)(get|read|list|search|find|query|status|health|info|inspect|stats|describe|check|show|view)(_|$)/.test(lower)) {
    return 0;
  }
  if (/(^|_)(create|update|edit|write|run|exec|open|fetch|recall)(_|$)/.test(lower)) {
    return 1;
  }
  return 2;
}

export function normalizeGovernanceConfig(userConfig = {}) {
  const raw = userConfig && typeof userConfig === 'object' ? userConfig : {};
  const mode = ['balanced', 'strict', 'custom'].includes(raw.mode) ? raw.mode : DEFAULT_GOVERNANCE_CONFIG.mode;
  const useDefaultRules = raw.useDefaultRules !== false && mode !== 'custom';

  const allowList = [
    ...(useDefaultRules ? DEFAULT_ALLOW_PATTERNS : []),
    ...(Array.isArray(raw.allowPatterns) ? raw.allowPatterns : []),
    ...(Array.isArray(raw.keepTools) ? raw.keepTools : []),
  ];
  const denyList = [
    ...(useDefaultRules ? DEFAULT_DENY_PATTERNS : []),
    ...(Array.isArray(raw.denyPatterns) ? raw.denyPatterns : []),
    ...(Array.isArray(raw.denyTools) ? raw.denyTools : []),
  ];

  const maxToolsPerNamespace = Number.isInteger(raw.maxToolsPerNamespace) && raw.maxToolsPerNamespace >= 0
    ? raw.maxToolsPerNamespace
    : DEFAULT_GOVERNANCE_CONFIG.maxToolsPerNamespace;

  const maxExtraToolsTotal = Number.isInteger(raw.maxExtraToolsTotal) && raw.maxExtraToolsTotal >= 0
    ? raw.maxExtraToolsTotal
    : DEFAULT_GOVERNANCE_CONFIG.maxExtraToolsTotal;

  return {
    mode,
    useDefaultRules,
    allowPatterns: allowList,
    denyPatterns: denyList,
    compiledAllow: compilePatternList(allowList),
    compiledDeny: compilePatternList(denyList),
    maxToolsPerNamespace,
    maxExtraToolsTotal,
  };
}

/**
 * Evaluate a single tool name against static/pattern rules (fast path for guard & incremental checks).
 * Returns `{ decision: 'allow' | 'deny' | 'candidate', reason: string }`.
 */
export function evaluateSingleToolRule(toolName, normalizedConfig) {
  if (typeof toolName !== 'string' || toolName.length === 0 || toolName === 'run_code') {
    return { decision: 'allow', reason: 'reserved' };
  }
  if (matchesCompiled(toolName, normalizedConfig.compiledAllow)) {
    return { decision: 'allow', reason: 'allow-pattern' };
  }
  if (matchesCompiled(toolName, normalizedConfig.compiledDeny)) {
    return { decision: 'deny', reason: 'deny-pattern' };
  }
  if (CORE_PROTECTED_TOOLS.has(toolName)) {
    return { decision: 'allow', reason: 'core' };
  }
  if (normalizedConfig.mode === 'strict') {
    return { decision: 'deny', reason: 'strict-mode' };
  }
  return { decision: 'candidate', reason: 'third-party-candidate' };
}

/**
 * Evaluate an entire candidate tool catalog deterministically.
 *
 * Guarantees:
 * - Deterministic ordering (independent of plugin load race order -> KV-cache stable!).
 * - Protects core tools & explicit allowPatterns.
 * - Denies explicit denyPatterns (and non-core/non-allowed tools in `strict` mode).
 * - Automatically caps any single unknown third-party namespace exceeding `maxToolsPerNamespace`
 *   and enforces `maxExtraToolsTotal` when dozens of plugins are installed.
 */
export function evaluateToolCatalog(toolNames, userConfig = {}) {
  const cfg = userConfig?.compiledAllow ? userConfig : normalizeGovernanceConfig(userConfig);
  const uniqueNames = [...new Set((Array.isArray(toolNames) ? toolNames : []).filter(n => typeof n === 'string' && n.length > 0))].sort();

  const kept = new Set();
  const denied = new Set();
  const denyReasons = new Map();
  const candidatesByNs = new Map();

  for (const name of uniqueNames) {
    const verdict = evaluateSingleToolRule(name, cfg);
    if (verdict.decision === 'allow') {
      kept.add(name);
    } else if (verdict.decision === 'deny') {
      denied.add(name);
      denyReasons.set(name, verdict.reason);
    } else {
      const ns = classifyToolNamespace(name);
      let list = candidatesByNs.get(ns);
      if (!list) {
        list = [];
        candidatesByNs.set(ns, list);
      }
      list.push(name);
    }
  }

  // Phase 2: Per-namespace budget cap for unknown/unlisted third-party plugins & MCP servers
  const survivingCandidates = [];
  const nsCap = cfg.maxToolsPerNamespace;
  for (const [ns, names] of [...candidatesByNs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const ranked = [...names].sort((a, b) => {
      const pa = toolRetentionPriority(a);
      const pb = toolRetentionPriority(b);
      return pa !== pb ? pa - pb : a.localeCompare(b);
    });
    for (let i = 0; i < ranked.length; i++) {
      const name = ranked[i];
      if (nsCap > 0 && i >= nsCap) {
        denied.add(name);
        denyReasons.set(name, `namespace-cap:${ns}(>${nsCap})`);
      } else {
        survivingCandidates.push({ name, ns, priority: toolRetentionPriority(name) });
      }
    }
  }

  // Phase 3: Global third-party tool ceiling for profiles with 30–100+ plugins
  const totalCap = cfg.maxExtraToolsTotal;
  if (totalCap > 0 && survivingCandidates.length > totalCap) {
    survivingCandidates.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.name.localeCompare(b.name);
    });
    for (let i = 0; i < survivingCandidates.length; i++) {
      const item = survivingCandidates[i];
      if (i < totalCap) {
        kept.add(item.name);
      } else {
        denied.add(item.name);
        denyReasons.set(item.name, `global-extra-cap(>${totalCap})`);
      }
    }
  } else {
    for (const item of survivingCandidates) kept.add(item.name);
  }

  // Build namespace summary for /lean diagnostics
  const namespaces = new Map();
  for (const name of uniqueNames) {
    const ns = classifyToolNamespace(name);
    let stat = namespaces.get(ns);
    if (!stat) {
      stat = { namespace: ns, total: 0, kept: 0, denied: 0 };
      namespaces.set(ns, stat);
    }
    stat.total += 1;
    if (denied.has(name)) stat.denied += 1;
    else stat.kept += 1;
  }

  return {
    total: uniqueNames.length,
    kept: [...kept].sort(),
    denied: [...denied].sort(),
    denyReasons,
    namespaces: [...namespaces.values()].sort((a, b) => b.total - a.total || a.namespace.localeCompare(b.namespace)),
  };
}

/**
 * Estimate PTC `tools:sdk` TypeScript declaration token footprint from tool schemas or names.
 * Empirically calibrated against DSH PTC SDK serialization (~165 tokens/tool average when full schemas
 * are unavailable, or ~3.6 chars/token from serialized parameter JSON + description).
 */
export function estimateToolSchemaTokens(toolsOrSchemas) {
  if (!Array.isArray(toolsOrSchemas) || toolsOrSchemas.length === 0) return 0;
  let totalChars = 0;
  for (const item of toolsOrSchemas) {
    if (!item) continue;
    if (typeof item === 'string') {
      totalChars += 590; // calibrated average PTC declaration chars per tool
      continue;
    }
    const nameLen = typeof item.name === 'string' ? item.name.length : 16;
    const descLen = typeof item.description === 'string' ? item.description.length : 80;
    let schemaLen = 220;
    const params = item.inputSchema ?? item.parameters ?? item.schema;
    if (params && typeof params === 'object') {
      try {
        schemaLen = JSON.stringify(params).length;
      } catch {
        schemaLen = 260;
      }
    }
    // PTC TypeScript declaration wraps name, JSDoc description, and typed interface (~1.1x raw schema)
    totalChars += nameLen + descLen + Math.round(schemaLen * 0.85) + 96;
  }
  return Math.round(totalChars / 3.6);
}
