import { AttributionControl, Map, Marker, NavigationControl, Popup } from './vendor/maplibre-gl.mjs'
import { forecastOf, isFresh, reportOf, skyOf, turnOf, viewOf, windOf } from './airports.js'
import { ageOf, before, byLevel, capital, cellAt, circle, clock, coresOf, countByLevel, degrees, describe, factsOf, flashCount, flashesOf, isMoving, isQuiet, isShrunk, LEVELS, openingOf, placeOf, positionsAt, reach, routeOf, thenOf } from './geo.js'
import { mapStyle, THEMES, unlisted } from './mapstyle.js'
import { findTowns, labelOf, oddsOf, outlookOf, wordsOf } from './town.js'

const DATA = 'data/'
const LOST = 'Esta celda ya no se distingue: pudo unirse a otra, dividirse, deshacerse o irse al mar.'
const ASK_TOWN = '¿Viene a mi ciudad?'
const NO_AIRPORTS = 'No se pudieron leer los reportes de los aeropuertos.'
const REFRESH_MS = 2 * 60 * 1000
const FRAME_MS = 450
const GROW_MS = 700
const CREDITS_MS = 6000
const COPIED_MS = 4000
const BY_HAND_MS = 20000 // to copy the link by hand when the browser does not let the page do it
const TOUCH_PX = 22
const PIN_PX = 48 // the mark of a town, over its place
const FAR_TOUCH_PX = 11 // of an airport, when the whole country is on screen and it would take the taps of its storm
const NEAR_ZOOM = 5.5
const STORM_ZOOM = 6.5 // closer than this, only a piece of a large storm fits
const COUNTRY = [[-72, -40], [-54, -22]]
const SMALL_PX = 480 // the shorter side of the map of a phone, upright or not: with the whole country in view its arrows are too short
const THEME_KEY = 'yunque-map'
const HINT_KEY = 'yunque-hint'
const TOWN_KEY = 'yunque-town'
const PHONE = matchMedia('(max-width: 720px), (max-height: 480px)') // the card opens short, to leave the map in view

const $ = (id) => document.getElementById(id)

let map
let theme = 'dark'
let ready = false // the map can be drawn on
let data = null
let shown = 0
let selected = null // id of the chosen cell
let airport = null // code of the airport on the card; its cell stays chosen
let hovered = null // what is under the mouse, as `touched` gives it
let marks = [] // the points on the map that can be touched
let popup = null
let towns = null
let town = null // the one that the person chose, from `towns`
let pin = null // its mark on the map
let moved = false // the map is where the person left it, and only they move it
let lost = null // the title of the storm that was on the card and is no longer in the latest image
let fromList = false // the card was opened from the list, and closing it goes back there
let unfolded = false // the cell showed all its data when its airport was opened, and going back shows them again
let noSky = false // the satellite picture failed
let timer = null
let loading = null // the playback that waits for its images
let growing = 0
let expired = false // the latest image is so old that its arrows talk about the past
let noMap = false
let noBaseMap = false
let copied = 0 // the timer of its message

const collection = (features) => ({ type: 'FeatureCollection', features })
const feature = (type, coordinates, properties) => ({ type: 'Feature', geometry: { type, coordinates }, properties })
const isLatest = () => shown === data.frames.length - 1
const isPlaying = () => Boolean(timer || loading)
const cellOf = (id) => data.cells.find((cell) => cell.id === id)
const isLow = ({ view }) => Boolean(view) && !expired // fog of old data may have lifted
const airportOf = (code) => data.airports?.find((a) => a.code === code)

/** Zones and arrows of the latest image. `part` goes from 0 to 1 while they grow: all of them, or only those of one cell. */
function projections(part, only = null) {
  const zones = []
  const arrows = []
  for (const cell of data.cells.filter(isMoving)) {
    const properties = { id: cell.id, level: cell.level, quiet: isQuiet(cell.flashes) }
    const steps = reach(cell, data.margins_km, only && cell.id !== only ? 1 : part)
    // The times go to one side of the arrow, so that they cover neither it nor the cell.
    const side = (cell.bearing_deg * Math.PI) / 180
    const offset = [4.6 * Math.cos(side), 1.5 * Math.sin(side)]
    for (const { min, km, point: [lon, lat] } of steps) {
      zones.push(feature('Polygon', [circle(lat, lon, km)], { ...properties, min, offset, at: `hacia las ${clock(data.image_utc, min)}` }))
    }
    const tip = steps.at(-1).point
    arrows.push(feature('LineString', [[cell.lon, cell.lat], tip], properties))
    arrows.push(feature('Point', tip, { ...properties, bearing: cell.bearing_deg }))
  }
  return { zones: collection(zones), arrows: collection(arrows) }
}

function drawProjections({ zones, arrows }) {
  map.getSource('zones').setData(zones)
  map.getSource('arrows').setData(arrows)
}

/** The arrows leave from the cells, and their margin widens with the time ahead. */
function growProjections(only = null) {
  cancelAnimationFrame(growing)
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return drawProjections(projections(1))
  const from = performance.now()
  const step = (now) => {
    const time = Math.min(1, Math.max(0, now - from) / GROW_MS)
    drawProjections(projections(Math.max(0.02, 1 - (1 - time) ** 4), only))
    if (time < 1) growing = requestAnimationFrame(step)
  }
  growing = requestAnimationFrame(step)
}

function drawFrame() {
  drawTime()
  if (!ready) return
  const frame = data.frames[shown]
  const latest = isLatest()
  const centres = latest
    ? data.cells.map((cell) => ({ cell, lat: cell.lat, lon: cell.lon, flashes: cell.flashes }))
    : positionsAt(data.cells, frame.utc)
  const airports = latest ? (data.airports ?? []) : []
  marks = [...centres.map(({ cell, lat, lon }) => ({ cell, lat, lon })), ...airports.map((a) => ({ airport: a, lat: a.lat, lon: a.lon }))]
  map.getSource('airports').setData(collection(airports.map((a) => feature('Point', [a.lon, a.lat], { low: isLow(a) }))))
  map.getSource('sky').updateImage({ url: DATA + frame.url })
  map.getSource('cores').setData(collection((frame.cores ?? []).map((line) => feature('LineString', line, {}))))
  map.getSource('cells').setData(
    collection(centres.map(({ cell, lat, lon, flashes }) => feature('Point', [lon, lat], { id: cell.id, level: cell.level, quiet: isQuiet(flashes) }))),
  )
  cancelAnimationFrame(growing)
  if (latest && !ageOf(data.image_utc, Date.now()).expired) growProjections()
  else drawProjections({ zones: collection([]), arrows: collection([]) })
  paintChosen()
}

/** Time of the frame on screen. */
function drawTime() {
  const { utc } = data.frames[shown]
  const words = before(utc, data.image_utc)
  $('time').replaceChildren(bold(clock(utc)), ` ${words}`)
  $('slider').value = shown
  $('slider').style.setProperty('--done', `${(100 * shown) / Math.max(1, data.frames.length - 1)}%`)
  $('slider').setAttribute('aria-valuetext', `${clock(utc)}, ${words}`)
}

/** Cells and age of the latest image. */
function drawStatus() {
  for (const [level, count] of Object.entries(countByLevel(data.cells))) {
    $(level).replaceChildren(bold(count), `${LEVELS[level]}${count === 1 ? '' : 's'}`)
  }
  const cores = coresOf(data.frames.at(-1).cores)
  $('cores').hidden = !cores
  $('cores').lastElementChild.textContent = cores ?? ''
  const age = ageOf(data.image_utc, Date.now())
  // Read aloud when the image changes or gets old, not every time its age does.
  const news = `${data.image_utc} ${age.stale}`
  $('status').ariaLive = $('status').dataset.news === news ? 'off' : 'polite'
  $('status').dataset.news = news
  $('status').replaceChildren(bold(clock(data.image_utc)), element('span', 'imagen de '), `${age.text}${age.stale ? ', atrasada' : ''}`)
  $('status').classList.toggle('stale', age.stale)
  if (age.expired !== expired) {
    expired = age.expired
    drawFrame()
    drawList()
    drawCard()
  }
  drawNotice()
  drawTown()
}

/** One notice at a time, the one that matters most. */
function drawNotice() {
  let text = ''
  const shrunk = navigator.maxTouchPoints > 0 && isShrunk({ width: innerWidth, height: innerHeight }, screen)
  document.documentElement.classList.toggle('shrunk', shrunk)
  if (noMap) text = 'Este navegador no puede mostrar el mapa (falta WebGL). Las celdas están en "Lista de celdas".'
  else if (expired) text = `Datos atrasados, de las ${clock(data.image_utc)}. Las flechas vuelven con la próxima imagen.`
  else if (shrunk) text = 'El navegador muestra esta página como en una computadora, y todo queda muy chico. Para agrandarla: menú ⋮, "Sitio para computadoras", y destildarlo.'
  else if (noSky) text = 'No se pudo cargar la imagen del satélite. Las celdas y sus flechas se muestran igual.'
  else if (noBaseMap) text = 'No se pudo cargar el mapa de fondo. Las celdas y sus flechas se muestran igual.'
  if ($('notice').textContent !== text) $('notice').textContent = text
  $('notice').hidden = !text
}

function element(name, text = '') {
  return Object.assign(document.createElement(name), { textContent: text })
}

const bold = (text) => element('b', text)

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

/** By the nearest town, or by its coordinates while the list of towns is not here. */
const place = ({ lat, lon }) => placeOf(towns, lat, lon) ?? `a ${Math.abs(lat).toFixed(1)}° S, ${Math.abs(lon).toFixed(1)}° O`.replaceAll('.', ',')

/** Marks the chosen cell, its zone, its times and the route up to the image on screen. */
function paintChosen() {
  const chosen = ['==', ['get', 'id'], selected ?? '']
  const paintOf = (id) => mapStyle(theme).layers.find((layer) => layer.id === id).paint
  map.setFilter('zone-label', chosen)
  map.setPaintProperty('zone', 'fill-opacity', ['case', chosen, 0.32, paintOf('zone')['fill-opacity']])
  map.setPaintProperty('cell', 'circle-stroke-color', ['case', chosen, THEMES[theme].chosen, paintOf('cell')['circle-stroke-color']])
  map.setFilter('cell-ring', ['in', ['get', 'id'], ['literal', [selected ?? '', hovered?.cell?.id ?? '']]])
  const cell = data && cellOf(selected)
  const route = cell ? routeOf(cell, data.frames[shown].utc) : []
  const line = route.length > 1 ? [feature('LineString', route, {})] : []
  map.getSource('route').setData(collection([...line, ...route.map((point) => feature('Point', point, {}))]))
}

/** A button that opens a cell or an airport: every row of the page is one of these. */
function row({ sign, title, aside, lines, open }) {
  const button = element('button')
  const words = element('span')
  const head = element('span')
  head.append(bold(title), element('small', aside))
  words.append(head, ...lines.filter(Boolean).map((line) => (typeof line === 'string' ? element('span', line) : line)))
  button.append(sign, words, icon('caret'))
  button.addEventListener('click', open)
  const item = element('li')
  item.append(button)
  return item
}

const airportRow = (a, open) => row({
  sign: icon(isLow(a) ? 'fog' : 'plane'), title: a.name, aside: `METAR ${clock(a.utc)}`,
  lines: [viewOf(a.view), hasWeather(a) && skyOf(a.sky), windOf(a.wind), turnOf(a.turn)],
  open,
})
const hasWeather = ({ sky }) => Boolean(sky && (sky.storm || sky.rain || sky.hail))

/** One fact: its icon on a tile, what it says and, under it, where it comes from. */
function fact({ icon: name, tone, turn, text, source }) {
  const item = element('li')
  const sign = icon(name)
  if (turn !== undefined) sign.style.rotate = `${turn}deg`
  const tile = element('span')
  tile.className = `tile ${tone}`
  tile.append(sign)
  const words = element('span', text)
  if (source) words.append(element('small', source))
  item.append(tile, words)
  return item
}

function facts(items) {
  const list = element('ul')
  list.className = 'facts'
  list.append(...items.map(fact))
  return list
}

function rows(items) {
  const list = element('ul')
  list.className = 'rows'
  list.append(...items)
  return list
}

/** Airports of a cell whose report is of the time of the image. Data of an earlier version has none, and nothing is said. */
function airportsOf(cell) {
  if (data.airports === null) return [element('p', NO_AIRPORTS)]
  const near = (cell.airports ?? []).map(airportOf).filter(Boolean)
  if (!near.length) return []
  const fresh = near.filter((a) => isFresh(a, data.image_utc))
  return [
    element('h3', 'Aeropuertos cercanos'),
    fresh.length ? rows(fresh.map((a) => airportRow(a, () => openAirport(a)))) : element('p', 'Ninguno tiene un reporte a 15 minutos o menos de la imagen. Al tocar un avión en el mapa se ve el último.'),
  ]
}

function cellTable(cell) {
  const lines = [['En lo alto de la nube', degrees(cell.top_c)]]
  if (cell.tropopause_c != null) lines.push(['Tropopausa en ese lugar', degrees(cell.tropopause_c)])
  if (isMoving(cell) && !expired) {
    for (const { min, point: [lon, lat] } of reach(cell, data.margins_km)) {
      lines.push([`A las ${clock(data.image_utc, min)}`, `${place({ lat, lon })}, margen de ${data.margins_km[min]} km`])
    }
  }
  const table = element('dl')
  table.append(...lines.flatMap(([term, value]) => [element('dt', term), element('dd', value)]))
  return table
}

function airportText(a) {
  const forecast = element('ul')
  forecast.append(...forecastOf(a.taf, Date.now()).map((line) => element('li', line)))
  const from = (text) => Object.assign(element('p', text), { className: 'credits' })
  const lines = [
    { icon: 'fog', tone: 'fog', text: viewOf(a.view) },
    { icon: a.sky?.storm ? 'bolt' : 'rain', tone: a.sky?.storm ? 'flash' : 'plain', text: skyOf(a.sky) },
    { icon: 'wind', tone: 'plain', text: windOf(a.wind) },
    { icon: 'turn', tone: 'plain', text: turnOf(a.turn) },
  ].filter(({ text }) => text)
  return [
    from(`${reportOf(a, Date.now())}. METAR de aviationweather.gov (NOAA)`), facts(lines),
    element('h3', 'Pronóstico del aeropuerto'), forecast, from('TAF de aviationweather.gov (NOAA)'),
  ]
}

function originals(a) {
  const details = element('details')
  details.append(element('summary', 'Textos originales (hora UTC)'), ...[a.raw, a.taf?.raw].filter(Boolean).map((raw) => element('code', raw)))
  details.firstChild.append(icon('caret'))
  return details
}

/** The card: an airport, the chosen cell, or a short form of the cell while an earlier image is on screen. */
function drawCard() {
  const cell = data && cellOf(selected)
  const port = data && airportOf(airport)
  if (!cell) selected = null
  if (!port) airport = null
  const gone = !cell && !port && lost
  const short = !port && !gone && (isPlaying() || !isLatest())
  const hadFocus = $('card').contains(document.activeElement)
  $('card').hidden = !cell && !port && !gone
  drawHint()
  if ($('card').hidden) return
  const title = cell && describe(cell, expired)[0]
  if (cell && !port) $('card').dataset.level = cell.level
  else delete $('card').dataset.level
  // Where it is now goes in the title; while an earlier image is on screen it was somewhere else.
  $('card-title').textContent = port ? `${port.name} (${port.code})` : gone || (short ? title : `${title} ${expired ? 'que estaba ' : ''}${place(cell)}`.replace(/(\d) km/, '$1\u00a0km'))
  const text = port ? airportText(port) : gone ? [element('p', LOST)] : short ? [] : [facts(factsOf(cell, expired))]
  // Announced only when it changes, not with every image of the playback.
  if ($('card-text').innerHTML !== text.map((part) => part.outerHTML).join('')) $('card-text').replaceChildren(...text)
  $('card-more').replaceChildren(...(port ? [originals(port)] : short || gone ? [] : [...airportsOf(cell), cellTable(cell)]))
  $('card-full').hidden = !$('card-more').childElementCount
  // The card of an airport has nothing to unfold but its original texts; the next card of a cell starts as usual.
  if (port) $('card-full').open = true
  else if ($('card-full').classList.contains('plain')) $('card-full').open = !PHONE.matches
  $('card-full').classList.toggle('plain', Boolean(port))
  $('card-then').hidden = !short
  $('card-then').textContent = short ? thenOf(cell, data.frames[shown].utc) : ''
  $('card-play').hidden = Boolean(port || gone) || cell.track.length < 2
  $('card-latest').hidden = !short
  $('card-back').hidden = !port || !cell
  // The button that was just used may be gone.
  if (hadFocus && !($('card').contains(document.activeElement) && document.activeElement.offsetParent)) $('card').focus()
}

/** An arrow at the foot of a panel or of the card, until its end comes into view. Only for the eyes: the words are all there. */
function pointToMore(box) {
  const more = element('div')
  more.className = 'more'
  more.ariaHidden = 'true'
  const button = Object.assign(element('button', 'Hay más abajo'), { type: 'button', tabIndex: -1 })
  button.append(icon('arrow'))
  button.addEventListener('click', () => box.scrollBy({ top: box.clientHeight * 0.75, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }))
  more.append(button)
  const end = element('span')
  end.className = 'end'
  box.append(more, end)
  new IntersectionObserver(([{ isIntersecting }]) => more.classList.toggle('on', !isIntersecting), { root: box, rootMargin: '0px 0px 24px' }).observe(end)
}

/** The credits of the map go back behind their button. */
function foldSources() {
  const credits = document.querySelector('.maplibregl-ctrl-attrib')
  if (!credits) return
  credits.classList.remove('maplibregl-compact-show')
  credits.open = false
}

/** The card of something else starts from its top. */
function openCard() {
  foldSources()
  $('card-full').open = !PHONE.matches
  drawCard()
  document.querySelector('#card .body').scrollTop = 0
}

function closeCard() {
  selected = airport = lost = null
  drawCard()
  if (ready) paintChosen()
  if (fromList) document.querySelector('nav summary').focus()
  else map?.getCanvas().focus()
  fromList = false
}

/** Moves the map to some places, in the part of it that the card leaves free. */
function goTo(points, maxZoom, options = {}) {
  if (!ready) return
  const { offsetWidth: width, offsetTop: top, offsetLeft: left } = $('card')
  const { clientWidth, clientHeight } = map.getContainer()
  const beside = width < clientWidth / 2
  const panel = $('town').lastElementChild
  const under = panel.offsetTop + panel.offsetHeight + PIN_PX
  const asking = $('town').open && under < clientHeight - 160 // on a phone the panel leaves no map to move
  // On a short map the card needs the room more than the margin of the top.
  const above = asking ? under : clientHeight < 500 ? 12 : 76
  const padding = { top: above, right: beside ? 64 : 110, // the time of the arrow hangs to its side
    // A tall card never takes all the height: without room left, the map would not move at all.
    bottom: beside ? 40 : Math.min(clientHeight - top + 8, clientHeight - above - 24), left: beside ? left + width + 32 : 32 }
  const [lons, lats] = [0, 1].map((i) => points.map((point) => point[i]))
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding, maxZoom, ...options })
}

/** A phone opens on the storms that matter most, with their arrows long enough to be read. Once, and never against the person. */
function openOnStorms() {
  if (moved || selected || !ready || !data) return
  moved = true
  const { clientWidth, clientHeight } = map.getContainer()
  if (Math.min(clientWidth, clientHeight) >= SMALL_PX || ageOf(data.image_utc, Date.now()).expired) return
  const points = openingOf(data.cells, data.margins_km)
  if (points.length) goTo(points, STORM_ZOOM, { animate: false })
}

function showCountry() {
  selected = airport = lost = null
  drawCard()
  paintChosen()
  map.fitBounds(COUNTRY, { padding: 10 })
}

const goToCell = (cell, also = []) => goTo([
  ...also,
  ...routeOf(cell, data.image_utc), [cell.lon, cell.lat],
  // The whole circle of each margin, not only its centre.
  ...(isMoving(cell) ? reach(cell, data.margins_km).flatMap(({ point: [lon, lat], km }) => circle(lat, lon, km, 8)) : []),
], STORM_ZOOM)

/** Leaves the playback and the earlier images: a cell and an airport open with the latest one. */
function toLatest() {
  stop()
  if (!isLatest()) show(data.frames.length - 1)
}

/** Opens a storm: its card, its route, and its arrow and circles growing again. `also` are other places to keep in view. */
function openCell(cell, also) {
  selected = cell.id
  airport = lost = null
  forgetHint()
  toLatest()
  openCard()
  $('card').focus()
  if (!ready) return
  paintChosen()
  if (!ageOf(data.image_utc, Date.now()).expired) growProjections(cell.id)
  goToCell(cell, also)
}

function openAirport(a) {
  if (!airport) unfolded = $('card-full').open
  toLatest()
  lost = null
  airport = a.code
  openCard()
  goTo([[a.lon, a.lat]], Math.max(NEAR_ZOOM, map?.getZoom() ?? 0))
  $('card').focus()
}

function openFromList(open) {
  $('list').closest('details').open = false
  selected = null
  open()
  fromList = true
}

function listItem(cell) {
  const [, movement] = describe(cell, expired)
  const flashes = element('span', flashesOf(cell, expired))
  flashes.className = 'flashes'
  if (cell.flashes) flashes.prepend(icon('bolt'))
  const points = isMoving(cell) && !expired
  const sign = points ? icon('arrow') : element('span')
  if (points) sign.style.rotate = `${cell.bearing_deg}deg`
  return row({ sign, title: capital(place(cell)), aside: '', lines: [movement, flashes], open: () => openFromList(() => openCell(cell)) })
}

function drawList() {
  const groups = byLevel(data.cells).flatMap(([level, cells]) => {
    const many = cells.length === 1 ? '' : 's'
    const title = element('h3', `Celda${many} ${LEVELS[level]}${many} (${cells.length})`)
    title.dataset.level = level
    return [title, rows(cells.map(listItem))]
  })
  const quiet = data.cells.filter((cell) => isQuiet(cell.flashes)).length
  $('quiet').hidden = !quiet
  $('quiet').textContent = `${data.cells.length} en total, ${quiet} sin rayos detectados.`
  $('list').replaceChildren(...(groups.length ? groups : [element('p', 'No hay celdas de tormenta en la última imagen.')]))
  $('outside').hidden = !data.flashes_outside
  $('outside').textContent = `Además, ${flashCount(data.flashes_outside)} en 10 min a más de 20 km de todas las celdas.`
  // Here too, so that the airports without a recent report can be reached without a mouse.
  $('airports').hidden = data.airports === undefined || data.airports?.length === 0
  if (!data.airports) return $('airports').replaceChildren(element('p', NO_AIRPORTS))
  const near = new Set(data.cells.flatMap((cell) => cell.airports ?? []))
  const drawn = [['Niebla o poca visibilidad', 'fog', isLow], ['Aeropuertos cerca de las celdas', 'plane', (a) => near.has(a.code)]].map(([title, sign, belongs]) => {
    const some = data.airports.filter(belongs)
    const details = element('details')
    details.dataset.title = title
    details.hidden = !some.length
    details.open = $('airports').querySelector(`[data-title="${title}"]`)?.open ?? false
    details.append(element('summary', `${title} (${some.length})`), rows(some.map((a) => airportRow(a, () => openFromList(() => openAirport(a))))))
    details.firstChild.prepend(icon(sign))
    details.firstChild.append(icon('caret'))
    return details
  })
  $('airports').replaceChildren(...drawn)
}

const idOf = ({ geometry }) => geometry.coordinates.join()
const placeOfTown = () => ({ lat: town.geometry.coordinates[1], lon: town.geometry.coordinates[0] })

/** The chosen town: its name on the button, its mark on the map and what the latest image says about it. */
function drawTown() {
  $('town-name').textContent = town?.properties.name ?? ASK_TOWN
  $('town-answer').hidden = !town
  $('town-ask').hidden = Boolean(town)
  if (ready && town && !pin) {
    const mark = element('div')
    mark.className = 'pin'
    mark.append(icon('pin'))
    pin = new Marker({ element: mark, anchor: 'bottom' }).setLngLat(town.geometry.coordinates).addTo(map)
    mark.ariaHidden = 'true'
  }
  if (!town || !data) return
  const outlook = outlookOf(data, placeOfTown(), Date.now())
  const [title, text] = wordsOf(outlook, town.properties.name, data.image_utc, Date.now())
  const from = element('p', ['Es una estimación, no una alerta.', oddsOf(outlook.kind), ''].filter((part) => part !== null).join(' '))
  from.className = 'credits'
  from.append(Object.assign(element('a', 'Alertas del SMN'), { href: 'https://www.smn.gob.ar/', target: '_blank', rel: 'noopener' }))
  const change = Object.assign(element('button', 'Cambiar'), { type: 'button', ariaLabel: 'Cambiar de localidad' })
  change.addEventListener('click', () => {
    chooseTown(null)
    $('town-search').focus()
  })
  const where = element('p', labelOf(town, towns))
  where.className = 'where'
  where.append(change)
  const see = outlook.cell && Object.assign(element('button', 'Ver esa tormenta'), { type: 'button' })
  see?.addEventListener('click', () => {
    $('town').open = false
    openCell(outlook.cell, [town.geometry.coordinates])
  })
  const answer = [where, element('h2', title), element('p', text), see, from].filter(Boolean)
  // Announced only when it changes.
  if ($('town-answer').innerHTML !== answer.map((part) => part.outerHTML).join('')) $('town-answer').replaceChildren(...answer)
}

/** Keeps a town, on this device only, or forgets it. */
function chooseTown(next) {
  town = next
  keep(TOWN_KEY, town ? idOf(town) : '')
  pin?.remove()
  pin = null
  $('town-search').value = ''
  drawFound()
  drawTown()
}

function openTown(next) {
  if (!$('card').hidden) closeCard()
  toLatest()
  chooseTown(next)
  $('town-answer').focus()
  if (!data) return
  const { cell } = outlookOf(data, placeOfTown(), Date.now())
  goTo([town.geometry.coordinates, ...(cell ? [[cell.lon, cell.lat]] : [])], STORM_ZOOM)
}

/** The towns that match what is being written. */
function drawFound() {
  const text = $('town-search').value.trim()
  const found = towns ? findTowns(towns, text) : []
  $('town-found').replaceChildren(...found.map((one) => row({ sign: icon('pin'), title: labelOf(one, towns), aside: '', lines: [], open: () => openTown(one) })))
  $('town-help').textContent = !towns ? 'La lista de localidades todavía no cargó.'
    : text.length > 1 && !found.length ? 'No está en la lista. Probar con la localidad más cercana.'
      : text ? '' : 'Queda guardada solo en este equipo: Yunque no la recibe.'
}

/** The hint goes away for good the first time that a cell is opened. */
function drawHint() {
  $('hint').hidden = !ready || !data?.cells.length || recall(HINT_KEY) === 'used' || !$('card').hidden
}

function forgetHint() {
  keep(HINT_KEY, 'used')
}

function show(index) {
  shown = index
  if (!isLatest()) airport = null
  drawFrame()
  drawCard()
}

/** Both buttons play the same images: the one of the page all of them, the one of the card those of its cell. */
function playButtons(name, text, own = text) {
  $('play').replaceChildren(icon(name), element('span', text))
  $('card-play').replaceChildren(icon(name), element('span', own))
}

function stop() {
  clearInterval(timer)
  timer = loading = null
  playButtons('play', 'Ver las últimas 2 h', 'Ver cómo avanzó')
  if (data) drawCard()
}

async function play(from) {
  if (isPlaying()) return stop()
  const turn = (loading = {})
  playButtons('play', 'Cargando…')
  drawCard()
  const frames = data.frames.map(({ url }) => Object.assign(new Image(), { src: DATA + url }))
  let done = 0
  const count = () => loading === turn && playButtons('play', `Cargando ${++done} de ${frames.length}`)
  await Promise.allSettled(frames.map((frame) => frame.decode().finally(count)))
  if (loading !== turn) return // stopped while loading
  playButtons('pause', 'Pausar')
  let rest = 0
  timer = setInterval(() => {
    // Hold the latest image for a moment: it is the one with the arrows.
    if (isLatest() && rest++ < 5) return
    rest = 0
    show(isLatest() ? from : shown + 1)
  }, FRAME_MS)
  loading = null
  show(from)
}

/** Plays the chosen storm from its first image, with its whole route in view. */
function playCell() {
  const cell = cellOf(selected)
  const first = data.frames.findIndex(({ utc }) => cell.track.some(([time]) => time === utc))
  const starts = !isPlaying()
  play(Math.max(0, first))
  if (starts) goToCell(cell)
}

async function refresh() {
  try {
    const response = await fetch(`${DATA}cells.json`, { cache: 'no-cache' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const next = await response.json()
    if (data?.image_utc === next.image_utc) return drawStatus()
    const open = data && cellOf(selected)
    if (open && !airport && !next.cells.some(({ id }) => id === open.id)) lost = `${describe(open, expired)[0]} ${place(open)}`
    const follow = !data || isLatest()
    const previous = data?.frames[shown].utc
    data = next
    const same = data.frames.findIndex((f) => f.utc === previous)
    $('slider').max = data.frames.length - 1
    $('slider').parentElement.style.setProperty('--steps', Math.max(1, data.frames.length - 1))
    $('slider').disabled = false
    $('from').textContent = clock(data.frames[0].utc)
    $('to').textContent = clock(data.frames.at(-1).utc)
    $('play').disabled = false
    show(follow || same < 0 ? data.frames.length - 1 : same)
    drawStatus()
    drawList()
    drawCard()
    openOnStorms()
  } catch (error) {
    console.warn('Data unavailable', error)
    if (data) drawStatus()
    else {
      $('status').ariaLive = 'polite'
      $('status').textContent = 'No se pudieron cargar los datos. Se vuelve a intentar en 2 minutos.'
      $('status').classList.add('stale')
    }
  }
}

/** Draws a small picture of the map in the colours of the theme. */
function picture(size, draw) {
  const context = Object.assign(document.createElement('canvas'), { width: size, height: size }).getContext('2d')
  context.fillStyle = THEMES[theme].move
  context.strokeStyle = THEMES[theme].edge
  context.lineWidth = 2
  context.beginPath()
  draw(context, size)
  return context.getImageData(0, 0, size, size)
}

/** An icon of Phosphor on a small disc. */
const badge = (name, across, face, ink) => picture(across, (context, size) => {
  context.fillStyle = face
  context.strokeStyle = ink
  context.arc(size / 2, size / 2, size / 2 - 2, 0, 2 * Math.PI)
  context.fill()
  context.stroke()
  context.translate(size / 5, size / 5)
  context.scale((size * 0.6) / 256, (size * 0.6) / 256)
  context.fillStyle = ink
  context.fill(new Path2D(document.querySelector(`#i-${name} path`).getAttribute('d')))
})

const pictures = {
  'arrow-head': () => picture(36, (context, size) => {
    context.moveTo(size / 2, 3)
    context.lineTo(size - 7, size - 6)
    context.lineTo(size / 2, size - 13)
    context.lineTo(7, size - 6)
    context.closePath()
    context.fill()
    context.stroke()
  }),
  town: () => picture(14, (context, size) => {
    context.fillStyle = THEMES[theme].label
    context.strokeStyle = THEMES[theme].halo
    context.arc(size / 2, size / 2, 4.5, 0, 2 * Math.PI)
    context.fill()
    context.stroke()
  }),
  // The plane is quieter than the point of a cell; the fog stands out, because it may be far from every storm.
  plane: () => badge('plane', 40, THEMES[theme].halo, THEMES[theme].region),
  fog: () => badge('fog', 52, THEMES[theme].label, THEMES[theme].halo),
  room: () => picture(28, () => {}), // invisible: keeps the names away from the cells
}

function setTheme(next) {
  theme = next
  document.documentElement.dataset.theme = next
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.body).backgroundColor
  document.querySelector(`input[name="theme"][value="${next}"]`).checked = true
  if (!ready) return
  for (const { id, paint = {}, layout } of mapStyle(next).layers) {
    for (const [name, value] of Object.entries(paint)) map.setPaintProperty(id, name, value)
    if (layout?.visibility) map.setLayoutProperty(id, 'visibility', layout.visibility)
  }
  for (const [name, draw] of Object.entries(pictures)) map.updateImage(name, draw())
  paintChosen()
}

/** What the page remembers from the last visit; private windows may refuse to keep it. */
function recall(key) {
  try {
    return localStorage.getItem(key)
  } catch {
    return kept[key] ?? null
  }
}

const kept = {}
function keep(key, value) {
  kept[key] = value
  try {
    localStorage.setItem(key, value)
  } catch (error) {
    console.warn('The choice was not saved', error)
  }
}

function savedTheme() {
  const saved = recall(THEME_KEY)
  return Object.hasOwn(THEMES, saved) ? saved : 'dark'
}

/** Our list of towns tells where the cells are. */
async function loadTowns() {
  try {
    const response = await fetch('cities.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    towns = (await response.json()).features
    hideRepeatedNames()
    town = towns.find((one) => idOf(one) === recall(TOWN_KEY)) ?? null
    drawFound()
    drawTown()
    if (!data) return
    drawList()
    drawCard()
  } catch (error) {
    console.warn('List of cities unavailable', error) // the cells keep their coordinates, and the base map has names from zoom 8 on
  }
}

/** The base map and our list both have the larger places. */
function hideRepeatedNames() {
  if (ready && towns) map.setFilter('village', unlisted({ features: towns }))
}

/** Under the zoom: the way back after a storm. */
const countryControl = {
  onAdd() {
    const button = element('button')
    Object.assign(button, { type: 'button', title: 'Ver todo el país', ariaLabel: 'Ver todo el país' })
    button.append(icon('country'))
    button.addEventListener('click', showCountry)
    this.box = element('div')
    this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group'
    this.box.append(button)
    return this.box
  },
  onRemove() {
    this.box.remove()
  },
}

function start() {
  map = new Map({
    container: 'map',
    style: mapStyle(theme),
    bounds: COUNTRY,
    fitBoundsOptions: { padding: 10 },
    minZoom: 2.5,
    maxZoom: 10, // closer than this, the 2 km pixels of the satellite are only a blur
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: false,
    locale: { 'Map.Title': 'Mapa de celdas de tormenta', 'NavigationControl.ZoomIn': 'Acercar', 'NavigationControl.ZoomOut': 'Alejar', 'AttributionControl.ToggleAttribution': 'Fuentes del mapa' },
  })
  map.touchZoomRotate.disableRotation()
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
  map.addControl(countryControl, 'top-right')
  map.on('movestart', ({ originalEvent }) => { moved ||= Boolean(originalEvent) })
  map.addControl(new AttributionControl({ compact: true, customAttribution: 'NOAA GOES-19' }), 'bottom-right')
  // The sources stay behind their button after a moment, so that they do not cover the cities.
  setTimeout(foldSources, CREDITS_MS)
  // Without the base map the satellite image and the arrows still work.
  let hasBaseMap = false
  map.on('sourcedata', ({ sourceId, tile }) => {
    if (sourceId !== 'base' || !tile || hasBaseMap) return
    hasBaseMap = true
    noBaseMap = false
    drawNotice()
  })
  map.on('error', ({ error, sourceId }) => {
    console.warn('Map error', sourceId, error)
    if (sourceId === 'sky') {
      noSky = true
      if (!timer) drawNotice() // one missing image of the playback would make the notice flash
      refresh() // a newer publication may have removed the picture
    }
    if (hasBaseMap || sourceId !== 'base') return
    noBaseMap = true
    drawNotice()
  })
  map.on('data', ({ sourceId, sourceDataType }) => {
    if (!noSky || sourceId !== 'sky' || sourceDataType !== 'metadata') return
    noSky = false
    drawNotice()
  })
  map.once('style.load', () => {
    for (const [name, draw] of Object.entries(pictures)) map.addImage(name, draw(), { pixelRatio: 2 })
    ready = true
    setTheme(theme) // the choice may have changed while the map was loading
    if (data) drawFrame()
    drawHint()
    openOnStorms()
    hideRepeatedNames()
    drawTown()
  })
  listenToCells()
}

/** The cell or the airport at a place of the screen: first the points, then the clouds. */
function touched({ point, lngLat }) {
  if (!ready || !data) return null
  const near = marks.map((mark) => ({ ...mark, px: map.project([mark.lon, mark.lat]).dist(point) })).filter(({ airport: a, px }) => px <= (a && !isLow(a) && map.getZoom() < NEAR_ZOOM ? FAR_TOUCH_PX : TOUCH_PX))
  if (near.length) return near.reduce((best, mark) => (mark.px < best.px ? mark : best))
  const cell = cellAt(data.cells, lngLat.lat, lngLat.lng, isLatest() ? null : data.frames[shown].utc)
  return cell && { cell }
}

function listenToCells() {
  map.on('click', (event) => {
    const hit = touched(event)
    hover(null)
    fromList = false
    const panel = document.querySelector('nav > details[open], #town[open]')
    if (panel) panel.open = false
    if (panel && !hit) return // a tap that only puts the panel away keeps the card
    if (hit?.airport) openAirport(hit.airport)
    else if (hit) openCell(hit.cell)
    else if (!$('card').hidden) closeCard()
  })
  if (!matchMedia('(hover: hover)').matches) return
  map.on('mousemove', (event) => hover(touched(event)))
  map.on('mouseout', () => hover(null))
}

/** The mouse shows what a click would open: a ring on the cell, or the report of the airport. */
function hover(hit) {
  const key = (h) => h?.airport?.code ?? h?.cell?.id
  if (key(hit) === key(hovered)) return
  hovered = hit
  map.getCanvas().style.cursor = hit ? 'pointer' : ''
  paintChosen()
  popup?.remove()
  popup = null
  if (!hit?.airport || hit.airport.code === airport) return
  const a = hit.airport
  const text = element('div')
  text.append(bold(a.name), ...[reportOf(a, Date.now()), viewOf(a.view), skyOf(a.sky), windOf(a.wind), turnOf(a.turn)].filter(Boolean).map((line) => element('p', line)))
  popup = new Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 14, maxWidth: '18rem' })
    .setLngLat([a.lon, a.lat]).setDOMContent(text).addTo(map)
}

playButtons('play', 'Ver las últimas 2 h', 'Ver cómo avanzó')
setTheme(savedTheme())
for (const input of document.querySelectorAll('input[name="theme"]')) {
  input.addEventListener('change', () => {
    setTheme(input.value)
    keep(THEME_KEY, input.value)
  })
}
try {
  start()
} catch (error) {
  console.error('Map unavailable', error)
  map = null
  noMap = true
  drawNotice()
}

/** The link to share, always the clean one: it does not say how this page was reached. */
$('share').addEventListener('click', async () => {
  const { href } = document.querySelector('link[rel="canonical"]')
  let shownFor = COPIED_MS
  try {
    await navigator.clipboard.writeText(href)
    $('copied').textContent = 'Vínculo copiado. Ya se puede pegar en un chat.'
  } catch (error) {
    console.warn('Clipboard unavailable', error)
    $('copied').textContent = `No se pudo copiar. El vínculo es ${href}`
    shownFor = BY_HAND_MS
  }
  clearTimeout(copied)
  copied = setTimeout(() => { $('copied').textContent = '' }, shownFor)
})
$('play').addEventListener('click', () => play(0))
$('card-play').addEventListener('click', playCell)
$('card-latest').addEventListener('click', () => {
  toLatest()
  $('card').focus()
})
$('card-back').addEventListener('click', () => {
  openCell(cellOf(selected))
  $('card-full').open = unfolded
})
for (const button of document.querySelectorAll('.sheet-close')) {
  button.addEventListener('click', () => {
    const panel = button.closest('details')
    panel.open = false
    panel.querySelector('summary').focus()
  })
}
$('slider').addEventListener('input', (event) => {
  stop()
  show(Number(event.target.value))
})
$('card-close').addEventListener('click', closeCard)
document.addEventListener('keydown', ({ key }) => {
  if (key !== 'Escape') return
  const open = document.querySelector('footer details[open], #town[open]')
  if (!open) return $('card').hidden || closeCard()
  open.open = false
  open.querySelector('summary').focus()
})
document.querySelectorAll('.sheet, #card .body').forEach(pointToMore)
$('town').addEventListener('toggle', () => {
  if ($('town').open && !town) $('town-search').focus()
})
$('town-search').addEventListener('input', drawFound)
$('town-search').addEventListener('keydown', ({ key }) => {
  if (key === 'Enter') $('town-found').querySelector('button')?.click()
})
addEventListener('resize', drawNotice)
drawFound()
refresh()
setInterval(() => {
  if (document.hidden) return
  if (noSky) map.getSource('sky').updateImage({ url: DATA + data.frames[shown].url })
  refresh()
}, REFRESH_MS)
loadTowns()
document.addEventListener('visibilitychange', () => document.hidden || refresh())
