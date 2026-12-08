/* christmas.js - "Christmas cheer" holiday theme (Settings > Kiosk > Christmas cheer).

   Everything lives in this file and is only switched on by body.xmas, so the
   theme can be turned off (or the file deleted) after the holidays.

   - Red, green and gold colours in place of the purple accents
   - A string of twinkling lights across the top of the home screen
   - A Santa hat on the home screen logo and a bilingual holiday greeting
   - Gentle falling snow (paused during quiz rounds, GeoGame and Asteroids so
     the Pi has all its power for the games)
   - The idle controller guide gets a festive background

   settings.js calls christmasApply(on) whenever settings load or change. */

(function () {
    let on = false;
    let built = false;
    let canvas = null, ctx = null, flakes = [], raf = null, lastT = 0;

    const STYLE = `
        body.xmas {
            --accent-primary: #d1393b;
            --accent-secondary: #f5d48a;
            --accent-glow: rgba(209, 57, 59, 0.35);
        }
        body.xmas .home-screen {
            background:
                radial-gradient(ellipse at 15% 0%, rgba(209, 57, 59, 0.22) 0%, transparent 55%),
                radial-gradient(ellipse at 85% 0%, rgba(34, 139, 84, 0.24) 0%, transparent 55%),
                radial-gradient(ellipse at 50% 110%, rgba(245, 212, 138, 0.10) 0%, transparent 60%),
                #0c1414;
        }
        body.xmas .home-card { border-color: rgba(245, 212, 138, 0.25); }
        body.xmas .home-card.selected {
            border-color: #f5d48a;
            box-shadow: 0 0 0 6px rgba(209, 57, 59, 0.45), 0 0 40px rgba(245, 212, 138, 0.25), var(--shadow-lg);
        }
        body.xmas .home-title { text-shadow: 0 0 24px rgba(245, 212, 138, 0.35); }
        body.xmas .home-guide { border-color: rgba(34, 139, 84, 0.6); background: rgba(12, 40, 28, 0.55); }

        /* Holiday greeting under the subtitle */
        .xmas-greeting { display: none; margin-top: 6px; font: 600 1.3rem 'Outfit', 'Segoe UI', sans-serif;
            color: #f5d48a; letter-spacing: 0.5px; }
        .xmas-greeting .fr { color: #7fd1a0; font-style: italic; font-weight: 500; }
        body.xmas .xmas-greeting { display: block; }

        /* Santa hat on the logo */
        body.xmas .home-header { position: relative; }
        .xmas-hat { display: none; position: absolute; width: 78px; top: -34px; left: calc(50% + 2px);
            transform: rotate(18deg); pointer-events: none; filter: drop-shadow(0 3px 4px rgba(0,0,0,0.5)); }
        body.xmas .xmas-hat { display: block; }

        /* String of lights across the top of the home screen */
        .xmas-lights { display: none; position: fixed; top: 0; left: 0; right: 0; height: 56px;
            pointer-events: none; z-index: 30; }
        body.xmas.at-home .xmas-lights { display: block; }
        .xmas-lights svg { width: 100%; height: 100%; }
        .xmas-bulb { animation: xmasTwinkle 2.4s ease-in-out infinite; }
        @keyframes xmasTwinkle { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

        /* Snow */
        #xmas-snow { position: fixed; inset: 0; width: 100vw; height: 100vh; pointer-events: none;
            z-index: 35; display: none; }
        body.xmas #xmas-snow { display: block; }

        /* Quiz screens: festive title and big buttons */
        body.xmas .quiz-logo h1 { background: linear-gradient(135deg, #ff6b6b 0%, #f5d48a 50%, #3ddc84 100%);
            -webkit-background-clip: text; background-clip: text; }
        body.xmas .quiz-btn-primary { background: linear-gradient(135deg, #b52a2d 0%, #d1393b 50%, #1e8a55 100%);
            box-shadow: 0 4px 20px rgba(209, 57, 59, 0.4); }

        /* Idle controller guide */
        body.xmas #attract {
            background:
                radial-gradient(ellipse at 20% 10%, rgba(209, 57, 59, 0.35) 0%, transparent 55%),
                radial-gradient(ellipse at 80% 10%, rgba(34, 139, 84, 0.35) 0%, transparent 55%),
                #0b1210;
        }
        body.xmas #attract .at-fr { color: #7fd1a0; }`;

    const HAT = `<svg class="xmas-hat" viewBox="0 0 100 80" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <path d="M14 62 C 22 30, 48 6, 78 14 C 70 22, 66 34, 70 46 C 54 50, 34 56, 14 62 Z" fill="#d1393b"/>
        <path d="M30 52 C 40 34, 56 20, 74 16" stroke="#a82a2c" stroke-width="3" fill="none" opacity="0.6"/>
        <rect x="6" y="56" width="76" height="16" rx="8" fill="#f4f4f4" transform="rotate(-12 44 64)"/>
        <circle cx="82" cy="14" r="10" fill="#f4f4f4"/>
    </svg>`;

    function lightsSvg() {
        const n = 26, colors = ['#ff4d4d', '#3ddc84', '#ffd166', '#4da3ff'];
        let wire = 'M0 10', bulbs = '';
        for (let i = 0; i < n; i++) {
            const x = (i + 0.5) * (1000 / n);
            const y = 14 + (i % 2 ? 10 : 2);
            wire += ` Q ${x - 1000 / n / 2} ${y + 10} ${x} ${y}`;
            const c = colors[i % colors.length];
            bulbs += `<g class="xmas-bulb" style="animation-delay:${(i * 0.37) % 2.4}s">
                <rect x="${x - 3}" y="${y - 2}" width="6" height="6" rx="1" fill="#2b2b2b"/>
                <ellipse cx="${x}" cy="${y + 11}" rx="6" ry="9" fill="${c}"/>
                <ellipse cx="${x}" cy="${y + 11}" rx="12" ry="14" fill="${c}" opacity="0.25"/></g>`;
        }
        return `<svg viewBox="0 0 1000 56" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
            <path d="${wire}" stroke="#1f3a2a" stroke-width="2.5" fill="none"/>${bulbs}</svg>`;
    }

    function build() {
        if (built) return;
        built = true;
        const style = document.createElement('style');
        style.id = 'xmas-style';
        style.textContent = STYLE;
        document.head.appendChild(style);

        const header = document.querySelector('.home-header');
        if (header) {
            header.insertAdjacentHTML('afterbegin', HAT);
            const sub = header.querySelector('.home-subtitle');
            const greet = document.createElement('p');
            greet.className = 'xmas-greeting';
            greet.innerHTML = 'Happy Holidays from Training &amp; Development <span class="fr">· Joyeuses Fêtes</span>';
            (sub || header.lastElementChild).insertAdjacentElement('afterend', greet);
        }

        const lights = document.createElement('div');
        lights.className = 'xmas-lights';
        lights.innerHTML = lightsSvg();
        document.body.appendChild(lights);

        canvas = document.createElement('canvas');
        canvas.id = 'xmas-snow';
        document.body.appendChild(canvas);
        ctx = canvas.getContext('2d');
        window.addEventListener('resize', sizeCanvas);
        sizeCanvas();
    }

    function sizeCanvas() {
        if (!canvas) return;
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        const count = Math.round(Math.min(90, canvas.width * canvas.height / 26000));
        flakes = Array.from({ length: count }, () => newFlake(true));
    }

    function newFlake(anywhere) {
        const r = 1.2 + Math.random() * 2.8;
        return {
            x: Math.random() * (canvas ? canvas.width : 1920),
            y: anywhere ? Math.random() * (canvas ? canvas.height : 1080) : -10,
            r,
            vy: 18 + r * 12,                    // px per second: big flakes fall faster
            sway: Math.random() * Math.PI * 2,
            swaySpeed: 0.4 + Math.random() * 0.8,
            alpha: 0.35 + Math.random() * 0.5,
        };
    }

    // No snow while a game needs the Pi's full attention
    function snowAllowed() {
        if (!on || document.hidden) return false;
        if (typeof geoIsOpen === 'function' && geoIsOpen()) return false;
        if (typeof asteroidsIsOpen === 'function' && asteroidsIsOpen()) return false;
        if (typeof quizIsGameActive !== 'undefined' && quizIsGameActive) return false;
        const cd = document.getElementById('quiz-countdown-screen');
        if (cd && cd.classList.contains('active')) return false;
        return true;
    }

    function frame(t) {
        raf = requestAnimationFrame(frame);
        if (t - lastT < 33) return;                 // ~30 fps is plenty for snow
        const dt = Math.min(0.1, (t - lastT) / 1000);
        lastT = t;
        if (!snowAllowed()) {
            if (canvas.style.visibility !== 'hidden') { canvas.style.visibility = 'hidden'; ctx.clearRect(0, 0, canvas.width, canvas.height); }
            return;
        }
        canvas.style.visibility = 'visible';
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#ffffff';
        for (let i = 0; i < flakes.length; i++) {
            const f = flakes[i];
            f.sway += f.swaySpeed * dt;
            f.y += f.vy * dt;
            f.x += Math.sin(f.sway) * 18 * dt;
            if (f.y > canvas.height + 10) flakes[i] = newFlake(false);
            ctx.globalAlpha = f.alpha;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
    }

    window.christmasApply = function (enable) {
        enable = !!enable;
        if (enable) build();
        on = enable;
        document.body.classList.toggle('xmas', on);
        if (on && !raf) { lastT = 0; raf = requestAnimationFrame(frame); }
        if (!on && raf) {
            cancelAnimationFrame(raf);
            raf = null;
            if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
    };

    // In case settings arrived before this file loaded
    if (typeof kioskSetting === 'function' && kioskSetting('kiosk.christmas_cheer')) window.christmasApply(true);
})();
