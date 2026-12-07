import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateOutfitMeta,
  buildAvatarGeneratePrompt,
  buildGarmentZhPrompt,
  buildOutfitSynthesizePrompt,
  buildTryOnPrompt,
  computeBmiSummary,
  computeColorHarmony,
  describeUserBodyProfile,
  extractGarmentAttributes,
} from '../src/wardrobe/garmentMeta.js';
import { WeatherService } from '../src/weather/weatherService.js';

test('garmentMeta extracts 6D attributes, avoids duplicate words in zhPrompt, and computes harmony & layering', () => {
  const trenchAttrs = extractGarmentAttributes({
    name: '卡其色防风长风衣',
    category: '外套',
    season: '春秋',
    material: '防水斜纹棉',
    enCaption: 'long oversized khaki waterproof trench coat',
  });
  assert.equal(trenchAttrs.sleeveOrLength, '长款');
  assert.equal(trenchAttrs.fit, '宽松');
  assert.ok(trenchAttrs.weatherFlags?.includes('防风'));
  assert.ok(trenchAttrs.weatherFlags?.includes('防水'));

  // Deduplication in buildGarmentZhPrompt
  const dedup = buildGarmentZhPrompt({
    name: '米白色真丝吊带裙',
    category: '连衣裙',
    colorName: '米白色',
    material: '真丝',
    fit: '修身',
    sleeveOrLength: '无袖',
  });
  assert.equal(dedup.includes('米白色米白色'), false);
  assert.equal(dedup.includes('真丝真丝'), false);
  assert.ok(dedup.includes('修身'));

  // Color harmony
  assert.equal(computeColorHarmony(['#F5F3EE', '#2C2A27']).label, '极简中性色');
  const analogous = computeColorHarmony(['#D8B4A0', '#C48F73']);
  assert.ok(analogous.score >= 88);

  // Outfit aggregation shifts layering temp lower when outerwear + inner/top exist
  const agg = aggregateOutfitMeta([
    {
      name: '白色棉质T恤',
      category: '内搭',
      colorHex: '#FAF9F6',
      material: '纯棉',
      attributes: { tempMin: 16, tempMax: 28, formality: 2, fit: '修身' },
    },
    {
      name: '卡其防水风衣',
      category: '外套',
      colorHex: '#C5B097',
      material: '斜纹棉',
      attributes: { tempMin: 12, tempMax: 22, weatherFlags: ['防风', '防水'], formality: 4, fit: '宽松', sleeveOrLength: '长款' },
    },
    {
      name: '深蓝直筒牛仔裤',
      category: '下装',
      colorHex: '#2F4668',
      material: '丹宁',
      attributes: { tempMin: 10, tempMax: 25, formality: 2, fit: '合身', sleeveOrLength: '长款' },
    },
  ]);

  assert.ok(agg.tempMin < 10);
  assert.ok(agg.weatherFlags.includes('防风'));
  assert.ok(agg.weatherFlags.includes('防水'));
  assert.ok(agg.outfitPrompt.includes('内搭'));
  assert.ok(agg.outfitPrompt.includes('外搭'));
  assert.ok(agg.outfitPrompt.includes('下搭'));

  const synthPrompt = buildOutfitSynthesizePrompt(
    [
      { name: '米白针织开衫', category: '上衣', colorHex: '#F3EFE6' },
      { name: '浅灰阔腿裤', category: '下装', colorHex: '#B6B9BE' },
    ],
    { scene: '日常通勤' },
  );
  assert.ok(synthPrompt.includes('隐形人台'));
  assert.ok(synthPrompt.includes('日常通勤'));
  assert.ok(synthPrompt.includes('绝对不要出现真实人物头脸'));

  const tryOn = buildTryOnPrompt(
    [{ name: '丝绒短袖', category: '上衣', colorHex: '#1F2024' }],
    {
      scene: '约会出游',
      scenePreset: '咖啡馆午后',
      poseMode: 'dwpose',
      userProfile: {
        gender: '女',
        heightCm: 168,
        weightKg: 62,
        bodyType: '梨形',
        shoulderWidth: '适中',
        waistCurve: '丰满曲线',
        portraitNote: '自然肩线',
      },
    },
  );
  assert.ok(tryOn.includes('168cm'));
  assert.ok(tryOn.includes('62kg'));
  assert.ok(tryOn.includes('梨形身材'));
  assert.ok(tryOn.includes('咖啡馆午后'));
  assert.ok(tryOn.includes('骨骼关键点'));

  assert.ok(synthPrompt.includes('禁止凭空新增'));

  const bmi = computeBmiSummary(160, 58);
  assert.ok(bmi && bmi.bmi === 22.7 && bmi.label === '微肉匀称');

  const bodyText = describeUserBodyProfile({
    gender: '女',
    heightCm: 160,
    weightKg: 58,
    bodyType: '梨形',
    shoulderWidth: '窄肩',
    waistCurve: '丰满曲线',
    legRatio: '修长',
  });
  assert.ok(bodyText.includes('窄肩') && bodyText.includes('修长'));

  const avatarPrompt = buildAvatarGeneratePrompt({
    gender: '女',
    heightCm: 160,
    weightKg: 58,
    bodyType: '梨形',
  });
  assert.ok(avatarPrompt.includes('160cm') && avatarPrompt.includes('绝对不要瘦成纸片'));
});

test('WeatherService maps Open-Meteo response, caches hits, and falls back gracefully offline', async () => {
  let fetchCount = 0;
  const mockFetch = async (input: RequestInfo | URL): Promise<Response> => {
    fetchCount += 1;
    const url = String(input);
    if (url.includes('geocoding-api')) {
      return new Response(
        JSON.stringify({ results: [{ name: '上海', latitude: 31.23, longitude: 121.47 }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        current: { temperature_2m: 17.6, precipitation_probability: 75, weather_code: 61, wind_speed_10m: 18 },
        daily: { temperature_2m_min: [13.2], temperature_2m_max: [20.4], precipitation_probability_max: [80] },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const svc = new WeatherService(mockFetch);
  const first = await svc.getCityWeather('上海');
  assert.equal(first.source, 'live');
  assert.equal(first.locationSource, 'manual');
  assert.equal(first.city, '上海');
  assert.equal(first.tempC, 18);
  assert.equal(first.condition, '雨');
  assert.equal(first.rainProb, 80);

  // Cached hit should not call fetch again
  const second = await svc.getCityWeather('上海');
  assert.equal(second.city, '上海');
  assert.equal(fetchCount, 2);

  // Offline / failing fetch falls back cleanly without throwing
  const offlineSvc = new WeatherService(async () => {
    throw new Error('network unreachable');
  });
  const fallback = await offlineSvc.getCityWeather('Hangzhou');
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.locationSource, 'fallback');
  assert.equal(fallback.city, 'Hangzhou');
  assert.ok(typeof fallback.tempC === 'number');
});

test('WeatherService getWeatherByCoords resolves Chinese city name and caches coordinates', async () => {
  let fetchCount = 0;
  const mockFetch = async (input: RequestInfo | URL): Promise<Response> => {
    fetchCount += 1;
    const url = String(input);
    if (url.includes('bigdatacloud.net')) {
      return new Response(
        JSON.stringify({ city: '杭州市', principalSubdivision: '浙江省' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        current: { temperature_2m: 22.4, weather_code: 2, wind_speed_10m: 12 },
        daily: { temperature_2m_min: [16], temperature_2m_max: [25], precipitation_probability_max: [20] },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };

  const svc = new WeatherService(mockFetch);
  const first = await svc.getWeatherByCoords(30.27, 120.15);
  assert.equal(first.source, 'live');
  assert.equal(first.locationSource, 'gps');
  assert.equal(first.city, '杭州市');
  assert.equal(first.tempC, 22);
  assert.equal(fetchCount, 2);

  const second = await svc.getWeatherByCoords(30.27, 120.15);
  assert.equal(second.city, '杭州市');
  assert.equal(fetchCount, 2);
});

test('WeatherService getAutoWeather ignores private IP, falls back to ip-api.com, and handles offline mode', async () => {
  const seenUrls: string[] = [];
  const primarySvc = new WeatherService(async (input) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes('ipwho.is')) {
      return new Response(
        JSON.stringify({ success: true, latitude: 39.9, longitude: 116.4, city: '北京市' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        current: { temperature_2m: 8.2, weather_code: 0, wind_speed_10m: 9 },
        daily: { temperature_2m_min: [2], temperature_2m_max: [11], precipitation_probability_max: [5] },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });

  const ipRes = await primarySvc.getAutoWeather('172.16.5.20');
  assert.equal(ipRes.source, 'live');
  assert.equal(ipRes.locationSource, 'ip');
  assert.equal(ipRes.city, '北京市');
  assert.ok(!seenUrls.some((u) => u.includes('172.16.5.20')));

  const cachedIpRes = await primarySvc.getAutoWeather('10.0.0.2');
  assert.equal(cachedIpRes.city, '北京市');
  assert.equal(seenUrls.length, 2);

  const secondarySvc = new WeatherService(async (input) => {
    const url = String(input);
    if (url.includes('ipwho.is')) {
      return new Response('rate limited', { status: 429 });
    }
    if (url.includes('ip-api.com')) {
      return new Response(
        JSON.stringify({ status: 'success', lat: 30.57, lon: 104.06, city: '成都市' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        current: { temperature_2m: 15, weather_code: 3, wind_speed_10m: 6 },
        daily: { temperature_2m_min: [11], temperature_2m_max: [18], precipitation_probability_max: [30] },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
  const fallbackIpRes = await secondarySvc.getAutoWeather();
  assert.equal(fallbackIpRes.source, 'live');
  assert.equal(fallbackIpRes.locationSource, 'ip');
  assert.equal(fallbackIpRes.city, '成都市');

  const offlineSvc = new WeatherService(async () => {
    throw new Error('offline');
  });
  const offlineRes = await offlineSvc.getAutoWeather();
  assert.equal(offlineRes.source, 'fallback');
  assert.equal(offlineRes.locationSource, 'fallback');
  assert.equal(offlineRes.city, '当前位置');
});
