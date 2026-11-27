"""
Question sets: two question files on the kiosk, one of them in use.

  main   Main             data/question_sets/main.json   the real questions: filled by Sync now (or a memory stick)
  test   Test questions   data/questions.json            easy trivia for trying the system

Settings > Quiz Challenge > Question set picks the one in use. Switching runs the
normal question sync on that set's file, so the database's active questions are
always exactly the chosen set.

Nothing is thrown away: every time Main is replaced, the previous file is kept in
data/question_sets/archive/ (main-<date>.json). Older sets from v3.2 (Website,
Original bank, Website backup, Memory stick) were moved there too.

Only answers given while Main is in use are sent to the website
(answer_log.question_set records which set each answer came from).
"""

import json
import os
import shutil
from datetime import datetime
from pathlib import Path

from server.config import DATA_DIR
from server.services import settings_store

SETS_DIR = DATA_DIR / 'question_sets'
ARCHIVE_DIR = SETS_DIR / 'archive'
KEEP_MAIN_COPIES = 30          # older copies of Main kept in the archive

SETS = [
    {'id': 'main', 'name': 'Main', 'file': SETS_DIR / 'main.json',
     'about': 'The real questions. Filled by Sync now from the website (or from a memory stick); '
              'answers to it are sent to the website.'},
    {'id': 'test', 'name': 'Test questions', 'file': DATA_DIR / 'questions.json',
     'about': 'Easy trivia for trying out the kiosk. Answers are never sent anywhere.'},
]
SETS_BY_ID = {s['id']: s for s in SETS}
UPLOAD_SET = 'main'


def _migrate_old_sets():
    """v3.1/v3.2 sets -> Main + archive. Runs once; never deletes anything."""
    main = SETS_BY_ID['main']['file']
    old = [
        ('website', SETS_DIR / 'website.json'),
        ('backup', SETS_DIR / 'backup.json'),
        ('stick', SETS_DIR / 'stick.json'),
        ('synced', DATA_DIR / 'questions_synced.json'),
    ]
    present = [(name, p) for name, p in old if p.exists()]
    if not present:
        return
    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    if not main.exists():
        # Prefer the curated backup (360 questions) over the 18-question website sync
        for pick in ('backup', 'website', 'synced', 'stick'):
            src = dict(present).get(pick)
            if src:
                shutil.copy2(src, main)
                break
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    for name, p in present:
        os.replace(p, ARCHIVE_DIR / f'{name}-{stamp}.json')


def set_file(set_id) -> Path:
    _migrate_old_sets()
    return SETS_BY_ID[set_id]['file']


def active_set_id() -> str:
    sid = settings_store.get('quiz.question_set')
    return sid if sid in SETS_BY_ID else 'main'


def active_file() -> Path:
    return set_file(active_set_id())


def load_set(set_id):
    """The set's questions as a list (empty if the file is missing or unreadable)."""
    path = set_file(set_id)
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return []
    qs = data.get('questions') if isinstance(data, dict) else data
    return qs if isinstance(qs, list) else []


def save_set(set_id, file_data):
    """Replace a set's file. The old Main is copied to the archive first."""
    path = set_file(set_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    if set_id == 'main' and path.exists():
        ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copy2(path, ARCHIVE_DIR / f"main-{datetime.now().strftime('%Y%m%d-%H%M%S')}.json")
        copies = sorted(ARCHIVE_DIR.glob('main-*.json'))
        for old in copies[:-KEEP_MAIN_COPIES]:
            old.unlink()
    tmp = path.with_suffix('.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(file_data, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def summary():
    """For the settings page: every set with how many playable questions it has."""
    out = []
    for s in SETS:
        qs = load_set(s['id'])
        active = sum(1 for q in qs if isinstance(q, dict) and q.get('status', 'active') == 'active')
        out.append({'id': s['id'], 'name': s['name'], 'about': s['about'], 'count': active,
                    'exists': set_file(s['id']).exists()})
    return out


def tag_lists(set_id):
    """Tags of each playable question in a set: [{type: [values]}] (for the quiz filter)."""
    from server.services.question_bank import normalize_tags
    return [normalize_tags(q.get('tags') or {}) for q in load_set(set_id)
            if isinstance(q, dict) and q.get('status', 'active') == 'active']


def apply_active():
    """Make the database's active questions match the set in use."""
    from server.services import question_bank, quiz_engine
    summary_ = question_bank.sync_questions(active_file())
    quiz_engine.reset_deck()
    return summary_
