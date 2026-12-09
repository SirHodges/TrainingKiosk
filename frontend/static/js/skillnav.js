/* skillnav.js - Controller navigation in SkillPlayer.

   D-pad up/down : move through the topics on the left (the topic opens once you
                   stop on it, so scrolling past several doesn't load each one)
   D-pad left/right : move through the files at the bottom
   A             : play the highlighted file (resumes it if it is the paused video)
   B             : pause / resume the video
   With a PDF open: up/down scroll the PDF, B closes it (up/down go back to topics)
   (Controller button numbers, as the quiz labels them: 0 = X, 1 = A, 2 = B, 3 = Y)
   L / R bumpers : switch category tab (only if there is more than one)
   SELECT or hold START go home as everywhere else (home.js, homehold.js).
   Arrow keys and Enter do the same with a keyboard. */

const SkillNav = { skill: -1, file: 0, openTimer: null };
const SKILLNAV_OPEN_DELAY_MS = 350;

function skillNavActive() {
    if (typeof currentAppMode === 'undefined' || currentAppMode !== 'skillplayer') return false;
    if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return false;
    if (typeof geoIsOpen === 'function' && geoIsOpen()) return false;
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
    return true;
}

const skillNavSkills = () => [...document.querySelectorAll('#skills-list .skill-btn')];
const skillNavCards = () => [...document.querySelectorAll('#videos-grid .video-card')];
const skillNavSound = n => { if (typeof Sfx !== 'undefined') Sfx.play(n); };

function skillNavPaint() {
    const skills = skillNavSkills(), cards = skillNavCards();
    skills.forEach((b, i) => b.classList.toggle('pad-focus', i === SkillNav.skill));
    cards.forEach((c, i) => c.classList.toggle('pad-focus', i === SkillNav.file));
}

function skillNavReveal(el) {
    if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
}

function skillNavMoveSkill(step) {
    const skills = skillNavSkills();
    if (!skills.length) return;
    if (SkillNav.skill < 0) {
        const active = skills.findIndex(b => b.classList.contains('active'));
        SkillNav.skill = active >= 0 ? active : (step > 0 ? -1 : skills.length);
    }
    const next = Math.max(0, Math.min(skills.length - 1, SkillNav.skill + step));
    if (next === SkillNav.skill && skills[next].classList.contains('active')) return;
    SkillNav.skill = next;
    skillNavPaint();
    skillNavReveal(skills[next]);
    skillNavSound('nav');
    // Open the topic once the player stops on it
    clearTimeout(SkillNav.openTimer);
    SkillNav.openTimer = setTimeout(() => {
        const btn = skillNavSkills()[SkillNav.skill];
        if (btn && !btn.classList.contains('active')) btn.click();
    }, SKILLNAV_OPEN_DELAY_MS);
}

function skillNavMoveFile(step) {
    const cards = skillNavCards();
    if (!cards.length) return;
    const next = Math.max(0, Math.min(cards.length - 1, SkillNav.file + step));
    if (next === SkillNav.file) return;
    SkillNav.file = next;
    skillNavPaint();
    skillNavReveal(cards[next]);
    skillNavSound('nav');
}

function skillNavVideoShowing() {
    const video = document.getElementById('video-player');
    return video && video.style.display !== 'none' && video.src ? video : null;
}

// A: open the highlighted file. If it's the video already showing, just make sure it plays.
function skillNavPress() {
    const card = skillNavCards()[SkillNav.file];
    if (!card) return;
    const video = skillNavVideoShowing();
    if (card.classList.contains('active') && video) {
        if (video.paused) video.play().catch(() => { });
        return;
    }
    skillNavSound('select');
    card.click();
}

const skillNavPdfOpen = () => typeof pdfViewIsOpen === 'function' && pdfViewIsOpen();

// B: pause / resume the video that's showing, or close the PDF
function skillNavPause() {
    if (skillNavPdfOpen()) {
        pdfViewClose();
        document.getElementById('video-placeholder').style.display = 'flex';
        document.getElementById('video-title').textContent = '';
        document.querySelectorAll('#videos-grid .video-card.active').forEach(c => c.classList.remove('active'));
        skillNavSound('back');
        return;
    }
    const video = skillNavVideoShowing();
    if (!video) return;
    if (video.paused) video.play().catch(() => { }); else video.pause();
}

function skillNavCategory(step) {
    const tabs = [...document.querySelectorAll('#category-tabs .category-tab')];
    if (tabs.length < 2) return;
    const cur = tabs.findIndex(t => t.classList.contains('active'));
    const next = (Math.max(0, cur) + step + tabs.length) % tabs.length;
    SkillNav.skill = -1;
    SkillNav.file = 0;
    skillNavSound('nav');
    tabs[next].click();
}

// Called from gamepad.js. Return true when SkillPlayer used the event.
function skillNavDpad(direction) {
    if (!skillNavActive()) return false;
    const pdf = skillNavPdfOpen();
    if (direction === 'up') pdf ? pdfViewScroll(-1) : skillNavMoveSkill(-1);
    else if (direction === 'down') pdf ? pdfViewScroll(1) : skillNavMoveSkill(1);
    else if (direction === 'left') skillNavMoveFile(-1);
    else if (direction === 'right') skillNavMoveFile(1);
    return true;
}

function skillNavButton(data) {
    if (!skillNavActive() || !data) return false;
    if (data.action === 'answer') {
        if (data.button_index === 1) skillNavPress();        // A (right button)
        else if (data.button_index === 2) skillNavPause();   // B (bottom button)
        return true;                                         // X / Y do nothing here
    }
    if (data.action === 'review_prev') { skillNavCategory(-1); return true; }   // L bumper
    if (data.action === 'skip') { skillNavCategory(1); return true; }           // R bumper
    return false;                                       // SELECT etc. keep their usual job
}

// Keep the highlights in step with the page: a new file list starts on its
// first file, and mouse clicks move the controller position too.
(function skillNavWatch() {
    const grid = document.getElementById('videos-grid');
    if (grid) new MutationObserver(() => {
        SkillNav.file = Math.max(0, skillNavCards().findIndex(c => c.classList.contains('active')));
        skillNavPaint();
    }).observe(grid, { childList: true });
    const list = document.getElementById('skills-list');
    if (list) new MutationObserver(() => {
        SkillNav.skill = skillNavSkills().findIndex(b => b.classList.contains('active'));
        skillNavPaint();
    }).observe(list, { childList: true });
    document.addEventListener('click', e => {
        const b = e.target.closest('#skills-list .skill-btn');
        if (b) { SkillNav.skill = skillNavSkills().indexOf(b); skillNavPaint(); }
        const c = e.target.closest('#videos-grid .video-card');
        if (c) { SkillNav.file = skillNavCards().indexOf(c); skillNavPaint(); }
    }, true);
})();

// Keyboard: arrows and Enter work like the D-pad and A
document.addEventListener('keydown', e => {
    if (!skillNavActive()) return;
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const dir = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[e.key];
    if (dir) { skillNavDpad(dir); e.preventDefault(); }
    else if (e.key === 'Enter') { skillNavPress(); e.preventDefault(); }
    else if (e.key === ' ') { skillNavPause(); e.preventDefault(); }
});

// Swap the on-screen controller help between video mode and PDF mode
(function skillNavHintWatch() {
    const hint = document.querySelector('.sp-pad-hint');
    const box = document.getElementById('pdf-viewer');
    if (!hint || !box) return;
    const sync = () => hint.classList.toggle('pdf-mode', box.style.display !== 'none');
    new MutationObserver(sync).observe(box, { attributes: true, attributeFilter: ['style'] });
    sync();
})();
