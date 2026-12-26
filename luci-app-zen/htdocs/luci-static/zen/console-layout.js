/* Zen content enhancement & mobile iOS bottom tab bar. OpenWrt owns the header and complete navigation. */
(() => {
 'use strict';
 // firstchild/alias dispatches keep the requested URL in the address bar.
 const path = document.currentScript?.dataset.dispatchPath || window.L?.env?.dispatchpath?.join('/') || location.pathname;
 const resourceVersion = document.currentScript?.dataset.resourceVersion;
 if (resourceVersion && window.L?.env) L.env.resource_version = resourceVersion;
 if (!/(?:^|\/)admin\/zen(?:\/|$)/.test(path)) return;
 // Set this before the LuCI view renders; it selects the reviewed content UI.
 window.ZenConsole = { enabled: true };
 const page = path.endsWith('/analysis') ? 'history' : path.endsWith('/settings') ? 'settings' : 'dashboard';
 let started = false;

 function tabHref(targetPage, luciPath) {
  if (/runtime\.html$/i.test(location.pathname) || !window.L?.url) {
   const u = new URL(location.href);
   u.searchParams.set('page', targetPage);
   return u.pathname + u.search;
  }
  return L.url('admin', 'zen', luciPath);
 }

 function createTabIcon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const paths = {
   dashboard: ['M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
   history: ['M4 19V5', 'M4 19h16', 'M8 15v-4', 'M13 15V8', 'M18 15v-6'],
   settings: ['M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z']
  };
  for (const d of (paths[name] || paths.dashboard)) {
   const p = document.createElementNS(ns, 'path');
   p.setAttribute('d', d);
   svg.append(p);
  }
  return svg;
 }

 function ensureMobileTabBar() {
  if (document.querySelector('.zen-mobile-tabbar')) return;
  const hasTr = typeof window._ === 'function';
  const nav = document.createElement('nav');
  nav.className = 'zen-mobile-tabbar';
  nav.setAttribute('aria-label', hasTr ? _('Main navigation') : '主导航');
  const items = [
   ['dashboard', 'realtime', hasTr ? _('Realtime') : '实时'],
   ['history', 'analysis', hasTr ? _('Analysis') : '分析'],
   ['settings', 'settings', hasTr ? _('Settings') : '设置']
  ];
  for (const [id, luciPath, label] of items) {
   const a = document.createElement('a');
   a.href = tabHref(id, luciPath);
   if (id === page) a.setAttribute('aria-current', 'page');
   const text = document.createElement('span');
   text.textContent = label;
   a.append(createTabIcon(id), text);
   nav.append(a);
  }
  document.body.append(nav);
 }

 function build() {
  const view = document.querySelector('#view');
  if (started || !view?.firstElementChild) return;
  started = true;
  document.documentElement.classList.add('zen-console');
  const title = ({ dashboard: '网络概览', history: '流量分析', settings: '设置' })[page];
  document.title = 'Zen · ' + title;
  if (page === 'settings') {
   const h1 = document.createElement('h1');
   h1.textContent = title;
   h1.className = 'zc-sr-only';
   view.before(h1);
  }
  ensureMobileTabBar();
  observer.disconnect();
 }
 const observer = new MutationObserver(build);
 observer.observe(document.documentElement, { subtree: true, childList: true });
 if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build, { once: true });
 else build();
})();
