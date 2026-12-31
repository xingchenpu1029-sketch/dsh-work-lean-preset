/*! @local/dsh-work-lean-preset v3.0.1 — Zero-Polling SSE Reactive Session Relay Overlay */
;(function () {
  window.__ModuleLoader__.load({
    id: '@local/dsh-work-lean-preset',
    factory: (require) => {
      const module = { exports: {} };
      const exports = module.exports;
      const React = require('react');

      const LOG = '[work-relay-ui]';
      const STYLE_ATTR = 'data-dsh-work-relay-ui';

      const CSS = `
      .wr-overlay-stack {
        position: fixed;
        top: 56px;
        right: 20px;
        z-index: 9500;
        display: flex;
        flex-direction: column;
        gap: 10px;
        width: 372px;
        max-width: calc(100vw - 32px);
        pointer-events: none;
        font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .wr-card {
        pointer-events: auto;
        border-radius: 14px;
        padding: 13px 15px;
        background: rgba(24, 28, 38, 0.88);
        color: #f1f5f9;
        border: 1px solid rgba(148, 163, 184, 0.24);
        box-shadow: 0 14px 36px rgba(0, 0, 0, 0.34), 0 1px 0 rgba(255, 255, 255, 0.08) inset;
        -webkit-backdrop-filter: blur(18px) saturate(1.4);
        backdrop-filter: blur(18px) saturate(1.4);
        animation: wr-slide-in 220ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .wr-card[data-tone="light"] {
        background: rgba(255, 255, 255, 0.92);
        color: #0f172a;
        border: 1px solid rgba(15, 23, 42, 0.12);
        box-shadow: 0 14px 34px rgba(15, 23, 42, 0.14), 0 1px 0 rgba(255, 255, 255, 0.9) inset;
      }
      @keyframes wr-slide-in {
        from { opacity: 0; transform: translateY(-8px) scale(0.98); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .wr-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 6px;
      }
      .wr-title-wrap {
        display: flex;
        align-items: center;
        gap: 7px;
        font-size: 13.5px;
        font-weight: 650;
        letter-spacing: 0.01em;
      }
      .wr-badge {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
        background: rgba(56, 189, 248, 0.18);
        color: #7dd3fc;
        font-variant-numeric: tabular-nums;
      }
      .wr-card[data-tone="light"] .wr-badge {
        background: rgba(14, 165, 233, 0.12);
        color: #0369a1;
      }
      .wr-badge-warn {
        background: rgba(251, 191, 36, 0.18);
        color: #fcd34d;
      }
      .wr-card[data-tone="light"] .wr-badge-warn {
        background: rgba(245, 158, 11, 0.14);
        color: #b45309;
      }
      .wr-route {
        font-size: 12.5px;
        line-height: 1.45;
        opacity: 0.92;
        margin-bottom: 6px;
        word-break: break-word;
      }
      .wr-reasons {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-bottom: 10px;
      }
      .wr-chip {
        font-size: 11px;
        padding: 2px 7px;
        border-radius: 6px;
        background: rgba(148, 163, 184, 0.16);
        color: inherit;
        opacity: 0.88;
      }
      .wr-progress-track {
        height: 4px;
        width: 100%;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.22);
        overflow: hidden;
        margin-bottom: 11px;
      }
      .wr-progress-bar {
        height: 100%;
        border-radius: 999px;
        background: linear-gradient(90deg, #38bdf8, #34d399);
        transition: width 120ms linear;
      }
      .wr-progress-indet {
        width: 42%;
        animation: wr-indet 1.1s ease-in-out infinite;
      }
      @keyframes wr-indet {
        0% { transform: translateX(-100%); }
        100% { transform: translateX(260%); }
      }
      .wr-actions {
        display: flex;
        align-items: center;
        gap: 7px;
      }
      .wr-btn {
        appearance: none;
        border: none;
        border-radius: 8px;
        padding: 6px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: opacity 140ms ease, transform 100ms ease, background 140ms ease;
      }
      .wr-btn:hover { opacity: 0.92; }
      .wr-btn:active { transform: scale(0.98); }
      .wr-btn-primary {
        background: linear-gradient(135deg, #0ea5e9, #10b981);
        color: #ffffff;
        flex: 1 1 auto;
      }
      .wr-btn-ghost {
        background: rgba(148, 163, 184, 0.18);
        color: inherit;
      }
      .wr-card[data-tone="light"] .wr-btn-ghost {
        background: rgba(15, 23, 42, 0.07);
      }
      .wr-stage {
        font-size: 12.5px;
        opacity: 0.88;
        margin-bottom: 8px;
      }
      .wr-close {
        appearance: none;
        border: none;
        background: transparent;
        color: inherit;
        opacity: 0.65;
        cursor: pointer;
        font-size: 15px;
        line-height: 1;
        padding: 2px 4px;
      }
      .wr-close:hover { opacity: 1; }
      `;

      function ensureStyle() {
        if (typeof document === 'undefined') return;
        if (document.querySelector('style[' + STYLE_ATTR + ']')) return;
        const el = document.createElement('style');
        el.setAttribute(STYLE_ATTR, '1');
        el.textContent = CSS;
        document.head.appendChild(el);
      }

      function removeStyle() {
        if (typeof document === 'undefined') return;
        const el = document.querySelector('style[' + STYLE_ATTR + ']');
        if (el) el.remove();
      }

      function detectTone() {
        try {
          const bg = getComputedStyle(document.body).backgroundColor || '';
          const m = bg.match(/rgba?\(([^)]+)\)/i);
          if (m) {
            const nums = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
            if (nums.length >= 3) {
              const lum = (0.2126 * nums[0] + 0.7152 * nums[1] + 0.0722 * nums[2]) / 255;
              return lum > 0.55 ? 'light' : 'dark';
            }
          }
        } catch {}
        return 'dark';
      }

      function routeUrl(relPath) {
        const base = typeof document !== 'undefined' && document.baseURI
          ? document.baseURI
          : window.location.href;
        const u = new URL(base);
        u.search = '';
        u.hash = '';
        if (!u.pathname.endsWith('/')) {
          u.pathname = u.pathname.slice(0, u.pathname.lastIndexOf('/') + 1);
        }
        return new URL(relPath.replace(/^\/+/, ''), u.href).href;
      }

      function pickMainSessionId(sessions) {
        try {
          if (!sessions || !sessions.list) return null;
          const snap = sessions.list.getSnapshot();
          const rows = Object.values((snap && snap.byId) || {});
          const main = rows.find((r) => r && r.retainedBy && (r.retainedBy.mainView || 0) > 0);
          return main ? main.id : null;
        } catch {
          return null;
        }
      }

      function postAction(payload) {
        return fetch(routeUrl('work-relay/action'), {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
            'x-work-relay-client': '1',
          },
          body: JSON.stringify(payload),
        }).then((r) => r.json()).catch((err) => {
          console.warn(LOG, 'action failed:', err);
          return { ok: false };
        });
      }

      function RelayOverlay(props) {
        const sessions = props.sessions;
        const uiWorkspace = props.uiWorkspace;

        const [activeList, setActiveList] = React.useState([]);
        const [inspected, setInspected] = React.useState(null);
        const [dismissedHints, setDismissedHints] = React.useState(() => ({}));
        const [toasts, setToasts] = React.useState([]);
        const [nowMs, setNowMs] = React.useState(() => Date.now());
        const [tone, setTone] = React.useState(() => detectTone());

        const handledRelaysRef = React.useRef(new Set());
        const clockOffsetRef = React.useRef(0);
        const busyActionRef = React.useRef(new Set());
        const lastViewedIdRef = React.useRef(null);

        // Observe theme class changes cleanly (no polling)
        React.useEffect(() => {
          const updateTone = () => setTone(detectTone());
          updateTone();
          const mo = new MutationObserver(updateTone);
          try {
            mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
            if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
          } catch {}
          return () => mo.disconnect();
        }, []);

        // Smooth 120ms progress bar ticker ONLY while a countdown card is actually visible
        const hasCountdown = activeList.some((item) => item && item.status === 'countdown');
        React.useEffect(() => {
          if (!hasCountdown) return undefined;
          const id = setInterval(() => setNowMs(Date.now()), 120);
          return () => clearInterval(id);
        }, [hasCountdown]);

        // Zero-polling SSE stream + reactive session-switch inspection
        React.useEffect(() => {
          let cancelled = false;
          let es = null;
          let reconnectTimer = null;
          let fallbackTimer = null;
          let inspectDebounce = null;
          let reconnectDelayMs = 1500;

          const handleCompletions = (completions) => {
            if (!Array.isArray(completions) || completions.length === 0) return;
            const currentMain = pickMainSessionId(sessions);
            for (const item of completions) {
              if (!item || !item.relayId || handledRelaysRef.current.has(item.relayId)) continue;
              handledRelaysRef.current.add(item.relayId);

              const viewingOld = currentMain && currentMain === item.oldSessionId;
              let autoSwitched = false;
              if (viewingOld && uiWorkspace && typeof uiWorkspace.openSession === 'function') {
                try {
                  uiWorkspace.openSession(item.newSessionId);
                  autoSwitched = true;
                  console.log(LOG, 'Auto-switched to successor session', item.newSessionId);
                } catch (err) {
                  console.warn(LOG, 'openSession failed:', err);
                }
              }

              const toastId = item.relayId;
              const durationMs = autoSwitched ? 5500 : 10000;
              setToasts((prev) => [
                ...prev.filter((t) => t.relayId !== toastId),
                { ...item, autoSwitched },
              ]);
              setTimeout(() => {
                if (!cancelled) {
                  setToasts((prev) => prev.filter((t) => t.relayId !== toastId));
                }
              }, durationMs);
            }
          };

          const applyStatePayload = (data) => {
            if (cancelled || !data || !data.ok) return;
            if (typeof data.now === 'number') {
              clockOffsetRef.current = data.now - Date.now();
            }
            if (Array.isArray(data.active)) {
              setActiveList(data.active);
            }
            if (Object.prototype.hasOwnProperty.call(data, 'inspected')) {
              setInspected(data.inspected || null);
            }
            if (Array.isArray(data.completions)) {
              handleCompletions(data.completions);
            }
          };

          const fetchInspectedForMain = async (force = false) => {
            if (cancelled) return;
            const mainId = pickMainSessionId(sessions);
            if (!force && mainId === lastViewedIdRef.current && !mainId) {
              setInspected(null);
              return;
            }
            lastViewedIdRef.current = mainId;
            try {
              const qs = mainId ? '?sessionId=' + encodeURIComponent(mainId) : '';
              const res = await fetch(routeUrl('work-relay/state' + qs), {
                credentials: 'same-origin',
                cache: 'no-store',
                headers: { 'x-work-relay-client': '1' },
              });
              if (res.ok) {
                applyStatePayload(await res.json());
              }
            } catch {
              // Silent during host startup/reconnect
            }
          };

          const scheduleInspect = (force = false) => {
            if (cancelled) return;
            if (inspectDebounce) clearTimeout(inspectDebounce);
            inspectDebounce = setTimeout(() => {
              inspectDebounce = null;
              void fetchInspectedForMain(force);
            }, 180);
          };

          const connectSse = () => {
            if (cancelled) return;
            if (typeof EventSource === 'undefined') {
              // Fallback for environments lacking EventSource (slow 15s idle poll)
              const pollFallback = async () => {
                await fetchInspectedForMain(true);
                if (!cancelled) fallbackTimer = setTimeout(pollFallback, 15000);
              };
              void pollFallback();
              return;
            }

            try {
              es = new EventSource(routeUrl('work-relay/events'), { withCredentials: true });
            } catch {
              reconnectTimer = setTimeout(connectSse, reconnectDelayMs);
              reconnectDelayMs = Math.min(reconnectDelayMs * 2, 15000);
              return;
            }

            es.addEventListener('state', (ev) => {
              reconnectDelayMs = 1500;
              try {
                const data = JSON.parse(ev.data);
                applyStatePayload(data);
                // Re-inspect viewed session ONLY when a turn/compaction ended on the currently viewed session
                const mainId = pickMainSessionId(sessions);
                if (
                  mainId &&
                  (data.reason === 'init' ||
                    data.reason === 'turn-end' ||
                    data.reason === 'compaction' ||
                    data.reason === 'snoozed') &&
                  (!data.hintSessionId || data.hintSessionId === mainId)
                ) {
                  scheduleInspect(true);
                }
              } catch {}
            });

            es.onerror = () => {
              if (es) {
                try { es.close(); } catch {}
                es = null;
              }
              if (!cancelled) {
                reconnectTimer = setTimeout(connectSse, reconnectDelayMs);
                reconnectDelayMs = Math.min(reconnectDelayMs * 2, 15000);
              }
            };
          };

          // Subscribe to DSH session-list changes so switching sessions inspects immediately (0 idle polls!)
          let unsubscribeSessions = null;
          try {
            if (sessions && sessions.list && typeof sessions.list.subscribe === 'function') {
              unsubscribeSessions = sessions.list.subscribe(() => {
                const nextMain = pickMainSessionId(sessions);
                if (nextMain !== lastViewedIdRef.current) {
                  scheduleInspect(true);
                }
              });
            }
          } catch {}

          const onVis = () => {
            if (!document.hidden && !cancelled) {
              scheduleInspect(true);
            }
          };
          document.addEventListener('visibilitychange', onVis);

          connectSse();
          scheduleInspect(true);

          return () => {
            cancelled = true;
            if (es) { try { es.close(); } catch {} es = null; }
            if (reconnectTimer) clearTimeout(reconnectTimer);
            if (fallbackTimer) clearTimeout(fallbackTimer);
            if (inspectDebounce) clearTimeout(inspectDebounce);
            if (typeof unsubscribeSessions === 'function') {
              try { unsubscribeSessions(); } catch {}
            }
            document.removeEventListener('visibilitychange', onVis);
          };
        }, [sessions, uiWorkspace]);

        const triggerAction = (payload) => {
          const key = payload.action + ':' + (payload.sessionId || '') + ':' + (payload.targetPreset || '');
          if (busyActionRef.current.has(key)) return;
          busyActionRef.current.add(key);
          void postAction(payload).finally(() => {
            busyActionRef.current.delete(key);
          });
        };

        const dismissToast = (relayId) => {
          setToasts((prev) => prev.filter((t) => t.relayId !== relayId));
          void postAction({ action: 'dismiss_completion', relayId });
        };

        const dismissHint = (sessionId) => {
          setDismissedHints((prev) => ({ ...prev, [sessionId]: true }));
        };

        const activeSessionIds = new Set(activeList.map((a) => a && a.sessionId));
        const showOneClickCard = Boolean(
          inspected &&
          inspected.eligible &&
          inspected.fatigued &&
          inspected.isIdle &&
          !inspected.alreadyRelayed &&
          !inspected.snoozed &&
          !activeSessionIds.has(inspected.sessionId) &&
          !dismissedHints[inspected.sessionId],
        );

        if (activeList.length === 0 && toasts.length === 0 && !showOneClickCard) return null;

        const serverNow = nowMs + clockOffsetRef.current;

        return React.createElement(
          'div',
          { className: 'wr-overlay-stack', role: 'status', 'aria-live': 'polite' },
          activeList.map((item) => {
            if (item.status === 'countdown') {
              const totalMs = Math.max(1000, (item.countdownSeconds || 8) * 1000);
              const remainingMs = Math.max(0, (item.deadlineAt || serverNow) - serverNow);
              const secLeft = Math.ceil(remainingMs / 1000);
              const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));

              return React.createElement(
                'div',
                { key: item.relayId, className: 'wr-card', 'data-tone': tone },
                React.createElement(
                  'div',
                  { className: 'wr-head' },
                  React.createElement('div', { className: 'wr-title-wrap' }, '⚡ 满血接力换班'),
                  React.createElement('span', { className: 'wr-badge' }, secLeft + 's 后自动交接'),
                ),
                React.createElement(
                  'div',
                  { className: 'wr-route' },
                  '「' + (item.title || '当前会话') + '」 → 「' + (item.nextTitle || '接力新会话') + '」',
                ),
                Array.isArray(item.reasons) && item.reasons.length > 0
                  ? React.createElement(
                      'div',
                      { className: 'wr-reasons' },
                      item.reasons.map((r, idx) =>
                        React.createElement('span', { key: idx, className: 'wr-chip' }, r),
                      ),
                    )
                  : null,
                React.createElement(
                  'div',
                  { className: 'wr-progress-track' },
                  React.createElement('div', {
                    className: 'wr-progress-bar',
                    style: { width: pct.toFixed(1) + '%' },
                  }),
                ),
                React.createElement(
                  'div',
                  { className: 'wr-actions' },
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'wr-btn wr-btn-primary',
                      onClick: () => triggerAction({ action: 'confirm', sessionId: item.sessionId }),
                    },
                    '立即交接',
                  ),
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'wr-btn wr-btn-ghost',
                      title: '暂缓 3 轮或 +40k tokens 再提醒',
                      onClick: () => triggerAction({ action: 'snooze', sessionId: item.sessionId }),
                    },
                    '暂缓',
                  ),
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'wr-btn wr-btn-ghost',
                      onClick: () => triggerAction({ action: 'cancel', sessionId: item.sessionId }),
                    },
                    '取消',
                  ),
                ),
              );
            }

            return React.createElement(
              'div',
              { key: item.relayId, className: 'wr-card', 'data-tone': tone },
              React.createElement(
                'div',
                { className: 'wr-head' },
                React.createElement('div', { className: 'wr-title-wrap' }, '🔄 正在满血接力'),
                React.createElement('span', { className: 'wr-badge' }, '交接中'),
              ),
              React.createElement(
                'div',
                { className: 'wr-route' },
                '「' + (item.title || '老会话') + '」 → 「' + (item.nextTitle || '新会话') + '」',
              ),
              React.createElement(
                'div',
                { className: 'wr-stage' },
                item.stageLabel || '正在生成交接单并切换满血会话…',
              ),
              React.createElement(
                'div',
                { className: 'wr-progress-track' },
                React.createElement('div', { className: 'wr-progress-bar wr-progress-indet' }),
              ),
            );
          }),
          showOneClickCard
            ? React.createElement(
                'div',
                { key: 'hint-' + inspected.sessionId, className: 'wr-card', 'data-tone': tone },
                React.createElement(
                  'div',
                  { className: 'wr-head' },
                  React.createElement('div', { className: 'wr-title-wrap' }, '⚡ 建议满血换班'),
                  React.createElement(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                    React.createElement(
                      'span',
                      { className: 'wr-badge wr-badge-warn' },
                      Math.round((inspected.contextTokens || 0) / 1000) + 'k · ' + (inspected.compactionCount || 0) + '次压缩',
                    ),
                    React.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'wr-close',
                        'aria-label': '暂不提示',
                        onClick: () => dismissHint(inspected.sessionId),
                      },
                      '×',
                    ),
                  ),
                ),
                React.createElement(
                  'div',
                  { className: 'wr-route' },
                  '「' + (inspected.title || '当前会话') + '」 → 「' + (inspected.nextTitle || '接力新会话') + '」',
                ),
                React.createElement(
                  'div',
                  { className: 'wr-actions' },
                  React.createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'wr-btn wr-btn-primary',
                      onClick: () =>
                        triggerAction({
                          action: 'handover',
                          sessionId: inspected.sessionId,
                          targetPreset: 'work-ptc',
                        }),
                    },
                    inspected.preset === 'work-ptc' ? '一键满血换班' : '换班→轻量PTC',
                  ),
                  inspected.preset !== 'work-ptc'
                    ? React.createElement(
                        'button',
                        {
                          type: 'button',
                          className: 'wr-btn wr-btn-ghost',
                          onClick: () =>
                            triggerAction({
                              action: 'handover',
                              sessionId: inspected.sessionId,
                            }),
                        },
                        '原预设换班',
                      )
                    : null,
                ),
              )
            : null,
          toasts.map((item) => {
            const modeLabel = item.continueMode === 'auto_continue' ? '已自动续跑' : '已满血待命';
            const archLabel = item.archived ? '老会话已归档' : '老会话保留未归档';
            return React.createElement(
              'div',
              { key: 'done-' + item.relayId, className: 'wr-card', 'data-tone': tone },
              React.createElement(
                'div',
                { className: 'wr-head' },
                React.createElement(
                  'div',
                  { className: 'wr-title-wrap' },
                  item.autoSwitched ? '✨ 已无缝切换到满血新会话' : '✨ 满血接力已完成',
                ),
                React.createElement(
                  'button',
                  {
                    type: 'button',
                    className: 'wr-close',
                    'aria-label': '关闭',
                    onClick: () => dismissToast(item.relayId),
                  },
                  '×',
                ),
              ),
              React.createElement(
                'div',
                { className: 'wr-route' },
                '新会话：「' + (item.newTitle || '接力会话') + '」',
              ),
              React.createElement(
                'div',
                { className: 'wr-reasons' },
                React.createElement('span', { className: 'wr-chip' }, modeLabel),
                React.createElement('span', { className: 'wr-chip' }, archLabel),
              ),
              !item.autoSwitched && uiWorkspace && typeof uiWorkspace.openSession === 'function'
                ? React.createElement(
                    'div',
                    { className: 'wr-actions' },
                    React.createElement(
                      'button',
                      {
                        type: 'button',
                        className: 'wr-btn wr-btn-primary',
                        onClick: () => {
                          try { uiWorkspace.openSession(item.newSessionId); } catch {}
                          dismissToast(item.relayId);
                        },
                      },
                      '前往满血新会话',
                    ),
                  )
                : null,
            );
          }),
        );
      }

      function apply(ctx) {
        ensureStyle();
        const disposeSlot = ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'work-relay.overlay',
              order: 80,
              inject: () => ({
                sessions: ctx.sessions,
                uiWorkspace: ctx.uiWorkspace,
              }),
            },
            RelayOverlay,
          ),
        );
        console.log(LOG, 'mounted v3.0.0 SSE overlay in shell.overlay');
        return () => {
          try { disposeSlot && disposeSlot(); } catch {}
          removeStyle();
        };
      }

      exports.inject = ['slots', 'sessions', 'uiWorkspace'];
      exports.apply = apply;
      return module.exports;
    },
  });
})();
