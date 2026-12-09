/* quiz.js — Quiz game: state machine, timer, scoring, streaks, 2P steal, countdown */

let quizQuestions = [];
let quizCurrentQuestionIndex = 0;
let quizScore = 0;
// 2-Player State
let quizPlayerCount = 1;
let quizScores = { p1: 0, p2: 0 };
let quizLocks = { p1: false, p2: false };
// let quizTimers = { p1: 60, p2: 60 }; // Removed legacy individual timers
let quizStreaks = { p1: 0, p2: 0 };

// Legacy/Global (used for 1P or tracking)
let quizTimeRemaining = kioskSetting('quiz.round_seconds');

let quizTimerInterval = null;
let quizIsGameActive = false;
let quizIsAnswerLocked = false;
let endScreenAutoReturnTimer = null;
let quizSessionId = null;

let inputMode = 'mouse';

let quizStreak = 0;
let streakTimerTimeout = null;
let streakExpiryInterval = null;
const STREAK_EXPIRY_TIME = 7000; // 7 seconds
let streakTimeRemaining = STREAK_EXPIRY_TIME;

// Answer Tracking State
let questionDisplayTime = 0; // Timestamp when question was shown

// Detailed Stats Tracking
let gameStats = {
    correct: 0,
    wrong: 0,
    skips: 0,
    streakCount: 0, // Number of times a 3+ streak was achieved
    bestStreak: 0  // Highest streak level reached
};
let currentStreakLevel = 0; // To track if we just entered a new streak level

const quizElements = {
    timerFill: document.getElementById('quiz-timer-fill'),
    timerText: document.getElementById('quiz-timer-text'),
    score: document.getElementById('quiz-score'),
    questionNum: document.getElementById('quiz-question-num'),
    totalQuestions: document.getElementById('quiz-total-questions'),
    questionText: document.getElementById('quiz-question-text'),
    answersContainer: document.getElementById('quiz-answers-container'),
    feedback: document.getElementById('quiz-feedback'),
    finalScore: document.getElementById('quiz-final-score'),
    nameEntry: document.getElementById('quiz-name-entry'),
    playerName: document.getElementById('quiz-player-name'),
    endScoresList: document.getElementById('quiz-end-scores-list'),
    sidebarScoresList: document.getElementById('sidebar-scores-list'),
    stealIndicator: document.getElementById('steal-indicator'),
    stealText: document.getElementById('steal-text'),
    stealRing: document.getElementById('steal-ring-progress')
};

let stealTimerInterval = null;

function setInputMode(mode) {
    inputMode = mode;

    // Update toggle button states
    document.querySelectorAll('.input-toggle-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.mode === mode);
    });

    // Update answer container layout
    const answersContainer = document.getElementById('quiz-answers-container');
    if (answersContainer) {
        if (mode === 'gamepad') {
            answersContainer.classList.add('diamond-layout');
        } else {
            answersContainer.classList.remove('diamond-layout');
        }
    }

    // Update Start Quiz button text
    const startLabel = document.querySelector('#quiz-start-btn .start-label');
    if (startLabel) {
        startLabel.innerHTML = mode === 'gamepad' ? bi('Hold START to begin', 'Maintenez START pour commencer') : bi('Start Quiz', 'Commencer le quiz');
    }
}

function showQuizScreen(screenName) {
    document.querySelectorAll('.quiz-screen').forEach(screen => screen.classList.remove('active'));
    document.getElementById(`quiz-${screenName}-screen`).classList.add('active');
}

function cancelBinding() {
    showQuizStartScreen();
}

function resetQuiz() {
    resetGameState();

    // Reset all state
    quizQuestions = [];
    quizCurrentQuestionIndex = 0;
    quizScore = 0;
    quizTimeRemaining = kioskSetting('quiz.round_seconds');
    quizIsAnswerLocked = false;

    // Reset UI
    quizElements.playerName.value = '';
    quizElements.nameEntry.classList.add('hidden');
    
    // Instantly reset timer display to full
    updateQuizTimerDisplay(true);

    // Reset streak
    resetStreak();

    // Show start screen
    showQuizScreen('start');

    // Reset UI Elements that might be hidden
    document.querySelectorAll('.input-toggle-btn').forEach(btn => btn.style.display = 'flex');
}

function showQuizStartScreen() {
    // Cancel auto-return timer if user clicks Play Again manually
    if (endScreenAutoReturnTimer) {
        clearInterval(endScreenAutoReturnTimer);
        endScreenAutoReturnTimer = null;
    }
    resetQuiz();
    loadQuizLeaderboard();
}

// New function to update rules based on mode selection
function updateQuizRules(mode) {
    const rules1p = document.getElementById('quiz-rules-1p');
    const rules2p = document.getElementById('quiz-rules-2p');
    const hint = document.querySelector('.quiz-hint');

    if (mode == 2) {
        if (rules1p) rules1p.classList.add('hidden');
        if (rules2p) rules2p.classList.remove('hidden');
        if (hint) hint.classList.add('hidden'); // Hint doesn't apply to lockout mode
    } else {
        if (rules1p) rules1p.classList.remove('hidden');
        if (rules2p) rules2p.classList.add('hidden');
        if (hint) hint.classList.remove('hidden');
    }
}

async function startQuiz() {
    resetGameState(); // Ensure clean slate

    try {
        // Add timestamp to prevent caching
        const response = await fetch(`/api/quiz/start?t=${Date.now()}`, { method: 'POST' });
        const data = await response.json();

        if (data.success) {
            quizSessionId = data.session_id;
            // Check player mode & count first
            const playerModeInput = document.querySelector('input[name="player-mode"]:checked');
            quizPlayerCount = playerModeInput ? parseInt(playerModeInput.value) : 1;

            // FORCE GAMEPAD FOR 2-PLAYER
            if (quizPlayerCount > 1) {
                setInputMode('gamepad');
                // Hide toggles to prevent switching
                document.querySelectorAll('.input-toggle-btn').forEach(btn => btn.style.display = 'none');

                // Initialize 2-Player State
                quizScores = { p1: 0, p2: 0 };
                // quizTimers = { p1: 60, p2: 60 }; // Removed legacy
                quizStreaks = { p1: 0, p2: 0 };
                quizLocks = { p1: false, p2: false };
                quizTimeRemaining = kioskSetting('quiz.round_seconds'); // Use shared timer
            } else {
                // 1-Player State
                document.querySelectorAll('.input-toggle-btn').forEach(btn => btn.style.display = 'flex');
                quizTimeRemaining = kioskSetting('quiz.round_seconds');
                quizStreak = 0;
            }

            quizQuestions = data.questions;
            quizCurrentQuestionIndex = 0;
            quizIsGameActive = true;
            // Locked until the first question is shown (displayQuizQuestion unlocks),
            // so presses on the binding/countdown screens don't answer Q1 unseen
            quizIsAnswerLocked = true;

            // Reset stats
            gameStats = {
                correct: 0,
                wrong: 0,
                skips: 0,
                streakCount: 0,
                bestStreak: 0
            };
            currentStreakLevel = 0;

            quizElements.totalQuestions.textContent = quizQuestions.length;

            // Reset Score Displays
            updateScoreDisplay(); // Will handle hiding/showing p1/p2 containers
            updateQuizTimerDisplay(true); // Reset timer UI to 100% instantly
            if (inputMode === 'gamepad') {
                showQuizScreen('binding');

                // Update binding text based on mode
                const statusText = document.getElementById('binding-status-text');
                if (statusText) {
                    statusText.innerHTML = quizPlayerCount > 1 ? biInline("Waiting for Player 1...", "En attente du joueur 1…") : biInline("Press any button to start...", "Appuyez sur un bouton pour commencer…");
                    const subtitle = document.querySelector('#quiz-binding-screen .binding-subtitle');
                    if (subtitle) subtitle.innerHTML = quizPlayerCount > 1
                        ? bi('Each player presses a button on their own controller: Player 1 first, then Player 2',
                             'Chaque joueur appuie sur un bouton de sa manette : joueur 1 d\'abord, puis joueur 2')
                        : bi('The first gamepad to press will control this quiz', 'La première manette utilisée contrôlera ce quiz');
                    statusText.style.color = "white"; // Reset color

                    // Cancel button stays visible to allow going back
                    const cancelBtn = document.getElementById('binding-cancel-btn');
                    if (cancelBtn) cancelBtn.style.display = 'inline-block';
                }

                // Tell backend to start listening
                if (socket && socket.connected) {
                    socket.emit('start_binding', { player_count: quizPlayerCount });
                }
            } else {
                // Mouse Mode: Show countdown screen directly
                showQuizScreen('countdown');
                runCountdown();
            }
        } else {
            console.error('Quiz data load failed');
        }
    } catch (error) {
        console.error('Failed to start quiz:', error);
    }
}

// Guard so only one countdown can run at a time (gamepad_bound and the
// binding-screen failsafe can both try to start one)
let quizCountdownRunning = false;

function runCountdown() {
    // Note: quizIsGameActive is already true here (startQuiz sets it), so the
    // guard checks the countdown flag and whether the game screen is showing.
    const gameScreen = document.getElementById('quiz-game-screen');
    if (quizCountdownRunning || (gameScreen && gameScreen.classList.contains('active'))) {
        console.log('[Quiz] runCountdown ignored - countdown or game already running');
        return;
    }
    quizCountdownRunning = true;

    const countdownEl = document.getElementById('countdown-number');
    let count = 3;
    countdownEl.textContent = count;
    countdownEl.className = 'countdown-number countdown-pop';
    if (typeof Sfx !== 'undefined') Sfx.play('count');

    const countdownInterval = setInterval(() => {
        count--;
        if (count > 0) {
            if (typeof Sfx !== 'undefined') Sfx.play('count');
            countdownEl.textContent = count;
            countdownEl.className = 'countdown-number';
            // Trigger reflow for animation restart
            void countdownEl.offsetWidth;
            countdownEl.className = 'countdown-number countdown-pop';
        } else if (count === 0) {
            if (typeof Sfx !== 'undefined') Sfx.play('go');
            countdownEl.textContent = 'GO!';
            countdownEl.className = 'countdown-number countdown-go';
            // Transition to game after 750ms
            clearInterval(countdownInterval);
            setTimeout(() => {
                quizCountdownRunning = false;
                quizIsGameActive = true;
                window.quizStartedAt = Date.now();
                if (typeof kioskEvent === 'function') kioskEvent('quiz_start', 'quiz', { players: quizPlayerCount, input: inputMode });
                showQuizScreen('game');
                displayQuizQuestion();
                startQuizTimer();
            }, 750);
        }
    }, 750);
}

function startQuizTimer() {
    updateQuizTimerDisplay();
    updateScoreDisplay(); // Refresh UI state

    // Never let two game timers run at once (that made the clock run 2x fast)
    clearInterval(quizTimerInterval);

    quizTimerInterval = setInterval(() => {
        if (!quizIsGameActive) return;

        // Shared Timer Logic for both modes
        if (quizTimeRemaining > 0) {
            quizTimeRemaining--;
            updateQuizTimerDisplay();
        } else {
            clearInterval(quizTimerInterval);
            endQuiz();
        }

        // Legacy: if we want individual timers for something else, we can keep them, 
        // but user requested a shared top timer.
    }, 1000);
}

function updateQuizTimerDisplay(instant = false) {
    // SHARED TIMER DISPLAY (For both 1P and 2P)
    const minutes = Math.floor(quizTimeRemaining / 60);
    const seconds = Math.floor(quizTimeRemaining % 60);
    quizElements.timerText.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;

    if (instant) {
        quizElements.timerFill.style.transition = 'none';
    }

    // Update timer bar
    const percentage = Math.max(0, Math.min(100, (quizTimeRemaining / kioskSetting('quiz.round_seconds')) * 100));
    quizElements.timerFill.style.width = `${percentage}%`;
    
    if (instant) {
        // Force reflow
        void quizElements.timerFill.offsetWidth;
        quizElements.timerFill.style.transition = '';
    }

    // Change color when low (under 30 seconds)
    if (quizTimeRemaining <= 30) {
        quizElements.timerFill.classList.add('low');
    } else {
        quizElements.timerFill.classList.remove('low');
    }

    // Hide individual player timers if they exist
    ['p1', 'p2'].forEach(p => {
        const el = document.getElementById(`${p}-timer`);
        if (el) el.style.display = 'none';
    });
}

function applyQuizPenalty(seconds, playerIndex = 1) {
    if (!seconds) return;   // penalty set to 0 in settings
    // Always subtract from SHARED timer
    quizTimeRemaining = Math.max(0, quizTimeRemaining - seconds);
    updateQuizTimerDisplay();

    if (quizPlayerCount > 1) {
        showQuizFeedback(`-${seconds}s`, 'penalty', playerIndex);
    } else {
        showQuizFeedback(bi(`-${seconds} seconds!`, `−${seconds} secondes!`), 'penalty');
    }
}

function updateScoreDisplay() {
    if (quizPlayerCount > 1) {
        // 2-Player UI
        document.getElementById('p1-score-container').classList.remove('hidden');
        document.getElementById('p2-score-container').classList.remove('hidden');
        document.getElementById('single-player-score-container').classList.add('hidden');

        document.getElementById('p1-score-val').textContent = quizScores.p1;
        document.getElementById('p2-score-val').textContent = quizScores.p2;
        updatePlayerStreakBadge('p1');
        updatePlayerStreakBadge('p2');
    } else {
        // 1-Player UI
        document.getElementById('p1-score-container').classList.add('hidden');
        document.getElementById('p2-score-container').classList.add('hidden');
        document.getElementById('single-player-score-container').classList.remove('hidden');

        quizElements.score.textContent = quizScore;
    }
}

function displayQuizQuestion() {
    if (quizCurrentQuestionIndex >= quizQuestions.length) {
        // End of quiz
        endQuiz();
        return;
    }

    // Reset Locks for 2-Player
    quizLocks = { p1: false, p2: false };
    document.querySelectorAll('.lock-overlay').forEach(el => el.classList.add('hidden'));
    document.querySelectorAll('.lockout-bar').forEach(el => el.classList.add('hidden')); // Clear bars
    document.querySelectorAll('.player-score-container').forEach(el => el.classList.remove('locked', 'active-turn'));

    // Update Scores
    updateScoreDisplay();

    const question = quizQuestions[quizCurrentQuestionIndex];
    quizElements.questionNum.textContent = quizCurrentQuestionIndex + 1;
    quizElements.questionText.textContent = question.question;

    // Clear previous answers
    quizElements.answersContainer.innerHTML = '';
    quizElements.feedback.textContent = '';
    quizElements.feedback.className = 'quiz-feedback';

    // Reapply diamond layout if in gamepad mode
    if (inputMode === 'gamepad') {
        quizElements.answersContainer.classList.add('diamond-layout');
    } else {
        quizElements.answersContainer.classList.remove('diamond-layout');
    }

    // Hide skip button (will fade in after 2 seconds)
    const skipBtn = document.getElementById('quiz-skip-btn');
    if (skipBtn) {
        skipBtn.classList.remove('skip-fade-in');
        skipBtn.classList.add('skip-hidden');
    }

    // Lock answers during delay
    quizIsAnswerLocked = true;

    // Reset Steal UI and Timer
    clearInterval(stealTimerInterval);
    if (quizElements.stealIndicator) quizElements.stealIndicator.classList.add('hidden');


    // Record when question was displayed for timing tracking
    questionDisplayTime = Date.now();

    // Create answer buttons with letter prefixes (hidden initially)
    const letters = ['A', 'B', 'C', 'D'];

    question.answers.forEach((answer, index) => {
        let label = letters[index];
        let colorClass = '';

        // Custom Gamepad Mapping:
        // Top(0): X (Blue)
        // Right(1): A (Red)
        // Bottom(2): B (Yellow)
        // Left(3): Y (Green)
        if (inputMode === 'gamepad') {
            if (index === 0) { label = 'X'; colorClass = 'blue'; }
            if (index === 1) { label = 'A'; colorClass = 'red'; }
            if (index === 2) { label = 'B'; colorClass = 'yellow'; }
            if (index === 3) { label = 'Y'; colorClass = 'green'; }
        }

        const btn = document.createElement('button');
        btn.className = 'quiz-answer-btn answer-hidden';
        btn.innerHTML = `<span class="answer-letter ${colorClass}">${label}</span> ${answer}`;
        btn.addEventListener('click', () => selectQuizAnswer(index, 1));
        quizElements.answersContainer.appendChild(btn);
    });

    // After 1 second, start fade in AND unlock (reduced delay)
    setTimeout(() => {
        const buttons = quizElements.answersContainer.querySelectorAll('.quiz-answer-btn');
        buttons.forEach(btn => {
            btn.classList.remove('answer-hidden');
            btn.classList.add('answer-fade-in');
        });

        quizIsAnswerLocked = false;
        const skipBtn = document.getElementById('quiz-skip-btn');
        if (skipBtn) {
            skipBtn.classList.remove('skip-hidden');
            skipBtn.classList.add('skip-fade-in');
        }
    }, 1000);
}

async function selectQuizAnswer(answerIndex, playerIndex = 1) {
    const pKey = 'p' + playerIndex;

    // Checks
    if (!quizIsGameActive) return;
    if (quizPlayerCount > 1) {
        if (quizLocks[pKey]) return; // This player is locked
        if (quizIsAnswerLocked) return; // Game is transitioning
    } else {
        if (quizIsAnswerLocked) return;
    }

    // In 1P mode, lock immediately. In 2P, we wait for result to lock specific player or game.
    if (quizPlayerCount === 1) quizIsAnswerLocked = true;

    // Disable all buttons visual feedback if 1P? No, keep it dynamic.
    const buttons = quizElements.answersContainer.querySelectorAll('.quiz-answer-btn');

    try {
        // Calculate time to answer
        const timeToAnswer = Date.now() - questionDisplayTime;

        const response = await fetch('/api/quiz/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                session_id: quizSessionId,
                question_index: quizCurrentQuestionIndex,
                answer_index: answerIndex,
                player: playerIndex,
                time_ms: timeToAnswer,
                streak_count: quizStreak,
                timestamp: new Date().toISOString()
            })
        });

        const data = await response.json();

        if (data.correct) {
            // ANSWER CORRECT
            // Lock game immediately
            quizIsAnswerLocked = true;

            // Highlight Correct Button
            if (buttons[data.correct_index]) buttons[data.correct_index].classList.add('correct');

            // Play Sound
            if (typeof Sfx === 'undefined' || Sfx.enabled()) {
                soundRight.currentTime = 0;
                soundRight.play().catch(() => { });
            }

            // Update Score
            if (quizPlayerCount > 1) {
                quizScores[pKey]++;

                // TIME BONUS for 2P
                quizTimeRemaining = Math.min(quizTimeRemaining + kioskSetting('quiz.correct_bonus_seconds'), kioskSetting('quiz.max_seconds'));
                updateQuizTimerDisplay();

                updateStreak(true, playerIndex);

                updateScoreDisplay();

                // Highlight winner box
                const pContainer = document.getElementById(pKey + '-score-container');
                if (pContainer) pContainer.classList.add('active-turn');
                showQuizFeedback('+1 Point!', 'correct', playerIndex);
            } else {
                // 1P Logic
                const streakBonus = quizStreak >= 2 ? Math.min(quizStreak - 1, 5) : 0;
                const pointsEarned = 10 + streakBonus;
                quizScore += pointsEarned;
                quizElements.score.textContent = quizScore;
                showFloatingScore(pointsEarned);
                quizTimeRemaining = Math.min(quizTimeRemaining + kioskSetting('quiz.correct_bonus_seconds'), kioskSetting('quiz.max_seconds'));
                updateQuizTimerDisplay();
                const bonus = kioskSetting('quiz.correct_bonus_seconds');
                showQuizFeedback(bonus > 0 ? bi(`Correct! +${secondsText(bonus)}`, `Bonne réponse! +${secondsTextFr(bonus)}`) : bi('Correct!', 'Bonne réponse!'), 'correct');
                updateStreak(true);
            }

            // Next Question Delay
            setTimeout(() => {
                if (quizIsGameActive) {
                    quizCurrentQuestionIndex++;
                    quizIsAnswerLocked = false;
                    displayQuizQuestion();
                }
            }, 1000);

        } else {
            // ANSWER WRONG
            if (typeof Sfx !== 'undefined') Sfx.play('wrong');
            if (quizPlayerCount > 1) {
                // Lock THIS player
                quizLocks[pKey] = true;

                // NO TIME PENALTY for 2P as requested (Locked timer remains)
                updateStreak(false, playerIndex);

                const pOverlay = document.getElementById(pKey + '-lock-overlay');
                const pContainer = document.getElementById(pKey + '-score-container');
                const pLockBar = document.getElementById(pKey + '-lock-bar'); // New Bar

                if (pOverlay) {
                    // Fresh content every time (it may still say SKIPPED from an earlier question)
                    pOverlay.innerHTML = `<div class="lock-msg">${bi('WRONG', 'FAUX')}</div>`;
                    pOverlay.classList.remove('hidden');
                }
                clearPlayerFeedback(pKey);   // nothing faint showing behind the overlay
                if (pLockBar) pLockBar.classList.remove('hidden'); // Show Bar
                if (pContainer) pContainer.classList.add('locked');

                // Visual feedback
                if (buttons[answerIndex]) buttons[answerIndex].classList.add('wrong');

                // Check if BOTH are locked
                if (quizLocks.p1 && quizLocks.p2) {
                    showQuizFeedback(bi("Both Players Locked! Moving on...", "Les deux joueurs sont bloqués! On continue…"), 'penalty');
                    quizIsAnswerLocked = true; // Stop inputs

                    // Reveal correct answer
                    if (buttons[data.correct_index]) buttons[data.correct_index].classList.add('correct');

                    setTimeout(() => {
                        if (quizIsGameActive) {
                            quizCurrentQuestionIndex++;
                            quizIsAnswerLocked = false;
                            displayQuizQuestion();
                        }
                    }, 1500);
                } else {
                    // Just this player locked (the overlay countdown says it, no extra text)

                    const currentQIndex = quizCurrentQuestionIndex;

                    // Initialize Lock Visual (Countdown)
                    if (pOverlay) {
                        pOverlay.innerHTML = `<div class="lock-countdown">${kioskSetting('quiz.lockout_seconds')}</div>`;
                    }

                    // Countdown Timer (Logic + sync check)
                    let lockTime = kioskSetting('quiz.lockout_seconds') * 1000; // ms
                    const intervalStep = 100;
                    const lockInterval = setInterval(() => {
                        if (!quizIsGameActive || quizCurrentQuestionIndex !== currentQIndex) {
                            clearInterval(lockInterval);
                            return;
                        }

                        lockTime -= intervalStep;

                        // Update Countdown Text
                        if (pOverlay) {
                            const seconds = Math.ceil(lockTime / 1000);
                            const cntEl = pOverlay.querySelector('.lock-countdown');
                            if (cntEl) cntEl.textContent = Math.max(1, seconds);
                        }

                        if (lockTime <= 0) {
                            clearInterval(lockInterval);
                            quizLocks[pKey] = false;
                            if (pOverlay) pOverlay.classList.add('hidden');
                            if (pLockBar) pLockBar.classList.add('hidden'); // Hide Bar
                            if (pContainer) pContainer.classList.remove('locked');
                        }
                    }, intervalStep);
                }

            } else {
                // 1P Logic (Penalty)
                gameStats.wrong++;
                const penalty = kioskSetting('quiz.wrong_penalty_seconds');
                showQuizFeedback(penalty > 0 ? bi(`Wrong! -${secondsText(penalty)} penalty`, `Mauvaise réponse! −${secondsTextFr(penalty)}`) : bi('Wrong!', 'Mauvaise réponse!'), 'penalty');
                applyQuizPenalty(penalty);
                updateStreak(false);

                if (buttons[answerIndex]) buttons[answerIndex].classList.add('wrong');
                if (buttons[data.correct_index]) buttons[data.correct_index].classList.add('correct');

                quizIsAnswerLocked = true;
                setTimeout(() => {
                    if (quizIsGameActive) {
                        quizCurrentQuestionIndex++;
                        quizIsAnswerLocked = false;
                        displayQuizQuestion();
                    }
                }, 800);
            }
        }

    } catch (error) {
        console.error('Failed to check answer:', error);
        quizIsAnswerLocked = false;
    }
}

function showFloatingScore(points) {
    const floatingScore = document.getElementById('floating-score');
    if (floatingScore) {
        floatingScore.textContent = `+${points}`;
        floatingScore.classList.remove('animate');
        void floatingScore.offsetWidth; // Force reflow
        floatingScore.classList.add('animate');
    }
}

function showQuizFeedback(message, type, playerIndex = null) {
    // If playerIndex provided and valid, show there
    if (quizPlayerCount > 1 && playerIndex) {
        const pKey = 'p' + playerIndex;
        const el = document.getElementById(`${pKey}-feedback`);
        if (el) {
            el.innerHTML = message;   // our own fixed text only (bi())
            el.className = `player-feedback ${type}`;
            // Clear after delay
            setTimeout(() => {
                el.textContent = '';
                el.className = 'player-feedback';
            }, 2000);
        }
    } else {
        // Global feedback (1P or fallback)
        quizElements.feedback.innerHTML = message;   // our own fixed text only (bi())
        quizElements.feedback.className = `quiz-feedback ${type}`;
    }
}

// 2-Player: blank a player's small feedback line (e.g. when their lock overlay covers the panel)
function clearPlayerFeedback(pKey) {
    const el = document.getElementById(pKey + '-feedback');
    if (el) {
        el.textContent = '';
        el.className = 'player-feedback';
    }
}

function resetStreak() {
    quizStreak = 0;
    streakTimeRemaining = STREAK_EXPIRY_TIME;
    clearTimeout(streakTimerTimeout);
    clearInterval(streakExpiryInterval);
    streakTimerTimeout = null;
    streakExpiryInterval = null;

    const indicator = document.getElementById('streak-indicator');
    if (indicator) {
        indicator.classList.add('hidden');
        indicator.classList.remove('streak-pop');
    }
}

function getStreakText(streak) {
    if (streak > gameStats.bestStreak) {
        gameStats.bestStreak = streak;
    }

    // Count distinct streaks (3 or more)
    // If we just hit 3, count it.
    if (streak >= 3 && streak > currentStreakLevel) {
        // Determine if this is a "new" streak event or just continuation
        // For simplicity, let's just count every time we cross the threshold of 3 from 2
        if (streak === 3) {
            gameStats.streakCount++;
        }
    }
    currentStreakLevel = streak;

    if (streak >= 7) return 'PARAGOD!';
    if (streak >= 6) return bi('ULTRASTREAK!', 'ULTRA-SÉRIE!');
    if (streak >= 5) return bi('Megastreak!', 'Méga-série!');
    if (streak >= 4) return bi('On Fire!', 'En feu!');
    return bi('Streak!', 'Série!');
}

function getStreakLevel(streak) {
    if (streak >= 7) return 'paragod';
    if (streak >= 6) return 'ultra';
    if (streak >= 5) return 'mega';
    if (streak >= 4) return 'fire';
    return 'basic';
}

// A short rising sound when a streak starts or moves up a level (not on every answer)
function quizStreakSound(n) {
    const min = kioskSetting('quiz.streak_min');
    if (n === min || (n > min && n >= 4 && n <= 7)) { if (typeof Sfx !== 'undefined') Sfx.play('streak'); }
}

function updateStreak(correct, playerIndex = 1) {
    if (quizPlayerCount > 1) {
        // 2-Player Streak Logic
        const pKey = 'p' + playerIndex;
        if (correct) {
            quizStreaks[pKey]++;
        } else {
            quizStreaks[pKey] = 0;
        }
        updatePlayerStreakBadge(pKey, correct);
        if (correct) quizStreakSound(quizStreaks[pKey]);
    } else {
        // 1-Player Standard Logic
        if (correct) {
            quizStreak++;
            gameStats.correct++;

            // Track best streak
            if (quizStreak > gameStats.bestStreak) {
                gameStats.bestStreak = quizStreak;
            }

            // Track streak occurrences (simple approach: count when we hit 3)
            if (quizStreak === 3) {
                gameStats.streakCount++;
            }
            quizStreakSound(quizStreak);

            // Only show indicator once the streak reaches the setting (3 by default)
            if (quizStreak >= kioskSetting('quiz.streak_min')) {
                const indicator = document.getElementById('streak-indicator');
                const streakText = document.getElementById('streak-text');
                if (indicator && streakText) {
                    // Update text
                    streakText.innerHTML = getStreakText(quizStreak);

                    // Update visual level
                    indicator.className = `streak-indicator streak-${getStreakLevel(quizStreak)}`;

                    // Trigger pop animation
                    indicator.classList.remove('streak-pop');
                    void indicator.offsetWidth; // Force reflow
                    indicator.classList.add('streak-pop');

                    // Reset and start the expiry timer
                    startStreakTimer();
                }
            }
        } else {
            // Wrong answer or skip breaks streak
            resetStreak();
        }
    }
}

// 2-Player streak chip under each player's score (shown from the same streak as 1P)
const PLAYER_STREAK_LABELS = { basic: 'Streak! · Série!', fire: 'On Fire! · En feu!', mega: 'Megastreak! · Méga-série!', ultra: 'ULTRASTREAK! · ULTRA-SÉRIE!', paragod: 'PARAGOD!' };
const PLAYER_STREAK_FLAME = '<svg class="ps-flame" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' +
    '<path d="M13.5.67s.74 2.65.74 4.8c0 2.06-1.35 3.73-3.41 3.73-2.07 0-3.63-1.67-3.63-3.73l.03-.36C5.21 7.51 4 10.62 4 14c0 4.42 3.58 8 8 8s8-3.58 8-8C20 8.61 17.41 3.8 13.5.67zM11.71 19c-1.78 0-3.22-1.4-3.22-3.14 0-1.62 1.05-2.76 2.81-3.12 1.77-.36 3.6-1.21 4.62-2.58.39 1.29.59 2.65.59 4.04 0 2.65-2.15 4.8-4.8 4.8z"/></svg>';

function updatePlayerStreakBadge(pKey, pop = false) {
    const el = document.getElementById(pKey + '-streak');
    if (!el) return;
    const n = quizStreaks[pKey] || 0;
    if (n < kioskSetting('quiz.streak_min')) {
        el.className = 'player-streak hidden';
        return;
    }
    const level = getStreakLevel(n);
    el.innerHTML = `${PLAYER_STREAK_FLAME}<span class="ps-count">${n}</span><span class="ps-label">${PLAYER_STREAK_LABELS[level]}</span>`;
    el.className = `player-streak ps-${level}`;
    if (pop) {
        void el.offsetWidth;   // restart the pop animation
        el.classList.add('ps-pop');
    }
}

function startStreakTimer() {
    // Clear existing timers
    clearTimeout(streakTimerTimeout);
    clearInterval(streakExpiryInterval);

    streakTimeRemaining = STREAK_EXPIRY_TIME;
    const ringProgress = document.getElementById('streak-ring-progress');
    const circumference = 2 * Math.PI * 16; // r=16 from the SVG

    // Set initial full circle
    if (ringProgress) {
        ringProgress.style.strokeDasharray = circumference;
        ringProgress.style.strokeDashoffset = 0;
    }

    // Update ring every 50ms for smooth animation
    streakExpiryInterval = setInterval(() => {
        streakTimeRemaining -= 50;

        if (ringProgress) {
            const progress = streakTimeRemaining / STREAK_EXPIRY_TIME;
            const offset = circumference * (1 - progress);
            ringProgress.style.strokeDashoffset = offset;
        }

        if (streakTimeRemaining <= 0) {
            resetStreak();
        }
    }, 50);
}

async function skipQuestion(playerIndex = 1) {
    if (!quizIsGameActive || quizIsAnswerLocked) return;

    // 1-PLAYER MODE
    if (quizPlayerCount === 1) {
        quizIsAnswerLocked = true;
        const skipPenalty = kioskSetting('quiz.skip_penalty_seconds');
        applyQuizPenalty(skipPenalty);
        if (typeof Sfx !== 'undefined') Sfx.play('skip');
        showQuizFeedback(skipPenalty > 0 ? bi(`Skipped! -${secondsText(skipPenalty)}`, `Question passée! −${secondsTextFr(skipPenalty)}`) : bi('Skipped!', 'Question passée!'), 'penalty');
        gameStats.skips++;
        updateStreak(false);

        // Track server SKIP
        trackSkipOnServer(playerIndex);

        setTimeout(() => {
            if (quizIsGameActive) {
                quizCurrentQuestionIndex++;
                quizIsAnswerLocked = false;
                displayQuizQuestion();
            }
        }, 500);
        return;
    }

    // 2-PLAYER MODE (STEAL MECHANIC)
    const pKey = 'p' + playerIndex;
    if (quizLocks[pKey]) return; // Already locked

    // Lock THIS player (the one who skipped)
    quizLocks[pKey] = true;
    updateStreak(false, playerIndex); // Break their streak

    // Visuals for Skipper
    const pContainer = document.getElementById(pKey + '-score-container');
    const pOverlay = document.getElementById(pKey + '-lock-overlay');
    const pLockBar = document.getElementById(pKey + '-lock-bar');

    if (pOverlay) {
        pOverlay.innerHTML = `<div class="lock-msg">${bi('SKIPPED', 'PASSÉE')}</div>`;
        pOverlay.classList.remove('hidden');
    }
    clearPlayerFeedback(pKey);
    if (pLockBar) pLockBar.classList.remove('hidden');
    if (pContainer) pContainer.classList.add('locked');

    // Track stats
    gameStats.skips++; // Global stat (or per player if tracked)

    // Check if BOTH are now locked (e.g. both skipped or one locked one skipped)
    if (quizLocks.p1 && quizLocks.p2) {
        showQuizFeedback(bi("Both Skipped/Locked! Moving on...", "Les deux ont passé ou sont bloqués! On continue…"), 'penalty');
        quizIsAnswerLocked = true;
        clearInterval(stealTimerInterval); // Stop any steal timer

        setTimeout(() => {
            if (quizIsGameActive) {
                quizCurrentQuestionIndex++;
                quizIsAnswerLocked = false;
                displayQuizQuestion();
            }
        }, 1000);
        return;
    }

    // STEAL OPPORTUNITY for the OTHER player
    startStealTimer(kioskSetting('quiz.steal_seconds'));
}

function startStealTimer(seconds) {
    // Clear any existing steal timer
    clearInterval(stealTimerInterval);

    const stealEl = quizElements.stealIndicator;
    const stealText = quizElements.stealText;
    const stealRing = quizElements.stealRing;

    if (stealEl) {
        stealEl.classList.remove('hidden');
        // Reset animation
        if (stealRing) {
            stealRing.style.transition = 'none';
            stealRing.style.strokeDasharray = '100';
            stealRing.style.strokeDashoffset = '0';
            // Force reflow
            void stealRing.offsetWidth;
            stealRing.style.transition = 'stroke-dashoffset 1s linear';
        }
    }

    if (stealText) stealText.innerHTML = `${bi('STEAL!', 'VOLEZ!')}<span style="font-size:0.8em">${seconds}</span>`;
    if (typeof Sfx !== 'undefined') Sfx.play('steal');

    let time = seconds;
    const maxTime = seconds;

    stealTimerInterval = setInterval(() => {
        time--;

        // Update Visuals
        if (stealText) stealText.innerHTML = `${bi('STEAL!', 'VOLEZ!')}<span style="font-size:0.8em">${time}</span>`;
        if (stealRing) {
            const invertedOffset = ((maxTime - time) / maxTime) * 100;
            stealRing.style.strokeDashoffset = invertedOffset;
        }

        if (time <= 0 || !quizIsGameActive) {
            clearInterval(stealTimerInterval);
            if (stealEl) stealEl.classList.add('hidden');

            // Time up! Moving on
            if (quizIsGameActive) {
                showQuizFeedback(bi("Time's up!", "Temps écoulé!"), 'penalty');
                setTimeout(() => {
                    quizCurrentQuestionIndex++;
                    quizIsAnswerLocked = false;
                    displayQuizQuestion();
                }, 500);
            }
        }
    }, 1000);
}

async function trackSkipOnServer(playerIndex = 1) {
    try {
        const timeToAnswer = Date.now() - questionDisplayTime;
        const question = quizQuestions[quizCurrentQuestionIndex];
        await fetch('/api/quiz/skip', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                session_id: quizSessionId,
                player: playerIndex,
                question: question.question,
                question_index: quizCurrentQuestionIndex,
                time_ms: timeToAnswer,
                streak_count: quizStreak, // Using global, but tracking is somewhat legacy
                timestamp: new Date().toISOString()
            })
        });
    } catch (error) {
        console.error('Failed to track skip:', error);
    }
}

function stopQuizAttempt() {
    console.log('[StopHold] stopQuizAttempt() CALLED');
    // End the quiz immediately
    endQuiz();
}

function pressKey(letter) {
    const input = document.getElementById('quiz-player-name');
    if (input.value.length < 10) {
        input.value += letter;
        if (typeof Sfx !== 'undefined') Sfx.play('key');
    }
}

function pressBackspace() {
    const input = document.getElementById('quiz-player-name');
    input.value = input.value.slice(0, -1);
}

// Usage log (stats.js): one quiz_end per finished game. 1-player games wait
// until we know whether the score made the leaderboard (checkQuizTopScore).
function quizLogEnd(top10) {
    if (typeof kioskEvent !== 'function' || !window.quizEndInfo) return;
    const info = window.quizEndInfo;
    window.quizEndInfo = null;
    kioskEvent('quiz_end', 'quiz', Object.assign(info, { top10: !!top10 }));
}

function endQuiz() {
    const wasPlaying = quizIsGameActive;
    quizIsGameActive = false;
    clearInterval(quizTimerInterval);
    window.quizEndedAt = Date.now();

    if (wasPlaying) {
        if (typeof Sfx !== 'undefined') Sfx.play('timeup');
        const two = quizPlayerCount > 1;
        window.quizEndInfo = {
            players: two ? 2 : 1,
            scores: two ? [quizScores.p1, quizScores.p2] : [quizScore],
            winner: two ? (quizScores.p1 > quizScores.p2 ? 1 : quizScores.p2 > quizScores.p1 ? 2 : 0) : null,
            reason: quizTimeRemaining <= 0 ? 'time' : (quizCurrentQuestionIndex >= quizQuestions.length ? 'all' : 'stopped'),
            duration_s: window.quizStartedAt ? Math.round((Date.now() - window.quizStartedAt) / 1000) : null,
            correct: gameStats.correct, wrong: gameStats.wrong, skips: gameStats.skips, best_streak: gameStats.bestStreak,
            input: inputMode,
        };
        if (two) quizLogEnd(false);
    }

    // End gamepad session if active
    if (socket && socket.connected) {
        socket.emit('end_session');
    }

    // Title says why the round ended
    const endTitle = document.querySelector('.quiz-end-title');
    if (endTitle) {
        endTitle.innerHTML = quizTimeRemaining <= 0 ? biInline("Time's Up!", 'Temps écoulé!')
            : (quizCurrentQuestionIndex >= quizQuestions.length ? biInline('All Questions Done!', 'Toutes les questions sont faites!') : biInline('Game Over', 'Partie terminée'));
    }

    // 2-Player final score line under the winner (created once, hidden in 1P)
    let scoreLine = document.getElementById('quiz-2p-scoreline');
    if (!scoreLine && quizElements.finalScore) {
        scoreLine = document.createElement('div');
        scoreLine.id = 'quiz-2p-scoreline';
        quizElements.finalScore.insertAdjacentElement('afterend', scoreLine);
    }

    if (quizPlayerCount > 1) {
        if (scoreLine) {
            scoreLine.innerHTML = `<span class="sl-p1">P1 ${quizScores.p1}</span><span class="sl-dash">&ndash;</span><span class="sl-p2">${quizScores.p2} P2</span>`;
            scoreLine.classList.remove('hidden');
        }

        // 2-Player End Screen
        let winnerText = bi("It's a Tie!", 'Égalité!');
        let winnerColor = "white";

        if (quizScores.p1 > quizScores.p2) {
            winnerText = bi('PLAYER 1 WINS!', 'LE JOUEUR 1 GAGNE!');
            winnerColor = "#2196F3"; // Blue
        } else if (quizScores.p2 > quizScores.p1) {
            winnerText = bi('PLAYER 2 WINS!', 'LE JOUEUR 2 GAGNE!');
            winnerColor = "#F44336"; // Red
        }

        // Hide Leaderboard & Init Elements that might confuse
        document.getElementById('quiz-end-leaderboard').classList.add('hidden');
        quizElements.nameEntry.classList.add('hidden');

        // Display Winner
        document.querySelector('.quiz-score-label').innerHTML = bi('RESULT', 'RÉSULTAT');
        quizElements.finalScore.innerHTML = winnerText;
        quizElements.finalScore.style.color = winnerColor;
        quizElements.finalScore.style.textShadow = "0 0 20px " + winnerColor;

        showQuizScreen('end');

    } else {
        // 1-Player Standard Logic
        if (scoreLine) scoreLine.classList.add('hidden');
        document.querySelector('.quiz-score-label').innerHTML = bi('Your Score', 'Votre pointage');
        document.getElementById('quiz-end-leaderboard').classList.remove('hidden');
        quizElements.finalScore.style.color = "";
        quizElements.finalScore.style.textShadow = "";

        quizElements.finalScore.textContent = quizScore;
        showQuizScreen('end');

        checkQuizTopScore();
    }

    // Update Play Again button text based on input mode
    const playAgainBtn = document.getElementById('quiz-play-again-btn');
    if (playAgainBtn) {
        playAgainBtn.innerHTML = inputMode === 'gamepad'
            ? bi('Hold START to play again', 'Maintenez START pour rejouer')
            : bi('Play Again', 'Rejouer');
    }

    // Auto-return to the start screen (Settings > Quiz Challenge)
    let autoReturnSeconds = kioskSetting('quiz.end_return_seconds');
    // Stop any previous auto-return timer first. Leftover copies kept
    // forcing the start screen every second and flooding the leaderboard API.
    if (endScreenAutoReturnTimer) {
        clearInterval(endScreenAutoReturnTimer);
        endScreenAutoReturnTimer = null;
    }
    if (playAgainBtn) {
        const baseEn = inputMode === 'gamepad' ? 'Hold START to play again' : 'Play Again';
        const baseFr = inputMode === 'gamepad' ? 'Maintenez START pour rejouer' : 'Rejouer';
        const thisTimer = setInterval(() => {
            // Paused while someone is typing a leaderboard name (the idle timeout still applies)
            if (!quizElements.nameEntry.classList.contains('hidden')) return;
            autoReturnSeconds--;
            if (autoReturnSeconds <= 0) {
                clearInterval(thisTimer);
                if (endScreenAutoReturnTimer === thisTimer) endScreenAutoReturnTimer = null;
                showQuizStartScreen();
            } else {
                if (playAgainBtn) {
                    playAgainBtn.innerHTML = bi(`${baseEn} (${autoReturnSeconds}s)`, `${baseFr} (${autoReturnSeconds} s)`);
                }
            }
        }, 1000);
        endScreenAutoReturnTimer = thisTimer;
    }
}
