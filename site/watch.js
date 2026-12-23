/** Where the device is, and how it calls for attention. Nothing of this leaves the device. */

const OLD_MS = 5 * 60 * 1000
const WAIT_MS = 30 * 1000

let following = null
let audio = null
let lock = null
let loud = false

/** Tells the place of the device now and each time that it changes. `onFail` gets if it was the person who said no. */
export function follow(onPlace, onFail) {
  unfollow()
  if (!navigator.geolocation) return onFail(false)
  following = navigator.geolocation.watchPosition(
    ({ coords }) => onPlace({ lat: coords.latitude, lon: coords.longitude }),
    ({ code }) => onFail(code === 1),
    { maximumAge: OLD_MS, timeout: WAIT_MS },
  )
}

export function unfollow() {
  if (following !== null) navigator.geolocation.clearWatch(following)
  following = null
}

/** If the browser would tell the place without asking again. */
export async function mayFollow() {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'
  } catch {
    return false // an old browser cannot tell: the person presses the button again
  }
}

async function keepScreenOn() {
  try {
    lock = await navigator.wakeLock?.request('screen')
  } catch (error) {
    console.warn('The screen may turn off', error) // low battery, for example
  }
}

/** Sound, vibration and a screen that stays on. A browser only allows sound after a tap, so this is called from one. */
export async function setLoud(on) {
  loud = on
  if (!on) {
    lock?.release()
    lock = null
    return
  }
  audio ??= new AudioContext()
  await Promise.all([audio.resume(), keepScreenOn()])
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
  if (document.hidden || !loud) return
  audio.resume()
  keepScreenOn()
})
