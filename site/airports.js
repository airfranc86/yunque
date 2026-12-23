/** What the page says about an airport: its report (METAR) and its forecast (TAF). No DOM here. */

import { ageOf, capital, clock, direction } from './geo.js'

const FRESH_MS = 15 * 60000
const STORMS = { here: 'tormenta en el aeropuerto', near: 'tormenta cerca del aeropuerto' }
const RAINS = { light: 'lluvia débil', moderate: 'lluvia moderada', heavy: 'lluvia fuerte' }
const VIEWS = { fog: 'Niebla', patches: 'Bancos de niebla', mist: 'Neblina', haze: 'Bruma', smoke: 'Humo', dust: 'Polvo o ceniza en el aire' }
const NO_FORECAST = 'Sin pronóstico para este aeropuerto'
const LIST = new Intl.ListFormat('es')
const NUMBER = new Intl.NumberFormat('es-AR')

/** `las 19:50`, but `la 01:10`. */
const hour = (utc) => `${clock(utc).startsWith('01') ? 'la' : 'las'} ${clock(utc)}`
const between = ({ from_utc: from, to_utc: to }) => `entre ${hour(from)} y ${hour(to)}`

/** Storm, rain and hail in lower case, or an empty text. */
const skyWords = (sky) => LIST.format([STORMS[sky?.storm], RAINS[sky?.rain], sky?.hail && 'granizo'].filter(Boolean))

/** The direction of a wind is where it comes from, the opposite of the course of a cell. */
export function windOf(wind) {
  if (!wind) return 'Sin datos de viento'
  const { deg, kmh, gust_kmh: gust } = wind
  const from = deg === null ? 'variable' : `del ${direction(deg)}`
  const words = kmh === 0 ? 'Viento en calma' : `Viento ${from} a ${Math.round(kmh)} km/h`
  return gust ? `${words}, con ráfagas de ${Math.round(gust)} km/h` : words
}

export function skyOf(sky) {
  if (!sky) return null
  return capital(skyWords(sky) || 'sin tormenta ni lluvia en el reporte')
}

/** Fog, mist or low visibility, or null when one can see well. */
export function viewOf(view) {
  if (!view) return null
  const words = VIEWS[view.cause] ?? 'Poca visibilidad'
  return view.m === null ? words : `${words}: se ve hasta ${NUMBER.format(view.m)} m`
}

/** Only the fact: a storm is not the only thing that turns the wind. */
export function turnOf(turn) {
  return turn ? `El viento giró del ${direction(turn.from_deg)} al ${direction(turn.to_deg)} ${between(turn)}` : null
}

const WHEN = {
  from: (change) => `Desde ${hour(change.from_utc)}`,
  becoming: (change) => `Empezaría ${between(change)}`,
  sometimes: (change) => `Por momentos ${between(change)}`,
  chance: (change) => `Posible ${change.percent ? `(${change.percent} %) ` : ''}${between(change)}`,
}

/** One expected change, or null when it says nothing about wind, storm, rain or hail. */
export function changeOf(change) {
  const wind = change.wind && windOf(change.wind).replace('Viento', 'viento')
  const what = [skyWords(change.sky), wind].filter(Boolean).join(', ')
  return what && WHEN[change.kind] ? `${WHEN[change.kind](change)}: ${what}` : null
}

/** The first storm that the forecast of an airport expects, without its wind, or null. */
export function stormOf(taf, now) {
  if (!taf?.storm) return null
  const next = taf.changes.find(({ sky, to_utc: to }) => sky?.storm && Date.parse(to) > now)
  return next ? changeOf({ ...next, wind: null }) : 'Tormentas en el pronóstico de las próximas 12 horas'
}

/** What the forecast says about storms, in one sentence. */
export const expectedOf = (taf, now) => (taf ? stormOf(taf, now) ?? 'El pronóstico no menciona tormentas' : NO_FORECAST)

export function forecastOf(taf, now) {
  if (!taf) return [NO_FORECAST]
  // The other two kinds stay true after their hour.
  const passed = ({ kind, to_utc: to }) => ['sometimes', 'chance'].includes(kind) && Date.parse(to) <= now
  const lines = taf.changes.filter((change) => !passed(change)).map(changeOf).filter(Boolean)
  return lines.length ? lines : ['Sin cambios de viento ni tormentas previstos en 12 horas']
}

/** The report and the image talk about the same moment. */
export const isFresh = ({ utc }, imageUtc) => Math.abs(Date.parse(utc) - Date.parse(imageUtc)) <= FRESH_MS

export const reportOf = ({ utc }, now) => `Reporte de ${hour(utc)}, ${ageOf(utc, now).text}`
