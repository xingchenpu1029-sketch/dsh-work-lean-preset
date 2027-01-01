/**
 * @local/dsh-work-lean-preset (v3.1.0) — Host Performance & Session Relay Service.
 *
 * Zero-overhead host runtime:
 *   - O(1) incremental session metrics cache updated on `session/event` (ZERO per-poll log rescans).
 *   - Real-time SSE push (`/work-relay/events`) eliminating idle 1.2s polling storms.
 *   - Portable, zero-hardcode workspace scoping (`default` | `all` | `list`).
 *   - Global `/handover [lean|ptc|standard] [continue|standby]` seamless Session Relay.
 *   - Global `/lean [status|doctor|tools|clean]` live performance, multi-plugin & orphan-cache diagnostics.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { GUARD_STATS_BRIDGE_KEY } from './guard.mjs';
import {
  cleanOrphanProjCache,
  formatLeanReport,
  inspectHostTools,
  resolveDshHome,
  scanInstalledPlugins,
  scanSessionStorage,
} from './diagnostics.mjs';
import {
  DEFAULT_RELAY_CONFIG,
  analyzeSessionEvents,
  applySessionEventToMetrics,
  buildFallbackBrief,
  buildSummarizerMessages,
  composeHandoffPrompt,
  createSessionMetricsState,
  evaluateFatigue,
  isEligibleSession,
  metricsToEligibilityAnalysis,
  nextRelayTitle,
  normalizeFsPath,
  normalizeTargetModelSelection,
  parseSummarizerOutput,
  seedSessionMetricsFromEvents,
} from './relay-core.mjs';

export const name = 'work-relay';
export const version = '3.1.0';
export const inject = [
  'agents',
  'sessions',
  'sessionController',
  'workspaceRegistry',
  'llm',
  'webServer',
];

export const RELAY_BRIDGE_KEY = Symbol.for('dsh.local.workRelay.bridge.v1');

const HANDOVER_USAGE = '用法：/handover [lean|ptc|standard] [continue|standby]';
const LEAN_USAGE = '用法：/lean [status|doctor|tools|clean [--dry-run]]';

function parseHandoverArgs(rawInput) {
  const tokens = String(rawInput || '').trim().split(/\s+/).filter(Boolean);
  let targetPreset;
  let mode;
  for (const raw of tokens) {
    const t = raw.toLowerCase();
    if (t === 'lean' || t === 'work-ptc') {
      targetPreset = 'work-ptc';
    } else if (t === 'ptc' || t === 'standard') {
      targetPreset = t;
    } else if (t === 'continue' || t === 'auto' || t === 'run') {
      mode = 'auto_continue';
    } else if (t === 'standby' || t === 'wait' || t === 'idle') {
      mode = 'standby';
    } else {
      return { error: `无法识别的参数「${raw}」。${HANDOVER_USAGE}` };
    }
  }
  return { targetPreset, mode };
}

function parseLeanArgs(rawInput) {
  const tokens = String(rawInput || '').trim().split(/\s+/).filter(Boolean);
  const sub = (tokens[0] || 'status').toLowerCase();
  const dryRun = tokens.slice(1).some(t => ['--dry-run', '-n', 'dry', 'preview'].includes(t.toLowerCase()));
  if (['status', 'doctor', 'plugins', 'tools', 'clean'].includes(sub)) {
    return { sub, dryRun };
  }
  return { error: `无法识别的子命令「${tokens[0]}」。${LEAN_USAGE}` };
}

function isLoopbackRequest(req) {
  const addr = req?.socket?.remoteAddress || '';
  if (!addr) return true;
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr === '::ffff:127.0.0.1' ||
    addr === 'localhost'
  );
}

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getLatestGuardStats() {
  try {
    const registry = globalThis[GUARD_STATS_BRIDGE_KEY];
    if (!(registry instanceof Map) || registry.size === 0) return null;
    let latest = null;
    for (const entry of registry.values()) {
      const snap = typeof entry === 'function' ? entry() : entry;
      if (snap && (!latest || (snap.updatedAt || 0) >= (latest.updatedAt || 0))) {
        latest = snap;
      }
    }
    return latest;
  } catch {
    return null;
  }
}

function getProcessInfo() {
  const mem = process.memoryUsage();
  return {
    pid: process.pid,
    nodeVersion: process.version,
    uptimeSec: Math.round(process.uptime()),
    uptimeMin: Math.round((process.uptime() / 60) * 10) / 10,
    rssMB: Math.round(mem.rss / (1024 * 1024)),
    heapUsedMB: Math.round(mem.heapUsed / (1024 * 1024)),
    heapTotalMB: Math.round(mem.heapTotal / (1024 * 1024)),
  };
}

/** Resolve DSH's default workspace path portably without hardcoding any OS user path. */
function resolveDefaultWorkspacePath(ctx) {
  try {
    const reg = ctx.workspaceRegistry;
    if (!reg) return '';
    // 1. Prefer durable `defaultWorkspaceId` if exposed on registry state
    const defId = reg.state?.defaultWorkspaceId;
    if (defId && typeof reg.get === 'function') {
      const entity = reg.get(defId);
      if (entity?.path) return entity.path;
    }
    // 2. Scan registered workspaces for `default-workspace` basename
    const list = typeof reg.list === 'function' ? reg.list() : [];
    if (Array.isArray(list) && list.length > 0) {
      const byName = list.find(w => {
        const base = path.basename(String(w?.path || '')).toLowerCase();
        return base === 'default-workspace';
      });
      if (byName?.path) return byName.path;
      // 3. Fallback to the oldest registered workspace (typically the initial default workspace)
      const oldest = [...list].sort((a, b) => String(a?.createdAt || '').localeCompare(String(b?.createdAt || '')))[0];
      if (oldest?.path) return oldest.path;
    }
  } catch {}
  return '';
}

async function persistHandoffRecord(stateRoot, recordInput) {
  try {
    const handoffsDir = path.join(stateRoot, 'handoffs');
    const lineageFile = path.join(stateRoot, 'lineage.json');
    await fs.mkdir(handoffsDir, { recursive: true });
    const safeNewId = String(recordInput.newSessionId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const handoffFilePath = path.join(handoffsDir, `${safeNewId}.md`);
    const mdContent = [
      `# ${recordInput.newTitle}`,
      '',
      `- **Relay ID**: \`${recordInput.relayId}\``,
      `- **From Session**: \`${recordInput.oldSessionId}\` (${recordInput.oldTitle})`,
      `- **To Session**: \`${recordInput.newSessionId}\` (${recordInput.newTitle})`,
      `- **Preset**: \`${recordInput.preset}\` -> \`${recordInput.targetPreset}\``,
      `- **Mode**: \`${recordInput.continueMode}\``,
      `- **Old Archived**: \`${recordInput.archived}\``,
      `- **Trigger Reasons**: ${(recordInput.reasons || []).join('；') || 'manual'}`,
      `- **Created At**: ${new Date().toISOString()}`,
      '',
      '---',
      '',
      recordInput.briefMarkdown,
      '',
    ].join('\n');
    await fs.writeFile(handoffFilePath, mdContent, 'utf8');

    let lineage = [];
    try {
      const prev = await fs.readFile(lineageFile, 'utf8');
      const parsed = JSON.parse(prev);
      if (Array.isArray(parsed)) lineage = parsed;
    } catch {
      lineage = [];
    }
    const record = {
      relayId: recordInput.relayId,
      oldSessionId: recordInput.oldSessionId,
      newSessionId: recordInput.newSessionId,
      oldTitle: recordInput.oldTitle,
      newTitle: recordInput.newTitle,
      preset: recordInput.preset,
      targetPreset: recordInput.targetPreset,
      continueMode: recordInput.continueMode,
      archived: recordInput.archived,
      handoffFilePath,
      at: new Date().toISOString(),
    };
    const existingIdx = lineage.findIndex(item => item && item.relayId === recordInput.relayId);
    if (existingIdx >= 0) lineage[existingIdx] = record;
    else lineage.push(record);
    if (lineage.length > 200) lineage = lineage.slice(-200);
    await fs.writeFile(lineageFile, JSON.stringify(lineage, null, 2), 'utf8');
    return handoffFilePath;
  } catch {
    return null;
  }
}

export function apply(ctx, userConfig = {}) {
  const config = {
    ...DEFAULT_RELAY_CONFIG,
    ...(userConfig && typeof userConfig === 'object' ? userConfig : {}),
  };

  const dshHome = resolveDshHome();
  const stateRoot = path.join(dshHome, 'state', 'work-relay');
  const logger = ctx.logger || console;
  const logInfo = (...args) => { try { logger.info?.('[work-lean]', ...args); } catch {} };
  const logWarn = (...args) => { try { logger.warn?.('[work-lean]', ...args); } catch {} };

  let disposed = false;
  let commandsRegistered = false;
  let leanCommandRegistered = false;
  let commandsError = null;
  let stateRevision = 0;

  const evalTimers = new Map();
  const activeRelays = new Map();
  const countdownTimers = new Map();
  const snoozeMap = new Map();
  const relayedSessions = new Set();
  const successorByOldId = new Map();
  const recentCompletions = [];
  const inFlight = new Set();
  const activeCommands = new Set();

  /** O(1) incremental live session metrics cache: Map<sessionId, SessionMetricsState> */
  const metricsCache = new Map();
  const seedingPromises = new Map();
  const sseClients = new Set();
  const bridgeListeners = new Set();

  const telemetry = {
    version,
    startedAt: Date.now(),
    stateRequests: 0,
    ssePushes: 0,
    incrementalEventsProcessed: 0,
    fullLogSeeds: 0,
  };

  function getResolvedDefaultWs() {
    return resolveDefaultWorkspacePath(ctx);
  }

  function pruneCompletions() {
    const cutoff = Date.now() - 90_000;
    while (recentCompletions.length > 0 && recentCompletions[0].completedAt < cutoff) {
      recentCompletions.shift();
    }
  }

  function buildPublicStateSnapshot() {
    pruneCompletions();
    return {
      ok: true,
      version,
      rev: stateRevision,
      now: Date.now(),
      commandsRegistered,
      leanCommandRegistered,
      commandsError,
      sseClients: sseClients.size,
      config: {
        workspaceScope: config.workspaceScope,
        resolvedDefaultWorkspace: getResolvedDefaultWs(),
        contextThresholdTokens: config.contextThresholdTokens,
        compactionThresholdCount: config.compactionThresholdCount,
        countdownSeconds: config.countdownSeconds,
      },
      active: [...activeRelays.values()],
      completions: [...recentCompletions],
    };
  }

  /** Push lightweight state event to all connected SSE overlays immediately. */
  function broadcastSse(reason = 'update', extraSessionId = null) {
    stateRevision += 1;
    if (bridgeListeners.size > 0) {
      const ev = {
        reason,
        sessionId: extraSessionId,
        active: [...activeRelays.values()],
        completions: [...recentCompletions],
      };
      for (const fn of [...bridgeListeners]) {
        try { fn(ev); } catch {}
      }
    }
    if (sseClients.size === 0) return;
    const payload = JSON.stringify({
      ...buildPublicStateSnapshot(),
      reason,
      ...(extraSessionId ? { hintSessionId: extraSessionId } : {}),
    });
    const frame = `event: state\ndata: ${payload}\n\n`;
    for (const client of [...sseClients]) {
      try {
        if (client.writableEnded || client.destroyed) {
          sseClients.delete(client);
          continue;
        }
        client.write(frame);
        telemetry.ssePushes += 1;
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function clearCountdown(sessionId) {
    const t = countdownTimers.get(sessionId);
    if (t) {
      clearTimeout(t);
      countdownTimers.delete(sessionId);
    }
    const cur = activeRelays.get(sessionId);
    if (cur && cur.status === 'countdown') {
      activeRelays.delete(sessionId);
      broadcastSse('countdown-cleared', sessionId);
      return true;
    }
    return false;
  }

  async function getSessionActivity(sessionId) {
    try {
      const activity = await ctx.waterfall(
        'workspace/session-activity',
        { sessionId },
        () => Promise.resolve([]),
      );
      if (Array.isArray(activity) && activity.length > 0) return activity;
    } catch {}
    try {
      const agent = ctx.agents?.get?.(sessionId);
      if (agent && agent.status === 'running') return [{ kind: 'turn' }];
    } catch {}
    return [];
  }

  async function waitForSessionIdle(sessionId, timeoutMs = 4500) {
    const deadline = Date.now() + timeoutMs;
    while (!disposed) {
      const activity = await getSessionActivity(sessionId);
      if (activity.length === 0) return true;
      if (Date.now() >= deadline) return false;
      await sleep(250);
    }
    return false;
  }

  /**
   * Ensure an O(1) cached `SessionMetricsState` exists for a live session.
   * Reads the event log AT MOST ONCE per session; all subsequent events update in O(1).
   */
  async function ensureLiveSessionMetrics(session) {
    if (!session || !session.id) return null;
    const sid = session.id;
    const cached = metricsCache.get(sid);
    if (cached) return cached;

    let pending = seedingPromises.get(sid);
    if (!pending) {
      pending = (async () => {
        try {
          const events = typeof session.readEvents === 'function'
            ? await session.readEvents()
            : (typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []);
          telemetry.fullLogSeeds += 1;
          const seeded = seedSessionMetricsFromEvents(session.header, events);
          // Merge any events that arrived during async seed if cache was absent
          metricsCache.set(sid, seeded);
          return seeded;
        } catch {
          const fallback = createSessionMetricsState(session.header);
          metricsCache.set(sid, fallback);
          return fallback;
        } finally {
          seedingPromises.delete(sid);
        }
      })();
      seedingPromises.set(sid, pending);
    }
    return pending;
  }

  /** Fast O(1) inspection for status/UI/fatigue checks (zero full-log rescan on repeated calls). */
  async function inspectLiveMetrics(sessionId) {
    const liveSession = ctx.sessions?.get?.(sessionId);
    if (!liveSession) return null;
    const metrics = await ensureLiveSessionMetrics(liveSession);
    if (!metrics) return null;
    const analysis = metricsToEligibilityAnalysis(metrics);
    const defaultWs = getResolvedDefaultWs();
    const elig = isEligibleSession(liveSession.header, analysis, config, defaultWs);
    const fatigue = evaluateFatigue(analysis, null, config);
    const snoozeEval = evaluateFatigue(analysis, snoozeMap.get(sessionId) || null, config);
    const activity = await getSessionActivity(sessionId);
    return {
      sessionId,
      eligible: elig.eligible,
      ineligibleReason: elig.eligible ? null : elig.reason,
      preset: analysis.preset,
      title: analysis.title,
      nextTitle: nextRelayTitle(analysis.title),
      contextTokens: analysis.latestContextTokens,
      peakContextTokens: analysis.peakContextTokens,
      compactionCount: analysis.compactionCount,
      turnCount: analysis.turnCount,
      cacheHitRate: analysis.cacheHitRate,
      thresholdTokens: config.contextThresholdTokens,
      thresholdCompactions: config.compactionThresholdCount,
      fatigued: fatigue.shouldRelay,
      snoozed: snoozeEval.snoozed,
      reasons: fatigue.reasons,
      isIdle: activity.length === 0,
      alreadyRelayed: relayedSessions.has(sessionId) || Boolean(ctx.workspaceRegistry?.archivedSessionIds?.includes(sessionId)),
    };
  }

  /** Full transcript extraction — called ONLY when executing an actual handover! */
  async function loadFullSessionForHandover(sessionId) {
    let session = ctx.sessions?.get?.(sessionId);
    if (!session) {
      const resolved = await ctx.sessionController.resolveAgent(sessionId);
      if (resolved && !('error' in resolved) && resolved.agent?.session) {
        session = resolved.agent.session;
      }
    }
    if (!session) return null;
    const events = typeof session.readEvents === 'function'
      ? await session.readEvents()
      : (typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []);
    const analysis = analyzeSessionEvents(session.header, events, config);
    return { session, analysis };
  }

  async function synthesizeBriefWithLlm(oldSessionId, analysis) {
    const fallback = buildFallbackBrief(oldSessionId, analysis);
    const route = normalizeTargetModelSelection(analysis.modelSelection);
    if (!route || !ctx.llm || typeof ctx.llm.stream !== 'function') {
      return { ...fallback, source: 'fallback' };
    }

    const { systemPrompt, userPrompt } = buildSummarizerMessages(oldSessionId, analysis);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error('handoff summary timeout')), config.llmSummaryTimeoutMs);

    try {
      const messages = [{ role: 'user', content: [{ type: 'text', text: userPrompt }] }];
      const options = {
        provider: route.provider,
        model: route.model,
        system: systemPrompt,
        messages,
        maxTokens: config.llmSummaryMaxTokens,
        sessionId: oldSessionId,
        purpose: 'compaction',
        signal: ac.signal,
      };
      if (route.provider === 'opencode-go') {
        options.reasoningEffort = 'low';
      }

      let collected = '';
      for await (const chunk of ctx.llm.stream(options)) {
        if (!chunk || typeof chunk !== 'object') continue;
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          collected += chunk.text;
        } else if (chunk.type === 'text' && typeof chunk.text === 'string') {
          collected += chunk.text;
        } else if (chunk.type === 'delta' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') {
          collected += chunk.block.text;
        }
      }

      const trimmed = collected.trim();
      if (trimmed.length >= 120) {
        const parsed = parseSummarizerOutput(trimmed, analysis);
        if (parsed.briefMarkdown.length >= 80) {
          return { ...parsed, source: 'llm' };
        }
      }
      return { ...fallback, source: 'fallback-short' };
    } catch (err) {
      logWarn(`LLM handoff summary failed for ${oldSessionId}, using deterministic fallback:`, err?.message || err);
      return { ...fallback, source: 'fallback-error' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function executeRelay(sessionId, opts = {}) {
    if (disposed) return { ok: false, error: 'service disposed' };
    const manual = opts.manual === true;

    const existing = activeRelays.get(sessionId);
    if (existing && existing.status === 'relaying') {
      return { ok: false, error: '该会话正在交接中，请稍候。' };
    }
    if (!manual && relayedSessions.has(sessionId)) {
      return { ok: false, error: 'already relayed' };
    }

    clearCountdown(sessionId);
    const relayId = existing?.relayId || `relay-${randomUUID().slice(0, 8)}`;

    activeRelays.set(sessionId, {
      relayId,
      sessionId,
      title: existing?.title || '正在读取会话…',
      nextTitle: existing?.nextTitle || '准备满血新会话…',
      preset: existing?.preset || null,
      targetPreset: opts.targetPreset || existing?.targetPreset || 'work-ptc',
      reasons: opts.reasons || existing?.reasons || (manual ? ['手动发起满血换班'] : []),
      status: 'relaying',
      stage: 'loading',
      stageLabel: '正在读取老会话记录与状态…',
      startedAt: Date.now(),
    });
    broadcastSse('relay-loading', sessionId);

    const run = (async () => {
      const loaded = await loadFullSessionForHandover(sessionId);
      if (!loaded) {
        activeRelays.delete(sessionId);
        broadcastSse('relay-aborted', sessionId);
        return { ok: false, error: '找不到目标会话。' };
      }
      const { session, analysis } = loaded;
      const defaultWs = getResolvedDefaultWs();

      const elig = isEligibleSession(session.header, analysis, config, defaultWs);
      if (!elig.eligible && !(manual && elig.reason === 'no completed turn yet')) {
        activeRelays.delete(sessionId);
        broadcastSse('relay-aborted', sessionId);
        return { ok: false, error: `当前会话不在接力范围内：${elig.reason}` };
      }

      if (ctx.workspaceRegistry?.archivedSessionIds?.includes(sessionId)) {
        activeRelays.delete(sessionId);
        broadcastSse('relay-aborted', sessionId);
        return { ok: false, error: '该会话已经归档。' };
      }

      const isIdle = await waitForSessionIdle(sessionId, manual ? 5000 : 2500);
      if (!isIdle) {
        activeRelays.delete(sessionId);
        broadcastSse('relay-aborted', sessionId);
        return { ok: false, error: '当前会话或子代理仍在运行中，已暂缓换班，待空闲后再接力。' };
      }

      const oldTitle = analysis.title;
      const newTitle = nextRelayTitle(oldTitle);
      const targetPreset = opts.targetPreset || analysis.preset || 'work-ptc';
      const reasons = opts.reasons || existing?.reasons || (manual ? ['手动发起满血换班'] : []);

      const stateObj = {
        relayId,
        sessionId,
        title: oldTitle,
        nextTitle: newTitle,
        preset: analysis.preset,
        targetPreset,
        reasons,
        metrics: {
          contextTokens: analysis.latestContextTokens,
          compactionCount: analysis.compactionCount,
          turnCount: analysis.turnCount,
        },
        status: 'relaying',
        stage: 'summarizing',
        stageLabel: '正在提炼满血交接单…',
        startedAt: Date.now(),
      };
      activeRelays.set(sessionId, stateObj);
      broadcastSse('relay-summarizing', sessionId);

      try {
        const distilled = await synthesizeBriefWithLlm(sessionId, analysis);
        const continueMode = opts.mode === 'auto_continue' || opts.mode === 'standby'
          ? opts.mode
          : distilled.continueMode;

        const stillIdle = await waitForSessionIdle(sessionId, 500);
        if (!stillIdle) {
          activeRelays.delete(sessionId);
          broadcastSse('relay-cancelled', sessionId);
          return { ok: false, error: '你在生成交接单期间发了新消息，本次自动换班已礼貌取消。' };
        }

        stateObj.stage = 'creating';
        stateObj.stageLabel = `正在开启满血新会话「${newTitle}」…`;
        broadcastSse('relay-creating', sessionId);

        const wsCwd = session.header?.cwd || analysis.cwd || defaultWs;
        let workspace = null;
        try {
          if (wsCwd) workspace = await ctx.workspaceRegistry.resolveByPath(wsCwd);
        } catch {}

        const createReq = workspace
          ? { workspaceId: workspace.id, agentPreset: targetPreset }
          : { cwd: wsCwd, agentPreset: targetPreset };

        const created = await ctx.sessionController.create(createReq);
        const newSessionId = created.sessionId;

        stateObj.stage = 'configuring';
        stateObj.stageLabel = '正在继承模型配置与接力编号…';
        broadcastSse('relay-configuring', sessionId);

        const targetModel = normalizeTargetModelSelection(analysis.modelSelection);
        if (targetModel) {
          try {
            await ctx.sessionController.selectModel({ sessionId: newSessionId, ...targetModel });
          } catch (err) {
            logWarn('selectModel on successor failed (continuing with default model):', err?.message || err);
          }
        }

        try {
          await ctx.sessionController.rename({ sessionId: newSessionId, title: newTitle });
        } catch (err) {
          logWarn('rename on successor failed:', err?.message || err);
        }

        const handoffFilePath = await persistHandoffRecord(stateRoot, {
          relayId,
          oldSessionId: sessionId,
          newSessionId,
          oldTitle,
          newTitle,
          preset: analysis.preset,
          targetPreset,
          continueMode,
          reasons,
          briefMarkdown: distilled.briefMarkdown,
          archived: false,
        });

        stateObj.stage = 'seeding';
        stateObj.stageLabel = continueMode === 'auto_continue'
          ? '正在灌入交接单并自动续跑…'
          : '正在灌入交接单并准备待命…';
        broadcastSse('relay-seeding', sessionId);

        const handoffPrompt = composeHandoffPrompt({
          oldSessionId: sessionId,
          oldTitle,
          newTitle,
          briefMarkdown: distilled.briefMarkdown,
          continueMode,
          handoffFilePath,
          reasons,
        });

        const promptAc = new AbortController();
        await ctx.sessionController.prompt(
          {
            sessionId: newSessionId,
            requestId: randomUUID(),
            mode: 'queue',
            content: [{ type: 'text', text: handoffPrompt }],
          },
          promptAc.signal,
        );

        stateObj.stage = 'archiving';
        stateObj.stageLabel = '正在归档老会话…';
        broadcastSse('relay-archiving', sessionId);

        let archived = false;
        await sleep(300);
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            await ctx.workspaceRegistry.archiveSession(sessionId);
            archived = true;
            break;
          } catch (err) {
            logWarn(`archiveSession attempt ${attempt + 1} failed for ${sessionId}:`, err?.message || err);
            if (attempt === 0) await sleep(800);
          }
        }

        relayedSessions.add(sessionId);
        successorByOldId.set(sessionId, newSessionId);
        snoozeMap.delete(sessionId);
        activeRelays.delete(sessionId);

        await persistHandoffRecord(stateRoot, {
          relayId,
          oldSessionId: sessionId,
          newSessionId,
          oldTitle,
          newTitle,
          preset: analysis.preset,
          targetPreset,
          continueMode,
          reasons,
          briefMarkdown: distilled.briefMarkdown,
          archived,
        });

        const completion = {
          relayId,
          oldSessionId: sessionId,
          newSessionId,
          oldTitle,
          newTitle,
          targetPreset,
          continueMode,
          archived,
          summarySource: distilled.source,
          completedAt: Date.now(),
        };
        pruneCompletions();
        recentCompletions.push(completion);
        broadcastSse('relay-completed', newSessionId);

        logInfo(`Relayed ${sessionId} (${oldTitle}) -> ${newSessionId} (${newTitle}) [mode=${continueMode}, archived=${archived}, source=${distilled.source}]`);
        return { ok: true, completion };
      } catch (err) {
        activeRelays.delete(sessionId);
        broadcastSse('relay-error', sessionId);
        logWarn(`Relay failed for ${sessionId}:`, err?.message || err);
        return { ok: false, error: `接力过程失败：${err?.message || String(err)}` };
      }
    })();

    inFlight.add(run);
    const cleanup = () => { inFlight.delete(run); };
    run.then(cleanup, cleanup);
    return run;
  }

  async function evaluateSessionForRelay(sessionId) {
    if (disposed || !config.enabled) return;
    if (relayedSessions.has(sessionId) || activeRelays.has(sessionId)) return;
    if (ctx.workspaceRegistry?.archivedSessionIds?.includes(sessionId)) return;

    const activity = await getSessionActivity(sessionId);
    if (activity.length > 0) return;

    const liveSession = ctx.sessions?.get?.(sessionId);
    if (!liveSession) return;
    const metrics = await ensureLiveSessionMetrics(liveSession);
    if (!metrics) return;

    const analysis = metricsToEligibilityAnalysis(metrics);
    const elig = isEligibleSession(liveSession.header, analysis, config, getResolvedDefaultWs());
    if (!elig.eligible) return;

    const fatigue = evaluateFatigue(analysis, snoozeMap.get(sessionId) || null, config);
    if (!fatigue.shouldRelay) return;

    if (disposed || activeRelays.has(sessionId) || relayedSessions.has(sessionId)) return;
    const activityAgain = await getSessionActivity(sessionId);
    if (activityAgain.length > 0) return;

    const relayId = `relay-${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const countdownMs = Math.max(3, Number(config.countdownSeconds) || 8) * 1000;
    const entry = {
      relayId,
      sessionId,
      title: analysis.title,
      nextTitle: nextRelayTitle(analysis.title),
      preset: analysis.preset,
      targetPreset: analysis.preset || 'work-ptc',
      reasons: fatigue.reasons,
      metrics: {
        contextTokens: analysis.latestContextTokens,
        compactionCount: analysis.compactionCount,
        turnCount: analysis.turnCount,
        hasUnfinishedWork: analysis.hasUnfinishedTodos || Boolean(analysis.activeGoal),
      },
      status: 'countdown',
      startedAt: now,
      deadlineAt: now + countdownMs,
      countdownSeconds: Math.round(countdownMs / 1000),
    };
    activeRelays.set(sessionId, entry);
    broadcastSse('countdown-started', sessionId);

    const timer = setTimeout(() => {
      countdownTimers.delete(sessionId);
      const cur = activeRelays.get(sessionId);
      if (!cur || cur.relayId !== relayId || cur.status !== 'countdown') return;
      void executeRelay(sessionId, { reasons: cur.reasons, targetPreset: cur.targetPreset });
    }, countdownMs);
    countdownTimers.set(sessionId, timer);

    logInfo(`Started ${entry.countdownSeconds}s relay countdown for ${sessionId} (${entry.title}): ${fatigue.reasons.join('; ')}`);
  }

  function scheduleEvaluate(sessionId, delayMs = 950) {
    if (disposed || !config.enabled) return;
    const prev = evalTimers.get(sessionId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      evalTimers.delete(sessionId);
      void evaluateSessionForRelay(sessionId);
    }, delayMs);
    evalTimers.set(sessionId, t);
  }

  async function snoozeSession(sessionId) {
    clearCountdown(sessionId);
    const liveSession = ctx.sessions?.get?.(sessionId);
    const metrics = liveSession ? await ensureLiveSessionMetrics(liveSession) : null;
    snoozeMap.set(sessionId, {
      turnCount: metrics?.turnCount ?? 0,
      latestContextTokens: metrics?.latestContextTokens ?? config.contextThresholdTokens,
      compactionCount: metrics?.compactionCount ?? config.compactionThresholdCount,
      snoozedAt: Date.now(),
    });
    broadcastSse('snoozed', sessionId);
    logInfo(`Snoozed relay for ${sessionId}`);
    return { ok: true };
  }

  function scheduleManualHandover(sessionId, opts = {}) {
    setTimeout(() => {
      void executeRelay(sessionId, {
        manual: true,
        targetPreset: opts.targetPreset,
        mode: opts.mode,
        reasons: opts.reasons || ['手动命令 /handover 发起满血换班'],
      });
    }, 350);
    return { scheduled: true };
  }

  async function buildDiagnosticsPayload({ includeDisk = true } = {}) {
    const toolsSvc = ctx.get?.('tools') || ctx.tools;
    const hostTools = inspectHostTools(toolsSvc);
    const guardStats = getLatestGuardStats();
    const processInfo = getProcessInfo();
    const [plugins, storage] = includeDisk
      ? await Promise.all([
          scanInstalledPlugins(dshHome),
          scanSessionStorage(dshHome),
        ])
      : [null, null];

    return {
      ok: true,
      version,
      dshHome,
      processInfo,
      telemetry: {
        ...telemetry,
        cachedSessions: metricsCache.size,
        sseClients: sseClients.size,
      },
      relayConfig: {
        workspaceScope: config.workspaceScope,
        resolvedDefaultWorkspace: getResolvedDefaultWs(),
        contextThresholdTokens: config.contextThresholdTokens,
        compactionThresholdCount: config.compactionThresholdCount,
      },
      hostTools,
      guardStats,
      plugins,
      storage: storage
        ? {
            sessionCount: storage.sessionCount,
            sessionTotalMB: storage.sessionTotalMB,
            projCacheCount: storage.projCacheCount,
            projCacheMB: storage.projCacheMB,
            orphanCount: storage.orphanCount,
            orphanMB: storage.orphanMB,
          }
        : null,
    };
  }

  // O(1) live session event observer (zero full-log rescans)
  ctx.on('session/event', (session, event) => {
    if (disposed || !session || !event) return;
    const sid = session.id;
    const type = event.type;

    const cached = metricsCache.get(sid);
    if (cached) {
      applySessionEventToMetrics(cached, event);
      telemetry.incrementalEventsProcessed += 1;
    }

    if (type === 'turn/start' || type === 'user/message') {
      if (clearCountdown(sid)) {
        logInfo(`Cancelled relay countdown for ${sid} because user/turn resumed`);
      }
      return;
    }

    if (type === 'turn/end') {
      const kind = event.data?.reason?.kind;
      if (kind === 'aborted') return;
      broadcastSse('turn-end', sid);
      scheduleEvaluate(sid, 950);
    } else if (type === 'compaction/summary') {
      broadcastSse('compaction', sid);
      scheduleEvaluate(sid, 1200);
    }
  });

  // Evict disposed sessions so memory stays O(active sessions)
  ctx.on('session/disposed', (session) => {
    const sid = typeof session === 'string' ? session : session?.id;
    if (!sid) return;
    metricsCache.delete(sid);
    seedingPromises.delete(sid);
    const et = evalTimers.get(sid);
    if (et) {
      clearTimeout(et);
      evalTimers.delete(sid);
    }
    clearCountdown(sid);
  });

  // Global /handover slash command
  const handoverCommandHandler = (invocation) => {
    const op = (async () => {
      const parsed = parseHandoverArgs(invocation?.rawInput);
      if (parsed.error) return { kind: 'error', text: parsed.error };

      const sessionId = invocation?.agent?.session?.id ?? invocation?.agent?.id;
      if (!sessionId) return { kind: 'error', text: '无法获取当前会话 ID。' };

      try {
        const liveSession = ctx.sessions?.get?.(sessionId);
        let header = liveSession?.header;
        let analysis;
        if (liveSession) {
          const metrics = await ensureLiveSessionMetrics(liveSession);
          analysis = metricsToEligibilityAnalysis(metrics);
        } else {
          const loaded = await loadFullSessionForHandover(sessionId);
          if (!loaded) return { kind: 'error', text: '未能读取当前会话记录。' };
          header = loaded.session.header;
          analysis = loaded.analysis;
        }

        const elig = isEligibleSession(header, analysis, config, getResolvedDefaultWs());
        if (!elig.eligible && elig.reason !== 'no completed turn yet') {
          return {
            kind: 'error',
            text: `当前会话不在满血接力白名单范围内（${elig.reason}）。`,
          };
        }

        const nextTitle = nextRelayTitle(analysis.title);
        const targetPreset = parsed.targetPreset || analysis.preset || 'work-ptc';
        scheduleManualHandover(sessionId, { targetPreset, mode: parsed.mode });

        const modeText = parsed.mode === 'auto_continue'
          ? '（强制自动续跑）'
          : (parsed.mode === 'standby' ? '（强制装单待命）' : '（智能判断续跑/待命）');
        return {
          kind: 'success',
          text: `⚡ 已启动满血换班${modeText}：正在提炼交接单 → 创建「${nextTitle}」（预设：${targetPreset}）→ 自动切换并归档当前会话…`,
        };
      } catch (err) {
        return { kind: 'error', text: `发起满血换班失败：${err?.message || String(err)}` };
      }
    })();

    activeCommands.add(op);
    const done = () => activeCommands.delete(op);
    op.then(done, done);
    return op;
  };

  // Global /lean slash command — zero-overhead live diagnostics & safe orphan cache hygiene
  const leanCommandHandler = (invocation) => {
    const op = (async () => {
      const parsed = parseLeanArgs(invocation?.rawInput);
      if (parsed.error) return { kind: 'error', text: parsed.error };

      try {
        if (parsed.sub === 'clean') {
          const liveIds = new Set((ctx.sessions?.list?.() || []).map(s => s?.id).filter(Boolean));
          const res = await cleanOrphanProjCache({
            dshHome,
            liveSessionIds: liveIds,
            dryRun: parsed.dryRun,
          });
          if (!res.ok) {
            return { kind: 'error', text: `清理已安全中止：${res.reason}` };
          }
          if (res.orphanCount === 0) {
            return { kind: 'success', text: `✨ 检查完成：\`session_projcache\` 中无孤儿缓存（共扫描 ${res.scannedProjCache} 份有效缓存）。` };
          }
          const verb = parsed.dryRun ? '预演发现' : '已安全清理';
          const errNote = res.errors?.length ? `（跳过 ${res.errors.length} 个被占用文件）` : '';
          return {
            kind: 'success',
            text: `🧹 ${verb} **${res.removedCount}** 个孤儿投影缓存（释放 **${res.freedMB} MB**，原共 ${res.scannedProjCache} 份）${errNote}。未触碰任何存活/归档会话或第三方插件数据。`,
          };
        }

        const sessionId = invocation?.agent?.session?.id ?? invocation?.agent?.id;
        const liveSession = sessionId ? ctx.sessions?.get?.(sessionId) : null;
        const sessionMetrics = liveSession ? await ensureLiveSessionMetrics(liveSession) : null;

        const includeDisk = parsed.sub === 'doctor' || parsed.sub === 'plugins';
        const diag = await buildDiagnosticsPayload({ includeDisk });
        const text = formatLeanReport({
          section: parsed.sub,
          version,
          hostTools: diag.hostTools,
          guardStats: diag.guardStats,
          plugins: diag.plugins,
          storage: diag.storage,
          sessionMetrics,
          processInfo: diag.processInfo,
          relayConfig: config,
          sseClients: sseClients.size,
        });
        return { kind: 'success', text };
      } catch (err) {
        return { kind: 'error', text: `/lean 诊断失败：${err?.message || String(err)}` };
      }
    })();

    activeCommands.add(op);
    const done = () => activeCommands.delete(op);
    op.then(done, done);
    return op;
  };

  function resolveLatestSuccessor(sessionId) {
    let cur = sessionId;
    const seen = new Set([cur]);
    for (let i = 0; i < 12; i++) {
      const next = successorByOldId.get(cur);
      if (!next || seen.has(next)) break;
      seen.add(next);
      cur = next;
    }
    return cur === sessionId ? null : cur;
  }

  function isRelayBusy(sessionId) {
    const active = activeRelays.get(sessionId);
    if (active) {
      return {
        busy: true,
        kind: active.status === 'countdown' ? 'countdown' : 'relaying',
        status: active.status,
        stage: active.stage || null,
        stageLabel: active.stageLabel || null,
        nextTitle: active.nextTitle || null,
        relayId: active.relayId || null,
      };
    }
    if (countdownTimers.has(sessionId)) {
      return { busy: true, kind: 'countdown', status: 'countdown', stage: 'countdown', stageLabel: '准备接力换班…' };
    }
    if (evalTimers.has(sessionId)) {
      return { busy: true, kind: 'pending_eval', status: 'pending_eval', stage: 'pending_eval', stageLabel: '正在评估是否接力…' };
    }
    const successorSessionId = resolveLatestSuccessor(sessionId);
    if (successorSessionId || relayedSessions.has(sessionId)) {
      return { busy: false, relayed: true, successorSessionId };
    }
    return { busy: false, relayed: false, successorSessionId: null };
  }

  const bridgeApi = {
    version,
    getConfig: () => config,
    scheduleManualHandover,
    executeRelay,
    snoozeSession,
    inspectSession: loadFullSessionForHandover,
    inspectLiveMetrics,
    getDiagnostics: buildDiagnosticsPayload,
    isRelayBusy,
    getSuccessor: resolveLatestSuccessor,
    getRelayState: () => ({
      active: [...activeRelays.values()],
      completions: [...recentCompletions],
      evalPendingIds: [...evalTimers.keys()],
    }),
    subscribe: (listener) => {
      if (typeof listener !== 'function') return () => {};
      bridgeListeners.add(listener);
      return () => { bridgeListeners.delete(listener); };
    },
  };

  // Mount HTTP routes (state, SSE events, diagnostics, actions)
  ctx.effect(() => {
    globalThis[RELAY_BRIDGE_KEY] = bridgeApi;

    const sseKeepaliveTimer = setInterval(() => {
      for (const client of [...sseClients]) {
        try {
          if (client.writableEnded || client.destroyed) {
            sseClients.delete(client);
            continue;
          }
          client.write(': keepalive\n\n');
        } catch {
          sseClients.delete(client);
        }
      }
    }, 25_000);
    sseKeepaliveTimer.unref?.();

    const unregisterRoute = ctx.webServer.register({
      auth: 'anonymous',
      kind: 'prefix',
      path: '/work-relay',
      handler: async (req, res) => {
        if (!isLoopbackRequest(req)) {
          writeJson(res, 403, { ok: false, error: 'loopback only' });
          return;
        }
        const url = new URL(req.url || '/', 'http://dsh.internal');
        const sub = url.pathname.replace(/^\/work-relay\/?/, '');

        // Real-time SSE stream — eliminates 1.2s polling storm
        if (req.method === 'GET' && sub === 'events') {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-store, no-transform',
            'connection': 'keep-alive',
            'x-accel-buffering': 'no',
          });
          res.write(`retry: 3000\nevent: state\ndata: ${JSON.stringify({ ...buildPublicStateSnapshot(), reason: 'init' })}\n\n`);
          sseClients.add(res);
          const detach = () => { sseClients.delete(res); };
          req.on('close', detach);
          res.on('close', detach);
          res.on('error', detach);
          return;
        }

        // O(1) instant state snapshot (ZERO repeated full-log rescans)
        if (req.method === 'GET' && (sub === 'state' || sub === '')) {
          telemetry.stateRequests += 1;
          const viewedId = url.searchParams.get('sessionId') || '';
          let inspected = null;
          if (viewedId) {
            try {
              inspected = await inspectLiveMetrics(viewedId);
            } catch {}
          }
          writeJson(res, 200, {
            ...buildPublicStateSnapshot(),
            telemetry: {
              ...telemetry,
              cachedSessions: metricsCache.size,
              sseClients: sseClients.size,
            },
            inspected,
          });
          return;
        }

        // On-demand cold-start, multi-plugin & storage diagnostics
        if (req.method === 'GET' && sub === 'diagnostics') {
          const includeDisk = url.searchParams.get('disk') !== '0';
          const payload = await buildDiagnosticsPayload({ includeDisk });
          writeJson(res, 200, payload);
          return;
        }

        if (req.method === 'POST' && sub === 'action') {
          let body;
          try {
            body = await readJsonBody(req);
          } catch (err) {
            writeJson(res, 400, { ok: false, error: err?.message || 'invalid json' });
            return;
          }
          const action = String(body.action || '');
          const sid = String(body.sessionId || '');

          if (action === 'confirm' && sid) {
            const cur = activeRelays.get(sid);
            void executeRelay(sid, {
              manual: true,
              reasons: cur?.reasons || ['用户点击立即满血换班'],
              targetPreset: body.targetPreset || cur?.targetPreset,
              mode: body.mode,
            });
            writeJson(res, 200, { ok: true, started: true });
            return;
          }

          if ((action === 'snooze' || action === 'cancel') && sid) {
            const result = await snoozeSession(sid);
            writeJson(res, 200, result);
            return;
          }

          if (action === 'handover' && sid) {
            void executeRelay(sid, {
              manual: true,
              targetPreset: body.targetPreset || undefined,
              mode: body.mode || undefined,
              reasons: ['点击一键满血换班'],
            });
            writeJson(res, 200, { ok: true, started: true });
            return;
          }

          if (action === 'dismiss_completion' && body.relayId) {
            const idx = recentCompletions.findIndex(c => c.relayId === body.relayId);
            if (idx >= 0) {
              recentCompletions.splice(idx, 1);
              broadcastSse('completion-dismissed');
            }
            writeJson(res, 200, { ok: true });
            return;
          }

          if (action === 'clean_cache') {
            const liveIds = new Set((ctx.sessions?.list?.() || []).map(s => s?.id).filter(Boolean));
            const result = await cleanOrphanProjCache({
              dshHome,
              liveSessionIds: liveIds,
              dryRun: body.dryRun === true,
            });
            writeJson(res, 200, result);
            return;
          }

          writeJson(res, 400, { ok: false, error: `unknown action: ${action}` });
          return;
        }

        writeJson(res, 404, { ok: false, error: 'not found' });
      },
    });

    logInfo(`Host service v${version} ready (scope=${config.workspaceScope}, defaultWs=${normalizeFsPath(getResolvedDefaultWs()) || 'auto'}, threshold=${config.contextThresholdTokens}tok/${config.compactionThresholdCount}cmp)`);

    return async () => {
      disposed = true;
      commandsRegistered = false;
      leanCommandRegistered = false;
      clearInterval(sseKeepaliveTimer);
      for (const client of [...sseClients]) {
        try { client.end(); } catch {}
      }
      sseClients.clear();
      bridgeListeners.clear();
      if (globalThis[RELAY_BRIDGE_KEY] === bridgeApi) {
        delete globalThis[RELAY_BRIDGE_KEY];
      }
      for (const t of evalTimers.values()) clearTimeout(t);
      evalTimers.clear();
      for (const t of countdownTimers.values()) clearTimeout(t);
      countdownTimers.clear();
      activeRelays.clear();
      metricsCache.clear();
      seedingPromises.clear();
      try { unregisterRoute?.(); } catch {}
      await Promise.allSettled([...inFlight, ...activeCommands]);
    };
  }, 'work-relay lifecycle');

  // Register global /handover & /lean slash commands non-blockingly
  const registerCommandsOn = (targetCtx) => {
    try {
      const cmdSvc = targetCtx?.commands || targetCtx?.get?.('commands');
      if (!cmdSvc || typeof cmdSvc.register !== 'function') {
        commandsError = 'commands service unavailable on targetCtx';
        return;
      }
      cmdSvc.register({
        definitionId: '@local/dsh-work-lean-preset/handover',
        name: 'handover',
        description: '满血换班：提炼交接单、开启接力新会话并归档当前会话',
        input: { hint: '[lean|ptc|standard] [continue|standby]' },
        handler: handoverCommandHandler,
      });
      commandsRegistered = true;

      cmdSvc.register({
        definitionId: '@local/dsh-work-lean-preset/lean',
        name: 'lean',
        description: '轻量 PTC 诊断与多插件体检（status / doctor / tools / clean）',
        input: { hint: '[status|doctor|tools|clean]' },
        handler: leanCommandHandler,
      });
      leanCommandRegistered = true;
      commandsError = null;
      logInfo('Registered global /handover and /lean slash commands');
    } catch (err) {
      commandsError = err?.stack || err?.message || String(err);
      logWarn('Failed to register slash commands:', err?.message || err);
    }
  };

  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['commands'], (cmdCtx) => {
        registerCommandsOn(cmdCtx);
      });
    } else if (ctx.commands) {
      registerCommandsOn(ctx);
    }
  } catch (err) {
    commandsError = err?.stack || err?.message || String(err);
  }
}
