# dsh-work-lean-preset (`v3.0.1`)

**DSH Lean PTC & Performance Suite** — A lightweight, zero-bloat DeepSeek Harness (DSH) plugin engineered to keep DSH **fast on cold start**, **smooth with 30–100+ installed plugins**, and **razor-sharp during long coding sessions**.

[中文说明](#中文说明) · [Benchmarks](#measured-benchmarks) · [Features](#core-capabilities) · [Install](#installation) · [Configuration](#configuration) · [Commands](#slash-commands)

---

## Measured Benchmarks

Verified live on DeepSeek Harness Desktop (`0.3.0-rc.5` / Electron `44.11.5` / Node `24.22.3`, **37 installed bundles / 27 client plugins / 905 sessions / 315 host tools**):

| Metric | Before (`v2.0.2` / Stock DSH) | After (`v3.0.0`) | Improvement |
| :--- | :--- | :--- | :--- |
| **Cold Boot to Host Ready** | 128 – 136 s | **29.6 s** | **~4.4× faster (~100 s saved)** |
| **Boot Host CPU Burn** | 566 s | **39 – 101 s** | **~5.6× lower CPU** |
| **Active Tools in `work-ptc`** | 315 host tools (~53.1k tok) | **63 tools (~11.9k tok)** | **-80% tools / -41.1k tok/turn** |
| **Dynamic `tools/change` Churn** | Unbounded re-entry / SDK re-emit | **Re-entrancy locked (0 loops)** | **KV prompt cache preserved** |
| **Idle Client HTTP Polling** | ~50 req/min + 50 full log scans/min | **0 req/min (SSE push)** | **100% idle poll elimination** |
| **Idle Host CPU Delta** | Periodic scan spikes | **0.0%** | **O(1) incremental event cache** |
| **Render-Blocking `<head>` Bundle** | `immediately: true` | **Deferred (`immediately: false`)** | **Zero head-blocking JS** |
| **Orphan Projection Cache** | 179 stale files (6.44 MB) | **0 orphans (`/lean clean`)** | **1:1 cache-to-session hygiene** |

---

## Core Capabilities

### 1. Cold-Start & Multi-Plugin Scalability
- **Hot-Install-Safe by Default (`v3.0.1`)**: Default `cordis.patch.yml` never modifies DSH's core storage rows (`session-persistence-jsonl`, `workspace`, `session-projection-cache`), so installing or upgrading while active sessions/subagents are running will **never** unmount `sessionController`.
- **Optional Storage Concurrency Tuning**: For installations with 500+ sessions, [`optional-coldstart.patch.yml`](./optional-coldstart.patch.yml) provides opt-in `listConcurrency: 16`, `indexConcurrency: 16`, and checkpoint throttling (`writeEveryEvents: 300`, `writeIntervalMs: 8000`) to add to your profile `cordis.patch.yml` before a clean restart.
- **Non-Blocking Client Delivery**: Omits `dsh.client.immediately`, ensuring the client overlay never blocks shell `<head>` bootstrap.
- **Zero-Boot-Cost Profiler & Safe Orphan Cleaner (`/lean`)**: On-demand audit of plugin count, heaviest client bundles, `immediately: true` blockers, tool token footprint, and safe orphan `session_projcache` cleanup (fail-safe against empty/unmounted session dirs and live sessions).

### 2. Multi-Plugin Tool Governance & KV-Cache Anti-Churn Shield (`work-ptc`)
- **Universal Rule Engine (`tool-governance.mjs`)**: Works out-of-the-box with 5 or 100+ plugins. Protects all core coding/FS/search/shell/subagent/team/web tools, supports custom glob `allowPatterns` / `denyPatterns`, and enforces **automatic per-namespace (`maxToolsPerNamespace: 24`) & global extra-tool ceilings (`maxExtraToolsTotal: 64`)** so no single bloated MCP server can hijack 30k+ tokens of context.
- **Re-Entrancy-Safe Anti-Churn Shield (`guard.mjs`)**: Sweeps synchronously before step 0, guards `tools/change` with a `sweeping` lock and pre-marked `denied` set (preventing synchronous `restrict()` feedback loops), and lazily computes schema token estimates only when `/lean` is called.
- **Tuned PTC Runtime**:
  - `tool-registry-ptc`: **16-way parallel PTC sub-calls** (`maxParallelSubCalls: 16`, up from 10).
  - `tool-fs-search`: bounded `globMaxResults: 120` & `grepMaxMatches: 180` to avoid runaway dumps.
  - `tool-result-pruner`: sharper `6144` char threshold (`3072` head / `1024` tail).
  - `compaction-basic`: DeepSeek V4.x tuned compaction at **700k** (`work-ptc` / `ptc` / `standard`, `32k` retain floor) across `opencode-go` and `deepseek` providers without affecting 128k models.

### 3. Zero-Polling SSE Session Relay ("满血接力")
- **O(1) Incremental Metrics Cache**: Tracks tokens, peak context, compactions, turns, and **KV prompt cache hit rate** incrementally on `session/event` with automatic eviction on `session/disposed` — zero repeated full-log `readEvents()` scans.
- **Real-Time SSE Overlay (`/work-relay/events`)**: Instant push updates for countdown, progress stages, and completion auto-switch; **0 idle HTTP polls/min**.
- **Portable Workspace Scoping**: Auto-detects DSH's default workspace (`workspaceScope: 'default'`) cross-platform (Windows / macOS / Linux) with zero hardcoded user paths, while keeping strict preset safety exclusions (`qq-chat-v2`, `bili-whale`, `su-standard-v2`, `chat`, `minimal`, `cordis`, subagents).
- **Seamless Handover**: When an idle work session hits `>= 620k tokens` (just before 700k auto-compaction) or `>= 1 compaction`, shows an 8-second countdown card (confirm / snooze / cancel; auto-cancels if you type), distills a high-density handoff brief (with deterministic fallback + disk backup under `~/.dsh/state/work-relay/handoffs/`), opens `Original Title #2`, auto-switches the active tab, and natively archives the old session.

---

## Installation

### Install via DSH CLI
```bash
git clone https://github.com/xingchenpu1029-sketch/dsh-work-lean-preset.git
dsh plugin --profile desktop add ./dsh-work-lean-preset
```
Restart DeepSeek Harness Desktop to activate.

### Verify & Test
```bash
npm run check
npm test
```

### Rollback / Uninstall
Disable or remove the plugin from DSH **Plugins** (or run `dsh plugin --profile desktop remove @local/dsh-work-lean-preset`) and restart DSH. All core tuning patches revert cleanly to DSH defaults.

---

## Slash Commands

| Command | Description |
| :--- | :--- |
| `/lean` or `/lean status` | Live session token watermark, **KV cache hit rate**, `work-ptc` tool savings & host memory |
| `/lean doctor` | Full cold-start & multi-plugin audit (top client bundles, `immediately: true` flags, storage & orphan cache) |
| `/lean tools` | Host tool distribution by namespace (top 10) & exact `work-ptc` token savings |
| `/lean clean [--dry-run]` | Safely remove verified orphan `session_projcache` JSON files for deleted sessions |
| `/handover [lean\|ptc\|standard] [continue\|standby]` | Immediately distill handoff brief, open a fresh relay session, switch view & archive current session |

---

## Configuration

All options can be overridden in your DSH profile's `cordis.patch.yml`:

```yaml
# Customize Session Relay scoping & thresholds
- id: work-relay
  config:
    workspaceScope: default      # 'default' | 'all' | 'list'
    workspacePaths: []           # Used when workspaceScope is 'list'
    contextThresholdTokens: 620000
    compactionThresholdCount: 1
    countdownSeconds: 8

# Customize work-ptc multi-plugin tool governance
# (inside preset-work-ptc -> plugins -> work-lean-tool-guard)
# mode: balanced | strict | custom
# maxToolsPerNamespace: 24
# maxExtraToolsTotal: 64
# allowPatterns: ['mcp__my-server__*']
# denyPatterns: ['noisy_*']
```

---

## File Layout

```text
dsh-work-lean-preset/
├── cordis.patch.yml             # Hot-install-safe work-relay, work-ptc & compaction tuning
├── optional-coldstart.patch.yml # Optional storage concurrency tuning (for 500+ sessions, apply before restart)
├── index.mjs              # Host service: O(1) incremental cache, SSE push, /handover & /lean
├── client.js              # Zero-polling SSE reactive Session Relay UI overlay
├── guard.mjs              # Re-entrancy-safe preset tool guard & lazy telemetry bridge
├── tool-governance.mjs    # Pure multi-plugin glob rules, namespace capper & token estimator
├── relay-core.mjs         # Pure cross-platform workspace scoping, O(1) metrics & handoff engine
├── diagnostics.mjs        # Pure on-demand plugin/storage profiler & safe orphan cache cleaner
├── locale/{en,zh}.json    # Plugin UI metadata
├── test/*.test.mjs        # Node built-in unit & regression test suite (13 tests)
├── package.json
└── LICENSE                # MIT
```

---

## 中文说明

`dsh-work-lean-preset` v3.0.1 是一套面向 **DeepSeek Harness (DSH)** 的轻量、无臃肿全链路性能优化插件，聚焦 **热安装零中断**、**多插件（30–100+）流畅运行**、**轻量 PTC 干活效率** 与 **满血接力（Session Relay）**：

1. **热安装安全与冷启动多插件体检**：
   - `v3.0.1` 默认 `cordis.patch.yml` 不再改动 `session-persistence-jsonl` / `workspace` / `session-projection-cache` 三个宿主底层存储行，**即使正在跑多个子代理会话时热安装插件，也不会触发 `sessionController is unavailable` 短暂掉线**；500+ 历史会话用户如需进一步压榨冷启动，可按需将 [`optional-coldstart.patch.yml`](./optional-coldstart.patch.yml) 合入个人 profile 后重启。
   - 移除自身 `immediately: true` 避免阻塞前端 `<head>`；内置 `/lean doctor`（冷启动、重型前端包、`immediately: true` 阻塞源、工具分布体检）与 `/lean clean`（安全清理已删会话残留的孤儿投影缓存）。
2. **多插件工具治理与 KV 缓存防抖（`work-ptc`）**：
   - 内置按命名空间限流（单命名空间默认上限 24、第三方工具总上限 64）与通配符白/黑名单引擎，实测在 37 插件 / 315 工具环境中将 `work-ptc` 稳定压至 **63 个核心工具**（每轮省 **~41.1k tokens**）。
   - 修复 `tools/change` 同步重入风暴，彻底锁死后台 MCP 闪断重连导致的 `tools:sdk` 重复拼接与 KV 缓存失效；同时将 PTC 子调用并发提升至 **16 路**。
3. **零轮询 SSE 满血接力（`/handover`）**：
   - 宿主采用 `O(1)` 增量事件缓存 + SSE 实时推送，彻底消除 1.2s 全量扫日志轮询（空闲 HTTP 轮询与空闲 CPU 均为 **0**）。
   - 自动识别默认工作区（零硬编码个人路径，支持 Windows/macOS/Linux），硬编码隔离聊天/机器人预设与子代理；禁用或卸载插件后重启即可一键无痕回退。

## License

MIT
