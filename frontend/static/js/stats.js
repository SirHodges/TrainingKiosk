/* stats.js - Usage log for Settings > Stats.

   kioskEvent(name, module, detail) records one thing that happened (server:
   /api/stats/event). Never throws and never waits: a failed log must not get
   in a player's way.

   Visits: the first button, key, click or scroll after STATS_VISIT_GAP_MS of
   nothing starts a visit (logged straight away, so its time is exact). When
   nothing has happened for that long again, the visit ends and its length
   and number of presses are logged. Mouse movement alone doesn't count,
   so a bumped mouse doesn't make a visit. */

const STATS_VISIT_GAP_MS = 2 * 60 * 1000;

function kioskEvent(event, module, detail) {
    try {
        const body = JSON.stringify({ event, module: module || null, detail: detail || {} });
        if (navigator.sendBeacon) {
            navigator.sendBeacon('/api/stats/event', new Blob([body], { type: 'application/json' }));
        } else {
            fetch('/api/stats/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => { });
        }
    } catch (e) { /* stats are never worth an error */ }
}

let statsVisit = null;        // { start, last, inputs }

function statsInput() {
    const now = Date.now();
    if (!statsVisit) {
        statsVisit = { start: now, last: now, inputs: 0 };
        kioskEvent('visit_start', typeof currentAppMode !== 'undefined' ? currentAppMode : null);
    }
    statsVisit.inputs++;
    statsVisit.last = now;
}

function statsEndVisit() {
    if (!statsVisit) return;
    const v = statsVisit;
    statsVisit = null;
    // The visit ends at the last press, not when we noticed the quiet
    kioskEvent('visit_end', null, { duration_s: Math.max(1, Math.round((v.last - v.start) / 1000)), inputs: v.inputs });
}

if (typeof socket !== 'undefined') {
    socket.on('raw_evdev_button', d => { if (!d || d.value !== 0) statsInput(); });
    socket.on('raw_evdev_axis', d => {
        if (typeof kioskAxisDirection === 'function' && kioskAxisDirection(d) === 0) return;
        statsInput();
    });
}
['keydown', 'mousedown', 'wheel', 'touchstart'].forEach(ev =>
    window.addEventListener(ev, statsInput, { capture: true, passive: true }));

setInterval(() => {
    if (statsVisit && Date.now() - statsVisit.last >= STATS_VISIT_GAP_MS) statsEndVisit();
}, 15 * 1000);
window.addEventListener('pagehide', statsEndVisit);

/* ------------------------------------------------------------------------
   Settings > Stats (settings.js calls statsSectionHtml() and statsLoad())
   ------------------------------------------------------------------------ */

let statsRange = '7';
const STATS_RANGES = [['today', 'Today'], ['7', '7 days'], ['30', '30 days'], ['all', 'All time']];
const STATS_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function statsSectionHtml() {
    statsInjectStyle();
    return `<div class="st-wrap">
        <div class="st-ranges">${STATS_RANGES.map(([id, label]) =>
            `<button class="st-range ${id === statsRange ? 'on' : ''}" data-st-range="${id}">${label}</button>`).join('')}
            <button class="sp-link st-refresh" data-st-range="${statsRange}">Refresh</button>
        </div>
        <div id="st-body" class="st-body"><div class="sp-help">Loading…</div></div>
    </div>`;
}

async function statsLoad() {
    const body = document.getElementById('st-body');
    if (!body) return;
    const wrap = body.parentElement;
    if (!wrap.dataset.wired) {
        wrap.dataset.wired = '1';
        wrap.addEventListener('click', e => {
            const b = e.target.closest('[data-st-range]');
            if (!b) return;
            statsRange = b.dataset.stRange;
            wrap.querySelectorAll('.st-range').forEach(x => x.classList.toggle('on', x.dataset.stRange === statsRange));
            statsLoad();
        });
    }
    const r = await adminFetch('/api/stats/summary?range=' + encodeURIComponent(statsRange));
    if (!document.getElementById('st-body')) return;
    if (!r.ok || !r.data || !r.data.success) { body.innerHTML = '<div class="sp-help">Could not load the stats.</div>'; return; }
    body.innerHTML = statsRender(r.data);
}

const stEsc = s => (typeof escapeHtml === 'function' ? escapeHtml(s) : String(s));
const stN = n => Number(n || 0).toLocaleString('en-CA');
const stPct = (a, b) => (b ? Math.round(100 * a / b) + '%' : '—');

function stDur(s) {
    s = Math.round(s || 0);
    if (!s) return '0 min';
    if (s < 60) return s + ' s';
    const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
    return h ? `${h} h ${m} min` : `${m} min`;
}

function stHour(h) {
    const ap = h < 12 ? 'am' : 'pm';
    const hh = h % 12 === 0 ? 12 : h % 12;
    return hh + ap;
}

function stWhen(at) {
    if (!at) return 'never';
    const d = new Date(String(at).replace(' ', 'T'));
    if (isNaN(d)) return at;
    return d.toLocaleString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function stTile(value, label, sub) {
    return `<div class="st-tile"><div class="st-val">${value}</div><div class="st-lab">${label}</div>${sub ? `<div class="st-sub">${sub}</div>` : ''}</div>`;
}

function stRow(label, value, sub) {
    return `<div class="st-row"><span>${label}</span><b>${value}</b>${sub ? `<i>${sub}</i>` : ''}</div>`;
}

// Three-way bar: P1 wins / ties / P2 wins
function stVersus(p1, ties, p2) {
    const total = p1 + ties + p2;
    if (!total) return '<div class="st-empty">No 2-player games finished yet</div>';
    const w = n => (100 * n / total).toFixed(1) + '%';
    return `<div class="st-vs">
        <div class="st-vs-bar">
            <span class="p1" style="width:${w(p1)}"></span><span class="tie" style="width:${w(ties)}"></span><span class="p2" style="width:${w(p2)}"></span>
        </div>
        <div class="st-vs-legend"><span class="p1">P1 wins ${p1}</span><span class="tie">Ties ${ties}</span><span class="p2">P2 wins ${p2}</span></div>
    </div>`;
}

function stHeatmap(cells) {
    const grid = {};
    let max = 0;
    (cells || []).forEach(c => { grid[c.dow + ':' + c.hour] = c.n; max = Math.max(max, c.n); });
    if (!max) return '<div class="st-empty">No visits in this period yet</div>';
    const hours = [];
    for (let h = 6; h <= 23; h++) hours.push(h);
    // Early-morning hours only show if anything happened then
    for (let h = 0; h < 6; h++) if ([0, 1, 2, 3, 4, 5, 6].some(d => grid[d + ':' + h])) hours.unshift(h);
    hours.sort((a, b) => a - b);
    const order = [1, 2, 3, 4, 5, 6, 0];   // Monday first
    let html = `<div class="st-heat" style="grid-template-columns: 44px repeat(${hours.length}, 1fr)">
        <div></div>${hours.map(h => `<div class="st-hh">${h % 3 === 0 ? stHour(h) : ''}</div>`).join('')}`;
    order.forEach(d => {
        html += `<div class="st-hd">${STATS_DAYS[d]}</div>`;
        hours.forEach(h => {
            const n = grid[d + ':' + h] || 0;
            const a = n ? 0.18 + 0.82 * n / max : 0;
            html += `<div class="st-hc" style="${n ? `background: rgba(108, 92, 231, ${a.toFixed(2)})` : ''}" title="${STATS_DAYS[d]} ${stHour(h)}: ${n} visit${n === 1 ? '' : 's'}">${n || ''}</div>`;
        });
    });
    return html + '</div>';
}

// One bar pair per day in the range, empty days included (not for Today)
function stDays(days, range) {
    if (range === 'today' || !days || !days.length) return '';
    const have = {};
    days.forEach(d => { have[d.day] = d; });
    const iso = dt => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const end = new Date();
    const start = new Date();
    if (range === 'all') { const f = new Date(days[0].day + 'T12:00:00'); if (!isNaN(f)) start.setTime(f.getTime()); }
    else start.setDate(end.getDate() - (Number(range) - 1));
    const all = [];
    for (const dt = new Date(start); iso(dt) <= iso(end) && all.length < 400; dt.setDate(dt.getDate() + 1)) {
        const k = iso(dt);
        all.push(have[k] || { day: k, visits: 0, games: 0 });
    }
    const rows = all.slice(-31);
    const max = Math.max(1, ...rows.map(d => Math.max(d.visits, d.games)));
    return `<div class="st-days">${rows.map(d => {
        const dt = new Date(d.day + 'T12:00:00');
        const lab = isNaN(dt) ? d.day : dt.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
        return `<div class="st-day" title="${stEsc(d.day)}: ${d.visits} visits, ${d.games} games">
            <div class="st-bars"><span class="v" style="height:${100 * d.visits / max}%"></span><span class="g" style="height:${100 * d.games / max}%"></span></div>
            <div class="st-dl">${stEsc(lab)}</div></div>`;
    }).join('')}</div>
    <div class="st-legend"><span class="v"></span>Visits <span class="g"></span>Games started</div>`;
}

const ST_MODULE = { skillplayer: 'SkillPlayer', quiz: 'Quiz Challenge', geo: 'GeoGame', home: 'home', asteroids: 'Asteroids' };

const ST_EVENT_TEXT = {
    visit_start: () => 'Someone started using the kiosk',
    open: e => `Opened ${({ skillplayer: 'SkillPlayer', quiz: 'Quiz Challenge', geo: 'GeoGame' })[e.module] || e.module}` + (e.detail.input ? ` (${e.detail.input})` : ''),
    quiz_start: e => `Quiz Challenge started, ${e.detail.players || 1} player${e.detail.players == 2 ? 's' : ''}`,
    quiz_end: e => e.detail.players == 2
        ? `Quiz 2P finished ${(e.detail.scores || []).join('–')}: ${e.detail.winner ? 'P' + e.detail.winner + ' won' : 'tie'}`
        : `Quiz finished: ${(e.detail.scores || [0])[0]} points${e.detail.top10 ? ' (made the leaderboard)' : ''}` + (e.detail.reason === 'stopped' ? ', stopped early' : ''),
    quiz_name: e => e.detail.saved ? 'Name saved to the quiz leaderboard' : 'Skipped the leaderboard name',
    geo_start: e => `GeoGame started, ${e.detail.players || 1} player${e.detail.players == 2 ? 's' : ''}`,
    geo_end: e => e.detail.players == 2
        ? `GeoGame 2P finished ${(e.detail.scores || []).join('–')}: ${e.detail.winner ? 'P' + e.detail.winner + ' won' : 'tie'}`
        : `GeoGame finished: ${(e.detail.scores || [0])[0]} points, ${(e.detail.hits || [0])[0]} of ${e.detail.rounds || '?'} found`,
    geo_explore: () => 'GeoGame Explore opened',
    asteroids_unlock: () => '🚀 Secret code entered: Asteroids unlocked',
    asteroids_end: e => `Asteroids game over: ${e.detail.score} points`,
    media_play: e => `${e.detail.type === 'pdf' ? 'Opened PDF' : 'Played video'}: ${e.detail.title || e.detail.file || ''}`,
    idle_home: e => `Idle, returned home` + (e.detail.from ? ` from ${ST_MODULE[e.detail.from] || e.detail.from}` : ''),
    hold_home: e => 'Held START to go home' + (e.detail.from ? ` from ${ST_MODULE[e.detail.from] || e.detail.from}` : ''),
};

function statsRender(d) {
    const v = d.visits, q = d.quiz, g = d.geo, a = d.asteroids, sp = d.skillplayer;
    // Busiest hour across the heatmap
    const byHour = {};
    (d.heatmap || []).forEach(c => { byHour[c.hour] = (byHour[c.hour] || 0) + c.n; });
    const busiest = Object.entries(byHour).sort((x, y) => y[1] - x[1])[0];
    const totalOpens = d.opens.skillplayer + d.opens.quiz + d.opens.geo;
    const openBar = (n, label, cls) => `<div class="st-open"><div class="st-open-top"><span>${label}</span><b>${stN(n)}</b></div>
        <div class="st-meter"><span class="${cls}" style="width:${totalOpens ? 100 * n / totalOpens : 0}%"></span></div></div>`;
    const qFinished = q.finished_1p + q.finished_2p;

    const recent = (d.recent || []).map(e => {
        const f = ST_EVENT_TEXT[e.event];
        return `<div class="st-rec"><span>${stEsc(stWhen(e.at))}</span><span>${stEsc(f ? f(e) : e.event)}</span></div>`;
    }).join('');

    return `
    <div class="st-tiles">
        ${stTile(stN(v.count), 'Visits', 'a visit ends after 2 min with no input')}
        ${stTile(stDur(v.active_s), 'Time in use', `${stN(v.inputs)} button presses and clicks`)}
        ${stTile(stDur(v.avg_s), 'Average visit', v.longest_s ? 'longest ' + stDur(v.longest_s) : '')}
        ${stTile(busiest ? stHour(+busiest[0]) : '—', 'Busiest hour', busiest ? `${busiest[1]} visit${busiest[1] == 1 ? '' : 's'} started then` : '')}
        ${stTile(stEsc(d.last_used ? stWhen(d.last_used) : 'never'), 'Last used', '')}
    </div>

    <div class="sp-card"><div class="sp-card-head"><div class="sp-label">When people use it</div><div class="sp-help">visits by day and hour</div></div>
        ${stHeatmap(d.heatmap)}
        ${stDays(d.by_day, d.range)}
    </div>

    <div class="sp-card"><div class="sp-card-head"><div class="sp-label">What people open</div><div class="sp-help">from the home screen</div></div>
        <div class="st-opens">${openBar(d.opens.quiz, 'Quiz Challenge', 'quiz')}${openBar(d.opens.geo, 'GeoGame', 'geo')}${openBar(d.opens.skillplayer, 'SkillPlayer', 'skill')}</div>
        <div class="st-grid">
            ${stRow('Sent home by the idle timer', stN(d.idle_home))}
            ${stRow('Held START to go home', stN(d.hold_home))}
            ${stRow('Settings sign-ins', stN(d.signins.ok), d.signins.failed ? `${d.signins.failed} wrong codes` : '')}
        </div>
    </div>

    <div class="st-two">
        <div class="sp-card"><div class="sp-card-head"><div class="sp-label">Quiz Challenge</div></div>
            <div class="st-mini">${stTile(stN(q.finished_1p), '1-player games')}${stTile(stN(q.finished_2p), '2-player games')}</div>
            ${stVersus(q.p1_wins, q.ties, q.p2_wins)}
            <div class="st-grid">
                ${stRow('1-player average score', stN(q.avg_score_1p), q.best_score_1p ? 'best ' + stN(q.best_score_1p) : '')}
                ${stRow('Made the leaderboard', `${stN(q.top10)} of ${stN(q.finished_1p)}`, `${q.names_saved} names saved, ${q.names_skipped} skipped`)}
                ${stRow('Questions answered', stN(q.answers), `${stPct(q.correct, q.answers - q.skipped)} correct, ${stN(q.skipped)} skipped`)}
                ${stRow('Played until time ran out', stN(q.ended.time), `${stN(q.ended.stopped)} stopped early, ${stN(q.ended.all)} ran out of questions`)}
                ${stRow('Quiz sessions started', stN(q.sessions), qFinished < q.sessions ? `${stN(q.sessions - qFinished)} not finished` : '')}
            </div>
        </div>

        <div class="sp-card"><div class="sp-card-head"><div class="sp-label">GeoGame <span class="st-beta">BETA</span></div></div>
            <div class="st-mini">${stTile(stN(g.finished_1p), '1-player games')}${stTile(stN(g.finished_2p), '2-player games')}</div>
            ${stVersus(g.p1_wins, g.ties, g.p2_wins)}
            <div class="st-grid">
                ${stRow('1-player average score', stN(g.avg_score_1p), g.best_score_1p ? 'best ' + stN(g.best_score_1p) : '')}
                ${stRow('Places guessed', stN(g.guesses), `${stPct(g.direct_hits, g.guesses)} direct hits, ${stN(g.no_guess)} timed out`)}
                ${stRow('Explore opened', stN(g.explore))}
                ${stRow('Games started', stN(g.started_1p + g.started_2p), (g.started_1p + g.started_2p) > (g.finished_1p + g.finished_2p) ? `${(g.started_1p + g.started_2p) - (g.finished_1p + g.finished_2p)} not finished` : '')}
            </div>
        </div>
    </div>

    <div class="st-two">
        <div class="sp-card"><div class="sp-card-head"><div class="sp-label">SkillPlayer</div></div>
            <div class="st-mini">${stTile(stN(sp.videos), 'Videos played')}${stTile(stN(sp.pdfs), 'PDFs opened')}</div>
            ${sp.top.length ? `<div class="st-top">${sp.top.map(t => `<div><span>${t.type === 'pdf' ? '📄' : '▶'} ${stEsc(t.title)}</span><b>${t.n}</b></div>`).join('')}</div>`
                : '<div class="st-empty">Nothing played in this period</div>'}
            <div class="sp-help st-foot">${stN(sp.views_all_time)} views counted since SkillPlayer started</div>
        </div>

        <div class="sp-card"><div class="sp-card-head"><div class="sp-label">🚀 Asteroids (secret)</div></div>
            <div class="st-mini">${stTile(stN(a.unlocks), 'Secret code entered')}${stTile(stN(a.games), 'Games played')}</div>
            <div class="st-grid">
                ${stRow('Best score', stN(a.best))}
                ${stRow('Average score', stN(a.avg))}
            </div>
        </div>
    </div>

    <div class="sp-card"><div class="sp-card-head"><div class="sp-label">Recent activity</div><div class="sp-help">newest first</div></div>
        ${recent ? `<div class="st-recent">${recent}</div>` : '<div class="st-empty">Nothing yet</div>'}
    </div>

    <div class="sp-help st-note">Times are kiosk local time. Visits, wins, Asteroids and plays are tracked from
        ${stEsc(d.tracking_since ? stWhen(d.tracking_since) : 'now on')}; quiz sessions and answers go back further.
        Only counts are kept: no names except what players type on the leaderboards.</div>`;
}

function statsInjectStyle() {
    if (document.getElementById('st-style')) return;
    const s = document.createElement('style');
    s.id = 'st-style';
    s.textContent = `
    .st-wrap { max-width: 1080px; }
    .st-ranges { display: flex; gap: 8px; align-items: center; margin-bottom: 16px; }
    .st-range { padding: 8px 16px; border-radius: 999px; border: 1px solid var(--border-color); background: var(--bg-card);
        color: var(--text-secondary); font: inherit; font-weight: 600; cursor: pointer; }
    .st-range.on { background: var(--accent-primary); border-color: var(--accent-primary); color: #fff; }
    .st-refresh { margin-left: auto; }
    .st-tiles { display: grid; grid-template-columns: repeat(5, 1fr); gap: 12px; margin-bottom: 18px; }
    .st-tile { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: var(--radius-md); padding: 14px 16px; }
    .st-val { font-size: 1.7rem; font-weight: 700; line-height: 1.15; }
    .st-tiles .st-val { font-size: 1.45rem; }
    .st-lab { color: var(--text-secondary); font-weight: 600; margin-top: 2px; }
    .st-sub { color: var(--text-muted); font-size: 0.82rem; margin-top: 4px; }
    .st-mini { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; }
    .st-mini .st-tile { background: rgba(255,255,255,0.03); }
    .st-two { display: grid; grid-template-columns: 1fr 1fr; gap: 18px; max-width: 1080px; }
    .st-two .sp-card { margin-bottom: 18px; padding-bottom: 14px; }
    .st-grid { display: flex; flex-direction: column; gap: 2px; margin: 10px 0 4px; }
    .st-row { display: grid; grid-template-columns: 1fr auto; column-gap: 12px; padding: 7px 0; border-top: 1px solid var(--border-color); }
    .st-row:first-child { border-top: none; }
    .st-row span { color: var(--text-secondary); }
    .st-row i { grid-column: 1 / -1; color: var(--text-muted); font-size: 0.85rem; font-style: normal; }
    .st-empty { color: var(--text-muted); padding: 12px 0; }
    .st-vs { margin: 4px 0 6px; }
    .st-vs-bar { display: flex; height: 14px; border-radius: 7px; overflow: hidden; background: #2a2a4a; }
    .st-vs-bar .p1, .st-vs-legend .p1::before { background: #2196F3; }
    .st-vs-bar .p2, .st-vs-legend .p2::before { background: #F44336; }
    .st-vs-bar .tie, .st-vs-legend .tie::before { background: #6c6c80; }
    .st-vs-legend { display: flex; justify-content: space-between; margin-top: 6px; font-size: 0.9rem; color: var(--text-secondary); }
    .st-vs-legend span::before { content: ''; display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; }
    .st-heat { display: grid; gap: 3px; margin: 6px 0 16px; }
    .st-hh { font-size: 0.72rem; color: var(--text-muted); text-align: left; white-space: nowrap; }
    .st-hd { font-size: 0.85rem; color: var(--text-secondary); display: flex; align-items: center; }
    .st-hc { height: 26px; border-radius: 4px; background: rgba(255,255,255,0.035); font-size: 0.75rem; color: #fff;
        display: flex; align-items: center; justify-content: center; font-weight: 600; }
    .st-days { display: flex; gap: 4px; align-items: flex-end; height: 120px; padding-top: 6px; }
    .st-day { flex: 1; display: flex; flex-direction: column; align-items: center; height: 100%; min-width: 0; }
    .st-bars { flex: 1; width: 100%; display: flex; gap: 2px; align-items: flex-end; justify-content: center; }
    .st-bars span { width: 40%; max-width: 14px; border-radius: 3px 3px 0 0; min-height: 0; }
    .st-bars .v, .st-legend .v { background: #6c5ce7; }
    .st-bars .g, .st-legend .g { background: #00b894; }
    .st-dl { font-size: 0.68rem; color: var(--text-muted); margin-top: 4px; white-space: nowrap; overflow: hidden; max-width: 100%; }
    .st-legend { display: flex; gap: 8px; align-items: center; font-size: 0.85rem; color: var(--text-secondary); margin: 8px 0 12px; }
    .st-legend span { width: 10px; height: 10px; border-radius: 3px; display: inline-block; margin-left: 8px; }
    .st-opens { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin: 4px 0 10px; }
    .st-open-top { display: flex; justify-content: space-between; margin-bottom: 6px; color: var(--text-secondary); }
    .st-open-top b { color: var(--text-primary); font-size: 1.2rem; }
    .st-meter { height: 8px; border-radius: 4px; background: #2a2a4a; overflow: hidden; }
    .st-meter span { display: block; height: 100%; }
    .st-meter .quiz { background: linear-gradient(90deg, #6366f1, #a855f7); }
    .st-meter .geo { background: linear-gradient(90deg, #14b8a6, #3b82f6); }
    .st-meter .skill { background: linear-gradient(90deg, #6c5ce7, #3b82f6); }
    .st-top { display: flex; flex-direction: column; gap: 4px; }
    .st-top div { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; border-top: 1px solid var(--border-color); }
    .st-top div:first-child { border-top: none; }
    .st-top span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); }
    .st-foot { margin-top: 10px; }
    .st-beta { font-size: 0.7rem; padding: 2px 7px; border-radius: 5px; background: #ffb020; color: #1a1a2e; font-weight: 800; letter-spacing: 0.1em; vertical-align: middle; }
    .st-recent { display: flex; flex-direction: column; max-height: 360px; overflow-y: auto; margin-bottom: 12px; }
    .st-rec { display: grid; grid-template-columns: 190px 1fr; gap: 12px; padding: 6px 0; border-top: 1px solid var(--border-color); font-size: 0.92rem; }
    .st-rec:first-child { border-top: none; }
    .st-rec span:first-child { color: var(--text-muted); }
    .st-note { max-width: 1080px; margin: 4px 0 20px; }`;
    document.head.appendChild(s);
}
