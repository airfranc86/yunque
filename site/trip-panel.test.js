// The panel of "Mi ruta" with a page, a GPS and a clock of its own: what a followed car is told.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { destination } from './geo.js'

// watch.js listens to the page as soon as it is read.
globalThis.document = { addEventListener: () => {} }
const { tripPanel } = await import('./trip-panel.js')

const MIN = 60000
const IMAGE = '2026-12-23T20:00:00Z'
const NOW = Date.parse('2026-12-23T20:17:00Z')
// East along the parallel of 32° S, 100 km in each hour, from 64° W.
const place = (km) => { const [lon, lat] = destination(-32, -64, 90, km); return [lon, lat] }
const route = { geometry: { coordinates: Array.from({ length: 41 }, (_, i) => place(i * 10)) }, duration: 4 * 3600, distance: 400000, legs: [{ annotation: { duration: Array(40).fill(360) } }] }
// At km 0 of the road, going east at 60 km/h: behind a car that drives, on the way to one that stands at km 50.
const [lon, lat] = place(0)
const storm = { id: 'c1', lat, lon, area: [[lat, lon]], speed_kmh: 60, bearing_deg: 90, level: 'strong', flashes: 90, track: [[IMAGE, lat, lon, -65, lat, lon, 90]] }
const core = [0, 60, 120, 180, 240, 300, 360].map((b) => destination(lat, lon, b, 4))
const data = { image_utc: IMAGE, cells: [storm], frames: [{ utc: IMAGE, cores: [core] }] }
const towns = ['Origen', 'Destino'].map((name, i) => ({ geometry: { coordinates: place(i * 400) }, properties: { name, country: 'AR', people: 1000 } }))

function fake(name, textContent = '') {
  const node = {
    textContent, value: '', kids: [], on: {},
    addEventListener: (type, call) => { node.on[type] = call },
    append: (...kids) => node.kids.push(...kids),
    replaceChildren: (...kids) => { node.kids = kids },
    querySelector: () => null,
    focus: () => {},
    get outerHTML() { return `<${name}>${node.textContent}${node.innerHTML}</${name}>` },
    get innerHTML() { return node.kids.map((kid) => kid.outerHTML ?? '').join('') },
  }
  return node
}

/** A panel whose trip from km 0 is followed from km 50, and how to move the car and the clock. */
async function followedAt50() {
  const nodes = {}
  let watched = null
  document.getElementById = (id) => (nodes[id] ??= fake('div'))
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ code: 'Ok', routes: [route] }) })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation: { watchPosition: (call) => { watched = call; return 1 }, clearWatch: () => {} } } })
  const panel = tripPanel({
    element: fake, icon: () => fake('svg'), row: ({ title, open }) => Object.assign(fake('li', title), { open }),
    riskBox: () => fake('div'), credits: (text) => text && fake('p', text), loudButton: () => fake('button'),
    towns: () => towns, data: () => data, alerts: () => null, alertsNote: () => null,
    draw: () => {}, mark: () => {}, go: () => {}, lead: () => {}, changed: () => {},
  })
  panel.propose(towns[0])
  nodes['trip-to'].value = 'Destino'
  nodes['trip-to'].on.input()
  nodes['trip-to-found'].kids[0].open()
  nodes['trip-ask'].on.submit({ preventDefault: () => {} })
  await new Promise(setImmediate)
  nodes['trip-answer'].kids.find((kid) => kid.textContent === 'Seguir el viaje con el GPS').on.click()
  const at = (km) => {
    const [longitude, latitude] = place(km)
    watched({ coords: { latitude, longitude, accuracy: 20 } })
  }
  const after = (minutes, km) => {
    mock.timers.tick(minutes * MIN)
    at(km)
  }
  at(50)
  return { after, titles: () => panel.alarms(Date.now()).map(({ title }) => title), told: () => nodes['trip-answer'].innerHTML }
}

const COMING = 'Una tormenta con rayos va hacia el lugar donde está el auto'

test('a car that stands is warned of a storm that comes from behind, until it leaves', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  car.after(1, 50.1) // the noise of the GPS
  car.after(1, 50)
  assert.deepEqual(car.titles(), [])
  car.after(1, 50.1)
  assert.deepEqual(car.titles(), [COMING])
  assert.ok(car.told().includes(COMING))
  assert.ok(!car.told().includes('No se ven tormentas'))
  car.after(1, 52)
  assert.deepEqual(car.titles(), [])
  assert.ok(car.told().includes('No se ven tormentas'))
})

test('a car that sends no more places counts as standing where it was', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  mock.timers.tick(3 * MIN)
  assert.deepEqual(car.titles(), [COMING])
})

test('a car that keeps driving is not warned of what it leaves behind', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  for (const km of [52, 54, 56, 58, 60]) car.after(1, km)
  assert.deepEqual(car.titles(), [])
  assert.ok(car.told().includes('No se ven tormentas'))
})
