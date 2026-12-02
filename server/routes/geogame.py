"""
API routes for GeoGame (find the place on the map of Ottawa).

Everything GeoGame needs lives here, in server/services/geo_locations.py and in
frontend/static/js/geogame.js, so it can't affect Quiz Challenge or SkillPlayer.

Public:
  GET  /api/geogame/deal?rounds=N     N locations for a game (avoids recent repeats)
  POST /api/geogame/guess             log one guess (research data, no names)
  GET  /api/geogame/leaderboard
  POST /api/geogame/leaderboard/check { score }
  POST /api/geogame/leaderboard       { name, score, rounds, stats, session_id }
  GET  /api/geogame/imagery           is there an aerial-photo file, and its zoom range
  GET  /api/geogame/tiles/<z>/<x>/<y> one aerial-photo tile (JPEG)

Signed in to Settings (header X-Admin-Token):
  GET  /api/geogame/admin/status      which lists exist and which one is playing
  POST /api/geogame/admin/sync        download the list from the website
  POST /api/geogame/admin/stick       load geo_locations.json from a memory stick
  POST /api/geogame/admin/reset-scores
  POST /api/geogame/admin/imagery-stick copy ottawa_imagery.mbtiles from a memory stick onto the kiosk
"""

import json
import random

from flask import Blueprint, Response, jsonify, request

from server.database import get_db
from server.routes.settings import require_admin
from server.services import geo_imagery, geo_locations, settings_store

geogame_bp = Blueprint('geogame', __name__)


def _use_trial():
    return bool(settings_store.get('geo.use_trial_list'))


def _public(loc):
    return {k: loc[k] for k in ('id', 'name', 'address', 'question', 'category', 'lat', 'lon', 'points', 'radius_m', 'hint')}


@geogame_bp.route('/imagery', methods=['GET'])
def imagery():
    i = dict(geo_imagery.info())
    i.pop('file', None)
    return jsonify(i)


@geogame_bp.route('/tiles/<int:z>/<int:x>/<int:y>', methods=['GET'])
def imagery_tile(z, x, y):
    data = geo_imagery.tile(z, x, y)
    if data is None:
        # 204, not 404: no photo here is normal (Quebec side, edges), so don't fill the console with errors
        return Response(status=204, headers={'Cache-Control': 'max-age=3600'})
    return Response(data, mimetype='image/jpeg', headers={'Cache-Control': 'max-age=86400'})


@geogame_bp.route('/deal', methods=['GET'])
def deal():
    """Random active locations, preferring ones not played recently on this kiosk."""
    try:
        rounds = int(request.args.get('rounds') or settings_store.get('geo.rounds'))
    except (TypeError, ValueError):
        rounds = settings_store.get('geo.rounds')
    rounds = max(1, min(30, rounds))
    category = (request.args.get('category') or '').strip().lower()

    playing = geo_locations.active_list(_use_trial())
    pool = [l for l in playing['locations'] if l['active'] and (not category or l['category'] == category)]
    if not pool:
        return jsonify({'success': False, 'error': 'No GeoGame locations yet.'}), 404

    # Locations played most recently go to the back of the queue
    with get_db() as db:
        rows = db.execute('''
            SELECT location_id, MAX(id) AS last FROM geo_guesses
             GROUP BY location_id ORDER BY last DESC LIMIT ?
        ''', (max(len(pool) // 2, 1),)).fetchall()
    recent = {r['location_id'] for r in rows}
    fresh = [l for l in pool if l['id'] not in recent]
    stale = [l for l in pool if l['id'] in recent]
    random.shuffle(fresh)
    random.shuffle(stale)
    chosen = (fresh + stale)[:rounds]
    random.shuffle(chosen)
    return jsonify({'success': True, 'list': playing['id'], 'locations': [_public(l) for l in chosen]})


@geogame_bp.route('/guess', methods=['POST'])
def log_guess():
    d = request.get_json(silent=True) or {}
    loc_id = str(d.get('location_id') or '')[:64]
    if not loc_id:
        return jsonify({'success': False, 'error': 'Missing location_id'}), 400

    def num(key, cast=float):
        try:
            v = d.get(key)
            return None if v is None else cast(v)
        except (TypeError, ValueError):
            return None

    stage = d.get('stage') if d.get('stage') in ('map', 'zoom', 'steal') else 'map'
    with get_db() as db:
        db.execute('''
            INSERT INTO geo_guesses (session_id, location_id, location_name, location_list, player_count,
                                     player_slot, stage, guess_lat, guess_lon, distance_m, time_ms, points)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ''', (str(d.get('session_id') or '')[:64], loc_id, str(d.get('location_name') or '')[:120],
              str(d.get('list') or '')[:20], num('player_count', int), num('player_slot', int), stage,
              num('guess_lat'), num('guess_lon'), num('distance_m', int), num('time_ms', int),
              num('points', int) or 0))
        db.commit()
    return jsonify({'success': True})


# ---------------------------------------------------------------------------
# Leaderboard (GeoGame's own; Quiz Challenge's board is untouched)
# ---------------------------------------------------------------------------

def _top(db):
    days = int(settings_store.get('leaderboard.expiry_days'))
    size = int(settings_store.get('leaderboard.size'))
    rows = db.execute('''
        SELECT id, name, score, rounds, created_at FROM geo_scores
         WHERE created_at >= datetime('now', ?)
         ORDER BY score DESC, created_at ASC LIMIT ?
    ''', (f'-{days} days', size)).fetchall()
    return [{'rank': i + 1, 'id': r['id'], 'name': r['name'], 'score': r['score'],
             'rounds': r['rounds'], 'date': r['created_at']} for i, r in enumerate(rows)]


@geogame_bp.route('/leaderboard', methods=['GET'])
def leaderboard():
    with get_db() as db:
        return jsonify({'success': True, 'scores': _top(db)})


@geogame_bp.route('/leaderboard/check', methods=['POST'])
def leaderboard_check():
    d = request.get_json(silent=True) or {}
    try:
        score = int(d.get('score') or 0)
    except (TypeError, ValueError):
        score = 0
    if score <= 0:
        return jsonify({'success': True, 'is_top_score': False})
    with get_db() as db:
        top = _top(db)
    ok = len(top) < int(settings_store.get('leaderboard.size')) or score > top[-1]['score']
    return jsonify({'success': True, 'is_top_score': ok})


@geogame_bp.route('/leaderboard', methods=['POST'])
def leaderboard_add():
    d = request.get_json(silent=True) or {}
    name = ''.join(ch for ch in str(d.get('name') or '').upper() if ch.isalnum() or ch == ' ').strip()[:10]
    try:
        score = int(d.get('score'))
        rounds = int(d.get('rounds') or 0)
    except (TypeError, ValueError):
        return jsonify({'success': False, 'error': 'Bad score'}), 400
    if not name or score <= 0:
        return jsonify({'success': False, 'error': 'Name and score needed'}), 400
    with get_db() as db:
        cur = db.execute('INSERT INTO geo_scores (name, score, rounds, stats, session_id) VALUES (?, ?, ?, ?, ?)',
                         (name, score, rounds, json.dumps(d.get('stats') or {})[:2000],
                          str(d.get('session_id') or '')[:64]))
        db.commit()
        new_id = cur.lastrowid
        top = _top(db)
    return jsonify({'success': True, 'id': new_id, 'scores': top})


# ---------------------------------------------------------------------------
# Settings > GeoGame
# ---------------------------------------------------------------------------

@geogame_bp.route('/admin/status', methods=['GET'])
@require_admin
def admin_status():
    return jsonify({'success': True, **geo_locations.status(_use_trial()), 'imagery': geo_imagery.info()})


@geogame_bp.route('/admin/sync', methods=['POST'])
@require_admin
def admin_sync():
    res = geo_locations.pull_from_website()
    return jsonify({'success': res.get('ok', False), **res, 'status': geo_locations.status(_use_trial())})


@geogame_bp.route('/admin/imagery-stick', methods=['POST'])
@require_admin
def admin_imagery_stick():
    res = geo_imagery.copy_from_stick()
    return jsonify({'success': res.get('ok', False), **res})


@geogame_bp.route('/admin/stick', methods=['POST'])
@require_admin
def admin_stick():
    res = geo_locations.load_from_stick()
    return jsonify({'success': res.get('ok', False), **res, 'status': geo_locations.status(_use_trial())})


@geogame_bp.route('/admin/reset-scores', methods=['POST'])
@require_admin
def admin_reset_scores():
    with get_db() as db:
        db.execute('DELETE FROM geo_scores')
        db.commit()
    return jsonify({'success': True})
