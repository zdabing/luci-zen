'use strict';
'require view';
'require rpc';

const callTrafficStatus = rpc.declare({ object: 'zen.traffic', method: 'getStatus' });

function buildDiagCard() {
 const card = E('div', { class: 'zen-diag-card' });
 const badge = E('span', { class: 'zen-diag-badge is-loading' }, '检测中…');
 const head = E('div', { class: 'zen-diag-card-head' }, [
  E('div', {}, [
   E('span', { class: 'zen-settings-eyebrow' }, '环境诊断'),
   E('h4', { class: 'zen-diag-card-title' }, '环境自检与硬件分载引导')
  ]),
  badge
 ]);
 const notice = E('div', { class: 'zen-diag-status-bar is-ok' }, '正在读取流量采集与硬件卸载状态…');
 const chips = E('div', { class: 'zen-diag-chips' });
 card.append(head, notice, chips);

 callTrafficStatus().then(st => {
  if (!card.isConnected) return;
  const running = st && st.running !== false;
  const hfo = st && (st.hardware_offload_active === true || st.hardware_offload_requested === true || st.offload === 'hardware');
  if (!running) {
   badge.className = 'zen-diag-badge is-warn';
   badge.textContent = '服务未就绪';
   notice.className = 'zen-diag-status-bar is-warn';
   notice.textContent = '未检测到 zen-trafficd 采集服务，请确认 luci-zen 已启用。';
  } else if (hfo) {
   badge.className = 'zen-diag-badge is-warn';
   badge.textContent = '硬件卸载限制';
   notice.className = 'zen-diag-status-bar is-warn';
   notice.textContent = '检测到防火墙已开启硬件流量卸载（HFO），建议关闭以启用完整 eBPF 采集与 P2P 严格拦截。';
  } else {
   badge.className = 'zen-diag-badge is-ok';
   badge.textContent = '3/3 就绪';
   notice.className = 'zen-diag-status-bar is-ok';
   notice.textContent = '检测到硬件流量卸载（HFO）状态：已关闭（推荐 · eBPF 全量采集兼容）';
  }
  const list = [
   ['eBPF / TC 采集', running],
   ['nDPI 应用识别', !!st?.app_usage],
   ['分时与域名统计', !!(st?.device_timeline || st?.top_domains)]
  ];
  chips.replaceChildren(...list.map(([label, ok]) =>
   E('span', { class: 'zen-diag-chip ' + (ok ? 'is-ok' : 'is-muted') }, (ok ? '✓ ' : '· ') + label)
  ));
 }).catch(() => {
  if (!card.isConnected) return;
  badge.className = 'zen-diag-badge is-warn';
  badge.textContent = '服务离线';
  notice.className = 'zen-diag-status-bar is-warn';
  notice.textContent = '暂时无法读取 zen.traffic 状态。';
 });
 return card;
}

const NAV_ICONS = {
 appearance: { tone: 'blue', paths: ['M12 3a9 9 0 1 0 0 18 1.5 1.5 0 0 0 1.5-1.5c0-.4-.15-.75-.4-1.02-.24-.27-.38-.62-.38-1.02A1.5 1.5 0 0 1 14.2 16H16a5 5 0 0 0 5-5c0-4.42-4.03-8-9-8Z', 'M7.5 11.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z', 'M10.5 7.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z', 'M15.5 8.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z'] },
 p2p: { tone: 'purple', paths: ['M12 3 5 6v6c0 4.5 3 7.7 7 9 4-1.3 7-4.5 7-9V6l-7-3Z', 'm9.5 12 1.8 1.8 3.4-3.6'] },
 notifications: { tone: 'orange', paths: ['M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'] },
 versions: { tone: 'teal', paths: ['M12 3a9 9 0 1 0 9 9', 'M12 16V8', 'm8.5 11.5 3.5-3.5 3.5 3.5'] }
};

function navIcon(key) {
 const cfg = NAV_ICONS[key] || NAV_ICONS.appearance;
 const ns = 'http://www.w3.org/2000/svg';
 const svg = document.createElementNS(ns, 'svg');
 svg.setAttribute('viewBox', '0 0 24 24');
 svg.setAttribute('fill', 'none');
 svg.setAttribute('stroke', 'currentColor');
 svg.setAttribute('stroke-width', '1.8');
 svg.setAttribute('stroke-linecap', 'round');
 svg.setAttribute('stroke-linejoin', 'round');
 svg.setAttribute('aria-hidden', 'true');
 for (const d of cfg.paths) {
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', d);
  svg.append(p);
 }
 return E('span', { class: 'zen-settings-nav-icon is-' + cfg.tone, 'aria-hidden': 'true' }, svg);
}

function skeletonGroup() {
 return E('div', { class: 'zen-skeleton-group', role: 'status', 'aria-label': _('Loading…') }, [
  E('div', { class: 'zen-skeleton zen-skeleton-line is-lg' }),
  E('div', { class: 'zen-skeleton zen-skeleton-card' }),
  E('div', { class: 'zen-skeleton zen-skeleton-card' })
 ]);
}

function errorCard(message, onRetry) {
 return E('div', { class: 'zen-state-card is-error', role: 'alert' }, [
  E('div', { class: 'zen-state-icon' }, '!'),
  E('p', { class: 'zen-state-desc' }, message),
  E('button', { type: 'button', class: 'cbi-button', click: onRetry }, _('Retry'))
 ]);
}

// Display Appearance, P2P, Notifications and Versions in an Apple System Settings two-column shell.
return view.extend({
 render() {
  const params = new URLSearchParams(window.location.search);
  const requested = params.get('tab');
  const initialTab = requested === 'updates' ? 'versions' : ['appearance', 'p2p', 'notifications', 'versions'].includes(requested) ? requested : 'appearance';
  const panels = {}, slots = {}, pending = {}, navButtons = {};

  const appearance = window.ZenAppearance ? window.ZenAppearance.render() : E('p', {}, _('Appearance controls are available when using the Zen theme.'));
  panels.appearance = E('section', {
   id: 'zen-settings-appearance',
   class: 'zen-settings-panel zen-appearance-host',
   role: 'tabpanel',
   'aria-labelledby': 'zen-settings-tab-appearance'
  }, [
   E('div', { class: 'zen-settings-card-head' }, [
    E('div', {}, [
     E('span', { class: 'zen-settings-eyebrow' }, '外观与显示'),
     E('h3', { id: 'zen-settings-heading-appearance', class: 'zen-settings-section-title' }, _('Appearance & layout'))
    ]),
    E('span', { class: 'zen-settings-uci-pill' }, 'uci.luci.zen')
   ]),
   E('div', { class: 'zen-settings-body' }, [appearance, buildDiagCard()])
  ]);

  slots.p2p = E('div', { class: 'zen-settings-body' });
  panels.p2p = E('section', {
   id: 'zen-settings-p2p',
   class: 'zen-settings-panel',
   role: 'tabpanel',
   'aria-labelledby': 'zen-settings-tab-p2p'
  }, [
   E('h3', { id: 'zen-settings-heading-p2p', class: 'zen-settings-section-title' }, _('P2P control')),
   slots.p2p
  ]);

  slots.notifications = E('div', { class: 'zen-settings-body' });
  panels.notifications = E('section', {
   id: 'zen-settings-notifications',
   class: 'zen-settings-panel',
   role: 'tabpanel',
   'aria-labelledby': 'zen-settings-tab-notifications'
  }, [
   E('h3', { id: 'zen-settings-heading-notifications', class: 'zen-settings-section-title' }, _('Notification settings')),
   slots.notifications
  ]);

  slots.versions = E('div', { class: 'zen-settings-body' });
  panels.versions = E('section', {
   id: 'zen-settings-versions',
   class: 'zen-settings-panel',
   role: 'tabpanel',
   'aria-labelledby': 'zen-settings-tab-versions'
  }, slots.versions);

  const start = name => {
   if (name === 'appearance' || !panels[name].isConnected) return Promise.resolve();
   if (pending[name]) return pending[name];
   slots[name].replaceChildren(skeletonGroup());
   pending[name] = (async () => {
    if (name === 'p2p') {
     const p2p = await L.require('view.zen.zen-p2p-settings');
     slots.p2p.replaceChildren(p2p.mount());
    } else if (name === 'versions') {
     const updates = await L.require('view.zen.zen-updates');
     slots[name].replaceChildren(updates.build());
     updates.start();
    } else {
     const component = Object.create(await L.require('view.zen-traffic.notification-settings'));
     const data = await component.load();
     slots[name].replaceChildren(component.render(data));
    }
   })().catch(() => {
    const msg = name === 'notifications'
     ? _('Notification settings are unavailable. Install and enable luci-app-zen and luci-zen.')
     : name === 'p2p'
      ? _('Unable to load P2P settings.')
      : _('Unable to load versions. Please try again.');
    slots[name].replaceChildren(errorCard(msg, () => { delete pending[name]; start(name); }));
   });
   return pending[name];
  };

  let activeTab = initialTab;
  const selectTab = (name, syncUrl) => {
   activeTab = name;
   for (const key of ['appearance', 'p2p', 'notifications', 'versions']) {
    const isActive = key === name;
    panels[key].hidden = !isActive;
    if (navButtons[key]) navButtons[key].setAttribute('aria-selected', String(isActive));
   }
   start(name);
   if (syncUrl && window.history?.replaceState) {
    const u = new URL(window.location.href);
    u.searchParams.set('tab', name);
    window.history.replaceState(null, '', u.pathname + u.search + u.hash);
   }
  };

  const items = [
   ['appearance', _('Appearance & layout')],
   ['p2p', _('P2P control')],
   ['notifications', _('Notification settings')],
   ['versions', _('Versions & updates')]
  ];
  const nav = E('nav', { class: 'zen-settings-nav', role: 'tablist', 'aria-label': _('Settings') }, items.map(([key, label]) => {
   const btn = E('button', {
    type: 'button',
    id: 'zen-settings-tab-' + key,
    class: 'zen-settings-nav-item',
    role: 'tab',
    'aria-selected': String(key === activeTab),
    'aria-controls': panels[key].id,
    click: () => selectTab(key, true)
   }, [navIcon(key), E('span', {}, label)]);
   navButtons[key] = btn;
   return btn;
  }));

  const stage = E('div', { class: 'zen-settings-stage' }, [
   panels.appearance, panels.p2p, panels.notifications, panels.versions
  ]);

  const shell = E('div', { class: 'zen-settings-shell' }, [nav, stage]);
  const root = E('div', { id: 'zen-settings', class: 'zen-settings-page' }, [
   E('h2', { class: 'zen-settings-title' }, _('Settings')),
   shell
  ]);

  selectTab(initialTab, false);
  requestAnimationFrame(() => {
   if (!root.isConnected) return;
   start(activeTab);
   // Preload remaining panels gently in background so switching tabs feels instant while keeping unsaved state.
   setTimeout(() => {
    if (root.isConnected) Promise.allSettled(['p2p', 'notifications', 'versions'].map(start));
   }, 120);
  });
  return root;
 },
 handleSaveApply: null, handleSave: null, handleReset: null
});
