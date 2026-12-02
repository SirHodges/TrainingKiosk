/* home.js - Home screen: pick SkillPlayer, Quiz Challenge or GeoGame with mouse, keyboard or gamepad */

const HOME_MODES = ['skillplayer', 'quiz', 'geo'];
const HOME_TITLES = { skillplayer: 'SkillPlayer', quiz: 'Quiz Challenge', geo: 'GeoGame' };
let homeSelectedIndex = 0;

function isAtHome() {
    return currentAppMode === 'home';
}

// Highlight a card (0 = SkillPlayer, 1 = Quiz Challenge, 2 = GeoGame)
function homeSelect(index) {
    homeSelectedIndex = Math.max(0, Math.min(HOME_MODES.length - 1, index));
    document.querySelectorAll('.home-card').forEach(card => {
        card.classList.toggle('selected', Number(card.dataset.index) === homeSelectedIndex);
    });
}

// Open the highlighted (or given) card. inputSource: 'mouse' | 'gamepad' | 'keyboard'
function homeActivate(index, inputSource) {
    if (typeof index === 'number') homeSelect(index);
    const mode = HOME_MODES[homeSelectedIndex];

    // GeoGame is a separate full-screen module (geogame.js); it opens over the home screen
    if (mode === 'geo') {
        if (typeof openGeoGame === 'function') openGeoGame(inputSource);
        return;
    }

    document.body.classList.remove('at-home');
    switchAppMode(mode);

    // Arriving by controller pre-selects gamepad input for the quiz, mouse click pre-selects mouse
    if (mode === 'quiz' && typeof setInputMode === 'function') {
        setInputMode(inputSource === 'gamepad' ? 'gamepad' : 'mouse');
    }
}

// Back to the home screen from any activity
function goHome() {
    if (typeof geoIsOpen === 'function' && geoIsOpen()) closeGeoGame();
    if (currentAppMode === 'quiz' && typeof resetQuiz === 'function') {
        resetQuiz();
    }
    // Stop any playing video
    document.querySelectorAll('video').forEach(v => { try { v.pause(); } catch (e) { } });

    currentAppMode = 'home';
    document.body.classList.add('at-home');
    homeSelect(homeSelectedIndex);
}

// SELECT on the controller goes home, except mid-game
function canGoHomeFromGamepad() {
    if (isAtHome()) return false;
    if (currentAppMode === 'quiz') {
        const game = document.getElementById('quiz-game-screen');
        const countdown = document.getElementById('quiz-countdown-screen');
        if ((game && game.classList.contains('active')) ||
            (countdown && countdown.classList.contains('active'))) return false;
    }
    return true;
}

// Called from gamepad.js handlers. Return true if the event was used by the home screen.
function homeHandleDpad(direction) {
    if (!isAtHome()) return false;
    if (direction === 'left') homeSelect(homeSelectedIndex - 1);
    if (direction === 'right') homeSelect(homeSelectedIndex + 1);
    return true;
}

function homeHandleButton(data) {
    if (data && data.action === 'select') {
        if (canGoHomeFromGamepad()) goHome();
        return true;
    }
    if (!isAtHome()) return false;
    // Any face button (A/B/X/Y) opens the highlighted card
    if (data && data.action === 'answer') homeActivate(undefined, 'gamepad');
    return true;
}

function homeHandleStart() {
    if (!isAtHome()) return false;
    homeActivate(undefined, 'gamepad');
    return true;
}

// Keyboard: arrows + Enter on the home screen, Escape goes home
document.addEventListener('keydown', (e) => {
    if (isAtHome()) {
        if (e.key === 'ArrowLeft') { homeSelect(homeSelectedIndex - 1); e.preventDefault(); }
        else if (e.key === 'ArrowRight') { homeSelect(homeSelectedIndex + 1); e.preventDefault(); }
        else if (e.key === 'Enter' || e.key === ' ') { homeActivate(undefined, 'keyboard'); e.preventDefault(); }
    } else if (e.key === 'Escape' && !quizIsGameActive && document.activeElement.tagName !== 'INPUT') {
        goHome();
    }
});

// Start on the home screen
currentAppMode = 'home';
document.body.classList.add('at-home');
homeSelect(0);
