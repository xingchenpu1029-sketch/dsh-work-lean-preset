/**
 * Zero-boot-overhead on-demand DSH Diagnostics & Safe Orphan Cache Cleaner.
 *
 * Runs ONLY when explicitly invoked via `/lean [status|doctor|tools|clean]` or
 * `GET /work-relay/diagnostics` — adds 0 ms to DSH cold startup.
 *
 * Read-only by default. `cleanOrphanProjCache()` ONLY deletes verified orphan JSON files
 * inside `<dshHome>/storages/session_projcache/sessions/` whose session ID is absent from
 * both live memory AND `<dshHome>/sessions/`. Never touches any active session or plugin data.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { classifyToolNamespace, estimateToolSchemaTokens } from './tool-governance.mjs';

export function resolveDshHome(env = process.env) {
  const custom = env?.DSH_HOME || env?.DEEPSEEK_HARNESS_HOME;
  if (typeof custom === 'string' && custom.trim()) {
    return path.resolve(custom.trim());
  }
  return path.join(os.homedir(), '.dsh');
}

async function safeReaddir(dir) {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

async function safeStat(filePath) {
  try {
    return await fs.stat(filePath);
  } catch {
    return null;
  }
}

async function readJsonSafe(filePath) {
  try {
    const text = await fs.readFile(filePath, 'utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Scan installed DSH profile bundles & client JS footprints to identify cold-start /
 * renderer-boot bottlenecks when many plugins (20–100+) are installed.
 */
export async function scanInstalledPlugins(dshHome = resolveDshHome(), profileName = 'desktop') {
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const pkgPath = path.join(profileDir, 'package.json');
  const pkg = await readJsonSafe(pkgPath);
  if (!pkg) {
    return {
      profileDir,
      available: false,
      totalBundles: 0,
      thirdPartyCount: 0,
      clientBundleCount: 0,
      immediatelyClientCount: 0,
      totalClientBytes: 0,
      heaviestClients: [],
      immediatelyClients: [],
    };
  }

  const bundles = Array.isArray(pkg.dsh?.profile?.bundles)
    ? pkg.dsh.profile.bundles
    : Object.keys(pkg.dependencies || {});
  const deps = Object.keys(pkg.dependencies || {});
  const nmDir = path.join(profileDir, 'node_modules');

  const clientRecords = [];
  let totalClientBytes = 0;

  await Promise.all(deps.map(async (depName) => {
    const dir = path.join(nmDir, depName);
    const depPkg = await readJsonSafe(path.join(dir, 'package.json'));
    if (!depPkg) return;
    const dshClient = depPkg.dsh?.client;
    const expClient = depPkg.exports?.['./client'];
    const relFile = typeof expClient === 'string' ? expClient : expClient?.default;
    if (!dshClient && !relFile) return;

    let sizeBytes = 0;
    if (typeof relFile === 'string') {
      const st = await safeStat(path.join(dir, relFile));
      if (st?.isFile()) sizeBytes = st.size;
    }
    totalClientBytes += sizeBytes;
    clientRecords.push({
      name: depName,
      version: depPkg.version || 'unknown',
      sizeBytes,
      sizeKB: Math.round((sizeBytes / 1024) * 10) / 10,
      immediately: Boolean(dshClient?.immediately),
    });
  }));

  clientRecords.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const immediatelyClients = clientRecords.filter(c => c.immediately);

  return {
    profileDir,
    available: true,
    totalBundles: bundles.length,
    thirdPartyCount: deps.length,
    clientBundleCount: clientRecords.length,
    immediatelyClientCount: immediatelyClients.length,
    totalClientBytes,
    totalClientMB: Math.round((totalClientBytes / (1024 * 1024)) * 100) / 100,
    heaviestClients: clientRecords.slice(0, 8),
    immediatelyClients,
  };
}

/**
 * Scan `<dshHome>/sessions` and `<dshHome>/storages/session_projcache/sessions`
 * to compute exact session storage size and orphan projection-cache bloat.
 */
export async function scanSessionStorage(dshHome = resolveDshHome()) {
  const sessionsRoot = path.join(dshHome, 'sessions');
  const projCacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions');

  const sessionIds = new Set();
  let sessionFileCount = 0;
  let sessionTotalBytes = 0;

  const projectDirs = await safeReaddir(sessionsRoot);
  for (const proj of projectDirs) {
    if (!proj.isDirectory()) continue;
    const projPath = path.join(sessionsRoot, proj.name);
    const sessDirs = await safeReaddir(projPath);
    for (const sdir of sessDirs) {
      if (!sdir.isDirectory()) continue;
      const sdirPath = path.join(projPath, sdir.name);
      const files = await safeReaddir(sdirPath);
      let hasLog = false;
      for (const f of files) {
        if (!f.isFile()) continue;
        if (!f.name.endsWith('.zstd') && !f.name.endsWith('.jsonl')) continue;
        const st = await safeStat(path.join(sdirPath, f.name));
        if (st) {
          hasLog = true;
          sessionFileCount += 1;
          sessionTotalBytes += st.size;
        }
      }
      if (hasLog) {
        // Directory segment name is URL-encoded session id; decode safely
        try {
          sessionIds.add(decodeURIComponent(sdir.name));
        } catch {
          sessionIds.add(sdir.name);
        }
        sessionIds.add(sdir.name);
      }
    }
  }

  const projEntries = await safeReaddir(projCacheDir);
  let projTotalFiles = 0;
  let projTotalBytes = 0;
  const orphanFiles = [];
  let orphanBytes = 0;

  await Promise.all(projEntries.map(async (ent) => {
    if (!ent.isFile() || !ent.name.endsWith('.json')) return;
    const fullPath = path.join(projCacheDir, ent.name);
    const st = await safeStat(fullPath);
    if (!st) return;
    projTotalFiles += 1;
    projTotalBytes += st.size;

    const id = ent.name.slice(0, -5);
    let decodedId = id;
    try { decodedId = decodeURIComponent(id); } catch {}
    if (!sessionIds.has(id) && !sessionIds.has(decodedId)) {
      orphanFiles.push({ id: decodedId, filename: ent.name, path: fullPath, sizeBytes: st.size });
      orphanBytes += st.size;
    }
  }));

  orphanFiles.sort((a, b) => b.sizeBytes - a.sizeBytes);

  return {
    sessionsRoot,
    projCacheDir,
    sessionCount: sessionFileCount,
    sessionTotalBytes,
    sessionTotalMB: Math.round((sessionTotalBytes / (1024 * 1024)) * 100) / 100,
    projCacheCount: projTotalFiles,
    projCacheBytes: projTotalBytes,
    projCacheMB: Math.round((projTotalBytes / (1024 * 1024)) * 100) / 100,
    orphanCount: orphanFiles.length,
    orphanBytes,
    orphanMB: Math.round((orphanBytes / (1024 * 1024)) * 100) / 100,
    orphanFiles,
    sessionIds,
  };
}

/**
 * Safely prune verified orphan `session_projcache` files.
 * Refuses to delete anything if the `sessions/` directory has 0 discovered logs
 * (fail-safe against wrong DSH_HOME or unmounted storage), and skips any live session ID.
 */
export async function cleanOrphanProjCache({
  dshHome = resolveDshHome(),
  liveSessionIds = new Set(),
  dryRun = false,
} = {}) {
  const storage = await scanSessionStorage(dshHome);

  if (storage.sessionCount === 0 && storage.projCacheCount > 0) {
    return {
      ok: false,
      dryRun,
      reason: 'safety-abort: sessions directory appears empty or unreadable; refusing to prune cache',
      scannedProjCache: storage.projCacheCount,
      orphanCount: 0,
      removedCount: 0,
      freedBytes: 0,
      freedMB: 0,
    };
  }

  const liveSet = liveSessionIds instanceof Set ? liveSessionIds : new Set(liveSessionIds || []);
  const targets = storage.orphanFiles.filter(item => !liveSet.has(item.id));

  let removedCount = 0;
  let freedBytes = 0;
  const errors = [];

  if (!dryRun) {
    for (const item of targets) {
      try {
        await fs.unlink(item.path);
        removedCount += 1;
        freedBytes += item.sizeBytes;
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          errors.push(`${item.filename}: ${err?.message || String(err)}`);
        }
      }
    }
  } else {
    removedCount = targets.length;
    freedBytes = targets.reduce((acc, item) => acc + item.sizeBytes, 0);
  }

  return {
    ok: true,
    dryRun,
    scannedProjCache: storage.projCacheCount,
    orphanCount: targets.length,
    removedCount,
    freedBytes,
    freedMB: Math.round((freedBytes / (1024 * 1024)) * 100) / 100,
    errors,
  };
}

/** Summarize host-registered tools grouped by namespace (fast, synchronous). */
export function inspectHostTools(toolsSvc) {
  let defs = [];
  try {
    if (typeof toolsSvc?.getAll === 'function') {
      defs = toolsSvc.getAll() || [];
    } else if (typeof toolsSvc?.schemas === 'function') {
      defs = toolsSvc.schemas() || [];
    }
  } catch {
    defs = [];
  }

  const byNs = new Map();
  for (const def of defs) {
    const name = typeof def === 'string' ? def : def?.name;
    if (typeof name !== 'string' || !name) continue;
    const ns = classifyToolNamespace(name);
    let bucket = byNs.get(ns);
    if (!bucket) {
      bucket = { namespace: ns, count: 0, defs: [] };
      byNs.set(ns, bucket);
    }
    bucket.count += 1;
    bucket.defs.push(def);
  }

  const namespaces = [...byNs.values()]
    .map(b => ({
      namespace: b.namespace,
      count: b.count,
      estimatedTokens: estimateToolSchemaTokens(b.defs),
    }))
    .sort((a, b) => b.count - a.count || a.namespace.localeCompare(b.namespace));

  return {
    totalHostTools: defs.length,
    estimatedFullSdkTokens: estimateToolSchemaTokens(defs),
    namespaces,
  };
}

/** Format a compact, human-readable Markdown diagnostic report for `/lean`. */
export function formatLeanReport({
  section = 'status',
  version = '3.0.0',
  hostTools,
  guardStats,
  plugins,
  storage,
  sessionMetrics,
  processInfo,
  relayConfig,
  sseClients = 0,
}) {
  const lines = [];

  if (section === 'tools') {
    lines.push(`### 🛠️ DSH 工具与 PTC 瘦身面板（v${version}）`);
    if (hostTools) {
      lines.push(`- **宿主总注册工具**：${hostTools.totalHostTools} 个（全量 SDK 估算 ~${Math.round(hostTools.estimatedFullSdkTokens / 1000)}k tokens）`);
    }
    if (guardStats) {
      const pct = guardStats.totalEstimatedTokens > 0
        ? Math.round((guardStats.savedEstimatedTokens / guardStats.totalEstimatedTokens) * 100)
        : 0;
      lines.push(`- **work-ptc 当前保留**：${guardStats.keptTools} 个 / 隐藏 ${guardStats.deniedTools} 个（模式：\`${guardStats.mode}\`，单命名空间上限：${guardStats.maxToolsPerNamespace}）`);
      lines.push(`- **SDK 上下文节省**：~${Math.round(guardStats.savedEstimatedTokens / 1000)}k tokens（↓${pct}%）｜已拦截工具抖动：${guardStats.churnEventsIntercepted} 次`);
    } else {
      lines.push('- **work-ptc 护盾**：当前未检测到活跃 `work-ptc` 会话（新建或切换到 `work-ptc` 预设后生效）');
    }
    if (hostTools?.namespaces?.length) {
      lines.push('\n**宿主工具占用 Top 10 命名空间：**');
      for (const ns of hostTools.namespaces.slice(0, 10)) {
        lines.push(`- \`${ns.namespace}\`：${ns.count} 工具（~${Math.round(ns.estimatedTokens / 1000)}k tok）`);
      }
    }
    return lines.join('\n');
  }

  if (section === 'doctor' || section === 'plugins') {
    lines.push(`### 🩺 DSH 冷启动与多插件健康体检（v${version}）`);
    if (processInfo) {
      lines.push(`- **宿主进程**：RSS ${processInfo.rssMB} MB｜Heap ${processInfo.heapUsedMB}/${processInfo.heapTotalMB} MB｜运行 ${processInfo.uptimeMin} 分钟｜实时 SSE 订阅 ${sseClients}`);
    }
    if (plugins?.available) {
      lines.push(`- **已装插件**：共 ${plugins.totalBundles} 个 bundle（第三方 ${plugins.thirdPartyCount} 个，含 ${plugins.clientBundleCount} 个前端包，合计 **${plugins.totalClientMB} MB**）`);
      lines.push(`- **阻塞渲染首屏（\`immediately: true\`）**：${plugins.immediatelyClientCount} 个${plugins.immediatelyClients.length ? '（' + plugins.immediatelyClients.map(c => `${c.name} ${c.sizeKB}KB`).join('、') + '）' : '（无）'}`);
      if (plugins.heaviestClients.length) {
        lines.push('\n**最重前端插件包 Top 6：**');
        for (const c of plugins.heaviestClients.slice(0, 6)) {
          lines.push(`- \`${c.name}\`：${c.sizeKB} KB${c.immediately ? ' ⚠️ immediately' : ''}`);
        }
      }
    }
    if (storage) {
      lines.push('\n**会话与投影缓存存储：**');
      lines.push(`- **会话日志**：${storage.sessionCount} 个文件，共 ${storage.sessionTotalMB} MB`);
      lines.push(`- **投影缓存（\`session_projcache\`）**：${storage.projCacheCount} 个文件，共 ${storage.projCacheMB} MB（其中 **${storage.orphanCount} 个孤儿缓存，可安全释放 ${storage.orphanMB} MB**）`);
    }
    if (hostTools) {
      lines.push(`- **宿主工具总数**：${hostTools.totalHostTools} 个（全量 ~${Math.round(hostTools.estimatedFullSdkTokens / 1000)}k tok；建议干活会话使用 \`work-ptc\` 隔离多插件膨胀）`);
    }

    const tips = [];
    if (storage?.orphanCount > 0) {
      tips.push(`运行 \`/lean clean\` 可安全清理 ${storage.orphanCount} 个孤儿投影缓存（释放 ${storage.orphanMB} MB，加快冷启动加载）。`);
    }
    if (plugins?.immediatelyClientCount >= 5) {
      tips.push(`检测到 ${plugins.immediatelyClientCount} 个 \`immediately: true\` 前端插件会阻塞首屏解析，停用不常用的重型 UI 插件可明显缩短打开时间。`);
    }
    if (hostTools?.totalHostTools >= 180) {
      tips.push(`宿主已注册 ${hostTools.totalHostTools} 个工具，日常代码/工程任务优先使用 \`work-ptc\`（自动按命名空间限流与防抖，保住 KV 缓存命中率）。`);
    }
    if (tips.length > 0) {
      lines.push('\n**优化建议：**');
      for (const t of tips) lines.push(`- ${t}`);
    }
    return lines.join('\n');
  }

  // Default concise `status` view
  lines.push(`### ⚡ DSH 轻量 PTC 状态面板（v${version}）`);
  if (sessionMetrics) {
    const ctxK = Math.round((sessionMetrics.latestContextTokens || 0) / 1000);
    const limK = Math.round((relayConfig?.contextThresholdTokens || 620000) / 1000);
    const hitPct = sessionMetrics.cacheHitRate !== null && sessionMetrics.cacheHitRate !== undefined
      ? `${Math.round(sessionMetrics.cacheHitRate * 100)}%`
      : 'N/A';
    lines.push(`- **当前会话**：\`${sessionMetrics.title || sessionMetrics.sessionId}\`（预设：\`${sessionMetrics.preset || 'unknown'}\`）`);
    lines.push(`- **上下文水位**：~${ctxK}k / ${limK}k tokens｜压缩 ${sessionMetrics.compactionCount || 0} 次｜轮数 ${sessionMetrics.turnCount || 0}｜KV 缓存命中率 **${hitPct}**`);
  }
  if (guardStats) {
    lines.push(`- **PTC 工具护盾**：保留 ${guardStats.keptTools}/${guardStats.totalTools} 工具（省 ~${Math.round(guardStats.savedEstimatedTokens / 1000)}k tok，拦截抖动 ${guardStats.churnEventsIntercepted} 次）`);
  } else if (hostTools) {
    lines.push(`- **宿主工具规模**：${hostTools.totalHostTools} 个（全量 ~${Math.round(hostTools.estimatedFullSdkTokens / 1000)}k tok）`);
  }
  if (processInfo) {
    lines.push(`- **宿主资源**：RSS ${processInfo.rssMB} MB｜Heap ${processInfo.heapUsedMB} MB｜增量缓存：零轮询全量重扫`);
  }
  lines.push('- **快捷命令**：`/lean doctor`（冷启动与多插件体检）｜`/lean tools`（工具占用分布）｜`/lean clean`（清理孤儿投影缓存）｜`/handover`（立即满血换班）');
  return lines.join('\n');
}
