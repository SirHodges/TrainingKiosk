"""
build_geo_map.py - builds the offline GeoGame map from OpenStreetMap data.

Run this on a PC with internet (not on the Pi). Standard-library Python only.

    python scripts/build_geo_map.py

It downloads roads, rivers, the O-Train line, community names and some
places from OpenStreetMap (Overpass API), simplifies them, and writes:

    frontend/static/geo/ottawa_map.json        the map the game draws
    data/geo_candidates.json                   hospitals, stations, malls,
                                               landmarks and intersections
                                               found in the data (for building
                                               location lists; not used by the game)

Map data (c) OpenStreetMap contributors, ODbL. The game shows this credit.

Coordinates in the output are metres east/north of a fixed origin
(see ORIGIN), rounded to whole metres, so the browser never needs a
map projection library.
"""

import argparse
import json
import math
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Kanata (west) to Orléans (east), Findlay Creek / Riverside South (south),
# with a strip of Gatineau north of the river for context.
BBOX = {'south': 45.255, 'west': -75.975, 'north': 45.525, 'east': -75.410}
ORIGIN = {'lat': 45.40, 'lon': -75.69}
M_PER_DEG_LAT = 110574.0
M_PER_DEG_LON = 111320.0 * math.cos(math.radians(ORIGIN['lat']))

SERVERS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]

ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']
# Douglas-Peucker tolerance in metres per layer
SIMPLIFY = {'motorway': 8, 'trunk': 8, 'primary': 8, 'secondary': 8, 'tertiary': 10,
            'rail': 10, 'river': 15, 'water': 15}
MIN_WATER_AREA_M2 = 40000          # drop ponds smaller than this (0.04 km²)
MAX_INTERSECTIONS = 10             # how many named intersections to suggest in geo_candidates.json


def query_text():
    b = f"({BBOX['south']},{BBOX['west']},{BBOX['north']},{BBOX['east']})"
    return f"""
[out:json][timeout:300];
(
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"]{b};
  way["railway"="light_rail"]{b};
  way["waterway"~"^(river|canal)$"]{b};
  way["natural"="water"]{b};
  relation["natural"="water"]{b};
  way["waterway"="riverbank"]{b};
  relation["waterway"="riverbank"]{b};
)->.lines;
.lines out body geom qt;
(
  node["place"~"^(suburb|town|neighbourhood|quarter|village)$"]{b};
  nwr["amenity"="hospital"]{b};
  nwr["emergency"="ambulance_station"]{b};
  nwr["amenity"="ambulance_station"]{b};
  nwr["shop"="mall"]{b};
  nwr["tourism"~"^(museum|attraction)$"]["name"]{b};
  nwr["leisure"="stadium"]["name"]{b};
  nwr["amenity"="university"]["name"]{b};
  nwr["amenity"="college"]["name"]{b};
  nwr["aeroway"="aerodrome"]["name"]{b};
  nwr["historic"]["name"~"Parliament|Rideau Hall"]{b};
  nwr["building"]["name"~"Parliament|Supreme Court|Rideau Hall"]{b};
)->.pois;
.pois out center tags qt;
"""


def download(raw_path):
    if raw_path.exists():
        print(f'Using cached download {raw_path}')
        return json.loads(raw_path.read_text(encoding='utf-8'))
    body = urllib.parse.urlencode({'data': query_text()}).encode('utf-8')
    wait = 10
    for attempt in range(8):
        url = SERVERS[attempt % len(SERVERS)]
        print(f'Downloading from {url} (try {attempt + 1}) ...', flush=True)
        try:
            req = urllib.request.Request(url, data=body, headers={'User-Agent': 'TrainingKiosk-GeoGame-build/1.0'})
            with urllib.request.urlopen(req, timeout=360) as res:
                text = res.read().decode('utf-8')
            data = json.loads(text)
            if not data.get('elements'):
                raise ValueError('empty result: ' + str(data.get('remark', ''))[:200])
            raw_path.write_text(text, encoding='utf-8')
            print(f"  got {len(data['elements'])} elements", flush=True)
            return data
        except Exception as e:
            print(f'  failed: {e}', flush=True)
            time.sleep(wait)
            wait = min(wait * 2, 120)
    sys.exit('Could not download map data. Try again later.')


# ---------------------------------------------------------------------------
# Geometry helpers
# ---------------------------------------------------------------------------

def proj(lat, lon):
    return ((lon - ORIGIN['lon']) * M_PER_DEG_LON, (lat - ORIGIN['lat']) * M_PER_DEG_LAT)


def simplify(pts, tol):
    """Douglas-Peucker on [(x, y), ...]."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    tol2 = tol * tol
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy
        best, besti = -1.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if L2 == 0:
                d2 = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
                d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d2 > best:
                best, besti = d2, i
        if best > tol2:
            keep[besti] = True
            stack.append((a, besti))
            stack.append((besti, b))
    return [p for p, k in zip(pts, keep) if k]


def encode(pts):
    """Flat list of whole metres, delta-coded after the first point: [x0, y0, dx1, dy1, ...]."""
    out, px, py = [], 0, 0
    for i, (x, y) in enumerate(pts):
        x, y = int(round(x)), int(round(y))
        if i == 0:
            out += [x, y]
        else:
            if x == px and y == py:
                continue
            out += [x - px, y - py]
        px, py = x, y
    return out


def ring_area(pts):
    a = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        a += x1 * y2 - x2 * y1
    return abs(a) / 2


def assemble_rings(segments):
    """Join open way pieces end-to-end into closed rings (multipolygon members)."""
    segs = [list(s) for s in segments if len(s) >= 2]
    rings = []
    while segs:
        ring = segs.pop()
        changed = True
        while ring[0] != ring[-1] and changed:
            changed = False
            for i, s in enumerate(segs):
                if s[0] == ring[-1]:
                    ring += s[1:]
                elif s[-1] == ring[-1]:
                    ring += s[::-1][1:]
                elif s[-1] == ring[0]:
                    ring = s[:-1] + ring
                elif s[0] == ring[0]:
                    ring = s[::-1][:-1] + ring
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        if len(ring) >= 4:
            rings.append(ring)   # unclosed leftovers at the map edge are still drawn closed
    return rings


def geom_pts(geometry):
    return [(g['lat'], g['lon']) for g in geometry if g]


# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------

def build(data):
    roads = {c: [] for c in ROAD_CLASSES}
    rail, rivers, water = [], [], []
    shields = {}
    node_names = {}       # node id -> {(name, class)}
    node_pos = {}

    for el in data['elements']:
        tags = el.get('tags', {})
        if el['type'] == 'way' and 'geometry' in el:
            pts_ll = geom_pts(el['geometry'])
            if len(pts_ll) < 2:
                continue
            pts = [proj(*p) for p in pts_ll]
            hw = tags.get('highway')
            if hw in roads:
                roads[hw].append(encode(simplify(pts, SIMPLIFY[hw])))
                ref = tags.get('ref', '')
                if hw in ('motorway', 'trunk') and ref:
                    mid = pts[len(pts) // 2]
                    shields.setdefault(ref.split(';')[0].strip(), []).append(mid)
                name = tags.get('name')
                if name and hw != 'motorway':
                    for nid, (lat, lon) in zip(el.get('nodes', []), pts_ll):
                        node_names.setdefault(nid, set()).add((name, hw))
                        node_pos[nid] = (lat, lon)
            elif tags.get('railway') == 'light_rail':
                rail.append(encode(simplify(pts, SIMPLIFY['rail'])))
            elif tags.get('waterway') in ('river', 'canal'):
                rivers.append({'w': 30 if tags.get('waterway') == 'canal' else 40,
                               'n': tags.get('name', ''),
                               'p': encode(simplify(pts, SIMPLIFY['river']))})
            elif tags.get('natural') == 'water' or tags.get('waterway') == 'riverbank':
                if pts_ll[0] == pts_ll[-1] and ring_area(pts) >= MIN_WATER_AREA_M2:
                    water.append([encode(simplify(pts, SIMPLIFY['water']))])
        elif el['type'] == 'relation' and 'members' in el:
            outers, inners = [], []
            for m in el['members']:
                if m.get('type') != 'way' or 'geometry' not in m:
                    continue
                seg = geom_pts(m['geometry'])
                (inners if m.get('role') == 'inner' else outers).append(seg)
            outer_rings = assemble_rings(outers)
            if not outer_rings:
                continue
            total = sum(ring_area([proj(*p) for p in r]) for r in outer_rings)
            if total < MIN_WATER_AREA_M2:
                continue
            poly = [encode(simplify([proj(*p) for p in r], SIMPLIFY['water'])) for r in outer_rings]
            for r in assemble_rings(inners):
                rp = [proj(*p) for p in r]
                if ring_area(rp) >= MIN_WATER_AREA_M2 / 4:
                    poly.append(encode(simplify(rp, SIMPLIFY['water'])))
            water.append(poly)

    # Highway number shields: one or two per route, spread out
    shield_list = []
    for ref, mids in shields.items():
        if not ref.replace(' ', '').isalnum() or len(ref) > 5:
            continue
        mids.sort()
        picks = [mids[len(mids) // 4], mids[(3 * len(mids)) // 4]] if len(mids) > 6 else [mids[len(mids) // 2]]
        for x, y in picks:
            shield_list.append({'t': ref, 'x': int(x), 'y': int(y)})

    places, pois = [], []
    for el in data['elements']:
        tags = el.get('tags', {})
        name = tags.get('name:en') or tags.get('name')
        if not name:
            continue
        if el['type'] == 'node' and 'lat' in el:
            lat, lon = el['lat'], el['lon']
        elif 'center' in el:
            lat, lon = el['center']['lat'], el['center']['lon']
        else:
            continue
        if tags.get('place') in ('suburb', 'town', 'neighbourhood', 'quarter', 'village') and el['type'] == 'node':
            x, y = proj(lat, lon)
            rank = 1 if tags['place'] in ('suburb', 'town') else 2
            places.append({'n': name, 'r': rank, 'x': int(x), 'y': int(y)})
            continue
        kind = ('hospital' if tags.get('amenity') == 'hospital'
                else 'ems' if 'ambulance_station' in (tags.get('emergency'), tags.get('amenity'))
                else 'mall' if tags.get('shop') == 'mall'
                else 'school' if tags.get('amenity') in ('university', 'college')
                else 'airport' if tags.get('aeroway') == 'aerodrome'
                else 'landmark')
        pois.append({'name': name, 'kind': kind, 'lat': round(lat, 6), 'lon': round(lon, 6),
                     'addr': ' '.join(filter(None, [tags.get('addr:housenumber'), tags.get('addr:street')]))})

    # Intersections of two differently-named roads (primary/secondary/tertiary/trunk)
    weight = {'trunk': 3, 'primary': 3, 'secondary': 2, 'tertiary': 1}
    pairs = {}
    for nid, names in node_names.items():
        by_name = {}
        for n, cls in names:
            by_name[n] = max(by_name.get(n, 0), weight.get(cls, 0))
        if len(by_name) < 2:
            continue
        ns = sorted(by_name)[:2]
        key = ' & '.join(ns)
        lat, lon = node_pos[nid]
        p = pairs.setdefault(key, {'name': key, 'score': by_name[ns[0]] + by_name[ns[1]], 'pts': []})
        p['pts'].append((lat, lon))
    intersections = []
    for p in pairs.values():
        lat = sum(a for a, _ in p['pts']) / len(p['pts'])
        lon = sum(b for _, b in p['pts']) / len(p['pts'])
        spread = max(math.dist(proj(lat, lon), proj(a, b)) for a, b in p['pts'])
        if spread > 250:      # same two names meeting in two places: ambiguous, skip
            continue
        intersections.append({'name': p['name'], 'score': p['score'], 'lat': round(lat, 6), 'lon': round(lon, 6)})
    intersections.sort(key=lambda i: (-i['score'], i['name']))
    intersections = intersections[:MAX_INTERSECTIONS]   # a short starter list; the real list is curated on the website

    x0, y0 = proj(BBOX['south'], BBOX['west'])
    x1, y1 = proj(BBOX['north'], BBOX['east'])
    map_doc = {
        'format': 'trainingkiosk-geomap', 'format_version': 1,
        'attribution': '© OpenStreetMap contributors',
        'origin': ORIGIN, 'm_per_deg': {'lat': M_PER_DEG_LAT, 'lon': round(M_PER_DEG_LON, 3)},
        'bounds': {'minx': int(x0), 'miny': int(y0), 'maxx': int(x1), 'maxy': int(y1)},
        'bbox_latlon': BBOX,
        'water': water, 'rivers': rivers, 'rail': rail,
        'roads': roads, 'shields': shield_list, 'places': places,
        'built': time.strftime('%Y-%m-%d'),
    }
    cand = {'pois': sorted(pois, key=lambda p: (p['kind'], p['name'])), 'intersections': intersections}
    return map_doc, cand


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--raw', default=str(ROOT / 'scripts' / '.osm_raw.json'),
                    help='where to cache the download (delete it to download again)')
    args = ap.parse_args()
    data = download(Path(args.raw))
    map_doc, cand = build(data)

    out = ROOT / 'frontend' / 'static' / 'geo' / 'ottawa_map.json'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(map_doc, separators=(',', ':')), encoding='utf-8')
    cout = ROOT / 'data' / 'geo_candidates.json'
    cout.write_text(json.dumps(cand, indent=1, ensure_ascii=False), encoding='utf-8')

    print(f"Map: {out} ({out.stat().st_size // 1024} KB)")
    print('  water', len(map_doc['water']), 'rivers', len(map_doc['rivers']), 'rail', len(map_doc['rail']),
          'roads', {k: len(v) for k, v in map_doc['roads'].items()},
          'shields', len(map_doc['shields']), 'places', len(map_doc['places']))
    print(f"Candidates: {cout} ({len(cand['pois'])} places, {len(cand['intersections'])} intersections)")


if __name__ == '__main__':
    main()
