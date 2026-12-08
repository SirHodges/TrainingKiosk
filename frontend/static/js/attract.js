/* attract.js - Idle "how to use the controller" loop on the home screen.

   After ATTRACT_AFTER_MS on the home screen with no input, a full-screen guide
   cycles through what each part of the controller does (controllerguide.js).
   Any button, d-pad, key, click or mouse move closes it; that first press is
   swallowed so it doesn't also open a card underneath.
   For testing from the console: attractShow() / attractHide(), or
   window.ATTRACT_AFTER_MS = 5000 */

const ATTRACT_AFTER_MS = 60 * 1000;
const ATTRACT_SLIDE_MS = 5000;

const ATTRACT_SLIDES = [
    { hl: [], title: 'Pick up a controller to play',
      fr: 'Prenez une manette pour jouer',
      sub: 'Here is what each part does' },
    { hl: ['dpad'], title: 'The cross on the left (D-pad) moves',
      fr: 'La croix à gauche sert à se déplacer',
      sub: 'Press up, down, left or right to choose' },
    { hl: ['A'], title: 'A, the RIGHT button, chooses',
      fr: 'A, le bouton de DROITE, sert à choisir',
      sub: 'All four buttons are purple: go by the letter and where it sits' },
    { hl: ['X', 'Y', 'A', 'B'], title: 'In the quiz, each button answers the spot it sits in',
      fr: 'Au quiz, chaque bouton répond à la réponse placée au même endroit',
      sub: 'X top · Y left · A right · B bottom' },
    { hl: ['start'], title: 'Hold START to come back home',
      fr: 'Maintenez START pour revenir à l\'accueil',
      sub: 'START is the small button in the middle, on the right' },
];

let attractEl = null, attractSlide = 0, attractTimer = null;
let attractLastInput = Date.now();
let attractSwallowUntil = 0;

function attractIsShowing() {
    return !!(attractEl && attractEl.classList.contains('show'));
}

function attractAllowed() {
    if (typeof isAtHome === 'function' && !isAtHome()) return false;
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return false;
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
    if (typeof geoIsOpen === 'function' && geoIsOpen()) return false;
    return true;
}

function attractBuild() {
    if (attractEl) return attractEl;
    if (typeof ControllerGuide !== 'undefined') ControllerGuide.injectStyle();
    const style = document.createElement('style');
    style.textContent = `
        #attract { position: fixed; inset: 0; z-index: 99000; display: flex; flex-direction: column;
            align-items: center; justify-content: center; gap: 28px; padding: 40px;
            background: radial-gradient(ellipse at 50% 30%, #1f1a4a 0%, #0b0b1e 70%);
            font-family: 'Outfit', 'Segoe UI', sans-serif; color: #fff; text-align: center;
            opacity: 0; pointer-events: none; transition: opacity 0.4s; cursor: none; }
        #attract.show { opacity: 1; pointer-events: auto; }
        #attract .at-pad svg { width: min(760px, 70vw); height: auto; }
        #attract .at-title { font-size: 3rem; font-weight: 800; }
        #attract .at-fr { font-size: 1.6rem; color: #a29bfe; font-style: italic; }
        #attract .at-sub { font-size: 1.5rem; color: #c8c8d8; }
        #attract .at-dots { display: flex; gap: 10px; }
        #attract .at-dots span { width: 12px; height: 12px; border-radius: 50%; background: #3a3a5a; }
        #attract .at-dots span.on { background: #ffd166; }
        #attract .at-go { margin-top: 10px; padding: 12px 30px; border-radius: 999px; border: 2px solid #6c5ce7;
            font-size: 1.4rem; font-weight: 600; animation: cgPulse 1.6s ease-in-out infinite; }
        #attract .at-slide { display: flex; flex-direction: column; align-items: center; gap: 14px;
            animation: atIn 0.5s ease-out; }
        @keyframes atIn { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }`;
    document.head.appendChild(style);
    attractEl = document.createElement('div');
    attractEl.id = 'attract';
    attractEl.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); attractHide(); });
    document.body.appendChild(attractEl);
    return attractEl;
}

function attractRender() {
    const s = ATTRACT_SLIDES[attractSlide];
    const pad = typeof ControllerGuide !== 'undefined' ? ControllerGuide.pad({ hl: s.hl }) : '';
    attractEl.innerHTML = `
        <div class="at-slide">
            <div class="at-pad">${pad}</div>
            <div class="at-title">${s.title}</div>
            <div class="at-fr">${s.fr}</div>
            <div class="at-sub">${s.sub}</div>
        </div>
        <div class="at-dots">${ATTRACT_SLIDES.map((_, i) => `<span class="${i === attractSlide ? 'on' : ''}"></span>`).join('')}</div>
        <div class="at-go">Press any button to begin · Appuyez sur un bouton</div>`;
}

function attractShow() {
    attractBuild();
    attractSlide = 0;
    attractRender();
    attractEl.classList.add('show');
    clearInterval(attractTimer);
    attractTimer = setInterval(() => {
        attractSlide = (attractSlide + 1) % ATTRACT_SLIDES.length;
        attractRender();
    }, ATTRACT_SLIDE_MS);
}

function attractHide() {
    clearInterval(attractTimer);
    attractTimer = null;
    if (attractEl) attractEl.classList.remove('show');
    attractLastInput = Date.now();
}

// Any input: close the loop (and swallow that press) or just restart the countdown
function attractInput() {
    if (attractIsShowing()) {
        attractSwallowUntil = Date.now() + 500;
        attractHide();
    }
    attractLastInput = Date.now();
}

// konami.js kioskGamepadIntercept() asks this first: true = the press that closed the loop, ignore it
function attractSwallow() {
    if (attractIsShowing()) { attractInput(); return true; }
    return Date.now() < attractSwallowUntil;
}

socket.on('raw_evdev_button', attractInput);
socket.on('raw_evdev_axis', (d) => {
    if (typeof kioskAxisDirection === 'function' && kioskAxisDirection(d) === 0) return;
    attractInput();
});
window.addEventListener('keydown', (e) => {
    if (attractIsShowing()) { e.preventDefault(); e.stopImmediatePropagation(); }
    attractInput();
}, true);
['mousemove', 'wheel', 'touchstart'].forEach(ev => window.addEventListener(ev, attractInput, { capture: true, passive: true }));

setInterval(() => {
    if (!attractAllowed()) {
        if (attractIsShowing()) attractHide();
        attractLastInput = Date.now();
        return;
    }
    const after = window.ATTRACT_AFTER_MS || ATTRACT_AFTER_MS;
    if (!attractIsShowing() && Date.now() - attractLastInput >= after) attractShow();
}, 1000);
