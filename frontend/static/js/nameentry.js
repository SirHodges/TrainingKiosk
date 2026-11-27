/* nameentry.js - Type a leaderboard name with any controller.
   D-pad moves the highlight over the on-screen keyboard and buttons,
   A (or X/Y) presses the highlighted key, B deletes a letter, START submits. */

const NAME_PRESS_CODES = [288, 289, 291, 304, 307, 308];   // A, X, Y (SNES-style pad and 8BitDo)
const NAME_DELETE_CODES = [290, 305];                       // B
const NAME_SUBMIT_CODES = [297, 314];                       // START
const NAME_INPUT_GUARD_MS = 800;   // ignore presses mashed as the name entry appears

let nameFocusRow = -1;    // -1 = no highlight yet (mouse users never see one)
let nameFocusCol = 0;

function nameEntryIsOpen() {
    const entry = document.getElementById('quiz-name-entry');
    const end = document.getElementById('quiz-end-screen');
    if (!entry || entry.classList.contains('hidden')) return false;
    if (!end || !end.classList.contains('active')) return false;
    if (currentAppMode !== 'quiz') return false;
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return false;
    return true;
}

// Rows of focusable buttons: the 3 keyboard rows, then Submit / No thank you
function nameEntryRows() {
    const rows = [...document.querySelectorAll('#virtual-keyboard .keyboard-row')]
        .map(r => [...r.querySelectorAll('button')]);
    const actions = [document.getElementById('quiz-submit-score-btn'), document.getElementById('quiz-skip-name-btn')]
        .filter(b => b && b.offsetParent !== null);
    if (actions.length) rows.push(actions);
    return rows.filter(r => r.length);
}

function nameEntryReset() {
    nameFocusRow = -1;
    nameFocusCol = 0;
    window.nameEntryShownAt = Date.now();
    document.querySelectorAll('#quiz-name-entry .gp-focus').forEach(b => b.classList.remove('gp-focus'));
}

function nameEntryPaint() {
    document.querySelectorAll('#quiz-name-entry .gp-focus').forEach(b => b.classList.remove('gp-focus'));
    const rows = nameEntryRows();
    if (nameFocusRow < 0 || !rows[nameFocusRow]) return;
    const btn = rows[nameFocusRow][nameFocusCol];
    if (btn) btn.classList.add('gp-focus');
}

function nameEntryFocusedButton() {
    const rows = nameEntryRows();
    return (rows[nameFocusRow] || [])[nameFocusCol] || null;
}

function nameEntryMove(direction) {
    const rows = nameEntryRows();
    if (!rows.length) return;
    if (nameFocusRow < 0) {                 // first touch: just show the highlight on Q
        nameFocusRow = 0; nameFocusCol = 0;
        nameEntryPaint();
        return;
    }
    const row = rows[nameFocusRow];
    if (direction === 'left') nameFocusCol = (nameFocusCol - 1 + row.length) % row.length;
    else if (direction === 'right') nameFocusCol = (nameFocusCol + 1) % row.length;
    else if (direction === 'up' || direction === 'down') {
        const next = nameFocusRow + (direction === 'up' ? -1 : 1);
        if (next < 0 || next >= rows.length) return;
        // Land on the key closest (left-right) to the current one
        const cur = row[nameFocusCol].getBoundingClientRect();
        const cx = cur.left + cur.width / 2;
        let best = 0, bestDist = Infinity;
        rows[next].forEach((b, i) => {
            const r = b.getBoundingClientRect();
            const d = Math.abs(r.left + r.width / 2 - cx);
            if (d < bestDist) { bestDist = d; best = i; }
        });
        nameFocusRow = next;
        nameFocusCol = best;
    }
    nameEntryPaint();
}

function nameEntryGuarded() {
    return Date.now() - (window.nameEntryShownAt || 0) < NAME_INPUT_GUARD_MS;
}

// D-pad (called from gamepad.js). Returns true if used.
function nameEntryHandleDpad(direction) {
    if (!nameEntryIsOpen()) return false;
    if (!nameEntryGuarded()) nameEntryMove(direction);
    return true;
}

// Buttons come in raw so every controller maps the same way
socket.on('raw_evdev_button', (d) => {
    if (!nameEntryIsOpen() || nameEntryGuarded()) return;
    const code = d.scancode;

    if (NAME_SUBMIT_CODES.includes(code)) {
        window.quizEndedAt = Date.now();     // so this START press doesn't also restart a game
        submitQuizScore();
        return;
    }
    if (NAME_DELETE_CODES.includes(code)) {
        pressBackspace();
        return;
    }
    if (NAME_PRESS_CODES.includes(code)) {
        if (nameFocusRow < 0) { nameEntryMove('right'); return; }   // first press shows the highlight
        const btn = nameEntryFocusedButton();
        if (btn) {
            if (btn.id === 'quiz-submit-score-btn' || btn.id === 'quiz-skip-name-btn') window.quizEndedAt = Date.now();
            btn.classList.add('gp-pressed');
            setTimeout(() => btn.classList.remove('gp-pressed'), 150);
            btn.click();
        }
    }
});
