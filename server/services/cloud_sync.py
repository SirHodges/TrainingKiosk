"""
Sync with the question bank website (OPSTraining.ca, /api/kiosk-feed).

The kiosk is offline most of the time. When it has internet (a phone hotspot
while someone works on it), an admin presses Settings > Question Bank > Sync now:

  1. Download: GET /api/kiosk-feed/export -> the approved questions, saved as
     the Website question set (data/question_sets/website.json). If the Website
     set is the one in use, the quiz switches to the new questions straight away.
  2. Upload (if "Send answer totals" is on): per-question totals of the answers
     given while the Website set was in use that the website hasn't counted
     yet. Totals only: no player details or OASIS numbers ever leave the kiosk.
     Answers from the test sets are never sent.

Upload is safe to repeat: each request covers answer-log rows after the
website's last counted row for this kiosk, and the website refuses anything
that doesn't follow on, so nothing is counted twice.

The kiosk key is kept in data/sync_key.json (not in settings.json, never sent
to the browser).
"""

import json
import os
import shutil
import sqlite3
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from server.config import DATA_DIR
from server.services import question_sets
from server.services import settings_store

KEY_FILE = DATA_DIR / 'sync_key.json'
STATE_FILE = DATA_DIR / 'sync_state.json'
GAME_MODULE = 'quiz_challenge'
MAX_ITEMS = 40          # questions per results request (the website's limit)
MAX_ROWS = 2000         # answer-log rows per results request
TIMEOUT = 25            # seconds per request
# Ask before a download that would retire more than this share of the active questions
RETIRE_WARN_SHARE = 0.25

_lock = threading.Lock()


class SyncError(Exception):
    pass


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


# ---------------------------------------------------------------------------
# Key and state files
# ---------------------------------------------------------------------------

def _read_json(path, default):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write_json(path, data):
    tmp = path.with_suffix(path.suffix + '.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def get_key():
    return (_read_json(KEY_FILE, {}) or {}).get('key') or ''


def set_key(key):
    key = str(key or '').strip()
    if key and (len(key) < 8 or len(key) > 200 or any(c.isspace() for c in key)):
        return 'The key should be 8 to 200 characters with no spaces.'
    if key:
        _write_json(KEY_FILE, {'key': key, 'set_at': _now_iso()})
        try:
            os.chmod(KEY_FILE, 0o600)
        except OSError:
            pass
    elif KEY_FILE.exists():
        KEY_FILE.unlink()
    return None


def key_hint():
    """Last 4 characters only, so the page can show which key is set."""
    k = get_key()
    return ('…' + k[-4:]) if k else ''


def get_state():
    return _read_json(STATE_FILE, {}) or {}


def _save_state(update):
    state = get_state()
    state.update(update)
    _write_json(STATE_FILE, state)
    return state


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

def _request(method, path, body=None, query=''):
    base = settings_store.get('sync.site_url').rstrip('/')
    key = get_key()
    if not key:
        raise SyncError('No kiosk key yet. Paste it in Settings > Question Bank first.')
    url = f"{base}/api/kiosk-feed/{path}{query}"
    data = json.dumps(body).encode('utf-8') if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        'Authorization': f'Bearer {key}',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': 'TrainingKiosk',
    })
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
            return res.status, json.loads(res.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode('utf-8'))
        except ValueError:
            payload = {}
        if e.code == 401:
            raise SyncError('The website didn\'t accept the kiosk key. Check it in Settings > Question Bank.')
        if e.code == 409:
            return e.code, payload
        raise SyncError(payload.get('error') or f'The website answered {e.code}.')
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        reason = getattr(e, 'reason', e)
        raise SyncError(f'Could not reach {base}. Is the hotspot on? ({reason})')
    except ValueError:
        raise SyncError('The website sent something that isn\'t JSON. Check the website address.')


# ---------------------------------------------------------------------------
# Download questions
# ---------------------------------------------------------------------------

def _active_ids(db):
    return {r[0] for r in db.execute("SELECT id FROM questions WHERE COALESCE(status, 'active') = 'active'")}


def _check_file(data):
    if not isinstance(data, dict) or data.get('format') != 'trainingkiosk-questions' or not isinstance(data.get('questions'), list):
        raise SyncError('The website didn\'t send a question file.')
    active = [q for q in data['questions'] if isinstance(q, dict) and q.get('status', 'active') == 'active']
    if not active:
        raise SyncError('The website has no approved questions, so nothing was changed.')
    return active


def preview_download(file_data, db, set_id):
    """What a download would do to the questions in use, before doing it."""
    active = _check_file(file_data)
    new_ids = {str(q.get('id')) for q in active}
    if question_sets.active_set_id() != set_id:
        # Not the set in use: nothing playable changes, so there's nothing to warn about
        return {'active_in_file': len(new_ids), 'active_now': 0, 'new': len(new_ids), 'would_retire': 0, 'big_change': False}
    current = _active_ids(db)
    retire = current - new_ids
    return {
        'active_in_file': len(new_ids),
        'active_now': len(current),
        'new': len(new_ids - current),
        'would_retire': len(retire),
        'big_change': bool(current) and len(retire) > RETIRE_WARN_SHARE * len(current),
    }


def _file_counts(file_data, set_id):
    """What changed in a set's file (used when the set isn't the one in use)."""
    old = {str(q.get('id')): q for q in question_sets.load_set(set_id) if isinstance(q, dict)}
    new = {str(q.get('id')): q for q in file_data['questions'] if isinstance(q, dict)}
    act = lambda q: q.get('status', 'active') == 'active'
    keyf = lambda q: json.dumps({k: q.get(k) for k in ('question', 'answers', 'correct', 'tags', 'explanation', 'reference', 'media')}, sort_keys=True)
    return {
        'added': sum(1 for i, q in new.items() if act(q) and (i not in old or not act(old[i]))),
        'updated': sum(1 for i, q in new.items() if act(q) and i in old and act(old[i]) and keyf(q) != keyf(old[i])),
        'retired': sum(1 for i, q in old.items() if act(q) and (i not in new or not act(new[i]))),
        'invalid': 0, 'ok': True,
    }


def _apply_questions(file_data, set_id):
    """Save into a question set; if it's the set in use, bring the database in line too."""
    in_use = question_sets.active_set_id() == set_id
    counts = None if in_use else _file_counts(file_data, set_id)
    question_sets.save_set(set_id, file_data)
    if in_use:
        summary = question_sets.apply_active()
        summary['applied'] = True
        return summary
    counts['applied'] = False
    return counts


# ---------------------------------------------------------------------------
# Upload answer totals
# ---------------------------------------------------------------------------

def _totals(rows):
    """Same totals as the website's CSV import: skips counted apart, time and picks for answers only."""
    per = {}
    for r in rows:
        t = per.setdefault(r['question_id'], {'id': r['question_id'], 'answered': 0, 'correct': 0,
                                             'skipped': 0, 'total_ms': 0, 'picks': {}})
        if r['skipped']:
            t['skipped'] += 1
            continue
        t['answered'] += 1
        if r['correct']:
            t['correct'] += 1
        ms = r['time_to_answer_ms'] or 0
        if 0 < ms < 600000:
            t['total_ms'] += int(ms)
        if r['answer_text']:
            t['picks'][r['answer_text']] = t['picks'].get(r['answer_text'], 0) + 1
    return list(per.values())


def _chunks(rows):
    """Split rows (in id order) so each chunk has at most MAX_ITEMS questions and MAX_ROWS rows."""
    chunk, ids = [], set()
    for r in rows:
        if r['question_id'] not in ids and len(ids) >= MAX_ITEMS or len(chunk) >= MAX_ROWS:
            yield chunk
            chunk, ids = [], set()
        chunk.append(r)
        ids.add(r['question_id'])
    if chunk:
        yield chunk


def upload_results(db, kiosk):
    status, info = _request('GET', 'status', query='?kiosk=' + urllib.request.quote(kiosk))
    start = int(info.get('last_row_id') or 0)
    max_id = db.execute('SELECT COALESCE(MAX(id), 0) FROM answer_log').fetchone()[0]
    if start > max_id:
        # The website has counted further than this kiosk's log goes (a different kiosk with the same
        # name, or this kiosk's database was replaced). Sending would mix the two up.
        raise SyncError(f'The website has already counted answers up to row {start} for "{kiosk}", but this '
                        f'kiosk only has {max_id}. Give this kiosk a different name in Settings > Question Bank.')
    rows = [dict(r) for r in db.execute(
        "SELECT id, question_id, correct, skipped, time_to_answer_ms, answer_text FROM answer_log "
        # Only answers given while the Website set was in use (test play, and anything from
        # before question sets, is never sent; the marker still moves past it)
        "WHERE id > ? AND COALESCE(game_module, ?) = ? AND question_set = ? AND question_id IS NOT NULL ORDER BY id",
        (start, GAME_MODULE, GAME_MODULE, question_sets.UPLOAD_SET))]
    sent_rows = sent_questions = 0
    frm = start
    for chunk in _chunks(rows):
        last = chunk[-1]['id']
        code, res = _request('POST', 'results', body={
            'kiosk': kiosk, 'from_row_id': frm, 'last_row_id': last, 'rows': len(chunk), 'items': _totals(chunk)})
        if code == 409:
            raise SyncError('The website\'s count moved on while sending. Press Sync now again.')
        frm = last
        sent_rows += len(chunk)
        sent_questions += int(res.get('saved') or 0)
    # Rows from other games still move the marker on, so they aren't looked at again
    if max_id > frm:
        code, res = _request('POST', 'results', body={
            'kiosk': kiosk, 'from_row_id': frm, 'last_row_id': max_id, 'rows': 0, 'items': []})
        if code == 409:
            raise SyncError('The website\'s count moved on while sending. Press Sync now again.')
    return {'answers_sent': sent_rows, 'questions_with_answers': sent_questions, 'up_to_row': max(max_id, start)}


# ---------------------------------------------------------------------------
# Sync now
# ---------------------------------------------------------------------------

def sync_now(db_path, confirm_big_change=False, auto=False):
    """Runs a sync. Returns a result dict; raises nothing (errors are in the result)."""
    if not _lock.acquire(blocking=False):
        return {'ok': False, 'error': 'A sync is already running.'}
    result = {'ok': False, 'at': _now_iso(), 'questions': None, 'results': None, 'auto': auto}
    try:
        db = sqlite3.connect(db_path)
        db.row_factory = sqlite3.Row
        try:
            # 1. Questions
            status, file_data = _request('GET', 'export')
            preview = preview_download(file_data, db, question_sets.UPLOAD_SET)
            if preview['big_change'] and not confirm_big_change:
                result.update(needs_confirm=True, preview=preview,
                              error=f"This download would retire {preview['would_retire']} of the "
                                    f"{preview['active_now']} questions on the kiosk. Sync anyway?")
                return result
            db.close()
            db = None
            summary = _apply_questions(file_data, question_sets.UPLOAD_SET)
            if not summary.get('ok'):
                raise SyncError('The downloaded file couldn\'t be loaded: ' + str(summary.get('error')))
            result['questions'] = {k: summary.get(k) for k in ('added', 'updated', 'unchanged', 'retired', 'reactivated', 'applied')}
            result['questions']['invalid'] = len(summary.get('invalid') or [])
            result['questions']['active'] = preview['active_in_file']

            # 2. Answer totals
            if settings_store.get('sync.upload_results'):
                db = sqlite3.connect(db_path)
                db.row_factory = sqlite3.Row
                result['results'] = upload_results(db, settings_store.get('sync.kiosk_name'))
            else:
                result['results'] = {'skipped': 'Send answer totals is off'}
            result['ok'] = True

            # 3. GeoGame location list (its own module; a problem there never fails the sync)
            try:
                from server.services import geo_locations
                result['geo'] = geo_locations.pull_from_website()
            except Exception as e:
                result['geo'] = {'ok': False, 'error': str(e)}
        finally:
            if db is not None:
                db.close()
    except SyncError as e:
        result['error'] = str(e)
    except Exception as e:  # keep the kiosk running whatever happens
        result['error'] = f'Sync failed: {e}'
    finally:
        _lock.release()
        if not result.get('needs_confirm') or auto:
            # (an automatic sync that needs a decision is shown on the settings page until someone presses Sync now)
            _save_state({'last': result, **({'last_ok': result} if result['ok'] else {})})
    return result


# ---------------------------------------------------------------------------
# Automatic sync: whenever the kiosk finds the internet, at most once an hour
# ---------------------------------------------------------------------------

AUTO_CHECK_SECONDS = 300
AUTO_MIN_GAP_SECONDS = 3600


def _site_reachable():
    import socket
    from urllib.parse import urlparse
    u = urlparse(settings_store.get('sync.site_url'))
    port = u.port or (443 if u.scheme == 'https' else 80)
    try:
        with socket.create_connection((u.hostname, port), timeout=4):
            return True
    except OSError:
        return False


def _seconds_since(iso):
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(iso)).total_seconds()
    except (TypeError, ValueError):
        return float('inf')


def _auto_loop(db_path):
    import time
    time.sleep(60)
    while True:
        try:
            if settings_store.get('sync.auto') and get_key():
                last = get_state().get('last') or {}
                if _seconds_since(last.get('at')) > AUTO_MIN_GAP_SECONDS and _site_reachable():
                    res = sync_now(db_path, auto=True)
                    print(f"Automatic sync: {'ok' if res.get('ok') else res.get('error')}", flush=True)
        except Exception as e:      # never let this thread die
            print(f'Automatic sync error: {e}', flush=True)
        time.sleep(AUTO_CHECK_SECONDS)


def start_auto_sync(db_path):
    threading.Thread(target=_auto_loop, args=(db_path,), daemon=True, name='auto-sync').start()


# ---------------------------------------------------------------------------
# Memory stick
# ---------------------------------------------------------------------------

def find_stick_file():
    """A questions.json on a memory stick (top folder or its content folder)."""
    for root in (Path('/media/paramedictraining'), Path('/media/pi')):
        if not root.exists():
            continue
        for stick in sorted(root.iterdir()):
            for cand in (stick / 'questions.json', stick / 'content' / 'questions.json'):
                if cand.is_file():
                    return cand
    return None


def load_from_stick(db_path, confirm_big_change=False):
    path = find_stick_file()
    if not path:
        return {'ok': False, 'error': 'No questions.json found on a memory stick (top folder or content folder).'}
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        if isinstance(data, list):   # old style: a plain list
            data = {'format': 'trainingkiosk-questions', 'format_version': 1, 'questions': data}
        db = sqlite3.connect(db_path)
        db.row_factory = sqlite3.Row
        try:
            preview = preview_download(data, db, question_sets.UPLOAD_SET)
        finally:
            db.close()
        if preview['big_change'] and not confirm_big_change:
            return {'ok': False, 'needs_confirm': True, 'preview': preview, 'file': str(path),
                    'error': f"This file would retire {preview['would_retire']} of the {preview['active_now']} "
                             f"questions on the kiosk. Load it anyway?"}
        summary = _apply_questions(data, question_sets.UPLOAD_SET)
        if not summary.get('ok'):
            return {'ok': False, 'error': 'The file couldn\'t be loaded: ' + str(summary.get('error'))}
        q = {k: summary.get(k) for k in ('added', 'updated', 'unchanged', 'retired', 'reactivated', 'applied')}
        q['invalid'] = len(summary.get('invalid') or [])
        q['active'] = preview['active_in_file']
        return {'ok': True, 'file': str(path), 'questions': q}
    except SyncError as e:
        return {'ok': False, 'error': str(e)}
    except (OSError, ValueError) as e:
        return {'ok': False, 'error': f'Could not read {path}: {e}'}
