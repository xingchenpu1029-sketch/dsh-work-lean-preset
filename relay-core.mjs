/**
 * Pure, deterministic core logic for @local/dsh-work-lean-preset Session Relay
 * & O(1) Incremental Session Metrics Tracking.
 *
 * Zero DSH runtime dependencies, cross-platform (Windows / macOS / Linux),
 * zero hardcoded personal paths, and exhaustively unit-testable.
 */
import path from 'node:path';

export const DEFAULT_RELAY_CONFIG = Object.freeze({
  enabled: true,
  /**
   * Workspace scoping strategy (open-source portable):
   * - 'default': auto-matches DSH's registered default workspace (or explicit workspacePath/workspacePaths if provided)
   * - 'all': matches any workspace (still enforcing ordinary origin + preset allow/deny safety rails)
   * - 'list': matches only explicitly listed `workspacePaths` / `workspacePath`
   */
  workspaceScope: 'default',
  workspacePath: '',
  workspacePaths: Object.freeze([]),
  allowedPresets: Object.freeze(['work-ptc', 'ptc', 'standard']),
  deniedPresets: Object.freeze(['qq-chat-v2', 'bili-whale', 'su-standard-v2', 'chat', 'minimal', 'cordis']),
  contextThresholdTokens: 180_000,
  compactionThresholdCount: 1,
  countdownSeconds: 8,
  snoozeTurns: 3,
  snoozeTokensDelta: 40_000,
  snoozeCompactionsDelta: 1,
  maxTranscriptChars: 14_000,
  llmSummaryTimeoutMs: 45_000,
  llmSummaryMaxTokens: 6000,
});

/** Cross-platform canonical filesystem path comparison (case-insensitive on Windows). */
export function normalizeFsPath(input, platform = process.platform) {
  if (typeof input !== 'string' || !input.trim()) return '';
  const trimmed = input.trim();
  const isWinStyle = platform === 'win32' || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\');
  let resolved = trimmed;
  try {
    resolved = isWinStyle ? path.win32.resolve(trimmed) : path.posix.resolve(trimmed);
  } catch {
    // keep trimmed string
  }
  const stripped = resolved.replace(/[\\/]+$/, '');
  return isWinStyle ? stripped.toLowerCase() : stripped;
}

/** Backwards-compatible alias for tests and existing callers. */
export function normalizeWinPath(input) {
  return normalizeFsPath(input, 'win32');
}

/** Check whether a session cwd satisfies the configured portable workspace scope. */
export function matchesWorkspaceScope(sessionCwd, config = DEFAULT_RELAY_CONFIG, resolvedDefaultWorkspace = '') {
  const scope = config?.workspaceScope || 'default';
  const normSession = normalizeFsPath(sessionCwd);
  if (!normSession) return { matched: false, reason: 'missing session cwd' };

  if (scope === 'all') {
    return { matched: true, reason: 'scope:all' };
  }

  const configuredPaths = [];
  if (typeof config?.workspacePath === 'string' && config.workspacePath.trim()) {
    configuredPaths.push(config.workspacePath.trim());
  }
  if (Array.isArray(config?.workspacePaths)) {
    for (const p of config.workspacePaths) {
      if (typeof p === 'string' && p.trim()) configuredPaths.push(p.trim());
    }
  }

  if (scope === 'list') {
    const allowed = configuredPaths.map(p => normalizeFsPath(p)).filter(Boolean);
    if (allowed.length === 0) return { matched: false, reason: 'empty workspacePaths list' };
    return allowed.includes(normSession)
      ? { matched: true, reason: 'scope:list' }
      : { matched: false, reason: `outside configured workspaces (${normSession})` };
  }

  // Default scope: explicit configured paths take precedence, otherwise match auto-detected default workspace
  const targets = configuredPaths.length > 0
    ? configuredPaths.map(p => normalizeFsPath(p)).filter(Boolean)
    : (resolvedDefaultWorkspace ? [normalizeFsPath(resolvedDefaultWorkspace)] : []);

  if (targets.length === 0) {
    return { matched: false, reason: 'default workspace not resolved' };
  }
  return targets.includes(normSession)
    ? { matched: true, reason: 'scope:default' }
    : { matched: false, reason: `outside default workspace (${normSession})` };
}

export function computeUsageContextTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const uncached = Number(usage.inputTokens) || 0;
  const cacheRead = Number(usage.cacheReadTokens) || 0;
  const cacheWrite = Number(usage.cacheWriteTokens) || 0;
  const output = Number(usage.outputTokens) || 0;
  return uncached + cacheRead + cacheWrite + output;
}

export function extractTextBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim());
    }
  }
  return parts.join('\n').trim();
}

export function nextRelayTitle(oldTitle) {
  const raw = typeof oldTitle === 'string' ? oldTitle.trim() : '';
  if (!raw) return '干活会话 #2';

  // Match compact trailing " #2" as well as legacy " · 接力#2", "（接力#2）", "(relay #2)"
  const suffixRe = /^(.*?)(?:\s*[·•\-—]?\s*(?:(?:接力|relay)\s*)?#\s*(\d+)|\s*[·•\-—]\s*(?:接力|relay)\s*(\d+)|\s*[（(]\s*(?:接力|relay)\s*#?\s*(\d+)\s*[）)])\s*$/i;
  const m = raw.match(suffixRe);
  if (m) {
    const base = (m[1] || '').trim() || '干活会话';
    const currentNum = Number(m[2] || m[3] || m[4] || 1);
    const nextNum = Number.isFinite(currentNum) && currentNum >= 1 ? currentNum + 1 : 2;
    return `${base} #${nextNum}`;
  }

  return `${raw} #2`;
}

export function normalizeTargetModelSelection(selection) {
  if (!selection || !selection.provider || !selection.model) return null;
  const out = {
    provider: String(selection.provider),
    model: String(selection.model),
  };
  if (selection.reasoningEffort) {
    if (out.provider === 'opencode-go' && String(selection.reasoningEffort) === 'max') {
      out.reasoningEffort = 'high';
    } else {
      out.reasoningEffort = String(selection.reasoningEffort);
    }
  }
  return out;
}

function isHumanUserMessage(event) {
  const src = event?.data?.message?.source;
  if (!src || typeof src !== 'object') return true;
  if (src.kind === 'user' || src.kind === 'retry') return true;
  return false;
}

/**
 * Create an O(1)-updatable incremental session metrics state from a session header.
 * Eliminates repeated full-log `readEvents()` scans on status checks and UI renders.
 */
export function createSessionMetricsState(header) {
  return {
    sessionId: header?.id || '',
    origin: header?.origin ?? 'ordinary',
    headerCwd: typeof header?.cwd === 'string' ? header.cwd : '',
    cwd: typeof header?.cwd === 'string' ? header.cwd : '',
    preset: typeof header?.agentPreset === 'string' ? header.agentPreset : null,
    explicitTitle: '',
    firstUserText: '',
    title: '干活会话',
    modelSelection: null,
    latestContextTokens: 0,
    peakContextTokens: 0,
    compactionCount: 0,
    turnCount: 0,
    lastTurnEndReason: null,
    unfinishedTodoCount: 0,
    hasActiveGoal: false,
    hasUserOrAssistantTurn: false,
    // KV prompt cache telemetry across assistant calls
    totalPromptInputTokens: 0,
    totalCacheReadTokens: 0,
    cacheHitRate: null,
    eventCount: 0,
    updatedAt: Date.now(),
  };
}

/**
 * Apply a single DSH session event to a `SessionMetricsState` in O(1) time.
 * Returns `true` if any user-visible health/relay metric changed.
 */
export function applySessionEventToMetrics(state, ev) {
  if (!state || !ev || typeof ev !== 'object') return false;
  state.eventCount += 1;
  state.updatedAt = Date.now();
  const type = ev.type;
  const data = ev.data;

  if (type === 'agent-preset/selected' && typeof data?.agentPreset === 'string') {
    state.preset = data.agentPreset;
    return true;
  }
  if (type === 'session/title' && typeof data?.title === 'string' && data.title.trim()) {
    state.explicitTitle = data.title.trim();
    state.title = state.explicitTitle;
    return true;
  }
  if (type === 'working-directory/change' && typeof data?.cwd === 'string' && data.cwd.trim()) {
    state.cwd = data.cwd.trim();
    return true;
  }
  if (type === 'model/selection' && data?.provider && data?.model) {
    state.modelSelection = {
      provider: data.provider,
      model: data.model,
      ...(data.reasoningEffort ? { reasoningEffort: data.reasoningEffort } : {}),
    };
    return false;
  }
  if (type === 'compaction/summary') {
    state.compactionCount += 1;
    return true;
  }
  if (type === 'todo/write' && Array.isArray(data?.todos)) {
    state.unfinishedTodoCount = data.todos.filter(
      t => t && (t.status === 'pending' || t.status === 'in_progress'),
    ).length;
    return false;
  }
  if (type === 'goal/change') {
    const status = data?.status ?? data?.goal?.status;
    if (status === 'active' || status === 'running' || status === 'in_progress') {
      state.hasActiveGoal = true;
    } else if (status === 'completed' || status === 'cancelled' || status === 'stopped' || status === 'failed') {
      state.hasActiveGoal = false;
    }
    return false;
  }
  if (type === 'turn/end') {
    state.turnCount += 1;
    state.lastTurnEndReason = data?.reason ?? null;
    return true;
  }
  if (type === 'user/message') {
    if (isHumanUserMessage(ev)) {
      const txt = extractTextBlocks(data?.message?.content);
      if (txt) {
        state.hasUserOrAssistantTurn = true;
        if (!state.firstUserText) {
          state.firstUserText = txt;
          if (!state.explicitTitle) {
            state.title = txt.replace(/\s+/g, ' ').slice(0, 28) || '干活会话';
          }
        }
      }
    }
    return false;
  }
  if (type === 'assistant/message') {
    const msg = data?.message;
    const src = msg?.source;
    if (src?.provider && src?.model) {
      state.modelSelection = {
        provider: src.provider,
        model: src.model,
        ...(src.reasoningEffort ? { reasoningEffort: src.reasoningEffort } : {}),
      };
    }
    state.hasUserOrAssistantTurn = true;
    const usage = data?.usage;
    const usageTok = computeUsageContextTokens(usage);
    if (usageTok > 0) {
      state.latestContextTokens = usageTok;
      if (usageTok > state.peakContextTokens) state.peakContextTokens = usageTok;
    }
    if (usage && typeof usage === 'object') {
      const uncached = Number(usage.inputTokens) || 0;
      const cacheRead = Number(usage.cacheReadTokens) || 0;
      const cacheWrite = Number(usage.cacheWriteTokens) || 0;
      const totalIn = uncached + cacheRead + cacheWrite;
      if (totalIn > 0) {
        state.totalPromptInputTokens += totalIn;
        state.totalCacheReadTokens += cacheRead;
        state.cacheHitRate = state.totalPromptInputTokens > 0
          ? state.totalCacheReadTokens / state.totalPromptInputTokens
          : null;
      }
    }
    return true;
  }
  return false;
}

/** Build an incremental metrics state from a full event array (done at most ONCE per session). */
export function seedSessionMetricsFromEvents(header, events) {
  const state = createSessionMetricsState(header);
  const list = Array.isArray(events) ? events : [];
  for (let i = 0; i < list.length; i++) {
    applySessionEventToMetrics(state, list[i]);
  }
  return state;
}

/** Convert lightweight incremental metrics state into the analysis shape expected by eligibility & fatigue evaluators. */
export function metricsToEligibilityAnalysis(state) {
  if (!state) return null;
  return {
    origin: state.origin,
    cwd: state.cwd,
    headerCwd: state.headerCwd,
    preset: state.preset,
    title: state.title,
    explicitTitle: state.explicitTitle,
    modelSelection: state.modelSelection,
    latestContextTokens: state.latestContextTokens,
    peakContextTokens: state.peakContextTokens,
    compactionCount: state.compactionCount,
    turnCount: state.turnCount,
    lastTurnEndReason: state.lastTurnEndReason,
    hasUnfinishedTodos: state.unfinishedTodoCount > 0,
    activeGoal: state.hasActiveGoal ? { status: 'active' } : null,
    hasMeaningfulWork: state.turnCount >= 1 && (state.hasUserOrAssistantTurn || state.compactionCount >= 1),
    cacheHitRate: state.cacheHitRate,
  };
}

function collectTouchedPathsFromToolCall(block, touchedSet) {
  if (!block || typeof block !== 'object') return;
  const rawArgs = block.input ?? block.arguments ?? block.args;
  let obj = rawArgs;
  if (typeof rawArgs === 'string') {
    try { obj = JSON.parse(rawArgs); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object') return;

  const candidates = [obj.path, obj.file_path, obj.filePath, obj.targetPath, obj.cwd];
  if (Array.isArray(obj.edits)) {
    for (const e of obj.edits) {
      if (e && typeof e.path === 'string') candidates.push(e.path);
    }
  }
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0 && c.length <= 260) {
      touchedSet.add(c.trim());
    }
  }
}

function summarizeAssistantBlocks(content, touchedSet) {
  if (!Array.isArray(content)) {
    return typeof content === 'string' ? content.trim() : '';
  }
  const texts = [];
  const tools = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      texts.push(block.text.trim());
    } else if (block.type === 'tool-call' || block.type === 'tool_use' || block.type === 'toolCall') {
      const tName = block.name || block.toolName || 'tool';
      tools.push(String(tName));
      collectTouchedPathsFromToolCall(block, touchedSet);
    }
  }
  let out = texts.join('\n').trim();
  if (tools.length > 0) {
    const uniqueTools = [...new Set(tools)].slice(0, 8).join(', ');
    out = out ? `${out}\n[调用工具: ${uniqueTools}]` : `[调用工具: ${uniqueTools}]`;
  }
  return out;
}

/**
 * Full transcript & touched-file extraction (used ONLY when actually building a handoff brief).
 */
export function analyzeSessionEvents(header, events, config = DEFAULT_RELAY_CONFIG) {
  const list = Array.isArray(events) ? events : [];
  const metrics = createSessionMetricsState(header);

  let lastCompactionIdx = -1;
  let latestCompactionSummary = '';
  let todos = [];
  let activeGoal = null;
  let lastAssistantText = '';
  const touchedSet = new Set();

  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (!ev || typeof ev !== 'object') continue;
    applySessionEventToMetrics(metrics, ev);

    const type = ev.type;
    const data = ev.data;
    if (type === 'compaction/summary') {
      lastCompactionIdx = i;
      const summaryText = extractTextBlocks(data?.summary);
      if (summaryText) latestCompactionSummary = summaryText;
    } else if (type === 'todo/write' && Array.isArray(data?.todos)) {
      todos = data.todos
        .filter(t => t && typeof t.content === 'string')
        .map(t => ({ content: t.content.trim(), status: t.status || 'pending' }));
    } else if (type === 'goal/change') {
      const status = data?.status ?? data?.goal?.status;
      const objective = data?.objective ?? data?.goal?.objective ?? '';
      if (status === 'active' || status === 'running' || status === 'in_progress') {
        activeGoal = { status, objective: String(objective || '') };
      } else if (status === 'completed' || status === 'cancelled' || status === 'stopped' || status === 'failed') {
        activeGoal = null;
      }
    } else if (type === 'assistant/message') {
      const msg = data?.message;
      const textOnly = extractTextBlocks(msg?.content);
      if (textOnly) lastAssistantText = textOnly;
      if (Array.isArray(msg?.content)) {
        for (const blk of msg.content) {
          if (blk && (blk.type === 'tool-call' || blk.type === 'tool_use' || blk.type === 'toolCall')) {
            collectTouchedPathsFromToolCall(blk, touchedSet);
          }
        }
      }
    }
  }

  const startIdx = lastCompactionIdx >= 0 ? lastCompactionIdx + 1 : 0;
  const rawTurns = [];
  for (let i = startIdx; i < list.length; i++) {
    const ev = list[i];
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'user/message') {
      if (!isHumanUserMessage(ev)) continue;
      const txt = extractTextBlocks(ev.data?.message?.content);
      if (txt) rawTurns.push({ role: 'user', text: txt.slice(0, 1800) });
    } else if (ev.type === 'assistant/message') {
      const txt = summarizeAssistantBlocks(ev.data?.message?.content, touchedSet);
      if (txt) rawTurns.push({ role: 'assistant', text: txt.slice(0, 2200) });
    }
  }

  const maxChars = config.maxTranscriptChars || DEFAULT_RELAY_CONFIG.maxTranscriptChars;
  const selectedTurns = [];
  let charBudget = maxChars;
  for (let i = rawTurns.length - 1; i >= 0; i--) {
    const entry = rawTurns[i];
    const cost = entry.text.length + 24;
    if (selectedTurns.length > 0 && charBudget - cost < 0) break;
    selectedTurns.push(entry);
    charBudget -= cost;
  }
  selectedTurns.reverse();

  const unfinishedTodos = todos.filter(t => t.status === 'pending' || t.status === 'in_progress');
  const hasMeaningfulWork = metrics.turnCount >= 1 && (rawTurns.length >= 1 || metrics.compactionCount >= 1);

  return {
    origin: metrics.origin,
    cwd: metrics.cwd,
    headerCwd: metrics.headerCwd,
    preset: metrics.preset,
    title: metrics.title,
    explicitTitle: metrics.explicitTitle,
    modelSelection: metrics.modelSelection,
    latestContextTokens: metrics.latestContextTokens,
    peakContextTokens: metrics.peakContextTokens,
    compactionCount: metrics.compactionCount,
    latestCompactionSummary,
    turnCount: metrics.turnCount,
    lastTurnEndReason: metrics.lastTurnEndReason,
    todos,
    unfinishedTodos,
    hasUnfinishedTodos: unfinishedTodos.length > 0,
    activeGoal,
    touchedFiles: [...touchedSet].slice(0, 30),
    recentTurns: selectedTurns,
    lastAssistantText,
    hasMeaningfulWork,
    cacheHitRate: metrics.cacheHitRate,
  };
}

export function isEligibleSession(header, analysis, config = DEFAULT_RELAY_CONFIG, resolvedDefaultWorkspace = '') {
  if (!config.enabled) return { eligible: false, reason: 'disabled' };
  const origin = analysis?.origin ?? header?.origin ?? 'ordinary';
  if (origin !== 'ordinary') {
    return { eligible: false, reason: `non-ordinary origin (${origin})` };
  }

  const wsCheck = matchesWorkspaceScope(header?.cwd || analysis?.cwd || '', config, resolvedDefaultWorkspace);
  if (!wsCheck.matched) {
    return { eligible: false, reason: wsCheck.reason };
  }

  const preset = analysis?.preset ?? header?.agentPreset ?? null;
  if (!preset) {
    return { eligible: false, reason: 'no recorded preset' };
  }
  if (Array.isArray(config.deniedPresets) && config.deniedPresets.includes(preset)) {
    return { eligible: false, reason: `denied preset (${preset})` };
  }
  if (Array.isArray(config.allowedPresets) && !config.allowedPresets.includes(preset)) {
    return { eligible: false, reason: `unlisted preset (${preset})` };
  }

  if (!analysis?.hasMeaningfulWork) {
    return { eligible: false, reason: 'no completed turn yet' };
  }

  return { eligible: true, reason: 'ok' };
}

export function evaluateFatigue(analysis, snoozeState = null, config = DEFAULT_RELAY_CONFIG) {
  if (!analysis || !analysis.hasMeaningfulWork) {
    return { shouldRelay: false, reasons: [], snoozed: false };
  }

  const reasons = [];
  if (analysis.compactionCount >= config.compactionThresholdCount) {
    reasons.push(`已压缩 ${analysis.compactionCount} 次（达 ${config.compactionThresholdCount} 次换班线）`);
  }
  if (analysis.latestContextTokens >= config.contextThresholdTokens) {
    const curK = Math.round(analysis.latestContextTokens / 1000);
    const limK = Math.round(config.contextThresholdTokens / 1000);
    reasons.push(`上下文约 ${curK}k tokens（达 ${limK}k 换班线）`);
  }

  if (reasons.length === 0) {
    return { shouldRelay: false, reasons: [], snoozed: false };
  }

  if (snoozeState) {
    const turnPassed = analysis.turnCount >= (snoozeState.turnCount || 0) + config.snoozeTurns;
    const tokPassed = analysis.latestContextTokens >= (snoozeState.latestContextTokens || 0) + config.snoozeTokensDelta;
    const cmpPassed = analysis.compactionCount >= (snoozeState.compactionCount || 0) + config.snoozeCompactionsDelta;
    if (!turnPassed && !tokPassed && !cmpPassed) {
      return { shouldRelay: false, reasons, snoozed: true };
    }
  }

  return { shouldRelay: true, reasons, snoozed: false };
}

export function buildSummarizerMessages(oldSessionId, analysis) {
  const sections = [];
  sections.push(`原会话标题：${analysis.title}`);
  sections.push(`原会话 ID：${oldSessionId}`);
  sections.push(`工作目录：${analysis.cwd || analysis.headerCwd}`);
  sections.push(`已执行轮数：${analysis.turnCount}，上下文：约 ${Math.round((analysis.latestContextTokens || 0) / 1000)}k tokens，压缩次数：${analysis.compactionCount}`);

  if (analysis.activeGoal) {
    sections.push(`\n## 当前未完成目标（Goal）\n${analysis.activeGoal.objective || '(active goal)'}`);
  }

  if (analysis.todos.length > 0) {
    const todoLines = analysis.todos.map(t => `- [${t.status}] ${t.content}`).join('\n');
    sections.push(`\n## 当前 Todo 清单\n${todoLines}`);
  }

  if (analysis.touchedFiles.length > 0) {
    sections.push(`\n## 涉及过的关键路径 / 文件\n${analysis.touchedFiles.map(f => `- ${f}`).join('\n')}`);
  }

  if (analysis.latestCompactionSummary) {
    sections.push(`\n## 已有压缩摘要\n${analysis.latestCompactionSummary.slice(0, 6000)}`);
  }

  if (analysis.recentTurns.length > 0) {
    const lines = analysis.recentTurns.map(t =>
      `### ${t.role === 'user' ? '用户' : '助手'}\n${t.text}`,
    ).join('\n\n');
    sections.push(`\n## 最近对话记录\n${lines}`);
  }

  const systemPrompt = [
    '你是一个严谨的工程任务交接整理器。请把下面这个即将归档的会话提炼成一份高密度、零废话的《满血接力交接单》，供全新满血会话无缝接管。',
    '要求：',
    '1. 第一行必须严格输出以下两行之一（不要加代码块）：',
    '   CONTINUE_MODE: AUTO_CONTINUE   （当且仅当用户交代的多步任务明显还没做完、或存在未完成/进行中的关键步骤需要马上接着做）',
    '   CONTINUE_MODE: STANDBY         （当最近一轮已经答复完毕/阶段交付完成，或需要等用户确认/下达下一步指令）',
    '2. 紧接着用清晰 Markdown 写出 5 个小节：',
    '   - ### 1. 当前总目标与背景',
    '   - ### 2. 已完成事项与关键结论',
    '   - ### 3. 涉及文件、路径与当前状态（写准确绝对路径、命令或端口，绝不编造）',
    '   - ### 4. 关键约束、已踩过的坑与用户偏好',
    '   - ### 5. 未完成的下一步（如无待自动执行事项，写明「当前阶段已完成，待命等用户下一句指令」）',
    '3. 控制在 800–1800 中文字内，保留所有精确文件名、分支名、配置值与决策，删掉寒暄和重复试错过程。',
  ].join('\n');

  return {
    systemPrompt,
    userPrompt: sections.join('\n'),
  };
}

export function parseSummarizerOutput(rawText, analysis) {
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  let detectedMode = null;
  let body = text;

  const firstLineMatch = text.match(/^CONTINUE_MODE:\s*(AUTO_CONTINUE|STANDBY)\s*(?:\r?\n|$)/i);
  if (firstLineMatch) {
    detectedMode = firstLineMatch[1].toUpperCase() === 'AUTO_CONTINUE' ? 'auto_continue' : 'standby';
    body = text.slice(firstLineMatch[0].length).trim();
  }

  let continueMode = detectedMode || 'standby';
  if (analysis?.hasUnfinishedTodos || analysis?.activeGoal) {
    continueMode = 'auto_continue';
  }

  return {
    continueMode,
    briefMarkdown: body,
  };
}

export function buildFallbackBrief(oldSessionId, analysis) {
  const parts = [];
  parts.push('### 1. 当前总目标与背景');
  parts.push(`从上一任会话「${analysis.title}」（ID: \`${oldSessionId}\`）接力，工作目录：\`${analysis.cwd || analysis.headerCwd}\`。`);

  if (analysis.latestCompactionSummary) {
    parts.push('\n### 2. 前期阶段摘要');
    parts.push(analysis.latestCompactionSummary.slice(0, 3500));
  }

  if (analysis.touchedFiles.length > 0) {
    parts.push('\n### 3. 涉及文件与路径');
    parts.push(analysis.touchedFiles.map(f => `- \`${f}\``).join('\n'));
  }

  if (analysis.todos.length > 0) {
    parts.push('\n### 4. 当前 Todo 清单');
    parts.push(analysis.todos.map(t => `- [${t.status}] ${t.content}`).join('\n'));
  }

  if (analysis.recentTurns.length > 0) {
    parts.push('\n### 5. 最近几轮关键交互');
    const tail = analysis.recentTurns.slice(-6);
    for (const t of tail) {
      parts.push(`- **${t.role === 'user' ? '用户' : '助手'}**：${t.text.slice(0, 600)}`);
    }
  }

  const continueMode = (analysis.hasUnfinishedTodos || analysis.activeGoal) ? 'auto_continue' : 'standby';
  return {
    continueMode,
    briefMarkdown: parts.join('\n'),
  };
}

export function composeHandoffPrompt({
  oldSessionId,
  oldTitle,
  newTitle,
  briefMarkdown,
  continueMode,
  handoffFilePath,
  reasons,
}) {
  const reasonLine = Array.isArray(reasons) && reasons.length > 0 ? reasons.join('；') : '手动发起满血换班';
  const modeDirective = continueMode === 'auto_continue'
    ? [
        '**接管指令（自动续跑模式）**：',
        '1. 上述工作仍有明确未完成步骤，请你直接承接既有进度、约定与文件状态，**不要重复向用户确认已经拍板的事情**。',
        '2. 先用 1–2 句话简明报到（说明已从上一任会话满血接力），然后立刻顺着「未完成的下一步」继续推进执行。',
      ].join('\n')
    : [
        '**接管指令（满血待命模式）**：',
        '1. 当前阶段暂无需要立即自动执行的未完步骤。请你完整记住以下交接上下文，**本次回复不要调用任何工具、不要修改任何文件**。',
        '2. 仅用 3–5 行简洁汇报你已接棒成功（概括当前进度、关键文件与随时可继续的事项），然后待命等待用户发下一句指令。',
      ].join('\n');

  return [
    `[满血接力交接 · ${newTitle}]`,
    `你已从上一任会话「${oldTitle}」（Session ID: \`${oldSessionId}\`，触发原因：${reasonLine}；老会话已自动归档）无缝接力接管本工作线。`,
    handoffFilePath ? `完整交接单备份路径：\`${handoffFilePath}\`` : '',
    '',
    modeDirective,
    '',
    '---',
    '',
    briefMarkdown,
  ].filter(Boolean).join('\n');
}
