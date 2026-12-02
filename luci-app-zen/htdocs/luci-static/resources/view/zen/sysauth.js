'use strict';
'require view';
'require view.zen.zen-icons as icons';

function svgIcon(paths, size = 18) {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.9');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const item of paths) {
		const node = document.createElementNS(ns, item.tag || 'path');
		if (item.d) node.setAttribute('d', item.d);
		if (item.cx) node.setAttribute('cx', item.cx);
		if (item.cy) node.setAttribute('cy', item.cy);
		if (item.r) node.setAttribute('r', item.r);
		svg.appendChild(node);
	}
	return svg;
}

const EYE_OPEN = [
	{ d: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z' },
	{ tag: 'circle', cx: '12', cy: '12', r: '3' }
];
const EYE_CLOSED = [
	{ d: 'M3 3l18 18' },
	{ d: 'M10.6 5.2A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.3 4.3' },
	{ d: 'M6.6 6.6A17.2 17.2 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 4.3-1' },
	{ d: 'M9.9 9.9a3 3 0 0 0 4.2 4.2' }
];
const ARROW_RIGHT = [{ d: 'M5 12h14m-5-5 5 5-5 5' }];
const LOCK_ICON = [
	{ d: 'M7 11V7a5 5 0 0 1 10 0v4' },
	{ d: 'M5 11h14a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 19 21H5a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 5 11Z' }
];
const ZEN_BRAND_MARK = [
	{ d: 'M7 8h10L7 16h10' }
];

return view.extend({
	render() {
		const source = document.getElementById('zen-login-source');
		const form = source.querySelector('form');
		const btn = source.querySelector('button.important');
		const pwd = form.querySelector('#luci_password');
		const messages = Array.from(source.querySelectorAll(':scope > .alert-message'));
		const host = source.getAttribute('data-hostname') || 'OpenWrt';
		const netHost = location.hostname && location.hostname !== host ? location.hostname : '';
		document.body.classList.add('zen-login-page');

		const theme = E('button', {
			type: 'button', 'class': 'zen-login-theme zen-appearance-trigger',
			'aria-label': _('Theme settings'), 'aria-haspopup': 'dialog',
			'aria-controls': 'zen-appearance-dialog',
			title: _('Theme settings')
		}, [icons.icon('zen-i-appearance', 18), E('span', { 'class': 'zen-appearance-label' }, _('Theme settings'))]);
		const dark = document.documentElement.dataset.theme === 'dark';
		const quickMode = E('button', {
			type: 'button', 'class': 'theme-toggle zen-mode-toggle',
			'aria-label': dark ? _('Switch to light mode') : _('Switch to dark mode'),
			title: dark ? _('Switch to light mode') : _('Switch to dark mode')
		}, [
			E('span', { 'class': 'theme-icon theme-icon-sun' }, icons.icon('zen-i-sun', 18)),
			E('span', { 'class': 'theme-icon theme-icon-moon' }, icons.icon('zen-i-moon', 18)),
			E('span', { 'class': 'zen-mode-label' }, dark ? _('Light mode') : _('Dark mode'))
		]);

		if (pwd) {
			const reveal = E('button', {
				type: 'button', 'class': 'zen-login-reveal',
				'aria-controls': 'luci_password', 'aria-pressed': 'false',
				'aria-label': _('Show password'), title: _('Show password')
			}, [svgIcon(EYE_OPEN, 17)]);
			reveal.addEventListener('click', () => {
				const show = pwd.type === 'password';
				pwd.type = show ? 'text' : 'password';
				const nextLabel = show ? _('Hide password') : _('Show password');
				reveal.setAttribute('aria-pressed', String(show));
				reveal.setAttribute('aria-label', nextLabel);
				reveal.title = nextLabel;
				reveal.replaceChildren(svgIcon(show ? EYE_CLOSED : EYE_OPEN, 17));
			});
			pwd.parentNode.classList.add('zen-login-password');
			pwd.parentNode.appendChild(reveal);
		}

		messages.forEach((message, i) => {
			message.setAttribute('role', 'alert');
			message.id = 'zen-login-message-' + i;
		});
		if (pwd && messages.length)
			pwd.setAttribute('aria-describedby', messages.map(m => m.id).join(' '));
		btn.type = 'submit';
		btn.classList.add('zen-login-submit');
		btn.replaceChildren(E('span', {}, btn.textContent.trim() || _('Log in')), svgIcon(ARROW_RIGHT, 17));
		form.appendChild(btn);
		let submitting = false;
		form.addEventListener('submit', ev => {
			ev.preventDefault();
			if (submitting)
				return;
			submitting = true;
			btn.disabled = true;
			form.setAttribute('aria-busy', 'true');
			btn.replaceChildren(E('span', { 'class': 'spinning', role: 'status' }, _('Logging in…')));
			form.submit();
		});

		requestAnimationFrame(() => { if (pwd) pwd.focus(); });
		const hostLabel = netHost ? `${host} · ${netHost}` : host;
		const proto = location.protocol === 'https:' ? 'HTTPS' : 'HTTP';
		return E('main', { 'class': 'zen-login-shell' }, [
			E('div', { 'class': 'zen-login-topbar' }, [
				E('span', { 'class': 'zen-login-env-pill' }, host),
				E('div', { 'class': 'zen-header-actions' }, [quickMode, theme])
			]),
			E('section', { 'class': 'zen-login-card', 'aria-labelledby': 'zen-login-title' }, [
				E('div', { 'class': 'zen-login-heading' }, [
					E('div', { 'class': 'zen-login-squircle', 'aria-hidden': 'true' }, [svgIcon(ZEN_BRAND_MARK, 26)]),
					E('h1', { id: 'zen-login-title' }, 'LuCI Zen'),
					E('span', { 'class': 'zen-login-host' }, hostLabel)
				]),
				...messages,
				form,
				E('div', { 'class': 'zen-login-card-foot' }, [
					E('span', { 'class': 'zen-login-secure' }, [svgIcon(LOCK_ICON, 13), `${proto} · ${location.host || host}`]),
					E('span', {}, 'OpenWrt')
				])
			]),
			E('p', { 'class': 'zen-login-footer' }, 'OpenWrt · LuCI · Zen')
		]);
	},

	addFooter() {},
});
