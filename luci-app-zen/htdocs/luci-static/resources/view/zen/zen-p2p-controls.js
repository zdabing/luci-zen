'use strict';
'require baseclass';
'require rpc';
'require view.zen.zen-select as picker';
const get=rpc.declare({object:'zen.traffic',method:'getP2pPolicy',params:['mac'],reject:true});
const set=rpc.declare({object:'zen.traffic',method:'setP2pPolicy',params:['json'],reject:true});
const getDomains=rpc.declare({object:'zen.traffic',method:'getP2pDomains',reject:true});
const setDomains=rpc.declare({object:'zen.traffic',method:'setP2pDomains',params:['json'],reject:true});
const access=rpc.declare({object:'session',method:'access',params:['scope','object','function'],reject:true});
const accessCache=new Map();
const policyCache=new Map();
const policyInflight=new Map();
const PREFETCH_TTL=15000;
let domainsCache=null;
const canWrite=method=>{
 let pending=accessCache.get(method);
 if(!pending){
  pending=access('ubus','zen.traffic',method)
   .then(result=>result===true||result?.access===true)
   .catch(()=>{accessCache.delete(method);return false;});
  accessCache.set(method,pending);
 }
 return pending;
};
const unwrap=raw=>raw&&typeof raw.json==='string'?JSON.parse(raw.json):raw;
const checked=raw=>{const v=unwrap(raw);if(!v||v.ok!==true)throw Error(v?.error||'failed');return v;};
function fetchPolicy(mac,force=false){
 const key=String(mac||'').toLowerCase();
 if(!force&&policyInflight.has(key))return policyInflight.get(key);
 const req=get(mac).then(checked).then(value=>{
  if(key)policyCache.set(key,{value,ts:Date.now()});
  return value;
 }).finally(()=>{policyInflight.delete(key);});
 if(key)policyInflight.set(key,req);
 return req;
}
const modes = { off: _('Off'), observe: _('Observe only'), enforce: _('Block conflicting peers') };
const errors={
 p2p_offload_or_interface_unavailable:_('Disable flow offloading and check the traffic interfaces before enabling P2P control.'),
 invalid_p2p_bypass:_('Enter up to eight valid remote IP addresses or CIDR prefixes.'),
 invalid_p2p_policy:_('Use an idle timeout between 30 and 600 seconds and at most eight exceptions.'),
 p2p_storage_failed:_('Saving failed. The previous P2P policy was restored.'),
 p2p_rollback_failed:_('Restoring the previous policy failed. Check the traffic service.'),
 p2p_apply_failed:_('The kernel P2P policy could not be updated.'),
 invalid_p2p_domains:_('Enter up to sixteen valid domain names, one per line.'),
 p2p_domains_storage_failed:_('Saving domains failed. Check the traffic service.'),
 p2p_domain_resolve_failed:_('Domain resolution failed. The previous exceptions are kept.'),
 p2p_domain_resolve_timeout:_('Domain resolution timed out. The previous exceptions are kept.')
};
function packetCount(value) {
 return Number.isFinite(value) && value >= 0 ? _('%s packets').format(value.toLocaleString()) : '—';
}

function drawMetric(field, value) {
 if (!Number.isFinite(value) || value < 0) {
  field.textContent = '—';
  return;
 }
 const [prefix, suffix] = _('%s packets').split('%s');
 const parts = [prefix && E('small', {}, prefix), E('span', {}, value.toLocaleString()), suffix && E('small', {}, suffix)];
 field.replaceChildren(...parts.filter(Boolean));
}

return baseclass.extend({
 prefetch(mac) {
  const key = String(mac || '').toLowerCase();
  if (!key) return;
  const cached = policyCache.get(key);
  if (!cached || Date.now() - cached.ts >= PREFETCH_TTL) {
   fetchPolicy(mac, false).catch(() => {});
  }
  canWrite('setP2pPolicy').catch(() => {});
 },
 mount(host, mac) {
  const key = String(mac || '').toLowerCase();
  const root = E('section', { class: 'zen-p2p-controls' });
  const modeStatus = E('span', { class: 'zen-p2p-mode' }, '—');
  const shieldSvg = (() => {
   const ns = 'http://www.w3.org/2000/svg', s = document.createElementNS(ns, 'svg');
   s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('width', '16'); s.setAttribute('height', '16');
   s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
   s.setAttribute('stroke-width', '1.9'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
   s.setAttribute('aria-hidden', 'true');
   for (const d of ['M12 3 5 6v6c0 4.5 3 7.7 7 9 4-1.3 7-4.5 7-9V6l-7-3Z', 'm9.5 12 1.8 1.8 3.4-3.6']) {
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); s.append(p);
   }
   return s;
  })();
  const heading = E('div', { class: 'rf-detail-section-head zen-p2p-head' }, [
   E('div', { class: 'zen-p2p-title-wrap' }, [
    E('span', { class: 'zen-p2p-icon', 'aria-hidden': 'true' }, shieldSvg),
    E('h3', {}, _('P2P control'))
   ]),
   modeStatus
  ]);
  const droppedLabel = E('dt', {}, _('Blocked today')), dropped = E('dd', {}, '—');
  const conflictsLabel = E('dt', {}, _('Conflicts today')), conflicts = E('dd', {}, '—');
  const passedLabel = E('dt', {}, '已放行'), passed = E('dd', {}, '—');
  const stats = E('dl', { class: 'zen-p2p-stats zen-p2p-stats-3' }, [
   E('div', { class: 'zen-p2p-conflict-stat' }, [conflictsLabel, conflicts]),
   E('div', { class: 'zen-p2p-blocked-stat' }, [droppedLabel, dropped]),
   E('div', { class: 'zen-p2p-passed-stat' }, [passedLabel, passed])
  ]);

  let writable = false, domainsWritable = false, busy = false, dirty = false, domainsLoaded = false, policy = null;
  const mode = E('select', { 'aria-label': _('P2P control mode'), hidden: true }, Object.entries(modes).map(([value, label]) => E('option', { value }, label)));
  const segBar = E('div', { class: 'zen-p2p-seg-bar', role: 'group', 'aria-label': _('P2P control mode') });
  const segButtons = new Map();
  for (const [value, label] of Object.entries(modes)) {
   const segBtn = E('button', { type: 'button', 'aria-pressed': 'false' }, label);
   segBtn.dataset.modeValue = value;
   segBtn.addEventListener('click', () => {
    if (mode.disabled || mode.value === value) return;
    dirty = true;
    mode.value = value;
    mode.dispatchEvent(new Event('change', { bubbles: true }));
   });
   segButtons.set(value, segBtn);
   segBar.append(segBtn);
  }
  const syncSegButtons = () => {
   const ready = !!policy;
   segBar.classList.toggle('is-loading', !ready);
   for (const [val, btn] of segButtons) {
    btn.setAttribute('aria-pressed', String(ready && mode.value === val));
    btn.disabled = !!mode.disabled;
   }
  };
  const idle = E('input', { type: 'number', min: 30, max: 600, step: 1, value: 120, 'aria-label': _('Idle timeout · seconds') });
  const bypass = E('textarea', { rows: 2, maxlength: 512, 'aria-label': _('Remote IP / CIDR exceptions') });
  idle.addEventListener('input', () => { dirty = true; });
  bypass.addEventListener('input', () => { dirty = true; });
  const status = E('p', { role: 'status', class: 'rf-detail-message' });
  const risk = E('p', { class: 'zen-p2p-hint', hidden: true }, _('Blocking can affect games, calls and mesh VPNs.'));
  const save = E('button', { type: 'submit', class: 'rf-detail-save' }, _('Save'));
  const refresh = E('button', { type: 'button', class: 'rf-detail-reset' }, _('Reload'));
  const domainArea = E('textarea', { rows: 2, maxlength: 1024, 'aria-label': _('Domain whitelist') });
  const domainStatus = E('p', { role: 'status', class: 'rf-detail-message' });
  const domainSave = E('button', { type: 'button' }, _('Save domains'));
  const domainSection = E('details', { class: 'zen-p2p-domains' }, [
   E('summary', {}, _('Global domain whitelist')),
   E('p', { class: 'zen-p2p-hint' }, _('Applies to all devices. One domain per line, up to sixteen.')),
   domainArea, E('div', { class: 'rf-detail-form-actions' }, domainSave), domainStatus
  ]);
  const diagnostics = E('dl', { class: 'zen-p2p-stats zen-p2p-diagnostics' });
  const diagnosticValues = new Map();
  for (const [key, label] of [['bypassed', _('Exceptions')], ['skipped', _('Skipped packets')], ['capacity', _('Capacity misses')]]) {
   const value = E('dd', {}, '—');
   diagnosticValues.set(key, value);
   diagnostics.append(E('div', {}, [E('dt', {}, label), value]));
  }
  const advanced = E('details', { class: 'zen-p2p-advanced' }, [
   E('summary', {}, _('Advanced settings')),
   E('div', { class: 'rf-detail-fields' }, [
    E('label', {}, [E('span', {}, _('Idle timeout · seconds')), idle]),
    E('label', {}, [E('span', {}, _('Remote IP / CIDR exceptions')), bypass,
     E('small', { class: 'zen-p2p-hint' }, _('One IP or prefix per line, up to eight.'))])
   ]), diagnostics, domainSection
  ]);
  const form = E('form', { class: 'rf-detail-editor zen-p2p-editor zen-p2p-inline-form', novalidate: true }, [
   segBar, mode, risk, stats, advanced, E('div', { class: 'rf-detail-form-actions' }, [refresh, save]), status
  ]);
  root.append(heading, form);
  host.append(root);

  function lock() {
   save.disabled = busy || !writable || !policy;
   refresh.disabled = busy;
   for (const field of [mode, idle, bypass]) field.disabled = save.disabled;
   syncSegButtons();
   domainSave.disabled = domainArea.disabled = busy || !domainsWritable;
  }
  function drawStats(value) {
   const historical = Object.hasOwn(value, 'today_stats');
   const counts = historical ? value.today_stats : value.stats;
   droppedLabel.textContent = historical ? _('Blocked today') : _('Blocked this run');
   conflictsLabel.textContent = historical ? _('Conflicts today') : _('Conflicts this run');
   drawMetric(dropped, counts?.dropped);
   drawMetric(conflicts, counts?.conflicts);
   drawMetric(passed, counts?.bypassed);
   for (const [key, field] of diagnosticValues) field.textContent = packetCount(counts?.[key]);
  }
  function syncRisk() {
   syncSegButtons();
   risk.hidden = !policy || mode.value !== 'enforce' || policy?.mode === 'enforce';
  }
  function applyPolicy(value, inherited = false) {
   policy = value;
   modeStatus.textContent = (modes[value.mode] || '—') + (inherited ? ' · 跟随全局' : '');
   mode.value = value.mode;
   idle.value = value.idle_seconds;
   bypass.value = value.bypass.join('\n');
   syncRisk();
  }
  function renderDomains(value, saved = false) {
   domainArea.value = value.domains.join('\n');
   if (value.error) domainStatus.textContent = errors[value.error] || _('Domain refresh failed. The previous exceptions are kept.');
   else if (saved) domainStatus.textContent = _('Domain whitelist saved.');
   else domainStatus.textContent = value.domains.length ?
    _('Whitelist: %s domains · %s resolved addresses').format(value.domains.length, Number(value.resolved_count) || 0) : '';
  }
  async function loadDomains(saved = false) {
   if (domainsCache && !saved) renderDomains(domainsCache, false);
   try {
    const [value, permission] = await Promise.all([getDomains().then(checked), canWrite('setP2pDomains')]);
    if (!root.isConnected) return;
    domainsLoaded = true;
    domainsCache = value;
    domainsWritable = permission;
    renderDomains(value, saved);
   } catch (error) {
    domainsWritable = false;
    domainStatus.textContent = errors[error?.message] || _('Domain whitelist could not be loaded.');
   } finally { lock(); }
  }
  function ensureDomains() {
   if (domainsLoaded) return;
   loadDomains();
  }
  advanced.addEventListener('toggle', () => { if (advanced.open) ensureDomains(); });
  domainSection.addEventListener('toggle', () => { if (domainSection.open) ensureDomains(); });
  async function load(opts = {}) {
   const force = !!opts.force, silent = !!opts.silent;
   if (busy) return;
   if (!silent) { busy = true; lock(); }
   let lastPolicy = null;
   const permReq = canWrite('setP2pPolicy').then(permission => {
    if (!root.isConnected) return;
    writable = permission;
    if (!writable) status.textContent = _('Device management permission is required.');
    else if (lastPolicy?.enforceable === false) status.textContent = _('Offloading or unavailable interfaces can bypass P2P control.');
    else if (status.textContent === _('Device management permission is required.')) status.textContent = '';
    lock();
   });
   try {
    const value = await fetchPolicy(mac, force);
    if (!root.isConnected) return;
    lastPolicy = value;
    if (!silent || !dirty || force) {
     applyPolicy(value.policy, value.inherited === true);
     dirty = false;
    }
    drawStats(value);
    if (writable) {
     status.textContent = value.enforceable === false ? _('Offloading or unavailable interfaces can bypass P2P control.') : '';
    }
   } catch {
    if (!policy) {
     modeStatus.textContent = _('Unavailable');
     status.textContent = _('Unable to load P2P settings.');
    }
   } finally {
    if (!silent) busy = false;
    lock();
    permReq.catch(() => {});
   }
  }
  async function savePolicy(event) {
   event.preventDefault();
   if (busy || !policy || !writable) return;
   const seconds = Number(idle.value);
   const rules = bypass.value.split(/\r?\n/).map(rule => rule.trim()).filter(Boolean);
   if (!Number.isInteger(seconds) || seconds < 30 || seconds > 600 || rules.length > 8) {
    status.textContent = errors.invalid_p2p_policy;
    return;
   }
   busy = true; lock(); status.textContent = '';
   try {
    const saved = checked(await set(JSON.stringify({ mac, policy: { mode: mode.value, idle_seconds: seconds, bypass: rules } })));
    dirty = false;
    const isInherited = saved.inherited === true;
    if (key) {
     const prev = policyCache.get(key)?.value || {};
     policyCache.set(key, { value: { ...prev, ...saved, policy: saved.policy, inherited: isInherited }, ts: Date.now() });
    }
    applyPolicy(saved.policy, isInherited);
    status.textContent = _('P2P settings saved.');
   } catch (error) {
    status.textContent = errors[error?.message] || _('Unable to save P2P settings.');
   } finally { busy = false; lock(); }
  }
  domainSave.addEventListener('click', async () => {
   if (busy || !domainsWritable) return;
   const domains = domainArea.value.split(/\r?\n/).map(domain => domain.trim()).filter(Boolean);
   if (domains.length > 16) { domainStatus.textContent = errors.invalid_p2p_domains; return; }
   busy = true; lock();
   try {
    checked(await setDomains(JSON.stringify({ domains })));
    await loadDomains(true);
   } catch (error) {
    domainStatus.textContent = errors[error?.message] || _('Domain whitelist could not be saved.');
   } finally { busy = false; lock(); }
  });
  mode.addEventListener('change', syncRisk);
  refresh.addEventListener('click', () => load({ force: true }));
  form.addEventListener('submit', savePolicy);
  const cached = key ? policyCache.get(key) : null;
  if (cached) {
   applyPolicy(cached.value.policy, cached.value.inherited === true);
   drawStats(cached.value);
  } else {
   modeStatus.textContent = '加载中…';
   syncSegButtons();
  }
  load({ silent: !!cached });
  return root;
 }
});
