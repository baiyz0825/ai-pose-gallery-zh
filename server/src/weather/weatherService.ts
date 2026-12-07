export type WeatherLocationSource = 'gps' | 'ip' | 'manual' | 'fallback';

export type WeatherSnapshot = {
  city: string;
  tempC: number;
  tempMin: number;
  tempMax: number;
  condition: '晴' | '多云' | '阴' | '雨' | '风' | '雪';
  rainProb: number;
  windKmh: number;
  summary: string;
  source: 'live' | 'fallback';
  locationSource: WeatherLocationSource;
  updatedAt: string;
};

export type WeatherFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const CACHE_TTL_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 4_500;

function mapWmoCode(code: number, windKmh: number): WeatherSnapshot['condition'] {
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '雪';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return '雨';
  if (windKmh >= 28) return '风';
  if (code === 3 || code === 45 || code === 48) return '阴';
  if (code === 1 || code === 2) return '多云';
  return '晴';
}

function buildSummary(
  city: string,
  tempC: number,
  condition: WeatherSnapshot['condition'],
  tempMin: number,
  tempMax: number,
  rainProb: number,
): string {
  return `${city} · ${tempC}°C ${condition}（${tempMin}–${tempMax}°C${rainProb >= 35 ? ` · 降水${rainProb}%` : ''}）`;
}

function buildFallbackWeather(city: string): WeatherSnapshot {
  const safeCity = city.trim() || '当前位置';
  const month = new Date().getMonth() + 1;
  let tempC = 20;
  let condition: WeatherSnapshot['condition'] = '多云';
  if (month === 12 || month <= 2) {
    tempC = 9;
  } else if (month >= 6 && month <= 8) {
    tempC = 29;
    condition = '晴';
  }
  return {
    city: safeCity,
    tempC,
    tempMin: tempC - 3,
    tempMax: tempC + 4,
    condition,
    rainProb: 15,
    windKmh: 10,
    summary: `${safeCity} · ${tempC}°C ${condition}（离线参考）`,
    source: 'fallback',
    locationSource: 'fallback',
    updatedAt: new Date().toISOString(),
  };
}

export function isPublicIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^::ffff:/i, '');
  if (!ip || ip === '::1' || ip === '::' || ip.startsWith('127.')) return false;
  const lower = ip.toLowerCase();
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return false;
  }
  const ipv4Parts = ip.split('.');
  if (ipv4Parts.length === 4) {
    const nums = ipv4Parts.map((part) => Number(part));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    const [a, b] = nums as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  return ip.includes(':');
}

export class WeatherService {
  private readonly cache = new Map<string, { data: WeatherSnapshot; expiresAt: number }>();
  private readonly fetchImpl: WeatherFetch;

  public constructor(fetchImpl?: WeatherFetch) {
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private async fetchOpenMeteoForecast(
    lat: number,
    lon: number,
    city: string,
    locationSource: 'gps' | 'ip' | 'manual',
    signal: AbortSignal,
  ): Promise<WeatherSnapshot | null> {
    const forecastUrl =
      `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      '&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=1&timezone=auto';
    const wRes = await this.fetchImpl(forecastUrl, { signal });
    if (!wRes.ok) return null;
    const wJson = (await wRes.json()) as {
      current?: { temperature_2m?: number; weather_code?: number; wind_speed_10m?: number };
      daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[]; precipitation_probability_max?: number[] };
    };

    const tempC = Math.round(wJson.current?.temperature_2m ?? 20);
    const windKmh = Math.round(wJson.current?.wind_speed_10m ?? 10);
    const code = Math.round(wJson.current?.weather_code ?? 1);
    const tempMin = Math.round(wJson.daily?.temperature_2m_min?.[0] ?? tempC - 3);
    const tempMax = Math.round(wJson.daily?.temperature_2m_max?.[0] ?? tempC + 4);
    const rainProb = Math.round(wJson.daily?.precipitation_probability_max?.[0] ?? 10);
    const condition = mapWmoCode(code, windKmh);
    const safeCity = city.trim() || '当前位置';

    return {
      city: safeCity,
      tempC,
      tempMin,
      tempMax,
      condition,
      rainProb,
      windKmh,
      summary: buildSummary(safeCity, tempC, condition, tempMin, tempMax, rainProb),
      source: 'live',
      locationSource,
      updatedAt: new Date().toISOString(),
    };
  }

  private async reverseGeocodeCity(
    lat: number,
    lon: number,
    signal: AbortSignal,
  ): Promise<string | null> {
    try {
      const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh`;
      const res = await this.fetchImpl(url, { signal });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        city?: string;
        principalSubdivision?: string;
        locality?: string;
      };
      const candidate = json.city?.trim() || json.principalSubdivision?.trim() || json.locality?.trim() || '';
      return candidate || null;
    } catch {
      return null;
    }
  }

  public async getCityWeather(rawCity?: string): Promise<WeatherSnapshot> {
    const city = (rawCity ?? '').trim();
    if (!city) {
      return this.getAutoWeather();
    }
    const key = `city:${city.toLowerCase()}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh&format=json`;
      const geoRes = await this.fetchImpl(geoUrl, { signal: controller.signal });
      if (!geoRes.ok) return buildFallbackWeather(city);
      const geoJson = (await geoRes.json()) as {
        results?: Array<{ latitude?: number; longitude?: number; name?: string }>;
      };
      const first = geoJson.results?.[0];
      if (!first || typeof first.latitude !== 'number' || typeof first.longitude !== 'number') {
        return buildFallbackWeather(city);
      }

      const resolvedCity = first.name?.trim() || city;
      const snapshot = await this.fetchOpenMeteoForecast(
        first.latitude,
        first.longitude,
        resolvedCity,
        'manual',
        controller.signal,
      );
      if (!snapshot) return buildFallbackWeather(city);

      this.cache.set(key, { data: snapshot, expiresAt: Date.now() + CACHE_TTL_MS });
      return snapshot;
    } catch {
      return buildFallbackWeather(city);
    } finally {
      clearTimeout(timer);
    }
  }

  public async getWeatherByCoords(
    lat: number,
    lon: number,
    label?: string,
  ): Promise<WeatherSnapshot> {
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return this.getAutoWeather();
    }

    const key = `coords:${lat.toFixed(2)},${lon.toFixed(2)}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }

    const fallbackCity = label?.trim() || '当前位置';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const [forecast, reverseCity] = await Promise.all([
        this.fetchOpenMeteoForecast(lat, lon, fallbackCity, 'gps', controller.signal),
        this.reverseGeocodeCity(lat, lon, controller.signal),
      ]);
      if (!forecast) {
        return buildFallbackWeather(reverseCity || fallbackCity);
      }
      const resolvedCity = reverseCity || fallbackCity;
      const snapshot: WeatherSnapshot = {
        ...forecast,
        city: resolvedCity,
        summary: buildSummary(
          resolvedCity,
          forecast.tempC,
          forecast.condition,
          forecast.tempMin,
          forecast.tempMax,
          forecast.rainProb,
        ),
        locationSource: 'gps',
      };
      this.cache.set(key, { data: snapshot, expiresAt: Date.now() + CACHE_TTL_MS });
      return snapshot;
    } catch {
      return buildFallbackWeather(fallbackCity);
    } finally {
      clearTimeout(timer);
    }
  }

  public async getAutoWeather(clientIp?: string): Promise<WeatherSnapshot> {
    const publicIp =
      clientIp && isPublicIp(clientIp)
        ? clientIp.trim().replace(/^::ffff:/i, '')
        : '';
    const key = `auto:${publicIp || 'self'}`;
    const cached = this.cache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return cached.data;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      let coords: { lat: number; lon: number; city: string } | null = null;

      try {
        const ipWhoUrl = `https://ipwho.is/${publicIp ? encodeURIComponent(publicIp) : ''}?lang=zh-CN`;
        const res = await this.fetchImpl(ipWhoUrl, { signal: controller.signal });
        if (res.ok) {
          const json = (await res.json()) as {
            success?: boolean;
            latitude?: number;
            longitude?: number;
            city?: string;
            region?: string;
          };
          if (
            json.success === true &&
            typeof json.latitude === 'number' &&
            Number.isFinite(json.latitude) &&
            typeof json.longitude === 'number' &&
            Number.isFinite(json.longitude)
          ) {
            coords = {
              lat: json.latitude,
              lon: json.longitude,
              city: json.city?.trim() || json.region?.trim() || '当前位置',
            };
          }
        }
      } catch {
        // Fallback to secondary IP provider
      }

      if (!coords) {
        try {
          const ipApiUrl = `http://ip-api.com/json/${publicIp ? encodeURIComponent(publicIp) : ''}?lang=zh-CN&fields=status,regionName,city,lat,lon`;
          const res = await this.fetchImpl(ipApiUrl, { signal: controller.signal });
          if (res.ok) {
            const json = (await res.json()) as {
              status?: string;
              lat?: number;
              lon?: number;
              city?: string;
              regionName?: string;
            };
            if (
              json.status === 'success' &&
              typeof json.lat === 'number' &&
              Number.isFinite(json.lat) &&
              typeof json.lon === 'number' &&
              Number.isFinite(json.lon)
            ) {
              coords = {
                lat: json.lat,
                lon: json.lon,
                city: json.city?.trim() || json.regionName?.trim() || '当前位置',
              };
            }
          }
        } catch {
          // Handled below via fallback
        }
      }

      if (!coords) {
        return buildFallbackWeather('当前位置');
      }

      const snapshot = await this.fetchOpenMeteoForecast(
        coords.lat,
        coords.lon,
        coords.city,
        'ip',
        controller.signal,
      );
      if (!snapshot) {
        return buildFallbackWeather(coords.city);
      }

      this.cache.set(key, { data: snapshot, expiresAt: Date.now() + CACHE_TTL_MS });
      return snapshot;
    } catch {
      return buildFallbackWeather('当前位置');
    } finally {
      clearTimeout(timer);
    }
  }
}
