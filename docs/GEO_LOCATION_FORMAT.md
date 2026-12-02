# GeoGame location format

The shared contract between the kiosk and the GeoGame list on OPSTraining.ca
(the same idea as `QUESTION_FORMAT.md` for questions).

## Where the kiosk gets locations

| List | File on the Pi | How it gets there |
|---|---|---|
| Website list | `data/geo/website_locations.json` | Sync now (Settings > Question Bank), Settings > GeoGame > Download list from website, or `geo_locations.json` on a memory stick |
| Trial list | `data/geo/trial_locations.json` (in git) | Ships with the code |

The game plays the website list once it has at least 10 active places, unless
Settings > GeoGame > "Use the trial location list" is on. Every time the website
list is replaced, the old copy is kept in `data/geo/archive/` (last 20).

## Website endpoint

```
GET {site}/api/kiosk-feed/geo
Authorization: Bearer <kiosk key>      (the same key as the question feed)
```

Returns the document below. A 404 means "no GeoGame list yet" and is not an error.
An empty list never replaces the kiosk's list.

## Document

```json
{
  "format": "trainingkiosk-geolocations",
  "format_version": 1,
  "locations": [
    {
      "id": "geo_0042",
      "name": "Bank St & Hunt Club Rd",
      "kind": "intersection",
      "category": "intersection",
      "lat": 45.353706,
      "lon": -75.647371,
      "points": 20,
      "radius_m": null,
      "hint": "South Keys area.",
      "active": true
    }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Stable, up to 64 characters. Never reuse an id for a different place: play history is kept per id. |
| `name` | yes | What the player is asked to find, up to 120 characters. For an address, the address itself ("1053 Carling Ave"). |
| `kind` | no | `place` (default), `address` or `intersection`. Only changes the label shown with the name. |
| `category` | no | Free text such as `hospital`, `ems`, `landmark`, `mall`, `school`. Used for the label and for future category rounds. |
| `lat`, `lon` | yes | WGS84 decimal degrees. Must be inside the map (Kanata to Orléans, Gatineau to Findlay Creek), otherwise the row is skipped. |
| `points` | no | 1 to 100, default 10. Full points for a direct hit; this is the difficulty. Suggested: 5 to 10 easy, 15 to 20 medium, 25 to 30 hard. |
| `radius_m` | no | 25 to 3000. Direct-hit distance for this place only, for big targets (airport, a campus). Empty uses Settings > GeoGame > Direct hit within. |
| `hint` | no | Up to 200 characters, shown when the answer is revealed. |
| `active` | no | `false` keeps the place in the list but out of games. |

A plain JSON list of locations (without the wrapper) is also accepted, for
hand-made memory-stick files.

## Memory stick

Put `geo_locations.json` (this format) in the top folder of the stick or in its
`content` folder, then Settings > GeoGame > Load geo_locations.json from memory stick.

## Map

`frontend/static/geo/ottawa_map.json` is built on a PC with internet by
`python scripts/build_geo_map.py` (OpenStreetMap data, © OpenStreetMap contributors,
ODbL; the game shows the credit). It also writes `data/geo_candidates.json`: hospitals,
paramedic posts, malls, landmarks and about 1,400 named intersections with coordinates,
handy when building the website list.
