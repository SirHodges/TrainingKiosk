/* konami.js - Up Up Down Down Left Right Left Right B A opens the hidden Asteroids game.
   Works on any gamepad (d-pad + face buttons) or the keyboard (arrows, then B, A). */

const KONAMI_SEQUENCE = ['up', 'up', 'down', 'down', 'left', 'right', 'left', 'right', 'B', 'A'];
const KONAMI_ARMED_AT = 8;            // index of 'B' - the arrows are done
const KONAMI_A_CODES = [289, 304];    // SNES-style USB pad A, 8BitDo A
const KONAMI_B_CODES = [290, 305];    // SNES-style USB pad B, 8BitDo B

let konamiPos = 0;
let konamiSwallowUntil = 0;   // swallow the UI action of the B/A press that belongs to the code

// Not during a quiz round (B/A are answers there), while the game or settings are open,
// or when the game is switched off in settings
function konamiAllowed() {
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return false;
    if (typeof kioskSetting === 'function' && !kioskSetting('kiosk.asteroids_enabled')) return false;
    if (currentAppMode === 'quiz' && quizIsGameActive) return false;
    if (typeof geoIsOpen === 'function' && geoIsOpen()) return false;     // GeoGame uses the d-pad and buttons
    if (typeof nameEntryIsOpen === 'function' && nameEntryIsOpen()) return false;   // arrows/B/A type a name there
    return true;
}

// Feed one input. Returns true if it was part of the code.
function konamiFeed(token) {
    if (!konamiAllowed()) { konamiPos = 0; return false; }

    if (token === KONAMI_SEQUENCE[konamiPos]) {
        konamiPos++;
        if (konamiPos === KONAMI_SEQUENCE.length) {
            konamiPos = 0;
            console.log('[Konami] Code entered - launching Asteroids');
            if (typeof kioskEvent === 'function') kioskEvent('asteroids_unlock', 'asteroids', { from: typeof currentAppMode !== 'undefined' ? currentAppMode : null });
            if (typeof Sfx !== 'undefined') Sfx.play('secret');
            openAsteroids();
        }
        return true;
    }
    // Wrong input: start over (an extra 'up' still counts as the first two)
    if (token === 'up') konamiPos = (konamiPos >= 1 && konamiPos <= 2) ? 2 : 1;
    else konamiPos = 0;
    return false;
}

// Gamepad buttons arrive raw (with the scancode) just before the mapped gamepad_button event
socket.on('raw_evdev_button', (d) => {
    const token = KONAMI_A_CODES.includes(d.scancode) ? 'A'
        : KONAMI_B_CODES.includes(d.scancode) ? 'B' : 'other';
    if (konamiPos >= KONAMI_ARMED_AT) {
        // Arrows done: B then A finish the code, and their normal action is skipped
        if (konamiFeed(token)) konamiSwallowUntil = Date.now() + 400;
    } else if (konamiPos > 0) {
        konamiPos = 0;   // any button part-way through the arrows breaks the code
    }
});

// Skip the page's normal action for the button press that's arriving now
// (used when a raw press was already handled, e.g. SELECT closing Asteroids)
function kioskSwallowNextButton() {
    konamiSwallowUntil = Date.now() + 400;
}

// Called first in each gamepad handler (gamepad.js). Returns true if the event is used up here.
function kioskGamepadIntercept(type, data) {
    // Settings code entry / settings page open: they read the controllers themselves
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return true;
    // START/SELECT pressed as part of the SELECT + START settings combo: no normal action
    if (data && data.combo) return true;
    // GeoGame reads the controllers itself (geogame.js); nothing reaches the page underneath
    if (typeof geoIsOpen === 'function' && geoIsOpen()) return true;

    if (type === 'button' && konamiSwallowUntil && Date.now() < konamiSwallowUntil) {
        konamiSwallowUntil = 0;
        return true;
    }
    // While Asteroids is open it reads the controllers itself; nothing reaches the page underneath
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return true;

    if (type === 'dpad' && data && data.direction) konamiFeed(data.direction);
    return false;
}

// Keyboard version
document.addEventListener('keydown', (e) => {
    const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', b: 'B', B: 'B', a: 'A', A: 'A' };
    const token = map[e.key];
    if (!token) { if (konamiPos > 0) konamiPos = 0; return; }
    if ((token === 'A' || token === 'B') && konamiPos < KONAMI_ARMED_AT) { konamiPos = 0; return; }
    if (konamiFeed(token) && (token === 'A' || token === 'B')) e.preventDefault();
});
