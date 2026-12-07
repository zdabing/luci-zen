'use strict';
'require baseclass';
'require fs';

// Read-only router telemetry. Ping targets are deliberately fixed domestic DNS IPs, never browser-supplied shell text.
const PROBES = ['119.29.29.29', '223.5.5.5'];
const PROBE = PROBES[0];
const probeArgs = target => ['-n', '-c', '1', '-W', '1', target];
const INTERVAL = 30000;
const safe = (fn, fallback = null) => Promise.resolve().then(fn).catch(() => fallback);
const integer = value => /^\d+$/.test(String(value == null ? '' : value).trim()) ? Number(String(value).trim()) : null;

function ipv4(value) {
	const parts = String(value || '').split('.');
	if (parts.length !== 4 || parts.some(v => !/^\d{1,3}$/.test(v) || Number(v) > 255)) return null;
	return parts.reduce((n, part) => n * 256 + Number(part), 0);
}

function netmask(value) {
	if (/^\d{1,2}$/.test(String(value))) {
		const bits = Number(value);
		return bits <= 32 ? (bits ? (0xffffffff << (32 - bits)) >>> 0 : 0) : null;
	}
	const mask = ipv4(value);
	if (mask == null) return null;
	const inverse = 0xffffffff - mask;
	return ((inverse & (inverse + 1)) >>> 0) === 0 ? mask : null;
}

function prefixes(net) {
	if (!net) return [];
	try {
		const list = typeof net.getIP6Prefixes === 'function' ? net.getIP6Prefixes() : null;
		if (Array.isArray(list) && list.length) return list.filter(v => typeof v === 'string' && v.includes('/'));
		const first = typeof net.getIP6Prefix === 'function' ? net.getIP6Prefix() : null;
		return typeof first === 'string' && first.includes('/') ? [first] : [];
	} catch (e) { return []; }
}

function dhcpUsage(config, leases, lan) {
	if (!config || !Array.isArray(leases && leases.dhcp_leases) || !lan) return { state: 'unavailable' };
	const name = typeof lan.getName === 'function' ? lan.getName() : 'lan';
	const sections = Object.values(config.values || config).filter(s => s && s['.type'] === 'dhcp' && s.interface === name);
	if (!sections.length || sections.every(s => String(s.ignore) === '1' || s.dhcpv4 === 'disabled')) return { state: 'disabled' };
	const address = typeof lan.getIPAddrs === 'function' ? (lan.getIPAddrs() || [])[0] : null;
	const [ip, cidr] = String(address || '').split('/');
	const ipNumber = ipv4(ip);
	const ranges = [];
	let staticOnly = false;
	for (const section of sections) {
		if (String(section.ignore) === '1' || section.dhcpv4 === 'disabled') continue;
		if (String(section.dynamicdhcpv4 ?? section.dynamicdhcp) === '0') { staticOnly = true; continue; }
		const mask = netmask(section.netmask || cidr || (typeof lan.getNetmask === 'function' ? lan.getNetmask() : ''));
		if (ipNumber == null || mask == null) return { state: 'unavailable' };
		const base = (ipNumber & mask) >>> 0, broadcast = base + (0xffffffff - mask);
		let start = integer(section.start == null ? 100 : section.start);
		if (start == null) { const absolute = ipv4(section.start); start = absolute == null ? null : absolute & (0xffffffff - mask); }
		const limit = integer(section.limit == null ? 150 : section.limit);
		if (start == null || limit == null || !limit) return { state: 'unavailable' };
		const low = Math.max(base + 1, base + start), high = Math.min(broadcast - 1, base + start + limit - 1);
		if (low <= high) ranges.push([low, high]);
	}
	if (!ranges.length) return { state: staticOnly ? 'static' : 'unavailable' };
	ranges.sort((a, b) => a[0] - b[0]);
	const merged = [];
	for (const [low, high] of ranges) {
		const last = merged[merged.length - 1];
		if (last && low <= last[1] + 1) last[1] = Math.max(last[1], high);
		else merged.push([low, high]);
	}
	const used = new Set();
	for (const lease of leases.dhcp_leases) {
		// LuCI reports an unlimited lease as boolean false; numeric zero is expired.
		if (lease.expires !== false && lease.expires != null && Number(lease.expires) <= 0) continue;
		const address = ipv4(lease.ipaddr);
		if (address != null && merged.some(([low, high]) => address >= low && address <= high)) used.add(address);
	}
	return { state: 'ok', used: used.size, total: merged.reduce((sum, [low, high]) => sum + high - low + 1, 0) };
}

function pingResult(result, target = PROBE) {
	if (!result || result.code == null) return { state: 'unavailable', target };
	const match = String(result.stdout || '').match(/time\s*([=<])\s*([\d.]+)\s*ms/i);
	if (Number(result.code) === 0 && match && Number.isFinite(Number(match[2])))
		return { state: 'ok', ms: Number(match[2]), lessThan: match[1] === '<', target };
	return { state: Number(result.code) === 1 ? 'timeout' : 'unavailable', target };
}

function parseFirewallTuning(config) {
	const sections = Object.values((config && (config.values || config)) || {});
	const def = sections.find(s => s && s['.type'] === 'defaults') || {};
	const fc = String(def.fullcone ?? '').trim();
	const fullcone = fc === '1' ? 'on' : fc === '2' ? 'compat' : 'off';
	const hw = String(def.flow_offloading_hw ?? '').trim() === '1';
	const sw = String(def.flow_offloading ?? '').trim() === '1';
	const flowOffloadFallback = hw ? 'hw' : sw ? 'sw' : 'off';
	return { fullcone, flowOffloadFallback };
}

return baseclass.extend({
	prefixes, dhcpUsage, pingResult, parseFirewallTuning,
	async temperature() {
		if (this.tempSensor) {
			const raw = await safe(() => fs.read(this.tempSensor.path));
			if (raw != null && /^-?\d+$/.test(String(raw).trim())) {
				const celsius = Number(raw) / 1000;
				if (celsius >= -40 && celsius <= 150)
					return { celsius, sensor: this.tempSensor.sensor, path: this.tempSensor.path };
			}
			this.tempSensor = null;
		}
		const zones = await safe(() => fs.list('/sys/class/thermal'), []);
		const values = await Promise.all(zones.filter(zone => /^thermal_zone\d+$/.test(zone.name)).map(async zone => {
			const root = '/sys/class/thermal/' + zone.name;
			const [raw, type] = await Promise.all([safe(() => fs.read(root + '/temp')), safe(() => fs.read(root + '/type'), '')]);
			if (raw == null || !/^-?\d+$/.test(String(raw).trim())) return null;
			const celsius = Number(raw) / 1000;
			return celsius >= -40 && celsius <= 150 ? { celsius, sensor: String(type).trim(), path: root + '/temp' } : null;
		}));
		const available = values.filter(Boolean);
		if (!available.length) {
			const devices = await safe(() => fs.list('/sys/class/hwmon'), []);
			const batches = await Promise.all(devices.filter(d => /^hwmon\d+$/.test(d.name)).slice(0, 32).map(async device => {
				const root = '/sys/class/hwmon/' + device.name;
				const [entries, chip] = await Promise.all([safe(() => fs.list(root), []), safe(() => fs.read(root + '/name'), '')]);
				return Promise.all(entries.filter(e => /^temp\d+_input$/.test(e.name)).slice(0, 32).map(async entry => {
					const [raw, label] = await Promise.all([
						safe(() => fs.read(root + '/' + entry.name)),
						safe(() => fs.read(root + '/' + entry.name.replace('_input', '_label')), '')
					]);
					if (raw == null || !/^-?\d+$/.test(String(raw).trim())) return null;
					const celsius = Number(raw) / 1000;
					return celsius >= -40 && celsius <= 150
						? { celsius, sensor: [chip, label].map(v => String(v).trim()).filter(Boolean).join(' · '), path: root + '/' + entry.name }
						: null;
				}));
			}));
			for (const rows of batches)
				for (const row of rows)
					if (row) available.push(row);
		}
		const cpu = available.filter(v => /cpu|soc|package|x86_pkg|coretemp|k10temp/i.test(v.sensor));
		const best = (cpu.length ? cpu : available).sort((a, b) => b.celsius - a.celsius)[0] || null;
		if (best) this.tempSensor = { path: best.path, sensor: best.sensor };
		return best;
	},
	async readConnections() {
		const [count, maximum] = await Promise.all([
			safe(() => fs.read('/proc/sys/net/netfilter/nf_conntrack_count')),
			safe(() => fs.read('/proc/sys/net/netfilter/nf_conntrack_max'))
		]);
		return { connections: integer(count), connectionLimit: integer(maximum) };
	},
	async readTemperature() {
		const now = Date.now();
		const due = this.lastTemp == null || now - this.lastTemp >= INTERVAL || now < this.lastTemp;
		if (!due) return this.temperatureValue || null;
		if (this.tempPending) return this.tempPending;
		this.lastTemp = now;
		this.tempPending = this.temperature()
			.then(value => { this.temperatureValue = value || null; return this.temperatureValue; })
			.catch(() => this.temperatureValue || null)
			.finally(() => { this.tempPending = null; });
		return this.tempPending;
	},
	async readLatency(wanUp) {
		if (!wanUp) {
			this.latencyValue = { state: 'offline', target: PROBE };
			this.probedUp = false;
			return this.latencyValue;
		}
		if (this.latencyPending) return this.latencyPending;
		const now = Date.now();
		const due = this.lastLatency == null || now - this.lastLatency >= INTERVAL || now < this.lastLatency || !this.probedUp;
		if (!due) return this.latencyValue || { state: 'unavailable', target: PROBE };
		this.lastLatency = now;
		this.probedUp = true;
		this.latencyPending = (async () => {
			let last = null;
			for (const target of PROBES) {
				const raw = await safe(() => fs.exec('/bin/ping', probeArgs(target)));
				const res = pingResult(raw, target);
				last = res;
				if (res.state === 'ok') return res;
			}
			return last || { state: 'unavailable', target: PROBE };
		})()
			.then(value => {
				if (this.probedUp)
					this.latencyValue = value || { state: 'unavailable', target: PROBE };
				return this.latencyValue;
			})
			.finally(() => { this.latencyPending = null; });
		return this.latencyPending;
	},
	async readCongestionControl() {
		const now = Date.now();
		const due = this.lastCc == null || now - this.lastCc >= INTERVAL || now < this.lastCc;
		if (!due) return this.ccValue ?? null;
		if (this.ccPending) return this.ccPending;
		this.lastCc = now;
		this.ccPending = safe(() => fs.read('/proc/sys/net/ipv4/tcp_congestion_control'))
			.then(raw => {
				const cc = String(raw || '').trim().toLowerCase();
				this.ccValue = cc || null;
				return this.ccValue;
			})
			.catch(() => this.ccValue ?? null)
			.finally(() => { this.ccPending = null; });
		return this.ccPending;
	},
	async readKernelTuning(firewallConfig) {
		const [congestion, fw] = await Promise.all([
			this.readCongestionControl(),
			Promise.resolve(parseFirewallTuning(firewallConfig))
		]);
		return { congestion, ...fw };
	},
	async read(wanUp) {
		const [conns, temperature, latency] = await Promise.all([
			this.readConnections(),
			this.readTemperature(),
			this.readLatency(wanUp)
		]);
		return { connections: conns.connections, connectionLimit: conns.connectionLimit, temperature, latency };
	}
});
