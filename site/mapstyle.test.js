import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mapStyle, NEAR_ZOOM, THEMES, unlisted } from './mapstyle.js'

const brightness = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [low, high] = [brightness(a), brightness(b)].sort((x, y) => x - y)
  return (high + 0.05) / (low + 0.05)
}
const layer = (theme, id) => mapStyle(theme).layers.find((l) => l.id === id)

test('both maps have the same layers, so changing one for the other only repaints', () => {
  const ids = Object.keys(THEMES).map((theme) => mapStyle(theme).layers.map((l) => l.id))
  assert.equal(ids.length, 2)
  assert.deepEqual(ids[0], ids[1])
})

test('only the light map shows the relief', () => {
  for (const id of ['heights', 'shade']) {
    assert.equal(layer('relief', id).layout.visibility, 'visible')
    assert.equal(layer('dark', id).layout.visibility, 'none')
  }
})

test('the dark map is grey, not black', () => {
  assert.ok(brightness(THEMES.dark.land) > 0.03)
})

test('the names of the cities are above the image, the arrows and the cells', () => {
  const ids = mapStyle('dark').layers.map((l) => l.id)
  for (const below of ['sky', 'zone', 'arrow', 'cell']) {
    assert.ok(ids.indexOf('city') > ids.indexOf(below), below)
  }
})

test('names and arrows can be read on both maps', () => {
  for (const { land, label, halo, move, edge } of Object.values(THEMES)) {
    assert.ok(contrast(label, land) >= 4.5)
    assert.ok(contrast(label, halo) >= 4.5)
    assert.ok(contrast(move, edge) >= 4.5)
  }
})

test('villages of the base map are drawn only where the list has no city', () => {
  const cities = { features: [{ geometry: { coordinates: [-64.18, -31.41] } }, { geometry: { coordinates: [-60.66, -32.95] } }] }
  const [, , far] = unlisted(cities)
  const [compare, [operator, places], metres] = far
  assert.deepEqual([compare, operator, places.type], ['>', 'distance', 'MultiPoint'])
  assert.deepEqual(places.coordinates, [[-64.18, -31.41], [-60.66, -32.95]])
  assert.ok(metres >= 1000 && metres <= 5000)
})

test('the mark of an airport is under the point and the arrow of a cell, and above the image', () => {
  const ids = mapStyle('dark').layers.map((l) => l.id)
  assert.ok(ids.indexOf('airport') > ids.indexOf('sky'))
  assert.ok(ids.indexOf('airport') < ids.indexOf('arrow-halo'))
})

test('with the whole country in view there are storms and alerts, and the airports wait for a closer zoom', () => {
  for (const theme of Object.keys(THEMES)) {
    assert.equal(layer(theme, 'airport').minzoom, NEAR_ZOOM)
    assert.equal(layer(theme, 'airport-room').minzoom, NEAR_ZOOM)
    assert.equal(layer(theme, 'risk').minzoom, undefined)
  }
})

test('the route can be told from the arrow: it is dashed', () => {
  assert.ok(layer('dark', 'route').paint['line-dasharray'])
  assert.equal(layer('dark', 'arrow').paint['line-dasharray'], undefined)
})

test('the circles have an edge under them, so that they are not lost over the cloud', () => {
  const cloud = '#ffc454' // the middle of the scale of the image
  for (const theme of Object.keys(THEMES)) {
    const ids = mapStyle(theme).layers.map((l) => l.id)
    assert.equal(ids.indexOf('zone-halo') + 1, ids.indexOf('zone-edge'))
    const [halo, edge] = ['zone-halo', 'zone-edge'].map((id) => layer(theme, id).paint)
    assert.ok(halo['line-width'] > edge['line-width'])
    assert.ok(Math.max(contrast(halo['line-color'], cloud), contrast(edge['line-color'], cloud)) >= 3)
  }
})

test('a cell without flashes is a hollow point, in both maps', () => {
  for (const theme of ['dark', 'relief']) {
    const { paint } = mapStyle(theme).layers.find((layer) => layer.id === 'cell')
    assert.deepEqual(paint['circle-color'], ['case', ['get', 'quiet'], THEMES[theme].edge, THEMES[theme].move])
    assert.deepEqual(paint['circle-stroke-color'], ['case', ['get', 'quiet'], THEMES[theme].move, THEMES[theme].edge])
  }
})

test('the active cores are outlined and never filled, so that the cloud stays in view', () => {
  const cloud = '#ffc454'
  for (const theme of Object.keys(THEMES)) {
    const layers = mapStyle(theme).layers
    const own = layers.filter(({ source }) => source === 'cores')
    assert.deepEqual(own.map(({ id, type }) => [id, type]), [['core-halo', 'line'], ['core', 'line']])
    const [halo, line] = own.map(({ paint }) => paint)
    for (const zoom of [4, 6]) assert.ok(halo['line-width'][zoom] > line['line-width'][zoom]) // from afar, and close
    assert.ok(Math.max(contrast(halo['line-color'], cloud), contrast(line['line-color'], cloud)) >= 3)
    assert.ok(contrast(line['line-color'], halo['line-color']) >= 4.5)
    const ids = layers.map(({ id }) => id)
    assert.ok(ids.indexOf('core') > ids.indexOf('sky') && ids.indexOf('core') < ids.indexOf('arrow-halo'))
  }
})

test('an alert of the SMN is a triangle over the names and never over a storm, and its area is only a line', () => {
  for (const theme of Object.keys(THEMES)) {
    const layers = mapStyle(theme).layers
    const ids = layers.map(({ id }) => id)
    assert.ok(ids.indexOf('risk') > ids.indexOf('city') && ids.indexOf('risk') < ids.indexOf('cell-room'))
    assert.notEqual(layer(theme, 'risk').layout['icon-allow-overlap'], true)
    assert.equal(layer(theme, 'risk-area').type, 'line')
  }
})

test('what cannot be seen yet of a trip is told from the rest, and its dangers go over it', () => {
  for (const theme of Object.keys(THEMES)) {
    const ids = mapStyle(theme).layers.map(({ id }) => id)
    assert.ok(layer(theme, 'trip-later').paint['line-dasharray'])
    assert.equal(layer(theme, 'trip').paint['line-dasharray'], undefined)
    assert.ok(ids.indexOf('trip-storm') > ids.indexOf('trip') && ids.indexOf('trip-halo') > ids.indexOf('sky'))
    assert.ok(ids.indexOf('trip-end') < ids.indexOf('arrow-halo')) // the storms stay over the road
  }
})
