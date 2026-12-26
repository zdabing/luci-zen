'use strict';
'require baseclass';
'require rpc';
'require view.zen.zen-format as fmt';
'require view.zen.zen-identity as identity';

/*
 * view.zen.zen-conntrack-modal — 实时连接监控弹窗。
 * 读取 OpenWrt 原生 luci.getConntrackList（内核 nf_conntrack），结合 Zen 设备识别库展示：
 * 1) 4 宫格概览（TCP 连接、UDP 连接、其他协议、连接池占用率）
 * 2) 终端聚合筛选条（按活跃连接数排序，支持点选某台终端）
 * 3) 协议/状态/关键词筛选 + 常见端口服务识别标签 + 3 秒自动刷新/暂停
 */

const callConntrackList = rpc.declare({
	object: 'luci',
	method: 'getConntrackList',
	expect: { result: [] }
});

const PAGE_LIMIT = 120;
const REFRESH_MS = 3000;

const ICON_PATHS = {
	conn: ['M5.75 4.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z', 'M13.75 4.5a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z', 'M9.75 12a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z', 'M5.5 5.5 7.2 10.3M10.5 5.5 8.8 10.3M5.8 4.5h4.4'],
	pause: ['M5 3.5h2v9H5zM9 3.5h2v9H9z'],
	play: ['M5 3.5 12.5 8 5 12.5Z'],
	sync: ['M2.5 8a5.5 5.5 0 0 1 9.5-3.8l1.2 1.2', 'M13.5 2.8v2.8h-2.8', 'M13.5 8a5.5 5.5 0 0 1-9.5 3.8l-1.2-1.2', 'M2.5 13.2v-2.8h2.8'],
	search: ['M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Z', 'm14 14-3.4-3.4']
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
	for (const d of (ICON_PATHS[name] || ICON_PATHS.conn)) {
		const p = document.createElementNS(ns, 'path');
		p.setAttribute('d', d);
		svg.append(p);
	}
	return svg;
}

const el = (tag, cls, text) => {
	const n = document.createElement(tag);
	if (cls) n.className = cls;
	if (text != null) n.textContent = text;
	return n;
};

const stripCidr = ip => String(ip || '').split('/')[0].trim().toLowerCase();

function serviceTag(proto, dport, sport) {
	const p = String(proto || '').toLowerCase();
	const dp = Number(dport) || 0;
	const sp = Number(sport) || 0;
	const check = port => {
		if (!port) return '';
		if (port === 443) return p === 'udp' ? 'QUIC' : 'HTTPS';
		if (port === 80) return 'HTTP';
		if (port === 53 || port === 5353) return port === 5353 ? 'mDNS' : 'DNS';
		if (port === 853) return 'DoT';
		if (port === 22) return 'SSH';
		if (port === 21) return 'FTP';
		if (port === 25 || port === 465 || port === 587) return 'SMTP';
		if (port === 993 || port === 143) return 'IMAP';
		if (port === 123) return 'NTP';
		if (port === 445 || port === 139) return 'SMB';
		if (port === 3389) return 'RDP';
		if (port === 5900) return 'VNC';
		if (port === 51820) return 'WireGuard';
		if (port === 1194) return 'OpenVPN';
		if (port === 500 || port === 4500) return 'IPsec';
		if (port === 1701) return 'L2TP';
		if (port === 1883 || port === 8883) return 'MQTT';
		if (port === 3478 || port === 19302) return 'STUN';
		if (port === 5223) return 'APNs';
		if (port === 5228) return 'FCM';
		if (port === 8080 || port === 8443) return 'HTTP-Alt';
		if (port >= 6881 && port <= 6889) return 'BitTorrent';
		if (port === 546 || port === 547) return 'DHCPv6';
		if (port === 67 || port === 68) return 'DHCP';
		return '';
	};
	return check(dp) || check(sp);
}

function classifyState(row) {
	const proto = String(row.layer4 || row.protocol || '').toLowerCase();
	const rawState = String(row.state || row.status || '').toUpperCase();
	const timeout = Number(row.timeout) || 0;
	if (rawState) {
		if (rawState === 'ESTABLISHED' || rawState === 'ASSURED') return { key: 'active', label: proto === 'tcp' ? '已建立' : '活跃', tone: 'ok' };
		if (/WAIT|FIN|CLOSE|SYN/.test(rawState)) return { key: 'closing', label: rawState === 'SYN_SENT' || rawState === 'SYN_RECV' ? '握手中' : '等待关闭', tone: 'warn' };
		return { key: 'active', label: rawState, tone: 'muted' };
	}
	if (proto === 'tcp') {
		return timeout > 120
			? { key: 'active', label: '已建立', tone: 'ok' }
			: { key: 'closing', label: '等待关闭', tone: 'warn' };
	}
	if (proto === 'udp') {
		return timeout > 30
			? { key: 'active', label: '活跃', tone: 'ok' }
			: { key: 'closing', label: '等待关闭', tone: 'muted' };
	}
	return { key: 'active', label: '活跃', tone: 'muted' };
}

function fmtAddr(ip, port) {
	const s = String(ip || '—');
	if (!port) return s;
	return s.includes(':') ? '[' + s + ']:' + port : s + ':' + port;
}

function buildDeviceLookup(devices, lanIp, wanIp) {
	const byIp = new Map();
	const byMac = new Map();
	const routerIps = new Set(['127.0.0.1', '::1']);
	if (lanIp) routerIps.add(stripCidr(lanIp));
	if (wanIp) routerIps.add(stripCidr(wanIp));

	for (const d of (devices || [])) {
		if (!d || typeof d !== 'object') continue;
		const mac = String(d.mac || '').toLowerCase();
		const ip4 = stripCidr(d.ip4);
		const ip6 = stripCidr(d.ip6);
		const name = identity.displayName(d, d.ip4 || d.ip6 || mac);
		const rec = { id: mac || ip4 || ip6 || name, name, mac, ip: d.ip4 || d.ip6 || '', isRouter: d.conn === 'router' };
		if (mac) byMac.set(mac, rec);
		if (ip4 && !routerIps.has(ip4)) byIp.set(ip4, rec);
		if (ip6 && !routerIps.has(ip6)) byIp.set(ip6, rec);
	}
	const routerRec = { id: '__router__', name: '路由器本机', mac: '', ip: stripCidr(lanIp) || stripCidr(wanIp) || '', isRouter: true };
	for (const rip of routerIps) {
		if (rip && !byIp.has(rip)) byIp.set(rip, routerRec);
	}
	return { byIp, byMac, routerRec };
}

let currentDialog = null;

function close(immediate) {
	if (!currentDialog) return;
	const dialog = currentDialog;
	if (immediate === true || !window.ZenAppearance?.closeDialog) {
		dialog.close();
		dialog._cleanup?.();
		return;
	}
	window.ZenAppearance.closeDialog(dialog);
}

function open(options = {}) {
	close(true);
	const trigger = document.activeElement;
	const maxConnections = Number(options.maxConnections) || (() => {
		const txt = document.querySelector('#zen-dashboard [data-health="connections"]')?.title || '';
		const m = txt.match(/\/\s*([\d,]+)/);
		return m ? Number(m[1].replace(/,/g, '')) : 65536;
	})();
	const devices = Array.isArray(options.devices) ? options.devices : [];
	const initialMac = String(options.initialMac || '').toLowerCase();
	const initialIp = stripCidr(options.initialIp);
	const lanIp = options.lanIp || document.querySelector('#zen-dashboard [data-connection="lan"]')?.textContent || '';
	const wanIp = options.wanIp || document.querySelector('#zen-dashboard [data-connection="wan"]')?.textContent || '';

	const lookup = buildDeviceLookup(devices, lanIp, wanIp);
	let initialDeviceId = 'all';
	if (initialMac && lookup.byMac.has(initialMac)) {
		initialDeviceId = lookup.byMac.get(initialMac).id;
	} else if (initialIp && lookup.byIp.has(initialIp)) {
		initialDeviceId = lookup.byIp.get(initialIp).id;
	} else if (initialMac || initialIp) {
		const fallbackRec = {
			id: initialMac || initialIp,
			name: options.initialName || initialIp || initialMac,
			mac: initialMac,
			ip: options.initialIp || ''
		};
		if (initialIp) lookup.byIp.set(initialIp, fallbackRec);
		if (initialMac) lookup.byMac.set(initialMac, fallbackRec);
		initialDeviceId = fallbackRec.id;
	}

	const state = {
		rows: [],
		selectedDevice: initialDeviceId,
		protoFilter: 'all',
		stateFilter: 'all',
		sortKey: 'bytes',
		query: '',
		paused: false,
		visibleLimit: PAGE_LIMIT,
		loading: true,
		error: ''
	};

	const dialog = el('dialog', 'zen-ct-dialog');
	dialog.setAttribute('aria-labelledby', 'zen-ct-title');
	dialog.setAttribute('closedby', 'any');

	/* Header */
	const head = el('div', 'zen-ct-head');
	const headLeft = el('div', 'zen-ct-head-title');
	const title = el('h2', '', '实时连接监控');
	title.id = 'zen-ct-title';
	const totalBadge = el('span', 'zen-ct-total-badge', '加载中…');
	headLeft.append(svgIcon('conn', 'zen-ct-head-icon'), title, totalBadge);

	const headRight = el('div', 'zen-ct-head-actions');
	const pauseBtn = el('button', 'cbi-button zen-ct-ctrl-btn');
	pauseBtn.type = 'button';
	const setPauseUi = () => {
		pauseBtn.replaceChildren(
			svgIcon(state.paused ? 'play' : 'pause', 'zen-ct-btn-icon'),
			document.createTextNode(state.paused ? '继续刷新' : '暂停刷新')
		);
		pauseBtn.classList.toggle('is-paused', state.paused);
	};
	setPauseUi();

	const refreshBtn = el('button', 'cbi-button zen-ct-ctrl-btn');
	refreshBtn.type = 'button';
	refreshBtn.append(svgIcon('sync', 'zen-ct-btn-icon'), document.createTextNode('刷新'));

	const closeBtn = el('button', 'zen-drawer-close zen-ct-close', '×');
	closeBtn.type = 'button';
	closeBtn.setAttribute('aria-label', '关闭实时连接监控');

	headRight.append(pauseBtn, refreshBtn, closeBtn);
	head.append(headLeft, headRight);

	/* 4 KPI Cards */
	const makeKpi = (label, cls) => {
		const card = el('div', 'zen-ct-kpi ' + cls);
		const k = el('span', 'zen-ct-kpi-k', label);
		const v = el('strong', 'zen-ct-kpi-v', '—');
		const sub = el('span', 'zen-ct-kpi-sub', '—');
		card.append(k, v, sub);
		return { card, v, sub };
	};
	const tcpKpi = makeKpi('TCP 连接', 'is-tcp');
	const udpKpi = makeKpi('UDP 连接', 'is-udp');
	const otherKpi = makeKpi('其他协议', 'is-other');
	const poolKpi = makeKpi('连接池占用', 'is-pool');
	const poolTrack = el('span', 'zen-ct-pool-track');
	const poolFill = el('i', 'zen-ct-pool-fill');
	poolTrack.append(poolFill);
	poolKpi.sub.before(poolTrack);

	const kpiRow = el('div', 'zen-ct-kpis');
	kpiRow.append(tcpKpi.card, udpKpi.card, otherKpi.card, poolKpi.card);

	/* Per-Device Strip */
	const devSection = el('div', 'zen-ct-dev-section');
	devSection.append(el('div', 'zen-ct-dev-caption', '按终端聚合 · 点击筛选'));
	const devStrip = el('div', 'zen-ct-dev-strip');
	devSection.append(devStrip);

	/* Toolbar */
	const toolbar = el('div', 'zen-ct-toolbar');
	const filterGroup = el('div', 'zen-ct-filter-group');

	const protoPills = el('div', 'zen-segmented zen-ct-seg');
	protoPills.setAttribute('role', 'group');
	protoPills.setAttribute('aria-label', '协议筛选');
	const protoBtns = [];
	for (const [val, label] of [['all', '全部'], ['tcp', 'TCP'], ['udp', 'UDP']]) {
		const b = el('button', '', label);
		b.type = 'button';
		b.dataset.val = val;
		b.setAttribute('aria-pressed', String(state.protoFilter === val));
		b.addEventListener('click', () => {
			state.protoFilter = val;
			state.visibleLimit = PAGE_LIMIT;
			protoBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.val === val)));
			renderTable();
		});
		protoPills.append(b);
		protoBtns.push(b);
	}

	const statePills = el('div', 'zen-segmented zen-ct-seg');
	statePills.setAttribute('role', 'group');
	statePills.setAttribute('aria-label', '连接状态筛选');
	const stateBtns = [];
	for (const [val, label] of [['all', '全部状态'], ['active', '已建立'], ['closing', '等待关闭']]) {
		const b = el('button', '', label);
		b.type = 'button';
		b.dataset.val = val;
		b.setAttribute('aria-pressed', String(state.stateFilter === val));
		b.addEventListener('click', () => {
			state.stateFilter = val;
			state.visibleLimit = PAGE_LIMIT;
			stateBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.val === val)));
			renderTable();
		});
		statePills.append(b);
		stateBtns.push(b);
	}

	const sortPills = el('div', 'zen-segmented zen-ct-seg');
	sortPills.setAttribute('role', 'group');
	sortPills.setAttribute('aria-label', '排序方式');
	const sortBtns = [];
	for (const [val, label] of [['bytes', '按流量'], ['timeout', '按超时']]) {
		const b = el('button', '', label);
		b.type = 'button';
		b.dataset.val = val;
		b.setAttribute('aria-pressed', String(state.sortKey === val));
		b.addEventListener('click', () => {
			state.sortKey = val;
			sortBtns.forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.val === val)));
			renderTable();
		});
		sortPills.append(b);
		sortBtns.push(b);
	}

	filterGroup.append(protoPills, statePills, sortPills);

	const searchWrap = el('div', 'zen-ct-search-wrap');
	const searchInput = el('input', 'zen-ct-search');
	searchInput.type = 'search';
	searchInput.placeholder = '搜索设备名、IP、端口或服务…';
	searchInput.setAttribute('aria-label', '搜索连接');
	searchInput.setAttribute('autocorrect', 'off');
	searchInput.setAttribute('autocapitalize', 'none');
	searchInput.spellcheck = false;
	searchInput.addEventListener('input', () => {
		state.query = searchInput.value.trim().toLowerCase();
		state.visibleLimit = PAGE_LIMIT;
		renderTable();
	});
	searchWrap.append(svgIcon('search', 'zen-ct-search-icon'), searchInput);
	toolbar.append(filterGroup, searchWrap);

	/* Table */
	const tableWrap = el('div', 'zen-ct-table-wrap');
	tableWrap.tabIndex = 0;
	tableWrap.setAttribute('role', 'region');
	tableWrap.setAttribute('aria-label', '实时连接列表');
	const table = el('table', 'zen-ct-table');
	const thead = el('thead');
	const headRow = el('tr');
	for (const [lbl, cls] of [
		['协议', 'is-proto'],
		['来源终端', 'is-src'],
		['目标地址', 'is-dst'],
		['状态', 'is-state'],
		['超时', 'is-timeout'],
		['流量', 'is-bytes']
	]) {
		const th = el('th', cls, lbl);
		th.scope = 'col';
		headRow.append(th);
	}
	thead.append(headRow);
	const tbody = el('tbody');
	table.append(thead, tbody);

	const emptyState = el('div', 'zen-ct-empty');
	emptyState.hidden = true;
	const loadMoreBtn = el('button', 'cbi-button zen-ct-more-btn', '');
	loadMoreBtn.type = 'button';
	loadMoreBtn.hidden = true;
	loadMoreBtn.addEventListener('click', () => {
		state.visibleLimit += PAGE_LIMIT;
		renderTable();
	});

	tableWrap.append(table, emptyState, loadMoreBtn);

	/* Footer */
	const foot = el('div', 'zen-ct-foot');
	const footStatus = el('span', 'zen-ct-foot-status', '正在读取活跃连接…');
	foot.append(footStatus);
	if (window.L?.url && !/runtime\.html$/i.test(location.pathname)) {
		const rawLink = el('a', 'zen-ct-raw-link', 'OpenWrt 原生连接表 →');
		rawLink.href = L.url('admin', 'status', 'realtime', 'connections');
		foot.append(rawLink);
	}

	const body = el('div', 'zen-ct-body');
	body.append(kpiRow, devSection, toolbar, tableWrap);

	dialog.append(head, body, foot);

	const resolveRow = row => {
		const proto = String(row.layer4 || row.protocol || 'other').toLowerCase();
		const srcIp = stripCidr(row.src);
		const dstIp = stripCidr(row.dst);
		const srcRec = lookup.byIp.get(srcIp);
		const dstRec = lookup.byIp.get(dstIp);
		let owner = srcRec;
		if ((!owner || owner.isRouter) && dstRec && !dstRec.isRouter) {
			owner = dstRec;
		}
		if (!owner) {
			owner = { id: 'ip:' + srcIp, name: row.src || '未知终端', ip: row.src || '' };
		}
		const sport = Number(row.sport) || 0;
		const dport = Number(row.dport) || 0;
		const svc = serviceTag(proto, dport, sport);
		const st = classifyState(row);
		const bytes = Math.max(0, Number(row.bytes) || 0);
		const timeout = Math.max(0, Number(row.timeout) || 0);
		return {
			proto,
			srcIp: row.src || '—',
			dstIp: row.dst || '—',
			sport,
			dport,
			srcAddr: fmtAddr(row.src, sport),
			dstAddr: fmtAddr(row.dst, dport),
			owner,
			svc,
			st,
			bytes,
			timeout,
			searchText: [owner.name, owner.mac, row.src, row.dst, sport, dport, svc, proto].filter(Boolean).join(' ').toLowerCase()
		};
	};

	const renderSummaryAndDevices = () => {
		const rows = state.rows;
		const total = rows.length;
		let tcpCount = 0, tcpActive = 0, tcpClosing = 0;
		let udpCount = 0, udpActive = 0;
		let otherCount = 0;

		const perDev = new Map();
		for (const r of rows) {
			if (r.proto === 'tcp') {
				tcpCount++;
				if (r.st.key === 'active') tcpActive++;
				else tcpClosing++;
			} else if (r.proto === 'udp') {
				udpCount++;
				if (r.st.key === 'active') udpActive++;
			} else {
				otherCount++;
			}
			const id = r.owner.id;
			let agg = perDev.get(id);
			if (!agg) {
				agg = { id, name: r.owner.name, count: 0, isRouter: !!r.owner.isRouter };
				perDev.set(id, agg);
			}
			agg.count++;
		}

		if (state.selectedDevice !== 'all' && !perDev.has(state.selectedDevice)) {
			const fallback = [...lookup.byMac.values(), ...lookup.byIp.values()].find(r => r.id === state.selectedDevice);
			if (fallback) {
				perDev.set(state.selectedDevice, { id: fallback.id, name: fallback.name, count: 0, isRouter: !!fallback.isRouter });
			}
		}

		totalBadge.textContent = '共 ' + total.toLocaleString() + ' 条';
		tcpKpi.v.textContent = tcpCount.toLocaleString();
		tcpKpi.sub.textContent = '已建立 ' + tcpActive.toLocaleString() + ' · 等待关闭 ' + tcpClosing.toLocaleString();
		udpKpi.v.textContent = udpCount.toLocaleString();
		udpKpi.sub.textContent = '活跃会话 ' + udpActive.toLocaleString();
		otherKpi.v.textContent = otherCount.toLocaleString();
		otherKpi.sub.textContent = 'ICMP / 其他';

		const pct = maxConnections > 0 ? Math.min(100, (total / maxConnections) * 100) : 0;
		poolKpi.v.textContent = (pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)) + '%';
		poolFill.style.setProperty('--pct', (pct / 100).toFixed(4));
		poolKpi.sub.textContent = total.toLocaleString() + ' / ' + maxConnections.toLocaleString();

		const sortedDevs = [...perDev.values()].sort((a, b) => {
			if (a.id === state.selectedDevice && b.id !== state.selectedDevice && a.count === 0) return -1;
			if (b.count !== a.count) return b.count - a.count;
			return a.name.localeCompare(b.name);
		}).slice(0, 14);

		const chips = [];
		const makeChip = (id, name, count, sharePct) => {
			const btn = el('button', 'zen-ct-dev-chip' + (state.selectedDevice === id ? ' is-active' : ''));
			btn.type = 'button';
			btn.setAttribute('aria-pressed', String(state.selectedDevice === id));
			const top = el('div', 'zen-ct-dev-top');
			top.append(el('span', 'zen-ct-dev-name', name), el('strong', 'zen-ct-dev-num', String(count)));
			const bar = el('span', 'zen-ct-dev-bar');
			const fill = el('i');
			fill.style.width = Math.max(sharePct > 0 ? 4 : 0, Math.min(100, sharePct)).toFixed(1) + '%';
			bar.append(fill);
			btn.append(top, bar);
			btn.addEventListener('click', () => {
				state.selectedDevice = id;
				state.visibleLimit = PAGE_LIMIT;
				renderSummaryAndDevices();
				renderTable();
			});
			return btn;
		};

		chips.push(makeChip('all', '全部设备', total, total > 0 ? 100 : 0));
		for (const dev of sortedDevs) {
			const share = total > 0 ? (dev.count / total) * 100 : 0;
			chips.push(makeChip(dev.id, dev.name, dev.count, share));
		}
		devStrip.replaceChildren(...chips);
	};

	const renderTable = () => {
		if (state.error) {
			table.hidden = true;
			loadMoreBtn.hidden = true;
			emptyState.hidden = false;
			emptyState.textContent = state.error;
			footStatus.textContent = '读取失败';
			return;
		}
		const filtered = state.rows.filter(r => {
			if (state.selectedDevice !== 'all' && r.owner.id !== state.selectedDevice) return false;
			if (state.protoFilter === 'tcp' && r.proto !== 'tcp') return false;
			if (state.protoFilter === 'udp' && r.proto !== 'udp') return false;
			if (state.stateFilter !== 'all' && r.st.key !== state.stateFilter) return false;
			if (state.query && !r.searchText.includes(state.query)) return false;
			return true;
		});

		filtered.sort((a, b) => state.sortKey === 'timeout' ? (b.timeout - a.timeout) : (b.bytes - a.bytes));

		if (!filtered.length) {
			table.hidden = true;
			loadMoreBtn.hidden = true;
			emptyState.hidden = false;
			emptyState.textContent = state.loading ? '正在读取连接表…' : '当前筛选条件下暂无活跃连接';
		} else {
			table.hidden = false;
			emptyState.hidden = true;
			const shown = filtered.slice(0, state.visibleLimit);
			const frag = document.createDocumentFragment();
			for (const r of shown) {
				const tr = document.createElement('tr');

				const tdProto = el('td', 'is-proto');
				const pBadge = el('span', 'zen-ct-proto is-' + (r.proto === 'tcp' ? 'tcp' : r.proto === 'udp' ? 'udp' : 'other'), r.proto.toUpperCase());
				tdProto.append(pBadge);

				const tdSrc = el('td', 'is-src');
				const srcWrap = el('div', 'zen-ct-endpoint');
				srcWrap.append(
					el('strong', 'zen-ct-owner', r.owner.name),
					el('span', 'zen-ct-addr', r.srcAddr)
				);
				tdSrc.append(srcWrap);

				const tdDst = el('td', 'is-dst');
				const dstWrap = el('div', 'zen-ct-endpoint');
				dstWrap.append(el('span', 'zen-ct-addr is-dst-addr', r.dstAddr));
				if (r.svc) dstWrap.append(el('span', 'zen-ct-svc', r.svc));
				tdDst.append(dstWrap);

				const tdState = el('td', 'is-state');
				tdState.append(el('span', 'zen-ct-state is-' + r.st.tone, r.st.label));

				const tdTimeout = el('td', 'is-timeout', r.timeout + 's');
				const tdBytes = el('td', 'is-bytes', fmt.fmtBytes(r.bytes));

				tr.append(tdProto, tdSrc, tdDst, tdState, tdTimeout, tdBytes);
				frag.append(tr);
			}
			tbody.replaceChildren(frag);

			const remaining = filtered.length - shown.length;
			if (remaining > 0) {
				loadMoreBtn.hidden = false;
				loadMoreBtn.textContent = '显示更多连接（剩余 ' + remaining.toLocaleString() + ' 条）';
			} else {
				loadMoreBtn.hidden = true;
			}
		}

		const modeTxt = state.paused ? '已暂停自动刷新' : '每 3 秒自动刷新';
		const shownCount = Math.min(filtered.length, state.visibleLimit);
		footStatus.textContent = modeTxt + ' · 匹配 ' + filtered.length.toLocaleString() + ' 条'
			+ (filtered.length > shownCount ? '（显示前 ' + shownCount + ' 条）' : '');
	};

	let fetching = false;
	const loadConnections = async () => {
		if (!dialog.isConnected || fetching) return;
		fetching = true;
		try {
			const res = await callConntrackList();
			if (!dialog.isConnected) return;
			const list = Array.isArray(res) ? res : (Array.isArray(res?.result) ? res.result : []);
			state.rows = list.map(resolveRow);
			state.loading = false;
			state.error = '';
			renderSummaryAndDevices();
			renderTable();
		} catch (e) {
			if (!dialog.isConnected) return;
			state.loading = false;
			state.error = '无法读取内核连接表（请确认 luci.getConntrackList 权限或重试）';
			renderTable();
		} finally {
			fetching = false;
		}
	};

	pauseBtn.addEventListener('click', () => {
		state.paused = !state.paused;
		setPauseUi();
		renderTable();
		if (!state.paused) loadConnections();
	});
	refreshBtn.addEventListener('click', () => loadConnections());
	const dismiss = () => close(false);
	closeBtn.addEventListener('click', dismiss);
	dialog.addEventListener('cancel', ev => {
		if (ev.cancelable) { ev.preventDefault(); dismiss(); }
	});
	if (!('closedBy' in HTMLDialogElement.prototype)) {
		const outside = ev => {
			const r = dialog.getBoundingClientRect();
			return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
		};
		let pressedOutside = false;
		dialog.addEventListener('pointerdown', ev => { pressedOutside = outside(ev); });
		dialog.addEventListener('pointerup', ev => { if (pressedOutside && outside(ev)) dismiss(); pressedOutside = false; });
	}

	const timer = setInterval(() => {
		if (!state.paused && !document.hidden && dialog.isConnected) loadConnections();
	}, REFRESH_MS);

	let cleaned = false;
	dialog._cleanup = () => {
		if (cleaned) return;
		cleaned = true;
		clearInterval(timer);
		if (currentDialog === dialog) currentDialog = null;
		dialog.remove();
		if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
	};
	dialog.addEventListener('close', dialog._cleanup, { once: true });

	document.body.appendChild(dialog);
	currentDialog = dialog;
	dialog.showModal();
	renderSummaryAndDevices();
	renderTable();
	loadConnections();
	return dialog;
}

return baseclass.extend({ open, close });
