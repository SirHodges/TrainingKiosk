"""
GeoGame aerial photos: serves map tiles out of one SQLite (MBTiles-style) file.

The file is big (about 1 GB), so it is not in git. It is built on a PC with
scripts/build_geo_imagery.py and copied to the Pi over SSH or on a memory stick.

Where the kiosk looks, first match wins:
  1. ~/kiosk-maps/ottawa_imagery.mbtiles   (home folder of the repo owner; scp target, no sudo needed)
  2. data/geo/ottawa_imagery.mbtiles
  3. a memory stick: <stick>/ottawa_imagery.mbtiles or <stick>/content/ottawa_imagery.mbtiles

If none is found the game simply uses the drawn map.
"""

import glob
import sqlite3
import threading
import time
from pathlib import Path

from server.config import BASE_DIR, DATA_DIR

FILE_NAME = 'ottawa_imagery.mbtiles'
_lock = threading.Lock()
_cache = {'path': None, 'checked': 0.0, 'info': None}
_local = threading.local()
RECHECK_SECONDS = 30


def _candidates():
    yield BASE_DIR.parent / 'kiosk-maps' / FILE_NAME
    yield DATA_DIR / 'geo' / FILE_NAME
    for pattern in ('/media/*/*/' + FILE_NAME, '/media/*/*/content/' + FILE_NAME):
        for p in sorted(glob.glob(pattern)):
            yield Path(p)


def _read_info(path):
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True)
    try:
        meta = dict(con.execute('SELECT name, value FROM metadata').fetchall())
        zmin, zmax, n = con.execute('SELECT MIN(zoom_level), MAX(zoom_level), COUNT(*) FROM tiles').fetchone()
    finally:
        con.close()
    if not n:
        return None
    return {
        'available': True,
        'minzoom': int(zmin), 'maxzoom': int(zmax), 'tiles': int(n),
        'attribution': meta.get('attribution', ''),
        'built': meta.get('built', ''),
        'file': str(path),
    }


def find():
    """Path and info of the photo file, or (None, None). Re-checked every 30 s (sticks come and go)."""
    with _lock:
        if time.time() - _cache['checked'] < RECHECK_SECONDS:
            return _cache['path'], _cache['info']
        path, info = None, None
        for cand in _candidates():
            try:
                if cand.is_file():
                    info = _read_info(cand)
                    if info:
                        path = cand
                        break
            except Exception as e:  # unreadable or half-copied file: try the next one
                print(f'[GeoGame] Skipping photo file {cand}: {e}')
        if path != _cache['path']:
            print(f'[GeoGame] Aerial photos: {path or "none found"}')
        _cache.update(path=path, info=info, checked=time.time())
        return path, info


def info():
    _, i = find()
    return i or {'available': False}


def _connection(path):
    # one read-only connection per thread, reopened if the file changed
    con = getattr(_local, 'con', None)
    if con is None or getattr(_local, 'path', None) != path:
        if con is not None:
            try:
                con.close()
            except Exception:
                pass
        con = sqlite3.connect(f'file:{path}?mode=ro', uri=True, check_same_thread=False)
        _local.con, _local.path = con, path
    return con


def tile(z, x, y):
    """JPEG bytes for one tile, or None."""
    path, _ = find()
    if not path:
        return None
    try:
        row = _connection(path).execute(
            'SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?', (z, x, y)).fetchone()
    except sqlite3.Error:
        _local.con = None
        with _lock:
            _cache['checked'] = 0
        return None
    return row[0] if row else None
