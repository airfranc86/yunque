/** Pure helpers of the page: geometry, words and times. No DOM here. */

const EARTH_KM = 6371
const RAD = Math.PI / 180
const STALE_MINUTES = 30
const EXPIRED_MINUTES = 60 // the last time an arrow talks about
const STILL_KMH = 5

export const LEVELS = { intense: 'intensa', strong: 'fuerte', moderate: 'moderada' }
const TRENDS = {
  cooling: 'Se está enfriando: crece',
  warming: 'Se está calentando: puede estar debilitándose',
  steady: 'Sin cambios en la temperatura del tope',
}
const FLASH_TRENDS = { rising: ', en aumento', steady: ', estable', falling: ', en baja' }
const NUMBER = new Intl.NumberFormat('es-AR')
const DIRECTIONS = ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste']

const TIME = new Intl.DateTimeFormat('es-AR', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Argentina/Buenos_Aires',
})

/** Point reached from a place, as [lon, lat]. */
export function destination(lat, lon, bearing, km) {
  const p1 = lat * RAD
  const b = bearing * RAD
  const d = km / EARTH_KM
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b))
  const dlon = Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2))
  return [lon + dlon / RAD, p2 / RAD]
}

/** Closed ring of [lon, lat] points around a place. */
export function circle(lat, lon, km, steps = 48) {
  const ring = Array.from({ length: steps }, (_, i) => destination(lat, lon, (i * 360) / steps, km))
  return [...ring, ring[0]]
}

export function direction(bearing) {
  return DIRECTIONS[Math.round(bearing / 45) % 8]
}

export function isMoving(cell) {
  return cell.speed_kmh !== null && cell.speed_kmh >= STILL_KMH
}

/** Temperature with its decimal: rounded, -59,6 would look like the next level. */
export const degrees = (celsius) => `${celsius.toFixed(1).replace('-', '−').replace('.', ',')} °C`

/** What the page says about a cell, one sentence per line. When the image is too old, in the past. */
export function describe(cell, expired = false) {
  const title = `Celda ${LEVELS[cell.level]}`
  if (cell.speed_kmh === null) return [title, 'Recién detectada: todavía sin rumbo']
  const course = `al ${direction(cell.bearing_deg)} a ${Math.round(cell.speed_kmh)} km/h`
  if (expired) return [title, isMoving(cell) ? `Iba ${course}` : 'Estaba casi quieta']
  const movement = isMoving(cell) ? `Va ${course}` : 'Casi quieta'
  return [title, movement, TRENDS[cell.trend]]
}

/** `Rayos` with their number: 1 rayo, 4.597 rayos. */
export const flashCount = (count) => `${NUMBER.format(count)} rayo${count === 1 ? '' : 's'}`

/** The satellite saw no flash. Without data (null) nothing can be said. */
export const isQuiet = (flashes) => flashes === 0

/** What the page says about the flashes of a cell in the 10 minutes before its image. */
export function flashesOf({ flashes, flash_trend: trend }, expired = false) {
  if (isQuiet(flashes)) return 'Sin rayos detectados'
  if (flashes == null) return 'Sin datos de rayos'
  if (expired) return `Tenía ${flashCount(flashes)} en 10 min`
  return `Tormenta eléctrica: ${flashCount(flashes)} en 10 min${FLASH_TRENDS[trend] ?? ''}`
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  if (hours >= 48) return `${Math.floor(hours / 24)} días`
  return rest ? `${hours} h ${rest} min` : `${hours} h`
}

export function ageOf(utc, now) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(utc)) / 60000))
  return { text: `hace ${duration(minutes)}`, stale: minutes > STALE_MINUTES, expired: minutes >= EXPIRED_MINUTES }
}

/** When a frame was taken, compared with the latest one. */
export function before(utc, latest) {
  const minutes = Math.round((Date.parse(latest) - Date.parse(utc)) / 60000)
  return minutes === 0 ? 'la última' : `${duration(minutes)} antes`
}

/** Estimated place of the top and its margin at each time. `part` (0 to 1) shortens both while the arrow is being drawn. */
export function reach(cell, margins, part = 1) {
  return [30, 60].map((min) => ({
    min,
    km: margins[min] * part,
    point: destination(cell.lat, cell.lon, cell.bearing_deg, (cell.speed_kmh * min * part) / 60),
  }))
}

export function strongestFirst(cells) {
  const order = Object.keys(LEVELS)
  return cells.toSorted((a, b) => order.indexOf(a.level) - order.indexOf(b.level))
}

/** Argentine time of an image, or of some minutes later. */
export function clock(utc, plusMinutes = 0) {
  return TIME.format(Date.parse(utc) + plusMinutes * 60000)
}

export function countByLevel(cells) {
  const count = { intense: 0, strong: 0, moderate: 0 }
  for (const cell of cells) count[cell.level] += 1
  return count
}

/** Where the current cells were in an earlier image, with the flashes they had then. */
export function positionsAt(cells, utc) {
  return cells.flatMap((cell) => {
    const point = cell.track.find(([time]) => time === utc)
    return point ? [{ cell, lat: point[1], lon: point[2], flashes: point[6] }] : []
  })
}
