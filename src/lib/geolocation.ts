export interface CachedGeoCoords {
  lat: number
  lon: number
  updatedAt: number
}

export const GEO_CACHE_KEY = 'atelier.geo.coords.v1'
export const GEO_CACHE_TTL_MS = 6 * 60 * 60 * 1000

export function isBrowserGeolocationAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator !== 'undefined' &&
    'geolocation' in navigator
  )
}

export function getCachedGeoCoords(now = Date.now()): CachedGeoCoords | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(GEO_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CachedGeoCoords>
    if (
      typeof parsed.lat !== 'number' ||
      !Number.isFinite(parsed.lat) ||
      parsed.lat < -90 ||
      parsed.lat > 90 ||
      typeof parsed.lon !== 'number' ||
      !Number.isFinite(parsed.lon) ||
      parsed.lon < -180 ||
      parsed.lon > 180 ||
      typeof parsed.updatedAt !== 'number' ||
      !Number.isFinite(parsed.updatedAt)
    ) {
      return null
    }
    if (now - parsed.updatedAt > GEO_CACHE_TTL_MS) {
      return null
    }
    return { lat: parsed.lat, lon: parsed.lon, updatedAt: parsed.updatedAt }
  } catch {
    return null
  }
}

export function saveCachedGeoCoords(
  lat: number,
  lon: number,
  now = Date.now(),
): CachedGeoCoords {
  const payload: CachedGeoCoords = { lat, lon, updatedAt: now }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(GEO_CACHE_KEY, JSON.stringify(payload))
    } catch {
      // Ignore storage quota errors
    }
  }
  return payload
}

export function clearCachedGeoCoords(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(GEO_CACHE_KEY)
  } catch {
    // Ignore
  }
}

export function requestBrowserGeoCoords(timeoutMs = 8000): Promise<CachedGeoCoords> {
  if (!isBrowserGeolocationAvailable()) {
    return Promise.reject(new Error('insecure'))
  }
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const saved = saveCachedGeoCoords(pos.coords.latitude, pos.coords.longitude)
        resolve(saved)
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          reject(new Error('denied'))
        } else if (err.code === err.TIMEOUT) {
          reject(new Error('timeout'))
        } else {
          reject(new Error('unavailable'))
        }
      },
      {
        enableHighAccuracy: false,
        timeout: timeoutMs,
        maximumAge: 10 * 60 * 1000,
      },
    )
  })
}

export async function trySilentBrowserGeoCoords(): Promise<CachedGeoCoords | null> {
  if (!isBrowserGeolocationAvailable()) return null
  try {
    if (!navigator.permissions?.query) return null
    const status = await navigator.permissions.query({
      name: 'geolocation' as PermissionName,
    })
    if (status.state !== 'granted') return null
    return await requestBrowserGeoCoords(6000)
  } catch {
    return null
  }
}
