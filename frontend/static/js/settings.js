/* settings.js - Kiosk settings (v3.0)

   kioskSetting(key)   value of a setting (falls back to the built-in default)
   Opening:            hold SELECT + START on a controller for 3 seconds (server sends
                       'settings_combo'), or Ctrl+Shift+S on a keyboard
   Code entry:         controller A/B/X/Y + START, keyboard a/b/x/y + Enter, or click
   Settings page:      mouse and keyboard; values are stored on the Pi (data/settings.json)

   This file loads first: other scripts call kioskSetting() while they load.
   The socket handlers are set up once the page has finished loading (gamepad.js owns the socket). */

// Same defaults as server/services/settings_store.py (used until the Pi answers)
const SETTINGS_DEFAULTS = {
    'kiosk.home_title': 'Training Kiosk',
    'kiosk.idle_minutes': 3,
    'kiosk.idle_pdf_minutes': 10,
    'kiosk.idle_warning_seconds': 15,
    'kiosk.asteroids_enabled': true,
    'kiosk.christmas_cheer': false,
    'kiosk.volume_percent': 50,
    'quiz.round_seconds': 60,
    'quiz.max_seconds': 120,
    'quiz.correct_bonus_seconds': 2,
    'quiz.wrong_penalty_seconds': 5,
    'quiz.skip_penalty_seconds': 1,
    'quiz.questions_per_round': 20,
    'quiz.streak_min': 3,
    'quiz.lockout_seconds': 3,
    'quiz.steal_seconds': 4,
    'quiz.end_return_seconds': 60,
    'geo.rounds': 5,
    'geo.guess_seconds': 25,
    'geo.after_first_seconds': 5,
    'geo.zoom_seconds': 15,
    'geo.hit_radius_m': 400,
    'geo.near_radius_m': 3000,
    'geo.zoom_points_percent': 50,
    'geo.steal_points_percent': 30,
    'geo.speed_bonus_percent': 20,
    'geo.reticle_speed_percent': 100,
    'geo.show_community_names': true,
    'geo.aerial_photos': true,
    'geo.photo_roads': true,
    'geo.use_trial_list': false,
    'leaderboard.size': 10,
    'leaderboard.expiry_days': 14,
    'skillplayer.new_badge_days': 14,
    'skillplayer.default_category': 'Skills',
    'quiz.question_set': 'main',
    'quiz.tag_filter': {},
    'sync.site_url': 'https://opstraining.ca',
    'sync.kiosk_name': 'HQ Kiosk',
    'sync.auto': true,
    'sync.upload_results': true,
    'system.update_branch': 'main',
};

let kioskSettings = {};          // values from the Pi
let kioskSettingsLoaded = false;

function kioskSetting(key) {
    return (key in kioskSettings) ? kioskSettings[key] : SETTINGS_DEFAULTS[key];
}

// "1 second", "5 seconds"
function secondsText(n) {
    return `${n} second${n === 1 ? '' : 's'}`;
}
function secondsTextFr(n) {
    return `${n} seconde${n > 1 ? 's' : ''}`;
}

// English with Canadian French underneath (bi) or after a slash (biInline).
// Both return HTML: only pass our own fixed text, never player names or questions.
function bi(en, fr) {
    return `${en}<span class="bi-fr">${fr}</span>`;
}
function biInline(en, fr) {
    return `${en} <span class="bi-fri">/ ${fr}</span>`;
}

// Round length for the rules text: "1 minute", "2 minutes", "90 seconds" (fr: "90 secondes")
function durationText(sec, lang) {
    if (sec % 60 === 0) {
        const m = sec / 60;
        return `${m} minute${m === 1 ? '' : 's'}`;
    }
    return lang === 'fr' ? `${sec} secondes` : `${sec} seconds`;
}

// ===========================================
// Applying settings to the page
// ===========================================
function applyKioskSettings(prev) {
    const changed = key => !prev || prev[key] !== kioskSetting(key);

    const title = document.querySelector('.home-title');
    if (title) title.textContent = kioskSetting('kiosk.home_title');

    // Holiday theme (christmas.js)
    if (typeof christmasApply === 'function') christmasApply(!!kioskSetting('kiosk.christmas_cheer'));

    // Volume: only when it changes, so it doesn't undo the slider on every save
    if (changed('kiosk.volume_percent')) {
        const vol = Math.max(0, Math.min(1, kioskSetting('kiosk.volume_percent') / 100));
        if (typeof updateVolume === 'function') updateVolume(vol);
        const slider = document.getElementById('quiz-volume');
        if (slider) slider.value = vol;
    }

    // SkillPlayer opens on this category (switched only while nobody is using SkillPlayer)
    if (changed('skillplayer.default_category') && typeof currentCategory !== 'undefined') {
        const cat = kioskSetting('skillplayer.default_category');
        if (currentCategory !== cat && document.body.classList.contains('at-home')) {
            if (typeof selectCategory === 'function' && document.getElementById('category-title')) {
                selectCategory(cat);
                if (typeof loadCategories === 'function') loadCategories();
            } else {
                currentCategory = cat;
            }
        }
    }

    // Rules text on the home card, quiz start screen and countdown
    const round = kioskSetting('quiz.round_seconds');
    const bonus = kioskSetting('quiz.correct_bonus_seconds');
    const penalty = kioskSetting('quiz.wrong_penalty_seconds');
    const text = {
        'round-en': durationText(round, 'en'),
        'round-fr': durationText(round, 'fr'),
        'bonus': `+${secondsText(bonus)}`,
        'penalty': `-${secondsText(penalty)}`,
        'lockout': `${kioskSetting('quiz.lockout_seconds')}s`,
        'bonus-fr': `+${secondsTextFr(bonus)}`,
        'penalty-fr': `−${secondsTextFr(penalty)}`,
        'lockout-fr': `${kioskSetting('quiz.lockout_seconds')} s`,
    };
    document.querySelectorAll('[data-rule]').forEach(el => {
        const t = text[el.dataset.rule];
        if (t !== undefined) el.textContent = t;
    });
}

async function loadKioskSettings() {
    try {
        const res = await fetch('/api/settings');
        const data = await res.json();
        if (data && data.values) {
            const prev = kioskSettingsLoaded ? { ...kioskSettings } : null;
            kioskSettings = data.values;
            kioskSettingsLoaded = true;
            applyKioskSettings(prev);
        }
    } catch (e) {
        console.warn('[Settings] Could not load settings, using defaults', e);
        applyKioskSettings(null);
    }
}

// Version label (bottom right) + version history in Settings > System
let kioskChangelog = [];
async function loadKioskChangelog() {
    try {
        const res = await fetch('/static/changelog.json?t=' + Date.now());
        kioskChangelog = await res.json();
        const label = document.getElementById('version-label');
        if (label && kioskChangelog.length) label.textContent = `v${kioskChangelog[0].version}`;
    } catch (e) {
        console.warn('[Settings] Could not load changelog', e);
    }
}

// ===========================================
// Open / close
// ===========================================
let settingsState = 'closed';    // 'closed' | 'code' | 'page'
let settingsToken = null;
let settingsInputMethod = 'keyboard';

function settingsIsOpen() {
    return settingsState !== 'closed';
}

function settingsCanOpen() {
    if (settingsIsOpen()) return false;
    if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
    if (typeof quizIsGameActive !== 'undefined' && quizIsGameActive) return false;
    if (typeof geoIsPlaying === 'function' && geoIsPlaying()) return false;
    const countdown = document.getElementById('quiz-countdown-screen');
    if (countdown && countdown.classList.contains('active') && currentAppMode === 'quiz') return false;
    return true;
}

function openSettingsEntry(method) {
    if (!settingsCanOpen()) return;
    // Leave the "press any button" screen so typing the code can't start a game behind us
    const binding = document.getElementById('quiz-binding-screen');
    if (binding && binding.classList.contains('active') && typeof showQuizStartScreen === 'function') {
        showQuizStartScreen();
    }
    if (typeof cancelStartHold === 'function') cancelStartHold();
    if (typeof cancelStopHold === 'function') cancelStopHold();

    settingsInputMethod = method || 'keyboard';
    settingsState = 'code';
    codeEntry = '';
    codeMessage('', '');
    renderCodeDots();
    document.getElementById('settings-code').classList.remove('hidden');
    if (codeLockedUntil > Date.now()) startLockCountdown();
}

// Close everything and sign out (also used by the idle timeout)
function closeSettings() {
    if (settingsToken) {
        fetch('/api/settings/signout', { method: 'POST', headers: { 'X-Admin-Token': settingsToken } }).catch(() => { });
    }
    settingsToken = null;
    settingsState = 'closed';
    settingsPending = {};
    settingsErrors = {};
    document.getElementById('settings-code').classList.add('hidden');
    document.getElementById('settings-page').classList.add('hidden');
    parkLogConsole();
}

// Put the log console back in its hidden holder so it keeps collecting
// (and isn't thrown away when the System section is redrawn)
function parkLogConsole() {
    const log = document.getElementById('admin-log-console');
    const holder = document.getElementById('settings-log-holder');
    if (log && holder && log.parentElement !== holder) holder.appendChild(log);
}

function requestCloseSettings() {
    if (settingsState === 'page' && Object.keys(settingsPending).length &&
        !confirm('You have unsaved changes. Close without saving?')) return;
    closeSettings();
}

// ===========================================
// Code entry
// ===========================================
const CODE_MAX = 8;
const CODE_SCANCODES = { 289: 'A', 304: 'A', 290: 'B', 305: 'B', 288: 'X', 307: 'X', 291: 'Y', 308: 'Y' };
const CODE_START = [297, 314];
const CODE_SELECT = [296, 315];
let codeEntry = '';
let codeBusy = false;
let codeLockedUntil = 0;
let codeLockTimer = null;

function codeLocked() {
    return codeLockedUntil > Date.now();
}

function codeAdd(letter, method) {
    if (settingsState !== 'code' || codeBusy || codeLocked()) return;
    settingsInputMethod = method;
    if (codeEntry.length >= CODE_MAX) return;
    codeEntry += letter;
    codeMessage('', '');
    renderCodeDots();
    const btn = document.querySelector(`#settings-code .sc-btn[data-letter="${letter}"]`);
    if (btn) { btn.classList.remove('sc-press'); void btn.offsetWidth; btn.classList.add('sc-press'); }
}

function codeBackspace() {
    codeEntry = codeEntry.slice(0, -1);
    renderCodeDots();
}

// SELECT / Clear: clears what's typed, or closes if nothing is typed
function codeClearOrCancel() {
    if (codeEntry) { codeEntry = ''; codeMessage('', ''); renderCodeDots(); }
    else closeSettings();
}

function renderCodeDots() {
    const dots = document.getElementById('sc-dots');
    if (!dots) return;
    let html = '';
    for (let i = 0; i < Math.max(4, codeEntry.length); i++) {
        html += `<span class="sc-dot ${i < codeEntry.length ? 'filled' : ''}"></span>`;
    }
    dots.innerHTML = html;
}

function codeMessage(text, kind) {
    const el = document.getElementById('sc-msg');
    if (!el) return;
    el.textContent = text;
    el.className = 'sc-msg ' + (kind || '');
}

function startLockCountdown() {
    clearInterval(codeLockTimer);
    const tick = () => {
        const left = Math.ceil((codeLockedUntil - Date.now()) / 1000);
        if (left <= 0) {
            clearInterval(codeLockTimer);
            codeMessage('You can try again now.', '');
            return;
        }
        codeMessage(`Too many wrong codes. Try again in ${left}s.`, 'error');
    };
    tick();
    codeLockTimer = setInterval(tick, 250);
}

async function codeSubmit(method) {
    if (settingsState !== 'code' || codeBusy || codeLocked()) return;
    if (method) settingsInputMethod = method;
    if (!codeEntry) { codeMessage('Enter the code first.', 'error'); return; }
    codeBusy = true;
    const code = codeEntry;
    codeEntry = '';
    renderCodeDots();
    try {
        const res = await fetch('/api/settings/signin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, method: settingsInputMethod }),
        });
        const data = await res.json();
        if (res.ok && data.token) {
            settingsToken = data.token;
            await openSettingsPage(data.failed_since_last || 0);
        } else if (data.locked_seconds) {
            codeLockedUntil = Date.now() + data.locked_seconds * 1000;
            startLockCountdown();
        } else {
            const left = data.attempts_left;
            codeMessage(left !== undefined
                ? `Wrong code. ${left} ${left === 1 ? 'try' : 'tries'} left before a short lockout.`
                : 'Wrong code.', 'error');
            const box = document.querySelector('#settings-code .sc-box');
            if (box) { box.classList.remove('sc-shake'); void box.offsetWidth; box.classList.add('sc-shake'); }
        }
    } catch (e) {
        codeMessage('Could not reach the kiosk server.', 'error');
    }
    codeBusy = false;
}

function buildCodeOverlay() {
    const el = document.createElement('div');
    el.id = 'settings-code';
    el.className = 'settings-code-overlay hidden';
    el.innerHTML = `
        <div class="sc-box">
            <h2>Settings</h2>
            <p class="sc-sub">Enter the code</p>
            <div id="sc-dots" class="sc-dots"></div>
            <div class="sc-pad">
                <button class="sc-btn sc-x" data-letter="X">X</button>
                <button class="sc-btn sc-y" data-letter="Y">Y</button>
                <button class="sc-btn sc-a" data-letter="A">A</button>
                <button class="sc-btn sc-b" data-letter="B">B</button>
            </div>
            <div id="sc-msg" class="sc-msg"></div>
            <div class="sc-actions">
                <button class="sc-action" data-act="cancel">Cancel</button>
                <button class="sc-action" data-act="clear">Clear</button>
                <button class="sc-action sc-primary" data-act="enter">Enter</button>
            </div>
            <p class="sc-help">Controller: press the buttons, START to enter, SELECT to clear or close.<br>
                Keyboard: A B X Y, Enter, Backspace, Esc.</p>
        </div>`;
    el.addEventListener('click', (e) => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.dataset.letter) codeAdd(btn.dataset.letter, 'mouse');
        else if (btn.dataset.act === 'enter') codeSubmit('mouse');
        else if (btn.dataset.act === 'clear') { codeEntry = ''; codeMessage('', ''); renderCodeDots(); }
        else if (btn.dataset.act === 'cancel') closeSettings();
    });
    document.body.appendChild(el);
    renderCodeDots();
}

// ===========================================
// Settings page
// ===========================================
let settingsAdmin = null;        // { sections, schema, values, signins, version, updated_at }
let settingsPending = {};        // key -> new value, not saved yet
let settingsErrors = {};         // key -> message from the server
let settingsSection = 'stats';
let settingsSigninView = null;   // latest /signins answer

function adminFetch(url, options = {}) {
    options.headers = Object.assign({}, options.headers || {}, { 'X-Admin-Token': settingsToken || '' });
    if (options.body && !options.headers['Content-Type']) options.headers['Content-Type'] = 'application/json';
    return fetch(url, options).then(async res => {
        let data = {};
        try { data = await res.json(); } catch (e) { }
        if (res.status === 401 && settingsState === 'page') {
            // Signed out (timed out) - back to the code screen
            settingsToken = null;
            document.getElementById('settings-page').classList.add('hidden');
            settingsState = 'code';
            settingsPending = {};
            document.getElementById('settings-code').classList.remove('hidden');
            codeMessage('Signed out. Enter the code again.', 'error');
        }
        return { ok: res.ok, status: res.status, data };
    });
}

async function openSettingsPage(failedSinceLast) {
    const r = await adminFetch('/api/settings/admin');
    if (!r.ok) { codeMessage('Could not open settings.', 'error'); return; }
    settingsAdmin = r.data;
    settingsPending = {};
    settingsErrors = {};
    settingsSection = 'stats';
    settingsState = 'page';
    document.getElementById('settings-code').classList.add('hidden');
    document.getElementById('settings-page').classList.remove('hidden');

    const banner = document.getElementById('sp-banner');
    if (failedSinceLast > 0) {
        banner.innerHTML = `⚠️ ${failedSinceLast} wrong code ${failedSinceLast === 1 ? 'attempt' : 'attempts'} since the last sign-in.
            <button class="sp-link" data-goto="system">See sign-in attempts</button>`;
        banner.classList.remove('hidden');
    } else {
        banner.classList.add('hidden');
    }
    renderSettingsNav();
    renderSettingsSection();
}

function settingValue(key) {
    return (key in settingsPending) ? settingsPending[key] : settingsAdmin.values[key];
}

const stableJson = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x))
    ? Object.keys(x).sort().reduce((o, key) => { o[key] = x[key]; return o; }, {}) : x);
const sameValue = (a, b) => stableJson(a) === stableJson(b);
const setName = id => ((settingsAdmin && settingsAdmin.question_sets || []).find(s => s.id === id) || { name: id }).name;

function formatSettingValue(spec, v) {
    if (spec.type === 'bool') return v ? 'On' : 'Off';
    if (spec.type === 'tagmap') return 'All questions';
    if (spec.type === 'set') return setName(v);
    if (spec.type === 'url' || spec.type === 'branch') return `${v}`;
    if (spec.type === 'text') return `"${v}"`;
    return spec.unit ? `${v} ${spec.unit}` : `${v}`;
}

function setPending(key, value) {
    const saved = settingsAdmin.values[key];
    if (sameValue(value, saved)) delete settingsPending[key];
    else settingsPending[key] = value;
    delete settingsErrors[key];
    renderSaveBar();
}

function renderSettingsNav() {
    const nav = document.getElementById('sp-nav');
    nav.innerHTML = settingsAdmin.sections.map(s => {
        const dirty = Object.keys(settingsPending).some(k => k.startsWith(s.id + '.'));
        return `<button class="sp-nav-btn ${s.id === settingsSection ? 'active' : ''}" data-section="${s.id}">
            ${escapeHtml(s.title)}${dirty ? ' <span class="sp-dirty">●</span>' : ''}</button>`;
    }).join('');
}

function renderSaveBar() {
    const n = Object.keys(settingsPending).length;
    const bar = document.getElementById('sp-savebar');
    bar.classList.toggle('hidden', n === 0);
    document.getElementById('sp-savebar-text').textContent = `${n} unsaved ${n === 1 ? 'change' : 'changes'}`;
    renderSettingsNav();
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fieldHtml(spec) {
    const v = settingValue(spec.key);
    const k = escapeHtml(spec.key);
    let control;
    if (spec.type === 'bool') {
        control = `<label class="sp-toggle"><input type="checkbox" data-key="${k}" ${v ? 'checked' : ''}>
            <span class="sp-toggle-track"><span class="sp-toggle-knob"></span></span>
            <span class="sp-toggle-text">${v ? 'On' : 'Off'}</span></label>`;
    } else if (spec.type === 'branch') {
        control = branchPickerHtml(spec, v);
    } else if (spec.type === 'text' || spec.type === 'url') {
        control = `<input type="text" class="sp-text" data-key="${k}" value="${escapeHtml(v)}"
            ${spec.max_length ? `maxlength="${spec.max_length}"` : ''}>`;
    } else if (spec.type === 'set') {
        const sets = settingsAdmin.question_sets || [];
        control = `<select class="sp-select" data-key="${k}">${sets.map(qs => `<option value="${escapeHtml(qs.id)}"
            ${qs.id === v ? 'selected' : ''} ${!qs.count && qs.id !== v ? 'disabled' : ''}>${escapeHtml(qs.name)} (${qs.count
            ? qs.count + ' questions' : 'empty'})</option>`).join('')}</select>`;
    } else {
        control = `<div class="sp-stepper">
            <button class="sp-step" data-key="${k}" data-step="-1">−</button>
            <input type="number" class="sp-num" data-key="${k}" value="${v}" min="${spec.min}" max="${spec.max}">
            <button class="sp-step" data-key="${k}" data-step="1">+</button>
            ${spec.unit ? `<span class="sp-unit">${escapeHtml(spec.unit)}</span>` : ''}
        </div>`;
    }
    const range = spec.type === 'int' ? `Range ${spec.min}–${spec.max}${spec.unit ? ' ' + escapeHtml(spec.unit) : ''}`
        : spec.type === 'set' ? escapeHtml(((settingsAdmin.question_sets || []).find(qs => qs.id === v) || {}).about || '') : '';
    const isDefault = sameValue(v, spec.default);
    return `<div class="sp-field ${spec.key in settingsPending ? 'changed' : ''}" data-field="${k}">
        <div class="sp-field-info">
            <div class="sp-label">${escapeHtml(spec.label)}</div>
            <div class="sp-help">${escapeHtml(spec.help || '')}</div>
            ${range ? `<div class="sp-default">${range}</div>` : ''}
            ${settingsErrors[spec.key] ? `<div class="sp-error">${escapeHtml(settingsErrors[spec.key])}</div>` : ''}
        </div>
        <div class="sp-field-control">${control}</div>
        <div class="sp-default-col ${isDefault ? 'is-default' : ''}">
            <div class="sp-default-label">Default</div>
            <div class="sp-default-value">${escapeHtml(formatSettingValue(spec, spec.default))}</div>
            ${isDefault ? '' : `<button class="sp-link sp-reset" data-reset="${k}">Reset</button>`}
        </div>
    </div>`;
}

function renderSettingsSection() {
    const main = document.getElementById('sp-main');
    const section = settingsAdmin.sections.find(s => s.id === settingsSection);
    const fields = settingsAdmin.schema.filter(s => s.section === settingsSection && s.type !== 'tagmap');
    const tagSpecs = settingsAdmin.schema.filter(s => s.section === settingsSection && s.type === 'tagmap');
    let html = `<h2 class="sp-section-title">${escapeHtml(section.title)}</h2>`;
    if (fields.length) html += `<div class="sp-card">${fields.map(fieldHtml).join('')}</div>`;

    if (settingsSection === 'leaderboard') {
        html += `<div class="sp-card sp-danger">
            <div class="sp-field"><div class="sp-field-info">
                <div class="sp-label">Reset all scores</div>
                <div class="sp-help">Permanently deletes every score on the leaderboard.</div>
            </div><div class="sp-field-control">
                <button class="sp-btn sp-btn-danger" data-act="reset-scores">Reset All Scores</button>
            </div></div></div>`;
    }
    tagSpecs.forEach(spec => { html += `<div class="sp-card" id="sp-tagcard" data-key="${escapeHtml(spec.key)}">${tagPickerHtml(spec)}</div>`; });
    if (settingsSection === 'sync') html += syncSectionHtml();
    if (settingsSection === 'geo' && typeof geoSettingsHtml === 'function') html += geoSettingsHtml();
    if (settingsSection === 'system') html += systemSectionHtml();
    if (settingsSection === 'stats' && typeof statsSectionHtml === 'function') html += statsSectionHtml();
    parkLogConsole();
    main.innerHTML = html;
    main.scrollTop = 0;

    if (tagSpecs.length) loadQuestionTags(settingValue('quiz.question_set'));
    if (settingsSection === 'geo' && typeof geoSettingsLoad === 'function') geoSettingsLoad();
    if (settingsSection === 'stats' && typeof statsLoad === 'function') statsLoad();
    if (settingsSection === 'system') {
        const slot = document.getElementById('sp-log-slot');
        const log = document.getElementById('admin-log-console');
        if (slot && log) { slot.appendChild(log); log.scrollTop = log.scrollHeight; }
        loadSigninList();
        loadBranches(false);
    }
}

function systemSectionHtml() {
    const latest = kioskChangelog[0];
    const updated = settingsAdmin.updated_at ? formatSigninTime(settingsAdmin.updated_at) : 'never (all defaults)';
    const history = kioskChangelog.map(item => `
        <div class="changelog-item">
            <div class="changelog-header">
                <span class="changelog-ver">v${escapeHtml(item.version)}</span>
                <span class="changelog-date">${escapeHtml(item.date)}</span>
            </div>
            <div class="changelog-desc">${escapeHtml(item.desc)}</div>
        </div>`).join('');
    return `
        <div class="sp-card">
            <div class="sp-field"><div class="sp-field-info">
                <div class="sp-label">Settings code</div>
                <div class="sp-help">The button sequence for this page. Letters A, B, X and Y only, 4 to 8 presses.</div>
                <div id="sp-code-msg" class="sp-code-msg"></div>
            </div><div class="sp-field-control sp-code-form">
                <input type="password" id="sp-code-new" class="sp-text sp-code-input" placeholder="New code" maxlength="8" autocomplete="off">
                <input type="password" id="sp-code-repeat" class="sp-text sp-code-input" placeholder="Repeat" maxlength="8" autocomplete="off">
                <button class="sp-btn" data-act="change-code">Change code</button>
            </div></div>
        </div>

        <div class="sp-card">
            <div class="sp-card-head">
                <div class="sp-label">Sign-in attempts</div>
                <button class="sp-link" data-act="refresh-signins">Refresh</button>
            </div>
            <div id="sp-signins" class="sp-signins">Loading…</div>
        </div>

        <div class="sp-card">
            <div class="sp-field"><div class="sp-field-info">
                <div class="sp-label">Update &amp; reboot</div>
                <div class="sp-help">Downloads the latest version from GitHub and restarts the kiosk. Needs a network connection.</div>
            </div><div class="sp-field-control">
                <button class="sp-btn" data-act="update">Update &amp; Reboot</button>
            </div></div>
        </div>

        <div class="sp-card">
            <div class="sp-label">System logs</div>
            <div id="sp-log-slot" class="sp-log-slot"></div>
        </div>

        <div class="sp-card">
            <div class="sp-label">About</div>
            <div class="sp-help">Version ${latest ? 'v' + escapeHtml(latest.version) : 'unknown'}
                · Settings saved ${escapeHtml(updated)} (revision ${settingsAdmin.version || 0})</div>
            <div class="sp-label sp-sub">Version history</div>
            <div class="changelog-list sp-changelog">${history}</div>
        </div>`;
}

// SQLite stores UTC as "YYYY-MM-DD HH:MM:SS"; settings.json uses ISO
function formatSigninTime(at) {
    let s = String(at);
    if (/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s)) s = s.replace(' ', 'T') + 'Z';
    const d = new Date(s);
    if (isNaN(d)) return at;
    return d.toLocaleString('en-CA', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function loadSigninList() {
    const box = document.getElementById('sp-signins');
    if (!box) return;
    const r = await adminFetch('/api/settings/signins?limit=100');
    if (!r.ok) { box.textContent = 'Could not load sign-in attempts.'; return; }
    settingsSigninView = r.data;
    const d = r.data;
    const rows = (d.recent || []).map(a => `<tr class="${a.success ? 'ok' : 'bad'}">
        <td>${escapeHtml(formatSigninTime(a.at))}</td>
        <td>${a.success ? '✓ Signed in' : '✗ Wrong code'}</td>
        <td>${escapeHtml(a.method || 'unknown')}</td></tr>`).join('');
    box.innerHTML = `
        <div class="sp-signin-stats">
            <div><span class="sp-stat">${d.failed_total}</span> wrong codes in total</div>
            <div><span class="sp-stat">${d.failed_since_last}</span> since the previous sign-in</div>
        </div>
        ${rows ? `<table class="sp-table"><thead><tr><th>When</th><th>Result</th><th>Entered with</th></tr></thead>
        <tbody>${rows}</tbody></table>` : '<div class="sp-help">No attempts yet.</div>'}`;
}

async function saveSettings() {
    if (!Object.keys(settingsPending).length) return;
    const btn = document.getElementById('sp-save');
    btn.disabled = true;
    const r = await adminFetch('/api/settings', { method: 'PUT', body: JSON.stringify({ changes: settingsPending }) });
    btn.disabled = false;
    if (r.ok) {
        const prev = { ...kioskSettings };
        settingsAdmin.values = r.data.values;
        settingsAdmin.version = r.data.version;
        settingsAdmin.updated_at = r.data.updated_at;
        kioskSettings = r.data.values;
        settingsPending = {};
        settingsErrors = {};
        applyKioskSettings(prev);
        renderSaveBar();
        renderSettingsSection();
        settingsToast('Saved');
    } else if (r.data && r.data.errors) {
        settingsErrors = r.data.errors;
        // Show the first section that has a problem
        const first = Object.keys(settingsErrors)[0];
        if (first) settingsSection = first.split('.')[0];
        renderSettingsNav();
        renderSettingsSection();
        settingsToast('Not saved - check the highlighted settings', true);
    } else if (r.status !== 401) {
        settingsToast('Could not save', true);
    }
}

function discardSettings() {
    settingsPending = {};
    settingsErrors = {};
    renderSaveBar();
    renderSettingsSection();
}

let settingsToastTimer = null;
function settingsToast(text, isError) {
    const t = document.getElementById('sp-toast');
    t.textContent = text;
    t.className = 'sp-toast show' + (isError ? ' error' : '');
    clearTimeout(settingsToastTimer);
    settingsToastTimer = setTimeout(() => { t.className = 'sp-toast'; }, 2500);
}

async function changeSettingsCode() {
    const a = document.getElementById('sp-code-new').value.trim().toUpperCase();
    const b = document.getElementById('sp-code-repeat').value.trim().toUpperCase();
    const msg = document.getElementById('sp-code-msg');
    const say = (text, bad) => { msg.textContent = text; msg.className = 'sp-code-msg ' + (bad ? 'bad' : 'good'); };
    if (!/^[ABXY]{4,8}$/.test(a)) return say('Use 4 to 8 of the letters A, B, X, Y.', true);
    if (a !== b) return say('The two entries don\'t match.', true);
    const r = await adminFetch('/api/settings/code', { method: 'POST', body: JSON.stringify({ new_code: a }) });
    if (r.ok) {
        document.getElementById('sp-code-new').value = '';
        document.getElementById('sp-code-repeat').value = '';
        say('Code changed. Use the new code next time.', false);
    } else if (r.status !== 401) {
        say((r.data && r.data.error) || 'Could not change the code.', true);
    }
}

async function settingsTriggerUpdate(btn) {
    const branch = settingValue('system.update_branch');
    if (!confirm(`This will install the "${branch}" branch from GitHub and reboot the device. Continue?`)) return;
    // A branch picked but not saved yet would be ignored by the updater: save it first
    if ('system.update_branch' in settingsPending) {
        await saveSettings();
        if ('system.update_branch' in settingsPending) return;   // the save failed
    }
    btn.disabled = true;
    btn.textContent = 'Updating…';
    const r = await adminFetch('/api/system/update', { method: 'POST' });
    if (r.ok && r.data.success) {
        btn.textContent = 'Rebooting…';
        settingsToast('Rebooting - the kiosk will be back in about 30 seconds');
    } else if (r.status !== 401) {
        btn.disabled = false;
        btn.textContent = 'Update & Reboot';
        settingsToast((r.data && r.data.error) || 'Update not available on this device', true);
    }
}

async function settingsResetScores() {
    if (!confirm('⚠️ This permanently deletes ALL leaderboard scores. Are you sure?')) return;
    const r = await adminFetch('/api/leaderboard/nuke', { method: 'POST' });
    if (r.ok && r.data.success) {
        settingsToast('All scores have been reset');
        if (typeof loadQuizLeaderboard === 'function') loadQuizLeaderboard();
    } else if (r.status !== 401) {
        settingsToast((r.data && r.data.error) || 'Could not reset scores', true);
    }
}

function buildSettingsPage() {
    const el = document.createElement('div');
    el.id = 'settings-page';
    el.className = 'settings-page hidden';
    el.innerHTML = `
        <header class="sp-header">
            <h1>⚙️ Settings</h1>
            <button class="sp-btn" data-act="close">Close</button>
        </header>
        <div id="sp-banner" class="sp-banner hidden"></div>
        <div class="sp-body">
            <nav id="sp-nav" class="sp-nav"></nav>
            <main id="sp-main" class="sp-main"></main>
        </div>
        <footer id="sp-savebar" class="sp-savebar hidden">
            <span id="sp-savebar-text"></span>
            <button class="sp-btn" data-act="discard">Discard</button>
            <button id="sp-save" class="sp-btn sp-btn-primary" data-act="save">Save</button>
        </footer>
        <div id="sp-toast" class="sp-toast"></div>`;

    el.addEventListener('click', (e) => {
        const t = e.target.closest('button');
        if (!t) return;
        if (t.dataset.section || t.dataset.goto) {
            settingsSection = t.dataset.section || t.dataset.goto;
            renderSettingsNav();
            renderSettingsSection();
        } else if (t.dataset.step) {
            const spec = settingsAdmin.schema.find(s => s.key === t.dataset.key);
            const v = Math.max(spec.min, Math.min(spec.max, Number(settingValue(spec.key)) + Number(t.dataset.step)));
            setPending(spec.key, v);
            refreshField(spec);
        } else if (t.dataset.reset) {
            const spec = settingsAdmin.schema.find(s => s.key === t.dataset.reset);
            setPending(spec.key, spec.default);
            refreshField(spec);
        } else {
            const act = t.dataset.act;
            if (act === 'close') requestCloseSettings();
            else if (act === 'save') saveSettings();
            else if (act === 'discard') discardSettings();
            else if (act === 'change-code') changeSettingsCode();
            else if (act === 'refresh-signins') loadSigninList();
            else if (act === 'update') settingsTriggerUpdate(t);
            else if (act === 'branches-refresh') loadBranches(true);
            else if (act === 'reset-scores') settingsResetScores();
            else if (act === 'save-key') saveSyncKey();
            else if (act === 'sync') runSync(false);
            else if (act === 'stick') runStickLoad(false);
            else if (act === 'tags-clear') { setTagsForSet([]); refreshTagCard(); }
            else if (act === 'use-set') { useQuestionSet(t.dataset.set); }
            else if (act && act.startsWith('geo-') && typeof geoSettingsAction === 'function') geoSettingsAction(act, t);
        }
    });

    // Tag picker chips
    el.addEventListener('change', (e) => {
        const tag = e.target.dataset && e.target.dataset.tag;
        if (!tag) return;
        const cur = new Set(tagsForSet());
        if (e.target.checked) cur.add(tag); else cur.delete(tag);
        setTagsForSet([...cur].sort());
        refreshTagCard();
    });

    // Typing in fields
    el.addEventListener('input', (e) => {
        const key = e.target.dataset.key;
        if (!key) return;
        const spec = settingsAdmin.schema.find(s => s.key === key);
        if (spec.type === 'bool') {
            setPending(key, e.target.checked);
            refreshField(spec);
        } else if (spec.type === 'tagmap') {
            return;   // handled by the tag picker
        } else if (spec.type === 'set') {
            setPending(key, e.target.value);
            refreshField(spec);
            refreshTagCard();
            loadQuestionTags(e.target.value);
        } else if (spec.type === 'branch') {
            setPending(key, e.target.value);
            refreshField(spec);
        } else if (spec.type === 'text' || spec.type === 'url') {
            setPending(key, e.target.value);
            markFieldChanged(spec);
        } else {
            const n = parseInt(e.target.value, 10);
            if (!isNaN(n)) { setPending(key, n); markFieldChanged(spec); }
        }
    });
    // Numbers: keep inside the range once the field is left
    el.addEventListener('change', (e) => {
        const key = e.target.dataset.key;
        if (!key || e.target.type !== 'number') return;
        const spec = settingsAdmin.schema.find(s => s.key === key);
        let n = parseInt(e.target.value, 10);
        if (isNaN(n)) n = settingValue(key);
        n = Math.max(spec.min, Math.min(spec.max, n));
        setPending(key, n);
        refreshField(spec);
    });
    document.body.appendChild(el);
}

// Redraw one field (keeps the rest of the page, and focus elsewhere, as it is)
function refreshField(spec) {
    const old = document.querySelector(`#sp-main [data-field="${CSS.escape(spec.key)}"]`);
    if (!old) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = fieldHtml(spec);
    old.replaceWith(tmp.firstElementChild);
}

// While typing: only update the "changed" marker and Reset link, not the input itself
function markFieldChanged(spec) {
    const field = document.querySelector(`#sp-main [data-field="${CSS.escape(spec.key)}"]`);
    if (field) field.classList.toggle('changed', spec.key in settingsPending);
}

// ===========================================
// Quiz question filter (tag picker)
// ===========================================
let settingsQuestionTags = {};   // set id -> [{ type: [values] }] for each playable question in that set
const TAG_TYPE_ORDER = ['scope', 'topic', 'difficulty', 'source'];

async function loadQuestionTags(setId) {
    if (settingsQuestionTags[setId]) { refreshTagCard(); return; }
    const r = await adminFetch('/api/settings/question-tags?set=' + encodeURIComponent(setId));
    settingsQuestionTags[setId] = r.ok ? (r.data.questions || []) : [];
    refreshTagCard();
}

// The tag filter is kept per question set: { website: [...], test: [...] }
function tagsForSet(setId) {
    setId = setId || settingValue('quiz.question_set');
    return ((settingValue('quiz.tag_filter') || {})[setId]) || [];
}
function setTagsForSet(list) {
    const setId = settingValue('quiz.question_set');
    const map = Object.assign({}, settingValue('quiz.tag_filter') || {});
    if (list.length) map[setId] = list; else delete map[setId];
    setPending('quiz.tag_filter', map);
}

// "Use this set" buttons after a sync or a stick load: pick the set and save straight away
async function useQuestionSet(setId) {
    setPending('quiz.question_set', setId);
    await saveSettings();
}

function filterGroups(list) {
    const g = {};
    (list || []).forEach(item => {
        const i = item.indexOf(':');
        if (i > 0) (g[item.slice(0, i)] ||= new Set()).add(item.slice(i + 1));
    });
    return g;
}

// Same rule as the server: same kind = either/or, different kinds = all must match, "all" fits any choice
function questionMatches(tags, groups) {
    return Object.entries(groups).every(([t, wanted]) => {
        const have = tags[t] || [];
        return have.includes('all') || have.some(v => wanted.has(v));
    });
}

function tagPickerHtml(spec) {
    const setId = settingValue('quiz.question_set');
    const current = tagsForSet(setId);
    const chosen = new Set(current);
    const qs = settingsQuestionTags[setId];
    let body;
    if (!qs) {
        body = '<div class="sp-help">Loading tags…</div>';
    } else {
        // Count questions per tag, and add any chosen tag that no question has any more
        const counts = {};
        qs.forEach(q => Object.entries(q).forEach(([t, vs]) => vs.forEach(v => {
            const k = `${t}:${v}`; counts[k] = (counts[k] || 0) + 1;
        })));
        current.forEach(k => { if (!(k in counts)) counts[k] = 0; });
        const byType = {};
        Object.keys(counts).forEach(k => { const i = k.indexOf(':'); (byType[k.slice(0, i)] ||= []).push(k.slice(i + 1)); });
        const types = Object.keys(byType).sort((a, b) => {
            const ia = TAG_TYPE_ORDER.indexOf(a), ib = TAG_TYPE_ORDER.indexOf(b);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
        });
        const groups = filterGroups(current);
        const matching = qs.filter(q => questionMatches(q, groups)).length;
        body = types.length ? types.map(t => `
            <div class="sp-tagrow"><div class="sp-tagtype">${escapeHtml(t)}</div><div class="sp-tagchips">
            ${byType[t].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(v => {
                const k = `${t}:${v}`;
                return `<label class="sp-chip ${chosen.has(k) ? 'on' : ''} ${counts[k] ? '' : 'empty'}">
                    <input type="checkbox" data-tag="${escapeHtml(k)}" ${chosen.has(k) ? 'checked' : ''}>
                    ${escapeHtml(v)} <span class="sp-chipcount">${counts[k]}</span></label>`;
            }).join('')}</div></div>`).join('')
            : '<div class="sp-help">The questions in this set have no tags, so every question is used.</div>';
        const warn = matching < kioskSetting('quiz.questions_per_round')
            ? ` <span class="sp-warn">Fewer than a round's ${kioskSetting('quiz.questions_per_round')} questions: rounds will be short.</span>` : '';
        body = `<div class="sp-tagsummary"><b>${matching}</b> of ${qs.length} questions in <b>${escapeHtml(setName(setId))}</b> will be used.${warn}
            ${current.length ? '<button class="sp-link" data-act="tags-clear">Use every question</button>' : ''}</div>` + body;
    }
    return `<div class="sp-field sp-field-top ${spec.key in settingsPending ? 'changed' : ''}">
        <div class="sp-field-info">
            <div class="sp-label">${escapeHtml(spec.label)}</div>
            <div class="sp-help">${escapeHtml(spec.help || '')}</div>
        </div>
        <div class="sp-default-col ${current.length ? '' : 'is-default'}">
            <div class="sp-default-label">Default</div>
            <div class="sp-default-value">All questions</div>
        </div>
    </div>${body}`;
}

function refreshTagCard() {
    const card = document.getElementById('sp-tagcard');
    if (!card) return;
    const spec = settingsAdmin.schema.find(s => s.key === card.dataset.key);
    card.innerHTML = tagPickerHtml(spec);
}

// ===========================================
// Question Bank: key, Sync now, memory stick
// ===========================================
function syncResultHtml(res) {
    if (!res) return '<span class="sp-help">Not synced yet.</span>';
    const age = res.at ? (Date.now() - new Date(res.at)) / 86400000 : 0;
    const when = res.at ? `${formatSigninTime(res.at)}${age >= 1 ? ` (${Math.floor(age)} day${age >= 2 ? 's' : ''} ago)` : ''}${res.auto ? ', automatic' : ''}` : '';
    if (res.needs_confirm) return `<span class="sp-warn">⚠ ${escapeHtml(res.error)} Press Sync now to decide.</span> <span class="sp-help">${escapeHtml(when)}</span>`;
    if (!res.ok) return `<span class="sp-bad">✗ ${escapeHtml(res.error || 'Failed')}</span> <span class="sp-help">${escapeHtml(when)}</span>`;
    const q = res.questions || {};
    const parts = [`${q.active} questions on the website`];
    ['added', 'updated', 'retired', 'reactivated'].forEach(k => { if (q[k]) parts.push(`${q[k]} ${k}`); });
    if (q.invalid) parts.push(`${q.invalid} skipped (not valid)`);
    const r = res.results || {};
    const sent = r.skipped ? 'answer totals not sent (turned off)'
        : `${r.answers_sent || 0} new answer${r.answers_sent === 1 ? '' : 's'} sent`;
    const notInUse = settingValue('quiz.question_set') !== 'main'
        ? `<div class="sp-default">Saved in Main. The quiz is using ${escapeHtml(setName(settingValue('quiz.question_set')))}.
            <button class="sp-link" data-act="use-set" data-set="main">Use Main</button></div>` : '';
    return `<span class="sp-good">✓ ${escapeHtml(parts.join(', '))}; ${escapeHtml(sent)}.</span> <span class="sp-help">${escapeHtml(when)}</span>${notInUse}`;
}

function syncSectionHtml() {
    const s = settingsAdmin.sync || {};
    const last = (s.state || {}).last;
    const lastOk = (s.state || {}).last_ok;
    return `
        <div class="sp-card">
            <div class="sp-field"><div class="sp-field-info">
                <div class="sp-label">Kiosk key</div>
                <div class="sp-help">The key from the website (the KIOSK_FEED_KEY secret on Cloudflare). Stored on the Pi only and never shown again.</div>
                <div class="sp-default">${s.key_hint ? `Key saved (ends ${escapeHtml(s.key_hint)})` : 'No key saved yet'}</div>
            </div><div class="sp-field-control sp-code-form">
                <input type="password" id="sp-sync-key" class="sp-text sp-key-input" placeholder="${s.key_hint ? 'Replace key' : 'Paste key'}" autocomplete="off">
                <button class="sp-btn" data-act="save-key">Save key</button>
            </div></div>
        </div>
        <div class="sp-card">
            <div class="sp-field"><div class="sp-field-info">
                <div class="sp-label">Sync now</div>
                <div class="sp-help">Turn on the hotspot first. Downloads the approved questions from the website${kioskSetting('sync.upload_results') ? ', then sends the answer totals the website hasn\'t had yet' : ''}. Takes a few seconds.</div>
                <div class="sp-syncresult" id="sp-syncresult">${syncResultHtml(last)}</div>
                ${last && !last.ok && lastOk ? `<div class="sp-default">Last successful sync: ${escapeHtml(formatSigninTime(lastOk.at))}</div>` : ''}
            </div><div class="sp-field-control">
                <button class="sp-btn sp-btn-primary" data-act="sync" id="sp-sync-btn">Sync now</button>
            </div></div>
        </div>
        <div class="sp-card">
            <div class="sp-field"><div class="sp-field-info">
                <div class="sp-label">Load questions from a memory stick</div>
                <div class="sp-help">For when there's no internet: export questions.json from the website and put it on the stick (top folder or the content folder). It replaces Main (the old Main is kept in the archive).</div>
                <div class="sp-default" id="sp-stickinfo">${s.stick_file ? `Found: ${escapeHtml(s.stick_file)}` : 'No questions.json on a memory stick right now'}</div>
            </div><div class="sp-field-control">
                <button class="sp-btn" data-act="stick">Load from stick</button>
            </div></div>
        </div>`;
}

async function saveSyncKey() {
    const input = document.getElementById('sp-sync-key');
    const key = input.value.trim();
    if (!key) { settingsToast('Paste the key first', true); return; }
    const r = await adminFetch('/api/settings/sync-key', { method: 'POST', body: JSON.stringify({ key }) });
    if (r.ok) {
        settingsAdmin.sync = Object.assign({}, settingsAdmin.sync, { key_hint: r.data.key_hint });
        renderSettingsSection();
        settingsToast('Key saved');
    } else if (r.status !== 401) {
        settingsToast((r.data && r.data.error) || 'Could not save the key', true);
    }
}

function pendingSyncChanges() {
    return Object.keys(settingsPending).some(k => k.startsWith('sync.'));
}

async function runSync(confirmed) {
    if (pendingSyncChanges()) { settingsToast('Save your Question Bank changes first', true); return; }
    const btn = document.getElementById('sp-sync-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing…'; }
    const box = document.getElementById('sp-syncresult');
    if (box) box.innerHTML = '<span class="sp-help">Talking to the website…</span>';
    const r = await adminFetch('/api/settings/sync', { method: 'POST', body: JSON.stringify({ confirm: !!confirmed }) });
    if (r.status === 401) return;
    if (r.data && r.data.needs_confirm) {
        if (confirm(r.data.error)) return runSync(true);
    }
    if (r.data && r.data.sync) settingsAdmin.sync = r.data.sync;
    if (settingsSection === 'sync') renderSettingsSection();
    settingsQuestionTags = {};   // questions may have changed
    if (r.data && r.data.question_sets) settingsAdmin.question_sets = r.data.question_sets;
    if (r.data && r.data.success) settingsToast('Sync done');
    else if (!(r.data && r.data.needs_confirm)) settingsToast('Sync failed', true);
}

async function runStickLoad(confirmed) {
    const r = await adminFetch('/api/settings/stick', { method: 'POST', body: JSON.stringify({ confirm: !!confirmed }) });
    if (r.status === 401) return;
    if (r.data && r.data.needs_confirm) {
        if (confirm(r.data.error)) return runStickLoad(true);
        return;
    }
    const info = document.getElementById('sp-stickinfo');
    if (r.data && r.data.success) {
        const q = r.data.questions || {};
        const parts = [`${q.active} questions`];
        ['added', 'updated', 'retired', 'reactivated'].forEach(k => { if (q[k]) parts.push(`${q[k]} ${k}`); });
        if (info) info.innerHTML = `<span class="sp-good">✓ Loaded ${escapeHtml(r.data.file)} into Main: ${escapeHtml(parts.join(', '))}</span>`
            + (settingValue('quiz.question_set') !== 'main' ? ` <button class="sp-link" data-act="use-set" data-set="main">Use Main</button>` : '');
        settingsQuestionTags = {};
        if (r.data.question_sets) settingsAdmin.question_sets = r.data.question_sets;
        settingsToast('Questions loaded');
    } else {
        if (info) info.innerHTML = `<span class="sp-bad">✗ ${escapeHtml((r.data && r.data.error) || 'Could not load')}</span>`;
        settingsToast('Not loaded', true);
    }
}

// ===========================================
// Controller + keyboard input
// ===========================================
function settingsHandleRawButton(d) {
    if (settingsState !== 'code') return;
    const letter = CODE_SCANCODES[d.scancode];
    if (letter) codeAdd(letter, 'controller');
    else if (CODE_START.includes(d.scancode)) codeSubmit('controller');
    else if (CODE_SELECT.includes(d.scancode)) codeClearOrCancel();
}

// Capture phase on window: while settings are up, keys don't reach the page underneath
// (typing into the settings fields still works - only the page's own key handlers are skipped)
window.addEventListener('keydown', (e) => {
    if (settingsState === 'closed') {
        if (e.ctrlKey && e.shiftKey && (e.key === 'S' || e.key === 's')) {
            e.preventDefault();
            e.stopPropagation();
            openSettingsEntry('keyboard');
        }
        return;
    }
    e.stopPropagation();

    if (settingsState === 'code') {
        const k = e.key;
        if (/^[abxyABXY]$/.test(k)) { codeAdd(k.toUpperCase(), 'keyboard'); e.preventDefault(); }
        else if (k === 'Enter') { codeSubmit('keyboard'); e.preventDefault(); }
        else if (k === 'Backspace') { codeBackspace(); e.preventDefault(); }
        else if (k === 'Escape') { closeSettings(); e.preventDefault(); }
        return;
    }
    // Settings page
    if (e.key === 'Escape') { requestCloseSettings(); e.preventDefault(); }
    else if (e.key === 's' && e.ctrlKey) { saveSettings(); e.preventDefault(); }
}, true);

// ===========================================
// Start-up
// ===========================================
document.addEventListener('DOMContentLoaded', () => {
    buildCodeOverlay();
    buildSettingsPage();
    loadKioskSettings();
    loadKioskChangelog();

    if (typeof socket !== 'undefined') {
        socket.on('settings_combo', () => openSettingsEntry('controller'));
        socket.on('raw_evdev_button', settingsHandleRawButton);
        socket.on('settings_changed', (doc) => {
            if (!doc || !doc.values) return;
            const prev = { ...kioskSettings };
            kioskSettings = doc.values;
            kioskSettingsLoaded = true;
            applyKioskSettings(prev);
        });
        // The Pi restarted (e.g. after an update): pick up its current settings
        socket.on('connect', () => { if (kioskSettingsLoaded) loadKioskSettings(); });
    }
});

// ---------------------------------------------------------------------------
// Settings > System > Update from branch: dropdown of the branches on GitHub
// ---------------------------------------------------------------------------
let settingsBranches = null;     // {branches: [{name, date, subject}], current: {branch, commit}, error}
let settingsBranchesBusy = false;

function branchPickerHtml(spec, v) {
    const k = escapeHtml(spec.key);
    const list = (settingsBranches && settingsBranches.branches) || [];
    const names = list.map(b => b.name);
    if (!names.includes(v)) names.unshift(v);                 // the saved choice is always listed
    if (!names.includes('main')) names.unshift('main');
    const label = n => {
        const b = list.find(x => x.name === n);
        return escapeHtml(n) + (b ? ` (${escapeHtml(b.date)})` : (settingsBranches && list.length ? ' (not on GitHub)' : ''));
    };
    const cur = settingsBranches && settingsBranches.current && settingsBranches.current.branch;
    const info = settingsBranchesBusy ? 'Checking GitHub…'
        : !settingsBranches ? 'Loading branches…'
        : settingsBranches.error ? escapeHtml(settingsBranches.error)
        : `Running now: <b>${escapeHtml(cur || '?')}</b>${settingsBranches.current.commit ? ' · ' + escapeHtml(settingsBranches.current.commit) : ''}`;
    const picked = list.find(x => x.name === v);
    return `<div class="sp-branch">
        <select class="sp-select" data-key="${k}">${names.map(n =>
            `<option value="${escapeHtml(n)}" ${n === v ? 'selected' : ''}>${label(n)}</option>`).join('')}</select>
        <button class="sp-btn" data-act="branches-refresh" ${settingsBranchesBusy ? 'disabled' : ''}>Refresh list</button>
        <div class="sp-branch-info">${info}${picked && picked.subject ? `<br>Latest change: ${escapeHtml(picked.subject)}` : ''}</div>
        ${settingsBranches && settingsBranches.updater_current === false ? `<div class="sp-branch-warn">⚠️ The installed updater is out of date and may ignore this choice.
            On the Pi, run once:<br><code>sudo cp ~/TrainingKiosk/scripts/update.sh /usr/local/bin/trainingkiosk-update</code></div>` : ''}
    </div>`;
}

async function loadBranches(refresh) {
    settingsBranchesBusy = !!refresh;
    redrawBranchField();
    const r = await adminFetch('/api/settings/branches', { method: refresh ? 'POST' : 'GET' });
    settingsBranchesBusy = false;
    if (r.ok) settingsBranches = r.data;
    else if (r.status !== 401) settingsBranches = { branches: [], current: {}, error: 'Could not read the branch list.' };
    redrawBranchField();
    if (refresh && r.ok) settingsToast(r.data.error ? 'GitHub not reachable - showing the last known list' : 'Branch list updated', !!r.data.error);
}

function redrawBranchField() {
    const spec = settingsAdmin && settingsAdmin.schema.find(s => s.key === 'system.update_branch');
    if (spec) refreshField(spec);
}
