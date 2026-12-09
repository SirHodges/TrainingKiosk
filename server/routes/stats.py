"""
Kiosk usage stats (Settings > Stats).

Public:
  POST /api/stats/event     { event, module?, detail? }  the kiosk page logs what happened

Signed in (header X-Admin-Token):
  GET  /api/stats/summary?range=today|7|30|all

Combines the new kiosk_events log with what the kiosk already kept
(game_sessions, answer_log, geo_guesses, views, admin_signins), so quiz
games and answers go back further than the event log does.
Times are stored in UTC and shown in the Pi's local time.
"""

import json

from flask import Blueprint, jsonify, request

from server.database import get_db
from server.routes.settings import require_admin

stats_bp = Blueprint('stats', __name__)

EVENTS = {
    'visit_start', 'visit_end',             # someone started / stopped using the kiosk
    'open',                                 # an activity opened from the home screen (module)
    'quiz_start', 'quiz_end', 'quiz_name',  # Quiz Challenge game, result, leaderboard name
    'geo_start', 'geo_end', 'geo_explore',  # GeoGame
    'asteroids_unlock', 'asteroids_end',    # secret game
    'media_play',                           # SkillPlayer video or PDF opened
    'idle_home', 'hold_home',               # back home by the idle timer / by holding START
}
MODULES = {'skillplayer', 'quiz', 'geo', 'asteroids', 'home', 'settings'}
MAX_DETAIL = 2000


@stats_bp.route('/event', methods=['POST'])
def log_event():
    data = request.get_json(silent=True) or {}
    event = data.get('event')
    if event not in EVENTS:
        return jsonify({'success': False, 'error': 'Unknown event'}), 400
    module = data.get('module') if data.get('module') in MODULES else None
    detail = data.get('detail') if isinstance(data.get('detail'), dict) else {}
    text = json.dumps(detail)[:MAX_DETAIL]
    with get_db() as db:
        db.execute('INSERT INTO kiosk_events (event, module, detail) VALUES (?, ?, ?)', (event, module, text))
        db.commit()
    return jsonify({'success': True})


def _since_sql(rng):
    """SQLite expression for the start of the range, in UTC like created_at."""
    if rng == 'today':
        return "datetime('now', 'localtime', 'start of day', 'utc')"
    if rng in ('7', '30', '90'):
        return f"datetime('now', '-{int(rng)} days')"
    return "'0000-00-00'"


def _rows(db, sql, *args):
    return [dict(r) for r in db.execute(sql, args).fetchall()]


def _one(db, sql, *args):
    r = db.execute(sql, args).fetchone()
    return r[0] if r and r[0] is not None else 0


def _detail(row):
    try:
        return json.loads(row['detail'] or '{}')
    except (TypeError, ValueError):
        return {}


@stats_bp.route('/summary', methods=['GET'])
@require_admin
def summary():
    rng = request.args.get('range', '7')
    since = _since_sql(rng)
    out = {'success': True, 'range': rng}

    with get_db() as db:
        ev = lambda name: _rows(db, f"SELECT * FROM kiosk_events WHERE event = ? AND created_at >= {since} ORDER BY id", name)

        out['tracking_since'] = db.execute("SELECT datetime(MIN(created_at), 'localtime') FROM kiosk_events").fetchone()[0]
        out['now_local'] = db.execute("SELECT datetime('now', 'localtime')").fetchone()[0]

        # ---- visits and time on the kiosk ----
        starts = ev('visit_start')
        ends = [_detail(r) for r in ev('visit_end')]
        durations = [int(d.get('duration_s') or 0) for d in ends if d.get('duration_s')]
        out['visits'] = {
            'count': len(starts),
            'active_s': sum(durations),
            'avg_s': round(sum(durations) / len(durations)) if durations else 0,
            'longest_s': max(durations) if durations else 0,
            'inputs': sum(int(d.get('inputs') or 0) for d in ends),
        }
        last = [db.execute(f"SELECT MAX(created_at) FROM {t}").fetchone()[0]
                for t in ('kiosk_events', 'answer_log', 'geo_guesses')]
        last = max([x for x in last if x] or [None]) if any(last) else None
        out['last_used'] = db.execute("SELECT datetime(?, 'localtime')", (last,)).fetchone()[0] if last else None

        # When: visits by weekday x hour (local), and per day
        out['heatmap'] = _rows(db, f"""
            SELECT CAST(strftime('%w', created_at, 'localtime') AS INTEGER) AS dow,
                   CAST(strftime('%H', created_at, 'localtime') AS INTEGER) AS hour, COUNT(*) AS n
            FROM kiosk_events WHERE event = 'visit_start' AND created_at >= {since}
            GROUP BY dow, hour""")
        out['by_day'] = _rows(db, f"""
            SELECT day, SUM(visits) AS visits, SUM(games) AS games FROM (
                SELECT date(created_at, 'localtime') AS day,
                       SUM(event = 'visit_start') AS visits,
                       SUM(event IN ('geo_start', 'asteroids_end')) AS games
                FROM kiosk_events WHERE created_at >= {since} GROUP BY day
                UNION ALL
                SELECT date(started_at, 'localtime') AS day, 0, COUNT(*)
                FROM game_sessions WHERE game_module = 'quiz_challenge' AND started_at >= {since} GROUP BY day
            ) GROUP BY day ORDER BY day""")

        # ---- what people opened ----
        opens = {r['module']: r['n'] for r in _rows(db, f"""
            SELECT module, COUNT(*) AS n FROM kiosk_events
            WHERE event = 'open' AND created_at >= {since} GROUP BY module""")}
        out['opens'] = {m: opens.get(m, 0) for m in ('skillplayer', 'quiz', 'geo')}
        out['idle_home'] = len(ev('idle_home'))
        out['hold_home'] = len(ev('hold_home'))

        # ---- Quiz Challenge ----
        q_ends = [_detail(r) for r in ev('quiz_end')]
        q1 = [d for d in q_ends if int(d.get('players') or 1) == 1]
        q2 = [d for d in q_ends if int(d.get('players') or 1) == 2]
        q1_scores = [int(d.get('scores', [0])[0] or 0) for d in q1 if d.get('scores')]
        names = [_detail(r) for r in ev('quiz_name')]
        q_starts = [_detail(r) for r in ev('quiz_start')]
        answers = db.execute(f"""
            SELECT COUNT(*) AS n, SUM(correct = 1) AS correct, SUM(skipped = 1) AS skipped
            FROM answer_log WHERE created_at >= {since}""").fetchone()
        out['quiz'] = {
            'sessions': _one(db, f"SELECT COUNT(*) FROM game_sessions WHERE game_module = 'quiz_challenge' AND started_at >= {since}"),
            'started_1p': sum(1 for d in q_starts if int(d.get('players') or 1) == 1),
            'started_2p': sum(1 for d in q_starts if int(d.get('players') or 1) == 2),
            'finished_1p': len(q1),
            'finished_2p': len(q2),
            'p1_wins': sum(1 for d in q2 if d.get('winner') == 1),
            'p2_wins': sum(1 for d in q2 if d.get('winner') == 2),
            'ties': sum(1 for d in q2 if d.get('winner') == 0),
            'avg_score_1p': round(sum(q1_scores) / len(q1_scores)) if q1_scores else 0,
            'best_score_1p': max(q1_scores) if q1_scores else 0,
            'top10': sum(1 for d in q1 if d.get('top10')),
            'names_saved': sum(1 for d in names if d.get('saved')),
            'names_skipped': sum(1 for d in names if not d.get('saved')),
            'ended': {k: sum(1 for d in q_ends if d.get('reason') == k) for k in ('time', 'all', 'stopped')},
            'answers': answers['n'] or 0,
            'correct': answers['correct'] or 0,
            'skipped': answers['skipped'] or 0,
        }

        # ---- GeoGame ----
        g_starts = [_detail(r) for r in ev('geo_start')]
        g_ends = [_detail(r) for r in ev('geo_end')]
        g2 = [d for d in g_ends if int(d.get('players') or 1) == 2]
        g1_scores = [int(d.get('scores', [0])[0] or 0) for d in g_ends if int(d.get('players') or 1) == 1 and d.get('scores')]
        guesses = db.execute(f"""
            SELECT COUNT(*) AS n, SUM(points > 0) AS hits, SUM(guess_lat IS NULL) AS no_guess
            FROM geo_guesses WHERE stage = 'map' AND created_at >= {since}""").fetchone()
        out['geo'] = {
            'started_1p': sum(1 for d in g_starts if int(d.get('players') or 1) == 1),
            'started_2p': sum(1 for d in g_starts if int(d.get('players') or 1) == 2),
            'finished_1p': len(g_ends) - len(g2),
            'finished_2p': len(g2),
            'p1_wins': sum(1 for d in g2 if d.get('winner') == 1),
            'p2_wins': sum(1 for d in g2 if d.get('winner') == 2),
            'ties': sum(1 for d in g2 if d.get('winner') == 0),
            'avg_score_1p': round(sum(g1_scores) / len(g1_scores)) if g1_scores else 0,
            'best_score_1p': max(g1_scores) if g1_scores else 0,
            'explore': len(ev('geo_explore')),
            'guesses': guesses['n'] or 0,
            'direct_hits': guesses['hits'] or 0,
            'no_guess': guesses['no_guess'] or 0,
        }

        # ---- Asteroids ----
        a_ends = [_detail(r) for r in ev('asteroids_end')]
        a_scores = [int(d.get('score') or 0) for d in a_ends]
        out['asteroids'] = {
            'unlocks': len(ev('asteroids_unlock')),
            'games': len(a_ends),
            'best': max(a_scores) if a_scores else 0,
            'avg': round(sum(a_scores) / len(a_scores)) if a_scores else 0,
        }

        # ---- SkillPlayer ----
        plays = [_detail(r) for r in ev('media_play')]
        tally = {}
        for d in plays:
            key = (d.get('title') or d.get('file') or '?', d.get('type') or '')
            tally[key] = tally.get(key, 0) + 1
        out['skillplayer'] = {
            'plays': len(plays),
            'videos': sum(1 for d in plays if d.get('type') != 'pdf'),
            'pdfs': sum(1 for d in plays if d.get('type') == 'pdf'),
            'top': [{'title': k[0], 'type': k[1], 'n': n} for k, n in sorted(tally.items(), key=lambda kv: -kv[1])[:8]],
            'views_all_time': _one(db, 'SELECT SUM(count) FROM views'),
        }

        # ---- Settings sign-ins ----
        out['signins'] = {
            'ok': _one(db, f"SELECT COUNT(*) FROM admin_signins WHERE success = 1 AND attempted_at >= {since}"),
            'failed': _one(db, f"SELECT COUNT(*) FROM admin_signins WHERE success = 0 AND attempted_at >= {since}"),
        }

        # ---- recent activity ----
        out['recent'] = [{'at': r['at'], 'event': r['event'], 'module': r['module'], 'detail': _detail(r)}
                         for r in db.execute(f"""
                             SELECT datetime(created_at, 'localtime') AS at, event, module, detail
                             FROM kiosk_events WHERE created_at >= {since} AND event != 'visit_end'
                             ORDER BY id DESC LIMIT 40""").fetchall()]

    return jsonify(out)
