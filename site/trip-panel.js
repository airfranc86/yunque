/** "Mi ruta": the two towns and the hour of a trip, its answer, its line on the map and the car that is followed. The rest of the page comes in `page`. */

import { capital, distance, placeOf } from './geo.js'
import { noAlertsOf } from './risk.js'
import { RISK } from './mapstyle.js'
import { findTowns, labelOf } from './town.js'
import { alertsOnWay, departureOf, hasArrived, hourOf, lengthOf, offOf, placeOn, pointsOf, roadBetween, stayOf, stormsOnWay, stretchOf, tripAlarmsOf, tripOddsOf, waitAlarmOf, wordsOfTrip } from './trip.js'
import { follow, setAwake } from './watch.js'

// Free, for small sites that are not a business, one question per second at most. It gets the two towns and nothing else.
const ROUTER = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
const WAIT_MS = 20000
const NO_ROAD = ['NoRoute', 'NoSegment']
const MOST_ALERTS = 3
const MOVED_KM = 1 // the answer is told again when the car moves this much, or after a minute
const MINUTE_MS = 60 * 1000
const COARSE_KM = 5 // a place with a larger error, from the network and not from the GPS, says little of the road
const SILENT_MS = 5 * MINUTE_MS
const PRIVATE = 'El origen y el destino se envían a un servicio de OpenStreetMap que calcula el recorrido. Yunque no los recibe ni los guarda.'
const WORST = Object.keys(RISK)
const NO_DATA = { image_utc: new Date(0).toISOString(), cells: [], frames: [{}] } // counts as very old data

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
 * `page` has: element, icon, row, riskBox, credits, loudButton, towns(), data(), noData(), which says that it could not be
 * read and is not only on its way, alerts(), alertsNote(), empty while they load, draw(features),
 * mark(place), which puts the car on the map or takes it away, go(points), lead(points), which moves the map only while
 * the person does not, and changed(), which is called when the answer changes.
 */
export function tripPanel(page) {
  const { element, icon, row } = page
  const chosen = { from: null, to: null }
  let trip = null // { from, to, route, points }
  let onWay = [] // the alerts of the SMN on it
  let level = '' // the colour of the worst thing on it
  let storms = null
  let car = null // the last place of the car that is followed: { lat, lon, at, off, elapsed, stay }
  let stop = null // ends the following
  let signal = '' // what to say while there is no place yet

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

  /** Follows the car by its GPS. Its place stays in the device. */
  function start() {
    if (!navigator.geolocation) return finish('Este navegador no puede decir dónde está el auto.')
    signal = 'Buscando la posición…'
    setAwake(true)
    stop = follow(onPlace, (refused) => {
      if (car && !refused) return // a tunnel: the hours go on with the pace of the road
      if (refused) finish('El navegador no tiene permiso para usar la ubicación.')
      else {
        signal = 'Todavía no hay señal de GPS. Yunque la sigue buscando.'
        draw()
      }
    }, true)
    draw()
  }

  function onPlace({ lat, lon, error }) {
    if (!stop) return
    const at = Date.now()
    if (error > COARSE_KM) {
      if (car) return
      signal = 'La posición todavía es muy imprecisa. Yunque sigue buscando el GPS.'
      return draw()
    }
    page.mark([lon, lat])
    if (car && at - car.at < MINUTE_MS && distance(lat, lon, car.lat, car.lon) < MOVED_KM) return
    const { route, to } = trip
    const { off, elapsed } = placeOn(route, { lat, lon })
    car = { lat, lon, at, elapsed, off: Math.max(0, off - error), stay: stayOf(car?.stay, { lat, lon, error }, at) }
    trip = { ...trip, points: pointsOf(route, at - elapsed) }
    if (hasArrived(route, { elapsed, off }, error)) return finish(`El viaje llegó a ${to.properties.name}.`)
    draw()
    page.lead(ahead())
  }

  function finish(words = '') {
    stop?.()
    stop = car = null
    signal = words
    setAwake(false)
    page.mark(null)
    if (trip) draw()
  }

  /** The road that the car would do while the storms can be seen. */
  function ahead() {
    const { route, points } = trip
    const now = Date.now()
    const near = points.filter(({ at }) => at >= now && at <= now + 60 * MINUTE_MS)
    return [[car.lon, car.lat], ...(near.length ? roadBetween(route, near[0], near.at(-1)) : [])]
  }

  /** What is being followed, in a line, and what to do when it is not. */
  function followed(now) {
    const text = !car ? signal
      : [now - car.at > SILENT_MS ? `Sin señal de GPS desde las ${hourOf(car.at)}: los horarios son estimados.` : `Posición de las ${hourOf(car.at)}.`, storms.kind !== 'lost' && offOf(car.off)].filter(Boolean).join(' ')
    const button = Object.assign(element('button', stop ? 'Dejar de seguir' : 'Seguir el viaje con el GPS'), { type: 'button', className: stop ? '' : 'primary' })
    button.addEventListener('click', () => (stop ? finish() : start()))
    const note = element('p', [text, stop && 'Yunque avisa solo mientras está abierto en la pantalla, que queda encendida.'].filter(Boolean).join(' '))
    note.className = 'credits'
    return [button, stop && page.loudButton(), note.textContent && note]
  }

  /** What can be seen of the road is solid, what is still too far in time is dashed, and the dangers go over it. */
  function linesOf(now) {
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
    const abroad = [trip.from, trip.to].some(({ properties }) => properties.country !== 'AR')
    if (!onWay.length) {
      const note = page.alertsNote() ?? noAlertsOf(abroad, 'en el camino, a la hora de pasar')
      return [note && element('p', note)]
    }
    const worst = onWay.toSorted((a, b) => WORST.indexOf(b.alert.level) - WORST.indexOf(a.alert.level) || a.from.at - b.from.at)
    const boxes = worst.slice(0, MOST_ALERTS).map((one) => page.riskBox(one.alert, `${stretchOf(one, now, kmOf()).join(', ')}.`))
    const more = onWay.length - boxes.length
    const others = more > 0 && element('p', more === 1 ? 'Hay otra alerta en el camino.' : `Hay otras ${more} alertas en el camino.`)
    return [...boxes, others, abroad && element('p', noAlertsOf(true))]
  }

  function draw() {
    const data = page.data() ?? NO_DATA
    $('trip-answer').hidden = !trip
    $('trip-ask').hidden = Boolean(trip)
    if (!trip) {
      onWay = []
      storms = null
      level = ''
      page.draw(collection([]))
      page.changed()
      return
    }
    const now = Date.now()
    const { from, to, route, points } = trip
    storms = stormsOnWay(data, points, now, car?.off)
    const lost = storms.kind === 'lost'
    onWay = lost ? [] : alertsOnWay(page.alerts(), points, now)
    const wait = waiting(now)
    level = storms.kind === 'meet' ? 'red' : WORST.findLast((one) => one === wait?.level || onWay.some(({ alert }) => alert.level === one)) ?? ''
    page.draw(collection(linesOf(now)))
    page.changed()

    const where = element('p', nameOf())
    where.className = 'where'
    const change = Object.assign(element('button', 'Cambiar'), { type: 'button', ariaLabel: 'Cambiar el viaje' })
    change.addEventListener('click', () => {
      trip = null
      finish()
      $('trip-help').textContent = PRIVATE
      draw()
      $('trip-from').focus()
    })
    where.append(change)
    // The storm that comes to a standing car heads the panel, unless it is less urgent than what the road says.
    const head = storms.kind === 'meet' && wait?.level === 'orange' ? null : wait
    const [title, text] = head ? [head.title, head.text]
      : data === NO_DATA && storms.kind === 'late' ? [page.noData() ? 'Sin datos: no se sabe si hay tormentas en el camino' : 'Cargando la última imagen…']
        : wordsOfTrip(storms, points, now)
    const list = element('ul')
    list.className = 'rows'
    list.append(...storms.stretches.map((stretch) => {
      const [hours, kms] = stretchOf(stretch, now, kmOf())
      return row({ sign: icon('warning'), title: hours, aside: kms, lines: [capital(placeOf(page.towns(), stretch.from.lat, stretch.from.lon) ?? 'ver en el mapa')], open: () => page.go(roadBetween(route, stretch.from, stretch.to)) })
    }))
    const see = Object.assign(element('button', 'Ver la ruta en el mapa'), { type: 'button' })
    see.addEventListener('click', () => page.go(car ? ahead() : route.geometry.coordinates, Boolean(car)))
    const end = points.at(-1).at
    const far = ['clear', 'meet'].includes(storms.kind) && end > storms.until
    const left = car && { duration: route.duration - car.elapsed / 1000, distance: (points.at(-1).km - kmOf()) * 1000 }
    const length = element('p', `${left ? 'Faltan ' : ''}${lengthOf(left ?? route)}. ${end < now ? 'Llegada' : 'Llegada cerca de'} las ${hourOf(end)}.`)
    const answer = [
      where, element('h2', title), storms.stretches.length ? list : null, text && element('p', text), ...followed(now), see,
      far && element('p', `Lo que sigue después de las ${hourOf(storms.until)} todavía no se puede ver: es la parte punteada.`),
      ...(lost ? [] : [length, ...alertBoxes(now)]), page.credits(head ? head.odds : tripOddsOf(storms, now)),
    ].filter(Boolean)
    $('trip-answer').ariaLive = stop ? 'off' : 'polite' // the alarm is what has to be read aloud on the way
    if ($('trip-answer').innerHTML !== answer.map((part) => part.outerHTML).join('')) $('trip-answer').replaceChildren(...answer)
  }

  /** The kilometre of the road where the car is, or null if it is not followed. */
  const kmOf = (time = Date.now()) => (car ? (trip.points.findLast(({ at }) => at <= time) ?? trip.points[0]).km : null)

  const nameOf = () => (trip ? `${trip.from.properties.name} a ${trip.to.properties.name}` : null)

  /** The alarm of a followed car that stands, or null. At the kilometre where it was last seen: closed, it stays closed. */
  const waiting = (now) => (car ? waitAlarmOf(page.data() ?? NO_DATA, page.alerts(), car, kmOf(car.at), now) : null)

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

  /** The alarms of the way, each with what shows its place on the map. */
  function alarms(now) {
    if (!car || !storms) return []
    const wait = waiting(now)
    const onRoad = tripAlarmsOf(storms, onWay, now, kmOf()).map((one) => ({ ...one, see: () => page.go(roadBetween(trip.route, one.stretch.from, one.stretch.to)) }))
    // First: of two as urgent, the one that does not count that the car drives on.
    return wait ? [{ ...wait, see: () => page.go(wait.frame) }, ...onRoad] : onRoad
  }

  return { draw, propose, alarms, isFollowing: () => Boolean(stop), name: nameOf, level: () => level, areas: () => onWay.flatMap(({ alert, areas }) => areas.map((ring) => ({ ring, level: alert.level }))) }
}
