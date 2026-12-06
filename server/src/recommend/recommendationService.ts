import type { SqliteDatabase } from '../db/database.js';
import { OutfitRepository } from '../outfit/outfitRepository.js';
import { OutfitService, type OutfitView } from '../outfit/outfitService.js';
import { SettingsService } from '../settings/settingsService.js';
import { WardrobeRepository, type WardrobeSeason } from '../wardrobe/wardrobeRepository.js';
import { WardrobeService, type WardrobeItemView } from '../wardrobe/wardrobeService.js';

export type RagRecommendationView = {
  id: string;
  title: string;
  scene: string;
  season: WardrobeSeason;
  tempRange: string;
  matchScore: number;
  styleTags: string[];
  itemIds: string[];
  reasoning: string;
  revivesIdleId: string | null;
};

export type RecommendationQueryInput = {
  query?: string;
  scene?: string;
  weatherTemp?: number;
  preferIdle?: boolean;
  limit?: number;
};

export type RecommendationFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const ALLOWED_FIELDS = new Set(['query', 'scene', 'weatherTemp', 'preferIdle', 'limit']);

export class RecommendationServiceError extends Error {
  public constructor(
    public readonly code: 'VALIDATION_ERROR',
    message: string,
  ) {
    super(message);
    this.name = 'RecommendationServiceError';
  }
}

function fail(message: string): never {
  throw new RecommendationServiceError('VALIDATION_ERROR', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeSlotCategory(rawCategory: string | undefined): string {
  const cat = (rawCategory ?? '').trim();
  const lower = cat.toLowerCase();
  if (cat === '外套' || lower === 'outerwear') return '外套';
  if (cat === '上衣' || lower === 'upper' || lower === 'top') return '上衣';
  if (cat === '内搭' || lower === 'inner') return '内搭';
  if (cat === '下装' || lower === 'lower' || lower === 'bottom') return '下装';
  if (cat === '连衣裙' || lower === 'onepiece' || lower === 'dress') return '连衣裙';
  if (cat === '鞋履' || lower === 'shoes') return '鞋履';
  if (cat === '包袋' || lower === 'bag') return '包袋';
  if (cat === '帽子' || lower === 'hat') return '帽子';
  if (cat === '袜饰' || lower === 'socks') return '袜饰';
  if (cat === '配饰' || lower === 'accessory') return '配饰';
  return cat || '其他';
}

function parseTempFromQuery(query: string): number | undefined {
  const match = /(-?\d{1,2})\s*(?:°\s*C|℃|度)/i.exec(query);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

function inferSceneFromText(text: string): string | undefined {
  if (/正式|客户|商务|会议|面试|西装|利落/.test(text)) return '正式场合';
  if (/约会|美术馆|法式|优雅|浪漫|晚餐/.test(text)) return '约会出游';
  if (/周末|休闲|松弛|丹宁|牛仔|逛街|运动/.test(text)) return '周末休闲';
  if (/通勤|上班|办公|阴雨|职场/.test(text)) return '日常通勤';
  return undefined;
}

function extractSearchTerms(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const rawTokens = trimmed
    .split(/[\s,，。、；;！!？?]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !/^\d+°?c$/i.test(t));

  const expanded = new Set<string>(rawTokens);
  const cjkKeywords = [
    '西装', '风衣', '大衣', '外套', '衬衫', '针织', '毛衣', '卫衣', 'T恤',
    '牛仔', '丹宁', '半身裙', '连衣裙', '阔腿裤', '短裤', '长裤',
    '通勤', '约会', '周末', '正式', '法式', '利落', '松弛', '阴雨', '保暖',
    '米白', '象牙白', '卡其', '黑', '白', '蓝', '粉', '灰', '绿',
    '乐福鞋', '运动鞋', '靴', '包',
  ];
  for (const kw of cjkKeywords) {
    if (trimmed.includes(kw)) expanded.add(kw);
  }
  return Array.from(expanded);
}

function deriveTempRange(items: WardrobeItemView[], temp?: number): string {
  if (temp !== undefined) {
    const low = Math.max(-5, Math.round(temp - 3));
    const high = Math.min(38, Math.round(temp + 4));
    return `${low}°C – ${high}°C`;
  }
  const hasWinter = items.some((i) => i.season === '冬季');
  const hasSummer = items.some((i) => i.season === '夏季');
  const hasOuter = items.some((i) => normalizeSlotCategory(i.currentVersion.category) === '外套');
  if (hasWinter) return '5°C – 14°C';
  if (hasSummer && !hasOuter) return '25°C – 33°C';
  if (hasOuter) return '14°C – 21°C';
  return '18°C – 25°C';
}

function deriveSeason(items: WardrobeItemView[], temp?: number): WardrobeSeason {
  if (temp !== undefined) {
    if (temp < 14) return '冬季';
    if (temp > 26) return '夏季';
    return '春秋';
  }
  if (items.some((i) => i.season === '冬季')) return '冬季';
  if (items.some((i) => i.season === '夏季') && !items.some((i) => normalizeSlotCategory(i.currentVersion.category) === '外套')) {
    return '夏季';
  }
  if (items.some((i) => i.season === '春秋')) return '春秋';
  return '四季';
}

function itemMatchesText(item: WardrobeItemView, terms: string[]): boolean {
  if (terms.length === 0) return false;
  const haystack = [
    item.currentVersion.name ?? '',
    item.currentVersion.category ?? '',
    item.colorName,
    item.material,
    item.season,
    ...(item.currentVersion.tags ?? []),
  ]
    .join(' ')
    .toLowerCase();
  return terms.some((term) => haystack.includes(term.toLowerCase()));
}

type CandidateCombo = {
  id: string;
  title: string;
  scene: string;
  items: WardrobeItemView[];
  outfit?: OutfitView;
};

export class RecommendationService {
  private readonly wardrobe: WardrobeService;
  private readonly wardrobeRepo: WardrobeRepository;
  private readonly outfits: OutfitService;
  private readonly outfitRepo: OutfitRepository;
  private readonly settings: SettingsService;
  private readonly fetchImpl: RecommendationFetch;

  public constructor(
    database: SqliteDatabase,
    fetchImpl?: RecommendationFetch,
  ) {
    this.wardrobe = new WardrobeService(database);
    this.wardrobeRepo = new WardrobeRepository(database);
    this.outfits = new OutfitService(database);
    this.outfitRepo = new OutfitRepository(database);
    this.settings = new SettingsService(database, fetchImpl);
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  public async query(input: unknown): Promise<RagRecommendationView[]> {
    if (input !== undefined && input !== null && !isRecord(input)) {
      fail('request body must be an object');
    }
    const payload = isRecord(input) ? input : {};
    for (const key of Object.keys(payload)) {
      if (!ALLOWED_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }

    const queryText = typeof payload.query === 'string' ? payload.query.trim() : '';
    if (payload.query !== undefined && typeof payload.query !== 'string') {
      fail('query must be a string');
    }

    let sceneFilter: string | undefined;
    if (payload.scene !== undefined && payload.scene !== null) {
      if (typeof payload.scene !== 'string') fail('scene must be a string');
      if (payload.scene.trim() !== '') sceneFilter = payload.scene.trim();
    }

    let weatherTemp: number | undefined;
    if (payload.weatherTemp !== undefined && payload.weatherTemp !== null) {
      if (typeof payload.weatherTemp !== 'number' || !Number.isFinite(payload.weatherTemp)) {
        fail('weatherTemp must be a finite number');
      }
      weatherTemp = payload.weatherTemp;
    } else if (queryText) {
      weatherTemp = parseTempFromQuery(queryText);
    }

    let preferIdle = false;
    if (payload.preferIdle !== undefined) {
      if (typeof payload.preferIdle !== 'boolean') fail('preferIdle must be a boolean');
      preferIdle = payload.preferIdle;
    }
    if (!preferIdle && /闲置|90\s*天|唤醒/.test(queryText)) {
      preferIdle = true;
    }

    let limit = 6;
    if (payload.limit !== undefined) {
      if (!Number.isInteger(payload.limit) || (payload.limit as number) < 1 || (payload.limit as number) > 20) {
        fail('limit must be an integer between 1 and 20');
      }
      limit = payload.limit as number;
    }

    // 1. Load wearable items (strictly excluding archived and 在洗 / 待熨)
    const allActiveItems = this.wardrobe.list({ includeArchived: false });
    const wearableItems = allActiveItems.filter((item) => item.wearStatus === '可穿');
    if (wearableItems.length === 0) return [];

    const wearableMap = new Map(wearableItems.map((item) => [item.id, item]));

    // 2. Search FTS5 + Chinese terms
    const ftsMatchedItemIds = queryText ? this.wardrobeRepo.searchItemIds(queryText) : new Set<string>();
    const ftsMatchedOutfitIds = queryText ? this.outfitRepo.searchOutfitIds(queryText) : new Set<string>();
    const searchTerms = extractSearchTerms(queryText);
    const targetScene = sceneFilter ?? inferSceneFromText(queryText);

    // 3. Gather candidate combinations from valid outfits + synthesized combinations
    const candidates: CandidateCombo[] = [];
    const seenSignature = new Set<string>();

    const allOutfits = this.outfits.list();
    for (const outfit of allOutfits) {
      const memberItems: WardrobeItemView[] = [];
      let valid = true;
      for (const member of outfit.currentVersion.members) {
        const wItem = wearableMap.get(member.wardrobeItemId);
        if (!wItem) {
          valid = false;
          break;
        }
        memberItems.push(wItem);
      }
      if (!valid || memberItems.length === 0) continue;
      let hasDress = false;
      let hasUpperOrLower = false;
      for (const m of memberItems) {
        const cat = normalizeSlotCategory(m.currentVersion.category);
        if (cat === '连衣裙') hasDress = true;
        if (cat === '上衣' || cat === '下装') hasUpperOrLower = true;
      }
      if (hasDress && hasUpperOrLower) continue;
      const sig = memberItems.map((i) => i.id).sort().join(',');
      if (seenSignature.has(sig)) continue;
      seenSignature.add(sig);
      candidates.push({
        id: `rec-outfit-${outfit.id}`,
        title: outfit.name,
        scene: outfit.scene,
        items: memberItems,
        outfit,
      });
    }

    const synthesized = this.synthesizeCombinations(wearableItems, {
      weatherTemp,
      targetScene,
      preferIdle,
      ftsMatchedItemIds,
      searchTerms,
    });

    for (const combo of synthesized) {
      const sig = combo.items.map((i) => i.id).sort().join(',');
      if (seenSignature.has(sig)) continue;
      seenSignature.add(sig);
      candidates.push(combo);
    }

    // 4. Score every candidate
    const scored = candidates.map((candidate) =>
      this.scoreCandidate(candidate, {
        queryText,
        searchTerms,
        targetScene,
        weatherTemp,
        preferIdle,
        ftsMatchedItemIds,
        ftsMatchedOutfitIds,
      }),
    );

    scored.sort((a, b) => b.matchScore - a.matchScore || b.itemIds.length - a.itemIds.length);
    const topResults = scored.slice(0, limit);

    // 5. Optional VLM reasoning polish if configured
    const vlmConfig = this.settings.getRawVlmConfig();
    if (vlmConfig.endpoint && topResults.length > 0 && queryText) {
      await this.tryPolishReasonings(vlmConfig.endpoint, vlmConfig.apiKey, queryText, topResults, wearableMap);
    }

    return topResults;
  }

  private synthesizeCombinations(
    wearableItems: WardrobeItemView[],
    ctx: {
      weatherTemp?: number;
      targetScene?: string;
      preferIdle: boolean;
      ftsMatchedItemIds: Set<string>;
      searchTerms: string[];
    },
  ): CandidateCombo[] {
    const byCat = new Map<string, WardrobeItemView[]>();
    for (const item of wearableItems) {
      const cat = normalizeSlotCategory(item.currentVersion.category);
      const list = byCat.get(cat) ?? [];
      list.push(item);
      byCat.set(cat, list);
    }

    // Sort each category bucket so idle/matching/temp-relevant items surface first
    const rankItem = (item: WardrobeItemView): number => {
      let s = 0;
      if (ctx.ftsMatchedItemIds.has(item.id) || itemMatchesText(item, ctx.searchTerms)) s += 30;
      if (item.lastWornDays !== null && item.lastWornDays >= 90) s += ctx.preferIdle ? 40 : 20;
      if (item.favorite) s += 5;
      if (ctx.weatherTemp !== undefined) {
        if (ctx.weatherTemp < 15 && item.season === '冬季') s += 15;
        else if (ctx.weatherTemp >= 15 && ctx.weatherTemp <= 25 && (item.season === '春秋' || item.season === '四季')) s += 12;
        else if (ctx.weatherTemp > 26 && item.season === '夏季') s += 15;
      }
      return s;
    };

    for (const [cat, list] of byCat.entries()) {
      list.sort((a, b) => rankItem(b) - rankItem(a));
      byCat.set(cat, list.slice(0, 6));
    }

    const uppers = [...(byCat.get('上衣') ?? []), ...(byCat.get('内搭') ?? [])];
    const lowers = byCat.get('下装') ?? [];
    const dresses = byCat.get('连衣裙') ?? [];
    const outers = byCat.get('外套') ?? [];
    const shoes = byCat.get('鞋履') ?? [];
    const bags = byCat.get('包袋') ?? [];
    const accessories = [...(byCat.get('配饰') ?? []), ...(byCat.get('帽子') ?? [])];

    const combos: CandidateCombo[] = [];
    const needOuter = ctx.weatherTemp !== undefined ? ctx.weatherTemp < 22 : outers.length > 0;

    // Separates combinations (upper + lower, never mixed with dress)
    for (let i = 0; i < Math.min(uppers.length, 4); i += 1) {
      for (let j = 0; j < Math.min(lowers.length, 4); j += 1) {
        const items: WardrobeItemView[] = [uppers[i]!, lowers[j]!];
        const usedCats = new Set<string>([
          normalizeSlotCategory(uppers[i]!.currentVersion.category),
          '下装',
        ]);
        if (needOuter && outers.length > 0) {
          const outer = outers[(i + j) % outers.length]!;
          if (!usedCats.has('外套')) {
            items.unshift(outer);
            usedCats.add('外套');
          }
        }
        if (shoes.length > 0) items.push(shoes[(i + j) % shoes.length]!);
        if (bags.length > 0) items.push(bags[i % bags.length]!);
        else if (accessories.length > 0) items.push(accessories[i % accessories.length]!);

        const scene = ctx.targetScene ?? this.inferComboScene(items);
        const title = this.buildComboTitle(items, scene);
        combos.push({
          id: `rec-synth-sep-${i}-${j}`,
          title,
          scene,
          items,
        });
      }
    }

    // Onepiece combinations (dress, strictly excluding upper and lower)
    for (let i = 0; i < Math.min(dresses.length, 3); i += 1) {
      const items: WardrobeItemView[] = [dresses[i]!];
      if (needOuter && outers.length > 0) {
        items.unshift(outers[i % outers.length]!);
      }
      if (shoes.length > 0) items.push(shoes[i % shoes.length]!);
      if (bags.length > 0) items.push(bags[i % bags.length]!);
      const scene = ctx.targetScene ?? (dresses[i]!.season === '夏季' ? '约会出游' : '日常通勤');
      const title = this.buildComboTitle(items, scene);
      combos.push({
        id: `rec-synth-dress-${i}`,
        title,
        scene,
        items,
      });
    }

    // Minimal fallback if wardrobe lacks pairs (e.g. only uppers or only accessories)
    if (combos.length === 0) {
      const picked: WardrobeItemView[] = [];
      const seenCats = new Set<string>();
      let hasDress = false;
      let hasUpperOrLower = false;

      for (const item of wearableItems) {
        const cat = normalizeSlotCategory(item.currentVersion.category);
        if (seenCats.has(cat)) continue;
        if (cat === '连衣裙' && hasUpperOrLower) continue;
        if ((cat === '上衣' || cat === '下装') && hasDress) continue;
        seenCats.add(cat);
        if (cat === '连衣裙') hasDress = true;
        if (cat === '上衣' || cat === '下装') hasUpperOrLower = true;
        picked.push(item);
        if (picked.length >= 4) break;
      }
      if (picked.length > 0) {
        const scene = ctx.targetScene ?? this.inferComboScene(picked);
        combos.push({
          id: 'rec-synth-fallback',
          title: this.buildComboTitle(picked, scene),
          scene,
          items: picked,
        });
      }
    }

    return combos;
  }

  private inferComboScene(items: WardrobeItemView[]): string {
    const joined = items.map((i) => `${i.currentVersion.name ?? ''} ${(i.currentVersion.tags ?? []).join(' ')}`).join(' ');
    return inferSceneFromText(joined) ?? '日常通勤';
  }

  private buildComboTitle(items: WardrobeItemView[], scene: string): string {
    const lead = items.find((i) => ['连衣裙', '外套', '上衣'].includes(normalizeSlotCategory(i.currentVersion.category))) ?? items[0];
    const leadName = lead?.currentVersion.name ?? '胶囊搭配';
    const shortLead = leadName.length > 10 ? leadName.slice(0, 10) : leadName;
    return `${shortLead} · ${scene}灵感`;
  }

  private scoreCandidate(
    candidate: CandidateCombo,
    ctx: {
      queryText: string;
      searchTerms: string[];
      targetScene?: string;
      weatherTemp?: number;
      preferIdle: boolean;
      ftsMatchedItemIds: Set<string>;
      ftsMatchedOutfitIds: Set<string>;
    },
  ): RagRecommendationView {
    const { items, outfit } = candidate;
    let score = items.length >= 3 ? 68 : 62;

    const matchedNames: string[] = [];
    let matchedItemHits = 0;
    for (const item of items) {
      if (ctx.ftsMatchedItemIds.has(item.id) || itemMatchesText(item, ctx.searchTerms)) {
        matchedItemHits += 1;
        if (item.currentVersion.name) matchedNames.push(item.currentVersion.name);
      }
    }
    if (outfit && ctx.ftsMatchedOutfitIds.has(outfit.id)) {
      score += 18;
    }
    if (matchedItemHits > 0) {
      score += Math.min(25, matchedItemHits * 13);
    }

    const hasOuter = items.some((i) => normalizeSlotCategory(i.currentVersion.category) === '外套');
    const hasWinter = items.some((i) => i.season === '冬季');
    const hasSpringAutumn = items.some((i) => i.season === '春秋' || i.season === '四季');
    const hasSummer = items.some((i) => i.season === '夏季');

    if (ctx.weatherTemp !== undefined) {
      if (ctx.weatherTemp < 15) {
        if (hasOuter || hasWinter) score += 15;
        if (hasSummer && !hasOuter) score -= 18;
      } else if (ctx.weatherTemp <= 24) {
        if (hasSpringAutumn) score += 12;
        if (ctx.weatherTemp < 20 && hasOuter) score += 6;
      } else {
        if (hasSummer) score += 15;
        if (hasWinter || hasOuter) score -= 16;
      }
    }

    if (ctx.targetScene) {
      const candidateText = `${candidate.title} ${candidate.scene} ${items.map((i) => `${i.currentVersion.name ?? ''} ${(i.currentVersion.tags ?? []).join(' ')}`).join(' ')}`;
      if (candidate.scene === ctx.targetScene || inferSceneFromText(candidateText) === ctx.targetScene) {
        score += 12;
      }
    }

    const idleItem = items
      .filter((i) => i.lastWornDays !== null && i.lastWornDays >= 90)
      .sort((a, b) => (b.lastWornDays ?? 0) - (a.lastWornDays ?? 0))[0];

    if (idleItem) {
      score += 25;
      if (ctx.preferIdle) score += 10;
    }

    const matchScore = Math.max(50, Math.min(99, Math.round(score)));
    const season = outfit ? (outfit.season as WardrobeSeason) : deriveSeason(items, ctx.weatherTemp);
    const tempRange = outfit ? outfit.tempRange : deriveTempRange(items, ctx.weatherTemp);

    const styleTags = Array.from(
      new Set(
        [
          candidate.scene,
          ...(idleItem ? ['唤醒闲置'] : []),
          ...(outfit?.styleTags ?? []),
          ...items.flatMap((i) => i.currentVersion.tags ?? []),
        ].filter(Boolean),
      ),
    ).slice(0, 5);

    const reasonParts: string[] = [];
    if (matchedNames.length > 0) {
      reasonParts.push(`精准命中衣橱单品「${matchedNames.slice(0, 2).join('、')}」`);
    } else {
      reasonParts.push(`精选 ${items.length} 件「可穿」状态真实单品组合`);
    }
    if (ctx.weatherTemp !== undefined) {
      reasonParts.push(`适配 ${ctx.weatherTemp}°C 体感温区${hasOuter && ctx.weatherTemp < 20 ? '（含外套叠穿防风）' : ''}`);
    } else {
      reasonParts.push(`适配 ${candidate.scene}（${tempRange}）`);
    }
    if (idleItem) {
      reasonParts.push(`同步唤醒已闲置 ${idleItem.lastWornDays} 天的「${idleItem.currentVersion.name ?? '单品'}」`);
    }

    return {
      id: candidate.id,
      title: candidate.title,
      scene: candidate.scene,
      season,
      tempRange,
      matchScore,
      styleTags,
      itemIds: items.map((i) => i.id),
      reasoning: `${reasonParts.join('，')}。`,
      revivesIdleId: idleItem ? idleItem.id : null,
    };
  }

  private async tryPolishReasonings(
    endpoint: string,
    apiKey: string,
    queryText: string,
    results: RagRecommendationView[],
    wearableMap: Map<string, WardrobeItemView>,
  ): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
      const cleanEndpoint = endpoint.replace(/\/+$/, '');
      const chatUrl = cleanEndpoint.endsWith('/chat/completions')
        ? cleanEndpoint
        : `${cleanEndpoint}/chat/completions`;
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      const summary = results.map((r) => ({
        id: r.id,
        title: r.title,
        scene: r.scene,
        items: r.itemIds.map((id) => wearableMap.get(id)?.currentVersion.name ?? id),
        revivesIdle: Boolean(r.revivesIdleId),
      }));

      const response = await this.fetchImpl(chatUrl, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.4,
          messages: [
            {
              role: 'user',
              content: `用户需求：「${queryText}」。请为以下搭配各写一句简洁自然的中文推荐理由（20-45字），返回 JSON 对象 { "reasonings": { "<id>": "<text>" } }：${JSON.stringify(summary)}`,
            },
          ],
        }),
      });
      if (!response.ok) return;
      const body = (await response.json()) as Record<string, unknown>;
      const choices = Array.isArray(body.choices) ? body.choices : [];
      const firstChoice = isRecord(choices[0]) ? choices[0] : undefined;
      const msg = firstChoice && isRecord(firstChoice.message) ? firstChoice.message : undefined;
      const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
      if (!content) return;
      const stripped = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(stripped) as unknown;
      if (isRecord(parsed) && isRecord(parsed.reasonings)) {
        for (const rec of results) {
          const polished = parsed.reasonings[rec.id];
          if (typeof polished === 'string' && polished.trim().length >= 8) {
            rec.reasoning = polished.trim();
          }
        }
      }
    } catch {
      // keep deterministic reasoning on timeout/failure
    } finally {
      clearTimeout(timer);
    }
  }
}
