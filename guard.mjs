/**
 * Work-lean preset tool guard & KV-cache anti-churn shield.
 *
 * Scoped ONLY to the `work-ptc` preset (never affects global host plugins,
 * other presets, or background bots).
 *
 * Responsibilities:
 *   1. Applies `tool-governance.mjs` synchronously BEFORE step 0 renders `tools:sdk`,
 *      cutting bloated 250–400+ tool catalogs down to a crisp, deterministic work surface.
 *   2. Intercepts dynamic `tools/change` events with strict re-entrancy protection
 *      (`ctx.tools.restrict()` itself may emit `tools/change` synchronously!) and blocks
 *      flapping MCP tools BEFORE the next turn can bust the LLM KV prompt cache.
 *   3. Exposes zero-boot-cost LAZY telemetry via `GUARD_STATS_BRIDGE_KEY` so schema
 *      token estimation runs ONLY when `/lean` or `/work-relay/diagnostics` is called.
 */
import {
  DEFAULT_GOVERNANCE_CONFIG,
  estimateToolSchemaTokens,
  evaluateSingleToolRule,
  evaluateToolCatalog,
  normalizeGovernanceConfig,
} from './tool-governance.mjs';

export const name = 'work-lean-tool-guard';
export const inject = ['tools'];

export const GUARD_STATS_BRIDGE_KEY = Symbol.for('dsh.workLean.guardStats.v3');

/** Collect all currently restrictable tool names visible to this preset scope. */
function collectVisibleToolNames(toolsSvc) {
  try {
    const info = toolsSvc.names?.();
    if (info?.restrictable && info.restrictable.length > 0) {
      return [...info.restrictable];
    }
  } catch {}
  try {
    if (typeof toolsSvc.getAll === 'function') {
      return (toolsSvc.getAll() || []).map(t => t?.name).filter(n => typeof n === 'string');
    }
  } catch {}
  try {
    if (typeof toolsSvc.schemas === 'function') {
      return (toolsSvc.schemas() || []).map(s => s?.name).filter(n => typeof s === 'string');
    }
  } catch {}
  return [];
}

/** Collect tool schema/definition objects lazily ONLY when diagnostics are requested. */
function collectToolDefinitions(toolsSvc) {
  try {
    if (typeof toolsSvc.getAll === 'function') {
      const all = toolsSvc.getAll();
      if (Array.isArray(all) && all.length > 0) return all;
    }
  } catch {}
  try {
    if (typeof toolsSvc.schemas === 'function') {
      const schemas = toolsSvc.schemas();
      if (Array.isArray(schemas) && schemas.length > 0) return schemas;
    }
  } catch {}
  return [];
}

/** Backwards-compatible pure predicate using default balanced rules. */
const DEFAULT_NORMALIZED = normalizeGovernanceConfig(DEFAULT_GOVERNANCE_CONFIG);
export function shouldDenyTool(toolName, userConfig) {
  const cfg = userConfig ? normalizeGovernanceConfig(userConfig) : DEFAULT_NORMALIZED;
  return evaluateSingleToolRule(toolName, cfg).decision === 'deny';
}

export function apply(ctx, userConfig = {}) {
  const cfg = normalizeGovernanceConfig(userConfig);
  const seenNames = new Set();
  const denied = new Set();
  const denyReasons = new Map();
  let sweeping = false;
  let churnEventsIntercepted = 0;
  let lastEvaluation = null;
  let lastUpdatedAt = Date.now();

  const scopeKey = Symbol('work-lean-guard-scope');

  /** Lazy snapshot builder — zero JSON.stringify cost during boot or tool registration! */
  function buildLazySnapshot() {
    if (!lastEvaluation) return null;
    const defs = collectToolDefinitions(ctx.tools);
    const defByName = new Map();
    for (const d of defs) {
      if (d && typeof d.name === 'string') defByName.set(d.name, d);
    }

    const totalInputs = lastEvaluation.kept.concat(lastEvaluation.denied).map(n => defByName.get(n) || n);
    const keptInputs = lastEvaluation.kept.map(n => defByName.get(n) || n);
    const totalEstimatedTokens = estimateToolSchemaTokens(totalInputs);
    const keptEstimatedTokens = estimateToolSchemaTokens(keptInputs);

    return {
      mode: cfg.mode,
      maxToolsPerNamespace: cfg.maxToolsPerNamespace,
      maxExtraToolsTotal: cfg.maxExtraToolsTotal,
      totalTools: lastEvaluation.total,
      keptTools: lastEvaluation.kept.length,
      deniedTools: lastEvaluation.denied.length,
      totalEstimatedTokens,
      keptEstimatedTokens,
      savedEstimatedTokens: Math.max(0, totalEstimatedTokens - keptEstimatedTokens),
      churnEventsIntercepted,
      topNamespaces: lastEvaluation.namespaces.slice(0, 12),
      updatedAt: lastUpdatedAt,
    };
  }

  // Register lazy telemetry provider once
  try {
    let registry = globalThis[GUARD_STATS_BRIDGE_KEY];
    if (!registry || !(registry instanceof Map)) {
      registry = new Map();
      globalThis[GUARD_STATS_BRIDGE_KEY] = registry;
    }
    registry.set(scopeKey, buildLazySnapshot);
  } catch {}

  function sweepCatalog(isDynamicChange = false) {
    if (sweeping) return;
    sweeping = true;
    try {
      const candidates = collectVisibleToolNames(ctx.tools);
      if (candidates.length === 0) return;

      // Fast O(N) short-circuit when no previously unseen tool name appeared
      let hasNewCandidate = false;
      for (let i = 0; i < candidates.length; i++) {
        const name = candidates[i];
        if (!seenNames.has(name)) {
          seenNames.add(name);
          hasNewCandidate = true;
        }
      }
      if (!hasNewCandidate && lastEvaluation !== null) return;

      // Include all previously seen names so cap rankings stay monotonic & KV-cache stable
      const evaluation = evaluateToolCatalog([...seenNames], cfg);
      lastEvaluation = evaluation;
      lastUpdatedAt = Date.now();

      const newlyDenied = [];
      for (const toolName of evaluation.denied) {
        if (!denied.has(toolName)) {
          denied.add(toolName); // Mark BEFORE restrict() to prevent any re-entrant duplicate deny
          newlyDenied.push(toolName);
        }
        const reason = evaluation.denyReasons.get(toolName);
        if (reason) denyReasons.set(toolName, reason);
      }

      if (newlyDenied.length > 0) {
        if (isDynamicChange) churnEventsIntercepted += newlyDenied.length;
        try {
          ctx.tools.restrict({ deny: newlyDenied });
        } catch {
          // Non-fatal fallback: ctx.tools.guard below still enforces boundaries.
        }
      }
    } finally {
      sweeping = false;
    }
  }

  // 1. Synchronous upfront sweep BEFORE first step renders `tools:sdk`
  sweepCatalog(false);

  // 2. Synchronous dynamic sweep whenever MCP servers reconnect or late plugins register tools
  ctx.on?.('tools/change', () => {
    sweepCatalog(true);
  });

  // 3. Defense-in-depth runtime guard blocking any denied invocation
  ctx.tools.guard((exec) => {
    const toolName = exec?.name;
    if (!toolName || toolName === 'run_code') return undefined;
    if (denied.has(toolName) || evaluateSingleToolRule(toolName, cfg).decision === 'deny') {
      const reason = denyReasons.get(toolName) || 'lean-policy';
      return `轻量干活模式（work-ptc）已隐藏非核心工具 "${toolName}"（原因：${reason}）以保持上下文精简与 KV 缓存稳定；如需使用请切换至标准 PTC/Standard 预设或在插件配置 allowPatterns 中放行。`;
    }
    return undefined;
  });

  // 4. Clean up telemetry slot when preset scope disposes
  ctx.effect?.(() => () => {
    try {
      const registry = globalThis[GUARD_STATS_BRIDGE_KEY];
      if (registry instanceof Map) {
        registry.delete(scopeKey);
        if (registry.size === 0) delete globalThis[GUARD_STATS_BRIDGE_KEY];
      }
    } catch {}
  }, 'work-lean-tool-guard telemetry cleanup');
}
