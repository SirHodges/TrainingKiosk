"""
GeoGame location lists.

Locations are kept in JSON files, like question sets, not in the database:

    data/geo/trial_locations.json     built-in trial list (in git)
    data/geo/website_locations.json   downloaded from OPSTraining.ca (runtime, not in git)

The game uses the website list once it has at least MIN_WEBSITE_LOCATIONS
active locations, unless Settings > GeoGame > "Use the trial list" is on.

File format (shared with the website): see docs/GEO_LOCATION_FORMAT.md

    {
      "format": "trainingkiosk-geolocations",
      "format_version": 1,
      "locations": [
        {"id": "geo_001", "name": "CHEO", "address": "401 Smyth Rd", "question": "",
         "category": "patient_destination", "lat": 45.4012, "lon": -75.6511,
         "points": 10, "radius_m": null, "hint": "Children's hospital", "active": true}
      ]
    }

name:     the common name players know it by ("Civic Hospital")
address:  optional street address, shown with the answer
question: optional quiz question shown INSTEAD of the name
          ("STEMI patient in Kanata: which hospital?"); the name and address
          are revealed afterwards
category: patient_destination | paramedic_base | landmark | intersection
          (others are allowed; these four have labels on the kiosk)
points:   difficulty, awarded for a direct hit on the whole-city map
radius_m: optional; overrides the direct-hit distance for big targets
"""

import json
import os
import shutil
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from server.config import BASE_DIR, DATA_DIR

GEO_DIR = DATA_DIR / 'geo'
TRIAL_FILE = GEO_DIR / 'trial_locations.json'
WEBSITE_FILE = GEO_DIR / 'website_locations.json'
ARCHIVE_DIR = GEO_DIR / 'archive'
MAP_FILE = BASE_DIR / 'frontend' / 'static' / 'geo' / 'ottawa_map.json'

FORMAT = 'trainingkiosk-geolocations'   # format_version 2 adds address + question
MIN_WEBSITE_LOCATIONS = 10
TIMEOUT = 25

_lock = threading.Lock()
_map_bbox = None


class GeoListError(Exception):
    pass


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _read(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        print(f'GeoGame: could not read {path}: {e}', flush=True)
        return None


def _write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)


def map_bbox():
    """The lat/lon box the map covers (locations outside it are refused)."""
    global _map_bbox
    if _map_bbox is None:
        doc = _read(MAP_FILE) or {}
        _map_bbox = doc.get('bbox_latlon') or {'south': 45.20, 'west': -76.05, 'north': 45.55, 'east': -75.35}
    return _map_bbox


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def clean_location(raw):
    """Returns (location, None) or (None, reason)."""
    if not isinstance(raw, dict):
        return None, 'not an object'
    loc_id = str(raw.get('id') or '').strip()
    name = str(raw.get('name') or '').strip()
    if not loc_id or len(loc_id) > 64:
        return None, 'missing id'
    if not name or len(name) > 120:
        return None, f'{loc_id}: missing name'
    try:
        lat, lon = float(raw.get('lat')), float(raw.get('lon'))
    except (TypeError, ValueError):
        return None, f'{loc_id}: no coordinates'
    b = map_bbox()
    if not (b['south'] <= lat <= b['north'] and b['west'] <= lon <= b['east']):
        return None, f'{loc_id}: outside the map area'
    try:
        points = int(raw.get('points') or 10)
    except (TypeError, ValueError):
        points = 10
    points = max(1, min(100, points))
    radius = raw.get('radius_m')
    try:
        radius = int(radius) if radius not in (None, '') else None
        if radius is not None:
            radius = max(25, min(3000, radius))
    except (TypeError, ValueError):
        radius = None
    return {
        'id': loc_id,
        'name': name,
        'address': str(raw.get('address') or '').strip()[:120],
        'question': str(raw.get('question') or '').strip()[:200],
        'category': str(raw.get('category') or '').strip().lower().replace(' ', '_')[:40],
        'lat': round(lat, 6),
        'lon': round(lon, 6),
        'points': points,
        'radius_m': radius,
        'hint': str(raw.get('hint') or '').strip()[:200],
        'active': raw.get('active', True) is not False,
    }, None


def clean_document(data):
    """Accepts the full format or a plain list. Returns (locations, problems)."""
    if isinstance(data, list):
        items = data
    elif isinstance(data, dict):
        if data.get('format') not in (None, FORMAT):
            raise GeoListError(f"Not a GeoGame location file (format is {data.get('format')!r})")
        items = data.get('locations')
        if not isinstance(items, list):
            raise GeoListError('The file has no "locations" list')
    else:
        raise GeoListError('Not a GeoGame location file')
    out, problems, seen = [], [], set()
    for raw in items:
        loc, problem = clean_location(raw)
        if problem:
            problems.append(problem)
            continue
        if loc['id'] in seen:
            problems.append(f"{loc['id']}: listed twice")
            continue
        seen.add(loc['id'])
        out.append(loc)
    return out, problems


# ---------------------------------------------------------------------------
# Lists
# ---------------------------------------------------------------------------

def _list_info(path, list_id, title):
    doc = _read(path)
    locs = []
    if doc is not None:
        try:
            locs, _ = clean_document(doc)
        except GeoListError:
            locs = []
    active = [l for l in locs if l['active']]
    return {
        'id': list_id, 'title': title, 'count': len(active), 'total': len(locs),
        'updated_at': (doc or {}).get('saved_at') if isinstance(doc, dict) else None,
        'source': (doc or {}).get('source') if isinstance(doc, dict) else None,
        'locations': locs,
    }


def lists():
    return [
        _list_info(WEBSITE_FILE, 'website', 'Website list'),
        _list_info(TRIAL_FILE, 'trial', 'Trial list'),
    ]


def active_list(use_trial=False):
    """The list the game plays: the website list when it's big enough, else the trial list."""
    website, trial = lists()
    if not use_trial and website['count'] >= MIN_WEBSITE_LOCATIONS:
        return website
    return trial


def status(use_trial=False):
    website, trial = lists()
    playing = active_list(use_trial)
    strip = lambda l: {k: v for k, v in l.items() if k != 'locations'}
    return {
        'playing': playing['id'],
        'lists': [strip(website), strip(trial)],
        'min_website': MIN_WEBSITE_LOCATIONS,
        'stick_file': str(find_stick_file() or '') or None,
    }


def _save_website_list(locs, source):
    """Replaces the website list, keeping a copy of the old one."""
    with _lock:
        if WEBSITE_FILE.exists():
            ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
            shutil.copy2(WEBSITE_FILE, ARCHIVE_DIR / f'website_locations-{stamp}.json')
            old = sorted(ARCHIVE_DIR.glob('website_locations-*.json'))
            for f in old[:-20]:        # keep the last 20 copies
                try:
                    f.unlink()
                except OSError:
                    pass
        _write(WEBSITE_FILE, {'format': FORMAT, 'format_version': 1, 'saved_at': _now_iso(),
                              'source': source, 'locations': locs})


# ---------------------------------------------------------------------------
# Website (OPSTraining.ca, same kiosk key as the question bank)
# ---------------------------------------------------------------------------

def pull_from_website():
    """Downloads the curated list. Never raises: returns a result dict."""
    from server.services import cloud_sync, settings_store
    key = cloud_sync.get_key()
    if not key:
        return {'ok': False, 'error': 'No kiosk key yet (Settings > Question Bank).'}
    url = settings_store.get('sync.site_url').rstrip('/') + '/api/kiosk-feed/geo'
    req = urllib.request.Request(url, headers={
        'Authorization': f'Bearer {key}', 'Accept': 'application/json', 'User-Agent': 'TrainingKiosk',
    })
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
            data = json.loads(res.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {'ok': False, 'skipped': True, 'error': 'The website has no GeoGame list yet.'}
        if e.code == 401:
            return {'ok': False, 'error': 'The website didn\'t accept the kiosk key.'}
        return {'ok': False, 'error': f'Website error {e.code}'}
    except Exception as e:
        return {'ok': False, 'error': f'Could not reach the website: {e}'}
    try:
        locs, problems = clean_document(data)
    except GeoListError as e:
        return {'ok': False, 'error': str(e)}
    if not locs:
        return {'ok': False, 'error': 'The website list is empty; the kiosk list was left as it was.'}
    _save_website_list(locs, 'website')
    return {'ok': True, 'count': len([l for l in locs if l['active']]), 'skipped_rows': problems[:20]}


# ---------------------------------------------------------------------------
# Memory stick: geo_locations.json in the top folder or the content folder
# ---------------------------------------------------------------------------

STICK_NAME = 'geo_locations.json'


def find_stick_file():
    for root in (Path('/media/paramedictraining'), Path('/media/pi')):
        if not root.exists():
            continue
        try:
            sticks = sorted(root.iterdir())
        except OSError:
            continue
        for stick in sticks:
            for cand in (stick / STICK_NAME, stick / 'content' / STICK_NAME):
                if cand.is_file():
                    return cand
    return None


def load_from_stick():
    path = find_stick_file()
    if not path:
        return {'ok': False, 'error': f'No {STICK_NAME} found on a memory stick (top folder or content folder).'}
    data = _read(path)
    if data is None:
        return {'ok': False, 'error': f'Could not read {path}'}
    try:
        locs, problems = clean_document(data)
    except GeoListError as e:
        return {'ok': False, 'error': str(e)}
    if not locs:
        return {'ok': False, 'error': 'No usable locations in the file.'}
    _save_website_list(locs, 'stick')
    return {'ok': True, 'file': str(path), 'count': len([l for l in locs if l['active']]),
            'skipped_rows': problems[:20]}
