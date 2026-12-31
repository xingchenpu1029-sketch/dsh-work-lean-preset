import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  cleanOrphanProjCache,
  formatLeanReport,
  inspectHostTools,
  scanInstalledPlugins,
  scanSessionStorage,
} from '../diagnostics.mjs';

test('scans sessions, detects orphan projcache safely, respects live sessions & dry-run', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-lean-diag-'));
  try {
    // Create 1 valid session log + 3 projcache files (1 valid, 1 live-only orphan, 1 true orphan)
    const sessDir = path.join(tmp, 'sessions', 'proj-a', 'session-valid');
    const projDir = path.join(tmp, 'storages', 'session_projcache', 'sessions');
    await fs.mkdir(sessDir, { recursive: true });
    await fs.mkdir(projDir, { recursive: true });

    await fs.writeFile(path.join(sessDir, 'v5.jsonl.zstd'), Buffer.alloc(1024, 1));
    await fs.writeFile(path.join(projDir, 'session-valid.json'), '{"ok":true}');
    await fs.writeFile(path.join(projDir, 'session-live-only.json'), '{"ok":true}');
    await fs.writeFile(path.join(projDir, 'session-orphan.json'), '{"stale":true,"pad":"' + 'x'.repeat(2048) + '"}');

    const scan = await scanSessionStorage(tmp);
    assert.equal(scan.sessionCount, 1);
    assert.equal(scan.projCacheCount, 3);
    assert.equal(scan.orphanCount, 2);

    // Dry-run must NOT delete any file, and must protect live-only session
    const dry = await cleanOrphanProjCache({
      dshHome: tmp,
      liveSessionIds: new Set(['session-live-only']),
      dryRun: true,
    });
    assert.equal(dry.ok, true);
    assert.equal(dry.orphanCount, 1);
    assert.equal(dry.removedCount, 1);
    await assert.doesNotReject(() => fs.stat(path.join(projDir, 'session-orphan.json')));

    // Real clean removes ONLY session-orphan.json
    const real = await cleanOrphanProjCache({
      dshHome: tmp,
      liveSessionIds: new Set(['session-live-only']),
      dryRun: false,
    });
    assert.equal(real.ok, true);
    assert.equal(real.removedCount, 1);
    await assert.rejects(() => fs.stat(path.join(projDir, 'session-orphan.json')));
    await assert.doesNotReject(() => fs.stat(path.join(projDir, 'session-valid.json')));
    await assert.doesNotReject(() => fs.stat(path.join(projDir, 'session-live-only.json')));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('cleanOrphanProjCache aborts safely when sessions directory is empty', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-lean-safe-'));
  try {
    const projDir = path.join(tmp, 'storages', 'session_projcache', 'sessions');
    await fs.mkdir(projDir, { recursive: true });
    await fs.writeFile(path.join(projDir, 'session-keep.json'), '{"ok":true}');

    const res = await cleanOrphanProjCache({ dshHome: tmp, dryRun: false });
    assert.equal(res.ok, false);
    assert.match(res.reason, /safety-abort/);
    await assert.doesNotReject(() => fs.stat(path.join(projDir, 'session-keep.json')));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('scans installed plugins and formats concise /lean reports', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-lean-plug-'));
  try {
    const prof = path.join(tmp, 'profiles', 'desktop');
    const p1 = path.join(prof, 'node_modules', 'heavy-plugin');
    await fs.mkdir(p1, { recursive: true });
    await fs.writeFile(path.join(prof, 'package.json'), JSON.stringify({
      dependencies: { 'heavy-plugin': '1.0.0' },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'heavy-plugin'] } },
    }));
    await fs.writeFile(path.join(p1, 'package.json'), JSON.stringify({
      name: 'heavy-plugin',
      version: '1.0.0',
      exports: { './client': './client.js' },
      dsh: { client: { platform: 'web', immediately: true } },
    }));
    await fs.writeFile(path.join(p1, 'client.js'), 'x'.repeat(10240));

    const plugins = await scanInstalledPlugins(tmp, 'desktop');
    assert.equal(plugins.available, true);
    assert.equal(plugins.totalBundles, 2);
    assert.equal(plugins.immediatelyClientCount, 1);
    assert.equal(plugins.heaviestClients[0].name, 'heavy-plugin');

    const hostTools = inspectHostTools({
      getAll: () => [{ name: 'read_file' }, { name: 'mcp__foo__bar' }, { name: 'mcp__foo__baz' }],
    });
    assert.equal(hostTools.totalHostTools, 3);
    assert.equal(hostTools.namespaces[0].namespace, 'mcp:foo');

    const report = formatLeanReport({
      section: 'doctor',
      version: '3.0.0',
      hostTools,
      plugins,
      storage: { sessionCount: 10, sessionTotalMB: 5, projCacheCount: 12, projCacheMB: 1.2, orphanCount: 2, orphanMB: 0.2 },
      processInfo: { rssMB: 200, heapUsedMB: 90, heapTotalMB: 140, uptimeMin: 5 },
    });
    assert.match(report, /heavy-plugin/);
    assert.match(report, /\/lean clean/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('default cordis.patch.yml never patches core storage rows (hot-install safety)', async () => {
  const patchText = await fs.readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(patchText, /^\s*-\s*id:\s*session-persistence-jsonl\b/m);
  assert.doesNotMatch(patchText, /^\s*-\s*id:\s*workspace\b/m);
  assert.doesNotMatch(patchText, /^\s*-\s*id:\s*session-projection-cache\b/m);
});
