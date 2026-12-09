/* geogame.js - GeoGame: find the place on a map of Ottawa.

   A separate module: it draws its own full-screen overlay and reads the controllers
   itself while it is open (konami.js hands it every gamepad event), so nothing here
   can change how Quiz Challenge or SkillPlayer behave.

   1 player:  mouse (move + click) or one controller
   2 players: two controllers, both guess at the same time
   Controller: d-pad aims (slow at first, faster while held), A/B/X/Y locks in,
               START = continue, SELECT = back to home (not mid-round)
   Keyboard (testing): P1 arrows + Enter, P2 W/A/S/D + Space, Esc = home

   Round:  whole-city map -> direct hit = full points
           near miss      -> zoomed-in second chance for the closest player
           2 players      -> if that misses, the other player can steal
           nobody close   -> the answer is shown

   Distances, timers and points come from Settings > GeoGame (kioskSetting()).
   Map: /static/geo/ottawa_map.json (built by scripts/build_geo_map.py from OpenStreetMap). */
(function () {
    const MAP_URL = '/static/geo/ottawa_map.json';
    const C = {
        bg: '#0f0f1a', land: '#161a2e', water: '#1f3d66', river: '#25497a',
        motorway: '#d9a640', trunk: '#c79a5c', primary: '#8b90b8', secondary: '#5d6288', tertiary: '#3b3f63',
        rail: '#6c5ce7', label: 'rgba(255,255,255,0.42)', label2: 'rgba(255,255,255,0.30)',
        p1: '#3b82f6', p2: '#ef4444', target: '#22c55e', near: '#f59e0b', text: '#ffffff', dim: '#a0a0b0'
    };
    const PLAYER_COLORS = { 1: C.p1, 2: C.p2 };
    const REVEAL_AUTO_MS = 9000;
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').concat(['DEL', 'OK']);

    // ---------- state ----------
    let open = false, overlay = null, canvas = null, ctx = null, raf = null, lastT = 0;
    let base = null, baseCtx = null, baseKey = '';
    let map = null, mapError = null;
    let W = 0, H = 0, DPR = 1;
    let view = { cx: 0, cy: 0, s: 0.03 };
    let anim = null;                         // view animation {from, to, t0, ms}
    let state = 'lobby';                     // lobby | countdown | map | zoom | steal | reveal | end | name | explore
    let mode = 1;                            // 1 or 2 players
    let inputKind = 'gamepad';               // 'mouse' | 'gamepad' (1 player)
    let padSlot = {};                        // controller player number (from the server) -> game slot 1|2
    let players = [];                        // [{slot, color, x, y, ax, ay, holdT, locked, lockAt, guess, score, hits}]
    let deal = [], dealList = '', round = 0, loc = null, locXY = null;
    let stageStart = 0, deadline = 0, stageSlots = [];
    let zoomCenter = null;
    let reveal = null;                       // {lines, title, points}
    let revealAt = 0;
    let countdownAt = 0;
    let lastCountBeep = 0;
    let sessionId = '';
    let leaderboard = [], nameText = '', nameFocus = 0, nameScore = 0;
    let msg = null;                          // lobby message
    let lobbyPick = 0;                       // 0 = 1 player, 1 = 2 players, 2 = explore the map, 3 = back to home
    let lobbyPickAbove = 0;                  // card to go back up to from "Back to home"
    let endPick = 0;                         // end screen: 0 = play again, 1 = home
    let startPressed = false, justOpened = false;   // START acts on release, only if pressed while we were open
    let explore = { ax: 0, ay: 0, drag: null };  // free look around the map

    const S = key => (typeof kioskSetting === 'function' ? kioskSetting(key) : undefined);
    const now = () => performance.now();

    // ---------- public hooks (home.js, konami.js, idle.js, settings.js) ----------
    window.geoIsOpen = () => open;
    window.geoIsPlaying = () => open && ['countdown', 'map', 'zoom', 'steal', 'reveal'].includes(state);

    window.openGeoGame = function (source) {
        if (open) return;
        if (!overlay) build();
        open = true;
        currentAppMode = 'geo';
        overlay.classList.add('active');
        inputKind = source === 'mouse' ? 'mouse' : 'gamepad';
        lobbyPick = 0;
        padSlot = {};
        msg = null;
        state = 'lobby';
        // The START press that opened us (from the home screen) must not also act when it is let go
        startPressed = false;
        justOpened = true;
        setTimeout(() => { justOpened = false; }, 0);
        if (typeof socket !== 'undefined' && socket.connected) socket.emit('start_binding');
        const video = document.getElementById('video-player');
        if (video) { try { video.pause(); } catch (e) { } }
        resize();
        loadMap().then(() => { setView(fullView()); renderPanel(); });
        loadImagery();
        loadLeaderboard();
        renderPanel();
        lastT = now();
        if (!raf) raf = requestAnimationFrame(loop);
    };

    window.closeGeoGame = function () {
        if (!open) return;
        open = false;
        state = 'lobby';
        overlay.classList.remove('active');
        cancelAnimationFrame(raf);
        raf = null;
        if (typeof socket !== 'undefined' && socket.connected) socket.emit('end_session');
        if (currentAppMode === 'geo') currentAppMode = 'home';
    };

    // Small read-only peek for testing from the console
    window.geoDebug = () => ({
        state, mode, round, loc: loc && loc.name, view: { ...view },
        players: players.map(p => ({ slot: p.slot, x: Math.round(p.x), y: Math.round(p.y), locked: p.locked, score: p.score })),
        deadlineIn: Math.round(deadline - now())
    });
    // Testing helper: place a player's crosshair on a lat/lon and lock it in
    window.geoDebugGuess = (slot, lat, lon) => {
        const p = players.find(q => q.slot === slot);
        if (!p) return false;
        const [x, y] = ll2xy(lat, lon);
        p.x = x; p.y = y;
        lockIn(p);
        return true;
    };

    // ---------- building the overlay ----------
    function build() {
        overlay = document.createElement('div');
        overlay.id = 'geo-overlay';
        overlay.innerHTML = `
            <div class="geo-top">
                <div class="geo-chip geo-p1" id="geo-p1"><span class="geo-badge">P1</span><span class="geo-pts" id="geo-p1-pts">0</span></div>
                <div class="geo-prompt" id="geo-prompt"></div>
                <div class="geo-chip geo-p2" id="geo-p2"><span class="geo-badge">P2</span><span class="geo-pts" id="geo-p2-pts">0</span></div>
            </div>
            <div class="geo-timer"><div class="geo-timer-fill" id="geo-timer-fill"></div></div>
            <div class="geo-stage" id="geo-stage">
                <canvas id="geo-canvas"></canvas>
                <div class="geo-banner hidden" id="geo-banner"></div>
                <div class="geo-panel hidden" id="geo-panel"></div>
            </div>
            <div class="geo-foot">
                <span id="geo-hint"></span>
                <span class="geo-attr" id="geo-attr">Map data © OpenStreetMap contributors</span>
            </div>`;
        document.body.appendChild(overlay);
        canvas = overlay.querySelector('#geo-canvas');
        ctx = canvas.getContext('2d');
        base = document.createElement('canvas');
        baseCtx = base.getContext('2d');
        window.addEventListener('resize', () => { if (open) { resize(); if (map && state === 'lobby') setView(fullView()); } });

        // Mouse: move the P1 crosshair, click to lock in (1 player, mouse mode)
        canvas.addEventListener('wheel', (e) => {
            if (!open || state !== 'explore') return;
            e.preventDefault();
            const r = canvas.getBoundingClientRect();
            exploreZoom(e.deltaY < 0 ? 1.5 : 1 / 1.5, e.clientX - r.left, e.clientY - r.top);
        }, { passive: false });
        window.addEventListener('mouseup', () => { explore.drag = null; });
        canvas.addEventListener('mousemove', (e) => {
            if (open && state === 'explore' && explore.drag) {
                const d = explore.drag;
                setView({ cx: d.cx - (e.clientX - d.x) / view.s, cy: d.cy + (e.clientY - d.y) / view.s, s: view.s });
                clampExplore();
                return;
            }
            if (!open || inputKind !== 'mouse') return;
            const p = players.find(q => q.slot === 1);
            if (!p || p.locked || !isGuessing(p)) return;
            const r = canvas.getBoundingClientRect();
            const [x, y] = screen2world(e.clientX - r.left, e.clientY - r.top);
            p.x = x; p.y = y;
        });
        canvas.addEventListener('mousedown', (e) => {
            if (!open || e.button !== 0) return;
            if (state === 'explore') { explore.drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy }; return; }
            if (inputKind === 'mouse') {
                const p = players.find(q => q.slot === 1);
                if (p && !p.locked && isGuessing(p)) {
                    const r = canvas.getBoundingClientRect();
                    const [x, y] = screen2world(e.clientX - r.left, e.clientY - r.top);
                    p.x = x; p.y = y;
                    lockIn(p);
                    return;
                }
            }
            if (state === 'reveal' && now() - revealAt > 1200) nextRound();
        });
        // Buttons inside the panel (lobby, end screen, name entry)
        overlay.querySelector('#geo-panel').addEventListener('click', (e) => {
            const b = e.target.closest('button');
            if (!b) return;
            panelAction(b.dataset.act, b.dataset.arg, 'mouse');
        });
    }

    function resize() {
        if (!canvas) return;
        const stage = overlay.querySelector('#geo-stage');
        const r = stage.getBoundingClientRect();
        DPR = window.devicePixelRatio || 1;
        W = Math.max(200, Math.round(r.width));
        H = Math.max(200, Math.round(r.height));
        canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
        canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
        base.width = canvas.width; base.height = canvas.height;
        baseKey = '';
    }

    // ---------- map data ----------
    async function loadMap() {
        if (map || mapError) return;
        try {
            const res = await fetch(MAP_URL);
            if (!res.ok) throw new Error('HTTP ' + res.status);
            const doc = await res.json();
            map = decodeMap(doc);
        } catch (e) {
            mapError = 'The map file is missing (' + e.message + ').';
            console.error('[GeoGame]', mapError);
        }
    }

    function decodeLine(arr) {
        const n = arr.length / 2;
        const pts = new Float32Array(arr.length);
        let x = 0, y = 0, minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
        for (let i = 0; i < n; i++) {
            if (i === 0) { x = arr[0]; y = arr[1]; } else { x += arr[i * 2]; y += arr[i * 2 + 1]; }
            pts[i * 2] = x; pts[i * 2 + 1] = y;
            if (x < minx) minx = x; if (x > maxx) maxx = x;
            if (y < miny) miny = y; if (y > maxy) maxy = y;
        }
        return { pts, minx, miny, maxx, maxy };
    }

    function decodeMap(doc) {
        const roads = {};
        Object.keys(doc.roads || {}).forEach(k => { roads[k] = doc.roads[k].map(decodeLine); });
        return {
            origin: doc.origin, mpd: doc.m_per_deg, bounds: doc.bounds,
            water: (doc.water || []).map(poly => poly.map(decodeLine)),
            rivers: (doc.rivers || []).map(r => Object.assign(decodeLine(r.p), { w: r.w })),
            rail: (doc.rail || []).map(decodeLine),
            roads, shields: doc.shields || [], places: doc.places || []
        };
    }

    function ll2xy(lat, lon) {
        return [(lon - map.origin.lon) * map.mpd.lon, (lat - map.origin.lat) * map.mpd.lat];
    }
    function xy2ll(x, y) {
        return [map.origin.lat + y / map.mpd.lat, map.origin.lon + x / map.mpd.lon];
    }

    // ---------- aerial photos (optional file on the kiosk, see server/services/geo_imagery.py) ----------
    let imagery = null;                      // {available, minzoom, maxzoom, attribution}
    const tiles = new Map();                 // 'z/x/y' -> {st: 0 loading | 1 ok | 2 missing, img, used}
    let tileQueue = [], tileLoads = 0, tileTick = 0;
    const MAX_TILES = 600, MAX_LOADS = 6;

    async function loadImagery() {
        try {
            const r = await fetch('/api/geogame/imagery');
            const d = await r.json();
            imagery = d && d.available ? d : null;
        } catch (e) { imagery = null; }
        baseKey = '';
        updateAttribution();
    }
    window.geoReloadImagery = () => { tiles.clear(); tileQueue = []; loadImagery(); };
    const photosOn = () => !!(imagery && map && S('geo.aerial_photos') !== false);
    function updateAttribution() {
        const el = overlay && overlay.querySelector('#geo-attr');
        if (!el) return;
        const t = photosOn() ? (imagery.attribution || 'Imagery: Ontario') + ' · Roads © OpenStreetMap contributors'
                             : 'Map data © OpenStreetMap contributors';
        if (el.textContent !== t) el.textContent = t;
    }

    const tileLon = (x, z) => x / Math.pow(2, z) * 360 - 180;
    const tileLat = (y, z) => 180 / Math.PI * Math.atan(Math.sinh(Math.PI - 2 * Math.PI * y / Math.pow(2, z)));
    const lon2tx = (lon, z) => (lon + 180) / 360 * Math.pow(2, z);
    const lat2ty = (lat, z) => {
        const r = lat * Math.PI / 180;
        return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z);
    };

    function getTile(z, x, y) {
        const k = z + '/' + x + '/' + y;
        let t = tiles.get(k);
        if (t) { t.used = tileTick; return t; }
        t = { k, z, x, y, st: 0, img: null, used: tileTick };
        tiles.set(k, t);
        tileQueue.push(t);
        pumpTiles();
        return t;
    }
    function pumpTiles() {
        while (tileLoads < MAX_LOADS && tileQueue.length) {
            const t = tileQueue.pop();                       // newest request first
            if (t.used < tileTick - 1) { tiles.delete(t.k); continue; }   // scrolled away before it loaded
            tileLoads++;
            const img = new Image();
            const done = ok => {
                tileLoads--;
                t.st = ok ? 1 : 2;
                if (ok) t.img = img;
                baseKey = '';
                pumpTiles();
            };
            img.onload = () => done(true);
            img.onerror = () => done(false);
            img.src = `/api/geogame/tiles/${t.z}/${t.x}/${t.y}`;
        }
    }
    function evictTiles() {
        if (tiles.size <= MAX_TILES) return;
        const old = [...tiles.values()].filter(t => t.st !== 0).sort((a, b) => a.used - b.used);
        for (let i = 0; i < old.length && tiles.size > MAX_TILES * 0.8; i++) tiles.delete(old[i].k);
    }

    function tileRect(z, x, y) {
        const [ax, ay] = ll2xy(tileLat(y, z), tileLon(x, z));
        const [bx, by] = ll2xy(tileLat(y + 1, z), tileLon(x + 1, z));
        const [sx0, sy0] = w2s(ax, ay), [sx1, sy1] = w2s(bx, by);
        return [sx0, sy0, sx1 - sx0, sy1 - sy0];
    }

    function drawTile(g, z, x, y) {
        const t = getTile(z, x, y);
        const [sx, sy, sw, sh] = tileRect(z, x, y);
        if (t.st === 1) { g.drawImage(t.img, sx, sy, sw + 0.6, sh + 0.6); return; }
        // Not loaded (yet) or no photo at this zoom: stretch the nearest loaded coarser tile
        for (let d = 1; d <= 7 && z - d >= imagery.minzoom; d++) {
            const pz = z - d, px = x >> d, py = y >> d;
            let p = tiles.get(pz + '/' + px + '/' + py);
            if (!p && t.st === 2 && d === 1) p = getTile(pz, px, py);   // e.g. no extra-sharp tile here
            if (!p) continue;
            p.used = tileTick;
            if (p.st === 1) {
                const f = 256 / (1 << d);
                g.drawImage(p.img, (x - (px << d)) * f, (y - (py << d)) * f, f, f, sx, sy, sw + 0.6, sh + 0.6);
                return;
            }
            if (p.st === 2 && d > 1) return;            // no photos here at all (e.g. Quebec side)
        }
    }

    function drawPhotos(g) {
        tileTick++;
        const vb = viewBox();
        const [latN, lonW] = xy2ll(vb.minx, vb.maxy);
        const [latS, lonE] = xy2ll(vb.maxx, vb.miny);
        const mpp = 1 / (view.s * DPR);                 // metres per screen pixel
        const lat0 = (latN + latS) / 2;
        let z = Math.ceil(Math.log2(156543.03 * Math.cos(lat0 * Math.PI / 180) / mpp) - 0.25);
        z = Math.max(imagery.minzoom, Math.min(imagery.maxzoom, z));
        const x0 = Math.floor(lon2tx(lonW, z)), x1 = Math.floor(lon2tx(lonE, z));
        const y0 = Math.floor(lat2ty(latN, z)), y1 = Math.floor(lat2ty(latS, z));
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 500) return;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) drawTile(g, z, x, y);
        evictTiles();
    }

    // ---------- view ----------
    function fullView() {
        const b = map.bounds;
        const s = Math.min(W / (b.maxx - b.minx), H / (b.maxy - b.miny)) * 1.0;
        return { cx: (b.minx + b.maxx) / 2, cy: (b.miny + b.maxy) / 2, s };
    }
    function boxView(minx, miny, maxx, maxy, pad) {
        pad = pad || 1.15;
        const w = Math.max(maxx - minx, 400) * pad, h = Math.max(maxy - miny, 400) * pad;
        const full = fullView();
        const s = Math.max(full.s, Math.min(W / w, H / h));
        return { cx: (minx + maxx) / 2, cy: (miny + maxy) / 2, s };
    }
    function setView(v) { view = { ...v }; anim = null; baseKey = ''; }
    function animateView(to, ms) {
        anim = { from: { ...view }, to: { ...to }, t0: now(), ms: ms || 900 };
    }
    function stepAnim(t) {
        if (!anim) return;
        let k = Math.min(1, (t - anim.t0) / anim.ms);
        k = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        // zoom in scale space so it feels even
        const ls = Math.log(anim.from.s) + (Math.log(anim.to.s) - Math.log(anim.from.s)) * k;
        view = {
            cx: anim.from.cx + (anim.to.cx - anim.from.cx) * k,
            cy: anim.from.cy + (anim.to.cy - anim.from.cy) * k,
            s: Math.exp(ls)
        };
        if (k >= 1) anim = null;
    }
    const w2s = (x, y) => [W / 2 + (x - view.cx) * view.s, H / 2 - (y - view.cy) * view.s];
    const screen2world = (sx, sy) => [view.cx + (sx - W / 2) / view.s, view.cy - (sy - H / 2) / view.s];
    function viewBox() {
        const hw = W / 2 / view.s, hh = H / 2 / view.s;
        return { minx: view.cx - hw, maxx: view.cx + hw, miny: view.cy - hh, maxy: view.cy + hh };
    }

    // ---------- drawing ----------
    function drawBase() {
        const photos = photosOn();
        const key = `${W}x${H}:${view.cx.toFixed(1)},${view.cy.toFixed(1)},${view.s.toFixed(6)}:${S('geo.show_community_names')}:${loc ? loc.id : ''}:${photos}:${S('geo.photo_roads')}`;
        if (key === baseKey) return;
        baseKey = key;
        const g = baseCtx;
        g.setTransform(DPR, 0, 0, DPR, 0, 0);
        g.fillStyle = C.bg;
        g.fillRect(0, 0, W, H);
        if (!map) return;
        const vb = viewBox();
        const vis = l => !(l.maxx < vb.minx || l.minx > vb.maxx || l.maxy < vb.miny || l.miny > vb.maxy);

        // land = the map area
        const b = map.bounds;
        const [lx0, ly0] = w2s(b.minx, b.maxy), [lx1, ly1] = w2s(b.maxx, b.miny);
        g.fillStyle = C.land;
        g.fillRect(lx0, ly0, lx1 - lx0, ly1 - ly0);

        // water areas
        g.fillStyle = C.water;
        g.beginPath();
        map.water.forEach(poly => {
            if (!poly.some(vis)) return;
            poly.forEach(ring => tracePath(g, ring.pts, true));
        });
        g.fill('evenodd');

        // rivers / canal centre lines
        g.strokeStyle = C.river;
        g.lineCap = 'round'; g.lineJoin = 'round';
        g.lineWidth = Math.max(1.5, 45 * view.s);
        g.beginPath();
        map.rivers.forEach(r => { if (vis(r)) tracePath(g, r.pts, false); });
        g.stroke();

        // aerial photos on top of the drawn land and water (which still shows where there are no photos)
        const roadsOver = !photos || S('geo.photo_roads') !== false;
        if (photos) {
            drawPhotos(g);
            g.globalAlpha = 0.5;
        }

        // roads, minor first
        const zoomed = view.s > fullView().s * 1.8;
        const widths = { tertiary: 0.8, secondary: 1.1, primary: 1.7, trunk: 2.4, motorway: 3 };
        if (roadsOver) ['tertiary', 'secondary', 'primary', 'trunk', 'motorway'].forEach(cls => {
            if (cls === 'tertiary' && view.s < fullView().s * 1.6) return;
            if (photos && view.s > 0.6 && cls !== 'motorway' && cls !== 'trunk') return;   // close up the photo shows the streets
            const lines = map.roads[cls] || [];
            g.strokeStyle = C[cls];
            g.lineWidth = widths[cls] * (zoomed ? 1.5 : 1);
            g.beginPath();
            for (const l of lines) if (vis(l)) tracePath(g, l.pts, false);
            g.stroke();
        });

        // O-Train
        g.strokeStyle = C.rail;
        g.lineWidth = zoomed ? 2.5 : 1.8;
        g.setLineDash([6, 4]);
        g.beginPath();
        if (roadsOver) map.rail.forEach(l => { if (vis(l)) tracePath(g, l.pts, false); });
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 1;

        // highway number shields
        g.font = '600 11px Outfit, "Segoe UI", sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        const drawn = [];
        if (roadsOver) map.shields.forEach(sh => {
            const [sx, sy] = w2s(sh.x, sh.y);
            if (sx < -20 || sy < -20 || sx > W + 20 || sy > H + 20) return;
            // one shield per number in any 260 px stretch
            if (drawn.some(d => d.t === sh.t && Math.hypot(d.x - sx, d.y - sy) < 260)) return;
            drawn.push({ t: sh.t, x: sx, y: sy });
            const tw = g.measureText(sh.t).width + 10;
            g.fillStyle = '#1a1a2e';
            g.strokeStyle = C.motorway;
            g.lineWidth = 1.2;
            roundRect(g, sx - tw / 2, sy - 8, tw, 16, 4);
            g.fill(); g.stroke();
            g.fillStyle = '#f5d48a';
            g.fillText(sh.t, sx, sy + 0.5);
        });

        // community names (never street names)
        if (S('geo.show_community_names')) {
            const showMinor = view.s > fullView().s * 2.2;
            const giveaway = giveawayWords();
            map.places.forEach(p => {
                if (p.r !== 1 && !showMinor) return;
                // a label that shares a word with the answer (e.g. "Civic Hospital", "Billings Bridge") would give it away
                if (giveaway.length && words(p.n).some(w => giveaway.includes(w))) return;
                const [sx, sy] = w2s(p.x, p.y);
                if (sx < -60 || sy < -20 || sx > W + 60 || sy > H + 20) return;
                g.font = p.r === 1 ? '600 13px Outfit, "Segoe UI", sans-serif' : '500 11px Outfit, "Segoe UI", sans-serif';
                if (photos) {
                    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.75)'; g.lineJoin = 'round';
                    g.strokeText(p.n.toUpperCase(), sx, sy);
                    g.fillStyle = p.r === 1 ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.75)';
                } else g.fillStyle = p.r === 1 ? C.label : C.label2;
                g.fillText(p.n.toUpperCase(), sx, sy);
            });
        }
    }

    const STOP = new Set(['the', 'and', 'of', 'de', 'du', 'la', 'le', 'des', 'st', 'saint', 'ottawa', 'street', 'road',
        'avenue', 'drive', 'boulevard', 'park', 'centre', 'center', 'north', 'south', 'east', 'west', 'campus', 'hospital']);
    function words(text) {
        return String(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !STOP.has(w));
    }
    function giveawayWords() {
        if (!loc || ['lobby', 'end', 'name'].includes(state)) return [];
        return words(loc.name + ' ' + (loc.address || ''));
    }

    function tracePath(g, pts, close) {
        const s = view.s, ox = W / 2 - view.cx * s, oy = H / 2 + view.cy * s;
        g.moveTo(ox + pts[0] * s, oy - pts[1] * s);
        for (let i = 2; i < pts.length; i += 2) g.lineTo(ox + pts[i] * s, oy - pts[i + 1] * s);
        if (close) g.closePath();
    }

    function roundRect(g, x, y, w, h, r) {
        g.beginPath();
        g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
        g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    }

    function drawFrame(t) {
        drawBase();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(base, 0, 0);
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        if (!map) return;

        // zoom / steal: show where the earlier guesses were (faint)
        if ((state === 'zoom' || state === 'steal') && loc) {
            players.forEach(p => { if (p.guess) drawDot(p.guess.x, p.guess.y, p.color, 0.35, 6); });
        }

        if (state === 'reveal' && reveal) drawReveal(t);

        // crosshairs
        if (['map', 'zoom', 'steal'].includes(state)) {
            players.forEach(p => {
                if (!stageSlots.includes(p.slot)) return;
                if (inputKind === 'mouse' && !p.locked && p.slot === 1 && !p.mouseSeen) return;
                drawReticle(p, t);
            });
        }
        if (state === 'countdown') {
            const n = 3 - Math.floor((t - countdownAt) / 700);
            ctx.fillStyle = 'rgba(15,15,26,0.55)'; ctx.fillRect(0, 0, W, H);
            ctx.font = '700 140px Outfit, "Segoe UI", sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillStyle = '#fff';
            ctx.fillText(n > 0 ? String(n) : 'GO', W / 2, H / 2);
        }
    }

    function drawDot(x, y, color, alpha, r) {
        const [sx, sy] = w2s(x, y);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
    }

    function drawReticle(p, t) {
        const [sx, sy] = w2s(p.x, p.y);
        const col = p.color;
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        if (p.locked) {
            const pulse = 1 + 0.15 * Math.sin(t / 120);
            ctx.beginPath(); ctx.arc(sx, sy, 9 * pulse, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.arc(sx, sy, 9 * pulse, 0, Math.PI * 2); ctx.stroke();
        } else {
            ctx.beginPath(); ctx.arc(sx, sy, 16, 0, Math.PI * 2); ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(sx - 26, sy); ctx.lineTo(sx - 7, sy);
            ctx.moveTo(sx + 7, sy); ctx.lineTo(sx + 26, sy);
            ctx.moveTo(sx, sy - 26); ctx.lineTo(sx, sy - 7);
            ctx.moveTo(sx, sy + 7); ctx.lineTo(sx, sy + 26);
            ctx.stroke();
            ctx.beginPath(); ctx.arc(sx, sy, 2.5, 0, Math.PI * 2); ctx.fill();
        }
        if (players.length > 1 || inputKind !== 'mouse') {
            ctx.font = '700 13px Outfit, "Segoe UI", sans-serif';
            ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
            ctx.fillStyle = col;
            ctx.fillText('P' + p.slot, sx + 14, sy - 12);
        }
    }

    function drawReveal(t) {
        const [tx, ty] = w2s(locXY[0], locXY[1]);
        const hitR = hitRadius() * view.s, nearR = S('geo.near_radius_m') * view.s;
        // rings
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = 'rgba(245,158,11,0.55)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(tx, ty, nearR, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(34,197,94,0.18)'; ctx.strokeStyle = 'rgba(34,197,94,0.8)';
        ctx.beginPath(); ctx.arc(tx, ty, Math.max(hitR, 6), 0, Math.PI * 2); ctx.fill(); ctx.stroke();

        // guess lines + dots
        reveal.guesses.forEach(gs => {
            const [gx, gy] = w2s(gs.x, gs.y);
            ctx.strokeStyle = gs.color; ctx.lineWidth = 2; ctx.globalAlpha = 0.85;
            ctx.setLineDash([4, 4]);
            ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(tx, ty); ctx.stroke();
            ctx.setLineDash([]); ctx.globalAlpha = 1;
            ctx.fillStyle = gs.color;
            ctx.beginPath(); ctx.arc(gx, gy, 7, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
            ctx.font = '700 13px Outfit, "Segoe UI", sans-serif';
            ctx.textAlign = 'center'; ctx.textBaseline = 'top';
            const lw = ctx.measureText(gs.label).width + 12;
            // beside the dot, on the side away from the pin
            const side = gx >= tx ? 1 : -1;
            if (Math.hypot(gx - tx, gy - ty) < 80) {
                // right on top of the pin: list it under the pin instead (one row per player)
                label(gs.label, tx, ty + 12 + gs.row * 24, gs.color);
            } else {
                label(gs.label, gx + side * (lw / 2 + 12), gy - 9, gs.color);
            }
        });

        // target pin (drops in)
        const k = Math.min(1, (t - revealAt) / 400);
        const py = ty - 34 * (1 - k);
        ctx.globalAlpha = k;
        ctx.fillStyle = C.target;
        ctx.beginPath();
        ctx.moveTo(tx, py);
        ctx.bezierCurveTo(tx - 14, py - 16, tx - 12, py - 34, tx, py - 34);
        ctx.bezierCurveTo(tx + 12, py - 34, tx + 14, py - 16, tx, py);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(tx, py - 23, 5, 0, Math.PI * 2); ctx.fill();
        ctx.font = '700 15px Outfit, "Segoe UI", sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        label(loc.name, tx, py - 40, C.target);
        ctx.globalAlpha = 1;
    }

    function label(text, x, y, color) {
        const w = ctx.measureText(text).width + 12;
        const h = 20;
        const top = ctx.textBaseline === 'bottom' ? y - h + 2 : y - 2;
        ctx.fillStyle = 'rgba(15,15,26,0.85)';
        roundRect(ctx, x - w / 2, top, w, h, 6);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.fillText(text, x, y + (ctx.textBaseline === 'bottom' ? 0 : 1));
    }

    // ---------- main loop ----------
    function loop(t) {
        raf = requestAnimationFrame(loop);
        const dt = Math.min(0.05, (t - lastT) / 1000);
        lastT = t;
        stepAnim(t);
        if (state === 'countdown') {
            // 3-2-1 beeps, matching the numbers drawn on the map
            const n = 3 - Math.floor((t - countdownAt) / 700);
            if (n !== lastCountBeep && n >= 1 && n <= 3) { lastCountBeep = n; if (typeof Sfx !== 'undefined') Sfx.play('count'); }
        }
        if (state === 'countdown' && t - countdownAt > 2100) startMapStage();
        if (['map', 'zoom', 'steal'].includes(state)) {
            movePlayers(dt);
            if (t >= deadline) endStage();
        }
        if (state === 'reveal' && t - revealAt > REVEAL_AUTO_MS) nextRound();
        if (state === 'explore' && (explore.ax || explore.ay)) {
            const len = Math.hypot(explore.ax, explore.ay) || 1;
            const pxs = 650 * Math.min(1, len);
            const from = anim ? anim.to : view;
            const v = { cx: from.cx + explore.ax / len * pxs * dt / view.s, cy: from.cy - explore.ay / len * pxs * dt / view.s, s: from.s };
            if (anim) { anim.to = v; } else setView(v);
            clampExplore();
        }
        drawFrame(t);
        updateHud(t);
    }

    function movePlayers(dt) {
        const speedPct = (S('geo.reticle_speed_percent') || 100) / 100;
        const vb = viewBox();
        players.forEach(p => {
            if (p.locked || !stageSlots.includes(p.slot)) return;
            if (p.ax || p.ay) {
                p.holdT += dt;
                // pixels per second: starts slow for fine aim, speeds up while held
                const pxs = Math.min(900, 70 + 520 * Math.pow(p.holdT, 1.4)) * speedPct;
                const len = Math.hypot(p.ax, p.ay) || 1;
                p.x += (p.ax / len) * pxs * dt / view.s;
                p.y -= (p.ay / len) * pxs * dt / view.s;
                p.x = Math.max(vb.minx, Math.min(vb.maxx, p.x));
                p.y = Math.max(vb.miny, Math.min(vb.maxy, p.y));
            } else {
                p.holdT = 0;
            }
        });
    }

    // ---------- game flow ----------
    function isGuessing(p) {
        return ['map', 'zoom', 'steal'].includes(state) && stageSlots.includes(p.slot);
    }

    function newSessionId() {
        return 'geo-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }

    async function startGame(nPlayers) {
        endPick = 0;
        if (!map) { msg = mapError || 'Loading the map…'; renderPanel(); return; }
        mode = nPlayers;
        msg = 'Getting locations…';
        renderPanel();
        let data;
        try {
            const res = await fetch('/api/geogame/deal?rounds=' + encodeURIComponent(S('geo.rounds') || 5));
            data = await res.json();
        } catch (e) { data = { success: false, error: 'The kiosk didn\'t answer.' }; }
        if (!open) return;
        if (!data.success || !data.locations || !data.locations.length) {
            msg = data.error || 'No locations to play.';
            renderPanel();
            return;
        }
        deal = data.locations;
        dealList = data.list;
        round = 0;
        sessionId = newSessionId();
        players = [];
        for (let s = 1; s <= mode; s++) {
            players.push({ slot: s, color: PLAYER_COLORS[s], x: 0, y: 0, ax: 0, ay: 0, holdT: 0,
                           locked: false, lockAt: 0, guess: null, score: 0, hits: 0, dist: [], mouseSeen: false });
        }
        msg = null;
        if (typeof kioskEvent === 'function') kioskEvent('geo_start', 'geo', { players: mode, list: dealList, input: inputKind });
        startRound();
    }

    function startRound() {
        loc = deal[round];
        locXY = ll2xy(loc.lat, loc.lon);
        players.forEach(p => { p.guess = null; p.locked = false; });
        reveal = null;
        animateView(fullView(), 700);
        state = 'countdown';
        countdownAt = now();
        renderPanel();
    }

    function resetCrosshairs(slots, v) {
        const target = v || view;
        players.forEach(p => {
            if (!slots.includes(p.slot)) return;
            const spread = slots.length > 1 ? (p.slot === 1 ? -1 : 1) * 60 / target.s : 0;
            p.x = target.cx + spread; p.y = target.cy;
            p.ax = 0; p.ay = 0; p.holdT = 0; p.locked = false; p.lockAt = 0;
            p.mouseSeen = inputKind !== 'mouse';
        });
    }

    function startMapStage() {
        lastCountBeep = 0;
        if (typeof Sfx !== 'undefined') Sfx.play('go');
        state = 'map';
        stageSlots = players.map(p => p.slot);
        setView(fullView());
        resetCrosshairs(stageSlots);
        stageStart = now();
        deadline = stageStart + S('geo.guess_seconds') * 1000;
        banner(null);
        renderPanel();
    }

    function lockIn(p) {
        if (p.locked || !isGuessing(p)) return;
        p.locked = true;
        p.lockAt = now();
        if (state === 'map') p.guess = { x: p.x, y: p.y, t: p.lockAt - stageStart };
        try { if (typeof playSound === 'function') playSound('lock'); } catch (e) { }
        const waiting = players.filter(q => stageSlots.includes(q.slot) && !q.locked);
        if (!waiting.length) { endStage(); return; }
        // 2 players: once someone locks in, the other has only a few seconds left
        const extra = S('geo.after_first_seconds');
        if (state === 'map' && extra > 0) deadline = Math.min(deadline, now() + extra * 1000);
    }

    function hitRadius() {
        return (loc && loc.radius_m) || S('geo.hit_radius_m');
    }

    function distTo(x, y) {
        return Math.hypot(x - locXY[0], y - locXY[1]);
    }

    function logGuess(p, stage, gx, gy, points, timeMs) {
        const d = gx == null ? null : Math.round(distTo(gx, gy));
        const ll = gx == null ? [null, null] : xy2ll(gx, gy);
        if (d != null) p.dist.push(d);
        fetch('/api/geogame/guess', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                session_id: sessionId, location_id: loc.id, location_name: loc.name, list: dealList,
                player_count: mode, player_slot: p.slot, stage,
                guess_lat: ll[0], guess_lon: ll[1], distance_m: d, time_ms: Math.round(timeMs || 0), points
            })
        }).catch(() => { });
    }

    function endStage() {
        if (state === 'map') resolveMap();
        else if (state === 'zoom') resolveZoom();
        else if (state === 'steal') resolveSteal();
    }

    function resolveMap() {
        const hitR = hitRadius(), nearR = S('geo.near_radius_m');
        const results = players.map(p => {
            const d = p.guess ? distTo(p.guess.x, p.guess.y) : null;
            return { p, d, hit: d != null && d <= hitR, near: d != null && d <= nearR };
        });
        const hits = results.filter(r => r.hit).sort((a, b) => a.p.lockAt - b.p.lockAt);
        const award = {};
        hits.forEach((r, i) => {
            let pts = loc.points;
            if (mode === 2 && i === 0) pts += Math.round(loc.points * S('geo.speed_bonus_percent') / 100);
            award[r.p.slot] = pts;
            r.p.score += pts;
            r.p.hits++;
        });
        results.forEach(r => logGuess(r.p, 'map', r.p.guess ? r.p.guess.x : null, r.p.guess ? r.p.guess.y : null,
                                       award[r.p.slot] || 0, r.p.guess ? r.p.guess.t : null));

        if (hits.length) {
            const lines = hits.map((r, i) => `${mode === 1 ? 'Points' : 'P' + r.p.slot}${mode === 2 && i === 0 && hits.length > 1 ? ' (first in <span class="bi-fri">/ premier</span>)' : ''} : <b>+${award[r.p.slot]}</b>`);
            if (typeof Sfx !== 'undefined') Sfx.play('right');
            return showReveal(bi('Direct hit!', 'En plein dans le mille!'), lines, 'good');
        }
        const near = results.filter(r => r.near).sort((a, b) => a.d - b.d);
        if (!near.length) {
            const lines = results.map(r => r.d == null ? noLockLine(r.p) : awayLine(r.p, r.d));
            if (typeof Sfx !== 'undefined') Sfx.play('miss');
            return showReveal(bi('Not close enough', 'Pas assez proche'), lines, 'bad');
        }
        if (typeof Sfx !== 'undefined') Sfx.play('near');
        startZoom(near[0].p);
    }

    function startZoom(p) {
        // Zoomed window: always contains the target, placed at random around it so it
        // doesn't give the answer away
        const nearR = S('geo.near_radius_m');
        const hh = Math.max(1500, nearR * 1.1);
        const aspect = W / H;
        const hw = hh * aspect;
        const cx = locXY[0] + (Math.random() * 2 - 1) * hw * 0.45;
        const cy = locXY[1] + (Math.random() * 2 - 1) * hh * 0.45;
        const v = { cx, cy, s: H / (hh * 2) };
        zoomCenter = v;
        animateView(v, 1000);
        state = 'zoom';
        stageSlots = [p.slot];
        resetCrosshairs(stageSlots, v);
        stageStart = now() + 1000;
        deadline = stageStart + S('geo.zoom_seconds') * 1000;
        const zd = fmtDist(distTo(p.guess.x, p.guess.y));
        const zp = Math.round(loc.points * S('geo.zoom_points_percent') / 100);
        banner(bi(`${was(p)} ${zd} away. Second chance for <b>${zp}</b> points`,
                  `${wasFr(p)} à ${zd}. Deuxième chance pour <b>${zp}</b> points`), p.color);
        renderPanel();
    }

    function resolveZoom() {
        const p = players.find(q => q.slot === stageSlots[0]);
        const d = p.locked ? distTo(p.x, p.y) : null;
        const hit = d != null && d <= hitRadius();
        const pts = hit ? Math.round(loc.points * S('geo.zoom_points_percent') / 100) : 0;
        if (hit) { p.score += pts; p.hits++; }
        logGuess(p, 'zoom', p.locked ? p.x : null, p.locked ? p.y : null, pts, p.locked ? p.lockAt - stageStart : null);
        p.zoomGuess = p.locked ? { x: p.x, y: p.y } : null;
        if (hit) if (typeof Sfx !== 'undefined') Sfx.play('right');
        if (hit) return showReveal(bi('Got it on the second try', 'Trouvé au deuxième essai'), [`${whoBi(p)} : <b>+${pts}</b>`], 'good');

        const other = players.find(q => q.slot !== p.slot);
        if (mode === 2 && other) { if (typeof Sfx !== 'undefined') Sfx.play('steal'); return startSteal(other, p, d); }
        if (typeof Sfx !== 'undefined') Sfx.play('miss');
        return showReveal(bi('Missed', 'Raté'), [d == null ? noLockLine(p) : awayLine(p, d)], 'bad');
    }

    function startSteal(other, missed, d) {
        state = 'steal';
        stageSlots = [other.slot];
        resetCrosshairs(stageSlots, zoomCenter || view);
        stageStart = now();
        deadline = stageStart + S('geo.zoom_seconds') * 1000;
        const sp = Math.round(loc.points * S('geo.steal_points_percent') / 100);
        banner(bi(`${who(missed)} missed${d != null ? ' by ' + fmtDist(d) : ''}. ${who(other)} can steal for <b>${sp}</b> points`,
                  `${who(missed)} a raté${d != null ? ' de ' + fmtDist(d) : ''}. ${who(other)} peut voler <b>${sp}</b> points`), other.color);
        renderPanel();
    }

    function resolveSteal() {
        const p = players.find(q => q.slot === stageSlots[0]);
        const d = p.locked ? distTo(p.x, p.y) : null;
        const hit = d != null && d <= hitRadius();
        const pts = hit ? Math.round(loc.points * S('geo.steal_points_percent') / 100) : 0;
        if (hit) { p.score += pts; p.hits++; }
        logGuess(p, 'steal', p.locked ? p.x : null, p.locked ? p.y : null, pts, p.locked ? p.lockAt - stageStart : null);
        p.zoomGuess = p.locked ? { x: p.x, y: p.y } : null;
        if (typeof Sfx !== 'undefined') Sfx.play(hit ? 'right' : 'miss');
        if (hit) return showReveal(bi('Stolen!', 'Volé!'), [`${whoBi(p)} : <b>+${pts}</b>`], 'good');
        return showReveal(bi('Nobody found it', 'Personne ne l\'a trouvé'), [d == null ? noLockLine(p) : awayLine(p, d)], 'bad');
    }

    function showReveal(title, lines, tone) {
        state = 'reveal';
        stageSlots = [];
        banner(null);
        // Every guess made this round (the zoom/steal ones replace the first ones)
        const guesses = [];
        players.forEach(p => {
            const g = p.zoomGuess || p.guess;
            if (g) guesses.push({ row: guesses.length, x: g.x, y: g.y, color: p.color, label: `P${p.slot} · ${fmtDist(distTo(g.x, g.y))}` });
            p.zoomGuess = null;
        });
        reveal = { title, lines, tone, guesses };
        revealAt = now();
        // Frame the target and the guesses
        let minx = locXY[0], maxx = locXY[0], miny = locXY[1], maxy = locXY[1];
        guesses.forEach(g => { minx = Math.min(minx, g.x); maxx = Math.max(maxx, g.x); miny = Math.min(miny, g.y); maxy = Math.max(maxy, g.y); });
        const r = Math.max(1500, S('geo.near_radius_m') * 0.5);
        animateView(boxView(Math.min(minx, locXY[0] - r), Math.min(miny, locXY[1] - r),
                            Math.max(maxx, locXY[0] + r), Math.max(maxy, locXY[1] + r), 1.3), 1000);
        renderPanel();
    }

    function nextRound() {
        if (state !== 'reveal') return;
        round++;
        if (round >= deal.length) return endGame();
        startRound();
    }

    async function endGame() {
        if (typeof Sfx !== 'undefined') Sfx.play('fanfare');
        state = 'end';
        stageSlots = [];
        if (typeof kioskEvent === 'function') {
            const sc = players.map(p => p.score);
            kioskEvent('geo_end', 'geo', {
                players: mode, scores: sc, hits: players.map(p => p.hits), rounds: deal.length, list: dealList,
                winner: mode === 2 ? (sc[0] > sc[1] ? 1 : sc[1] > sc[0] ? 2 : 0) : null,
            });
        }
        animateView(fullView(), 900);
        nameScore = 0;
        if (mode === 1 && players[0].score > 0) {
            try {
                const res = await fetch('/api/geogame/leaderboard/check', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ score: players[0].score })
                });
                const d = await res.json();
                if (d.is_top_score) nameScore = players[0].score;
            } catch (e) { }
        }
        if (typeof socket !== 'undefined' && socket.connected) socket.emit('end_session');
        await loadLeaderboard();
        if (!open) return;
        if (nameScore) { state = 'name'; nameText = ''; nameFocus = 0; }
        renderPanel();
    }

    async function submitName() {
        const name = nameText.trim();
        if (!name) return;
        const p = players[0];
        const avg = p.dist.length ? Math.round(p.dist.reduce((a, b) => a + b, 0) / p.dist.length) : null;
        try {
            const res = await fetch('/api/geogame/leaderboard', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, score: p.score, rounds: deal.length, session_id: sessionId,
                                       stats: { hits: p.hits, avg_distance_m: avg, list: dealList } })
            });
            const d = await res.json();
            if (d.scores) leaderboard = d.scores;
        } catch (e) { }
        nameScore = 0;
        state = 'end';
        renderPanel();
    }

    async function loadLeaderboard() {
        try {
            const res = await fetch('/api/geogame/leaderboard');
            const d = await res.json();
            leaderboard = d.scores || [];
        } catch (e) { leaderboard = []; }
    }

    // ---------- explore: look around the map freely ----------
    const EXPLORE_MAX_S = 4;                 // most zoomed in: 4 screen px per metre
    function startExplore() {
        if (!map) { msg = mapError || 'Loading the map…'; renderPanel(); return; }
        if (typeof kioskEvent === 'function') kioskEvent('geo_explore', 'geo');
        state = 'explore';
        players = [];
        explore = { ax: 0, ay: 0, drag: null };
        msg = null;
        banner(null);
        renderPanel();
    }
    function clampExplore() {
        const b = map.bounds;
        const fix = v => { v.cx = Math.max(b.minx, Math.min(b.maxx, v.cx)); v.cy = Math.max(b.miny, Math.min(b.maxy, v.cy)); };
        fix(view);
        if (anim) fix(anim.to);
        baseKey = '';
    }
    function exploreZoom(factor, sx, sy) {
        const from = anim ? anim.to : view;
        const s = Math.max(fullView().s, Math.min(EXPLORE_MAX_S, from.s * factor));
        if (sx == null) { sx = W / 2; sy = H / 2; }
        // keep the point under the mouse (or the centre) where it is
        const wx = from.cx + (sx - W / 2) / from.s, wy = from.cy - (sy - H / 2) / from.s;
        animateView({ cx: wx - (sx - W / 2) / s, cy: wy + (sy - H / 2) / s, s }, 220);
        clampExplore();
    }

    function backToLobby() {
        explore = { ax: 0, ay: 0, drag: null };
        state = 'lobby';
        players = [];
        padSlot = {};
        msg = null;
        reveal = null;
        if (typeof socket !== 'undefined' && socket.connected) socket.emit('start_binding');
        animateView(fullView(), 600);
        renderPanel();
    }

    // ---------- HUD and panels ----------
    const who = p => (mode === 1 ? 'You' : 'P' + p.slot);
    const was = p => (mode === 1 ? 'You were' : 'P' + p.slot + ' was');
    const wasFr = p => (mode === 1 ? 'Vous étiez' : 'P' + p.slot + ' était');
    const whoBi = p => (mode === 1 ? biInline('You', 'Vous') : 'P' + p.slot);
    const noLockLine = p => biInline(`${who(p)} didn't lock in`, mode === 1 ? 'aucune réponse' : `P${p.slot} : aucune réponse`);
    const awayLine = (p, d) => biInline(`${was(p)} ${fmtDist(d)} away`, `${wasFr(p)} à ${fmtDist(d)}`);
    // French for the fixed messages shown in the lobby (msg); errors stay English for staff
    const MSG_FR = {
        'Loading the map…': 'Chargement de la carte…',
        'Getting locations…': 'Chargement des lieux…',
        'No locations to play.': 'Aucun lieu à jouer.',
        'Two players need two controllers: each press A to join.': 'Il faut deux manettes : chaque joueur appuie sur A pour se joindre.',
    };
    const msgHtml = m => esc(m) + (MSG_FR[m] ? `<span class="bi-fr">${MSG_FR[m]}</span>` : '');
    function fmtDist(m) {
        if (m == null) return '—';
        return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
    }
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

    const CATEGORY_LABELS = {
        patient_destination: 'Patient destination · Destination des patients', paramedic_base: 'Paramedic base · Base paramédicale',
        landmark: 'Landmark · Point de repère', intersection: 'Intersection'
    };
    function kindLabel(l) {
        if (CATEGORY_LABELS[l.category]) return CATEGORY_LABELS[l.category];
        const c = (l.category || '').replace(/_/g, ' ');
        return c ? c.charAt(0).toUpperCase() + c.slice(1) : 'Place · Lieu';
    }

    function updateHud(t) {
        updateAttribution();
        const inGame = !['lobby', 'end', 'name'].includes(state) && loc;
        const p1 = overlay.querySelector('#geo-p1'), p2 = overlay.querySelector('#geo-p2');
        p1.classList.toggle('hidden', !players.length);
        p2.classList.toggle('hidden', players.length < 2);
        players.forEach(p => {
            const el = overlay.querySelector(`#geo-p${p.slot}-pts`);
            if (el && el.textContent !== String(p.score)) el.textContent = p.score;
            const chip = overlay.querySelector(`#geo-p${p.slot}`);
            chip.classList.toggle('locked', p.locked && isGuessing(p));
            chip.classList.toggle('active', stageSlots.includes(p.slot) && !p.locked);
        });
        const fill = overlay.querySelector('#geo-timer-fill');
        if (['map', 'zoom', 'steal'].includes(state)) {
            const total = deadline - stageStart;
            const left = Math.max(0, deadline - t);
            fill.style.width = (Math.min(1, left / Math.max(1, total)) * 100) + '%';
            fill.classList.toggle('low', left < 5000);
        } else {
            fill.style.width = '0%';
        }
        const prompt = overlay.querySelector('#geo-prompt');
        const key = inGame ? `${state}:${round}` : state;
        if (prompt.dataset.key !== key) {
            prompt.dataset.key = key;
            prompt.innerHTML = inGame
                ? `<span class="geo-round">${round + 1} / ${deal.length}</span>
                   <span class="geo-find">${loc.question ? 'Quiz' : 'Find · Trouvez'}</span>
                   <span class="geo-name ${loc.question ? 'geo-question' : ''}">${esc(loc.question || loc.name)}</span>
                   <span class="geo-kind">${esc(kindLabel(loc))}</span>
                   <span class="geo-worth">${loc.points} pts</span>`
                : state === 'explore' ? `<span class="geo-title">Explore <span class="bi-fri">/ Explorer</span></span><span class="geo-sub">Look around Ottawa <span class="bi-fri">/ Explorez Ottawa</span></span>`
                : `<span class="geo-title">GeoGame</span><span class="geo-sub">How well do you know Ottawa? <span class="bi-fri">/ Connaissez-vous bien Ottawa?</span></span>`;
        }
        const hint = overlay.querySelector('#geo-hint');
        const h = state === 'lobby' ? (inputKind === 'mouse' ? bi('Click a button to start · or press A on a controller', 'Cliquez sur un bouton pour commencer · ou appuyez sur A')
                : bi('D-pad to choose · A to start · Hold START for home', 'Croix : choisir · A : commencer · Maintenez START : accueil'))
            : ['map', 'zoom', 'steal'].includes(state) ? (inputKind === 'mouse' && mode === 1 ? bi('Move the mouse and click where it is', 'Déplacez la souris et cliquez sur le lieu')
                : bi('D-pad to aim (hold to go faster) · A to lock in · Hold START to quit', 'Croix : viser (maintenez pour aller plus vite) · A : valider · Maintenez START : quitter'))
            : state === 'reveal' ? bi('Press A (or click) for the next place', 'Appuyez sur A (ou cliquez) pour le lieu suivant')
            : state === 'end' ? bi('D-pad to choose · A to confirm · Hold START for home', 'Croix : choisir · A : confirmer · Maintenez START : accueil')
            : state === 'name' ? bi('D-pad to pick letters · A to type · START when done', 'Croix : choisir les lettres · A : écrire · START : terminer')
            : state === 'explore' ? (inputKind === 'mouse' ? bi('Drag to move · scroll to zoom · Done when finished', 'Glissez pour bouger · molette pour zoomer · Terminé pour finir')
                : bi('D-pad to move · A zoom in · B zoom out · START when done', 'Croix : bouger · A : zoom avant · B : zoom arrière · START : terminer')) : '';
        if (hint.dataset.h !== h) { hint.dataset.h = h; hint.innerHTML = h; }
    }

    function banner(html, color) {
        const el = overlay.querySelector('#geo-banner');
        if (!html) { el.classList.add('hidden'); return; }
        el.innerHTML = html;
        el.style.borderColor = color || C.near;
        el.classList.remove('hidden');
    }

    function leaderboardHtml(highlightScore) {
        if (!leaderboard.length) return `<div class="geo-lb-empty">${bi('No scores yet. Be the first!', 'Aucun pointage pour l\'instant. Soyez le premier!')}</div>`;
        return '<ol class="geo-lb">' + leaderboard.map(s =>
            `<li class="${highlightScore && s.score === highlightScore ? 'me' : ''}"><span>${esc(s.name)}</span><b>${s.score}</b></li>`).join('') + '</ol>';
    }

    function renderPanel() {
        if (!overlay) return;
        const panel = overlay.querySelector('#geo-panel');
        let html = '';
        if (state === 'lobby') {
            const loading = !map && !mapError;
            html = `<h2>GeoGame <span class="geo-beta">BETA</span></h2>
                <p class="geo-lead">A place in Ottawa appears at the top. Find it on the map as fast as you can.<br>
                <span class="geo-fr">Trouvez le lieu sur la carte d'Ottawa.</span></p>
                <div class="geo-modes">
                    <button class="geo-mode ${lobbyPick === 0 ? 'sel' : ''}" data-act="start" data-arg="1">
                        <b>1 Player</b><span>Mouse or controller</span><span class="geo-mode-fr">1 joueur · souris ou manette</span></button>
                    <button class="geo-mode ${lobbyPick === 1 ? 'sel' : ''}" data-act="start" data-arg="2">
                        <b>2 Players</b><span>Two controllers, guess at the same time</span><span class="geo-mode-fr">2 joueurs · deux manettes, en même temps</span></button>
                    <button class="geo-mode ${lobbyPick === 2 ? 'sel' : ''}" data-act="explore">
                        <b>Explore</b><span>Look around the map, no timer</span><span class="geo-mode-fr">Explorer · la carte, sans chrono</span></button>
                </div>
                ${lobbyPick === 1 ? `<div class="geo-join">${[1, 2].map(s => {
                    const ready = Object.values(padSlot).includes(s);
                    return `<span class="${ready ? 'ok' : ''}" style="--c:${PLAYER_COLORS[s]}">P${s} ${ready ? 'ready · prêt' : '· press A · appuyez sur A'}</span>`;
                }).join('')}</div>` : ''}
                ${typeof ControllerGuide !== 'undefined' ? `<div class="geo-guide">${ControllerGuide.panel({
                    compact: true,
                    rows: [
                        { key: 'dpad', text: 'to aim at the place', fr: 'Croix : viser le lieu' },
                        { key: 'A', text: 'to lock in your guess', fr: 'A (bouton de droite) : valider' },
                        { key: 'start', label: 'Hold <b>START</b>', text: 'to quit to home', fr: 'Maintenez START : accueil' },
                    ],
                })}</div>` : ''}
                <ul class="geo-rules">
                    <li><b>Direct hit</b> (within ${fmtDist(S('geo.hit_radius_m'))}): full points<span class="bi-fr">En plein dans le mille (moins de ${fmtDist(S('geo.hit_radius_m'))}) : tous les points</span></li>
                    <li><b>Close</b> (within ${fmtDist(S('geo.near_radius_m'))}): a zoomed-in second chance<span class="bi-fr">Proche (moins de ${fmtDist(S('geo.near_radius_m'))}) : deuxième chance avec zoom</span></li>
                    <li>2 players: first direct hit gets a speed bonus; a missed second chance can be stolen<span class="bi-fr">À 2 joueurs : le premier dans le mille gagne un bonus de vitesse; une deuxième chance ratée peut être volée</span></li>
                </ul>
                ${msg || mapError || loading ? `<p class="geo-msg">${msgHtml(msg || mapError || 'Loading the map…')}</p>` : ''}
                <div class="geo-side-lb"><h3>${bi('Top scores (1 player)', 'Meilleurs pointages (1 joueur)')}</h3>${leaderboardHtml()}</div>
                <button class="geo-link ${lobbyPick === 3 ? 'sel' : ''}" data-act="home">Back to home <span class="bi-fri">/ Retour à l'accueil</span></button>`;
        } else if (state === 'explore') {
            html = `<div class="geo-explore-bar">
                <button class="geo-btn geo-btn-2" data-act="zoomout">−</button>
                <button class="geo-btn geo-btn-2" data-act="zoomin">+</button>
                <button class="geo-btn" data-act="lobby">Done <span class="bi-fri">/ Terminé</span></button></div>`;
        } else if (state === 'reveal' && reveal) {
            html = `<div class="geo-reveal ${reveal.tone}">
                <h3>${reveal.title}</h3>
                ${reveal.lines.map(l => `<div>${l}</div>`).join('')}
                <div class="geo-answer"><b>${esc(loc.name)}</b>${loc.address ? ' · ' + esc(loc.address) : ''}</div>
                ${loc.hint ? `<div class="geo-hinttext">${esc(loc.hint)}</div>` : ''}
                <button class="geo-btn" data-act="next">${round + 1 >= deal.length ? biInline('Results', 'Résultats') : biInline('Next place', 'Lieu suivant')} ▶</button>
            </div>`;
        } else if (state === 'end') {
            const best = Math.max(...players.map(p => p.score));
            const winners = players.filter(p => p.score === best);
            const title = mode === 1 ? bi(`You scored ${players[0].score}`, `Votre pointage : ${players[0].score}`)
                : winners.length > 1 ? bi(`It's a tie at ${best}!`, `Égalité à ${best}!`) : bi(`Player ${winners[0].slot} wins!`, `Le joueur ${winners[0].slot} gagne!`);
            html = `<h2>${title}</h2>
                <div class="geo-final">${players.map(p => `
                    <div class="geo-final-p" style="--c:${p.color}">
                        <span class="geo-badge">P${p.slot}</span><b>${p.score}</b>
                        <span>${p.hits} of ${deal.length} found${p.dist.length ? ' · typical miss ' + fmtDist(median(p.dist)) : ''}<span class="bi-fr">${p.hits} sur ${deal.length} trouvés${p.dist.length ? ' · écart typique ' + fmtDist(median(p.dist)) : ''}</span></span>
                    </div>`).join('')}</div>
                <div class="geo-side-lb"><h3>${bi('Top scores (1 player)', 'Meilleurs pointages (1 joueur)')}</h3>${leaderboardHtml(mode === 1 ? players[0].score : 0)}</div>
                <div class="geo-actions">
                    <button class="geo-btn ${endPick === 0 ? 'sel' : 'geo-btn-2'}" data-act="again">Play again <span class="bi-fri">/ Rejouer</span></button>
                    <button class="geo-btn ${endPick === 1 ? 'sel' : 'geo-btn-2'}" data-act="home">Home <span class="bi-fri">/ Accueil</span></button>
                </div>`;
        } else if (state === 'name') {
            html = `<h2>${bi(`Top score: ${nameScore}!`, `Meilleur pointage : ${nameScore}!`)}</h2>
                <p class="geo-lead">${bi('Enter your name for the leaderboard', 'Entrez votre nom pour le classement')}</p>
                <div class="geo-name-field">${esc(nameText) || '<span class="geo-ph">NAME · NOM</span>'}</div>
                <div class="geo-keys">${LETTERS.map((k, i) =>
                    `<button class="geo-key ${i === nameFocus ? 'focus' : ''} ${k.length > 1 ? 'wide' : ''}" data-act="key" data-arg="${k}">${k === 'DEL' ? '⌫' : k}</button>`).join('')}</div>
                <button class="geo-link" data-act="skipname">No thank you <span class="bi-fri">/ Non merci</span></button>`;
        }
        panel.innerHTML = html;
        panel.className = 'geo-panel' + (html ? '' : ' hidden') + (state === 'reveal' ? ' geo-panel-reveal' : '') +
            (state === 'explore' ? ' geo-panel-explore' : '');
    }

    function median(a) {
        const s = [...a].sort((x, y) => x - y);
        return s[Math.floor(s.length / 2)];
    }

    function panelAction(act, arg, source) {
        if (act === 'start') {
            const n = Number(arg);
            lobbyPick = n - 1;
            if (n === 1) {
                if (source === 'mouse') inputKind = 'mouse';
                startGame(1);
            } else {
                if (source === 'mouse') { inputKind = 'gamepad'; msg = 'Two players need two controllers: each press A to join.'; }
                renderPanel();
                maybeStartTwo();
            }
        } else if (act === 'explore') {
            lobbyPick = 2;
            if (source === 'mouse') inputKind = 'mouse';
            startExplore();
        } else if (act === 'zoomin') exploreZoom(2);
        else if (act === 'zoomout') exploreZoom(0.5);
        else if (act === 'lobby') backToLobby();
        else if (act === 'home') {
            if (typeof goHome === 'function') goHome(); else closeGeoGame();
        } else if (act === 'next') nextRound();
        else if (act === 'again') backToLobby();
        else if (act === 'key') typeKey(arg);
        else if (act === 'skipname') { nameScore = 0; state = 'end'; renderPanel(); }
    }

    function maybeStartTwo() {
        if (state === 'lobby' && lobbyPick === 1 && Object.keys(padSlot).length >= 2) {
            inputKind = 'gamepad';
            startGame(2);
        }
    }

    function typeKey(k) {
        if (typeof Sfx !== 'undefined') Sfx.play('key');
        if (k === 'DEL') nameText = nameText.slice(0, -1);
        else if (k === 'OK') { submitName(); return; }
        else if (nameText.length < 10) nameText += k;
        renderPanel();
    }

    // ---------- controller input (konami.js hands everything to us while open) ----------
    function slotFor(player) {
        if (player == null) return null;
        return padSlot[player] || null;
    }

    function blocked(data) {
        if (!open) return true;
        if (typeof settingsIsOpen === 'function' && settingsIsOpen()) return true;
        if (data && data.combo) return true;
        return false;
    }

    function onAxes(d) {
        if (blocked(d)) return;
        if (state === 'explore') { explore.ax = d.x || 0; explore.ay = d.y || 0; return; }
        const slot = slotFor(d.player);
        const p = players.find(q => q.slot === slot);
        if (!p) return;
        p.ax = d.x || 0; p.ay = d.y || 0;
        if (!p.ax && !p.ay) p.holdT = 0;
    }

    // Lobby: left/right across the three cards, down to "Back to home", up to return to the cards
    function lobbyMove(direction) {
        if (lobbyPick === 3) {
            if (direction === 'up') lobbyPick = lobbyPickAbove;
        } else if (direction === 'left' || direction === 'right') {
            lobbyPick = Math.max(0, Math.min(2, lobbyPick + (direction === 'left' ? -1 : 1)));
        } else if (direction === 'down') {
            lobbyPickAbove = lobbyPick;
            lobbyPick = 3;
        }
        renderPanel();
    }

    function onDpad(d) {
        if (blocked(d)) return;
        if (state === 'lobby') {
            lobbyMove(d.direction);
        } else if (state === 'end') {
            if (d.direction === 'left' || d.direction === 'up') endPick = 0;
            if (d.direction === 'right' || d.direction === 'down') endPick = 1;
            renderPanel();
        } else if (state === 'name') {
            const cols = 7;
            if (d.direction === 'left') nameFocus = Math.max(0, nameFocus - 1);
            if (d.direction === 'right') nameFocus = Math.min(LETTERS.length - 1, nameFocus + 1);
            if (d.direction === 'up') nameFocus = Math.max(0, nameFocus - cols);
            if (d.direction === 'down') nameFocus = Math.min(LETTERS.length - 1, nameFocus + cols);
            renderPanel();
        }
    }

    function confirmPress(player) {
        if (state === 'lobby') {
            if (lobbyPick === 3) { panelAction('home'); return; }
            if (lobbyPick === 2) { inputKind = 'gamepad'; startExplore(); return; }
            if (lobbyPick === 0) {
                // 1 player: whichever controller pressed is the player
                padSlot = {};
                padSlot[player || 1] = 1;
                inputKind = 'gamepad';
                startGame(1);
            } else {
                // 2 players: slots follow the order the controllers join in
                if (player && !(player in padSlot)) padSlot[player] = Object.keys(padSlot).length + 1;
                msg = null;
                renderPanel();
                maybeStartTwo();
            }
        } else if (state === 'reveal') {
            if (now() - revealAt > 1200) nextRound();
        } else if (state === 'end') {
            if (endPick === 1) panelAction('home'); else backToLobby();
        } else if (state === 'name') {
            typeKey(LETTERS[nameFocus]);
        }
    }

    function onButton(d) {
        if (blocked(d)) return;
        if (d.action === 'select') {
            if (state === 'explore') backToLobby();
            else if (!window.geoIsPlaying()) panelAction('home');
            return;
        }
        if (state === 'explore') {
            if (d.action === 'answer') exploreZoom(d.button_index === 2 ? 0.5 : 2);
            return;
        }
        if (d.action !== 'answer') return;
        if (['map', 'zoom', 'steal'].includes(state)) {
            const slot = slotFor(d.player);
            const p = players.find(q => q.slot === slot);
            if (p) lockIn(p);
            return;
        }
        if (state === 'name' && d.button_index === 2) { typeKey('DEL'); return; }   // B deletes
        confirmPress(d.player);
    }

    // START acts when it is let go after a short press; holding it is "go home" (homehold.js)
    function onStartDown() {
        startPressed = open && !justOpened;
    }

    function onStart(d) {
        const pressedHere = startPressed;
        startPressed = false;
        if (!pressedHere || blocked(d)) return;
        if ((d.hold_duration_ms || 0) > 700) return;
        if (state === 'explore') { backToLobby(); return; }
        if (state === 'name') { submitName(); return; }
        if (['map', 'zoom', 'steal', 'countdown'].includes(state)) return;
        confirmPress(d.player);
    }

    function wireSocket() {
        if (typeof socket === 'undefined') { setTimeout(wireSocket, 200); return; }
        socket.on('gamepad_axes', onAxes);
        socket.on('gamepad_dpad', onDpad);
        socket.on('gamepad_button', onButton);
        socket.on('gamepad_start_down', onStartDown);
        socket.on('gamepad_start_up', onStart);
    }
    wireSocket();

    // ---------- keyboard (testing, and a mouse+keyboard kiosk) ----------
    const KEYS = {
        ArrowLeft: [1, 'x', -1], ArrowRight: [1, 'x', 1], ArrowUp: [1, 'y', -1], ArrowDown: [1, 'y', 1],
        a: [2, 'x', -1], d: [2, 'x', 1], w: [2, 'y', -1], s: [2, 'y', 1]
    };
    window.addEventListener('keydown', (e) => {
        if (!open || (typeof settingsIsOpen === 'function' && settingsIsOpen())) return;
        const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (['map', 'zoom', 'steal'].includes(state)) {
            if (KEYS[k]) {
                const [slot, axis, dir] = KEYS[k];
                const p = players.find(q => q.slot === slot);
                if (p) p['a' + axis] = dir;
            } else if (k === 'Enter') { const p = players.find(q => q.slot === 1); if (p) lockIn(p); }
            else if (k === ' ') { const p = players.find(q => q.slot === 2); if (p) lockIn(p); }
        } else if (state === 'name') {
            if (/^[a-z]$/.test(k)) typeKey(k.toUpperCase());
            else if (k === 'Backspace') typeKey('DEL');
            else if (k === 'Enter') submitName();
            else if (k === 'Escape') panelAction('skipname');
        } else if (state === 'explore') {
            const dirs = { ArrowLeft: ['ax', -1], ArrowRight: ['ax', 1], ArrowUp: ['ay', -1], ArrowDown: ['ay', 1] };
            if (dirs[k]) explore[dirs[k][0]] = dirs[k][1];
            else if (k === '+' || k === '=') exploreZoom(2);
            else if (k === '-') exploreZoom(0.5);
            else if (k === 'Escape' || k === 'Enter') backToLobby();
        } else if (state === 'lobby') {
            if (k === '1') panelAction('start', '1', 'keyboard');
            else if (k === '2') panelAction('start', '2', 'keyboard');
            else if (k === 'e') panelAction('explore', '', 'mouse');
            else if (k.startsWith('Arrow')) lobbyMove(k.slice(5).toLowerCase());
            else if (k === 'Enter') { if (lobbyPick === 0) { inputKind = 'mouse'; startGame(1); } else if (lobbyPick === 2) panelAction('explore', '', 'mouse'); else if (lobbyPick === 3) panelAction('home'); }
            else if (k === 'Escape') panelAction('home');
        } else if (state === 'reveal') {
            if (k === 'Enter' || k === ' ') { if (now() - revealAt > 1200) nextRound(); }
        } else if (state === 'end') {
            if (k === 'ArrowLeft' || k === 'ArrowUp') { endPick = 0; renderPanel(); }
            else if (k === 'ArrowRight' || k === 'ArrowDown') { endPick = 1; renderPanel(); }
            else if (k === 'Enter') { if (endPick === 1) panelAction('home'); else backToLobby(); }
            else if (k === 'Escape') panelAction('home');
        }
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);
    window.addEventListener('keyup', (e) => {
        if (!open) return;
        const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (state === 'explore') {
            if (k === 'ArrowLeft' || k === 'ArrowRight') explore.ax = 0;
            if (k === 'ArrowUp' || k === 'ArrowDown') explore.ay = 0;
        }
        if (KEYS[k]) {
            const [slot, axis, dir] = KEYS[k];
            const p = players.find(q => q.slot === slot);
            if (p && p['a' + axis] === dir) { p['a' + axis] = 0; }
        }
        e.stopImmediatePropagation();
    }, true);

    // Mouse users: the crosshair only shows once the mouse is over the map
    document.addEventListener('mousemove', (e) => {
        if (!open || inputKind !== 'mouse') return;
        const p = players.find(q => q.slot === 1);
        if (p && e.target === canvas) p.mouseSeen = true;
    }, true);

    // ---------- Settings > GeoGame (settings.js calls these) ----------
    let geoAdminStatus = null;

    window.geoSettingsHtml = function () {
        return `<div class="sp-card" id="geo-settings-card">${geoStatusHtml()}</div>
            <div class="sp-card sp-danger">
                <div class="sp-field"><div class="sp-field-info">
                    <div class="sp-label">Reset GeoGame scores</div>
                    <div class="sp-help">Permanently deletes every GeoGame leaderboard score. Quiz Challenge scores are not touched.</div>
                </div><div class="sp-field-control">
                    <button class="sp-btn sp-btn-danger" data-act="geo-reset">Reset GeoGame Scores</button>
                </div></div></div>`;
    };

    function geoStatusHtml(note) {
        const st = geoAdminStatus;
        if (!st) return '<div class="sp-label">Location lists</div><div class="sp-help">Loading…</div>';
        const rows = st.lists.map(l => `<div class="sp-help"><b>${esc(l.title)}</b>: ${l.count} active place${l.count === 1 ? '' : 's'}
            ${l.updated_at ? ' · updated ' + esc(formatSigninTime ? formatSigninTime(l.updated_at) : l.updated_at) : ''}
            ${l.source === 'stick' ? ' · from a memory stick' : ''}${st.playing === l.id ? ' · <b>playing now</b>' : ''}</div>`).join('');
        return `<div class="sp-label">Location lists</div>
            <div class="sp-help">The game plays the website list once it has at least ${st.min_website} places, unless "Use the trial location list" is on.
            Sync now (Question Bank) also downloads it.</div>
            ${rows}
            <div class="sp-label" style="margin-top:12px">Aerial photos</div>
            <div class="sp-help">${st.imagery && st.imagery.available
                ? `Photo file found: zoom ${st.imagery.minzoom} to ${st.imagery.maxzoom}, ${Number(st.imagery.tiles).toLocaleString()} tiles${st.imagery.built ? ', built ' + esc(st.imagery.built) : ''}.<br><span style="opacity:.75">${esc(st.imagery.file || '')}</span>`
                : 'No photo file found, so the drawn map is used. Put <b>ottawa_imagery.mbtiles</b> in ~/kiosk-maps on the Pi, or on a memory stick.'}</div>
            ${note ? `<div class="sp-help geo-set-note">${note}</div>` : ''}
            <div class="sp-field-control" style="margin-top:12px; gap:10px; display:flex; flex-wrap:wrap">
                <button class="sp-btn" data-act="geo-sync">Download list from website</button>
                <button class="sp-btn" data-act="geo-stick">Load geo_locations.json from memory stick</button>
                <button class="sp-btn" data-act="geo-photos">Copy aerial photos from memory stick</button>
            </div>`;
    }

    window.geoSettingsLoad = async function () {
        const r = await adminFetch('/api/geogame/admin/status');
        if (r.ok) geoAdminStatus = r.data;
        const card = document.getElementById('geo-settings-card');
        if (card) card.innerHTML = geoStatusHtml();
    };

    window.geoSettingsAction = async function (act, btn) {
        if (act === 'geo-reset') {
            if (!confirm('Delete every GeoGame score? This cannot be undone.')) return;
            const r = await adminFetch('/api/geogame/admin/reset-scores', { method: 'POST' });
            settingsToast(r.ok ? 'GeoGame scores reset' : 'Could not reset scores', !r.ok);
            return;
        }
        if (act === 'geo-photos') {
            if (btn) { btn.disabled = true; btn.textContent = 'Copying… (a big file can take a minute)'; }
            const r = await adminFetch('/api/geogame/admin/imagery-stick', { method: 'POST' });
            const d = r.data || {};
            if (d.success && geoAdminStatus) geoAdminStatus.imagery = d.imagery;
            const note = d.success ? `Copied ${d.size_mb} MB of aerial photos. The memory stick can come out now.` : esc(d.error || 'Something went wrong.');
            const card = document.getElementById('geo-settings-card');
            if (card) card.innerHTML = geoStatusHtml(note);
            if (d.success) { try { if (typeof window.geoReloadImagery === 'function') window.geoReloadImagery(); } catch (e) { } }
            settingsToast(d.success ? 'Aerial photos copied' : (d.error || 'Failed'), !d.success);
            return;
        }
        const url = act === 'geo-sync' ? '/api/geogame/admin/sync' : '/api/geogame/admin/stick';
        if (btn) { btn.disabled = true; btn.textContent = 'Working…'; }
        const r = await adminFetch(url, { method: 'POST' });
        const d = r.data || {};
        if (d.status) geoAdminStatus = { ...d.status, imagery: geoAdminStatus && geoAdminStatus.imagery };
        const note = d.success ? `Loaded ${d.count} places.${(d.skipped_rows || []).length ? ' Skipped: ' + esc(d.skipped_rows.join('; ')) : ''}`
            : esc(d.error || 'Something went wrong.');
        const card = document.getElementById('geo-settings-card');
        if (card) card.innerHTML = geoStatusHtml(note);
        settingsToast(d.success ? 'GeoGame list updated' : (d.error || 'Failed'), !d.success);
    };
})();
