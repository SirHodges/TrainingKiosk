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
import os
import shutil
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


LOCAL_DIR = BASE_DIR.parent / 'kiosk-maps'


def _stick_files():
    for pattern in ('/media/*/*/' + FILE_NAME, '/media/*/*/content/' + FILE_NAME):
        for p in sorted(glob.glob(pattern)):
            yield Path(p)


def _candidates():
    yield LOCAL_DIR / FILE_NAME
    yield DATA_DIR / 'geo' / FILE_NAME
    yield from _stick_files()


def copy_from_stick():
    """Copy ottawa_imagery.mbtiles from a memory stick into ~/kiosk-maps, so the stick can come out."""
    src = next(iter(_stick_files()), None)
    if not src:
        return {'ok': False, 'error': f'No {FILE_NAME} found on a memory stick (top folder or content folder).'}
    try:
        if not _read_info(src):
            return {'ok': False, 'error': 'The file on the stick has no photos in it.'}
    except Exception as e:
        return {'ok': False, 'error': f'The file on the stick could not be read: {e}'}
    LOCAL_DIR.mkdir(parents=True, exist_ok=True)
    dest = LOCAL_DIR / FILE_NAME
    tmp = LOCAL_DIR / (FILE_NAME + '.copying')
    try:
        shutil.copyfile(src, tmp)
        _read_info(tmp)                      # make sure the copy is whole before it replaces anything
        os.replace(tmp, dest)
        # The app runs as root; give the folder back to the kiosk user so files can also be copied in over SSH
        try:
            st = os.stat(BASE_DIR)
            for p in (LOCAL_DIR, dest):
                os.chown(p, st.st_uid, st.st_gid)
        except (AttributeError, OSError):
            pass
    except Exception as e:
        try:
            tmp.unlink()
        except OSError:
            pass
        return {'ok': False, 'error': f'Copy failed: {e}'}
    _local.con = None
    with _lock:
        _cache['checked'] = 0
    i = info()
    return {'ok': True, 'copied_from': str(src), 'size_mb': round(dest.stat().st_size / 1e6, 1), 'imagery': i}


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
