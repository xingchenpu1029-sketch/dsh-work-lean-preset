import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RELAY_CONFIG,
  analyzeSessionEvents,
  applySessionEventToMetrics,
  createSessionMetricsState,
  evaluateFatigue,
  isEligibleSession,
  matchesWorkspaceScope,
  metricsToEligibilityAnalysis,
  nextRelayTitle,
  normalizeFsPath,
  seedSessionMetricsFromEvents,
} from '../relay-core.mjs';

test('cross-platform path normalization and portable workspace scoping', () => {
  assert.equal(normalizeFsPath('C:\\Users\\Alice\\Work\\', 'win32'), 'c:\\users\\alice\\work');
  assert.equal(normalizeFsPath('/home/alice/project/', 'linux'), '/home/alice/project');

  // scope=default uses auto-resolved default workspace without hardcoded paths
  const cfgDefault = { ...DEFAULT_RELAY_CONFIG, workspaceScope: 'default', workspacePath: '' };
  assert.equal(
    matchesWorkspaceScope('/home/alice/default-workspace', cfgDefault, '/home/alice/default-workspace').matched,
    true,
  );
  assert.equal(
    matchesWorkspaceScope('/home/alice/other-repo', cfgDefault, '/home/alice/default-workspace').matched,
    false,
  );

  // scope=all allows any workspace while keeping preset safety rails intact
  const cfgAll = { ...DEFAULT_RELAY_CONFIG, workspaceScope: 'all' };
  assert.equal(matchesWorkspaceScope('/anywhere/repo', cfgAll, '').matched, true);

  // scope=list matches explicit workspacePaths
  const cfgList = { ...DEFAULT_RELAY_CONFIG, workspaceScope: 'list', workspacePaths: ['/a/ws1', '/b/ws2'] };
  assert.equal(matchesWorkspaceScope('/b/ws2/', cfgList, '').matched, true);
  assert.equal(matchesWorkspaceScope('/c/ws3', cfgList, '').matched, false);
});

test('O(1) incremental metrics tracking matches full log analysis and computes KV cache hit rate', () => {
  const header = { id: 'sess-1', cwd: '/ws/default', origin: 'ordinary', agentPreset: 'work-ptc' };
  const events = [
    { type: 'session/title', data: { title: '优化冷启动' } },
    { type: 'user/message', data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: '帮我查一下' }] } } },
    {
      type: 'assistant/message',
      data: {
        message: { source: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, content: [{ type: 'text', text: '好的' }] },
        usage: { inputTokens: 10000, cacheReadTokens: 90000, cacheWriteTokens: 0, outputTokens: 1000 },
      },
    },
    { type: 'turn/end', data: { reason: { kind: 'done' } } },
    {
      type: 'assistant/message',
      data: {
        message: { source: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, content: [{ type: 'text', text: '继续' }] },
        usage: { inputTokens: 5000, cacheReadTokens: 185000, cacheWriteTokens: 0, outputTokens: 1500 },
      },
    },
    { type: 'turn/end', data: { reason: { kind: 'done' } } },
  ];

  const inc = createSessionMetricsState(header);
  for (const ev of events) applySessionEventToMetrics(inc, ev);

  const seeded = seedSessionMetricsFromEvents(header, events);
  const full = analyzeSessionEvents(header, events);

  assert.equal(inc.title, '优化冷启动');
  assert.equal(inc.turnCount, full.turnCount);
  assert.equal(inc.latestContextTokens, full.latestContextTokens);
  assert.equal(inc.latestContextTokens, 191500);
  assert.equal(seeded.peakContextTokens, 191500);
  // (90k + 185k) / (100k + 190k) = 275 / 290 ≈ 0.948
  assert.ok(inc.cacheHitRate > 0.94 && inc.cacheHitRate < 0.96);

  const elig = isEligibleSession(header, metricsToEligibilityAnalysis(inc), DEFAULT_RELAY_CONFIG, '/ws/default');
  assert.equal(elig.eligible, true);

  const lowFatigue = evaluateFatigue(metricsToEligibilityAnalysis(inc), null, DEFAULT_RELAY_CONFIG);
  assert.equal(lowFatigue.shouldRelay, false);

  const highFatigue = evaluateFatigue({ ...metricsToEligibilityAnalysis(inc), latestContextTokens: 625000 }, null, DEFAULT_RELAY_CONFIG);
  assert.equal(highFatigue.shouldRelay, true);
});

test('preset safety exclusions block bot/chat presets even under scope=all', () => {
  const header = { id: 'bot-1', cwd: '/ws/default', origin: 'ordinary', agentPreset: 'qq-chat-v2' };
  const analysis = { origin: 'ordinary', cwd: '/ws/default', preset: 'qq-chat-v2', hasMeaningfulWork: true };
  const res = isEligibleSession(header, analysis, { ...DEFAULT_RELAY_CONFIG, workspaceScope: 'all' }, '/ws/default');
  assert.equal(res.eligible, false);
  assert.match(res.reason, /denied preset/);
});

test('relay title numbering increments cleanly with compact #N suffix', () => {
  assert.equal(nextRelayTitle(''), '干活会话 #2');
  assert.equal(nextRelayTitle('架构排查'), '架构排查 #2');
  assert.equal(nextRelayTitle('架构排查 #2'), '架构排查 #3');
  assert.equal(nextRelayTitle('架构排查 · 接力#2'), '架构排查 #3');
  assert.equal(nextRelayTitle('work (relay #4)'), 'work #5');
});
