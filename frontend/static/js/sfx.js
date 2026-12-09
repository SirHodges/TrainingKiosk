/* sfx.js - Short, quiet sound effects, made in code (no sound files).

   The kiosk is in a lobby, so every sound is soft, short and mid-pitched:
   no sirens, nothing over about a second. Volume follows Settings > Kiosk >
   Sound volume, and Settings > Kiosk > Sound effects turns them all off.

   Sfx.play('name') anywhere. playSound(name) is the same (GeoGame uses it).
   Chromium on the Pi needs --autoplay-policy=no-user-gesture-required, or the
   browser stays silent until someone clicks the screen with the mouse. */

const Sfx = (() => {
    let ctx = null, master = null;

    function audio() {
        if (!ctx) {
            try {
                ctx = new (window.AudioContext || window.webkitAudioContext)();
                master = ctx.createGain();
                master.connect(ctx.destination);
            } catch (e) { return null; }
        }
        if (ctx.state === 'suspended') ctx.resume().catch(() => { });
        return ctx;
    }

    function enabled() {
        return typeof kioskSetting !== 'function' || kioskSetting('kiosk.sounds') !== false;
    }

    function level() {
        const v = typeof kioskSetting === 'function' ? kioskSetting('kiosk.volume_percent') : 50;
        return Math.max(0, Math.min(1, (v == null ? 50 : v) / 100));
    }

    // One soft note: quick attack, smooth fade
    function tone(t, freq, dur, opt = {}) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = opt.type || 'sine';
        o.frequency.setValueAtTime(freq, t);
        if (opt.to) o.frequency.exponentialRampToValueAtTime(opt.to, t + dur);
        const peak = opt.gain == null ? 0.22 : opt.gain;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(peak, t + Math.min(0.012, dur / 4));
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(master);
        o.start(t); o.stop(t + dur + 0.02);
    }

    // Filtered noise burst (Asteroids explosions, skip whoosh)
    function noise(t, dur, opt = {}) {
        const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
        src.buffer = buf;
        f.type = opt.filter || 'lowpass';
        f.frequency.setValueAtTime(opt.freq || 900, t);
        if (opt.toFreq) f.frequency.exponentialRampToValueAtTime(opt.toFreq, t + dur);
        g.gain.setValueAtTime(opt.gain == null ? 0.25 : opt.gain, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(f); f.connect(g); g.connect(master);
        src.start(t); src.stop(t + dur + 0.02);
    }

    const notes = (t, list, step, dur, opt) => list.forEach((f, i) => tone(t + i * step, f, dur, opt));

    const SOUNDS = {
        // Menus
        nav:      t => tone(t, 660, 0.05, { type: 'triangle', gain: 0.10 }),
        select:   t => notes(t, [523, 784], 0.06, 0.12, { type: 'triangle', gain: 0.16 }),
        back:     t => notes(t, [523, 392], 0.06, 0.12, { type: 'triangle', gain: 0.13 }),

        // Quiz Challenge
        count:    t => tone(t, 523, 0.12, { type: 'triangle', gain: 0.18 }),
        go:       t => notes(t, [659, 988], 0.07, 0.2, { type: 'triangle', gain: 0.2 }),
        wrong:    t => { tone(t, 220, 0.22, { type: 'triangle', gain: 0.2, to: 165 }); },
        skip:     t => noise(t, 0.16, { filter: 'bandpass', freq: 1800, toFreq: 600, gain: 0.12 }),
        streak:   t => notes(t, [659, 784, 988], 0.06, 0.14, { type: 'triangle', gain: 0.15 }),
        steal:    t => notes(t, [740, 740], 0.12, 0.08, { type: 'square', gain: 0.06 }),
        timeup:   t => notes(t, [523, 440, 349], 0.13, 0.22, { type: 'triangle', gain: 0.18 }),
        fanfare:  t => { notes(t, [523, 659, 784], 0.09, 0.16, { type: 'triangle', gain: 0.17 }); tone(t + 0.3, 1047, 0.45, { type: 'triangle', gain: 0.17 }); },
        saved:    t => notes(t, [784, 1047], 0.08, 0.18, { type: 'sine', gain: 0.18 }),
        key:      t => tone(t, 880, 0.035, { type: 'triangle', gain: 0.08 }),

        // GeoGame
        round:    t => tone(t, 784, 0.18, { type: 'sine', gain: 0.16 }),
        lock:     t => tone(t, 1175, 0.06, { type: 'triangle', gain: 0.12 }),
        right:    t => notes(t, [784, 1175], 0.07, 0.22, { type: 'sine', gain: 0.2 }),
        near:     t => notes(t, [587, 698], 0.09, 0.16, { type: 'sine', gain: 0.15 }),
        miss:     t => tone(t, 330, 0.28, { type: 'triangle', gain: 0.15, to: 247 }),

        // Asteroids (kept especially quiet: it can fire a lot)
        pew:      t => tone(t, 1400, 0.07, { type: 'square', gain: 0.025, to: 500 }),
        boom:     t => noise(t, 0.25, { freq: 700, toFreq: 120, gain: 0.14 }),
        shipboom: t => { noise(t, 0.6, { freq: 500, toFreq: 80, gain: 0.2 }); tone(t, 180, 0.5, { type: 'triangle', gain: 0.12, to: 60 }); },
        gameover: t => notes(t, [392, 330, 262, 196], 0.16, 0.26, { type: 'triangle', gain: 0.16 }),
        extralife: t => notes(t, [784, 988, 1175], 0.06, 0.12, { type: 'square', gain: 0.05 }),

        // Secret code entered
        secret:   t => notes(t, [523, 659, 784, 1047, 784, 1047], 0.07, 0.12, { type: 'square', gain: 0.06 }),
    };

    function play(name) {
        try {
            if (!enabled() || !SOUNDS[name]) return;
            if (!audio()) return;
            master.gain.setValueAtTime(level() * 0.7, ctx.currentTime);
            SOUNDS[name](ctx.currentTime + 0.01);
        } catch (e) { /* a missing sound is never worth an error */ }
    }

    return { play, enabled, names: () => Object.keys(SOUNDS) };
})();

function playSound(name) { Sfx.play(name); }
