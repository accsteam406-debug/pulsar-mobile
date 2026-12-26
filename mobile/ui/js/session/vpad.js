/**
 * vpad.js — on-screen (touch) game controller, game mode only.
 *
 * Responsive PS Remote Play layout tuned for 20:9 Android phones
 * (OnePlus Nord 5, Samsung Galaxy S/A series) with dynamic auto-hiding
 * circular analog sticks and a collapsible bottom bar.
 */

import { invoke, hasTauri } from '../tauri.js';
import { t } from '../i18n.js';
import { activeSlot } from './session.js';

const B = {
	A: 1 << 0, B: 1 << 1, X: 1 << 2, Y: 1 << 3, LB: 1 << 4, RB: 1 << 5,
	BACK: 1 << 6, START: 1 << 7, GUIDE: 1 << 8, L3: 1 << 9, R3: 1 << 10,
	UP: 1 << 11, DOWN: 1 << 12, LEFT: 1 << 13, RIGHT: 1 << 14,
};

const VPAD_IDX = 3;
const KEEPALIVE_MS = 1000;
const STICK_IDLE_MS = 3500;
const STICK_SCALE = 32767;
const INVERT_Y = true; // Flip to false if up/down is reversed on your host
const LS_ON = 'pulsar.vpad.on.v1';
const LS_BAR_HIDDEN = 'pulsar.vpad.barHidden.v1';

let _on = false;
let _shown = false;
let _layer = null;
let _slot = null;
const _st = { buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0 };
let _dirty = false;
let _raf = 0;
let _keepalive = null;
let _micMuted = false;
let _barHidden = false;
let _stickResets = [];

function _loadPref() {
	try { return localStorage.getItem(LS_ON) === '1'; } catch (_) { return false; }
}
function _savePref(on) {
	try { localStorage.setItem(LS_ON, on ? '1' : '0'); } catch (_) {}
}
function _loadBarHidden() {
	try { return localStorage.getItem(LS_BAR_HIDDEN) === '1'; } catch (_) { return false; }
}
function _saveBarHidden(hidden) {
	try { localStorage.setItem(LS_BAR_HIDDEN, hidden ? '1' : '0'); } catch (_) {}
}

// ── Sending ───────────────────────────────────────────────────────────────────

function _curSlot() {
	try { return activeSlot(); } catch (_) { return 0; }
}

function _send() {
	if (!hasTauri) return;
	const slot = _curSlot();
	if (_slot !== null && _slot !== slot) _release(_slot);
	_slot = slot;
	invoke('send_gamepad', {
		slot, padIdx: VPAD_IDX,
		buttons: _st.buttons, lx: _st.lx, ly: _st.ly, rx: _st.rx, ry: _st.ry, lt: _st.lt, rt: _st.rt,
		target: 'auto',
	}).catch(() => {});
}

function _release(slot) {
	if (!hasTauri || slot === null) return;
	invoke('send_gamepad', { slot, padIdx: VPAD_IDX, buttons: 0, lx: 0, ly: 0, rx: 0, ry: 0, lt: 0, rt: 0, target: 'auto' })
		.catch(() => {})
		.finally(() => invoke('send_gamepad_disconnect', { slot, padIdx: VPAD_IDX }).catch(() => {}));
}

function _changed() {
	_dirty = true;
	if (_raf) return;
	_raf = requestAnimationFrame(() => {
		_raf = 0;
		if (_dirty && _shown) { _dirty = false; _send(); }
	});
}

function _setBit(bit, down) {
	const was = _st.buttons;
	_st.buttons = down ? (was | bit) : (was & ~bit);
	if (_st.buttons !== was) _changed();
}

// ── Controls ──────────────────────────────────────────────────────────────────

function _wireButton(el, apply) {
	let pid = null;
	el.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		pid = e.pointerId;
		try { el.setPointerCapture(pid); } catch (_) {}
		el.classList.add('on');
		apply(true);
		if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
	});
	const up = (e) => {
		if (e.pointerId !== pid) return;
		pid = null;
		el.classList.remove('on');
		apply(false);
	};
	el.addEventListener('pointerup', up);
	el.addEventListener('pointercancel', up);
}

function _wireDynamicStick(zoneEl, stickEl, side) {
	const nub = stickEl.querySelector('.vp-stick-nub');
	const xKey = side === 'l' ? 'lx' : 'rx';
	const yKey = side === 'l' ? 'ly' : 'ry';
	const clickBit = side === 'l' ? B.L3 : B.R3;

	let pid = null;
	let cx = 0;
	let cy = 0;
	let maxR = 44;
	let hideTimer = null;
	let lastTapEnd = 0;
	let downTime = 0;
	let clicking = false;

	function scheduleHide() {
		clearTimeout(hideTimer);
		hideTimer = setTimeout(() => {
			if (pid === null) stickEl.classList.remove('visible');
		}, STICK_IDLE_MS);
	}

	function setAxes(nx, ny) {
		const sx = Math.round(nx * STICK_SCALE);
		const sy = Math.round((INVERT_Y ? -ny : ny) * STICK_SCALE);
		if (_st[xKey] !== sx || _st[yKey] !== sy) {
			_st[xKey] = sx;
			_st[yKey] = sy;
			_changed();
		}
	}

	function reset() {
		clearTimeout(hideTimer);
		pid = null;
		if (clicking) {
			clicking = false;
			_setBit(clickBit, false);
		}
		stickEl.classList.remove('active');
		nub.style.transform = 'translate(0px, 0px)';
		setAxes(0, 0);
	}

	_stickResets.push(() => {
		reset();
		stickEl.classList.remove('visible');
	});

	zoneEl.addEventListener('pointerdown', (e) => {
		if (pid !== null) return;
		e.preventDefault();
		pid = e.pointerId;
		downTime = performance.now();
		try { zoneEl.setPointerCapture(pid); } catch (_) {}

		clearTimeout(hideTimer);

		const rect = stickEl.getBoundingClientRect();
		const r = (rect.width || 104) / 2;
		maxR = r * 0.62;

		// Clamp center so the circular ring stays inside the screen
		const pad = r + 8;
		cx = Math.max(pad, Math.min(window.innerWidth - pad, e.clientX));
		cy = Math.max(pad, Math.min(window.innerHeight - pad, e.clientY));

		stickEl.style.left = `${cx - r}px`;
		stickEl.style.top = `${cy - r}px`;
		stickEl.classList.add('visible', 'active');
		nub.style.transform = 'translate(0px, 0px)';

		// Double-tap-and-hold triggers L3 / R3
		if (downTime - lastTapEnd < 260) {
			clicking = true;
			_setBit(clickBit, true);
			if (navigator.vibrate) { try { navigator.vibrate(10); } catch (_) {} }
		}
	});

	zoneEl.addEventListener('pointermove', (e) => {
		if (e.pointerId !== pid) return;
		e.preventDefault();
		let dx = e.clientX - cx;
		let dy = e.clientY - cy;
		const dist = Math.hypot(dx, dy);
		if (dist > maxR) {
			const scale = maxR / dist;
			dx *= scale;
			dy *= scale;
		}
		nub.style.transform = `translate(${dx}px, ${dy}px)`;
		setAxes(dx / maxR, dy / maxR);
	});

	const end = (e) => {
		if (e.pointerId !== pid) return;
		const heldMs = performance.now() - downTime;
		const moved = Math.hypot(e.clientX - cx, e.clientY - cy);
		if (!clicking && heldMs < 180 && moved < 14) {
			lastTapEnd = performance.now();
		} else {
			lastTapEnd = 0;
		}
		reset();
		scheduleHide();
	};

	zoneEl.addEventListener('pointerup', end);
	zoneEl.addEventListener('pointercancel', end);
}

function _emitBus(event, payload) {
	const bus = window.__pulsarBus;
	if (bus && typeof bus.emit === 'function') {
		try { bus.emit(event, payload); } catch (_) {}
	}
}

function _applyBarState() {
	if (!_layer) return;
	_layer.classList.toggle('bar-hidden', _barHidden);
}

function _wireBarActions() {
	const settingsBtn = _layer.querySelector('[data-bar="settings"]');
	const micBtn = _layer.querySelector('[data-bar="mic"]');
	const hideBtn = _layer.querySelector('[data-bar="hide"]');
	const showBtn = _layer.querySelector('[data-bar="show"]');

	settingsBtn?.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		_emitBus('toggle-overlay');
	});

	micBtn?.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		_micMuted = !_micMuted;
		micBtn.classList.toggle('muted', _micMuted);
		micBtn.setAttribute('aria-pressed', _micMuted ? 'true' : 'false');
		_emitBus('mic-mute-changed', { muted: _micMuted });
		if (hasTauri) invoke('set_mic_muted', { muted: _micMuted }).catch(() => {});
	});

	hideBtn?.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		_barHidden = true;
		_saveBarHidden(true);
		_applyBarState();
	});

	showBtn?.addEventListener('pointerdown', (e) => {
		e.preventDefault();
		_barHidden = false;
		_saveBarHidden(false);
		_applyBarState();
	});
}

function _build() {
	if (_layer) return;
	_injectStyles();
	_stickResets = [];
	_barHidden = _loadBarHidden();
	_layer = document.querySelector('.gamepad-layer') || document.createElement('div');
	_layer.className = 'gamepad-layer ps-remote-hud';
	_layer.setAttribute('aria-hidden', 'true');
	_layer.innerHTML = [
		// Dynamic Analog Stick Touch Zones (underneath buttons)
		'<div class="vp-stick-zone vp-stick-zone-l" data-zone="l"></div>',
		'<div class="vp-stick-zone vp-stick-zone-r" data-zone="r"></div>',

		// Dynamic Circular Analog Sticks (auto-hide when idle)
		'<div class="vp-stick vp-stick-l" data-stick="l"><div class="vp-stick-nub"></div></div>',
		'<div class="vp-stick vp-stick-r" data-stick="r"><div class="vp-stick-nub"></div></div>',

		// Left Shoulders (L2 outer-top, L1 inner-lower)
		'<div class="vp-shoulders vp-shoulders-l">',
		'  <div class="vp-ctl vp-tear vp-l2" data-trig="l"><span>L2</span></div>',
		'  <div class="vp-ctl vp-tear vp-l1" data-btn="LB"><span>L1</span></div>',
		'</div>',

		// Right Shoulders (R2 outer-top, R1 inner-lower)
		'<div class="vp-shoulders vp-shoulders-r">',
		'  <div class="vp-ctl vp-tear vp-r2" data-trig="r"><span>R2</span></div>',
		'  <div class="vp-ctl vp-tear vp-r1" data-btn="RB"><span>R1</span></div>',
		'</div>',

		// D-pad
		'<div class="vp-dpad">',
		'  <div class="vp-ctl vp-dir vp-up" data-btn="UP"></div>',
		'  <div class="vp-ctl vp-dir vp-left" data-btn="LEFT"></div>',
		'  <div class="vp-ctl vp-dir vp-right" data-btn="RIGHT"></div>',
		'  <div class="vp-ctl vp-dir vp-down" data-btn="DOWN"></div>',
		'</div>',

		// Face Diamond (△ ○ ✕ □)
		'<div class="vp-abxy">',
		'  <div class="vp-ctl vp-face vp-y" data-btn="Y"><svg viewBox="0 0 24 24"><polygon points="12,5 20,19 4,19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg></div>',
		'  <div class="vp-ctl vp-face vp-x" data-btn="X"><svg viewBox="0 0 24 24"><rect x="5" y="5" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg></div>',
		'  <div class="vp-ctl vp-face vp-b" data-btn="B"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="2.2"/></svg></div>',
		'  <div class="vp-ctl vp-face vp-a" data-btn="A"><svg viewBox="0 0 24 24"><path d="M6 6 L18 18 M18 6 L6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></div>',
		'</div>',

		// Collapsible Bottom Utility Bar
		'<div class="vp-bottom-bar">',
		'  <button type="button" class="vp-bar-btn" data-bar="settings" aria-label="Settings">',
		'    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09c-.66 0-1.25.4-1.51 1z"/></svg>',
		'  </button>',
		'  <div class="vp-bar-center">',
		'    <div class="vp-ctl vp-sys" data-btn="BACK"><span class="vp-sys-lbl">SHARE</span><span class="vp-sys-pill"></span></div>',
		'    <div class="vp-ctl vp-sys vp-ps" data-btn="GUIDE" aria-label="PS">PS</div>',
		'    <div class="vp-ctl vp-sys" data-btn="START"><span class="vp-sys-lbl">OPTIONS</span><span class="vp-sys-pill"></span></div>',
		'  </div>',
		'  <div class="vp-bar-right">',
		'    <button type="button" class="vp-bar-btn" data-bar="mic" aria-pressed="false" aria-label="Mute mic">',
		'      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="10" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
		'    </button>',
		'    <button type="button" class="vp-bar-btn" data-bar="hide" aria-label="Hide bar">',
		'      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
		'    </button>',
		'  </div>',
		'</div>',

		// Subtle re-open handle when bar is hidden
		'<button type="button" class="vp-bar-handle" data-bar="show" aria-label="Show bar">▲</button>',
	].join('');

	_layer.querySelectorAll('[data-btn]').forEach((el) => {
		const bit = B[el.dataset.btn];
		_wireButton(el, (down) => _setBit(bit, down));
	});
	_layer.querySelectorAll('[data-trig]').forEach((el) => {
		const key = el.dataset.trig === 'l' ? 'lt' : 'rt';
		_wireButton(el, (down) => { _st[key] = down ? 255 : 0; _changed(); });
	});

	_wireDynamicStick(
		_layer.querySelector('[data-zone="l"]'),
		_layer.querySelector('[data-stick="l"]'),
		'l'
	);
	_wireDynamicStick(
		_layer.querySelector('[data-zone="r"]'),
		_layer.querySelector('[data-stick="r"]'),
		'r'
	);

	_wireBarActions();
	_applyBarState();
	_layer.addEventListener('contextmenu', (e) => e.preventDefault());
	if (!_layer.parentNode) document.body.appendChild(_layer);
}

// ── Visibility ────────────────────────────────────────────────────────────────

function _wanted() {
	return _on
		&& document.body.dataset.mode === 'game'
		&& document.body.classList.contains('in-session');
}

function _neutral() {
	_stickResets.forEach((fn) => fn());
	_st.buttons = 0; _st.lx = 0; _st.ly = 0; _st.rx = 0; _st.ry = 0; _st.lt = 0; _st.rt = 0;
	_layer?.querySelectorAll('.on').forEach((el) => el.classList.remove('on'));
}

function _sync() {
	const want = _wanted();
	if (want === _shown) return;
	_shown = want;
	if (want) {
		_build();
		document.body.classList.add('gamepad');
		_neutral();
		_send();
		_keepalive = setInterval(() => { if (_shown) _send(); }, KEEPALIVE_MS);
	} else {
		document.body.classList.remove('gamepad');
		clearInterval(_keepalive);
		_keepalive = null;
		_neutral();
		_release(_slot);
		_slot = null;
	}
}

// ── Overlay card ──────────────────────────────────────────────────────────────

function _mountCard(el) {
	el.innerHTML = [
		'<div class="card-row">',
		'<span class="lbl">', t('m.gamepad.onscreen'), '</span>',
		'<label class="toggle">',
		'<input type="checkbox" id="vpad-toggle" aria-label="', t('m.gamepad.onscreen'), '" />',
		'<span class="track"></span><span class="thumb"></span>',
		'</label>',
		'</div>',
		'<div class="vp-hint">', t('m.gamepad.combos'), '</div>',
	].join('');
	const cb = el.querySelector('#vpad-toggle');
	cb.checked = _on;
	cb.addEventListener('change', () => {
		_on = cb.checked;
		_savePref(_on);
		_sync();
	});
}

function _register() {
	const reg = window.__pulsarRegisterCard;
	if (typeof reg !== 'function') return false;
	reg({ id: 'onscreen-pad', modes: ['game'], section: 'controllers', order: 8, mount: _mountCard });
	return true;
}

// ── Styles ────────────────────────────────────────────────────────────────────

function _injectStyles() {
	document.getElementById('vpad-styles')?.remove();
	const style = document.createElement('style');
	style.id = 'vpad-styles';
	style.textContent = `
.gamepad-layer.ps-remote-hud {
	--vp-l: max(18px, env(safe-area-inset-left, 0px));
	--vp-r: max(18px, env(safe-area-inset-right, 0px));
	--vp-t: max(10px, env(safe-area-inset-top, 0px));
	--vp-b: max(10px, env(safe-area-inset-bottom, 0px));
	--tear-sz: clamp(58px, 16.5vh, 78px);
	--pad-sz: clamp(120px, 34vh, 152px);
	--btn-sz: clamp(40px, 11.2vh, 52px);
	--stick-sz: clamp(92px, 26vh, 122px);
	position: fixed;
	inset: 0;
	pointer-events: none;
	user-select: none;
	-webkit-user-select: none;
	z-index: 40;
}

/* Dynamic Analog Stick Touch Zones (sit below buttons) */
.gamepad-layer.ps-remote-hud .vp-stick-zone {
	position: fixed;
	top: 28%;
	bottom: 48px;
	width: 44%;
	pointer-events: auto;
	touch-action: none;
	z-index: 1;
}
.gamepad-layer.ps-remote-hud .vp-stick-zone-l { left: 0; }
.gamepad-layer.ps-remote-hud .vp-stick-zone-r { right: 0; }

/* Dynamic Circular Analog Sticks */
.gamepad-layer.ps-remote-hud .vp-stick {
	position: fixed;
	width: var(--stick-sz);
	height: var(--stick-sz);
	border-radius: 50%;
	border: 1.8px solid rgba(220, 238, 255, 0.58);
	background: radial-gradient(circle at center, rgba(255,255,255,0.03) 40%, rgba(210,230,255,0.14) 100%);
	box-shadow: inset 0 0 12px rgba(210, 235, 255, 0.18);
	display: flex;
	align-items: center;
	justify-content: center;
	pointer-events: none;
	opacity: 0;
	transition: opacity 0.25s ease;
	z-index: 2;
}
.gamepad-layer.ps-remote-hud .vp-stick.visible {
	opacity: 0.85;
	transition: opacity 0.1s ease;
}
.gamepad-layer.ps-remote-hud .vp-stick.active {
	opacity: 1;
	border-color: rgba(235, 245, 255, 0.9);
}
.gamepad-layer.ps-remote-hud .vp-stick-nub {
	width: 44%;
	height: 44%;
	border-radius: 50%;
	background: radial-gradient(circle at center, rgba(230,242,255,0.48) 0%, rgba(190,220,255,0.28) 100%);
	border: 1.5px solid rgba(235, 246, 255, 0.85);
	box-shadow: 0 0 10px rgba(150, 210, 255, 0.35);
	will-change: transform;
}

.gamepad-layer.ps-remote-hud .vp-ctl {
	position: absolute;
	pointer-events: auto;
	touch-action: none;
	display: flex; align-items: center; justify-content: center;
	background: radial-gradient(circle at center, rgba(255,255,255,0.05) 35%, rgba(210,230,255,0.20) 100%);
	border: 1.8px solid rgba(220, 238, 255, 0.72);
	box-shadow: inset 0 0 10px rgba(210, 235, 255, 0.24);
	color: rgba(240, 248, 255, 0.92);
	font: 700 clamp(17px, 4.8vh, 23px) var(--font-sans);
	backdrop-filter: blur(2px);
	-webkit-tap-highlight-color: transparent;
}
.gamepad-layer.ps-remote-hud .vp-ctl.on {
	background: rgba(130, 195, 255, 0.42);
	border-color: rgba(255, 255, 255, 0.98);
	box-shadow: 0 0 14px rgba(150, 210, 255, 0.55);
}

/* Responsive Teardrop Shoulders (L2/L1, R1/R2) */
.gamepad-layer.ps-remote-hud .vp-shoulders {
	position: fixed;
	top: var(--vp-t);
	width: calc(var(--tear-sz) * 2.15);
	height: calc(var(--tear-sz) * 1.65);
	pointer-events: none;
	z-index: 5;
}
.gamepad-layer.ps-remote-hud .vp-shoulders-l { left: var(--vp-l); }
.gamepad-layer.ps-remote-hud .vp-shoulders-r { right: var(--vp-r); }

.gamepad-layer.ps-remote-hud .vp-tear {
	width: var(--tear-sz);
	height: var(--tear-sz);
	border-radius: 50% 50% 50% 16%;
}
.gamepad-layer.ps-remote-hud .vp-tear span { display: inline-block; }

.gamepad-layer.ps-remote-hud .vp-l2 {
	left: 0; top: 0;
	transform: rotate(-45deg);
}
.gamepad-layer.ps-remote-hud .vp-l2 span { transform: rotate(45deg); }

.gamepad-layer.ps-remote-hud .vp-l1 {
	left: calc(var(--tear-sz) * 0.88);
	top: calc(var(--tear-sz) * 0.52);
	transform: rotate(45deg);
}
.gamepad-layer.ps-remote-hud .vp-l1 span { transform: rotate(-45deg); }

.gamepad-layer.ps-remote-hud .vp-r2 {
	right: 0; top: 0;
	transform: rotate(-135deg);
}
.gamepad-layer.ps-remote-hud .vp-r2 span { transform: rotate(135deg); }

.gamepad-layer.ps-remote-hud .vp-r1 {
	right: calc(var(--tear-sz) * 0.88);
	top: calc(var(--tear-sz) * 0.52);
	transform: rotate(135deg);
}
.gamepad-layer.ps-remote-hud .vp-r1 span { transform: rotate(-135deg); }

/* D-pad */
.gamepad-layer.ps-remote-hud .vp-dpad {
	position: fixed;
	width: var(--pad-sz);
	height: var(--pad-sz);
	left: var(--vp-l);
	bottom: calc(var(--vp-b) + 10px);
	z-index: 5;
}
.gamepad-layer.ps-remote-hud .vp-dir {
	width: var(--btn-sz);
	height: var(--btn-sz);
}
.gamepad-layer.ps-remote-hud .vp-up    { left: calc((var(--pad-sz) - var(--btn-sz)) / 2); top: 0;    border-radius: 14px 14px 20px 20px; }
.gamepad-layer.ps-remote-hud .vp-down  { left: calc((var(--pad-sz) - var(--btn-sz)) / 2); bottom: 0; border-radius: 20px 20px 14px 14px; }
.gamepad-layer.ps-remote-hud .vp-left  { left: 0;  top: calc((var(--pad-sz) - var(--btn-sz)) / 2); border-radius: 14px 20px 20px 14px; }
.gamepad-layer.ps-remote-hud .vp-right { right: 0; top: calc((var(--pad-sz) - var(--btn-sz)) / 2); border-radius: 20px 14px 14px 20px; }

/* Face Diamond (△ ○ ✕ □) */
.gamepad-layer.ps-remote-hud .vp-abxy {
	position: fixed;
	width: calc(var(--pad-sz) + 8px);
	height: calc(var(--pad-sz) + 8px);
	right: var(--vp-r);
	bottom: calc(var(--vp-b) + 6px);
	z-index: 5;
}
.gamepad-layer.ps-remote-hud .vp-face {
	width: calc(var(--btn-sz) + 4px);
	height: calc(var(--btn-sz) + 4px);
	border-radius: 50%;
}
.gamepad-layer.ps-remote-hud .vp-face svg { width: 58%; height: 58%; pointer-events: none; }
.gamepad-layer.ps-remote-hud .vp-y { left: calc((var(--pad-sz) - var(--btn-sz) + 4px) / 2); top: 0; }
.gamepad-layer.ps-remote-hud .vp-a { left: calc((var(--pad-sz) - var(--btn-sz) + 4px) / 2); bottom: 0; }
.gamepad-layer.ps-remote-hud .vp-x { left: 0;  top: calc((var(--pad-sz) - var(--btn-sz) + 4px) / 2); }
.gamepad-layer.ps-remote-hud .vp-b { right: 0; top: calc((var(--pad-sz) - var(--btn-sz) + 4px) / 2); }

/* Compact Centered & Collapsible Bottom Bar */
.gamepad-layer.ps-remote-hud .vp-bottom-bar {
	position: fixed;
	left: 50%;
	transform: translateX(-50%);
	bottom: var(--vp-b);
	width: min(420px, 52vw);
	height: 40px;
	padding: 0 12px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	pointer-events: auto;
	touch-action: none;
	background: rgba(8, 12, 20, 0.72);
	border: 1.5px solid rgba(185, 220, 255, 0.8);
	box-shadow: inset 0 0 8px rgba(150, 205, 255, 0.2);
	border-radius: 8px;
	z-index: 6;
}
.gamepad-layer.ps-remote-hud.bar-hidden .vp-bottom-bar {
	display: none;
}
.gamepad-layer.ps-remote-hud .vp-bar-handle {
	position: fixed;
	left: 50%;
	transform: translateX(-50%);
	bottom: max(4px, env(safe-area-inset-bottom, 0px));
	width: 44px;
	height: 20px;
	border-radius: 10px;
	border: 1px solid rgba(185, 220, 255, 0.45);
	background: rgba(8, 12, 20, 0.45);
	color: rgba(230, 240, 255, 0.7);
	font-size: 10px;
	display: none;
	align-items: center;
	justify-content: center;
	pointer-events: auto;
	touch-action: none;
	z-index: 6;
}
.gamepad-layer.ps-remote-hud.bar-hidden .vp-bar-handle {
	display: flex;
}
.gamepad-layer.ps-remote-hud .vp-bar-center,
.gamepad-layer.ps-remote-hud .vp-bar-right {
	display: flex;
	align-items: center;
	gap: 14px;
}
.gamepad-layer.ps-remote-hud .vp-bar-btn {
	width: 32px;
	height: 32px;
	border: none;
	background: transparent;
	color: rgba(235, 245, 255, 0.9);
	display: flex; align-items: center; justify-content: center;
	pointer-events: auto;
	touch-action: none;
}
.gamepad-layer.ps-remote-hud .vp-bar-btn.muted { color: #ff6b6b; }
.gamepad-layer.ps-remote-hud .vp-sys {
	position: static;
	width: auto;
	min-width: 48px;
	height: 36px;
	border: none;
	background: transparent;
	box-shadow: none;
	backdrop-filter: none;
	flex-direction: column;
	gap: 2px;
}
.gamepad-layer.ps-remote-hud .vp-sys-lbl {
	font-size: 8px;
	font-weight: 600;
	letter-spacing: 0.06em;
	color: rgba(230, 240, 255, 0.78);
}
.gamepad-layer.ps-remote-hud .vp-sys-pill {
	width: 9px;
	height: 16px;
	border-radius: 5px;
	border: 1.5px solid rgba(230, 240, 255, 0.85);
	background: rgba(255, 255, 255, 0.08);
}
.gamepad-layer.ps-remote-hud .vp-ps {
	font-size: 14px;
	font-weight: 800;
	letter-spacing: 0.04em;
	padding: 0 8px;
}
.vp-hint { font-size: 12px; color: oklch(0.7 0 0); margin-top: 6px; line-height: 1.4; }
`;
	document.head.appendChild(style);
}

// ── Wiring ────────────────────────────────────────────────────────────────────

_on = _loadPref();
if (!_register()) {
	window.addEventListener('overlay-ready', _register);
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _register);
	else setTimeout(_register, 0);
}
(function wireBus() {
	const bus = window.__pulsarBus;
	if (!bus || typeof bus.on !== 'function') { setTimeout(wireBus, 300); return; }
	bus.on('session-started', () => setTimeout(_sync, 0));
	bus.on('session-ended', () => setTimeout(_sync, 0));
	bus.on('mode-changed', () => setTimeout(_sync, 0));
	bus.on('active-pane-changed', () => setTimeout(() => { if (_shown) _send(); }, 0));
})();
