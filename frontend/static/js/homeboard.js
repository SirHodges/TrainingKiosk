/* homeboard.js - Quiz Challenge top scores on the home screen.

   Shows the top HOME_BOARD_ROWS scores from the same leaderboard the quiz uses
   (/api/leaderboard/, so the Settings > Leaderboard expiry applies), plus a
   "score to beat" line to tempt people to play.
   Refreshes on load, whenever goHome() runs (home.js), and every minute while
   the home screen is showing. Display only: it takes no input. */

const HOME_BOARD_ROWS = 5;
const HOME_BOARD_REFRESH_MS = 60 * 1000;

function homeBoardEscape(text) {
    const div = document.createElement('div');
    div.textContent = text == null ? '' : String(text);
    return div.innerHTML;
}

const HOME_BOARD_TROPHY = `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24"
    fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/>
    <path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/>
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/>
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>`;

function homeBoardRender(scores, days) {
    const el = document.getElementById('home-board');
    if (!el) return;
    const period = days ? `Last ${days} day${days === 1 ? '' : 's'}` : '';
    const periodFr = days ? `${days} dernier${days === 1 ? '' : 's'} jour${days === 1 ? '' : 's'}` : '';
    const head = `
        <div class="hb-head">
            <span class="hb-trophy">${HOME_BOARD_TROPHY}</span>
            <span class="hb-title">Quiz Challenge top scores</span>
            ${period ? `<span class="hb-period">${period} <span class="home-fr">/ ${periodFr}</span></span>` : ''}
        </div>`;

    if (!scores || scores.length === 0) {
        el.innerHTML = head + `
            <div class="hb-empty">
                <div class="hb-empty-big">The board is empty. Be the first!</div>
                <div class="home-fr">Le tableau est vide. Soyez le premier!</div>
            </div>`;
        return;
    }

    const rows = scores.slice(0, HOME_BOARD_ROWS).map((s, i) => `
        <div class="hb-row hb-rank-${i + 1}">
            <span class="hb-rank">${i + 1}</span>
            <span class="hb-name">${homeBoardEscape(s.name)}</span>
            <span class="hb-score">${homeBoardEscape(s.score)}</span>
        </div>`).join('');

    const top = scores[0];
    const beat = `
        <div class="hb-beat">Beat <b>${homeBoardEscape(top.score)}</b> to take #1
            <span class="home-fr">/ Battez ${homeBoardEscape(top.score)} pour la 1<sup>re</sup> place</span></div>`;

    el.innerHTML = head + `<div class="hb-rows">${rows}</div>` + beat;
}

async function homeBoardRefresh() {
    try {
        const response = await fetch('/api/leaderboard/');
        const data = await response.json();
        if (data && data.success) homeBoardRender(data.scores || [], data.expiry_days);
    } catch (e) {
        // Keep whatever is showing; the next refresh will try again
        console.warn('Home leaderboard refresh failed:', e);
    }
}

homeBoardRefresh();
setInterval(() => {
    if (typeof isAtHome !== 'function' || isAtHome()) homeBoardRefresh();
}, HOME_BOARD_REFRESH_MS);

// ---------- What's new (bottom right of the home screen) ----------
// Player-facing patch notes live in /static/patchnotes.json; the first 3 are shown.
const HOME_NEWS_COUNT = 3;

async function homeNewsLoad() {
    const el = document.getElementById('home-news');
    if (!el) return;
    try {
        const res = await fetch('/static/patchnotes.json?t=' + Date.now());
        const data = await res.json();
        const notes = (data.notes || []).slice(0, HOME_NEWS_COUNT);
        if (!notes.length) { el.innerHTML = ''; return; }
        el.innerHTML = `
            <div class="hn-head"><span class="hn-title">What's new</span><span class="home-fr">/ Nouveautés</span></div>
            ${notes.map(n => `<div class="hn-item">
                <span class="hn-icon">${homeBoardEscape(n.icon || '•')}</span>
                <div><div class="hn-en">${homeBoardEscape(n.en)}</div><div class="hn-fr">${homeBoardEscape(n.fr || '')}</div></div>
            </div>`).join('')}`;
    } catch (e) {
        el.innerHTML = '';   // no notes file: no panel
    }
}
homeNewsLoad();
