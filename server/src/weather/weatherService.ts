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
  updatedAt: string;
};

export type WeatherFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const CACHE_TTL_MS = 30 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 4_000;

function mapWmoCode(code: number, windKmh: number): WeatherSnapshot['condition'] {
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return '雪';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) return '雨';
  if (windKmh >= 28) return '风';
  if (code === 3 || code === 45 || code === 48) return '阴';
  if (code === 1 || code === 2) return '多云';
  return '晴';
}

function buildFallbackWeather(city: string): WeatherSnapshot {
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
    city,
    tempC,
    tempMin: tempC - 3,
    tempMax: tempC + 4,
    condition,
    rainProb: 15,
    windKmh: 10,
    summary: `${city} · ${tempC}°C ${condition}（离线参考）`,
    source: 'fallback',
    updatedAt: new Date().toISOString(),
  };
}

export class WeatherService {
  private readonly cache = new Map<string, { data: WeatherSnapshot; expiresAt: number }>();
  private readonly fetchImpl: WeatherFetch;

  public constructor(fetchImpl?: WeatherFetch) {
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  public async getCityWeather(rawCity?: string): Promise<WeatherSnapshot> {
    const city = (rawCity ?? '').trim() || '上海';
    const key = city.toLowerCase();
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

      const forecastUrl =
        `https://api.open-meteo.com/v1/forecast?latitude=${first.latitude}&longitude=${first.longitude}` +
        '&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&forecast_days=1&timezone=auto';
      const wRes = await this.fetchImpl(forecastUrl, { signal: controller.signal });
      if (!wRes.ok) return buildFallbackWeather(city);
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
      const resolvedCity = first.name?.trim() || city;

      const snapshot: WeatherSnapshot = {
        city: resolvedCity,
        tempC,
        tempMin,
        tempMax,
        condition,
        rainProb,
        windKmh,
        summary: `${resolvedCity} · ${tempC}°C ${condition}（${tempMin}–${tempMax}°C${rainProb >= 35 ? ` · 降水${rainProb}%` : ''}）`,
        source: 'live',
        updatedAt: new Date().toISOString(),
      };
      this.cache.set(key, { data: snapshot, expiresAt: Date.now() + CACHE_TTL_MS });
      return snapshot;
    } catch {
      return buildFallbackWeather(city);
    } finally {
      clearTimeout(timer);
    }
  }
}
