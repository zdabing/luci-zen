'use strict';
'require baseclass';
'require rpc';

const callStatus = rpc.declare({ object: 'zen.traffic', method: 'getStatus' });
const callDevices = rpc.declare({ object: 'zen.traffic', method: 'getDevices' });
const callP2pUsage = rpc.declare({ object: 'zen.traffic', method: 'getP2pUsage' });
const callGetGlobal = rpc.declare({ object: 'zen.traffic', method: 'getP2pGlobal', reject: true });
const callSetGlobal = rpc.declare({ object: 'zen.traffic', method: 'setP2pGlobal', params: ['json'], reject: true });
const callSetPolicy = rpc.declare({ object: 'zen.traffic', method: 'setP2pPolicy', params: ['json'], reject: true });
const callGetDomains = rpc.declare({ object: 'zen.traffic', method: 'getP2pDomains', reject: true });
const callSetDomains = rpc.declare({ object: 'zen.traffic', method: 'setP2pDomains', params: ['json'], reject: true });
const callAccess = rpc.declare({ object: 'session', method: 'access', params: ['scope', 'object', 'function'], reject: true });

const accessCache = new Map();
const unwrap = raw => (raw && typeof raw.json === 'string' ? JSON.parse(raw.json) : raw);
const checked = raw => {
	const v = unwrap(raw);
	if (!v || v.ok !== true) throw Error(v?.error || 'failed');
	return v;
};

const ERRORS = {
	p2p_offload_or_interface_unavailable: '启用前请关闭防火墙流量分载（Flow Offloading），并检查流量服务的采集接口。',
	invalid_p2p_bypass: '请输入有效的远端 IP 地址或 CIDR 前缀，最多 8 条。',
	invalid_p2p_policy: '空闲超时须为 30 至 600 秒的整数，放行规则最多 8 条。',
	p2p_storage_failed: '保存失败，已恢复原 P2P 策略。',
	p2p_rollback_failed: '恢复原策略失败，请检查流量服务。',
	p2p_apply_failed: '无法更新内核 P2P 策略。',
	invalid_p2p_domains: '请输入有效域名，每行一个，最多 16 个。',
	p2p_domains_storage_failed: '保存域名失败，请检查流量服务。',
	p2p_domain_resolve_failed: '域名解析失败，已保留上次的放行地址。',
	p2p_domain_resolve_timeout: '域名解析超时，已保留上次的放行地址。'
};

function canWrite(method) {
	let pending = accessCache.get(method);
	if (!pending) {
		pending = callAccess('ubus', 'zen.traffic', method)
			.then(res => res === true || res?.access === true)
			.catch(() => { accessCache.delete(method); return false; });
		accessCache.set(method, pending);
	}
	return pending;
}

function validMac(mac) {
	return typeof mac === 'string' && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(mac);
}

return baseclass.extend({
	mount() {
		const root = E('div', { class: 'zen-p2p-global' });

		const masterInput = E('input', { type: 'checkbox', 'aria-label': '启用全网 P2P 拦截' });
		const masterLabel = E('label', { class: 'zen-notify-toggle' }, [masterInput, E('span', {}, '启用全网 P2P 拦截')]);
		const masterBox = E('div', { class: 'cbi-section zc-master' }, masterLabel);

		const modeButtons = new Map();
		const modeBar = E('div', { class: 'zen-segmented zen-p2p-global-modes', role: 'group', 'aria-label': '全网 P2P 控制模式' });
		for (const [value, label] of [['off', '关闭'], ['observe', '仅观察'], ['enforce', '拦截冲突节点']]) {
			const btn = E('button', { type: 'button', 'aria-pressed': 'false' }, label);
			btn.dataset.mode = value;
			modeButtons.set(value, btn);
			modeBar.append(btn);
		}

		const droppedVal = E('strong', {}, '—');
		const conflictsVal = E('strong', {}, '—');
		const devicesVal = E('strong', {}, '—');
		const analysisLink = E('a', { class: 'zen-p2p-global-link', href: L.url('admin', 'zen', 'analysis') }, '查看分析明细 ›');
		const summary = E('div', { class: 'zen-p2p-global-summary' }, [
			E('div', { class: 'zen-p2p-global-stat' }, [E('span', {}, '今日拦截'), droppedVal]),
			E('div', { class: 'zen-p2p-global-stat' }, [E('span', {}, '今日冲突'), conflictsVal]),
			E('div', { class: 'zen-p2p-global-stat' }, [E('span', {}, '已启用设备'), devicesVal]),
			analysisLink
		]);

		const hint = E('p', { class: 'zen-p2p-global-hint', hidden: true });
		const statusMsg = E('p', { class: 'zen-p2p-global-msg', role: 'status', 'aria-live': 'polite' });

		const idleInput = E('input', { type: 'number', min: 30, max: 600, step: 1, value: 120, 'aria-label': '空闲超时（秒）' });
		const bypassArea = E('textarea', { rows: 2, maxlength: 512, placeholder: '例如：\n8.8.8.8/32\n2001:db8::/32', 'aria-label': '远端 IP / CIDR 放行' });
		const advSave = E('button', { type: 'button', class: 'cbi-button cbi-button-action' }, '保存高级参数');

		const domainArea = E('textarea', { rows: 2, maxlength: 1024, placeholder: '每行一个域名，最多 16 个', 'aria-label': '全局域名白名单' });
		const domainSave = E('button', { type: 'button', class: 'cbi-button' }, '保存域名白名单');
		const domainStatus = E('p', { class: 'zen-p2p-global-msg', role: 'status', 'aria-live': 'polite' });

		const advanced = E('details', { class: 'zen-p2p-settings-adv' }, [
			E('summary', {}, '高级参数与全局域名白名单'),
			E('div', { class: 'zen-p2p-adv-body' }, [
				E('div', { class: 'zen-p2p-adv-grid' }, [
					E('label', { class: 'zen-p2p-adv-field' }, [
						E('span', {}, '空闲超时（秒）'),
						idleInput,
						E('small', {}, '30–600 秒，默认 120 秒')
					]),
					E('label', { class: 'zen-p2p-adv-field' }, [
						E('span', {}, '远端 IP / CIDR 放行'),
						bypassArea,
						E('small', {}, '每行一条，最多 8 条')
					])
				]),
				E('div', { class: 'zen-p2p-adv-actions' }, advSave),
				E('div', { class: 'zen-p2p-adv-domains' }, [
					E('label', { class: 'zen-p2p-adv-field' }, [
						E('span', {}, '全局域名白名单'),
						domainArea,
						E('small', {}, '对所有设备生效，后台每 300 秒解析放行，最多 16 个域名')
					]),
					E('div', { class: 'zen-p2p-adv-actions' }, [domainStatus, domainSave])
				])
			])
		]);

		root.append(masterBox, modeBar, summary, hint, statusMsg, advanced);

		let supportsGlobal = false;
		let writable = false;
		let domainsWritable = false;
		let busy = false;
		let currentPolicy = { mode: 'off', idle_seconds: 120, bypass: [] };
		let knownMacs = [];
		let lastEnforceable = true;

		function lock() {
			const disabled = busy || !writable;
			masterInput.disabled = disabled;
			for (const btn of modeButtons.values()) btn.disabled = disabled;
			idleInput.disabled = disabled;
			bypassArea.disabled = disabled;
			advSave.disabled = disabled;
			domainArea.disabled = busy || !domainsWritable;
			domainSave.disabled = busy || !domainsWritable;
		}

		function setMessage(node, text, isError = false) {
			node.textContent = text || '';
			node.classList.toggle('is-error', !!isError);
		}

		function syncControls() {
			const mode = currentPolicy.mode || 'off';
			masterInput.checked = mode !== 'off';
			for (const [value, btn] of modeButtons) {
				btn.setAttribute('aria-pressed', String(value === mode));
			}
			idleInput.value = Number.isInteger(currentPolicy.idle_seconds) ? currentPolicy.idle_seconds : 120;
			bypassArea.value = Array.isArray(currentPolicy.bypass) ? currentPolicy.bypass.join('\n') : '';

			if (!lastEnforceable) {
				hint.hidden = false;
				hint.textContent = ERRORS.p2p_offload_or_interface_unavailable;
				hint.classList.add('is-warn');
			} else if (mode === 'enforce') {
				hint.hidden = false;
				hint.textContent = '开启拦截可能影响游戏、通话和组网 VPN；单设备可在首页设备详情中单独放行或关闭。';
				hint.classList.remove('is-warn');
			} else if (mode === 'observe') {
				hint.hidden = false;
				hint.textContent = '仅观察模式只统计多节点 UDP 冲突，不实际丢包；可在首页设备详情中查看或单独调整。';
				hint.classList.remove('is-warn');
			} else {
				hint.hidden = true;
				hint.classList.remove('is-warn');
			}
		}

		function drawSummary(usageData, devicesData, globalData) {
			const todayRow = (usageData?.days || []).find(r => r.date === usageData.today);
			const dropped = Number(todayRow ? todayRow.dropped : usageData?.total?.dropped) || 0;
			const conflicts = Number(todayRow ? todayRow.conflicts : usageData?.total?.conflicts) || 0;
			droppedVal.textContent = dropped.toLocaleString() + ' 包';
			conflictsVal.textContent = conflicts.toLocaleString() + ' 次';

			const devList = Array.isArray(devicesData?.dev) ? devicesData.dev : [];
			const totalDevs = devList.length;
			let activeCount = 0;
			if (supportsGlobal && globalData) {
				const overrides = new Map();
				if (globalData.overrides && typeof globalData.overrides === 'object') {
					for (const [mac, policy] of Object.entries(globalData.overrides)) {
						if (validMac(mac) && policy) overrides.set(mac.toLowerCase(), policy);
					}
				}
				const globalMode = currentPolicy.mode || 'off';
				if (totalDevs > 0) {
					for (const d of devList) {
						const mac = validMac(d?.mac) ? d.mac.toLowerCase() : '';
						const effectiveMode = (mac && overrides.get(mac)?.mode) || globalMode;
						if (effectiveMode && effectiveMode !== 'off') activeCount++;
					}
				} else if (globalMode === 'off') {
					for (const policy of overrides.values()) {
						if (policy.mode && policy.mode !== 'off') activeCount++;
					}
				}
			} else {
				activeCount = (usageData?.devices || []).filter(d => d && (d.mode === 'enforce' || d.mode === 'observe')).length;
			}
			devicesVal.textContent = totalDevs > 0 ? `${activeCount} / ${totalDevs} 台` : `${activeCount} 台`;
		}

		function collectPolicy(modeOverride) {
			const seconds = Number(idleInput.value);
			const bypass = bypassArea.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
			if (!Number.isInteger(seconds) || seconds < 30 || seconds > 600 || bypass.length > 8) {
				throw Error('invalid_p2p_policy');
			}
			return {
				mode: modeOverride ?? currentPolicy.mode ?? 'off',
				idle_seconds: seconds,
				bypass
			};
		}

		async function loadDomains(saved = false) {
			try {
				const [value, perm] = await Promise.all([callGetDomains().then(checked), canWrite('setP2pDomains')]);
				if (!root.isConnected) return;
				domainsWritable = perm;
				domainArea.value = (value.domains || []).join('\n');
				if (value.error) {
					setMessage(domainStatus, ERRORS[value.error] || ERRORS.p2p_domain_resolve_failed, true);
				} else if (saved) {
					setMessage(domainStatus, '域名白名单已保存，后台将自动解析并写入内核放行表。', false);
				} else if (value.domains?.length) {
					setMessage(domainStatus, `已配置 ${value.domains.length} 个域名 · 已解析 ${Number(value.resolved_count) || 0} 个地址`, false);
				} else {
					setMessage(domainStatus, '', false);
				}
			} catch (err) {
				domainsWritable = false;
				setMessage(domainStatus, ERRORS[err?.message] || '无法加载全局域名白名单。', true);
			} finally {
				lock();
			}
		}

		async function refreshState() {
			const status = await callStatus().catch(() => null);
			supportsGlobal = status?.p2p_global === true;

			const [devicesRes, usageRes, globalRes, perm] = await Promise.all([
				callDevices().catch(() => ({ dev: [] })),
				callP2pUsage().then(unwrap).catch(() => null),
				supportsGlobal ? callGetGlobal().then(checked).catch(() => null) : Promise.resolve(null),
				canWrite(supportsGlobal ? 'setP2pGlobal' : 'setP2pPolicy')
			]);
			if (!root.isConnected) return;
			writable = perm;

			const macSet = new Set();
			for (const d of (devicesRes?.dev || [])) {
				if (validMac(d?.mac)) macSet.add(d.mac.toLowerCase());
			}
			for (const d of (usageRes?.devices || [])) {
				if (validMac(d?.mac)) macSet.add(d.mac.toLowerCase());
			}
			knownMacs = [...macSet];

			if (supportsGlobal && globalRes) {
				currentPolicy = globalRes.policy || { mode: 'off', idle_seconds: 120, bypass: [] };
				lastEnforceable = globalRes.enforceable !== false;
			} else {
				const activeDevs = (usageRes?.devices || []).filter(d => d && d.mode && d.mode !== 'off');
				const enforceDevs = activeDevs.filter(d => d.mode === 'enforce');
				const observeDevs = activeDevs.filter(d => d.mode === 'observe');
				const mode = enforceDevs.length ? 'enforce' : (observeDevs.length ? 'observe' : 'off');
				const sampleIdle = activeDevs[0]?.idle_seconds;
				currentPolicy = {
					mode,
					idle_seconds: Number.isInteger(sampleIdle) ? sampleIdle : (currentPolicy.idle_seconds || 120),
					bypass: currentPolicy.bypass || []
				};
				lastEnforceable = true;
			}

			syncControls();
			drawSummary(usageRes, devicesRes, globalRes);
			if (!writable) {
				setMessage(statusMsg, '当前账号缺少设备管理权限，仅可查看状态。', true);
			}
		}

		async function applyPolicy(nextMode, opts = {}) {
			if (busy || !writable) return;
			const resetOverrides = opts.resetOverrides !== false;
			let nextPolicy;
			try {
				nextPolicy = collectPolicy(nextMode);
			} catch (err) {
				setMessage(statusMsg, ERRORS[err.message] || ERRORS.invalid_p2p_policy, true);
				syncControls();
				return;
			}

			busy = true;
			lock();
			setMessage(statusMsg, '正在应用 P2P 策略…', false);

			try {
				if (supportsGlobal) {
					const saved = checked(await callSetGlobal(JSON.stringify({ policy: nextPolicy, reset_overrides: resetOverrides })));
					currentPolicy = saved.policy || nextPolicy;
					setMessage(statusMsg, !resetOverrides
						? '已保存全网高级参数（保留单设备已有例外）。'
						: currentPolicy.mode === 'off'
							? '已关闭全网 P2P 拦截。'
							: currentPolicy.mode === 'observe'
								? '已开启全网 P2P 仅观察模式（所有设备及新接入设备均自动生效）。'
								: '已开启全网 P2P 拦截（所有设备及新接入设备均自动生效）。', false);
				} else {
					const devicesRes = await callDevices().catch(() => ({ dev: [] }));
					const usageRes = await callP2pUsage().then(unwrap).catch(() => null);
					const macSet = new Set(knownMacs);
					for (const d of (devicesRes?.dev || [])) {
						if (validMac(d?.mac)) macSet.add(d.mac.toLowerCase());
					}
					for (const d of (usageRes?.devices || [])) {
						if (validMac(d?.mac)) macSet.add(d.mac.toLowerCase());
					}
					const targets = [...macSet];
					if (!targets.length) {
						currentPolicy = nextPolicy;
						setMessage(statusMsg, '当前暂无已发现的局域网设备。', false);
					} else {
						let okCount = 0;
						let firstErr = '';
						const batchSize = 6;
						for (let i = 0; i < targets.length; i += batchSize) {
							const batch = targets.slice(i, i + batchSize);
							const results = await Promise.allSettled(
								batch.map(mac => callSetPolicy(JSON.stringify({ mac, policy: nextPolicy })).then(checked))
							);
							for (const r of results) {
								if (r.status === 'fulfilled') okCount++;
								else if (!firstErr) firstErr = r.reason?.message || 'failed';
							}
						}
						if (okCount === 0 && firstErr) throw Error(firstErr);
						currentPolicy = nextPolicy;
						if (okCount === targets.length) {
							setMessage(statusMsg, `已应用到当前全部 ${targets.length} 台设备（重编升级后台后新连入设备也将自动生效）。`, false);
						} else {
							setMessage(statusMsg, `部分设备更新失败（成功 ${okCount} / ${targets.length} 台）。`, true);
						}
					}
				}
				await refreshState();
			} catch (err) {
				setMessage(statusMsg, ERRORS[err?.message] || '保存 P2P 设置失败，请重试。', true);
				syncControls();
			} finally {
				busy = false;
				lock();
			}
		}

		masterInput.addEventListener('change', () => {
			applyPolicy(masterInput.checked ? 'enforce' : 'off');
		});

		for (const [value, btn] of modeButtons) {
			btn.addEventListener('click', () => {
				if (value === currentPolicy.mode && statusMsg.textContent === '') return;
				applyPolicy(value);
			});
		}

		advSave.addEventListener('click', () => {
			applyPolicy(currentPolicy.mode || 'off', { resetOverrides: false });
		});

		domainSave.addEventListener('click', async () => {
			if (busy || !domainsWritable) return;
			const domains = domainArea.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
			if (domains.length > 16) {
				setMessage(domainStatus, ERRORS.invalid_p2p_domains, true);
				return;
			}
			busy = true;
			lock();
			try {
				checked(await callSetDomains(JSON.stringify({ domains })));
				await loadDomains(true);
			} catch (err) {
				setMessage(domainStatus, ERRORS[err?.message] || '无法保存全局域名白名单。', true);
			} finally {
				busy = false;
				lock();
			}
		});

		(async () => {
			busy = true;
			lock();
			try {
				await Promise.all([refreshState(), loadDomains(false)]);
			} catch {
				setMessage(statusMsg, '无法加载 P2P 控制配置，请确认 zen-traffic 服务已运行。', true);
			} finally {
				busy = false;
				lock();
			}
		})();

		return root;
	}
});
