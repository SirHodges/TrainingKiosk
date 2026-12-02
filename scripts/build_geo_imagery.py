"""Build the GeoGame aerial-photo layer (run on a PC with internet, not the Pi).

Source: Ontario DRAPE 2024 orthophotography (16 cm), Open Government Licence - Ontario.
Output: one SQLite file (MBTiles layout: tiles(zoom_level, tile_column, tile_row, tile_data)),
standard web-map XYZ tiles, 256 px JPEG. tile_row is stored in XYZ order (not TMS);
metadata 'scheme' = 'xyz' says so.

Examples
  Whole map, "very good" (zoom 17) plus extra-sharp (zoom 18) around every location:
    python scripts/build_geo_imagery.py --out ottawa_imagery.mbtiles --max-zoom 17 ^
        --detail-zoom 18 --detail-radius 500 --locations data/geo/trial_locations.json
  Small test patch around the Civic:
    python scripts/build_geo_imagery.py --out test_patch.mbtiles --center 45.39283,-75.721693 ^
        --radius 2000 --max-zoom 17 --detail-zoom 18 --detail-radius 500 --detail-point 45.39283,-75.721693

Re-running with the same --out resumes: tiles already in the file are skipped.
Needs: Python 3, Pillow.
"""
import argparse, io, json, math, sqlite3, sys, time, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed

SERVICE = ("https://ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/AerialImagery/"
           "GEO_Imagery_Data_Service_2023to2027/ImageServer/exportImage")
ATTRIBUTION = "Imagery: DRAPE 2024, Ontario Ministry of Natural Resources. Open Government Licence - Ontario"
BBOX = (45.255, -75.975, 45.525, -75.410)  # S, W, N, E (same as the drawn map)
R = 6378137.0
ORIGIN = math.pi * R
BLOCK = 8          # request 8x8 tiles (2048 px) per call (the server times out at about 60 s, so not bigger)
SKIPPED = [0]
WORKERS = 3        # requests at the same time (the server is slow per request, not per pixel)
MIN_ZOOM = 11

try:
    from PIL import Image
except ImportError:
    sys.exit("Pillow is needed: pip install pillow")


def lonlat_to_tile(lat, lon, z):
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    lr = math.radians(lat)
    y = (1.0 - math.log(math.tan(lr) + 1 / math.cos(lr)) / math.pi) / 2.0 * n
    return x, y


def tile_bounds_m(x, y, z):
    size = 2 * ORIGIN / 2 ** z
    return (-ORIGIN + x * size, ORIGIN - (y + 1) * size, -ORIGIN + (x + 1) * size, ORIGIN - y * size)


def box_around(lat, lon, radius_m):
    dlat = radius_m / 111320.0
    dlon = radius_m / (111320.0 * math.cos(math.radians(lat)))
    return (lat - dlat, lon - dlon, lat + dlat, lon + dlon)


def tile_range(box, z):
    s, w, n, e = box
    x0, y0 = lonlat_to_tile(n, w, z)
    x1, y1 = lonlat_to_tile(s, e, z)
    return int(x0), int(y0), int(x1), int(y1)


def open_db(path):
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB, PRIMARY KEY (zoom_level, tile_column, tile_row))")
    db.execute("CREATE TABLE IF NOT EXISTS empty (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, PRIMARY KEY (zoom_level, tile_column, tile_row))")
    return db


def have(db, z, x, y):
    return db.execute("SELECT 1 FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=? UNION ALL "
                      "SELECT 1 FROM empty WHERE zoom_level=? AND tile_column=? AND tile_row=?",
                      (z, x, y, z, x, y)).fetchone() is not None


def fetch_block(x0, y0, nx, ny, z, retries=3):
    b0 = tile_bounds_m(x0, y0 + ny - 1, z)
    b1 = tile_bounds_m(x0 + nx - 1, y0, z)
    params = {
        "bbox": f"{b0[0]},{b0[1]},{b1[2]},{b1[3]}", "bboxSR": 3857, "imageSR": 3857,
        "size": f"{nx * 256},{ny * 256}", "format": "jpg", "compressionQuality": 92,
        "interpolation": "RSP_BilinearInterpolation", "f": "image",
    }
    url = SERVICE + "?" + urllib.parse.urlencode(params)
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=120) as r:
                data = r.read()
            img = Image.open(io.BytesIO(data)).convert("RGB")
            if img.size != (nx * 256, ny * 256):
                img = img.resize((nx * 256, ny * 256))
            return img
        except Exception as e:
            wait = 10 * (attempt + 1)
            print(f"  retry {attempt + 1} ({nx * 256}px block) after error: {e} (waiting {wait}s)")
            time.sleep(wait)
    return None


def fetch_with_fallback(bx, by, n, z):
    """Image for an n x n tile block; if the server keeps failing, split it into four smaller blocks.
    Returns a list of (x0, y0, n, img) pieces; pieces that still fail are left out (a re-run fills them)."""
    img = fetch_block(bx, by, n, n, z)
    if img is not None:
        return [(bx, by, n, img)]
    if n <= 2:
        print(f"  skipped z{z} block {bx},{by} (re-run later to fill it)")
        SKIPPED[0] += 1
        return []
    h = n // 2
    out = []
    for dx in (0, h):
        for dy in (0, h):
            out += fetch_with_fallback(bx + dx, by + dy, h, z)
    return out


def is_empty(tile):
    # No-data comes back as solid black (or white). Skip tiles that are almost all one flat colour.
    small = tile.resize((16, 16))
    px = list(small.get_flattened_data() if hasattr(small, 'get_flattened_data') else small.getdata())
    flat = sum(1 for p in px if max(p) < 8 or min(p) > 248)
    return flat > 250


def build(db, boxes, z, quality):
    todo = set()
    for box in boxes:
        x0, y0, x1, y1 = tile_range(box, z)
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                todo.add((x, y))
    todo = {t for t in todo if not have(db, z, *t)}
    if not todo:
        print(f"zoom {z}: done already")
        return
    blocks = sorted({(x // BLOCK * BLOCK, y // BLOCK * BLOCK) for x, y in todo})
    print(f"zoom {z}: {len(todo)} tiles in {len(blocks)} requests ({WORKERS} at a time)")
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures = [pool.submit(fetch_with_fallback, bx, by, BLOCK, z) for bx, by in blocks]
        for i, fut in enumerate(as_completed(futures), 1):
            for px0, py0, n, img in fut.result():
                for dx in range(n):
                    for dy in range(n):
                        x, y = px0 + dx, py0 + dy
                        if (x, y) not in todo:
                            continue
                        tile = img.crop((dx * 256, dy * 256, dx * 256 + 256, dy * 256 + 256))
                        if is_empty(tile):
                            db.execute("INSERT OR IGNORE INTO empty VALUES (?,?,?)", (z, x, y))
                            continue
                        buf = io.BytesIO()
                        tile.save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
                        db.execute("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", (z, x, y, buf.getvalue()))
            db.commit()
            if i % 10 == 0 or i == len(futures):
                left = (time.time() - t0) / i * (len(futures) - i)
                print(f"  {i}/{len(futures)}  (about {left / 60:.0f} min left at this zoom)")


def parse_point(s):
    a, b = s.split(",")
    return float(a), float(b)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--max-zoom", type=int, default=17)
    ap.add_argument("--center", help="lat,lon (test patch). Default: whole map box")
    ap.add_argument("--radius", type=float, default=2000)
    ap.add_argument("--detail-zoom", type=int, default=0, help="extra-sharp zoom near locations (0 = none)")
    ap.add_argument("--detail-radius", type=float, default=500)
    ap.add_argument("--detail-point", action="append", default=[])
    ap.add_argument("--locations", action="append", default=[], help="location JSON file(s) for detail areas")
    ap.add_argument("--quality", type=int, default=78)
    a = ap.parse_args()

    main_box = box_around(*parse_point(a.center), a.radius) if a.center else BBOX
    points = [parse_point(p) for p in a.detail_point]
    for f in a.locations:
        doc = json.load(open(f, encoding="utf-8"))
        for loc in (doc.get("locations", doc) if isinstance(doc, dict) else doc):
            if loc.get("active", True):
                points.append((float(loc["lat"]), float(loc["lon"])))

    db = open_db(a.out)
    meta = {"name": "GeoGame aerial photos", "format": "jpg", "scheme": "xyz", "attribution": ATTRIBUTION,
            "minzoom": str(MIN_ZOOM), "maxzoom": str(max(a.max_zoom, a.detail_zoom)),
            "bounds": f"{main_box[1]},{main_box[0]},{main_box[3]},{main_box[2]}",
            "built": time.strftime("%Y-%m-%d")}
    for k, v in meta.items():
        db.execute("INSERT OR REPLACE INTO metadata VALUES (?,?)", (k, v))
    db.commit()

    for z in range(MIN_ZOOM, a.max_zoom + 1):
        build(db, [main_box], z, a.quality)
    if a.detail_zoom > a.max_zoom and points:
        boxes = [box_around(lat, lon, a.detail_radius) for lat, lon in points]
        for z in range(a.max_zoom + 1, a.detail_zoom + 1):
            build(db, boxes, z, a.quality)
    n, size = db.execute("SELECT COUNT(*), COALESCE(SUM(LENGTH(tile_data)),0) FROM tiles").fetchone()
    if SKIPPED[0]:
        print(f"Incomplete: {SKIPPED[0]} blocks skipped. {n} tiles, {size / 1e6:.1f} MB so far. Run the same command again to fill them in.")
        db.close()
        sys.exit(2)
    print(f"Done: {n} tiles, {size / 1e6:.1f} MB in {a.out}")
    db.close()


if __name__ == "__main__":
    main()
