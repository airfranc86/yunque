# Yunque

A page that shows where each storm cell over Argentina is heading. By Fran Aucar.

Every 10 minutes a GitHub Actions job reads the newest NOAA GOES-19 infrared image, finds the areas of very cold
cloud top, follows them from one image to the next and publishes the page on GitHub Pages. The page only draws.

These are estimates, not alerts. Official alerts for Argentina come from the
[Servicio Meteorológico Nacional](https://www.smn.gob.ar/).

## How it works

| File | What it does |
|---|---|
| `yunque/goes.py` | Finds and downloads the images, crops Argentina, converts to °C, satellite grid to latitude and longitude |
| `yunque/cells.py` | Finds the cells. The thresholds start here; its comment says where they are repeated |
| `yunque/tracks.py` | Matches cells between images: speed, bearing, trend |
| `yunque/render.py` | Draws each image as a WebP aligned with the map |
| `yunque/run.py` | One complete run. It continues from the last published `data/cells.json` and catches up on missed images |
| `site/` | The page: MapLibre (vendored) over two maps drawn in `site/mapstyle.js`, grey and light with relief |
| `scripts/cities.py` | Writes `site/cities.json`, the names of the cities |

## Run it

```bash
uv sync
uv run python -m yunque.run --out public   # the first run downloads 12 images, about 290 MB
uv run python -m http.server 8000 --directory public
```

Checks:

```bash
uv run pytest
uv run ruff check .
node --test "site/*.test.js"
```

## How good are the arrows

Measured on one real afternoon, 2026-12-22 21:00 to 2026-12-23 01:00 UTC (25 images):

```bash
uv run python -m scripts.backtest --from 2026-12-22T21:00Z --to 2026-12-23T01:00Z
```

| Ahead | Compared | Lost | Median error | 80% of errors under | Same, if cells stood still |
|---|---|---|---|---|---|
| 30 min | 226 | 168 | 10.5 km | 21.0 km | 48.2 km |
| 60 min | 144 | 208 | 18.4 km | 37.2 km | 88.3 km |

The circles on the page use the 80% column, rounded up (22 and 38 km). Read these numbers with care:

- "Lost" are cells that merged, split, faded or changed identity before the time was up. They have no error to measure,
  so the table only speaks for the cells that could be followed.
- One afternoon is a small sample, and the margins were measured on the same afternoon that was used to choose the
  minimum cell size.
- Trend: of the cells whose top was cooling and could be followed, 49 of 56 were larger 30 minutes later. A warming top
  says less: 24 of 65 still grew, so the page only says that the cell "may be" weakening.

## Known limits

- The arrow leaves from the centre of the cold cloud, not from the rain. On 2026-12-22 the coldest part of the Córdoba
  storm passed north of the city while the centre of its cloud stayed to the south.
- Merging cells move the centre without real movement. The speed is the median of the steps of the last hour, so one jump
  does not turn the arrow once the cell is in four images. Newer cells and several jumps in a row still can.
- The page stops at zoom 10: the satellite pixels are 2 km wide, so a closer view would only show a blur.
- A cell slower than 5 km/h is called almost still and gets no arrow and no circles.
- A cold high cloud without a storm can count as a cell.
- The cloud top can look shifted 10 to 17 km from its real place (no parallax correction).
- A storm cut by the edge of the area (longitude −76 to −52, latitude −56 to −20) gets no arrow.
- The GitHub schedule is not punctual, and GitHub may stop schedules of repositories without activity for 60 days.

## Credits

Images: NOAA GOES-19, from the [NOAA Open Data Dissemination bucket](https://registry.opendata.aws/noaa-goes/).
Base map: OpenFreeMap, OpenMapTiles, OpenStreetMap. Relief: [Mapterhorn](https://mapterhorn.com/attribution).
Cities: [GeoNames](https://www.geonames.org/) (CC BY 4.0; filtered and rounded). Map library: MapLibre GL JS (BSD-3-Clause). Typeface: B612 (OFL-1.1). Icons: Phosphor (MIT). Licences in `site/vendor/`.
