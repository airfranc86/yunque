import { AttributionControl, Map, NavigationControl } from './vendor/maplibre-gl.mjs'
import { ageOf, before, circle, clock, countByLevel, degrees, describe, flashCount, flashesOf, isMoving, isQuiet, LEVELS, positionsAt, reach, strongestFirst } from './geo.js'
import { mapStyle, THEMES, unlisted } from './mapstyle.js'

const DATA = 'data/'
const REFRESH_MS = 2 * 60 * 1000
const FRAME_MS = 450
const GROW_MS = 700
const CREDITS_MS = 6000
const THEME_KEY = 'yunque-map'

const $ = (id) => document.getElementById(id)

let map
let theme = 'dark'
let ready = false // the map can be drawn on
let data = null
let shown = 0
let selected = null
let timer = null
let loading = null // the playback that waits for its images
let growing = 0
let expired = false // the latest image is so old that its arrows talk about the past
let noMap = false
let noBaseMap = false

const collection = (features) => ({ type: 'FeatureCollection', features })
const feature = (type, coordinates, properties) => ({ type: 'Feature', geometry: { type, coordinates }, properties })
const isLatest = () => shown === data.frames.length - 1

/** Zones and arrows of the latest image. `part` goes from 0 to 1 while they grow. */
function projections(part) {
  const zones = []
  const arrows = []
  for (const cell of data.cells.filter(isMoving)) {
    const properties = { id: cell.id, level: cell.level, quiet: isQuiet(cell.flashes) }
    const steps = reach(cell, data.margins_km, part)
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
function growProjections() {
  if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return drawProjections(projections(1))
  const from = performance.now()
  const step = (now) => {
    const time = Math.min(1, Math.max(0, now - from) / GROW_MS)
    drawProjections(projections(Math.max(0.02, 1 - (1 - time) ** 4)))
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
  map.getSource('sky').updateImage({ url: DATA + frame.url })
  map.getSource('cells').setData(
    collection(centres.map(({ cell, lat, lon, flashes }) => feature('Point', [lon, lat], { id: cell.id, level: cell.level, quiet: isQuiet(flashes) }))),
  )
  cancelAnimationFrame(growing)
  if (latest && !ageOf(data.image_utc, Date.now()).expired) growProjections()
  else drawProjections({ zones: collection([]), arrows: collection([]) })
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
  const age = ageOf(data.image_utc, Date.now())
  $('status').replaceChildren(bold(clock(data.image_utc)), element('span', 'imagen de '), `${age.text}${age.stale ? ', atrasada' : ''}`)
  $('status').classList.toggle('stale', age.stale)
  if (age.expired !== expired) {
    expired = age.expired
    drawFrame()
    drawList()
    if (selected) select(selected)
  }
  drawNotice()
}

/** One notice at a time, the one that matters most. */
function drawNotice() {
  let text = ''
  if (noMap) text = 'Este navegador no puede mostrar el mapa (falta WebGL). Las celdas están en "Lista de celdas".'
  else if (expired) text = `Datos atrasados: la última imagen es de las ${clock(data.image_utc)}, ${ageOf(data.image_utc, Date.now()).text}. Las flechas se ocultan hasta que llegue una nueva.`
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

const place = (cell) => `${Math.abs(cell.lat).toFixed(1)}° S, ${Math.abs(cell.lon).toFixed(1)}° O`.replaceAll('.', ',')

/** Marks the chosen cell, its zone and its times. */
function paintChosen() {
  const chosen = ['==', ['get', 'id'], selected ?? '']
  const paintOf = (id) => mapStyle(theme).layers.find((layer) => layer.id === id).paint
  map.setFilter('zone-label', chosen)
  map.setPaintProperty('zone', 'fill-opacity', ['case', chosen, 0.32, paintOf('zone')['fill-opacity']])
  map.setPaintProperty('cell', 'circle-stroke-color', ['case', chosen, THEMES[theme].chosen, THEMES[theme].edge])
}

function select(id) {
  const cell = data.cells.find((c) => c.id === id)
  selected = cell ? id : null
  $('card').hidden = !cell
  if (ready) paintChosen()
  if (!cell) return
  const [title, ...lines] = describe(cell, expired)
  const rows = [['Tope de la nube', degrees(cell.top_c)]]
  if (isMoving(cell) && !expired) {
    for (const min of [30, 60]) rows.push([`Tope a las ${clock(data.image_utc, min)}`, `margen de ${data.margins_km[min]} km`])
  }
  const details = element('dl')
  details.append(...rows.flatMap(([term, value]) => [element('dt', term), element('dd', value)]))
  $('card-text').replaceChildren(element('h2', title), element('p', flashesOf(cell, expired)), ...lines.map((line) => element('p', line)), details)
}

function closeCard() {
  select(null)
  map?.getCanvas().focus()
}

/** Moves the map when the card covers the cell it talks about. */
function uncover({ lon, lat }) {
  const { x, y } = map.project([lon, lat])
  const { offsetLeft, offsetTop, offsetWidth } = $('card')
  if (y > offsetTop - 30 && x > offsetLeft - 30 && x < offsetLeft + offsetWidth + 30) map.panBy([0, y - offsetTop + 60])
}

function openFromList(cell) {
  stop()
  $('list').closest('details').open = false
  show(data.frames.length - 1)
  select(cell.id)
  $('card').focus()
  if (!ready) return
  // The card covers the bottom of the map: centre the cell in what is left.
  map.easeTo({ center: [cell.lon, cell.lat], zoom: Math.max(map.getZoom(), 5.5), offset: [0, -$('card').offsetHeight / 2] })
}

function listItem(cell) {
  const [title, movement] = describe(cell, expired)
  const button = element('button')
  const points = isMoving(cell) && !expired
  const sign = points ? icon('arrow') : element('span')
  if (points) sign.style.rotate = `${cell.bearing_deg}deg`
  const words = element('span')
  words.append(bold(title), ' ', movement, element('br'), flashesOf(cell, expired))
  button.append(sign, words, element('span', place(cell)))
  button.addEventListener('click', () => openFromList(cell))
  const item = element('li')
  item.append(button)
  return item
}

function drawList() {
  const items = strongestFirst(data.cells).map(listItem)
  $('list').replaceChildren(...(items.length ? items : [element('li', 'No hay celdas de tormenta en la última imagen.')]))
  $('outside').hidden = !data.flashes_outside
  $('outside').textContent = `Además, ${flashCount(data.flashes_outside)} en 10 min a más de 20 km de todas las celdas.`
}

function show(index) {
  shown = index
  drawFrame()
  if (!isLatest()) select(null)
}

function playButton(name, text) {
  $('play').replaceChildren(icon(name), element('span', text))
}

function stop() {
  clearInterval(timer)
  timer = loading = null
  playButton('play', 'Ver las últimas 2 h')
}

async function play() {
  if (timer || loading) return stop()
  const turn = (loading = {})
  playButton('play', 'Cargando…')
  const frames = data.frames.map(({ url }) => Object.assign(new Image(), { src: DATA + url }))
  await Promise.allSettled(frames.map((frame) => frame.decode()))
  if (loading !== turn) return // stopped while loading
  loading = null
  playButton('pause', 'Pausar')
  let rest = 0
  show(0)
  timer = setInterval(() => {
    // Hold the latest image for a moment: it is the one with the arrows.
    if (isLatest() && rest++ < 5) return
    rest = 0
    show((shown + 1) % data.frames.length)
  }, FRAME_MS)
}

async function refresh() {
  try {
    const response = await fetch(`${DATA}cells.json`, { cache: 'no-cache' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const next = await response.json()
    if (data?.image_utc === next.image_utc) return drawStatus()
    const follow = !data || isLatest()
    const previous = data?.frames[shown].utc
    data = next
    const same = data.frames.findIndex((f) => f.utc === previous)
    $('slider').max = data.frames.length - 1
    $('slider').parentElement.style.setProperty('--steps', Math.max(1, data.frames.length - 1))
    $('slider').disabled = false
    $('play').disabled = false
    show(follow || same < 0 ? data.frames.length - 1 : same)
    drawStatus()
    drawList()
    if (selected) select(selected)
  } catch (error) {
    console.warn('Data unavailable', error)
    if (data) drawStatus()
    else {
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

/** The choice of the last visit; private windows may refuse to keep it. */
function savedTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY)
    return Object.hasOwn(THEMES, saved) ? saved : 'dark'
  } catch {
    return 'dark'
  }
}

function saveTheme(name) {
  try {
    localStorage.setItem(THEME_KEY, name)
  } catch (error) {
    console.warn('The choice of map was not saved', error)
  }
}

/** The base map and our list both have the larger places. */
async function hideRepeatedNames() {
  try {
    const response = await fetch('cities.json')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    map.setFilter('village', unlisted(await response.json()))
  } catch (error) {
    console.warn('List of cities unavailable', error) // the base map still has names from zoom 8 on
  }
}

function start() {
  map = new Map({
    container: 'map',
    style: mapStyle(theme),
    bounds: [[-72, -40], [-54, -22]],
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
  // At the top so that it never covers the card of a cell.
  map.addControl(new AttributionControl({ compact: true, customAttribution: 'NOAA GOES-19' }), 'top-left')
  // The sources stay behind their button after a moment, so that they do not cover the cities.
  setTimeout(() => {
    const credits = document.querySelector('.maplibregl-ctrl-attrib')
    credits.classList.remove('maplibregl-compact-show')
    credits.open = false
  }, CREDITS_MS)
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
    if (sourceId === 'sky') refresh() // a newer publication may have removed the picture
    if (hasBaseMap || sourceId !== 'base') return
    noBaseMap = true
    drawNotice()
  })
  map.once('style.load', () => {
    for (const [name, draw] of Object.entries(pictures)) map.addImage(name, draw(), { pixelRatio: 2 })
    ready = true
    setTheme(theme) // the choice may have changed while the map was loading
    if (data) drawFrame()
    hideRepeatedNames()
  })
  listenToCells()
}

function listenToCells() {
  map.on('click', (event) => {
    if (!ready || !data || !isLatest()) return
    const ids = new Set(map.queryRenderedFeatures(event.point, { layers: ['cell-touch'] }).map((hit) => hit.properties.id))
    const distance = (cell) => map.project([cell.lon, cell.lat]).dist(event.point)
    const [nearest] = data.cells.filter((cell) => ids.has(cell.id)).sort((a, b) => distance(a) - distance(b))
    select(nearest?.id ?? null)
    if (nearest) uncover(nearest)
  })
  map.on('mousemove', (event) => {
    if (!ready || !data) return
    const over = isLatest() && map.queryRenderedFeatures(event.point, { layers: ['cell-touch'] }).length
    map.getCanvas().style.cursor = over ? 'pointer' : ''
  })
}

setTheme(savedTheme())
for (const input of document.querySelectorAll('input[name="theme"]')) {
  input.addEventListener('change', () => {
    setTheme(input.value)
    saveTheme(input.value)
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

$('play').addEventListener('click', play)
$('slider').addEventListener('input', (event) => {
  stop()
  show(Number(event.target.value))
})
$('card-close').addEventListener('click', closeCard)
document.addEventListener('keydown', ({ key }) => {
  if (key !== 'Escape') return
  const open = document.querySelector('footer details[open]')
  if (!open) return selected && closeCard()
  open.open = false
  open.querySelector('summary').focus()
})
refresh()
setInterval(() => document.hidden || refresh(), REFRESH_MS)
document.addEventListener('visibilitychange', () => document.hidden || refresh())
