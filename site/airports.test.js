import assert from 'node:assert/strict'
import { test } from 'node:test'

import { changeOf, expectedOf, forecastOf, isFresh, reportOf, skyOf, stormOf, turnOf, viewOf, windOf } from './airports.js'

const NOTHING = { storm: null, rain: null, hail: false }
const change = {
  kind: 'becoming', from_utc: '2026-12-23T07:00:00Z', to_utc: '2026-12-23T08:00:00Z',
  wind: { deg: 230, kmh: 9, gust_kmh: null }, sky: NOTHING,
}
const NOW = Date.parse('2026-12-23T03:45:00Z')

test('the wind is told by where it comes from', () => {
  assert.equal(windOf({ deg: 270, kmh: 56, gust_kmh: 74 }), 'Viento del oeste a 56 km/h, con ráfagas de 74 km/h')
  assert.equal(windOf({ deg: 360, kmh: 9, gust_kmh: null }), 'Viento del norte a 9 km/h')
})

test('variable wind, calm and no data are three different things', () => {
  assert.equal(windOf({ deg: null, kmh: 6, gust_kmh: null }), 'Viento variable a 6 km/h')
  assert.equal(windOf({ deg: null, kmh: 0, gust_kmh: null }), 'Viento en calma')
  assert.equal(windOf(null), 'Sin datos de viento')
})

test('the sky in one sentence', () => {
  assert.equal(skyOf({ storm: 'here', rain: 'heavy', hail: true }), 'Tormenta en el aeropuerto, lluvia fuerte y granizo')
  assert.equal(skyOf({ storm: 'near', rain: null, hail: false }), 'Tormenta cerca del aeropuerto')
  assert.equal(skyOf({ storm: null, rain: 'light', hail: false }), 'Lluvia débil')
  assert.equal(skyOf({ storm: null, rain: 'moderate', hail: false }), 'Lluvia moderada')
})

test('a report without storm says what it does not mention, and no data says nothing', () => {
  assert.equal(skyOf(NOTHING), 'Sin tormenta ni lluvia en el reporte')
  assert.equal(skyOf(null), null)
  assert.equal(skyOf(undefined), null)
})

test('a turn of the wind is a fact with its two times, without a cause', () => {
  const turn = { from_deg: 140, to_deg: 270, from_utc: '2026-12-23T03:00:00Z', to_utc: '2026-12-23T03:35:00Z' }
  assert.equal(turnOf(turn), 'El viento giró del sureste al oeste entre las 00:00 y las 00:35')
  assert.equal(turnOf(null), null)
})

test('each kind of expected change', () => {
  const storm = { ...change, wind: null, sky: { storm: 'here', rain: 'heavy', hail: false } }
  assert.equal(changeOf({ ...change, kind: 'from' }), 'Desde las 04:00: viento del suroeste a 9 km/h')
  assert.equal(changeOf(change), 'Empezaría entre las 04:00 y las 05:00: viento del suroeste a 9 km/h')
  assert.equal(changeOf({ ...storm, kind: 'sometimes' }), 'Por momentos entre las 04:00 y las 05:00: tormenta en el aeropuerto y lluvia fuerte')
  assert.equal(changeOf({ ...storm, kind: 'chance', percent: 30 }), 'Posible (30 %) entre las 04:00 y las 05:00: tormenta en el aeropuerto y lluvia fuerte')
  assert.equal(changeOf({ ...storm, kind: 'chance' }), 'Posible entre las 04:00 y las 05:00: tormenta en el aeropuerto y lluvia fuerte')
})

test('wind and sky of a change go together, and a change without them is not told', () => {
  assert.equal(changeOf({ ...change, sky: { storm: null, rain: 'light', hail: false } }), 'Empezaría entre las 04:00 y las 05:00: lluvia débil, viento del suroeste a 9 km/h')
  assert.equal(changeOf({ ...change, wind: null }), null)
})

test('what is expected, in one sentence: a storm, that none is mentioned, or that there is no forecast', () => {
  const storm = { ...change, kind: 'chance', sky: { storm: 'here', rain: null, hail: false } }
  assert.equal(expectedOf({ storm: true, changes: [change, storm] }, NOW), 'Posible entre las 04:00 y las 05:00: tormenta en el aeropuerto') // its wind waits with the whole forecast
  assert.equal(expectedOf({ storm: false, changes: [change] }, NOW), 'El pronóstico no menciona tormentas')
  assert.equal(expectedOf(null, NOW), 'Sin pronóstico para este aeropuerto')
})

test('the hour of one in the morning is singular', () => {
  const late = { ...change, from_utc: '2026-12-23T02:00:00Z', to_utc: '2026-12-23T04:00:00Z' }
  assert.equal(changeOf(late), 'Empezaría entre las 23:00 y la 01:00: viento del suroeste a 9 km/h')
})

test('no forecast is not the same as a forecast without changes', () => {
  assert.deepEqual(forecastOf(null, NOW), ['Sin pronóstico para este aeropuerto'])
  assert.deepEqual(forecastOf({ raw: 'TAF', changes: [] }, NOW), ['Sin cambios de viento ni tormentas previstos en 12 horas'])
  assert.deepEqual(forecastOf({ raw: 'TAF', changes: [change] }, NOW), [changeOf(change)])
})

test('what was expected for an hour that already passed is not told', () => {
  const late = Date.parse('2026-12-23T08:30:00Z')
  const sometimes = { ...change, kind: 'sometimes' }
  assert.deepEqual(forecastOf({ raw: 'TAF', changes: [sometimes, change] }, late), [changeOf(change)])
})

test('a report belongs to an image up to 15 minutes before or after', () => {
  const fresh = (utc) => isFresh({ utc }, '2026-12-23T03:40:00Z')
  assert.deepEqual(['03:25', '03:24', '03:55', '03:56'].map((time) => fresh(`2026-12-23T${time}:00Z`)), [true, false, true, false])
})

test('every report tells its time', () => {
  assert.equal(reportOf({ utc: '2026-12-23T03:35:00Z' }, NOW), 'Reporte de las 00:35, hace 10 min')
})

test('low visibility, with its cause when the report tells one', () => {
  assert.equal(viewOf(null), null)
  assert.equal(viewOf(undefined), null) // data of an earlier version
  assert.equal(viewOf({ cause: 'mist', m: 2000 }), 'Neblina: se ve hasta 2.000 m')
  assert.equal(viewOf({ cause: 'patches', m: null }), 'Bancos de niebla')
  assert.equal(viewOf({ cause: null, m: 3000 }), 'Poca visibilidad: se ve hasta 3.000 m')
})

test('the storm that an airport expects, and never the sentence that says there is none', () => {
  const sky = { storm: 'here', rain: null, hail: false }
  const change = { kind: 'sometimes', from_utc: '2026-12-24T05:00:00Z', to_utc: '2026-12-24T09:00:00Z', wind: null, sky }
  const now = Date.parse('2026-12-23T19:45:00Z')
  assert.match(stormOf({ raw: 'TAF', storm: true, changes: [change] }, now), /^Por momentos entre las 02:00 y las 06:00: tormenta/)
  assert.match(stormOf({ raw: 'TAF', storm: true, changes: [] }, now), /^Tormentas en el pronóstico/)
  assert.equal(stormOf({ raw: 'TAF', storm: false, changes: [] }, now), null)
  assert.equal(stormOf(null, now), null)
})
