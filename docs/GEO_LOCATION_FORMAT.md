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
  "format_version": 2,
  "locations": [
    {
      "id": "geo_0042",
      "name": "Civic Hospital",
      "address": "1053 Carling Ave",
      "question": "",
      "category": "patient_destination",
      "lat": 45.39283,
      "lon": -75.721693,
      "points": 10,
      "radius_m": null,
      "hint": "Across from the Experimental Farm.",
      "active": true
    }
  ]
}
```

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Stable, up to 64 characters. Never reuse an id for a different place: play history is kept per id. |
| `name` | yes | The **common name** people know it by ("Civic Hospital", "Bank & Hunt Club"). Up to 120 characters. |
| `address` | no | Street address, shown with the answer after the round. Leave empty for intersections. |
| `question` | no | A quiz question shown **instead of the name** ("STEMI patient in Kanata: which hospital?"). The name and address are revealed afterwards. Up to 200 characters. |
| `category` | no | `patient_destination`, `paramedic_base`, `landmark` or `intersection` (these four have labels on the kiosk). Others are accepted for later. |
| `lat`, `lon` | yes | WGS84 decimal degrees. Must be inside the map (Kanata to Orléans, Gatineau to Findlay Creek), otherwise the row is skipped. |
| `points` | no | 1 to 100, default 10. Full points for a direct hit; this is the difficulty. Easy 10, Medium 20, Hard 30. |
| `radius_m` | no | 25 to 3000. Direct-hit distance for this place only, for big targets (airport, a campus). Empty uses Settings > GeoGame > Direct hit within. |
| `hint` | no | "What's here", up to 200 characters, shown when the answer is revealed. |
| `active` | no | `false` keeps the place in the list but out of games. |

Version 1 files (with `kind` instead of `address`/`question`) still load; `kind` is ignored.

A plain JSON list of locations (without the wrapper) is also accepted, for
hand-made memory-stick files.

## Memory stick

Put `geo_locations.json` (this format) in the top folder of the stick or in its
`content` folder, then Settings > GeoGame > Load geo_locations.json from memory stick.

## Map

`frontend/static/geo/ottawa_map.json` is built on a PC with internet by
`python scripts/build_geo_map.py` (OpenStreetMap data, © OpenStreetMap contributors,
ODbL; the game shows the credit). It also writes `data/geo_candidates.json`: hospitals,
paramedic posts, malls, landmarks and 10 major intersections with coordinates,
used to pre-fill the website list.
