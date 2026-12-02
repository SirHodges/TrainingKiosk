"""
API routes for the kiosk settings page.

Public:
  GET  /api/settings           values the kiosk page needs (nothing secret)
  POST /api/settings/signin    { code, method } -> { token } or an error

Signed in (header X-Admin-Token):
  GET  /api/settings/admin     schema + values + sign-in summary
  PUT  /api/settings           { changes: { key: value } }
  POST /api/settings/code      { new_code }
  GET  /api/settings/signins   recent sign-in attempts
  POST /api/settings/signout
  GET  /api/settings/question-tags?set=<id>   tags of a set's questions (for the quiz filter)
  POST /api/settings/sync-key   { key }  kiosk key for the question bank website
  POST /api/settings/sync       { confirm }  Sync now (download questions, send answer totals)
  POST /api/settings/stick      { confirm }  load questions.json from a memory stick
  GET  /api/settings/branches   branches on GitHub (last known) + what this kiosk runs
  POST /api/settings/branches   same, after asking GitHub for the current list
"""

from functools import wraps

from flask import Blueprint, current_app, jsonify, request

from server.config import DATABASE_PATH
from server.database import get_db
from server.services import cloud_sync, question_sets, quiz_engine
from server.services import settings_store as store

settings_bp = Blueprint('settings', __name__)


def require_admin(fn):
    """Route decorator: only for a signed-in settings session."""
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not store.token_valid(request.headers.get('X-Admin-Token')):
            return jsonify({'success': False, 'error': 'Sign in required'}), 401
        return fn(*args, **kwargs)
    return wrapper


def _emit(event, payload):
    socketio = current_app.extensions.get('socketio')
    if socketio:
        socketio.emit(event, payload)


def _log_signin(success, method):
    method = method if method in ('controller', 'keyboard', 'mouse') else 'unknown'
    with get_db() as db:
        db.execute('INSERT INTO admin_signins (success, method) VALUES (?, ?)', (1 if success else 0, method))
        db.commit()


def _signin_summary(db, limit=50):
    rows = db.execute(
        'SELECT id, attempted_at, success, method FROM admin_signins ORDER BY id DESC LIMIT ?', (limit,)
    ).fetchall()
    failed_total = db.execute('SELECT COUNT(*) FROM admin_signins WHERE success = 0').fetchone()[0]
    # Failed attempts since the previous successful sign-in (ignoring the current one)
    successes = db.execute('SELECT id FROM admin_signins WHERE success = 1 ORDER BY id DESC LIMIT 2').fetchall()
    prev_success_id = successes[1]['id'] if len(successes) > 1 else 0
    last_success_id = successes[0]['id'] if successes else None
    failed_since_last = db.execute(
        'SELECT COUNT(*) FROM admin_signins WHERE success = 0 AND id > ? AND id < COALESCE(?, 1e18)',
        (prev_success_id, last_success_id)
    ).fetchone()[0]
    return {
        'failed_total': failed_total,
        'failed_since_last': failed_since_last,
        'recent': [{'at': r['attempted_at'], 'success': bool(r['success']), 'method': r['method']} for r in rows],
    }


@settings_bp.route('', methods=['GET'])
def get_public():
    return jsonify({'success': True, **store.public_doc()})


@settings_bp.route('/signin', methods=['POST'])
def signin():
    data = request.get_json(silent=True) or {}
    method = data.get('method')
    result = store.check_code(data.get('code'))
    if result == 'locked':
        return jsonify({'success': False, 'error': 'Too many wrong codes. Try again shortly.',
                        'locked_seconds': store.lock_remaining()}), 429
    _log_signin(result == 'ok', method)
    if result != 'ok':
        locked = store.lock_remaining()
        return jsonify({'success': False, 'error': 'Incorrect code',
                        'attempts_left': store.attempts_left() if not locked else 0,
                        'locked_seconds': locked}), 401
    with get_db() as db:
        summary = _signin_summary(db, limit=1)
    return jsonify({'success': True, 'token': store.new_token(),
                    'failed_since_last': summary['failed_since_last']})


@settings_bp.route('/signout', methods=['POST'])
def signout():
    store.revoke(request.headers.get('X-Admin-Token'))
    return jsonify({'success': True})


@settings_bp.route('/admin', methods=['GET'])
@require_admin
def get_admin():
    with get_db() as db:
        signins = _signin_summary(db)
    return jsonify({'success': True, 'sections': store.SECTIONS, 'schema': store.SCHEMA,
                    'signins': signins, 'sync': _sync_info(), 'question_sets': question_sets.summary(),
                    **store.public_doc()})


def _sync_info():
    stick = cloud_sync.find_stick_file()
    return {'key_hint': cloud_sync.key_hint(), 'state': cloud_sync.get_state(),
            'stick_file': str(stick) if stick else None}


@settings_bp.route('', methods=['PUT'])
@require_admin
def put_settings():
    data = request.get_json(silent=True) or {}
    changes = data.get('changes') or {}
    new_set = changes.get('quiz.question_set')
    switching = new_set is not None and new_set != question_sets.active_set_id()
    if switching and new_set in question_sets.SETS_BY_ID and not question_sets.load_set(new_set):
        return jsonify({'success': False, 'errors': {
            'quiz.question_set': 'That set has no questions yet' + (' (press Sync now first)' if new_set == 'main' else '')}}), 400
    doc, errors = store.save(changes, updated_by='kiosk')
    if errors:
        return jsonify({'success': False, 'errors': errors}), 400
    if switching:
        summary = question_sets.apply_active()     # the database's active questions become this set
        doc['question_set_applied'] = {k: summary.get(k) for k in ('ok', 'added', 'updated', 'retired', 'reactivated', 'error')}
    elif 'quiz.tag_filter' in changes:
        quiz_engine.reset_deck()         # next round deals from the new choice of questions
    _emit('settings_changed', doc)       # every open kiosk page picks up the new values
    return jsonify({'success': True, **doc})


@settings_bp.route('/code', methods=['POST'])
@require_admin
def change_code():
    data = request.get_json(silent=True) or {}
    problem = store.set_code(data.get('new_code'))
    if problem:
        return jsonify({'success': False, 'error': problem}), 400
    return jsonify({'success': True})


@settings_bp.route('/signins', methods=['GET'])
@require_admin
def get_signins():
    limit = max(1, min(int(request.args.get('limit', 50)), 500))
    with get_db() as db:
        return jsonify({'success': True, **_signin_summary(db, limit)})


@settings_bp.route('/question-tags', methods=['GET'])
@require_admin
def question_tags():
    """Tags of every active question (no question text), so the page can count what a filter keeps."""
    set_id = request.args.get('set') or question_sets.active_set_id()
    if set_id not in question_sets.SETS_BY_ID:
        return jsonify({'success': False, 'error': 'Unknown question set'}), 400
    return jsonify({'success': True, 'set': set_id, 'questions': question_sets.tag_lists(set_id)})


@settings_bp.route('/sync-key', methods=['POST'])
@require_admin
def set_sync_key():
    data = request.get_json(silent=True) or {}
    problem = cloud_sync.set_key(data.get('key'))
    if problem:
        return jsonify({'success': False, 'error': problem}), 400
    return jsonify({'success': True, 'key_hint': cloud_sync.key_hint()})


@settings_bp.route('/sync', methods=['POST'])
@require_admin
def sync_now():
    data = request.get_json(silent=True) or {}
    result = cloud_sync.sync_now(DATABASE_PATH, confirm_big_change=bool(data.get('confirm')))
    if result.get('ok'):
        _emit('questions_changed', {})
    return jsonify({'success': bool(result.get('ok')), **result, 'sync': _sync_info(),
                    'question_sets': question_sets.summary()})


@settings_bp.route('/stick', methods=['POST'])
@require_admin
def load_stick():
    data = request.get_json(silent=True) or {}
    result = cloud_sync.load_from_stick(DATABASE_PATH, confirm_big_change=bool(data.get('confirm')))
    if result.get('ok'):
        _emit('questions_changed', {})
    return jsonify({'success': bool(result.get('ok')), **result, 'question_sets': question_sets.summary()})


@settings_bp.route('/branches', methods=['GET', 'POST'])
@require_admin
def branches():
    from server.services import git_branches
    return jsonify({'success': True, **git_branches.status(refresh=request.method == 'POST')})
