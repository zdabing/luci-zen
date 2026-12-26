'use strict';
'require baseclass';
'require rpc';
'require poll';
'require view.zen.zen-devices as devicesModule';
'require view.zen.zen-format as fmt';
'require view.zen.zen-wan-share as shares';
'require view.zen.zen-conntrack-modal as conntrackModal';

const callStatus = rpc.declare({ object: 'zen.traffic', method: 'getStatus' });
const callP2pUsage = rpc.declare({ object: 'zen.traffic', method: 'getP2pUsage' });
const el = (tag, cls, text) => {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (text != null) n.textContent = text;
	return n;
};

const ICON_PATHS = {
	router: ['M2 9h12v5H2z', 'M5 9V5.5M11 9V4M4.5 11.5h.01M7.5 11.5h.01M10.5 11.5h1'],
	pulse: ['M1.5 8.5h2.5l2-4.5 3 8 2-3.5h3.5'],
	devices: ['M2 3h8.5v6.5H2z', 'M4.5 12h4', 'M11.5 6h3v7h-3z'],
	cpu: ['M4 4h8v8H4z', 'M6.5 6.5h3v3h-3zM6 2v2M10 2v2M6 12v2M10 12v2M2 6h2M2 10h2M12 6h2M12 10h2'],
	ram: ['M2 5h12v6H2z', 'M5 8V6.5M8 8V6.5M11 8V6.5M4.5 11v2M8 11v2M11.5 11v2'],
	temp: ['M9.5 9.2V3.5a1.5 1.5 0 0 0-3 0v5.7a2.75 2.75 0 1 0 3 0Z'],
	conn: ['M5.75 4.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z', 'M13.75 4.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z', 'M9.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z', 'M5.5 5.5 7.2 10.3M10.5 5.5 8.8 10.3M5.8 4.5h4.4'],
	dl: ['M8 2.5v8.5', 'M4.5 7.5 8 11l3.5-3.5', 'M3 13.5h10'],
	ul: ['M8 11V2.5', 'M4.5 6 8 2.5 11.5 6', 'M3 13.5h10'],
	chart: ['M3 13V8.5M8 13V4M13 13V6.5'],
	shield: ['M8 2 3 4v3.8c0 3.1 2.1 5.3 5 6.2 2.9-.9 5-3.1 5-6.2V4L8 2Z', 'm6 8 1.4 1.4L10.3 6.5'],
	search: ['M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z', 'm14 14-3.4-3.4'],
	sync: ['M2.5 8a5.5 5.5 0 0 1 9.5-3.8l1.2 1.2', 'M13.5 2.8v2.8h-2.8', 'M13.5 8a5.5 5.5 0 0 1-9.5 3.8l-1.2-1.2', 'M2.5 13.2v-2.8h2.8'],
	warn: ['M8 2.2 14.3 13a.8.8 0 0 1-.7 1.2H2.4a.8.8 0 0 1-.7-1.2L8 2.2Z', 'M8 6.5v3.5', 'M8 12h.01'],
	port: ['M2.5 3.5h11a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-3.2l-.9 1.5H6.6l-.9-1.5H2.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Z', 'M5 6v2.2M7 6v2.2M9 6v2.2M11 6v2.2'],
	clock: ['M8 2.2a5.8 5.8 0 1 0 0 11.6A5.8 5.8 0 0 0 8 2.2Z', 'M8 5v3.2l2.1 1.3'],
	globe: ['M8 1.8a6.2 6.2 0 1 0 0 12.4A6.2 6.2 0 0 0 8 1.8Z', 'M1.8 8h12.4', 'M8 1.8c1.8 1.8 2.6 3.9 2.6 6.2S9.8 12.4 8 14.2C6.2 12.4 5.4 10.3 5.4 8S6.2 3.6 8 1.8Z']
};

function svgIcon(name, cls) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.7');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	if (cls) svg.setAttribute('class', cls);
	for (const d of (ICON_PATHS[name] || ICON_PATHS.chart)) {
		const p = document.createElementNS(ns, 'path');
		p.setAttribute('d', d);
		svg.append(p);
	}
	return svg;
}

const compactBytes = b => fmt.fmtBytes(b).replace(/\s+([KMGTPE])B$/i, '$1').replace(/\s+B$/i, 'B');

function splitFormatted(text) {
	const parts = String(text || '').trim().split(/\s+/);
	return [parts[0] || '—', parts.slice(1).join(' ')];
}

function decorateDevices(devices, syncTodayUsage) {
	const head = devices.querySelector('.zen-dash-dev-head');
	const h3 = devices.querySelector('h3');
	if (h3) {
		h3.textContent = '';
		h3.append(svgIcon('devices', 'rf-head-icon'), document.createTextNode('连接设备'));
	}
	const countEl = devices.querySelector('.zen-dash-dev-count');
	if (head && h3) {
		const titleWrap = el('div', 'rf-dev-head-title');
		titleWrap.append(h3);
		if (countEl) titleWrap.append(countEl);
		head.prepend(titleWrap);
	}

	const deviceModel = devicesModule;
	const toolbar = devices.querySelector('.zen-device-toolbar');
	let syncFilterPills = null;
	if (toolbar) {
		const filterSelect = toolbar.querySelector('select:not(.rf-device-sort)');
		const searchInput = toolbar.querySelector('input[type="search"], .zen-device-search');
		if (searchInput && !searchInput.parentElement?.classList.contains('rf-search-wrap')) {
			const wrap = el('div', 'rf-search-wrap');
			searchInput.before(wrap);
			wrap.append(svgIcon('search', 'rf-search-icon'), searchInput);
		}
		if (filterSelect) {
			filterSelect.replaceChildren(...[
				['all', '全部设备'],
				['online', '仅看在线'],
				['active', '正在传输'],
				['wifi', '无线 Wi-Fi'],
				['wired', '有线连接'],
				['offline', '仅看离线']
			].map(([value, label]) => {
				const opt = el('option', '', label);
				opt.value = value;
				return opt;
			}));
			filterSelect.classList.add('rf-hidden-filter-select');
			if (filterSelect.previousElementSibling?.classList.contains('zen-picker')) {
				filterSelect.previousElementSibling.classList.add('rf-hidden-filter-picker');
			}
			filterSelect.value = deviceModel.connection || 'all';
			filterSelect.zenPicker?.refresh();

			if (!devices.querySelector('.rf-dev-quick-pills')) {
				const pills = el('div', 'rf-dev-quick-pills zen-segmented');
				pills.setAttribute('role', 'group');
				pills.setAttribute('aria-label', '快速筛选设备');
				const pillButtons = [];
				for (const [val, label] of [['all', '全部'], ['online', '在线'], ['wifi', '无线'], ['wired', '有线'], ['offline', '离线']]) {
					const b = el('button', '', label);
					b.type = 'button';
					b.dataset.filter = val;
					b.setAttribute('aria-pressed', String((deviceModel.connection || 'all') === val));
					b.addEventListener('click', () => {
						filterSelect.value = val;
						filterSelect.zenPicker?.refresh();
						filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
						syncFilterPills?.(val);
					});
					pills.append(b);
					pillButtons.push(b);
				}
				syncFilterPills = activeVal => {
					for (const b of pillButtons) {
						b.setAttribute('aria-pressed', String(b.dataset.filter === activeVal));
					}
				};
				filterSelect.addEventListener('change', () => syncFilterPills(filterSelect.value));
				toolbar.prepend(pills);
			}
		}

		const sortOptions = [
			['day_dl', '按今日下载', true],
			['day_ul', '按今日上传', true],
			['all_total', '按总用量', true],
			['wan_rx_r', '按下载速度', true],
			['wan_tx_r', '按上传速度', true]
		];
		const sorter = el('select', 'rf-device-sort');
		sorter.setAttribute('aria-label', '设备排序');
		for (const [key, label] of sortOptions) {
			const option = el('option', '', label);
			option.value = key;
			sorter.append(option);
		}
		if (!sortOptions.some(entry => entry[0] === deviceModel.sortKey)) {
			deviceModel.setSort('day_dl', true);
		}
		sorter.value = deviceModel.sortKey || 'day_dl';
		sorter.addEventListener('change', () => {
			const chosen = sortOptions.find(entry => entry[0] === sorter.value);
			if (chosen) deviceModel.setSort(chosen[0], chosen[2]);
		});
		toolbar.append(sorter);
		deviceModel.enhanceSelect(sorter);
		if (head) head.after(toolbar);
	}

	const colHead = devices.querySelector('.zen-dash-dev-columns');
	const devList = devices.querySelector('.zen-dash-dev-list');
	if (colHead) {
		colHead.replaceChildren(
			el('span', '', '设备名称'),
			el('span', 'rf-col-sub', 'IP · MAC'),
			el('span', 'rf-col-conn', '连接状态'),
			el('span', 'rf-col-today', '今日流量'),
			el('span', 'rf-col-total', '总用量'),
			el('span', 'rf-col-speeds', '实时速率'),
			el('span', 'rf-col-action', '')
		);
	}
	if (colHead && devList && !devices.querySelector('.rf-device-table')) {
		const tableBox = el('div', 'rf-device-table');
		colHead.before(tableBox);
		tableBox.append(colHead, devList);
	}

	const syncConnPill = row => {
		const connEl = row.querySelector('.zen-dash-dev-conn');
		if (!connEl) return;
		const online = row.dataset.online ? row.dataset.online === '1' : !row.classList.contains('is-offline');
		const labelSpan = connEl.querySelector(':scope > span:not(.rf-conn-pill):not(.rf-status-badge):not(.zen-dash-dev-session)');
		const rawText = (labelSpan?.textContent || '').trim();
		const pill = connEl.querySelector('.rf-conn-pill') || el('span', 'rf-conn-pill');
		if (!pill.parentNode) connEl.prepend(pill);
		let tone = 'is-wifi5';
		let display = rawText || '在线';
		if (!online) {
			tone = 'is-offline';
			display = '离线';
		} else if (/2\.4/i.test(rawText)) {
			tone = 'is-wifi2';
		} else if (/有线|LAN|Wired/i.test(rawText)) {
			tone = 'is-wired';
		}
		const nextClass = 'rf-conn-pill ' + tone;
		if (pill.className !== nextClass) pill.className = nextClass;
		if (pill.textContent !== display) pill.textContent = display;
		const nameDot = row.querySelector('.rf-name-dot');
		const nextDotClass = 'rf-name-dot ' + (online ? 'is-online' : 'is-offline');
		if (nameDot && nameDot.className !== nextDotClass) nameDot.className = nextDotClass;
	};

	let decoratingRows = false;
	const decorateRows = () => {
		if (decoratingRows) return;
		decoratingRows = true;
		try {
		let added = false;
		for (const row of devices.querySelectorAll('.zen-dash-dev-row')) {
			if (row.dataset.rfDecorated === '1') {
				syncConnPill(row);
				continue;
			}
			row.dataset.rfDecorated = '1';
			added = true;

			const iconBox = row.querySelector('.zen-dash-dev-icon');
			const idBox = row.querySelector('.zen-dash-dev-id');
			const nameLine = row.querySelector('.zen-dash-dev-name-line');
			const ipEl = row.querySelector('.zen-dash-dev-ip');
			const macEl = row.querySelector('.zen-dash-dev-mac');
			const connEl = row.querySelector('.zen-dash-dev-conn');

			if (nameLine && !nameLine.querySelector('.rf-name-dot')) {
				const online = row.dataset.online ? row.dataset.online === '1' : !row.classList.contains('is-offline');
				const dot = el('i', 'rf-name-dot ' + (online ? 'is-online' : 'is-offline'));
				const editBtn = nameLine.querySelector('.zen-dash-identity-edit');
				if (editBtn) editBtn.before(dot);
				else nameLine.append(dot);
			}

			const identityWrap = el('div', 'rf-device-identity');
			if (iconBox) identityWrap.append(iconBox);
			if (idBox) identityWrap.append(idBox);

			const sub = el('span', 'rf-device-sub');
			if (ipEl && macEl) sub.append(ipEl, macEl);

			const todayCell = el('span', 'rf-device-today');
			todayCell.append(el('span', 'rf-down', '↓ —'), el('span', 'rf-up', '↑ —'));
			const totalCell = el('span', 'rf-device-total', '—');
			const speeds = el('div', 'rf-device-speeds');
			const dlRate = row.querySelector('.zen-dash-dev-rate.zen-dash-dev-download');
			const ulRate = row.querySelector('.zen-dash-dev-rate.zen-dash-dev-upload');
			for (const rate of [dlRate, ulRate].filter(Boolean)) {
				rate.prepend(el('span', 'rf-rate-arrow', rate.classList.contains('zen-dash-dev-download') ? '↓' : '↑'));
				speeds.append(rate);
			}
			speeds.append(el('span', 'rf-offline-dash', '—'));

			row.prepend(identityWrap);
			if (connEl) {
				connEl.before(sub);
				connEl.after(todayCell, totalCell, speeds);
			} else {
				identityWrap.after(sub, todayCell, totalCell, speeds);
			}
			syncConnPill(row);
		}
		if (added) syncTodayUsage();
		} finally {
			decoratingRows = false;
		}
	};
	decorateRows();
	new MutationObserver(decorateRows).observe(devices, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-online'] });

	const emptyEl = devices.querySelector('.zen-device-empty');
	if (emptyEl && !emptyEl.dataset.rfEnhanced) {
		emptyEl.dataset.rfEnhanced = '1';
		emptyEl.classList.add('zen-state-card');
		const iconWrap = el('div', 'zen-state-icon');
		iconWrap.append(svgIcon('search', 'zen-state-svg'));
		const title = el('strong', 'zen-state-title', '未找到匹配的连接设备');
		const desc = el('p', 'zen-state-desc', '尝试更换搜索关键词，或重置当前的连接筛选条件。');
		const clearBtn = el('button', 'cbi-button zen-state-btn', '清除筛选条件');
		clearBtn.type = 'button';
		clearBtn.addEventListener('click', () => {
			const searchInput = devices.querySelector('.zen-device-toolbar input[type="search"], .zen-device-search');
			if (searchInput) {
				searchInput.value = '';
				searchInput.dispatchEvent(new Event('input', { bubbles: true }));
			}
			const filterSelect = devices.querySelector('.zen-device-toolbar select:not(.rf-device-sort)');
			if (filterSelect) {
				filterSelect.value = 'all';
				filterSelect.zenPicker?.refresh();
				filterSelect.dispatchEvent(new Event('change', { bubbles: true }));
			}
		});
		emptyEl.replaceChildren(iconWrap, title, desc, clearBtn);
	}
}

return baseclass.extend({
	build(dash, model) {
		model.compactChart = true;
		model.lastW = 0;
		dash.dataset.homeLayout = 'split';

		const analysisHref = L.url('admin', 'zen', 'analysis');
		const isPreview = /runtime\.html$/i.test(location.pathname);
		const live = dash.querySelector('.zen-dash-traffic');
		const trend = dash.querySelector('.zen-dash-trend');
		live.classList.add('rf-live');

		const liveHead = live.querySelector('.zen-dash-traffic-head');
		const liveTitle = live.querySelector('h3');
		liveTitle.textContent = '';
		liveTitle.append(svgIcon('pulse', 'rf-head-icon'), document.createTextNode('实时流量'));
		const liveHeadRight = el('div', 'rf-live-actions');
		const liveIfacePill = el('span', 'rf-live-iface');
		liveIfacePill.hidden = true;
		const liveLink = el('a', 'rf-live-link', '分析详情 →');
		liveLink.href = analysisHref;
		liveHeadRight.append(liveIfacePill, liveLink);
		liveHead.append(liveHeadRight);

		/* Keep original telemetry source panels mounted inside hidden details so dashboard.js updates cleanly. */
		const details = el('details', 'rf-system');
		details.append(el('summary', '', '系统与接口详情'));
		const connection = dash.querySelector('.zen-dash-connections');
		const wanStateNode = connection.querySelector('[data-connection="state"]');
		for (const selector of ['.zen-dash-iface-control', '.zen-dash-strip', '.zen-dash-gauges', '.zen-dash-overview', '.zen-dash-interface-totals']) {
			const n = dash.querySelector(selector);
			if (n) details.append(n);
		}
		if (connection) details.append(connection);

		/* Header + Compact Status Strip */
		const homeHeader = el('section', 'rf-home-header');
		const homeTitleBox = el('div', 'rf-home-title-box');
		const homeSubtitle = el('p', 'rf-home-subtitle', '实时网络遥测与设备连接状态');
		homeTitleBox.append(
			el('h1', 'rf-home-h1', '网络概览'),
			homeSubtitle
		);
		const homeCapsules = el('div', 'rf-home-capsules');
		const syncPill = el('span', 'rf-home-pill');
		syncPill.append(svgIcon('sync', 'rf-pill-icon'), el('span', '', '5s 实时同步'));
		const ebpfPill = el('span', 'rf-home-pill is-ok');
		const ebpfDot = el('i', 'rf-pill-dot');
		const ebpfText = el('span', '', 'eBPF 采集检测中…');
		ebpfPill.append(ebpfDot, ebpfText);
		homeCapsules.append(syncPill, ebpfPill);
		homeHeader.append(homeTitleBox, homeCapsules);

		const statusStrip = el('section', 'rf-status-strip');
		statusStrip.setAttribute('aria-label', '运行摘要');
		const stripWan = el('span', 'rf-strip-item rf-strip-wan');
		const stripWanDot = el('i', 'rf-strip-dot');
		const stripWanText = el('span', '', '网络正常');
		stripWan.append(stripWanDot, stripWanText);
		const stripClients = el('span', 'rf-strip-item');
		stripClients.append(svgIcon('devices', 'rf-strip-icon'));
		const stripClientsText = el('span', '', '正在读取设备…');
		stripClients.append(stripClientsText);
		const stripUptime = el('span', 'rf-strip-item');
		stripUptime.append(svgIcon('clock', 'rf-strip-icon'));
		const stripUptimeText = el('span', '', '已运行 —');
		stripUptime.append(stripUptimeText);
		statusStrip.append(stripWan, el('i', 'rf-strip-sep'), stripClients, el('i', 'rf-strip-sep'), stripUptime);

		/* Row 1: 4-Column Compact Hero KPI Strip */
		const statsRow = live.querySelector('.zen-dash-traffic-stats');
		const rxStat = statsRow.querySelector('.zen-dash-stat.rx');
		const txStat = statsRow.querySelector('.zen-dash-stat.tx');
		statsRow.remove();

		for (const [stat, iconName, titleText, dirKey] of [
			[rxStat, 'dl', '下载速率', 'rx'],
			[txStat, 'ul', '上传速率', 'tx']
		]) {
			if (!stat) continue;
			stat.classList.add('rf-kpi-card');
			const k = stat.querySelector('.k');
			if (k) {
				k.textContent = '';
				k.append(svgIcon(iconName, 'rf-kpi-icon'), document.createTextNode(titleText));
			}
			const peak = el('span', 'rf-peak', '峰值 ' + fmt.fmtRate(0));
			peak.dataset.peak = dirKey;
			stat.append(peak);
		}

		const todayStat = el('div', 'zen-dash-stat rf-kpi-card rf-kpi-today');
		const todayK = el('span', 'k');
		todayK.append(svgIcon('chart', 'rf-kpi-icon rf-kpi-icon-dl'), document.createTextNode('今日流量'));
		const todayNum = el('span', 'rf-number', '—');
		const todayUnit = el('small', 'rf-unit', '');
		const todayVal = el('span', 'v');
		todayVal.append(todayNum, todayUnit);
		const todayDlSub = el('span', 'rf-down', '↓ —');
		const todayUlSub = el('span', 'rf-up', '↑ —');
		const todayDirs = el('span', 'rf-kpi-sub rf-today-dirs');
		todayDirs.append(todayDlSub, todayUlSub);
		todayStat.append(todayK, todayVal, todayDirs);

		const p2pStat = el('a', 'zen-dash-stat rf-kpi-card rf-kpi-p2p');
		p2pStat.href = analysisHref;
		const p2pK = el('span', 'k');
		p2pK.append(svgIcon('shield', 'rf-kpi-icon rf-kpi-icon-p2p'), document.createTextNode('P2P 拦截'));
		const p2pNum = el('span', 'rf-number', '—');
		const p2pUnit = el('small', 'rf-unit', '');
		const p2pVal = el('span', 'v');
		p2pVal.append(p2pNum, p2pUnit);
		const p2pMore = el('span', 'rf-kpi-sub rf-p2p-more', '查看明细 ›');
		p2pStat.append(p2pK, p2pVal, p2pMore);

		const kpiStrip = el('section', 'rf-kpi-strip');
		kpiStrip.setAttribute('aria-label', '核心流量指标');
		kpiStrip.append(...[rxStat, txStat, todayStat, p2pStat].filter(Boolean));

		/* Row 2 Left: Compact Live Traffic Chart (with header legend + SVG X/Y axes) */
		trend.querySelector('.zen-dash-svg').setAttribute('preserveAspectRatio', 'none');
		const chartLegend = trend.querySelector('.zen-dash-chart-legend');
		if (chartLegend) {
			for (const s of [...chartLegend.children]) {
				if (!s.classList.contains('dl') && !s.classList.contains('ul')) s.remove();
			}
			for (const [selector, label] of [['.dl', '下载'], ['.ul', '上传']]) {
				const item = chartLegend.querySelector(selector);
				if (item) item.replaceChildren(item.querySelector('.swatch') || el('span', 'swatch'), document.createTextNode(label));
			}
			const ulItem = chartLegend.querySelector('.ul');
			const dlItem = chartLegend.querySelector('.dl');
			if (dlItem && ulItem) chartLegend.insertBefore(dlItem, ulItem);
			liveHeadRight.prepend(chartLegend);
		}
		live.append(trend);

		/* Keep hidden wan-share container mounted inside live (never inside [hidden] details). */
		const shareSource = el('div');
		shareSource.style.display = 'none';
		shareSource.setAttribute('aria-hidden', 'true');
		live.append(shareSource);

		const copyTextToClipboard = async (btn, getText) => {
			const txt = String(getText() || '').trim();
			if (!txt || txt === fmt.MISSING) return;
			try {
				await navigator.clipboard.writeText(txt);
				btn.textContent = '已复制';
			} catch {
				btn.textContent = '失败';
			}
			setTimeout(() => (btn.textContent = '复制'), 1200);
		};

		const makeKvRow = (label, withCopy) => {
			const row = el('div', 'rf-kv-row');
			const k = el('span', 'rf-kv-key', label);
			const v = el('div', 'rf-kv-val');
			const line = el('div', 'rf-kv-line');
			const valSpan = el('span', 'rf-kv-text', fmt.MISSING);
			line.append(valSpan);
			let copyBtn = null;
			if (withCopy) {
				copyBtn = el('button', 'rf-copy', '复制');
				copyBtn.type = 'button';
				copyBtn.setAttribute('aria-label', '复制 ' + label);
				copyBtn.addEventListener('click', () => copyTextToClipboard(copyBtn, () => valSpan.textContent));
				line.append(copyBtn);
			}
			const sub = el('div', 'rf-kv-sub');
			sub.hidden = true;
			v.append(line, sub);
			row.append(k, v);
			return { row, line, valSpan, copyBtn, sub };
		};

		/* Row 2 Right: Compact Internet / 上网信息 Card */
		const netCard = el('section', 'rf-net-card');
		netCard.setAttribute('aria-label', '上网信息');
		const netHead = el('div', 'rf-card-head');
		const netTitle = el('h2', 'rf-card-title');
		netTitle.append(svgIcon('globe', 'rf-head-icon'), document.createTextNode('上网信息'));
		const wanPill = el('div', 'rf-wan-pill');
		const wanState = el('span', 'rf-wan-status');
		const wanProtoLabel = el('span', 'rf-wan-proto');
		if (wanStateNode) wanState.append(wanStateNode);
		wanState.append(wanProtoLabel);
		wanPill.append(wanState);
		netHead.append(netTitle, wanPill);

		const wanRow = makeKvRow('WAN IPv4', true);
		const gwRow = makeKvRow('默认网关', false);
		const latencyRow = makeKvRow('网关延迟', false);
		const latencyPill = el('span', 'rf-latency-pill is-muted', '—');
		latencyRow.line.replaceChildren(latencyPill);
		const dnsRow = makeKvRow('DNS 服务器', false);
		const dnsChips = el('div', 'rf-dns-chips');
		dnsRow.line.replaceChildren(dnsChips);
		const lanRow = makeKvRow('LAN 地址', true);
		const wan6Row = makeKvRow('IPv6', true);
		wan6Row.valSpan.classList.add('is-v6');

		const netKv = el('div', 'rf-net-kv');
		netKv.append(wanRow.row, gwRow.row, latencyRow.row, dnsRow.row, lanRow.row, wan6Row.row);
		netCard.append(netHead, netKv);

		const trafficRow = el('div', 'rf-row-traffic');
		trafficRow.append(live, netCard);

		/* Row 3 Left: Compact Router Status (Single-line Horizontal Bars + 3 Acceleration Pills) */
		const sysCard = el('section', 'rf-sys-card');
		sysCard.setAttribute('aria-label', '路由器状态');
		const sysHead = el('div', 'rf-card-head');
		const sysTitle = el('h2', 'rf-card-title');
		sysTitle.append(svgIcon('router', 'rf-head-icon'), document.createTextNode('路由器状态'));
		const connPill = el('button', 'rf-conn-badge');
		connPill.type = 'button';
		connPill.title = '点击查看实时连接监控';
		const connBadgeText = el('span', '', '连接数 —');
		connPill.append(svgIcon('conn', 'rf-conn-icon'), connBadgeText, el('span', 'rf-conn-chev', '›'));
		connPill.addEventListener('click', () => {
			conntrackModal.open({
				devices: devicesModule.devs || [],
				maxConnections: model.lastConnections?.connectionLimit || 65536,
				lanIp: lanRow.valSpan.textContent,
				wanIp: wanRow.valSpan.textContent
			});
		});
		sysHead.append(sysTitle, connPill);

		const makeHBarRow = (tag, cls, label, toneCls, title) => {
			const row = el(tag, 'rf-hbar-row ' + cls);
			if (tag === 'button') row.type = 'button';
			if (title) row.title = title;
			const lbl = el('span', 'rf-hbar-label', label);
			const val = el('strong', 'rf-hbar-val', '—');
			const track = el('span', 'rf-hbar-track');
			const fill = el('i', 'rf-hbar-fill ' + toneCls);
			track.append(fill);
			const meta = el('span', 'rf-hbar-meta', '—');
			row.append(lbl, val, track, meta);
			return { row, val, fill, meta };
		};
		const cpuBar = makeHBarRow('div', 'rf-hbar-cpu', 'CPU', 'is-accent');
		const ramBar = makeHBarRow('div', 'rf-hbar-ram', '内存', 'is-dl');
		const diskBar = makeHBarRow('button', 'rf-hbar-disk', '存储', 'is-ul', '点击查看存储详情');
		diskBar.row.addEventListener('click', () => model.showDiskInfo?.());
		const tempBar = makeHBarRow('div', 'rf-hbar-temp', '温度', 'is-ok');
		const tempBadge = el('span', 'rf-meta-badge is-ok', '正常');
		tempBar.meta.replaceWith(tempBadge);
		tempBar.meta = tempBadge;

		const hbars = el('div', 'rf-hbars');
		hbars.append(cpuBar.row, ramBar.row, diskBar.row, tempBar.row);

		/* 3 Kernel Acceleration Status Pills */
		const makeAccelPill = (label) => {
			const card = el('div', 'rf-accel-pill is-muted');
			const lbl = el('span', 'rf-accel-label', label);
			const val = el('span', 'rf-accel-val');
			const dot = el('i', 'rf-accel-dot');
			const txt = el('span', '', '检测中…');
			val.append(dot, txt);
			card.append(lbl, val);
			return { card, txt };
		};
		const offloadPill = makeAccelPill('流量加速');
		const ccPill = makeAccelPill('拥塞控制');
		const fcPill = makeAccelPill('FullCone NAT');
		const accelGrid = el('div', 'rf-accel-grid');
		accelGrid.append(offloadPill.card, ccPill.card, fcPill.card);

		sysCard.append(sysHead, hbars, accelGrid);

		/* Row 3 Right: MaoFan-style Vertical RJ45 Physical Ports Card */
		const portsSection = el('section', 'rf-ports');
		portsSection.setAttribute('aria-label', '物理接口');
		portsSection.hidden = true;
		const portsHead = el('div', 'rf-card-head');
		const portsTitleWrap = el('div', 'rf-ports-title-wrap');
		const portsTitle = el('h2', 'rf-card-title');
		portsTitle.append(svgIcon('port', 'rf-head-icon'), document.createTextNode('物理接口'));
		const portsCount = el('span', 'rf-ports-count', '—');
		portsTitleWrap.append(portsTitle, portsCount);
		const portsLegend = el('div', 'rf-ports-legend');
		const lgUp = el('span', 'rf-lg-item is-up');
		lgUp.append(el('i'), document.createTextNode('已连接'));
		const lgDown = el('span', 'rf-lg-item is-down');
		lgDown.append(el('i'), document.createTextNode('未连接'));
		portsLegend.append(lgUp, lgDown);
		portsHead.append(portsTitleWrap, portsLegend);
		const portsGrid = el('div', 'rf-port-grid');
		portsSection.append(portsHead, portsGrid);

		const statusRow = el('div', 'rf-row-status is-single');
		statusRow.append(sysCard, portsSection);

		const renderPorts = ports => {
			if (!Array.isArray(ports) || !ports.length) {
				portsSection.hidden = true;
				statusRow.classList.add('is-single');
				return;
			}
			const onlineCount = ports.filter(p => p.up).length;
			portsCount.textContent = '已连接 ' + onlineCount + ' / ' + ports.length;
			portsGrid.replaceChildren(...ports.map(p => {
				const card = el('div', 'rf-port-card ' + (p.up ? 'is-up' : 'is-down'));
				card.title = [p.role, p.name, p.up ? (p.speedLabel || '已连接') + (p.duplex === 'full' ? ' 全双工' : p.duplex === 'half' ? ' 半双工' : '') : '未连接', p.mac].filter(Boolean).join(' · ');
				const box = el('div', 'rf-port-box');
				box.append(svgIcon('port'));
				box.append(el('span', 'rf-port-role ' + (p.role === 'WAN' ? 'is-wan' : 'is-lan'), p.role));
				const name = el('strong', 'rf-port-name', p.name);
				const speed = el('span', 'rf-port-speed', p.up ? (p.speedLabel || '已连接') : '未连接');
				card.append(box, name, speed);
				return card;
			}));
			portsSection.hidden = false;
			statusRow.classList.remove('is-single');
		};
		model.onPortsUpdate = renderPorts;
		if (Array.isArray(model.lastPorts) && model.lastPorts.length) renderPorts(model.lastPorts);

		/* Sync hidden details telemetry into clean flat System & Network UI */
		const setAccelState = (pill, tone, text, title) => {
			pill.card.className = 'rf-accel-pill is-' + tone;
			pill.txt.textContent = text;
			if (title) pill.card.title = title;
		};
		let lastTrafficStatus = null;
		const syncAccelPills = () => {
			const st = lastTrafficStatus;
			const tuning = model.lastTuning;
			const fwOffload = tuning?.flowOffloadFallback;
			if (st?.hardware_offload_active === true) {
				setAccelState(offloadPill, 'warn', '硬件加速', '硬件流量分载运行中：流表转发绕过内核 TC，可能导致 eBPF 统计偏低或 P2P 严格模式失效');
			} else if (st?.hardware_offload_requested === true || st?.offload === 'hw' || st?.offload === 'hardware' || fwOffload === 'hw') {
				setAccelState(offloadPill, 'warn', '硬件加速', '防火墙已开启硬件流量分载，可能与 eBPF 统计存在兼容限制');
			} else if (st?.offload === 'sw' || st?.offload === 'software' || fwOffload === 'sw') {
				setAccelState(offloadPill, 'ok', '软件加速', '软件流量分载已启用（兼容 eBPF 流量统计与 P2P 控制）');
			} else if (st?.offload === 'off' || st?.running === true || fwOffload === 'off') {
				setAccelState(offloadPill, 'muted', '已关闭', '流量分载已关闭，eBPF 全量精准统计中');
			} else {
				setAccelState(offloadPill, 'muted', '检测中…', '');
			}

			const cc = tuning?.congestion;
			if (!cc) {
				setAccelState(ccPill, 'muted', tuning ? '默认' : '检测中…', '');
			} else if (/^bbr/i.test(cc)) {
				const ccText = cc === 'bbr' ? 'BBR 加速' : cc.toUpperCase() + ' 加速';
				setAccelState(ccPill, 'ok', ccText, 'TCP 拥塞控制算法：' + cc);
			} else {
				setAccelState(ccPill, 'muted', cc.toUpperCase(), 'TCP 拥塞控制算法：' + cc);
			}

			const fc = tuning?.fullcone;
			if (fc === 'on') {
				setAccelState(fcPill, 'ok', '已开启', '防火墙 FullCone NAT (NAT1) 已开启');
			} else if (fc === 'compat') {
				setAccelState(fcPill, 'ok', '兼容模式', '防火墙 FullCone NAT（兼容模式）已开启');
			} else if (fc === 'off') {
				setAccelState(fcPill, 'muted', '未开启', '防火墙 FullCone NAT 未开启');
			} else {
				setAccelState(fcPill, 'muted', '检测中…', '');
			}
		};
		model.onTuningUpdate = () => syncAccelPills();

		const syncRouterTelemetry = () => {
			const metaParts = ['host', 'firmware']
				.map(key => details.querySelector('[data-system="' + key + '"]')?.textContent.trim())
				.filter(v => v && v !== fmt.MISSING);
			homeSubtitle.textContent = metaParts.length ? metaParts.join(' · ') : '实时网络遥测与设备连接状态';

			const ifaceSel = details.querySelector('#zen-dash-iface');
			const selText = ifaceSel?.selectedOptions?.[0]?.textContent?.trim() || '';
			if (selText && ifaceSel?.value !== 'all') {
				liveIfacePill.textContent = selText;
				liveIfacePill.hidden = false;
			} else {
				liveIfacePill.hidden = true;
			}

			const syncBarFromGauge = (gaugeKey, target, usePairMeta) => {
				const g = details.querySelector('[data-gauge="' + gaugeKey + '"]');
				const pctText = g?.querySelector('text.pct')?.textContent?.trim() || '—';
				const pctNum = Math.min(100, Math.max(0, parseFloat(pctText) || 0));
				target.val.textContent = pctText;
				target.fill.style.setProperty('--pct', (pctNum / 100).toFixed(4));
				const valTxt = g?.querySelector('.zen-dash-value')?.textContent?.trim();
				const subTxt = g?.querySelector('.zen-dash-sub')?.textContent?.trim();
				if (usePairMeta && valTxt && valTxt !== fmt.MISSING) {
					const cleanTotal = subTxt && subTxt !== fmt.MISSING ? subTxt.replace(/^总计\s*|^共\s*|Total\s*/i, '').trim() : '';
					target.meta.textContent = cleanTotal ? valTxt + ' / ' + cleanTotal : valTxt;
				} else {
					target.meta.textContent = (valTxt && valTxt !== fmt.MISSING) ? valTxt : '—';
				}
			};
			syncBarFromGauge('cpu', cpuBar, false);
			syncBarFromGauge('ram', ramBar, true);
			syncBarFromGauge('disk', diskBar, true);

			const connStrong = details.querySelector('[data-health="connections"]');
			const connTxt = connStrong?.textContent?.trim() || '—';
			const maxMatch = String(connStrong?.title || '').match(/\/\s*([\d,]+)/);
			const maxStr = maxMatch ? Number(maxMatch[1].replace(/,/g, '')).toLocaleString() : '';
			connBadgeText.textContent = '连接数 ' + connTxt + (maxStr ? ' / ' + maxStr : '');

			const tempStrong = details.querySelector('[data-health="temperature"]');
			const tempTxt = tempStrong?.textContent?.trim() || '—';
			tempBar.val.textContent = tempTxt.replace(/\s+/g, '');
			if (tempStrong?.title) tempBar.row.title = tempStrong.title;
			const tempNum = parseFloat(tempTxt);
			tempBar.fill.style.setProperty('--pct', ((Number.isFinite(tempNum) ? Math.min(100, Math.max(0, tempNum)) : 0) / 100).toFixed(4));
			if (!Number.isFinite(tempNum)) {
				tempBadge.textContent = '未知';
				tempBadge.className = 'rf-meta-badge is-muted';
				tempBar.fill.className = 'rf-hbar-fill is-ok';
			} else if (tempNum >= 75) {
				tempBadge.textContent = '偏高';
				tempBadge.className = 'rf-meta-badge is-warn';
				tempBar.fill.className = 'rf-hbar-fill is-warn';
			} else {
				tempBadge.textContent = '正常';
				tempBadge.className = 'rf-meta-badge is-ok';
				tempBar.fill.className = 'rf-hbar-fill is-ok';
			}

			const upTxt = details.querySelector('[data-connection="uptime"]')?.textContent?.trim() || '—';
			const upDetail = details.querySelector('[data-connection="uptime-detail"]')?.textContent?.trim() || '';
			stripUptimeText.textContent = '已运行 ' + upTxt;
			if (upDetail && upDetail !== fmt.MISSING) stripUptime.title = upDetail;

			const wanIsDown = wanStateNode?.getAttribute('data-state') === 'down';
			statusStrip.classList.toggle('is-down', wanIsDown);
			stripWanText.textContent = wanIsDown ? 'WAN 未连接' : '网络正常';
			wanPill.classList.toggle('is-down', wanIsDown);

			const wanIp = details.querySelector('[data-connection="wan"]')?.textContent?.trim() || fmt.MISSING;
			const wanDetail = details.querySelector('[data-connection="wan-detail"]')?.textContent?.trim() || '';
			wanRow.valSpan.textContent = wanIp;
			const protoMatch = wanDetail.split('·')[0]?.trim();
			wanProtoLabel.textContent = protoMatch && protoMatch !== fmt.MISSING ? '· ' + protoMatch : '';
			wanRow.row.title = wanDetail || '';
			if (wanRow.copyBtn) wanRow.copyBtn.hidden = !wanIp || wanIp === fmt.MISSING;

			const gwTxt = details.querySelector('[data-network-extra="gateway"]')?.textContent?.trim() || '';
			gwRow.row.hidden = !gwTxt || gwTxt === fmt.MISSING;
			gwRow.valSpan.textContent = gwTxt || fmt.MISSING;

			const latEl = details.querySelector('[data-health="latency"]');
			const latTxt = latEl?.textContent?.trim() || fmt.MISSING;
			const latState = latEl?.getAttribute('data-state') || 'unavailable';
			latencyPill.textContent = latTxt;
			latencyPill.className = 'rf-latency-pill ' + (latState === 'ok' ? 'is-ok' : (latState === 'timeout' ? 'is-warn' : 'is-muted'));
			if (latEl?.title) latencyPill.title = latEl.title;

			const dnsRaw = details.querySelector('[data-network-extra="dns"]')?.textContent?.trim() || '';
			const dnsList = dnsRaw && dnsRaw !== fmt.MISSING ? dnsRaw.split(/[\s,]+/).filter(Boolean) : [];
			dnsRow.row.hidden = !dnsList.length;
			dnsChips.replaceChildren(...dnsList.map(ip => el('span', 'rf-dns-chip', ip)));

			const lanIp = details.querySelector('[data-connection="lan"]')?.textContent?.trim() || fmt.MISSING;
			const lanDetail = details.querySelector('[data-connection="lan-detail"]')?.textContent?.trim() || '';
			lanRow.valSpan.textContent = lanIp;
			lanRow.sub.textContent = lanDetail && lanDetail !== fmt.MISSING ? lanDetail : '';
			lanRow.sub.hidden = !lanRow.sub.textContent;
			if (lanRow.copyBtn) lanRow.copyBtn.hidden = !lanIp || lanIp === fmt.MISSING;

			const wan6Ip = details.querySelector('[data-connection="wan6"]')?.textContent?.trim() || '';
			const wan6Detail = details.querySelector('[data-connection="wan6-detail"]')?.textContent?.trim() || '';
			const hasV6 = Boolean(wan6Ip && wan6Ip !== fmt.MISSING);
			wan6Row.row.hidden = !hasV6;
			wan6Row.valSpan.textContent = hasV6 ? wan6Ip : fmt.MISSING;
			wan6Row.sub.textContent = hasV6 && wan6Detail && wan6Detail !== fmt.MISSING ? wan6Detail : '';
			wan6Row.sub.hidden = !wan6Row.sub.textContent;
		};
		new MutationObserver(syncRouterTelemetry).observe(details, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'title', 'data-state'] });
		syncRouterTelemetry();
		syncAccelPills();

		const devicePlaceholder = el('section', 'zen-dash-panel zen-dash-devices-placeholder');
		const deviceStatus = el('div', 'zen-skeleton-group');
		deviceStatus.setAttribute('role', 'status');
		deviceStatus.setAttribute('aria-label', '正在读取连接设备…');
		deviceStatus.append(
			el('div', 'zen-skeleton zen-skeleton-line is-md'),
			el('div', 'zen-skeleton zen-skeleton-row'),
			el('div', 'zen-skeleton zen-skeleton-row'),
			el('div', 'zen-skeleton zen-skeleton-row')
		);
		devicePlaceholder.append(el('h3', '', '连接设备'), deviceStatus);
		details.hidden = true;
		details.setAttribute('aria-hidden', 'true');

		const diagBanner = el('section', 'zen-diag-banner');
		diagBanner.hidden = true;
		diagBanner.setAttribute('role', 'status');

		dash.replaceChildren(homeHeader, statusStrip, diagBanner, kpiStrip, trafficRow, statusRow, devicePlaceholder, details);

		dash._syncOnlineClients = devicesEl => {
			const countNode = devicesEl?.querySelector('.zen-dash-dev-count');
			const updateCount = () => {
				const txt = countNode?.textContent?.trim() || '';
				const m = txt.match(/(\d+)\s*台在线/);
				if (m) stripClientsText.textContent = m[1] + ' 台在线设备';
				else if (txt) stripClientsText.textContent = txt;
			};
			if (countNode) {
				new MutationObserver(updateCount).observe(countNode, { subtree: true, childList: true, characterData: true });
				updateCount();
			}
		};

		const DIAG_DISMISS_KEY = 'zen-diag-hfo-dismissed';
		const renderDiagBanner = (kind, onRetry) => {
			if (kind === 'offload') {
				ebpfPill.className = 'rf-home-pill is-warn';
				ebpfText.textContent = '硬件卸载限制中';
			} else if (kind === 'offline') {
				ebpfPill.className = 'rf-home-pill is-error';
				ebpfText.textContent = '采集服务未响应';
			} else {
				ebpfPill.className = 'rf-home-pill is-ok';
				ebpfText.textContent = 'eBPF 采集正常';
			}
			if (kind === 'offload') {
				try {
					if (sessionStorage.getItem(DIAG_DISMISS_KEY) === '1') { diagBanner.hidden = true; return; }
				} catch (_e) {}
				diagBanner.className = 'zen-diag-banner is-warn';
				const icon = el('span', 'zen-diag-icon');
				icon.append(svgIcon('warn'));
				const body = el('div', 'zen-diag-body');
				body.append(
					el('strong', '', '检测到防火墙已开启硬件流量卸载（Hardware Flow Offload）'),
					el('p', '', '硬件卸载会使流量绕过内核 TC 采集点，导致设备统计偏低且 P2P 严格模式无法生效。建议在防火墙中关闭硬件卸载（普通软件卸载可兼容）。')
				);
				const actions = el('div', 'zen-diag-actions');
				if (window.L?.url && !/runtime\.html$/i.test(location.pathname)) {
					const link = el('a', 'cbi-button important', '前往防火墙设置');
					link.href = L.url('admin', 'network', 'firewall');
					actions.append(link);
				}
				const dismiss = el('button', 'zen-diag-dismiss', '×');
				dismiss.type = 'button';
				dismiss.setAttribute('aria-label', '忽略提示');
				dismiss.addEventListener('click', () => {
					diagBanner.hidden = true;
					try { sessionStorage.setItem(DIAG_DISMISS_KEY, '1'); } catch (_e) {}
				});
				actions.append(dismiss);
				diagBanner.replaceChildren(icon, body, actions);
				diagBanner.hidden = false;
			} else if (kind === 'offline') {
				diagBanner.className = 'zen-diag-banner is-error';
				const icon = el('span', 'zen-diag-icon');
				icon.append(svgIcon('warn'));
				const body = el('div', 'zen-diag-body');
				body.append(
					el('strong', '', '流量采集服务（zen-trafficd）暂未响应'),
					el('p', '', '请确认 luci-zen 服务已启用，且固件已安装 kmod-sched-bpf 与 kmod-sched-core。')
				);
				const actions = el('div', 'zen-diag-actions');
				const retryBtn = el('button', 'cbi-button', '重试连接');
				retryBtn.type = 'button';
				retryBtn.addEventListener('click', () => { diagBanner.hidden = true; onRetry?.(); });
				actions.append(retryBtn);
				diagBanner.replaceChildren(icon, body, actions);
				diagBanner.hidden = false;
			} else {
				diagBanner.hidden = true;
			}
		};

		const checkEnvironment = async () => {
			try {
				const st = await callStatus();
				if (!dash.isConnected) return;
				lastTrafficStatus = st || null;
				syncAccelPills();
				if (!st || st.running === false) {
					renderDiagBanner('offline', checkEnvironment);
					return;
				}
				const hasHwOffload = st.hardware_offload_active === true || st.hardware_offload_requested === true || st.offload === 'hardware';
				renderDiagBanner(hasHwOffload ? 'offload' : 'ok', checkEnvironment);
			} catch (_e) {
				if (dash.isConnected) renderDiagBanner('offline', checkEnvironment);
			}
		};
		checkEnvironment();

		return async () => {
			let hasDayUsage = false;
			let hasAllUsage = false;
			let devicesNode = null;
			const dayUsageByMac = new Map();
			const allUsageByMac = new Map();
			devicesModule.zenControlOptions = {
				...devicesModule.zenControlOptions,
				getUsage: mac => (hasDayUsage ? (dayUsageByMac.get(String(mac || '').toLowerCase()) || { upload: 0, download: 0 }) : null),
				getTotalUsage: mac => (hasAllUsage ? (allUsageByMac.get(String(mac || '').toLowerCase()) || { upload: 0, download: 0 }) : null)
			};

			const syncDeviceUsage = () => {
				if (!devicesNode || (!hasDayUsage && !hasAllUsage)) return;
				for (const row of devicesNode.querySelectorAll('.zen-dash-dev-row')) {
					const mac = row.dataset.mac;
					if (!mac) continue;
					if (hasDayUsage) {
						const cell = row.querySelector('.rf-device-today');
						if (cell) {
							const usage = dayUsageByMac.get(mac);
							const ul = usage ? usage.upload : 0;
							const dl = usage ? usage.download : 0;
							const upSpan = cell.querySelector('.rf-up');
							const dnSpan = cell.querySelector('.rf-down');
							const nextUp = '↑ ' + fmt.fmtBytes(ul);
							const nextDn = '↓ ' + fmt.fmtBytes(dl);
							if (upSpan && upSpan.textContent !== nextUp) upSpan.textContent = nextUp;
							if (dnSpan && dnSpan.textContent !== nextDn) dnSpan.textContent = nextDn;
							const nextTitle = '今日总计 ' + fmt.fmtBytes(ul + dl);
							if (cell.title !== nextTitle) cell.title = nextTitle;
						}
					}
					if (hasAllUsage) {
						const totalCell = row.querySelector('.rf-device-total');
						if (totalCell) {
							const totalUsage = allUsageByMac.get(mac);
							const allUl = totalUsage ? totalUsage.upload : 0;
							const allDl = totalUsage ? totalUsage.download : 0;
							const sumBytes = allUl + allDl;
							const nextTotal = fmt.fmtBytes(sumBytes);
							if (totalCell.textContent !== nextTotal) totalCell.textContent = nextTotal;
							const isZero = sumBytes <= 0;
							if (totalCell.classList.contains('is-zero') !== isZero) totalCell.classList.toggle('is-zero', isZero);
							const nextTotalTitle = '累计总用量 ' + nextTotal + '（↑ ' + fmt.fmtBytes(allUl) + ' · ↓ ' + fmt.fmtBytes(allDl) + '）';
							if (totalCell.title !== nextTotalTitle) totalCell.title = nextTotalTitle;
						}
					}
				}
			};

			const fmtPktsParts = n => {
				const v = Math.max(0, Math.round(Number(n) || 0));
				if (v >= 1e8) return [(v / 1e8).toFixed(2), '亿包'];
				if (v >= 1e4) return [(v / 1e4).toFixed(v >= 1e6 ? 1 : 2), '万包'];
				return [v.toLocaleString(), '包'];
			};

			const refreshP2p = async () => {
				if (document.hidden || !live.isConnected) return;
				try {
					const res = await callP2pUsage();
					const data = typeof res?.json === 'string' ? JSON.parse(res.json) : res;
					if (data && data.ok) {
						const todayRow = (data.days || []).find(r => r.date === data.today);
						const dropped = todayRow ? todayRow.dropped : (data.total?.dropped || 0);
						const [num, unit] = fmtPktsParts(dropped);
						p2pNum.textContent = num;
						p2pUnit.textContent = unit;
						const p2pDevs = Array.isArray(data.devices) ? data.devices : [];
						const globalMode = data.global?.mode || 'off';
						const enforcing = globalMode === 'enforce' || p2pDevs.some(d => d && d.mode === 'enforce');
						const observing = globalMode === 'observe' || p2pDevs.some(d => d && d.mode === 'observe');
						if (dropped > 0 || enforcing) {
							p2pMore.textContent = '查看明细 ›';
							p2pStat.href = analysisHref;
						} else if (observing) {
							p2pMore.textContent = '仅观察中 · 查看明细 ›';
							p2pStat.href = analysisHref;
						} else {
							p2pMore.textContent = '未开启 · 前往设置 ›';
							p2pStat.href = L.url('admin', 'zen', 'settings') + '?tab=p2p';
						}
					}
				} catch (_e) {}
			};
			poll.add(refreshP2p, 10);
			refreshP2p();

			Promise.resolve(model.devicesReady).then(devices => {
				if (!dash.isConnected) return;
				if (!devices) {
					const errCard = el('div', 'zen-state-card is-error');
					const iconWrap = el('div', 'zen-state-icon', '!');
					errCard.append(iconWrap, el('strong', 'zen-state-title', '暂时无法读取连接设备'), el('p', 'zen-state-desc', '请检查流量采集服务状态后刷新重试。'));
					deviceStatus.replaceWith(errCard);
					return;
				}
				devicesNode = devices;
				devicePlaceholder.replaceWith(devices);
				decorateDevices(devices, syncDeviceUsage);
				dash._syncOnlineClients?.(devices);
			}).catch(error => console.warn('zen-console-devices', error));

			const redraw = () => {
				model.lastW = 0;
				model.renderTraffic(model.lastTraffic || { rxRate: 0, txRate: 0, rxTotal: 0, txTotal: 0, names: model.lastNames || [] });
			};
			new ResizeObserver(redraw).observe(live);
			redraw();

			const usageReady = shares.mount(shareSource, {
				onUpdate: data => {
					let devUl = 0, devDl = 0;
					if (Array.isArray(data.dayDevices)) {
						dayUsageByMac.clear();
						for (const entry of data.dayDevices) {
							const mac = String(entry?.mac || entry?.key || '').toLowerCase();
							const ul = Math.max(0, Number(entry.upload) || 0);
							const dl = Math.max(0, Number(entry.download) || 0);
							devUl += ul;
							devDl += dl;
							if (mac) dayUsageByMac.set(mac, { upload: ul, download: dl });
						}
						hasDayUsage = true;
					}
					if (Array.isArray(data.allDevices)) {
						allUsageByMac.clear();
						for (const entry of data.allDevices) {
							const mac = String(entry?.mac || entry?.key || '').toLowerCase();
							const ul = Math.max(0, Number(entry.upload) || 0);
							const dl = Math.max(0, Number(entry.download) || 0);
							if (mac) allUsageByMac.set(mac, { upload: ul, download: dl });
						}
						hasAllUsage = true;
					}
					const dayUl = data.period === 'day' ? Math.max(Number(data.upload) || 0, devUl) : devUl;
					const dayDl = data.period === 'day' ? Math.max(Number(data.download) || 0, devDl) : devDl;
					const [totNum, totUnit] = splitFormatted(fmt.fmtBytes(dayUl + dayDl));
					todayNum.textContent = totNum;
					todayUnit.textContent = totUnit;
					todayDlSub.textContent = '↓' + compactBytes(dayDl);
					todayUlSub.textContent = '↑' + compactBytes(dayUl);
					todayStat.title = '下载 ' + fmt.fmtBytes(dayDl) + ' · 上传 ' + fmt.fmtBytes(dayUl);
					syncDeviceUsage();
					if ((devicesModule.sortKey === 'day_dl' || devicesModule.sortKey === 'day_ul' || devicesModule.sortKey === 'all_total') && devicesModule.devs) {
						devicesModule.render(devicesModule.devs);
					}
				}
			});
			await usageReady;
		};
	}
});
