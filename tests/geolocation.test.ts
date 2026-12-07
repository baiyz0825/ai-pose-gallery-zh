import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { weatherQuery } from '../src/api/atelier'
import {
  clearCachedGeoCoords,
  GEO_CACHE_KEY,
  GEO_CACHE_TTL_MS,
  getCachedGeoCoords,
  saveCachedGeoCoords,
} from '../src/lib/geolocation'

const nativeFetch = globalThis.fetch
const nativeWindow = (globalThis as { window?: unknown }).window

function installMockWindow() {
  const store = new Map<string, string>()
  ;(globalThis as { window?: unknown }).window = {
    isSecureContext: true,
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
    },
  }
  return store
}

afterEach(() => {
  globalThis.fetch = nativeFetch
  if (nativeWindow === undefined) {
    delete (globalThis as { window?: unknown }).window
  } else {
    ;(globalThis as { window?: unknown }).window = nativeWindow
  }
})

test('weatherQuery generates expected queryKey and request URL for coords, city, auto, and string forms', async () => {
  const seenUrls: string[] = []
  globalThis.fetch = (async (input) => {
    seenUrls.push(String(input))
    return new Response(
      JSON.stringify({
        data: {
          city: '杭州',
          tempC: 20,
          tempMin: 15,
          tempMax: 24,
          condition: '多云',
          rainProb: 10,
          windKmh: 8,
          summary: '杭州 · 20°C 多云',
          source: 'live',
          locationSource: 'gps',
          updatedAt: new Date().toISOString(),
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch

  const coordsOpts = weatherQuery({ lat: 30.2741, lon: 120.1551 })
  assert.deepEqual(coordsOpts.queryKey, ['atelier', 'weather', 'coords', '30.27', '120.16'])
  await coordsOpts.queryFn!({} as never)

  const cityOpts = weatherQuery({ city: '成都' })
  assert.deepEqual(cityOpts.queryKey, ['atelier', 'weather', 'city', '成都'])
  await cityOpts.queryFn!({} as never)

  const stringOpts = weatherQuery('Tokyo')
  assert.deepEqual(stringOpts.queryKey, ['atelier', 'weather', 'city', 'Tokyo'])
  await stringOpts.queryFn!({} as never)

  const autoOpts = weatherQuery({ auto: true })
  assert.deepEqual(autoOpts.queryKey, ['atelier', 'weather', 'auto'])
  await autoOpts.queryFn!({} as never)

  const defaultOpts = weatherQuery()
  assert.deepEqual(defaultOpts.queryKey, ['atelier', 'weather', 'default'])
  await defaultOpts.queryFn!({} as never)

  assert.deepEqual(seenUrls, [
    '/api/weather?lat=30.2741&lon=120.1551',
    '/api/weather?city=%E6%88%90%E9%83%BD',
    '/api/weather?city=Tokyo',
    '/api/weather?mode=auto',
    '/api/weather',
  ])
})

test('geolocation cache saves, expires after TTL, and clears cleanly', () => {
  const store = installMockWindow()
  const baseNow = 1_700_000_000_000

  const saved = saveCachedGeoCoords(31.23, 121.47, baseNow)
  assert.deepEqual(saved, { lat: 31.23, lon: 121.47, updatedAt: baseNow })
  assert.ok(store.has(GEO_CACHE_KEY))

  assert.deepEqual(getCachedGeoCoords(baseNow + 1000), saved)
  assert.equal(getCachedGeoCoords(baseNow + GEO_CACHE_TTL_MS + 1), null)

  clearCachedGeoCoords()
  assert.equal(getCachedGeoCoords(baseNow), null)
})
