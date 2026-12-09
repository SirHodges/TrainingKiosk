"""
Kiosk settings and the admin sign-in code.

All settings live in ONE JSON document (data/settings.json). Every setting is
described once in SCHEMA below (type, default, limits, label, help text): the
server uses it to validate changes and the settings page is built from it.

The document carries a version number and a last-changed time so a future
cloud sync can tell which copy is newer.

The admin code (a sequence of A/B/X/Y presses, default ABXY) is stored hashed
in data/admin_auth.json, separate from the settings so it never gets synced.
"""

import hashlib
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timezone

from server.config import (DATA_DIR, DEAL_SIZE, MAX_SCORES, NEW_CONTENT_DAYS,
                           SCORE_EXPIRY_DAYS)

SETTINGS_FILE = DATA_DIR / 'settings.json'
AUTH_FILE = DATA_DIR / 'admin_auth.json'
SCHEMA_ID = 1

# ---------------------------------------------------------------------------
# Schema: every setting the kiosk knows about
# ---------------------------------------------------------------------------

SECTIONS = [
    {'id': 'stats', 'title': 'Stats'},
    {'id': 'kiosk', 'title': 'Kiosk'},
    {'id': 'quiz', 'title': 'Quiz Challenge'},
    {'id': 'geo', 'title': 'GeoGame'},
    {'id': 'leaderboard', 'title': 'Leaderboard'},
    {'id': 'skillplayer', 'title': 'SkillPlayer'},
    {'id': 'sync', 'title': 'Question Bank'},
    {'id': 'system', 'title': 'System'},
]


def _setting(key, type_, default, label, help_text='', **limits):
    return {'key': key, 'section': key.split('.')[0], 'type': type_, 'default': default,
            'label': label, 'help': help_text, **limits}


SCHEMA = [
    # Kiosk
    _setting('kiosk.home_title', 'text', 'Training Kiosk', 'Home screen title',
             'The big title on the home screen.', max_length=40),
    _setting('kiosk.idle_minutes', 'int', 3, 'Return to home after',
             'With no mouse, keyboard or controller input for this long, the kiosk goes back to the home screen.',
             min=1, max=60, unit='min'),
    _setting('kiosk.idle_pdf_minutes', 'int', 10, '...while a PDF is open',
             'Longer, because scrolling inside a PDF bulletin cannot be detected.', min=1, max=120, unit='min'),
    _setting('kiosk.idle_warning_seconds', 'int', 15, 'Countdown warning',
             'How long the "Returning to the home screen" countdown shows before going home.',
             min=5, max=60, unit='s'),
    _setting('kiosk.asteroids_enabled', 'bool', True, 'Hidden Asteroids game',
             'The Konami code on a controller opens it.'),
    _setting('kiosk.christmas_cheer', 'bool', False, 'Christmas cheer',
             'Holiday theme: falling snow, twinkling lights, a Santa hat and red, green and gold colours. '
             'Turn it off after the holidays.'),
    _setting('kiosk.sounds', 'bool', True, 'Sound effects',
             'Short, quiet sounds for menus and games (quiz chimes, countdown, GeoGame, Asteroids). '
             'Video sound in SkillPlayer is not affected.'),
    _setting('kiosk.volume_percent', 'int', 50, 'Sound volume',
             'Volume for the sound effects and quiz chime.', min=0, max=100, unit='%'),

    # Quiz Challenge
    _setting('quiz.round_seconds', 'int', 60, 'Round length',
             'Starting clock for each round.', min=20, max=300, unit='s'),
    _setting('quiz.max_seconds', 'int', 120, 'Clock can grow to',
             'Bonus time cannot push the clock past this. Must be at least the round length.',
             min=30, max=600, unit='s'),
    _setting('quiz.correct_bonus_seconds', 'int', 2, 'Correct answer bonus',
             'Time added for each correct answer.', min=0, max=10, unit='s'),
    _setting('quiz.wrong_penalty_seconds', 'int', 5, 'Wrong answer penalty',
             '1-player only. In 2-player, a wrong answer locks that player out instead.', min=0, max=30, unit='s'),
    _setting('quiz.skip_penalty_seconds', 'int', 1, 'Skip penalty',
             '1-player only.', min=0, max=10, unit='s'),
    _setting('quiz.questions_per_round', 'int', DEAL_SIZE, 'Questions per round',
             'The round also ends early when these run out.', min=5, max=100),
    _setting('quiz.streak_min', 'int', 3, 'Streak shows from',
             'Correct answers in a row before the streak badge appears.', min=2, max=10, unit='in a row'),
    _setting('quiz.lockout_seconds', 'int', 3, '2-player lockout',
             'How long a player is locked out after a wrong answer.', min=1, max=10, unit='s'),
    _setting('quiz.steal_seconds', 'int', 4, '2-player steal window',
             'Time the other player gets to answer after a skip.', min=2, max=15, unit='s'),
    _setting('quiz.end_return_seconds', 'int', 60, 'End screen returns to start after',
             'Paused while someone is typing a leaderboard name.', min=10, max=300, unit='s'),

    # GeoGame (the distances and points are the things to tune in playtesting)
    _setting('geo.rounds', 'int', 5, 'Locations per game',
             'How many places each game asks for.', min=3, max=20),
    _setting('geo.guess_seconds', 'int', 25, 'Time to guess',
             'Clock for each guess on the whole-city map.', min=5, max=90, unit='s'),
    _setting('geo.after_first_seconds', 'int', 5, '2-player: time left after the first lock-in',
             'Once one player locks in, the other has at most this long. 0 leaves the clock alone.',
             min=0, max=30, unit='s'),
    _setting('geo.zoom_seconds', 'int', 15, 'Time for a zoomed-in guess',
             'Clock for the second chance (and for a steal).', min=5, max=60, unit='s'),
    _setting('geo.hit_radius_m', 'int', 400, 'Direct hit within',
             'A guess this close to the place scores full points. A location can set its own '
             'distance for big targets (radius_m in the list).', min=50, max=3000, unit='m'),
    _setting('geo.near_radius_m', 'int', 3000, 'Near miss within',
             'A guess this close (but not a direct hit) earns a zoomed-in second chance. '
             'Must be bigger than the direct hit distance.', min=300, max=15000, unit='m'),
    _setting('geo.zoom_points_percent', 'int', 50, 'Second chance is worth',
             'Share of the location\'s points for a direct hit on the zoomed-in map.', min=10, max=100, unit='%'),
    _setting('geo.steal_points_percent', 'int', 30, '2-player steal is worth',
             'Share of the points when the other player gets it right after a missed second chance.',
             min=10, max=100, unit='%'),
    _setting('geo.speed_bonus_percent', 'int', 20, '2-player speed bonus',
             'Extra points for the first player to lock in a direct hit.', min=0, max=100, unit='%'),
    _setting('geo.reticle_speed_percent', 'int', 100, 'Controller aiming speed',
             'How fast the crosshair moves with the d-pad. It starts slow and speeds up while held.',
             min=40, max=250, unit='%'),
    _setting('geo.show_community_names', 'bool', True, 'Show community names',
             'Labels like Kanata, Barrhaven and Orléans on the map. Street names are never shown.'),
    _setting('geo.aerial_photos', 'bool', True, 'Use aerial photos',
             'Show Ontario air photos instead of the drawn map, when the photo file is on the kiosk '
             '(see Status above). Without the file the drawn map is used either way.'),
    _setting('geo.photo_roads', 'bool', True, 'Draw roads over the photos',
             'Faint road lines and highway numbers on top of the photos, to help find your way when zoomed out.'),
    _setting('geo.use_trial_list', 'bool', False, 'Use the trial location list',
             'Normally the game uses the list downloaded from the website once it has enough places. '
             'Turn this on to play the built-in trial list instead.'),

    # Leaderboard
    _setting('leaderboard.size', 'int', MAX_SCORES, 'Scores shown',
             'How many top scores the leaderboard lists.', min=3, max=50),
    _setting('leaderboard.expiry_days', 'int', SCORE_EXPIRY_DAYS, 'Scores expire after',
             'Older scores drop off the leaderboard. They stay in the database.', min=1, max=365, unit='days'),

    # SkillPlayer
    _setting('skillplayer.new_badge_days', 'int', NEW_CONTENT_DAYS, 'NEW badge lasts',
             'Files added or changed within this many days show a NEW badge. 0 turns badges off.',
             min=0, max=90, unit='days'),
    _setting('skillplayer.default_category', 'text', 'Skills', 'Opens on category',
             'Folder name on the content stick to show first.', max_length=60),

    # Which questions the quiz uses (shown in the Quiz Challenge section)
    _setting('quiz.question_set', 'set', 'main', 'Question set',
             'Which questions the quiz uses. Main is the real set (filled by Sync now, and the only one whose '
             'answers are sent to the website); Test questions are for trying things out.'),
    _setting('quiz.tag_filter', 'tagmap', {}, 'Questions to use',
             'Leave everything unticked to use every question in the set. Ticked tags of the same kind are '
             'either/or (cardiac OR trauma); different kinds must all match (scope pcp AND topic cardiac). '
             'A question tagged "all" counts for every choice of that kind. Each set keeps its own choice.'),

    # Question bank website (OPSTraining.ca). The kiosk key itself is kept apart, in data/sync_key.json.
    _setting('sync.site_url', 'url', 'https://opstraining.ca', 'Question bank website',
             'Where Sync now downloads questions from and sends answer totals to.', max_length=200),
    _setting('sync.kiosk_name', 'text', 'HQ Kiosk', 'This kiosk\'s name',
             'How this kiosk is listed on the website\'s Kiosk results page.', max_length=40),
    _setting('sync.auto', 'bool', True, 'Sync automatically',
             'When the kiosk finds the internet (e.g. the hotspot is on), it syncs on its own, at most once an hour. '
             'It never makes a big change without asking: those wait for Sync now.'),
    _setting('sync.upload_results', 'bool', True, 'Send answer totals',
             'Per-question totals only (right, wrong, skipped, time). Turn off on a test or prototype kiosk '
             'so practice answers don\'t count.'),

    # Updates
    _setting('system.update_branch', 'branch', 'main', 'Update from branch',
             'Update & Reboot installs this branch from GitHub. Keep "main" on the kiosk in use; '
             'pick a test branch (like geogame) to try new features. Update & Reboot saves your choice first.',
             max_length=60),
]

SCHEMA_BY_KEY = {s['key']: s for s in SCHEMA}

# ---------------------------------------------------------------------------
# Settings document
# ---------------------------------------------------------------------------

_lock = threading.RLock()
_doc = None


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _defaults():
    return {s['key']: s['default'] for s in SCHEMA}


def _write_json(path, data):
    """Write atomically so a power cut can't leave a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


def _load():
    global _doc
    with _lock:
        if _doc is not None:
            return _doc
        doc = {'schema': SCHEMA_ID, 'version': 0, 'updated_at': None, 'updated_by': None, 'values': {}}
        try:
            with open(SETTINGS_FILE, encoding='utf-8') as f:
                stored = json.load(f)
            if isinstance(stored, dict):
                doc.update({k: stored.get(k, doc[k]) for k in ('version', 'updated_at', 'updated_by')})
                doc['values'] = stored.get('values', {}) or {}
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as e:
            print(f"Settings file unreadable, using defaults: {e}", flush=True)

        # Keep only known settings; anything missing or invalid falls back to its default
        values = _defaults()
        clean, _errors = validate(doc['values'], base=values)
        values.update(clean)
        doc['values'] = values
        _doc = doc
        return _doc


def get(key):
    return _load()['values'].get(key, SCHEMA_BY_KEY[key]['default'])


def public_doc():
    """Values the kiosk page needs (nothing secret)."""
    doc = _load()
    return {'values': dict(doc['values']), 'version': doc['version'], 'updated_at': doc['updated_at']}


# Kept in step with server/services/question_sets.py (not imported here to avoid an import loop)
QUESTION_SET_IDS = ('main', 'test')


def _clean_tag_filter(value):
    """A list of 'type:value' tags, lower case, no repeats."""
    if not isinstance(value, list):
        raise ValueError('Must be a list of tags')
    out = []
    for item in value[:200]:
        item = str(item).strip().lower()
        t, sep, v = item.partition(':')
        if not sep or not t.strip() or not v.strip():
            raise ValueError(f'Not a tag: {item[:40]}')
        item = f'{t.strip()}:{v.strip()}'
        if item not in out:
            out.append(item)
    return sorted(out)


def validate(changes, base=None):
    """Returns (clean_values, errors). Unknown keys are reported as errors."""
    clean, errors = {}, {}
    for key, value in (changes or {}).items():
        spec = SCHEMA_BY_KEY.get(key)
        if not spec:
            errors[key] = 'Unknown setting'
            continue
        t = spec['type']
        try:
            if t == 'int':
                if isinstance(value, bool):
                    raise ValueError
                v = int(value)
                if 'min' in spec and v < spec['min']:
                    raise ValueError(f"Must be at least {spec['min']}")
                if 'max' in spec and v > spec['max']:
                    raise ValueError(f"Must be at most {spec['max']}")
            elif t == 'bool':
                if not isinstance(value, bool):
                    raise ValueError('Must be on or off')
                v = value
            elif t == 'tagmap':
                if not isinstance(value, dict):
                    raise ValueError('Must be tags per question set')
                v = {}
                for set_id, tags in value.items():
                    if set_id not in QUESTION_SET_IDS:
                        raise ValueError(f'Unknown question set: {set_id}')
                    tags = _clean_tag_filter(tags)
                    if tags:
                        v[set_id] = tags
            elif t == 'set':
                v = str(value)
                if v not in QUESTION_SET_IDS:
                    raise ValueError('Unknown question set')
            else:  # text, url, branch
                v = str(value).strip()
                if not v:
                    raise ValueError('Cannot be empty')
                if len(v) > spec.get('max_length', 200):
                    raise ValueError(f"At most {spec.get('max_length', 200)} characters")
                if t == 'url' and not re.match(r'^https?://[^\s/]+(/\S*)?$', v):
                    raise ValueError('Must start with https://')
                if t == 'url':
                    v = v.rstrip('/')
                if t == 'branch' and not re.match(r'^[A-Za-z0-9][A-Za-z0-9._/-]*$', v):
                    raise ValueError('Letters, numbers and . _ / - only')
            clean[key] = v
        except (TypeError, ValueError) as e:
            errors[key] = str(e) or 'Not a valid value'

    # Cross-field rule: the clock cap must be at least the round length
    merged = dict(base if base is not None else _load()['values'])
    merged.update(clean)
    if merged.get('quiz.max_seconds', 0) < merged.get('quiz.round_seconds', 0):
        errors['quiz.max_seconds'] = 'Must be at least the round length'
        clean.pop('quiz.max_seconds', None)
        clean.pop('quiz.round_seconds', None)
    if merged.get('geo.near_radius_m', 1) <= merged.get('geo.hit_radius_m', 0):
        errors['geo.near_radius_m'] = 'Must be bigger than the direct hit distance'
        clean.pop('geo.near_radius_m', None)
        clean.pop('geo.hit_radius_m', None)
    return clean, errors


def save(changes, updated_by='kiosk'):
    """Validate and save. Returns (public_doc, errors). Nothing is saved if any value is invalid."""
    with _lock:
        doc = _load()
        clean, errors = validate(changes)
        if errors:
            return None, errors
        if not clean:
            return public_doc(), {}
        doc['values'].update(clean)
        doc['version'] = int(doc.get('version') or 0) + 1
        doc['updated_at'] = _now_iso()
        doc['updated_by'] = updated_by
        _write_json(SETTINGS_FILE, {'schema': SCHEMA_ID, **doc})
        return public_doc(), {}


# ---------------------------------------------------------------------------
# Admin code (A/B/X/Y sequence), sign-in tokens and lockout
# ---------------------------------------------------------------------------

DEFAULT_CODE = 'ABXY'
CODE_LETTERS = set('ABXY')
CODE_MIN, CODE_MAX = 4, 8
MAX_FAILS = 5            # wrong codes in a row before a lockout
LOCK_SECONDS = 60
TOKEN_TTL = 15 * 60      # signed-in session lasts 15 min after the last action

_tokens = {}             # token -> expiry time
_fail_streak = 0
_locked_until = 0.0


def _hash(code, salt):
    return hashlib.sha256((salt + code).encode('utf-8')).hexdigest()


def _load_auth():
    with _lock:
        try:
            with open(AUTH_FILE, encoding='utf-8') as f:
                auth = json.load(f)
            if auth.get('hash') and auth.get('salt'):
                return auth
        except (OSError, ValueError):
            pass
        salt = secrets.token_hex(16)
        auth = {'salt': salt, 'hash': _hash(DEFAULT_CODE, salt), 'changed_at': None}
        _write_json(AUTH_FILE, auth)
        return auth


def normalize_code(code):
    return ''.join(ch for ch in str(code or '').upper() if not ch.isspace())


def code_problem(code):
    """Returns an error message if this can't be used as a code, else None."""
    if not code or any(ch not in CODE_LETTERS for ch in code):
        return 'Use only the letters A, B, X and Y'
    if not CODE_MIN <= len(code) <= CODE_MAX:
        return f'Use {CODE_MIN} to {CODE_MAX} presses'
    return None


def lock_remaining():
    return max(0, int(round(_locked_until - time.time())))


def check_code(code):
    """Returns 'ok', 'wrong' or 'locked'. Applies the lockout."""
    global _fail_streak, _locked_until
    with _lock:
        if lock_remaining() > 0:
            return 'locked'
        auth = _load_auth()
        if secrets.compare_digest(_hash(normalize_code(code), auth['salt']), auth['hash']):
            _fail_streak = 0
            return 'ok'
        _fail_streak += 1
        if _fail_streak >= MAX_FAILS:
            _locked_until = time.time() + LOCK_SECONDS
            _fail_streak = 0
        return 'wrong'


def attempts_left():
    return MAX_FAILS - _fail_streak


def set_code(new_code):
    code = normalize_code(new_code)
    problem = code_problem(code)
    if problem:
        return problem
    with _lock:
        salt = secrets.token_hex(16)
        _write_json(AUTH_FILE, {'salt': salt, 'hash': _hash(code, salt), 'changed_at': _now_iso()})
    return None


def new_token():
    token = secrets.token_urlsafe(24)
    with _lock:
        _tokens[token] = time.time() + TOKEN_TTL
    return token


def token_valid(token):
    """True if signed in. Each use pushes the expiry back (sliding session)."""
    if not token:
        return False
    with _lock:
        exp = _tokens.get(token)
        if not exp or exp < time.time():
            _tokens.pop(token, None)
            return False
        _tokens[token] = time.time() + TOKEN_TTL
        return True


def revoke(token):
    with _lock:
        _tokens.pop(token, None)
