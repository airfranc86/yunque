// The panel of "Mi ruta" with a page, a GPS and a clock of its own: what a followed car is told.
import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { destination } from './geo.js'
import { isSame, wasTold } from './risk.js'

// watch.js listens to the page as soon as it is read.
globalThis.document = { addEventListener: () => {} }
const { tripPanel } = await import('./trip-panel.js')

const MIN = 60000
const IMAGE = '2026-12-23T20:00:00Z'
const NOW = Date.parse('2026-12-23T20:17:00Z')
// East along the parallel of 32° S, 100 km in each hour, from 64° W.
const place = (km) => { const [lon, lat] = destination(-32, -64, 90, km); return [lon, lat] }
const route = { geometry: { coordinates: Array.from({ length: 41 }, (_, i) => place(i * 10)) }, duration: 4 * 3600, distance: 400000, legs: [{ annotation: { duration: Array(40).fill(360) } }] }
/** A storm on the road at this kilometre, going east, and its lightning of now around it. */
function stormAt(km, speed) {
  const [lon, lat] = place(km)
  const cell = { id: `c${km}`, lat, lon, area: [[lat, lon]], speed_kmh: speed, bearing_deg: 90, level: 'strong', flashes: 90, track: [[IMAGE, lat, lon, -65, lat, lon, 90]] }
  return { cell, core: [0, 60, 120, 180, 240, 300, 360].map((b) => destination(lat, lon, b, 4)) }
}
const weather = (...storms) => ({ image_utc: IMAGE, cells: storms.flatMap(({ cell }) => cell ?? []), cores: storms.map(({ cell }) => cell ?? { speed_kmh: null, bearing_deg: null }), frames: [{ utc: IMAGE, cores: storms.map(({ core }) => core) }] })
/** Lightning that belongs to no storm of the image, as happens under a warmer cloud. */
const lightningAt = (km) => ({ core: stormAt(km, 0).core })
// Behind a car that drives, on the way to one that stands at km 50.
const data = weather(stormAt(0, 60))
const towns = ['Origen', 'Destino'].map((name, i) => ({ geometry: { coordinates: place(i * 400) }, properties: { name, country: 'AR', province: 'Córdoba', people: 1000 } }))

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
async function followedAt50(seen = data, list = towns) {
  const nodes = {}
  let watched = null
  document.getElementById = (id) => (nodes[id] ??= fake('div'))
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ code: 'Ok', routes: [route] }) })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { geolocation: { watchPosition: (call) => { watched = call; return 1 }, clearWatch: () => {} } } })
  const panel = tripPanel({
    element: fake, icon: () => fake('svg'), row: ({ title, open }) => Object.assign(fake('li', title), { open }),
    riskBox: () => fake('div'), credits: (text) => text && fake('p', text), loudButton: () => fake('button'),
    towns: () => list, data: () => seen, noData: () => true, alerts: () => null, alertsNote: () => null,
    draw: () => {}, mark: () => {}, go: () => {}, lead: () => {}, changed: () => {},
  })
  panel.propose(list[0])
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
  const alarms = () => panel.alarms(Date.now())
  return { after, alarms, titles: () => alarms().map(({ title }) => title), told: () => nodes['trip-answer'].innerHTML }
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
  const [first] = car.alarms()
  mock.timers.tick(15 * MIN) // the planned car would be 25 km further: the alarm that was closed must not call again
  assert.ok(isSame(car.alarms()[0], first))
})

test('a storm that is less urgent for a standing car does not take the headline from the road', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  // Behind, a slow one that is late to reach km 50. At km 90, one that stays: the road meets it.
  const car = await followedAt50(weather(stormAt(0, 35), stormAt(90, 0)))
  for (const km of [50, 50, 50]) car.after(1, km)
  const wait = car.alarms().find(({ waits }) => waits)
  assert.equal(wait.level, 'orange')
  assert.ok(car.told().includes('<h2>Hay riesgo de cruzarse con una tormenta con rayos</h2>'))
  assert.ok(!car.told().includes(COMING))
  assert.ok(wait.odds && !car.told().includes(wait.odds))
})

/** The alarms that still call after the person closes the first one. */
const afterClosing = (alarms) => alarms.filter((one) => !wasTold(one, [{ ...alarms[0], at: Date.now() }], Date.now() - 1))

test('two storms far apart on one stretch call each by itself, and both say where the stretch ends', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(weather(stormAt(70, 0), stormAt(140, 0)))
  const [near, far, ...more] = car.alarms()
  assert.deepEqual([more, afterClosing(car.alarms()).map(({ road }) => road)], [[], [far.road]])
  assert.ok(far.road[0] > near.road[0] && far.road[1] === near.road[1])
  assert.equal(far.text.split('.')[0], near.text.split('.')[0]) // when the car would be out of it
  assert.equal(car.told().match(/<li>/g).length, 1) // the list still tells one stretch
})

test('lightning without a storm of its own calls apart from a storm far from it', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(weather(lightningAt(70), stormAt(140, 0)))
  const [, far, ...more] = car.alarms()
  assert.deepEqual([more, afterClosing(car.alarms()).map(({ road }) => road)], [[], [far.road]])
})

test('closing the alarm of a standing car closes the one of the road about the same storm', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  for (const storm of [stormAt(50, 0), lightningAt(50)]) {
    const car = await followedAt50(weather(storm))
    for (const km of [50, 50, 50]) car.after(1, km)
    assert.deepEqual(car.alarms().map(({ waits }) => Boolean(waits)), [true, false])
    assert.deepEqual(afterClosing(car.alarms()), [])
  }
})

test('a closed alarm stays closed when the next image gives or takes the storm of its lightning', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  // The cloud of a storm whose point is 70 km from the lightning that it covers, as large ones are.
  const [lon, lat] = place(70)
  const cloud = { ...stormAt(140, 0).cell, area: [[lat, lon]] }
  for (const [before, after] of [[[], [cloud]], [[cloud], []]]) {
    const seen = { ...weather(lightningAt(70)), cells: before }
    const car = await followedAt50(seen)
    const [told] = car.alarms()
    seen.cells = after
    car.after(1, 50.1)
    assert.ok(isSame(car.alarms()[0], told))
  }
})

test('two storms close to each other call once', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(weather(stormAt(70, 0), stormAt(90, 0)))
  assert.equal(car.alarms().length, 1)
})

test('without data the panel says that nobody knows, and the car can still be followed', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50(null)
  for (const km of [50, 50, 50]) car.after(1, km)
  assert.ok(car.told().includes('<h2>Sin datos: no se sabe si hay tormentas en el camino</h2>'))
  assert.ok(car.told().includes('Cambiar') && car.told().includes('Dejar de seguir'))
  assert.deepEqual(car.titles(), [])
})

test('a car that keeps driving is not warned of what it leaves behind', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const car = await followedAt50()
  for (const km of [52, 54, 56, 58, 60]) car.after(1, km)
  assert.deepEqual(car.titles(), [])
  assert.ok(car.told().includes('No se ven tormentas'))
})

test('a trip that leaves Argentina does not say that there are no alerts', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: NOW })
  t.after(() => mock.timers.reset())
  const [from, to] = towns
  const out = [from, { ...to, properties: { ...to.properties, country: 'BR', province: 'Paraná' } }]
  const car = await followedAt50(data, out)
  assert.ok(car.told().includes('El SMN solo emite alertas para Argentina.'))
  assert.ok(!car.told().includes('Sin alertas del SMN'))
})
