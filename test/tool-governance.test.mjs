import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CORE_PROTECTED_TOOLS,
  classifyToolNamespace,
  estimateToolSchemaTokens,
  evaluateToolCatalog,
  normalizeGovernanceConfig,
} from '../tool-governance.mjs';
import { apply as applyGuard, GUARD_STATS_BRIDGE_KEY, shouldDenyTool } from '../guard.mjs';

test('classifies core, mcp, prefix, and standalone namespaces deterministically', () => {
  assert.equal(classifyToolNamespace('read_file'), 'core');
  assert.equal(classifyToolNamespace('run_code'), 'core');
  assert.equal(classifyToolNamespace('mcp__github__search_code'), 'mcp:github');
  assert.equal(classifyToolNamespace('mcp__yulou__yulou_huishu_open'), 'mcp:yulou');
  assert.equal(classifyToolNamespace('github_get_issue'), 'prefix:github');
  assert.equal(classifyToolNamespace('studio_generate_image'), 'prefix:studio');
  assert.equal(classifyToolNamespace('mystery'), 'standalone');
});

test('balanced default rules keep core + read-only GitHub + AgentSoul recall + huishu while hiding bloat', () => {
  const catalog = [
    'run_code', 'read_file', 'edit_file', 'pwsh', 'subagent', 'web_search',
    'github_get_issue', 'github_search_code', 'github_list_forks', 'github_list_starred',
    'mcp__agent-soul__soul_recall', 'mcp__agent-soul__swarm_create',
    'mcp__yulou__yulou_huishu_search', 'mcp__yulou__yulou_bili_like',
    'mcp__snowluma__qq_send_message', 'mcp__windows__click',
    'windows_desktop', 'studio_generate_image', 'cv_recall', 'sidebar_open',
    'custom_plugin_read',
  ];

  const res = evaluateToolCatalog(catalog, { mode: 'balanced' });
  const kept = new Set(res.kept);
  const denied = new Set(res.denied);

  for (const ok of [
    'run_code', 'read_file', 'edit_file', 'pwsh', 'subagent', 'web_search',
    'github_get_issue', 'github_search_code',
    'mcp__agent-soul__soul_recall',
    'mcp__yulou__yulou_huishu_search',
    'custom_plugin_read',
  ]) {
    assert.ok(kept.has(ok), `expected kept: ${ok}`);
  }

  for (const blocked of [
    'github_list_forks', 'github_list_starred',
    'mcp__agent-soul__swarm_create',
    'mcp__yulou__yulou_bili_like',
    'mcp__snowluma__qq_send_message',
    'mcp__windows__click',
    'windows_desktop', 'studio_generate_image', 'cv_recall', 'sidebar_open',
  ]) {
    assert.ok(denied.has(blocked), `expected denied: ${blocked}`);
  }
});

test('per-namespace cap prevents unknown 60-tool MCP server from flooding work-ptc SDK', () => {
  const giantTools = [];
  for (let i = 0; i < 60; i++) {
    giantTools.push(i < 10 ? `mcp__megacorp__get_item_${i}` : `mcp__megacorp__mutate_thing_${i}`);
  }
  const catalog = ['run_code', 'read_file', ...giantTools];
  const res = evaluateToolCatalog(catalog, { mode: 'balanced', maxToolsPerNamespace: 12, maxExtraToolsTotal: 64 });

  const keptMega = res.kept.filter(n => n.startsWith('mcp__megacorp__'));
  assert.equal(keptMega.length, 12);
  // Read/get tools must be prioritized ahead of mutate tools
  assert.equal(keptMega.filter(n => n.includes('get_item')).length, 10);
  assert.equal(res.denied.filter(n => n.startsWith('mcp__megacorp__')).length, 48);
});

test('strict mode keeps only core tools and explicit allowPatterns', () => {
  const catalog = ['read_file', 'pwsh', 'custom_a', 'custom_b', 'mcp__extra__ping'];
  const res = evaluateToolCatalog(catalog, {
    mode: 'strict',
    useDefaultRules: false,
    allowPatterns: ['custom_a'],
  });
  assert.deepEqual(res.kept, ['custom_a', 'pwsh', 'read_file']);
  assert.deepEqual(res.denied, ['custom_b', 'mcp__extra__ping']);
});

test('guard intercepts dynamic tools/change reconnect churn and publishes live stats', () => {
  let activeNames = ['read_file', 'pwsh', 'mcp__windows__click', 'studio_prompt'];
  const restrictions = [];
  let guardFn = null;
  let changeHandler = null;
  let disposeFn = null;

  const mockCtx = {
    tools: {
      names: () => ({ restrictable: activeNames }),
      getAll: () => activeNames.map(n => ({ name: n, description: `tool ${n}`, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } })),
      restrict: (filter) => restrictions.push(filter),
      guard: (fn) => { guardFn = fn; },
    },
    on: (ev, fn) => { if (ev === 'tools/change') changeHandler = fn; },
    effect: (fn) => { disposeFn = fn(); },
  };

  applyGuard(mockCtx, { mode: 'balanced' });
  assert.equal(restrictions.length, 1);
  assert.deepEqual(restrictions[0].deny.sort(), ['mcp__windows__click', 'studio_prompt']);

  // Simulate flapping MCP server registering late tools mid-session
  activeNames = [...activeNames, 'mcp__windows__type', 'mcp__windows__snapshot'];
  changeHandler();
  assert.equal(restrictions.length, 2);
  assert.deepEqual(restrictions[1].deny.sort(), ['mcp__windows__snapshot', 'mcp__windows__type']);

  // Runtime guard blocks denied calls & allows core tools
  assert.equal(guardFn({ name: 'read_file' }), undefined);
  assert.match(guardFn({ name: 'mcp__windows__type' }), /已隐藏非核心工具/);

  // Stats published lazily to shared bridge symbol and cleaned on dispose
  const reg = globalThis[GUARD_STATS_BRIDGE_KEY];
  assert.ok(reg instanceof Map && reg.size >= 1);
  const entry = [...reg.values()].at(-1);
  const latest = typeof entry === 'function' ? entry() : entry;
  assert.equal(latest.keptTools, 2);
  assert.equal(latest.deniedTools, 4);
  assert.equal(latest.churnEventsIntercepted, 2);
  assert.ok(latest.savedEstimatedTokens > 0);

  disposeFn();
  assert.equal(shouldDenyTool('mcp__windows__click'), true);
  assert.equal(shouldDenyTool('run_code'), false);
  assert.ok(CORE_PROTECTED_TOOLS.has('read_file'));
  assert.ok(estimateToolSchemaTokens(['a', 'b']) > 200);
  assert.equal(normalizeGovernanceConfig({ mode: 'invalid' }).mode, 'balanced');
});

test('guard prevents infinite recursion when ctx.tools.restrict() synchronously emits tools/change', () => {
  const activeNames = ['read_file', 'mcp__windows__click', 'studio_prompt'];
  let restrictCalls = 0;
  let changeHandler = null;
  let disposeFn = null;

  const mockCtx = {
    tools: {
      names: () => ({ restrictable: activeNames }),
      getAll: () => activeNames.map(n => ({ name: n })),
      restrict: () => {
        restrictCalls += 1;
        if (restrictCalls > 10) throw new Error('re-entrancy loop detected!');
        // Simulate real DSH ToolsService synchronously emitting tools/change inside restrict()
        changeHandler?.();
      },
      guard: () => {},
    },
    on: (ev, fn) => { if (ev === 'tools/change') changeHandler = fn; },
    effect: (fn) => { disposeFn = fn(); },
  };

  applyGuard(mockCtx, { mode: 'balanced' });
  // Must execute restrict() EXACTLY ONCE, and subsequent identical tools/change is a 0-cost no-op
  changeHandler();
  changeHandler();
  assert.equal(restrictCalls, 1);

  const reg = globalThis[GUARD_STATS_BRIDGE_KEY];
  const latest = ([...reg.values()].at(-1))();
  assert.equal(latest.churnEventsIntercepted, 0);
  disposeFn();
});
