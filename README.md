# Yunque

A page that shows where each storm cell over Argentina is heading. By Francisco Aucar.

Every 10 minutes a GitHub Actions job reads the newest NOAA GOES-19 infrared image, finds the areas of very cold
cloud top, follows them from one image to the next and publishes the page on GitHub Pages. The page only draws.

These are estimates, not alerts. Official alerts for Argentina come from the
[Servicio Meteorológico Nacional](https://www.smn.gob.ar/).

## How it works

| File | What it does |
|---|---|
| `yunque/goes.py` | Finds and downloads the images, crops Argentina, converts to °C, satellite grid to latitude and longitude |
| `yunque/glm.py` | Reads the flashes seen by the satellite in the 10 minutes before each image |
| `yunque/height.py` | Reads the height of the cloud tops worked out by NOAA (ACHA) |
| `yunque/gfs.py` | Reads single fields of the GFS weather model of NOAA, a few tens of KB of files of 40 MB |
| `yunque/tropopause.py` | How cold the tropopause of the day is at each place, and the usual one of each month if it is missing |
| `yunque/coast.py` | Tells the open sea from the land, with `yunque/land.png` |
| `yunque/cells.py` | Finds the cells and counts the flashes of each one. The thresholds start here; its comment says where they are repeated |
| `yunque/tracks.py` | Matches cells between images: speed, bearing, trend |
| `yunque/render.py` | Draws each image as a WebP aligned with the map |
| `yunque/run.py` | One complete run. It continues from the last published `data/cells.json` and catches up on missed images |
| `site/` | The page: MapLibre (vendored) over two maps drawn in `site/mapstyle.js`, grey and light with relief |
| `scripts/cities.py` | Writes `site/cities.json`, the names of the cities |
| `scripts/land.py` | Writes `yunque/land.png` from the land mask of GFS |

## Run it

```bash
uv sync
uv run python -m yunque.run --out public   # the first run downloads 12 images and their lightning, about 430 MB
uv run python -m http.server 8000 --directory public
```

Checks:

```bash
uv run pytest
uv run ruff check .
node --test "site/*.test.js"
```

## How good are the arrows

Measured on one real night of storms, 2026-12-22 21:00 to 2026-12-23 04:50 UTC (48 images):

```bash
uv run python -m scripts.backtest --from 2026-12-22T21:00Z --to 2026-12-23T04:50Z
```

| Ahead | Compared | Lost | Median error | 80% of errors under | Same, if cells stood still |
|---|---|---|---|---|---|
| 30 min | 285 | 191 | 14.5 km | 29.7 km | 47.2 km |
| 60 min | 198 | 265 | 28.1 km | 50.1 km | 74.2 km |

The circles on the page are 33 and 53 km, the 80% column before large clouds were divided, which is on the safe side. Read these numbers with care:

- "Lost" are cells that merged, split, faded or changed identity before the time was up. They have no error to measure,
  so the table only speaks for the cells that could be followed.
- One night is a small sample, and the margins were measured on the same night that was used to choose the
  minimum cell size.
- Trend: of the cells whose top was cooling and could be followed, 72 of 82 were larger 30 minutes later. A warming top
  says less: 33 of 94 still grew, so the page only says that the cell "may be" weakening.

## Levels

A cell starts at −52 °C. Its level is not a temperature: the ceiling of the storms, the tropopause, is much higher and
colder in Salta than in Neuquén, and in January than in July. So the top is compared with the tropopause that GFS expects
that day at that place:

| Level | The top is |
|---|---|
| Intense | at most 3 °C warmer than the tropopause, or colder |
| Strong | at most 15 °C warmer |
| Moderate | warmer than that, or any cloud without flashes |

Measured on 281 cells of 17 images, from January to December of 2026:

- For Córdoba in summer the limits are about the same as before (−60 and −70 °C). The others change: a storm in Entre Ríos
  on 28 July, with its top at −65 °C and 924 flashes, was only strong; it was 10 °C past the tropopause of that day.
- The rule about flashes is needed. In Patagonia, and in winter, high clouds that are not storms reach the tropopause all
  the time: of the 42 cells within 3 °C of it and with fewer than 10 flashes, 40 had none.
  None of the 26 cells seen over Patagonia in winter had a flash.
- Among those with flashes, the median was 280 flashes in 10 minutes for the intense ones and 38 for the strong ones.
- The level is steady: on the night of 2026-12-22 it changed in 63 of 438 steps between images, against 75 before.
- "Supera la tropopausa" needs a top 5 °C colder than it. The 13 cells that passed that limit all had 40 flashes or more.

Without the model, a table by latitude and month gives the usual tropopause. Its error was 4 °C on average, which changes
the level of one storm in four, so it is only a spare part.

## The sea

A storm is not measured when its centre and all its highest tops are at sea: no point, no arrow, no outline and no count.
The cloud stays in the picture. Lakes, the Río de la Plata up to the line between Punta Rasa and Punta del Este, and some
25 km from the coast count as land, because the satellite sees the cloud tops 10 to 17 km towards the sea. A storm that
comes in from the sea starts as a new cell, so its arrow takes 20 minutes.

## Lightning

Each cell carries the flashes of the 10 minutes before its image. A flash goes to the nearest cell up to 20 km away,
because the cloud top looks shifted; the rest are counted apart. Measured on 2026-12-22 22:40 to 2026-12-23 01:00 UTC:

- 82% of the flashes belong to a cell.
- About half of the cells have no flash in 10 minutes. They stay moderate (see Levels).
- "En aumento" and "en baja" need a change of 25% and 10 flashes. With that limit, 12% of the changes turned back in the
  next image; with 10%, it was 23%.

## Active cores

A violet line goes around each place where the flashes crowd together: a smoothed mean of 8 or more every 100 km² in the
10 minutes before the image. The mean spreads each flash over some 10 km, so a small spot needs many more flashes to get
a line, and some groups with 8 every 100 km² have none. A line cut by the edge of the image is left out. It tells the storm that is active now from the old cloud around it, which can be just as cold: on 2026-12-23
at 11:00 UTC a storm with more than 600 flashes near Monte Caseros had no mark of its own, because its cloud had joined
one of 360,000 km² that was all at −65 °C or colder. Measured over 8 images of that morning (10:00 to 11:10 UTC):

- 8 to 12 cores in each image, with 78 to 85% of all the flashes inside.
- An outline of the cold (−75 °C) was tried first: it marked parts of the old cloud and left out active storms.

Each image has its own lines, so they move when the last 2 hours are played. They are not followed from one image to the
next, so they have no name and no arrow. Without lightning data there are no lines.

## Does it come to my town?

The search takes one of the 1,187 Argentine towns of `site/cities.json` and answers with the active cores of the latest
image (`site/town.js`). Each core moves with the arrow of its cell for 60 minutes. If it passes within 15 km of the town,
plus 0.2 km per minute ahead, the storm is coming. The town is kept in the browser and is never sent.

Measured on 61 images of the night of 2026-12-22, over 653 towns at least 25 km apart. "Lightning" is one flash or more
within 15 km of the town in the hour after the image:

| Answer | Times | Followed by lightning |
|---|---|---|
| Here: a core within 15 km | 1,539 | 90% |
| Coming | 1,356 | 83% |
| Under the cloud of a storm, with its cores elsewhere | 4,952 | 40% |
| Near: a core within 60 km, not coming | 1,718 | 31% |
| None | 30,268 | 3% |

- The hours on the page go from 30 minutes before the time of the arrow to 20 after it: 83% of the storms that came did so
  in them.
- Only 24% of the 3,252 arrivals had been called "coming": many storms are born or grow near the town. That is why the page
  never says that there is no risk, and gives the hour until which it looks.
- Moving the whole cloud instead of its cores was tried first: only 33 to 37% of its warnings were followed by lightning.
- It is one night, the same one that was used to choose the distances. More nights have to be measured.
- South of 52° S the satellite sees almost no lightning, so the page gives no answer there.

## Airports

Reports (METAR) and forecasts (TAF) come from NOAA's [Aviation Weather Center](https://aviationweather.gov/data/api/),
without a key, for the 52 airports of `NAMES` in `yunque/metar.py`. Measured over 8 hours of 2026-12-22 and 23:

- About 14 airports are up to 30 km from the edge of a cell in each image. Only one or none is that close to a top.
- Most airports report once an hour, so 47% have a report within 15 minutes of the image: 11 or 12 around each hour,
  2 in between. The card of a cell shows only those; touching an airport always shows its latest report.
- An airport anywhere in the country with fog, mist or less than 5 km of visibility gets a mark of its own, for 90 minutes
  after its report. There is nothing between one airport and the next.
- A wind turn is 60 degrees or more between two reports in a row, with 15 km/h before or after. A cold front makes the
  same turn as a storm, so the page tells the fact and not the cause.
- The turns are kept in `data/turns.json` with the movement of the cell, to study whether they help. The arrow does not
  use them: a storm moves mostly with the wind higher up, not with the one at the ground.

## Known limits

- A large cloud can hold several storms. Each area of it at −65 °C or colder and at least 1,000 km² is a cell of its
  own, with the part of the cloud nearest to it. Before this, a strong storm next to a huge one had no point and no arrow
  (2026-12-23, between Córdoba and Rosario). Warmer or smaller cores stay inside their cloud. Dividing them lost the
  track of a few more cells at 60 minutes: 265 against 241 on the night above.
- The point is the highest top of the cell, not the place of the rain. A large storm can have several tops: the point
  stays on the same one while it is among the coldest (3 °C), and jumps when another one wins.
- The speed comes from the centre of the cell, which is steadier than its top: the centre of its cold core (−65 °C, at
  least 1,000 km²), or of the whole cell when it has none. With the whole cloud always as the centre, a large storm lost
  its arrow each time that a second core appeared.
- Merging cells move the centre without real movement. The speed is the median of the steps of the last hour, so one jump
  does not turn the arrow once the cell is in four images. Several jumps in a row still can.
- The arrow waits for the third image of a cell. With two, about one arrow in eight pointed against the nearest large
  storm; with three, one in ten. Some of those are real, because cells do not all move the same way.
- The page stops at zoom 10: the satellite pixels are 2 km wide, so a closer view would only show a blur.
- A cell slower than 5 km/h is called almost still and gets no arrow and no circles.
- The height of a cloud is an estimate from its temperature, on pixels of 10 km. It arrives after the image, so it is
  usually the one of 10 minutes before: over 48 cells the difference was 0.3 km (median), and 1.6 km or more in one of ten.
- A cold high cloud without a storm can count as a cell. Those without flashes have a hollow point.
- The satellite sees about 70 to 90% of the flashes, cannot tell which ones reach the ground, and sees almost nothing south
  of 52° S. Flashes say nothing about rain or hail.
- The cloud top can look shifted 10 to 17 km from its real place (no parallax correction).
- A storm cut by the edge of the area (longitude −76 to −52, latitude −56 to −20) gets no arrow.
- GitHub starts schedules hours late or not at all. Each run starts the next one instead, after the wait timer of the
  environment `next-update` (7 minutes, free on public repositories). The schedule only revives a broken chain, and
  GitHub may stop it after 60 days without activity. To stop the updates, disable the workflow.

## Credits

Images: NOAA GOES-19, from the [NOAA Open Data Dissemination bucket](https://registry.opendata.aws/noaa-goes/).
Tropopause and coast: [GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) (NOAA).
Base map: OpenFreeMap, OpenMapTiles, OpenStreetMap. Relief: [Mapterhorn](https://mapterhorn.com/attribution).
Cities: [GeoNames](https://www.geonames.org/) (CC BY 4.0; filtered and rounded). Map library: MapLibre GL JS (BSD-3-Clause). Typeface: B612 (OFL-1.1). Icons: Phosphor (MIT). Licences in `site/vendor/`.

## Rights

Copyright (c) 2026 Francisco Aucar. All rights reserved: see [LICENSE](LICENSE). The link of the page and screenshots
of the map with its signature may be shared. Third-party data, map and libraries keep their own licences.
