/* asteroids.js - Hidden Asteroids game (opened by the Konami code, see konami.js)
   Gamepad: d-pad left/right rotate, up thrust, A/B/X/Y fire, START pause, SELECT exit
   Keyboard: arrows, Space fire, P pause, Esc exit */
(function () {
    const FIRE_CODES = [288, 289, 290, 291, 304, 305, 307, 308];
    const START_CODES = [297, 314];
    const SELECT_CODES = [296, 315];
    const COLORS = { bg: '#05050c', ship: '#a29bfe', rock: '#d8d8f0', bullet: '#ffd166', flame: '#ff7b54', text: '#ffffff', dim: '#8a8aa8' };

    let overlay = null, canvas = null, ctx = null, raf = null, lastTime = 0;
    let open = false, openedAt = 0, overAt = 0;
    let state = 'title';                 // title | play | paused | over
    let W = 0, H = 0, S = 1, DPR = 1;    // S = size scale (1 at 720px tall)
    const keys = { left: false, right: false, up: false };
    const padAxes = {};                  // controller path -> {x, y}

    let ship, bullets, rocks, parts, score, lives, level, respawnTimer, fireCooldown, nextLifeAt, waveTimer;
    let best = 0, newBest = false;
    try { best = Number(localStorage.getItem('asteroidsBest')) || 0; } catch (e) { }

    const rand = (a, b) => a + Math.random() * (b - a);

    // ---------- open / close ----------
    window.asteroidsIsOpen = () => open;

    window.openAsteroids = function () {
        if (open) return;
        if (!overlay) build();
        open = true;
        openedAt = performance.now();
        overlay.classList.add('active');
        resize();
        Object.keys(keys).forEach(k => keys[k] = false);
        Object.keys(padAxes).forEach(p => delete padAxes[p]);
        resetGame();
        state = 'title';
        const video = document.getElementById('video-player');
        if (video) { try { video.pause(); } catch (e) { } }
        lastTime = performance.now();
        raf = requestAnimationFrame(loop);
    };

    window.closeAsteroids = function () {
        if (!open) return;
        open = false;
        cancelAnimationFrame(raf);
        raf = null;
        overlay.classList.remove('active');
    };

    // Small read-only peek for testing
    window.asteroidsDebug = () => ({
        state, score, lives, level, rocks: rocks ? rocks.length : 0, best,
        angle: ship ? +ship.a.toFixed(2) : null, speed: ship ? Math.round(Math.hypot(ship.vx, ship.vy)) : null,
        held: { left: held('left'), right: held('right'), up: held('up') }
    });

    function build() {
        overlay = document.createElement('div');
        overlay.id = 'asteroids-overlay';
        canvas = document.createElement('canvas');
        overlay.appendChild(canvas);
        document.body.appendChild(overlay);
        ctx = canvas.getContext('2d');
        window.addEventListener('resize', () => { if (open) resize(); });
    }

    function resize() {
        DPR = window.devicePixelRatio || 1;
        W = window.innerWidth;
        H = window.innerHeight;
        canvas.width = Math.round(W * DPR);
        canvas.height = Math.round(H * DPR);
        S = Math.min(W, H) / 720;
    }

    // ---------- game setup ----------
    function resetGame() {
        score = 0; lives = 3; level = 0; nextLifeAt = 10000; waveTimer = 0;
        bullets = []; rocks = []; parts = [];
        newShip();
        nextWave();
    }

    function newShip() {
        ship = { x: W / 2, y: H / 2, vx: 0, vy: 0, a: -Math.PI / 2, r: 14 * S, inv: 2.5, dead: false, thrust: false };
        fireCooldown = 0;
    }

    function makeRock(x, y, size) {
        const radius = [0, 16, 32, 62][size] * S;
        const pts = [];
        for (let i = 0; i < 11; i++) pts.push(rand(0.72, 1.12));
        const speed = rand(40, 95) * S * (1 + level * 0.08) * (size === 1 ? 1.5 : size === 2 ? 1.2 : 1);
        const dir = rand(0, Math.PI * 2);
        return { x, y, vx: Math.cos(dir) * speed, vy: Math.sin(dir) * speed, r: radius, size, pts, spin: rand(-1, 1), ang: rand(0, Math.PI * 2), hit: false };
    }

    function nextWave() {
        level++;
        const count = Math.min(3 + level, 11);
        for (let i = 0; i < count; i++) {
            let x, y;
            do { x = rand(0, W); y = rand(0, H); } while (Math.hypot(x - ship.x, y - ship.y) < 220 * S);
            rocks.push(makeRock(x, y, 3));
        }
    }

    function boom(x, y, n, color) {
        for (let i = 0; i < n; i++) {
            const a = rand(0, Math.PI * 2), sp = rand(30, 220) * S, life = rand(0.4, 1.0);
            parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life, max: life, c: color });
        }
    }

    function wrap(o) {
        const m = o.r || 0;
        if (o.x < -m) o.x += W + 2 * m; else if (o.x > W + m) o.x -= W + 2 * m;
        if (o.y < -m) o.y += H + 2 * m; else if (o.y > H + m) o.y -= H + 2 * m;
    }

    // ---------- input ----------
    function held(dir) {
        if (keys[dir]) return true;
        for (const p in padAxes) {
            const a = padAxes[p];
            if (dir === 'left' && a.x < 0) return true;
            if (dir === 'right' && a.x > 0) return true;
            if (dir === 'up' && a.y < 0) return true;
        }
        return false;
    }

    function fire() {
        if (ship.dead || fireCooldown > 0 || bullets.length >= 6) return;
        const c = Math.cos(ship.a), s = Math.sin(ship.a);
        bullets.push({ x: ship.x + c * ship.r, y: ship.y + s * ship.r, vx: ship.vx + c * 620 * S, vy: ship.vy + s * 620 * S, life: 0.95 });
        fireCooldown = 0.12;
        if (typeof Sfx !== 'undefined') Sfx.play('pew');
    }

    // A / Space: start, restart, or fire
    function primary() {
        if (performance.now() - openedAt < 500) return;          // ignore the press that finished the code
        if (state === 'title') { resetGame(); state = 'play'; }
        else if (state === 'over') { if (performance.now() - overAt > 1200) { resetGame(); state = 'play'; } }
        else if (state === 'play') fire();
    }

    function togglePause() {
        if (state === 'play') state = 'paused';
        else if (state === 'paused') state = 'play';
        else primary();
    }

    socket.on('raw_evdev_axis', (d) => {
        if (!open) return;
        const st = padAxes[d.path] || (padAxes[d.path] = { x: 0, y: 0 });
        const v = kioskAxisDirection(d);
        if (d.axis_code === 0 || d.axis_code === 16) st.x = v;
        else if (d.axis_code === 1 || d.axis_code === 17) st.y = v;
    });

    socket.on('raw_evdev_button', (d) => {
        if (!open) return;
        if (SELECT_CODES.includes(d.scancode)) {
            closeAsteroids();
            // Don't let the same SELECT press also send the page underneath back home
            if (typeof kioskSwallowNextButton === 'function') kioskSwallowNextButton();
        }
        else if (START_CODES.includes(d.scancode)) togglePause();
        else if (FIRE_CODES.includes(d.scancode)) primary();
    });

    // Keyboard (capture phase so the page underneath never sees these keys)
    window.addEventListener('keydown', (e) => {
        if (!open) return;
        const k = e.key;
        if (k === 'ArrowLeft') keys.left = true;
        else if (k === 'ArrowRight') keys.right = true;
        else if (k === 'ArrowUp') keys.up = true;
        else if ((k === ' ' || k === 'Enter') && !e.repeat) primary();
        else if ((k === 'p' || k === 'P') && !e.repeat) togglePause();
        else if (k === 'Escape') closeAsteroids();
        e.preventDefault();
        e.stopImmediatePropagation();
    }, true);

    window.addEventListener('keyup', (e) => {
        if (!open) return;
        if (e.key === 'ArrowLeft') keys.left = false;
        else if (e.key === 'ArrowRight') keys.right = false;
        else if (e.key === 'ArrowUp') keys.up = false;
        e.stopImmediatePropagation();
    }, true);

    // ---------- update ----------
    function killShip() {
        if (typeof Sfx !== 'undefined') Sfx.play('shipboom');
        ship.dead = true;
        lives--;
        respawnTimer = 1.6;
        boom(ship.x, ship.y, 40, COLORS.ship);
    }

    function gameOver() {
        if (typeof Sfx !== 'undefined') Sfx.play('gameover');
        state = 'over';
        overAt = performance.now();
        if (typeof kioskEvent === 'function') kioskEvent('asteroids_end', 'asteroids', { score, level });
        newBest = score > best;
        if (newBest) {
            best = score;
            try { localStorage.setItem('asteroidsBest', String(best)); } catch (e) { }
        }
    }

    function update(dt) {
        for (const r of rocks) { r.x += r.vx * dt; r.y += r.vy * dt; r.ang += r.spin * dt; wrap(r); }
        for (const p of parts) { p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt; }
        parts = parts.filter(p => p.life > 0);
        if (state !== 'play') return;

        fireCooldown = Math.max(0, fireCooldown - dt);
        if (!ship.dead) {
            if (held('left')) ship.a -= 4.6 * dt;
            if (held('right')) ship.a += 4.6 * dt;
            ship.thrust = held('up');
            if (ship.thrust) {
                ship.vx += Math.cos(ship.a) * 420 * S * dt;
                ship.vy += Math.sin(ship.a) * 420 * S * dt;
            }
            const drag = Math.pow(0.45, dt);
            ship.vx *= drag; ship.vy *= drag;
            const sp = Math.hypot(ship.vx, ship.vy), max = 520 * S;
            if (sp > max) { ship.vx *= max / sp; ship.vy *= max / sp; }
            ship.x += ship.vx * dt; ship.y += ship.vy * dt;
            wrap(ship);
            ship.inv = Math.max(0, ship.inv - dt);
        } else {
            respawnTimer -= dt;
            if (respawnTimer <= 0) { if (lives > 0) newShip(); else { gameOver(); return; } }
        }

        for (const b of bullets) { b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt; wrap(b); }

        // Bullets hit rocks
        for (const b of bullets) {
            if (b.life <= 0) continue;
            for (const r of rocks) {
                if (!r.hit && Math.hypot(b.x - r.x, b.y - r.y) < r.r) { r.hit = true; b.life = 0; break; }
            }
        }
        bullets = bullets.filter(b => b.life > 0);

        const survivors = [];
        for (const r of rocks) {
            if (!r.hit) { survivors.push(r); continue; }
            score += [0, 100, 50, 20][r.size];
            if (typeof Sfx !== 'undefined') Sfx.play('boom');
            boom(r.x, r.y, r.size * 7, COLORS.rock);
            if (r.size > 1) survivors.push(makeRock(r.x, r.y, r.size - 1), makeRock(r.x, r.y, r.size - 1));
        }
        rocks = survivors;
        if (score >= nextLifeAt) { lives++; nextLifeAt += 10000; if (typeof Sfx !== 'undefined') Sfx.play('extralife'); }

        // Rocks hit ship
        if (!ship.dead && ship.inv <= 0) {
            for (const r of rocks) {
                if (Math.hypot(ship.x - r.x, ship.y - r.y) < r.r + ship.r * 0.7) { killShip(); break; }
            }
        }

        // Next wave once the screen is clear
        if (rocks.length === 0) {
            waveTimer += dt;
            if (waveTimer > 1.2) { waveTimer = 0; nextWave(); }
        }
    }

    // ---------- draw ----------
    function drawShip(x, y, a, r, thrust, color) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(a);
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(-r * 0.8, -r * 0.65);
        ctx.lineTo(-r * 0.5, 0);
        ctx.lineTo(-r * 0.8, r * 0.65);
        ctx.closePath();
        ctx.stroke();
        if (thrust && Math.random() > 0.25) {
            ctx.strokeStyle = COLORS.flame;
            ctx.beginPath();
            ctx.moveTo(-r * 0.6, -r * 0.3);
            ctx.lineTo(-r * rand(1.1, 1.5), 0);
            ctx.lineTo(-r * 0.6, r * 0.3);
            ctx.stroke();
        }
        ctx.restore();
    }

    function text(str, x, y, size, color, align) {
        ctx.font = `700 ${Math.round(size * S)}px Outfit, 'Segoe UI', sans-serif`;
        ctx.fillStyle = color;
        ctx.textAlign = align || 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(str, x, y);
    }

    function draw() {
        ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
        ctx.fillStyle = COLORS.bg;
        ctx.fillRect(0, 0, W, H);
        ctx.lineWidth = Math.max(1.5, 2 * S);
        ctx.lineJoin = 'round';

        ctx.strokeStyle = COLORS.rock;
        for (const r of rocks) {
            ctx.beginPath();
            for (let i = 0; i < r.pts.length; i++) {
                const t = r.ang + (i / r.pts.length) * Math.PI * 2;
                const px = r.x + Math.cos(t) * r.r * r.pts[i], py = r.y + Math.sin(t) * r.r * r.pts[i];
                if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
            }
            ctx.closePath();
            ctx.stroke();
        }

        ctx.fillStyle = COLORS.bullet;
        for (const b of bullets) { ctx.beginPath(); ctx.arc(b.x, b.y, 2.5 * S, 0, Math.PI * 2); ctx.fill(); }

        for (const p of parts) {
            ctx.globalAlpha = Math.max(0, p.life / p.max);
            ctx.fillStyle = p.c;
            ctx.fillRect(p.x - 1.5 * S, p.y - 1.5 * S, 3 * S, 3 * S);
        }
        ctx.globalAlpha = 1;

        const showShip = (state === 'play' || state === 'paused') && !ship.dead && !(ship.inv > 0 && Math.floor(ship.inv * 8) % 2);
        if (showShip) drawShip(ship.x, ship.y, ship.a, ship.r, ship.thrust && state === 'play', COLORS.ship);

        // HUD
        if (state !== 'title') {
            text(String(score), 30 * S, 36 * S, 30, COLORS.text, 'left');
            text('BEST ' + best, W / 2, 36 * S, 20, COLORS.dim);
            text('WAVE ' + level, W - 30 * S, 36 * S, 20, COLORS.dim, 'right');
            for (let i = 0; i < lives; i++) drawShip(36 * S + i * 28 * S, 78 * S, -Math.PI / 2, 10 * S, false, COLORS.ship);
        }

        const cx = W / 2, cy = H / 2;
        if (state === 'title') {
            text('ASTEROIDS', cx, cy - 90 * S, 84, COLORS.ship);
            text('Press A to start', cx, cy + 10 * S, 30, COLORS.text);
            text('D-pad ◀ ▶ rotate  ·  ▲ thrust  ·  A fire  ·  START pause  ·  SELECT exit', cx, cy + 70 * S, 18, COLORS.dim);
            if (best) text('BEST ' + best, cx, cy + 110 * S, 20, COLORS.dim);
        } else if (state === 'paused') {
            text('PAUSED', cx, cy - 20 * S, 60, COLORS.text);
            text('START to resume  ·  SELECT to exit', cx, cy + 40 * S, 22, COLORS.dim);
        } else if (state === 'over') {
            text('GAME OVER', cx, cy - 70 * S, 64, COLORS.text);
            text('Score ' + score + (newBest ? '  —  new best!' : ''), cx, cy, 28, COLORS.ship);
            text('A to play again  ·  SELECT to exit', cx, cy + 60 * S, 22, COLORS.dim);
        }
    }

    function loop(now) {
        if (!open) return;
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        update(dt);
        draw();
        raf = requestAnimationFrame(loop);
    }
})();
