/** Where the device is, and how it calls for attention. Nothing of this leaves the device. */

const OLD_MS = 5 * 60 * 1000
const WAIT_MS = 30 * 1000

let audio = null
let lock = null
let loud = false
let awake = false

/**
 * Tells the place of the device now and each time that it changes, with its error in km, until the function that it
 * returns is called. `onFail` gets if it was the person who said no. `exact` turns the GPS on, which spends battery.
 */
export function follow(onPlace, onFail, exact = false) {
  if (!navigator.geolocation) {
    onFail(false)
    return () => {}
  }
  const id = navigator.geolocation.watchPosition(
    ({ coords }) => onPlace({ lat: coords.latitude, lon: coords.longitude, error: coords.accuracy / 1000 }),
    ({ code }) => onFail(code === 1),
    { maximumAge: exact ? 0 : OLD_MS, timeout: WAIT_MS, enableHighAccuracy: exact },
  )
  return () => navigator.geolocation.clearWatch(id)
}

/** If the browser would tell the place without asking again. */
export async function mayFollow() {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'
  } catch {
    return false // an old browser cannot tell: the person presses the button again
  }
}

/** The screen stays on while the alarm has sound or a trip is followed. */
async function holdScreen() {
  try {
    if ((loud || awake) && (!lock || lock.released)) lock = await navigator.wakeLock?.request('screen')
  } catch (error) {
    console.warn('The screen may turn off', error) // low battery, for example
  }
  if (loud || awake) return
  lock?.release()
  lock = null
}

export function setAwake(on) {
  awake = on
  return holdScreen()
}

/** Sound, vibration and a screen that stays on. A browser only allows sound after a tap, so this is called from one. */
export async function setLoud(on) {
  loud = on
  if (!on) return holdScreen()
  audio ??= new AudioContext()
  await Promise.all([audio.resume(), holdScreen()])
}

/** `times` calls of three notes that go up. */
export function ring(times) {
  if (!loud) return
  navigator.vibrate?.(Array.from({ length: times }, () => [350, 120, 350, 400]).flat())
  if (audio.state !== 'running') return
  for (let i = 0; i < times * 4; i++) {
    if (i % 4 === 3) continue // the silence between two calls
    const start = audio.currentTime + i * 0.22
    const note = new OscillatorNode(audio, { type: 'triangle', frequency: [660, 880, 1175][i % 4] })
    const volume = new GainNode(audio, { gain: 0 })
    volume.gain.linearRampToValueAtTime(0, start)
    volume.gain.linearRampToValueAtTime(0.5, start + 0.02)
    volume.gain.exponentialRampToValueAtTime(0.001, start + 0.2)
    note.connect(volume).connect(audio.destination)
    note.start(start)
    note.stop(start + 0.21)
  }
}

// The browser drops both when the page is hidden.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return
  if (loud) audio.resume()
  holdScreen()
})
