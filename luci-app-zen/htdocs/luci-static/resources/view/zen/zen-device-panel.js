'use strict';
'require baseclass';

/* A single detail surface, outside the dashboard's container-query stacking
 * context. Native dialog provides focus trapping, Escape and modal semantics. */
let current;

function close(immediate) {
	if (!current) return;
	const dialog = current;
	if (immediate === true || !window.ZenAppearance?.closeDialog) {
		dialog.close();
		dialog.zenCleanup();
		return;
	}
	window.ZenAppearance.closeDialog(dialog);
}

function open(options) {
	close(true);
	const trigger = document.activeElement;
	const dialog = E('dialog', { 'class': 'zen-device-drawer', 'aria-labelledby': 'zen-device-drawer-title', closedby: 'any' });
	const dismiss = () => close(false);
	const button = E('button', { type: 'button', 'class': 'zen-drawer-close', 'aria-label': _('Close details'), click: dismiss }, '×');
	dialog.appendChild(E('div', { 'class': 'zen-drawer-heading' }, [
		E('div', {}, [E('p', { 'class': 'zen-drawer-eyebrow' }, [_('Device details')]),
			E('h2', { id: 'zen-device-drawer-title' }, [options.title]),
			E('p', { 'class': 'zen-drawer-subtitle' }, [options.subtitle || ''])]), button
	]));
	dialog.appendChild(E('div', { 'class': 'zen-drawer-body' }, options.content));
	dialog.appendChild(E('div', { 'class': 'zen-drawer-footer' }, options.actions || []));
	dialog.addEventListener('cancel', ev => {
		if (ev.cancelable) { ev.preventDefault(); dismiss(); }
	});
	if (!('closedBy' in HTMLDialogElement.prototype)) {
		const outside = ev => {
			const box = dialog.getBoundingClientRect();
			return ev.clientX < box.left || ev.clientX > box.right || ev.clientY < box.top || ev.clientY > box.bottom;
		};
		let pressedOutside = false;
		dialog.addEventListener('pointerdown', ev => { pressedOutside = outside(ev); });
		dialog.addEventListener('pointerup', ev => { if (pressedOutside && outside(ev)) dismiss(); pressedOutside = false; });
	}
	let cleaned = false;
	dialog.zenCleanup = () => {
		if (cleaned) return;
		cleaned = true;
		if (current === dialog) current = null;
		if (options.onClose) options.onClose();
		dialog.remove();
		if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
	};
	dialog.addEventListener('close', dialog.zenCleanup, { once: true });
	document.body.appendChild(dialog);
	current = dialog;
	dialog.showModal();
	button.focus({ preventScroll: true });
	return dialog;
}

return baseclass.extend({ open, close });
