/* homehold.js - Hold START on any controller to go back to the home screen.

   A ring fills on screen while START is held; let go early to cancel.
   gamepad.js calls homeHoldDown()/homeHoldUp() FIRST in its START handlers, so the
   decision is made on the screen as it was when START went down (before the home
   screen or a game reacts to the same press).

   Not armed where holding START already means something else:
   - the home screen itself (START opens the highlighted card)
   - Quiz start and end screens (hold START starts a quiz there)
   - name entry, Settings, Asteroids, and the SELECT + START settings combo
   Mid-quiz, holding START stops the attempt at 1 s and keeps going to home at 2 s. */

const HOME_HOLD_MS = 2000;
const HOME_HOLD_SHOW_AFTER_MS = 250;     // a quick tap never flashes the ring

let homeHoldTimer = null;
let homeHoldShowTimer = null;
let homeHoldEl = null;

function homeHoldAllowed() {
    if (typeof isAtHome === 'function' && isAtHome()) return false;
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return false;
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
    if (typeof nameEntryIsOpen === 'function' && nameEntryIsOpen()) return false;
    if (currentAppMode === 'quiz') {
        const active = id => { const el = document.getElementById(id); return el && el.classList.contains('active'); };
        if (active('quiz-start-screen') || active('quiz-end-screen')) return false;
    }
    return true;
}

function homeHoldBuild() {
    if (homeHoldEl) return homeHoldEl;
    const style = document.createElement('style');
    style.textContent = `
        #home-hold { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
            pointer-events: none; z-index: 100000; opacity: 0; transition: opacity 0.15s;
            background: rgba(0, 0, 0, 0.55); }
        #home-hold.show { opacity: 1; }
        #home-hold .hh-box { display: flex; flex-direction: column; align-items: center; gap: 14px;
            padding: 28px 40px; border-radius: 24px; background: #0f0f24;
            border: 2px solid #6c5ce7; box-shadow: 0 10px 40px rgba(0,0,0,0.5);
            font-family: 'Outfit', 'Segoe UI', sans-serif; color: #fff; text-align: center; }
        #home-hold svg { width: 120px; height: 120px; transform: rotate(-90deg); }
        #home-hold .hh-track { fill: none; stroke: #2a2a4a; stroke-width: 10; }
        #home-hold .hh-fill { fill: none; stroke: #6c5ce7; stroke-width: 10; stroke-linecap: round;
            stroke-dasharray: 314; stroke-dashoffset: 314; }
        #home-hold .hh-icon { position: absolute; font-size: 44px; }
        #home-hold .hh-ring { position: relative; display: flex; align-items: center; justify-content: center; }
        #home-hold .hh-text { font-size: 1.4rem; font-weight: 600; }
        #home-hold .hh-fr { font-size: 1rem; color: #a0a0b0; }`;
    document.head.appendChild(style);
    homeHoldEl = document.createElement('div');
    homeHoldEl.id = 'home-hold';
    homeHoldEl.innerHTML = `
        <div class="hh-box">
            <div class="hh-ring">
                <svg viewBox="0 0 120 120"><circle class="hh-track" cx="60" cy="60" r="50"/>
                    <circle class="hh-fill" cx="60" cy="60" r="50"/></svg>
                <span class="hh-icon">🏠</span>
            </div>
            <div class="hh-text">Keep holding START to go home</div>
            <div class="hh-fr">Maintenez START pour revenir à l'accueil</div>
        </div>`;
    document.body.appendChild(homeHoldEl);
    return homeHoldEl;
}

function homeHoldShow() {
    const el = homeHoldBuild();
    const fill = el.querySelector('.hh-fill');
    const left = Math.max(0, HOME_HOLD_MS - HOME_HOLD_SHOW_AFTER_MS);
    fill.style.transition = 'none';
    fill.style.strokeDashoffset = String(314 * left / HOME_HOLD_MS);   // catch up with the time already held
    void fill.getBoundingClientRect();
    fill.style.transition = `stroke-dashoffset ${left}ms linear`;
    fill.style.strokeDashoffset = '0';
    el.classList.add('show');
}

function homeHoldHide() {
    if (homeHoldEl) homeHoldEl.classList.remove('show');
}

// Called by gamepad.js on gamepad_start_down (before anything else reacts)
function homeHoldDown(data) {
    if (data && data.combo) { homeHoldUp(); return; }
    if (homeHoldTimer || !homeHoldAllowed()) return;
    homeHoldShowTimer = setTimeout(homeHoldShow, HOME_HOLD_SHOW_AFTER_MS);
    homeHoldTimer = setTimeout(() => {
        homeHoldTimer = null;
        homeHoldHide();
        if (typeof isAtHome === 'function' && isAtHome()) return;
        if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return;
        if (typeof cancelStopHold === 'function') cancelStopHold();
        if (typeof cancelStartHold === 'function') cancelStartHold();
        clientLog('[HomeHold] START held - going home');
        if (typeof Sfx !== 'undefined') Sfx.play('back');
        if (typeof kioskEvent === 'function') kioskEvent('hold_home', null, { from: typeof currentAppMode !== 'undefined' ? currentAppMode : null });
        goHome();
    }, HOME_HOLD_MS);
}

// Called by gamepad.js on gamepad_start_up
function homeHoldUp() {
    clearTimeout(homeHoldShowTimer);
    clearTimeout(homeHoldTimer);
    homeHoldShowTimer = null;
    homeHoldTimer = null;
    homeHoldHide();
}
