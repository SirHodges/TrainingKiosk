"""
Question sets: several question files on the kiosk, one of them in use.

  website   Website (OPSTraining.ca)  data/question_sets/website.json  filled by Sync now only
  test      Test questions            data/questions.json              easy trivia for trying the system
  original  Original bank (Oct 2026)  data/questions_real.json         the 498-question bank from before the website
  backup    Website backup (27 Nov)   data/question_sets/backup.json   sorted from the website's 27 Nov backup
  stick     Memory stick              data/question_sets/stick.json    the last questions.json loaded from a stick

Settings > Quiz Challenge > Question set picks the one in use. Switching runs the
normal question sync on that set's file, so the database's active questions are
always exactly the chosen set (the others are kept as files and nothing is deleted).

Only answers given while the Website set is in use are sent to the website
(answer_log.question_set records which set each answer came from).
"""

import json
import os
from pathlib import Path

from server.config import DATA_DIR
from server.services import settings_store

SETS_DIR = DATA_DIR / 'question_sets'
LEGACY_SYNCED = DATA_DIR / 'questions_synced.json'   # v3.1 kept website questions here

SETS = [
    {'id': 'website', 'name': 'Website (OPSTraining.ca)', 'file': SETS_DIR / 'website.json',
     'about': 'The live set. Filled by Sync now; answers to it are sent to the website.'},
    {'id': 'test', 'name': 'Test questions', 'file': DATA_DIR / 'questions.json',
     'about': 'Easy trivia for trying out the kiosk.'},
    {'id': 'original', 'name': 'Original bank (Oct 2026)', 'file': DATA_DIR / 'questions_real.json',
     'about': 'The 498 questions the kiosk used before the website (no tags).'},
    {'id': 'backup', 'name': 'Website backup (27 Nov)', 'file': SETS_DIR / 'backup.json',
     'about': 'Sorted from the website backup: approved questions plus unflagged drafts (website wording and tags).'},
    {'id': 'stick', 'name': 'Memory stick', 'file': SETS_DIR / 'stick.json',
     'about': 'The last questions.json loaded from a memory stick.'},
]
SETS_BY_ID = {s['id']: s for s in SETS}
UPLOAD_SET = 'website'


def _migrate_legacy():
    """v3.1 saved synced questions as data/questions_synced.json: move them into the Website set."""
    target = SETS_BY_ID['website']['file']
    if LEGACY_SYNCED.exists() and not target.exists():
        SETS_DIR.mkdir(parents=True, exist_ok=True)
        os.replace(LEGACY_SYNCED, target)


def set_file(set_id) -> Path:
    _migrate_legacy()
    return SETS_BY_ID[set_id]['file']


def active_set_id() -> str:
    sid = settings_store.get('quiz.question_set')
    return sid if sid in SETS_BY_ID else 'test'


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
    path = set_file(set_id)
    path.parent.mkdir(parents=True, exist_ok=True)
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
