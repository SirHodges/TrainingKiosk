/* idle.js - Return to the home screen after a few minutes without any input */

// Limits come from Settings > Kiosk. For testing, override from the console:
// window.KIOSK_IDLE_LIMIT_MS = 20000

let idleLastActivity = Date.now();
let idleToastEl = null;

function idleLimitMs() {
    if (window.KIOSK_IDLE_LIMIT_MS) return window.KIOSK_IDLE_LIMIT_MS;
    const pdf = document.getElementById('pdf-viewer');
    const pdfOpen = pdf && pdf.style.display !== 'none' && currentAppMode === 'skillplayer';
    // A PDF gets longer: scrolling inside it can't be detected
    return (pdfOpen ? kioskSetting('kiosk.idle_pdf_minutes') : kioskSetting('kiosk.idle_minutes')) * 60 * 1000;
}

function idleWarnMs() {
    return Math.min(kioskSetting('kiosk.idle_warning_seconds') * 1000, idleLimitMs() - 1000);
}

function idleActivity() {
    idleLastActivity = Date.now();
    idleHideToast();
}

// Mouse / keyboard / touch anywhere on the page
['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'].forEach(ev =>
    window.addEventListener(ev, idleActivity, { capture: true, passive: true }));
// Clicking into the PDF viewer moves focus out of the page
window.addEventListener('blur', idleActivity);

// Any controller button, or a d-pad/stick pushed off centre
socket.on('raw_evdev_button', idleActivity);
socket.on('raw_evdev_axis', (d) => {
    if (kioskAxisDirection(d) !== 0) idleActivity();
});

// Shared helper: -1 / 0 / +1 for a raw axis event.
// The server sends 'dir' using the controller's real range; the fallback guesses.
function kioskAxisDirection(d) {
    if (typeof d.dir === 'number') return d.dir;
    const code = d.axis_code, value = d.value;
    if (code === 16 || code === 17) return Math.sign(value);              // hat d-pad: -1/0/1
    if (value >= 0 && value <= 255) return value < 64 ? -1 : (value > 192 ? 1 : 0);  // 0..255 pads
    return value < -16000 ? -1 : (value > 16000 ? 1 : 0);                 // signed sticks
}

// Screens that should never time out on their own
function idleIsExempt() {
    const gameOpen = typeof asteroidsIsOpen === 'function' && asteroidsIsOpen();
    if (gameOpen) return false;                       // Asteroids can time out (title/game-over left alone)
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return false;  // an admin walked away: sign out
    if (typeof geoIsPlaying === 'function' && geoIsPlaying()) return true;   // a GeoGame round ends by itself
    if (currentAppMode === 'home') return true;       // already home
    if (currentAppMode === 'quiz') {
        // A quiz round in progress ends by itself
        const game = document.getElementById('quiz-game-screen');
        const countdown = document.getElementById('quiz-countdown-screen');
        if ((game && game.classList.contains('active')) ||
            (countdown && countdown.classList.contains('active'))) return true;
    }
    // A video that is playing counts as someone watching
    const video = document.getElementById('video-player');
    if (video && !video.paused && !video.ended) return true;
    return false;
}

function idleShowToast(secondsLeft) {
    if (!idleToastEl) {
        idleToastEl = document.createElement('div');
        idleToastEl.id = 'idle-toast';
        document.body.appendChild(idleToastEl);
    }
    // Centre over the main content column (right of the sidebar), not the whole screen.
    // Asteroids fills the screen, so there it stays centred on the screen.
    const main = document.querySelector('.main-content');
    const gameOpen = typeof asteroidsIsOpen === 'function' && asteroidsIsOpen();
    if (main && main.offsetParent !== null && !gameOpen) {
        const r = main.getBoundingClientRect();
        idleToastEl.style.left = Math.round(r.left + r.width / 2) + 'px';
    } else {
        idleToastEl.style.left = '50%';
    }
    idleToastEl.innerHTML =
        `Returning to the home screen in <strong>${secondsLeft}s</strong>` +
        `<span class="idle-toast-sub">Move the mouse or press any button to stay` +
        ` &middot; <em>Retour à l'accueil dans ${secondsLeft} s</em></span>`;
    idleToastEl.classList.add('show');
}

function idleHideToast() {
    if (idleToastEl) idleToastEl.classList.remove('show');
}

setInterval(() => {
    if (idleIsExempt()) {
        idleLastActivity = Date.now();
        idleHideToast();
        return;
    }
    const idleFor = Date.now() - idleLastActivity;
    const limit = idleLimitMs();
    if (idleFor >= limit) {
        console.log('[Idle] No input for ' + Math.round(idleFor / 1000) + 's - returning home');
        idleHideToast();
        if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) closeAsteroids();
        if (typeof settingsIsOpen === 'function' && settingsIsOpen()) closeSettings();   // also signs out
        if (currentAppMode !== 'home') {
            if (typeof kioskEvent === 'function') kioskEvent('idle_home', null, { from: currentAppMode });
            goHome();
        }
        idleLastActivity = Date.now();
    } else if (idleFor >= limit - idleWarnMs()) {
        idleShowToast(Math.ceil((limit - idleFor) / 1000));
    }
}, 1000);
