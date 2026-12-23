/** A trip by road: where the car is at each time and what it could meet there. No DOM here. */

import { ageOf, cellAt, clock, distance, isInside } from './geo.js'
import { hazardsOf, toCome } from './risk.js'
import { middle, reaches, SOUTH } from './town.js'

const MIN = 60 * 1000
const DAY = 24 * 60 * MIN
const EVERY = 2 * MIN // between two places of the car: some 3 km
const HORIZON = 60 // minutes after the image: later, half of the storms cannot be followed
const LEAVING = 5 * MIN // the person may still be at home
const JOIN = 10 * MIN // two dangers this close are one

/** The next or the last time that the clock of Argentina shows this hour, whichever makes sense: up to 6 hours ago. */
export function departureOf(hour, now) {
  if (!hour) return now
  const [h, m] = hour.split(':').map(Number)
  const today = Math.floor((now - 3 * 60 * MIN) / DAY) * DAY + (h * 60 + m + 3 * 60) * MIN // Argentina is always UTC-3
  return [today - DAY, today, today + DAY].find((time) => time >= now - 6 * 60 * MIN)
}

/** Where the car is every two minutes, from a route of OSRM: { lat, lon, km, at }, and `i`, the point of the road behind it. */
export function pointsOf({ geometry: { coordinates: line }, duration, distance: metres, legs: [{ annotation }] }, departs) {
  const seconds = totals(annotation.duration)
  const kms = totals(line.slice(1).map(([lon, lat], i) => distance(line[i][1], line[i][0], lat, lon)))
  const pace = (duration * 1000) / (seconds.at(-1) || 1) // the turns and the lights are only in the total
  const scale = metres / 1000 / (kms.at(-1) || 1)
  const points = []
  let i = 0
  for (let time = 0; time < duration * 1000 + EVERY; time += EVERY) {
    const now = Math.min(time, duration * 1000)
    while (i < seconds.length - 2 && seconds[i + 1] * pace < now) i++
    const part = Math.min(1, Math.max(0, (now / pace - seconds[i]) / (seconds[i + 1] - seconds[i] || 1)))
    const [lon, lat] = [0, 1].map((k) => line[i][k] + (line[i + 1][k] - line[i][k]) * part)
    points.push({ lat, lon, km: (kms[i] + (kms[i + 1] - kms[i]) * part) * scale, at: departs + now, i })
  }
  return points
}

/** What has been added up before each value of a list, and at the end. */
function totals(values) {
  let sum = 0
  return [0, ...values.map((value) => (sum += value))]
}

/** The road between two of those places, as [lon, lat]. */
export const roadBetween = ({ geometry: { coordinates: line } }, from, to) => [[from.lon, from.lat], ...line.slice(from.i + 1, to.i + 1), [to.lon, to.lat]]

/** Runs of consecutive points, as { from, to }, joined when they are close in time. */
function stretchesOf(points) {
  return points.reduce((found, point) => {
    const last = found.at(-1)
    if (last && point.at - last.to.at <= JOIN) return [...found.slice(0, -1), { ...last, to: point }]
    return [...found, { from: point, to: point }]
  }, [])
}

/** The storms with lightning that the car could meet, as far as the latest image lets see. */
export function stormsOnWay({ image_utc: utc, cells, frames }, points, now) {
  const image = Date.parse(utc)
  const until = image + HORIZON * MIN
  const { cores } = frames.at(-1)
  const ahead = points.filter(({ at }) => at >= now - EVERY)
  const seen = ahead.filter(({ at }) => at <= until)
  const say = (kind, stretches = []) => ({ kind, stretches, until, utc, arrives: points.at(-1).at })
  if (!ahead.length) return say('over')
  if (ageOf(utc, now).expired) return say('late')
  if (!cores) return say('blind')
  if (!seen.length) return say('later')
  if (seen.every(({ lat }) => lat < SOUTH)) return say('south')
  const storms = cores.map((line) => {
    const [x, y] = middle(line)
    return { line, cell: cellAt(cells, y, x) }
  })
  const met = seen.flatMap((point) => {
    const storm = storms.find((one) => reaches(one, point, Math.max(0, (point.at - image) / MIN)))
    return storm ? [{ ...point, cell: storm.cell }] : []
  })
  if (!met.length) return say('clear')
  return say('meet', stretchesOf(met).map((stretch) => ({ ...stretch, cell: stretch.from.cell })))
}

const sameAlert = (a, b) => a.short === b.short && a.level === b.level && hazardsOf(a.text) === hazardsOf(b.text)

/** The alerts of the SMN in force where the car goes, when it goes, in order. Neighbouring areas that say the same are one. */
export function alertsOnWay(found, points, now) {
  const all = toCome(found, now).flatMap((alert) => {
    const [from, to] = [alert.from_utc, alert.to_utc].map((time) => Date.parse(time))
    const inside = points.filter(({ lat, lon, at }) => at >= now - EVERY && at >= from && at < to && alert.areas.some((ring) => isInside(ring, lat, lon)))
    return inside.length ? [{ alert, areas: alert.areas, from: inside[0], to: inside.at(-1) }] : []
  }).sort((a, b) => a.from.at - b.from.at)
  return all.reduce((told, one) => {
    const i = told.findLastIndex(({ alert, to }) => sameAlert(alert, one.alert) && one.from.at - to.at <= JOIN)
    if (i < 0) return [...told, one]
    const { alert, areas, from, to } = told[i]
    return told.with(i, { alert, areas: [...areas, ...one.areas], from, to: to.at > one.to.at ? to : one.to })
  }, [])
}

export const hourOf = (time) => clock(new Date(time).toISOString())

/** The answer in words: the title, and what to expect from it. */
export function wordsOfTrip({ kind, until, utc, arrives }, points, now) {
  const [{ at: departs }] = points
  return {
    over: () => ['Ese viaje ya terminó', 'Se puede cambiar la hora de salida.'],
    late: () => ['No se puede decir con datos atrasados', `La última imagen es de las ${clock(utc)}.`],
    blind: () => ['No se puede decir sin datos de rayos', 'La última imagen llegó sin ellos. Suele durar unos minutos.'],
    south: () => ['No se puede decir tan al sur', 'El satélite casi no ve rayos más allá de los 52° S.'],
    later: () => ['Es temprano para ver las tormentas de ese viaje', `Por ahora se ve hasta las ${hourOf(until)}. Conviene volver a mirar poco antes de salir.`],
    meet: () => ['Hay riesgo de cruzarse con una tormenta con rayos', departs >= now - LEAVING ? 'Conviene esperar y volver a mirar antes de salir.' : 'Conviene buscar un lugar techado donde esperar.'],
    clear: () => [`No se ven tormentas con rayos en el camino hasta las ${hourOf(Math.min(until, arrives))}`, 'Igual puede nacer una cerca, y eso no se anticipa. Conviene volver a mirar durante el viaje.'],
  }[kind]()
}

/** Where and when a danger is, from the point of view of the trip. */
export const stretchOf = ({ from, to }, now) => [
  from.at <= now + EVERY ? `Desde ahora hasta las ${hourOf(to.at)}` : `Entre las ${hourOf(from.at)} y las ${hourOf(to.at)}`,
  `km ${Math.round(from.km)} a ${Math.round(to.km)}`,
]

/** `404 km, unas 4 h 10 min sin paradas`. */
export function lengthOf({ duration, distance: metres }) {
  const minutes = Math.round(duration / 300) * 5
  const [h, m] = [Math.floor(minutes / 60), minutes % 60]
  return `${Math.round(metres / 1000).toLocaleString('es-AR')} km, ${h ? 'unas' : 'unos'} ${[h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(' ')} sin paradas`
}

// Measured with 25,080 invented trips over five nights, see "The trip" in the README.
export function tripOddsOf({ kind, stretches: [first] }, now) {
  const times = kind === 'clear' ? '8 de cada 100' : kind !== 'meet' ? null : first.from.at <= now + 2 * EVERY ? '9 de cada 10' : '7 de cada 10'
  return times ? `En cinco noches de prueba, con viajes inventados, ${times} veces que dio esta respuesta hubo rayos a 15 km o menos del auto.` : null
}
