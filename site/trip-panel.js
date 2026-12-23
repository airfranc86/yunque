/** "Mi ruta": the two towns and the hour of a trip, its answer and its line on the map. The rest of the page comes in `page`. */

import { capital, placeOf } from './geo.js'
import { RISK } from './mapstyle.js'
import { findTowns, labelOf } from './town.js'
import { alertsOnWay, departureOf, hourOf, lengthOf, pointsOf, roadBetween, stormsOnWay, stretchOf, tripOddsOf, wordsOfTrip } from './trip.js'

// Free, for small sites that are not a business, one question per second at most. It gets the two towns and nothing else.
const ROUTER = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
const WAIT_MS = 20000
const NO_ROAD = ['NoRoute', 'NoSegment']
const MOST_ALERTS = 3
const PRIVATE = 'El origen y el destino se envían a un servicio de OpenStreetMap que calcula el recorrido. Yunque no los recibe ni los guarda.'
const WORST = Object.keys(RISK)

const $ = (id) => document.getElementById(id)
const collection = (features) => ({ type: 'FeatureCollection', features })
const lineOf = (kind, coordinates) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { kind } })
const endOf = (coordinates) => ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: { kind: 'end' } })

async function askRoute(from, to) {
  const places = [from, to].map(({ geometry }) => geometry.coordinates.join(',')).join(';')
  const response = await fetch(`${ROUTER}${places}?overview=full&geometries=geojson&annotations=duration`, { signal: AbortSignal.timeout(WAIT_MS) })
  const found = await response.json()
  if (NO_ROAD.includes(found.code)) return null
  if (!response.ok || found.code !== 'Ok') throw new Error(`HTTP ${response.status}, ${found.code}`)
  return found.routes[0]
}

/**
 * `page` has: element, icon, row, bold, riskBox, credits, towns(), data(), alerts(), alertsNote(), draw(features),
 * go(points) and changed(), which is called when the answer changes.
 */
export function tripPanel(page) {
  const { element, icon, row } = page
  const chosen = { from: null, to: null }
  let trip = null // { from, to, route, points }
  let onWay = [] // the alerts of the SMN on it
  let level = '' // the colour of the worst thing on it

  function drawFound(side) {
    const text = $(`trip-${side}`).value.trim()
    const found = page.towns() && !chosen[side] ? findTowns(page.towns(), text) : []
    $(`trip-${side}-found`).replaceChildren(...found.map((town) => row({ sign: icon('pin'), title: labelOf(town, page.towns()), aside: '', lines: [], open: () => pick(side, town) })))
    $('trip-help').textContent = !page.towns() ? 'La lista de localidades todavía no cargó.'
      : text.length > 1 && !chosen[side] && !found.length ? 'No está en la lista. Probar con la localidad más cercana.' : PRIVATE
  }

  function pick(side, town) {
    chosen[side] = town
    $(`trip-${side}`).value = labelOf(town, page.towns())
    drawFound(side)
    const next = side === 'from' && !chosen.to ? 'trip-to' : 'trip-go'
    $(next).focus()
  }

  /** Proposes where to leave from, without writing over the person. */
  function propose(town) {
    if (trip || chosen.from || $('trip-from').value || !town) return
    chosen.from = town
    $('trip-from').value = labelOf(town, page.towns())
  }

  async function calculate() {
    const missing = ['from', 'to'].find((side) => !chosen[side])
    if (missing || chosen.from === chosen.to) {
      $('trip-help').textContent = missing ? 'Elegir las dos localidades de la lista.' : 'El origen y el destino son el mismo.'
      $(`trip-${missing ?? 'to'}`).focus()
      return
    }
    const { from, to } = chosen
    $('trip-go').disabled = true
    $('trip-help').textContent = 'Calculando el recorrido…'
    try {
      const route = await askRoute(from, to)
      if (!route) $('trip-help').textContent = 'No se encontró un camino en auto entre esas dos localidades.'
      else {
        trip = { from, to, route, points: pointsOf(route, departureOf($('trip-time').value, Date.now())) }
        draw()
        page.go(route.geometry.coordinates)
        $('trip-answer').focus()
      }
    } catch (error) {
      console.warn('Route unavailable', error)
      $('trip-help').textContent = 'No se pudo calcular el recorrido. Probar de nuevo en unos minutos.'
    } finally {
      $('trip-go').disabled = false
    }
  }

  /** What can be seen of the road is solid, what is still too far in time is dashed, and the dangers go over it. */
  function linesOf(storms, now) {
    const { route, points } = trip
    const end = points.at(-1)
    const start = points.find(({ at }) => at >= now) ?? end
    const seen = ['clear', 'meet'].includes(storms.kind) ? points.findLast(({ at }) => at <= storms.until && at >= start.at) ?? start : start
    return [
      lineOf('past', roadBetween(route, points[0], start)),
      lineOf('seen', roadBetween(route, start, seen)),
      lineOf('later', roadBetween(route, seen, end)),
      ...storms.stretches.map(({ from, to }) => lineOf('storm', roadBetween(route, from, to))),
      endOf(route.geometry.coordinates[0]), endOf(route.geometry.coordinates.at(-1)),
    ]
  }

  function alertBoxes(now) {
    if (!onWay.length) return [element('p', page.alertsNote() ?? 'Sin alertas del SMN por tormentas en el camino, a la hora de pasar.')]
    const worst = onWay.toSorted((a, b) => WORST.indexOf(b.alert.level) - WORST.indexOf(a.alert.level) || a.from.at - b.from.at)
    const boxes = worst.slice(0, MOST_ALERTS).map((one) => page.riskBox(one.alert, `${stretchOf(one, now).join(', ')}.`))
    const more = onWay.length - boxes.length
    return [...boxes, more > 0 && element('p', more === 1 ? 'Hay otra alerta en el camino.' : `Hay otras ${more} alertas en el camino.`)]
  }

  function draw() {
    const data = page.data()
    $('trip-answer').hidden = !trip
    $('trip-ask').hidden = Boolean(trip)
    if (!trip || !data) {
      onWay = []
      level = ''
      page.draw(collection([]))
      page.changed()
      return
    }
    const now = Date.now()
    const { from, to, route, points } = trip
    const storms = stormsOnWay(data, points, now)
    onWay = alertsOnWay(page.alerts(), points, now)
    level = storms.kind === 'meet' ? 'red' : WORST.findLast((one) => onWay.some(({ alert }) => alert.level === one)) ?? ''
    page.draw(collection(linesOf(storms, now)))
    page.changed()

    const where = element('p', nameOf())
    where.className = 'where'
    const change = Object.assign(element('button', 'Cambiar'), { type: 'button', ariaLabel: 'Cambiar el viaje' })
    change.addEventListener('click', () => {
      trip = null
      draw()
      $('trip-from').focus()
    })
    where.append(change)
    const [title, text] = wordsOfTrip(storms, points, now)
    const list = element('ul')
    list.className = 'rows'
    list.append(...storms.stretches.map((stretch) => {
      const [hours, kms] = stretchOf(stretch, now)
      return row({ sign: icon('warning'), title: hours, aside: kms, lines: [capital(placeOf(page.towns(), stretch.from.lat, stretch.from.lon) ?? 'ver en el mapa')], open: () => page.go(roadBetween(route, stretch.from, stretch.to)) })
    }))
    const see = Object.assign(element('button', 'Ver la ruta en el mapa'), { type: 'button' })
    see.addEventListener('click', () => page.go(route.geometry.coordinates))
    const end = points.at(-1).at
    const far = ['clear', 'meet'].includes(storms.kind) && end > storms.until
    const length = element('p', `${lengthOf(route)}. ${end < now ? 'Llegada' : 'Llegada cerca de'} las ${hourOf(end)}.`)
    const answer = [
      where, element('h2', title), storms.stretches.length ? list : null, element('p', text), see,
      far && element('p', `Lo que sigue después de las ${hourOf(storms.until)} todavía no se puede ver: es la parte punteada.`),
      length, ...alertBoxes(now), page.credits(tripOddsOf(storms, now)),
    ].filter(Boolean)
    if ($('trip-answer').innerHTML !== answer.map((part) => part.outerHTML).join('')) $('trip-answer').replaceChildren(...answer)
  }

  const nameOf = () => (trip ? `${trip.from.properties.name} a ${trip.to.properties.name}` : null)

  for (const side of ['from', 'to']) {
    $(`trip-${side}`).addEventListener('input', () => {
      chosen[side] = null
      drawFound(side)
    })
    $(`trip-${side}`).addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || chosen[side]) return
      event.preventDefault()
      $(`trip-${side}-found`).querySelector('button')?.click()
    })
  }
  $('trip-ask').addEventListener('submit', (event) => {
    event.preventDefault()
    calculate()
  })
  $('trip-help').textContent = PRIVATE

  return { draw, propose, name: nameOf, level: () => level, areas: () => onWay.flatMap(({ alert, areas }) => areas.map((ring) => ({ ring, level: alert.level }))) }
}
