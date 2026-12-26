/* Zen display preferences (Z Design System v2.0.0).
 * Native browser controls, no theme-library runtime.
 * Keeps public ZenAppearance API and existing mode/layout/skin storage keys. */
(function () {
	'use strict';
	if (window.ZenAppearance) return;
	const root = document.documentElement;
	const storageKeys = {
		mode: 'luci-theme-zen',
		layout: 'luci-theme-zen-layout',
		skin: 'luci-theme-zen-skin',
		accent: 'luci-theme-zen-accent'
	};
	const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
	const router = root.dataset.zenAppearance === 'router';
	const managed = router && root.dataset.zenAuthenticated === 'true';
	let saved = root.dataset.zenSaved === 'true', storageOK = true;
	let adapter, activeWrite, queued = {}, failure = false, writing = false;
	let modal, returnFocus;
	const forms = new Set();
	const ACCENTS = [
		['blue', 'Aurora Blue', '#0071e3', '#3b82f6'],
		['teal', 'Emerald Teal', '#0d9488', '#14b8a6'],
		['indigo', 'Indigo', '#4f46e5', '#6366f1'],
		['ink', 'Minimal Ink', '#18181b', '#e4e4e7'],
		['amber', 'Warm Amber', '#ea580c', '#f97316']
	];
	const validMode = value => ['light', 'dark'].includes(value) ? value : 'auto';
	const validSkin = value => value === 'apple' ? 'apple' : 'meridian';
	const validLayout = value => value === 'top' ? 'top' : 'sidebar';
	const validAccent = value => ['blue', 'teal', 'indigo', 'ink', 'amber'].includes(value) ? value : 'blue';
	function read(key) { try { return localStorage.getItem(key); } catch (e) { storageOK = false; return null; } }
	function write(key, value) { try { localStorage.setItem(key, value); } catch (e) { storageOK = false; } }
	const state = {
		mode: validMode(router && saved ? root.dataset.zenMode : read(storageKeys.mode)),
		layout: validLayout(router && saved ? root.dataset.zenLayout : read(storageKeys.layout)),
		skin: validSkin(router && saved ? root.dataset.zenSkin : read(storageKeys.skin)),
		accent: validAccent(router && saved ? root.dataset.zenAccent : read(storageKeys.accent))
	};
	function tr(text) {
		const _ = value => typeof window._ === 'function' ? window._(value) : value;
		const labels = {
			'Theme settings': _('Theme settings'), 'Appearance & layout': _('Appearance & layout'),
			'Visual theme': _('Visual theme'), 'Meridian': _('Meridian'),
			'Snow-white canvas, pure white cards and soft elevation.': _('Snow-white canvas, pure white cards and soft elevation.'),
			'Apple': _('Apple'), 'Crisp light-blue canvas, flat white cards and tinted icons.': _('Crisp light-blue canvas, flat white cards and tinted icons.'),
			'Accent color': _('Accent color'),
			'Aurora Blue': _('Aurora Blue'), 'Emerald Teal': _('Emerald Teal'),
			'Indigo': _('Indigo'), 'Minimal Ink': _('Minimal Ink'), 'Warm Amber': _('Warm Amber'),
			'A quieter view of your network.': _('A quieter view of your network.'),
			'Display mode': _('Display mode'), 'Follow system': _('Follow system'), 'Light mode': _('Light mode'), 'Dark mode': _('Dark mode'),
			'Navigation layout': _('Navigation layout'), 'Left navigation': _('Left navigation'), 'Top navigation': _('Top navigation'),
			'Keep pages within reach in the sidebar.': _('Keep pages within reach in the sidebar.'),
			'Use the full width with navigation above.': _('Use the full width with navigation above.'),
			'Changes apply immediately.': _('Changes apply immediately.'),
			'Saved in this browser': _('Saved in this browser'),
			'Saved on router; applies across browsers': _('Saved on router; applies across browsers'),
			'Saving to router…': _('Saving to router…'), 'Could not save to router. Try again.': _('Could not save to router. Try again.'),
			'Retry saving': _('Retry saving'), 'Choose an option to save it on the router': _('Choose an option to save it on the router'),
			'Log in to save appearance across browsers': _('Log in to save appearance across browsers'),
			'Storage unavailable; appearance applies for this session only': _('Storage unavailable; appearance applies for this session only'),
			'Switch to light mode': _('Switch to light mode'), 'Switch to dark mode': _('Switch to dark mode'), 'Close': _('Close')
		};
		return labels[text] || text;
	}
	function status() {
		if (failure) return 'Could not save to router. Try again.';
		if (writing) return 'Saving to router…';
		if (managed) return saved ? 'Saved on router; applies across browsers' : 'Choose an option to save it on the router';
		if (router) return 'Log in to save appearance across browsers';
		return storageOK ? 'Saved in this browser' : 'Storage unavailable; appearance applies for this session only';
	}
	function sync() {
		const isDark = root.dataset.theme === 'dark';
		const modeNames = { auto: 'Follow system', light: 'Light mode', dark: 'Dark mode' };
		const activeAccent = ACCENTS.find(a => a[0] === state.accent) || ACCENTS[0];
		for (const form of forms) {
			for (const button of form.querySelectorAll('[data-pref-group]')) {
				const chosen = state[button.dataset.prefGroup] === button.dataset.prefValue;
				button.setAttribute('aria-pressed', String(chosen));
			}
			for (const dot of form.querySelectorAll('.zen-accent-dot[data-light-color], .zen-accent-circle[data-light-color]')) {
				dot.style.backgroundColor = isDark ? dot.dataset.darkColor : dot.dataset.lightColor;
			}
			const modeCur = form.querySelector('.zen-mode-current');
			if (modeCur) modeCur.textContent = tr(modeNames[state.mode] || 'Follow system');
			const accentSub = form.querySelector('.zen-accent-selected');
			if (accentSub) accentSub.textContent = tr(activeAccent[1]);
			const note = form.querySelector('.zen-pref-save-note');
			if (note) { note.textContent = tr(status()); note.classList.toggle('is-error', failure); }
			const retryButton = form.querySelector('.zen-pref-retry');
			if (retryButton) retryButton.hidden = !failure;
		}
		if (modal) {
			const note = modal.querySelector('.zen-dialog-actions .zen-pref-save-note');
			if (note) { note.textContent = tr(status()); note.classList.toggle('is-error', failure); }
			const retryButton = modal.querySelector('.zen-dialog-actions .zen-pref-retry');
			if (retryButton) retryButton.hidden = !failure;
		}
		for (const button of document.querySelectorAll('.zen-mode-toggle')) {
			const label = tr(isDark ? 'Switch to light mode' : 'Switch to dark mode');
			button.setAttribute('aria-label', label); button.title = label;
			const span = button.querySelector('.zen-mode-label');
			if (span) span.textContent = tr(isDark ? 'Light mode' : 'Dark mode');
		}
		for (const button of document.querySelectorAll('.zen-side-mode-btn[data-side-mode]')) {
			const active = button.dataset.sideMode === (isDark ? 'dark' : 'light');
			button.classList.toggle('is-active', active);
			button.setAttribute('aria-pressed', String(active));
		}
	}
	function apply() {
		const scheme = state.mode === 'auto' ? (media && media.matches ? 'dark' : 'light') : state.mode;
		root.dataset.theme = scheme;
		root.dataset.darkmode = String(scheme === 'dark');
		root.dataset.themeMode = state.mode;
		root.dataset.layout = state.layout;
		root.dataset.skin = state.skin;
		root.dataset.accent = state.accent;
		root.dataset.zStyle = state.skin;
		root.dataset.zScheme = scheme;
		root.dataset.zAccent = state.accent;
		sync();
		document.dispatchEvent(new CustomEvent('zenappearancechange', { detail: { ...state, theme: scheme } }));
	}
	function flush() {
		if (activeWrite || !adapter || !Object.keys(queued).length) return activeWrite || Promise.resolve();
		writing = true; failure = false; sync();
		activeWrite = Promise.resolve().then(async () => {
			while (Object.keys(queued).length) {
				const batch = queued; queued = {};
				try { await adapter(batch); saved = true; }
				catch (e) { queued = { ...batch, ...queued }; failure = true; break; }
			}
		}).finally(() => { writing = false; activeWrite = null; sync(); });
		return activeWrite;
	}
	function set(value) {
		const patch = {};
		if (Object.prototype.hasOwnProperty.call(value, 'mode')) patch.mode = validMode(value.mode);
		if (Object.prototype.hasOwnProperty.call(value, 'skin')) patch.skin = validSkin(value.skin);
		if (Object.prototype.hasOwnProperty.call(value, 'layout')) patch.layout = validLayout(value.layout);
		if (Object.prototype.hasOwnProperty.call(value, 'accent')) patch.accent = validAccent(value.accent);
		Object.assign(state, patch);
		for (const key of Object.keys(patch)) write(storageKeys[key], patch[key]);
		apply();
		if (managed && Object.keys(patch).length) {
			queued = { ...queued, ...(saved ? patch : state) }; flush();
		}
	}
	function connect(save) {
		if (!managed) return Promise.resolve();
		adapter = save;
		if (!saved && Object.values(storageKeys).some(key => read(key) !== null)) queued = { ...state, ...queued };
		return flush();
	}
	function failSave() { failure = true; sync(); }
	function retry() {
		if (!adapter && managed && window.L) return window.L.require('view.zen.zen-appearance').catch(failSave);
		return flush();
	}
	function node(tag, className, text) {
		const el = document.createElement(tag);
		if (className) el.className = className;
		if (text != null) el.textContent = tr(text);
		return el;
	}
	function checkSvg(size = 13) {
		const ns = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(ns, 'svg');
		svg.setAttribute('viewBox', '0 0 16 16');
		svg.setAttribute('width', String(size));
		svg.setAttribute('height', String(size));
		svg.setAttribute('fill', 'none');
		svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '2.4');
		svg.setAttribute('stroke-linecap', 'round');
		svg.setAttribute('stroke-linejoin', 'round');
		svg.setAttribute('aria-hidden', 'true');
		const p = document.createElementNS(ns, 'path');
		p.setAttribute('d', 'm3.5 8.5 3 3 6-6.5');
		svg.appendChild(p);
		return svg;
	}
	function modeRowChoices() {
		const row = segmentedRow('mode', 'Display mode', 'Follow system', [['light', 'Light mode'], ['dark', 'Dark mode'], ['auto', 'Follow system']]);
		const sub = row.querySelector('.zen-pref-row-sub');
		if (sub) sub.classList.add('zen-mode-current');
		return row;
	}
	function segmentedRow(group, title, subtitle, options) {
		const row = node('div', 'zen-pref-row-card');
		const info = node('div', 'zen-pref-row-info');
		info.append(node('div', 'zen-pref-row-title', title), node('div', 'zen-pref-row-sub', subtitle));
		const seg = node('div', 'zen-pref-options zen-pref-seg zen-pref-' + group);
		seg.setAttribute('role', 'group');
		seg.setAttribute('aria-label', tr(title));
		for (const [value, label] of options) {
			const button = node('button', 'zen-pref-choice zen-seg-btn');
			button.type = 'button';
			button.dataset.prefGroup = group;
			button.dataset.prefValue = value;
			button.append(node('span', 'zen-pref-text', label));
			button.addEventListener('click', () => set({ [group]: value }));
			seg.appendChild(button);
		}
		row.append(info, seg);
		return row;
	}
	function accentChoices() {
		const row = node('div', 'zen-pref-row-card zen-accent-row');
		const info = node('div', 'zen-pref-row-info');
		info.append(node('div', 'zen-pref-row-title', 'Accent color'), node('div', 'zen-pref-row-sub zen-accent-selected', tr('Aurora Blue')));
		const list = node('div', 'zen-pref-options zen-pref-accent zen-accent-circles');
		list.setAttribute('role', 'group');
		list.setAttribute('aria-label', tr('Accent color'));
		const isDark = root.dataset.theme === 'dark';
		for (const [value, label, lightHex, darkHex] of ACCENTS) {
			const button = node('button', 'zen-pref-choice zen-accent-circle');
			button.type = 'button';
			button.dataset.prefGroup = 'accent';
			button.dataset.prefValue = value;
			button.dataset.lightColor = lightHex;
			button.dataset.darkColor = darkHex;
			button.style.backgroundColor = isDark ? darkHex : lightHex;
			button.setAttribute('aria-label', tr(label));
			button.title = tr(label);
			button.appendChild(checkSvg(14));
			button.addEventListener('click', () => set({ accent: value }));
			list.appendChild(button);
		}
		row.append(info, list);
		return row;
	}
	function render(options) {
		const inDialog = !!(options && options.inDialog);
		const form = node('div', 'zen-preferences');
		const intro = node('header', 'zen-pref-intro');
		intro.append(node('span', 'zen-pref-eyebrow', 'Theme settings'), node('h2', '', 'A quieter view of your network.'), node('p', '', 'Changes apply immediately.'));
		const controls = node('div', 'zen-pref-controls');
		controls.append(
			modeRowChoices(),
			accentChoices(),
			segmentedRow('skin', 'Visual theme', 'Snow-white canvas, pure white cards and soft elevation.', [['meridian', 'Meridian'], ['apple', 'Apple']]),
			segmentedRow('layout', 'Navigation layout', 'Keep pages within reach in the sidebar.', [['sidebar', 'Left navigation'], ['top', 'Top navigation']])
		);
		if (inDialog) {
			form.append(controls);
		} else {
			const footer = node('footer', 'zen-pref-footer');
			const note = node('p', 'zen-pref-save-note'); note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite');
			const retryButton = node('button', 'zen-pref-retry', 'Retry saving'); retryButton.type = 'button'; retryButton.addEventListener('click', retry);
			footer.append(note, retryButton); form.append(intro, controls, footer);
		}
		forms.add(form); sync(); return form;
	}
	let supportsDisplayTransition;
	function canTransitionDisplay() {
		if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
		if (!window.CSS || !CSS.supports || !CSS.supports('transition-behavior', 'allow-discrete') || !document.body) return false;
		const probe = document.createElement('div');
		probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
		document.body.appendChild(probe);
		getComputedStyle(probe).display;
		probe.style.display = 'none';
		supportsDisplayTransition = getComputedStyle(probe).display === 'block';
		probe.remove();
		return supportsDisplayTransition;
	}
	function supportsTopLayerExit() {
		return !!(window.CSS && CSS.supports && CSS.supports('overlay', 'auto') && canTransitionDisplay());
	}
	async function closeDialog(dialog, options) {
		if (!dialog || !dialog.open) return;
		const immediate = !!(options && options.immediate);
		const persistent = !!(options && options.persistent);
		if (immediate) {
			dialog.removeAttribute('data-closing');
			dialog.close();
			return;
		}
		if (dialog.hasAttribute('data-closing')) return;
		if (persistent && supportsTopLayerExit()) {
			dialog.close();
			return;
		}
		dialog.setAttribute('data-closing', '');
		const animations = typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
		if (animations.length > 0) {
			await Promise.race([
				Promise.allSettled(animations.map(a => a.finished)),
				new Promise(r => setTimeout(r, 420))
			]);
		}
		if (!dialog.hasAttribute('data-closing')) return;
		dialog.removeAttribute('data-closing');
		if (dialog.open) dialog.close();
	}
	function open(trigger) {
		if (!modal) {
			modal = node('dialog', 'zen-preferences-dialog'); modal.id = 'zen-appearance-dialog'; modal.setAttribute('aria-labelledby', 'zen-appearance-dialog-title'); modal.setAttribute('closedby', 'any');
			const closeModal = () => closeDialog(modal, { persistent: true });
			const head = node('div', 'zen-dialog-head');
			const title = node('h4', '', 'Theme settings'); title.id = 'zen-appearance-dialog-title';
			const close = node('button', 'zen-pref-close', '×'); close.type = 'button'; close.setAttribute('aria-label', tr('Close'));
			close.addEventListener('click', closeModal);
			head.append(title, close);
			const body = node('div', 'zen-dialog-body');
			body.append(render({ inDialog: true }));
			const actions = node('div', 'zen-dialog-actions');
			const note = node('p', 'zen-pref-save-note'); note.setAttribute('role', 'status'); note.setAttribute('aria-live', 'polite');
			const retryButton = node('button', 'zen-pref-retry', 'Retry saving'); retryButton.type = 'button'; retryButton.addEventListener('click', retry);
			const doneButton = node('button', 'cbi-button cbi-button-positive zen-dialog-done', 'Close'); doneButton.type = 'button';
			doneButton.addEventListener('click', closeModal);
			actions.append(note, retryButton, doneButton);
			modal.append(head, body, actions);
			document.body.appendChild(modal);
			modal.addEventListener('cancel', event => {
				if (event.cancelable) { event.preventDefault(); closeModal(); }
			});
			modal.addEventListener('close', () => { if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true }); });
			if (!('closedBy' in HTMLDialogElement.prototype)) {
				const outside = event => {
					const r = modal.getBoundingClientRect();
					return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
				};
				let pressedOutside = false;
				modal.addEventListener('pointerdown', event => { pressedOutside = outside(event); });
				modal.addEventListener('pointerup', event => { if (pressedOutside && outside(event)) closeModal(); pressedOutside = false; });
			}
			sync();
		}
		modal.removeAttribute('data-closing');
		if (!modal.open) { returnFocus = trigger || document.activeElement; modal.showModal(); }
	}
	window.ZenAppearance = Object.freeze({ set, connect, retry, failSave, flush, status, open, render, closeDialog, canTransitionDisplay, get: () => ({ ...state, theme: root.dataset.theme }) });
	apply();
	document.addEventListener('DOMContentLoaded', sync);
	document.addEventListener('click', event => {
		const toggle = event.target.closest && event.target.closest('.zen-mode-toggle');
		if (toggle) { event.preventDefault(); set({ mode: root.dataset.theme === 'dark' ? 'light' : 'dark' }); return; }
		const sideMode = event.target.closest && event.target.closest('.zen-side-mode-btn[data-side-mode]');
		if (sideMode) {
			event.preventDefault();
			const targetMode = document.body.classList.contains('sidebar-collapsed')
				? (root.dataset.theme === 'dark' ? 'light' : 'dark')
				: sideMode.dataset.sideMode;
			set({ mode: targetMode });
			return;
		}
		const trigger = event.target.closest && event.target.closest('.zen-appearance-trigger');
		if (trigger && !trigger.classList.contains('zen-settings-link')) { event.preventDefault(); open(trigger); }
	});
	window.addEventListener('storage', event => {
		if (event.key === storageKeys.mode) state.mode = validMode(event.newValue);
		else if (event.key === storageKeys.skin) state.skin = validSkin(event.newValue);
		else if (event.key === storageKeys.layout) state.layout = validLayout(event.newValue);
		else if (event.key === storageKeys.accent) state.accent = validAccent(event.newValue);
		else if (event.key === null) {
			state.mode = validMode(read(storageKeys.mode));
			state.layout = validLayout(read(storageKeys.layout));
			state.skin = validSkin(read(storageKeys.skin));
			state.accent = validAccent(read(storageKeys.accent));
		}
		else return;
		apply();
	});
	const systemChanged = () => { if (state.mode === 'auto') apply(); };
	if (media && media.addEventListener) media.addEventListener('change', systemChanged);
	else if (media && media.addListener) media.addListener(systemChanged);
})();
