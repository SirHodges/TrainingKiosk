/* controllerguide.js - Picture of the kiosk controller for people who don't play video games.

   Draws an SNES-style pad (all four face buttons purple, so buttons are named by
   letter AND position) and lights up the parts that matter on the current screen.

   ControllerGuide.pad({ hl: ['dpad', 'A', 'start'] })      -> SVG string
   ControllerGuide.icon('A')                                 -> small key icon (diamond / cross / pill)
   ControllerGuide.panel({ hl, rows, compact, title })       -> HTML: pad + "what each part does" list
       rows: [{ key: 'A', text: 'Choose', fr: 'Choisir' }]   key: 'dpad' | 'A' | 'B' | 'X' | 'Y' | 'start' | 'select'

   Layout (matches the controller in your hands):
       X = top button · A = right button · B = bottom button · Y = left button
       D-pad (the cross) on the left · SELECT and START in the middle (START on the right) */

(function () {
    const FACE = {                       // centre of each face button in the pad drawing
        X: { x: 305, y: 58, where: 'top', whereFr: 'haut' },
        A: { x: 339, y: 92, where: 'right', whereFr: 'droite' },
        B: { x: 305, y: 126, where: 'bottom', whereFr: 'bas' },
        Y: { x: 271, y: 92, where: 'left', whereFr: 'gauche' },
    };
    const PURPLE = '#7a5cd6', PURPLE_DIM = '#4a3c80', GLOW = '#ffd166';

    function injectStyle() {
        if (document.getElementById('cg-style')) return;
        const s = document.createElement('style');
        s.id = 'cg-style';
        s.textContent = `
            .cg-panel { display: flex; align-items: center; gap: 28px; justify-content: center;
                font-family: 'Outfit', 'Segoe UI', sans-serif; color: #fff; text-align: left; }
            .cg-panel.cg-stack { flex-direction: column; gap: 14px; text-align: center; }
            .cg-pad svg { display: block; width: 340px; height: auto; }
            .cg-panel.cg-compact .cg-pad svg { width: 230px; }
            .cg-title { font-size: 1.3rem; font-weight: 700; margin-bottom: 8px; color: #a29bfe; }
            .cg-rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
            .cg-panel.cg-compact .cg-rows { gap: 6px; }
            .cg-rows li { display: flex; align-items: center; gap: 12px; font-size: 1.15rem; line-height: 1.25; }
            .cg-panel.cg-compact .cg-rows li { font-size: 1rem; }
            .cg-rows li b { color: ${GLOW}; }
            .cg-rows li .cg-fr { display: block; font-size: 0.82em; color: #a0a0b0; font-style: italic; }
            .cg-icon { flex: none; width: 40px; height: 40px; }
            .cg-panel.cg-compact .cg-icon { width: 32px; height: 32px; }
            @keyframes cgPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
            .cg-glow { animation: cgPulse 1.2s ease-in-out infinite; }`;
        document.head.appendChild(s);
    }

    // ---------- the pad ----------
    function pad(opts) {
        const hl = new Set((opts && opts.hl) || []);
        const any = hl.size > 0;
        const dim = part => any && !hl.has(part);
        const ring = (shape) => `<g class="cg-glow" fill="none" stroke="${GLOW}" stroke-width="5">${shape}</g>`;

        const face = Object.entries(FACE).map(([k, p]) => `
            ${hl.has(k) ? ring(`<circle cx="${p.x}" cy="${p.y}" r="24"/>`) : ''}
            <circle cx="${p.x}" cy="${p.y}" r="17" fill="${dim(k) ? PURPLE_DIM : PURPLE}" stroke="#2b2150" stroke-width="2"/>
            <text x="${p.x}" y="${p.y + 7}" text-anchor="middle" font-size="20" font-weight="800"
                fill="${dim(k) ? '#9a92c0' : '#fff'}" font-family="Outfit, Segoe UI, sans-serif">${k}</text>`).join('');

        const pill = (cx, label, part) => `
            ${hl.has(part) ? ring(`<rect x="${cx - 24}" y="${88}" width="48" height="22" rx="11" transform="rotate(-25 ${cx} 99)"/>`) : ''}
            <rect x="${cx - 16}" y="93" width="32" height="12" rx="6" transform="rotate(-25 ${cx} 99)"
                fill="${dim(part) ? '#5a5a6a' : '#3a3a4a'}"/>
            <text x="${cx}" y="128" text-anchor="middle" font-size="11" font-weight="700" letter-spacing="0.5"
                fill="${dim(part) ? '#8a8a99' : '#2a2a3a'}" font-family="Outfit, Segoe UI, sans-serif">${label}</text>`;

        return `<svg viewBox="0 0 400 190" xmlns="http://www.w3.org/2000/svg" role="img"
                aria-label="Controller: D-pad on the left, SELECT and START in the middle, X top, A right, B bottom, Y left">
            <rect x="52" y="22" width="80" height="24" rx="10" fill="#9c9cae"/>
            <rect x="268" y="22" width="80" height="24" rx="10" fill="#9c9cae"/>
            <rect x="14" y="32" width="372" height="122" rx="61" fill="#c4c4d2" stroke="#fff" stroke-width="3"/>
            <circle cx="95" cy="93" r="46" fill="#b2b2c2"/>
            <circle cx="305" cy="92" r="54" fill="#a9a9ba"/>
            ${hl.has('dpad') ? ring(`<circle cx="95" cy="93" r="44"/>`) : ''}
            <g fill="${dim('dpad') ? '#5a5a6a' : '#2f2f3d'}">
                <rect x="83" y="58" width="24" height="70" rx="4"/>
                <rect x="60" y="81" width="70" height="24" rx="4"/>
            </g>
            ${pill(162, 'SELECT', 'select')}
            ${pill(234, 'START', 'start')}
            ${face}
        </svg>`;
    }

    // ---------- small key icons for the list ----------
    function icon(key) {
        if (FACE[key]) {
            // diamond of four dots, the one to press is big, purple and lettered
            const spots = { X: [20, 7], A: [33, 20], B: [20, 33], Y: [7, 20] };
            return `<svg class="cg-icon" viewBox="0 0 40 40">${Object.entries(spots).map(([k, [x, y]]) =>
                k === key
                    ? `<circle cx="${x}" cy="${y}" r="8" fill="${PURPLE}" stroke="${GLOW}" stroke-width="2.5"/>
                       <text x="${x}" y="${y + 4.5}" text-anchor="middle" font-size="12" font-weight="800" fill="#fff"
                        font-family="Outfit, Segoe UI, sans-serif">${k}</text>`
                    : `<circle cx="${x}" cy="${y}" r="4.5" fill="#4a4a66"/>`).join('')}</svg>`;
        }
        if (key === 'dpad') {
            return `<svg class="cg-icon" viewBox="0 0 40 40"><g fill="#d8d8e6">
                <rect x="14" y="3" width="12" height="34" rx="2"/><rect x="3" y="14" width="34" height="12" rx="2"/></g>
                <g fill="${GLOW}"><path d="M20 5l4 5h-8z"/><path d="M20 35l4-5h-8z"/><path d="M5 20l5-4v8z"/><path d="M35 20l-5-4v8z"/></g></svg>`;
        }
        const label = key === 'select' ? 'SELECT' : 'START';
        return `<svg class="cg-icon" viewBox="0 0 40 40"><rect x="5" y="14" width="30" height="12" rx="6" fill="#d8d8e6"
            stroke="${GLOW}" stroke-width="2" transform="rotate(-25 20 20)"/>
            <text x="20" y="38" text-anchor="middle" font-size="7.5" font-weight="800" fill="#d8d8e6"
            font-family="Outfit, Segoe UI, sans-serif">${label}</text></svg>`;
    }

    // "A (right button)" - spells out where a face button is
    function name(key) {
        if (FACE[key]) return `<b>${key}</b> (${FACE[key].where} button)`;
        if (key === 'dpad') return '<b>D-pad</b> (the cross)';
        return `<b>${key.toUpperCase()}</b>`;
    }

    function panel(opts) {
        injectStyle();
        const o = opts || {};
        const keys = o.hl || [...new Set((o.rows || []).map(r => r.key))];
        const rows = (o.rows || []).map(r => `
            <li>${icon(r.key)}<span>${r.label || name(r.key)} ${r.text}
                ${r.fr ? `<span class="cg-fr">${r.fr}</span>` : ''}</span></li>`).join('');
        return `<div class="cg-panel ${o.compact ? 'cg-compact' : ''} ${o.stack ? 'cg-stack' : ''}">
            <div class="cg-pad">${pad({ hl: keys })}</div>
            <div>${o.title ? `<div class="cg-title">${o.title}</div>` : ''}<ul class="cg-rows">${rows}</ul></div>
        </div>`;
    }

    window.ControllerGuide = { pad, icon, panel, name, injectStyle };
})();
