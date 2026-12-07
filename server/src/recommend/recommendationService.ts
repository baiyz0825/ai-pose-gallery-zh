import type { SqliteDatabase } from '../db/database.js';
import { OutfitRepository } from '../outfit/outfitRepository.js';
import { OutfitService, type OutfitView } from '../outfit/outfitService.js';
import { SettingsService } from '../settings/settingsService.js';
import {
  aggregateOutfitMeta,
  normalizeCategoryZh,
  type MetaGarmentInput,
  type UserProfile,
} from '../wardrobe/garmentMeta.js';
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
  colorHarmonyScore: number;
  colorHarmonyLabel: string;
  paletteHex: string[];
  silhouetteNote: string | null;
  weatherWarning: string | null;
  recentRepeatCount: number;
  outfitPrompt: string;
};

export type RecommendationQueryInput = {
  query?: string;
  scene?: string;
  weatherTemp?: number;
  weatherCondition?: string;
  preferIdle?: boolean;
  formalityDelta?: number;
  lockedItemIds?: string[];
  excludeItemIds?: string[];
  limit?: number;
};

export type RecommendationChatMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export type RecommendationChatContext = {
  weatherTemp?: number;
  weatherCondition?: string;
  city?: string;
  scene?: string;
  preferIdle?: boolean;
  formalityDelta?: number;
  lockedItemIds?: string[];
  excludeItemIds?: string[];
};

export type RecommendationChatResponse = {
  reply: string;
  mode: 'llm' | 'local';
  modelUsed?: string;
  recommendations: RagRecommendationView[];
  followUps: string[];
  appliedConstraints: {
    weatherTemp?: number;
    weatherCondition?: string;
    scene?: string;
    preferIdle?: boolean;
    formalityDelta?: number;
  };
};

export type RecommendationFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const ALLOWED_FIELDS = new Set([
  'query',
  'scene',
  'weatherTemp',
  'weatherCondition',
  'preferIdle',
  'formalityDelta',
  'lockedItemIds',
  'excludeItemIds',
  'limit',
]);

const ALLOWED_CHAT_FIELDS = new Set(['messages', 'context']);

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
  return normalizeCategoryZh(rawCategory);
}

function parseTempFromQuery(query: string): number | undefined {
  const match = /(-?\d{1,2})\s*(?:°\s*C|℃|度)/i.exec(query);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : undefined;
}

function parseWeatherConditionFromText(text: string): string | undefined {
  if (/雪/.test(text)) return '雪';
  if (/雨|阴雨|雷阵雨|毛毛雨/.test(text)) return '雨';
  if (/风|大风|降温/.test(text)) return '风';
  if (/阴天|阴/.test(text)) return '阴';
  if (/晴/.test(text)) return '晴';
  return undefined;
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
    '乐福鞋', '运动鞋', '靴', '包', '短款', '修身', '宽松', '防水', '防风',
  ];
  for (const kw of cjkKeywords) {
    if (trimmed.includes(kw)) expanded.add(kw);
  }
  return Array.from(expanded);
}

function toMetaInput(item: WardrobeItemView): MetaGarmentInput {
  return {
    id: item.id,
    name: item.currentVersion.name,
    category: item.currentVersion.category,
    season: item.season,
    colorHex: item.colorHex,
    colorName: item.colorName,
    material: item.material,
    tags: item.currentVersion.tags,
    attributes: item.currentVersion.attributes,
  };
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
  const attrsObj =
    item.currentVersion.attributes && typeof item.currentVersion.attributes === 'object'
      ? (item.currentVersion.attributes as Record<string, unknown>)
      : undefined;
  const haystack = [
    item.currentVersion.name ?? '',
    item.currentVersion.category ?? '',
    item.colorName,
    item.material,
    item.season,
    ...(item.currentVersion.tags ?? []),
    typeof attrsObj?.thickness === 'string' ? attrsObj.thickness : '',
    typeof attrsObj?.sleeveOrLength === 'string' ? attrsObj.sleeveOrLength : '',
    typeof attrsObj?.fit === 'string' ? attrsObj.fit : '',
    ...(Array.isArray(attrsObj?.weatherFlags) ? attrsObj.weatherFlags.map(String) : []),
    typeof attrsObj?.zhPrompt === 'string' ? attrsObj.zhPrompt : '',
  ]
    .join(' ')
    .toLowerCase();
  return terms.some((term) => haystack.includes(term.toLowerCase()));
}

function validateIdList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) fail(`${field} must be an array`);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim() || entry.trim().length > 200) {
      fail(`${field} entries must be non-empty strings`);
    }
    const clean = entry.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result.slice(0, 32);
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
    private readonly database: SqliteDatabase,
    fetchImpl?: RecommendationFetch,
  ) {
    this.wardrobe = new WardrobeService(database);
    this.wardrobeRepo = new WardrobeRepository(database);
    this.outfits = new OutfitService(database);
    this.outfitRepo = new OutfitRepository(database);
    this.settings = new SettingsService(database, fetchImpl);
    this.fetchImpl = fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  private getRecentWornItemCounts(days = 7): Map<string, number> {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const rows = this.database
      .prepare('SELECT item_ids_json FROM calendar_records WHERE date >= ?')
      .all(cutoff) as Array<{ item_ids_json: string }>;
    const counts = new Map<string, number>();
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.item_ids_json);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && id) {
              counts.set(id, (counts.get(id) ?? 0) + 1);
            }
          }
        }
      } catch {
        // ignore invalid calendar JSON
      }
    }
    return counts;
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

    let weatherCondition: string | undefined;
    if (payload.weatherCondition !== undefined && payload.weatherCondition !== null) {
      if (typeof payload.weatherCondition !== 'string') fail('weatherCondition must be a string');
      if (payload.weatherCondition.trim() !== '') weatherCondition = payload.weatherCondition.trim();
    } else if (queryText) {
      weatherCondition = parseWeatherConditionFromText(queryText);
    }

    let preferIdle = false;
    if (payload.preferIdle !== undefined) {
      if (typeof payload.preferIdle !== 'boolean') fail('preferIdle must be a boolean');
      preferIdle = payload.preferIdle;
    }
    if (!preferIdle && /闲置|90\s*天|唤醒/.test(queryText)) {
      preferIdle = true;
    }

    let formalityDelta = 0;
    if (payload.formalityDelta !== undefined && payload.formalityDelta !== null) {
      if (typeof payload.formalityDelta !== 'number' || !Number.isFinite(payload.formalityDelta)) {
        fail('formalityDelta must be a finite number');
      }
      formalityDelta = Math.max(-2, Math.min(2, Math.round(payload.formalityDelta)));
    }

    const lockedItemIds =
      payload.lockedItemIds !== undefined ? validateIdList(payload.lockedItemIds, 'lockedItemIds') : [];
    const excludeItemIds =
      payload.excludeItemIds !== undefined ? validateIdList(payload.excludeItemIds, 'excludeItemIds') : [];
    const excludedSet = new Set(excludeItemIds);

    let limit = 6;
    if (payload.limit !== undefined) {
      if (!Number.isInteger(payload.limit) || (payload.limit as number) < 1 || (payload.limit as number) > 20) {
        fail('limit must be an integer between 1 and 20');
      }
      limit = payload.limit as number;
    }

    // 1. Load wearable items (strictly excluding archived, 在洗 / 待熨, and excluded IDs)
    const allActiveItems = this.wardrobe.list({ includeArchived: false });
    const wearableItems = allActiveItems.filter(
      (item) => item.wearStatus === '可穿' && !excludedSet.has(item.id),
    );
    if (wearableItems.length === 0) return [];

    const wearableMap = new Map(wearableItems.map((item) => [item.id, item]));
    const userProfile = this.settings.getUserProfile();
    const recentWornCounts = this.getRecentWornItemCounts(7);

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
      if (lockedItemIds.length > 0 && !lockedItemIds.every((lid) => memberItems.some((m) => m.id === lid))) {
        continue;
      }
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
      weatherCondition,
      targetScene,
      preferIdle,
      formalityDelta,
      lockedItemIds,
      recentWornCounts,
      userProfile,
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
        weatherCondition,
        preferIdle,
        formalityDelta,
        recentWornCounts,
        userProfile,
        ftsMatchedItemIds,
        ftsMatchedOutfitIds,
      }),
    );

    scored.sort((a, b) => b.matchScore - a.matchScore || b.itemIds.length - a.itemIds.length);
    const topResults = scored.slice(0, limit);

    // 5. Optional VLM/LLM reasoning polish if configured
    const vlmConfig = this.settings.getRawVlmConfig();
    const vlmModel = this.settings.getRawVlmModel();
    if (vlmConfig.endpoint && topResults.length > 0 && queryText) {
      await this.tryPolishReasonings(
        vlmConfig.endpoint,
        vlmConfig.apiKey,
        vlmModel,
        queryText,
        topResults,
        wearableMap,
      );
    }

    return topResults;
  }

  public async chat(input: unknown): Promise<RecommendationChatResponse> {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (!ALLOWED_CHAT_FIELDS.has(key)) fail(`unknown field: ${key}`);
    }
    if (!Array.isArray(input.messages) || input.messages.length === 0 || input.messages.length > 16) {
      fail('messages must contain 1-16 turns');
    }

    const messages: RecommendationChatMessage[] = input.messages.map((m) => {
      if (!isRecord(m) || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
        fail('each message must have role user|assistant and string content');
      }
      const clean = m.content.trim();
      if (!clean || clean.length > 500) {
        fail('message content must be 1-500 characters');
      }
      return { role: m.role, content: clean };
    });

    const ctx = isRecord(input.context) ? input.context : {};
    let weatherTemp =
      typeof ctx.weatherTemp === 'number' && Number.isFinite(ctx.weatherTemp) ? ctx.weatherTemp : undefined;
    let weatherCondition =
      typeof ctx.weatherCondition === 'string' && ctx.weatherCondition.trim() !== ''
        ? ctx.weatherCondition.trim()
        : undefined;
    let scene =
      typeof ctx.scene === 'string' && ctx.scene.trim() !== '' ? ctx.scene.trim() : undefined;
    let preferIdle = typeof ctx.preferIdle === 'boolean' ? ctx.preferIdle : false;
    let formalityDelta =
      typeof ctx.formalityDelta === 'number' && Number.isFinite(ctx.formalityDelta)
        ? Math.max(-2, Math.min(2, Math.round(ctx.formalityDelta)))
        : 0;
    const lockedItemIds =
      ctx.lockedItemIds !== undefined ? validateIdList(ctx.lockedItemIds, 'lockedItemIds') : [];
    const excludeItemIds =
      ctx.excludeItemIds !== undefined ? validateIdList(ctx.excludeItemIds, 'excludeItemIds') : [];

    // Accumulate constraints across all user turns deterministically
    const userTexts: string[] = [];
    for (const msg of messages) {
      if (msg.role !== 'user') continue;
      const t = msg.content;
      userTexts.push(t);

      const explicitTemp = parseTempFromQuery(t);
      if (explicitTemp !== undefined) {
        weatherTemp = explicitTemp;
      } else {
        const dropMatch = /(?:降|冷|低)\s*(\d{1,2})\s*(?:°|度)/.exec(t);
        const riseMatch = /(?:升|热|高)\s*(\d{1,2})\s*(?:°|度)/.exec(t);
        if (dropMatch) {
          weatherTemp = (weatherTemp ?? 18) - Number(dropMatch[1]);
        } else if (riseMatch) {
          weatherTemp = (weatherTemp ?? 18) + Number(riseMatch[1]);
        } else if (/更冷|冷一点|加件外套|保暖/.test(t)) {
          weatherTemp = (weatherTemp ?? 18) - 4;
        } else if (/热一点|清爽|凉快/.test(t)) {
          weatherTemp = (weatherTemp ?? 20) + 4;
        }
      }

      const cond = parseWeatherConditionFromText(t);
      if (cond) weatherCondition = cond;

      const inferredScene = inferSceneFromText(t);
      if (inferredScene) scene = inferredScene;

      if (/闲置|90\s*天|唤醒/.test(t)) preferIdle = true;
      if (/休闲一点|随性|松弛|运动一点/.test(t)) formalityDelta = Math.max(-2, formalityDelta - 1);
      if (/正式一点|利落一点|见客户|体面/.test(t)) formalityDelta = Math.min(2, formalityDelta + 1);
    }

    const latestUserText = userTexts[userTexts.length - 1] ?? '';
    const mergedQuery = userTexts.slice(-3).join(' ');

    const recommendations = await this.query({
      query: mergedQuery,
      scene,
      weatherTemp,
      weatherCondition,
      preferIdle,
      formalityDelta,
      lockedItemIds,
      excludeItemIds,
      limit: 4,
    });

    const appliedConstraints = {
      ...(weatherTemp !== undefined ? { weatherTemp } : {}),
      ...(weatherCondition ? { weatherCondition } : {}),
      ...(scene ? { scene } : {}),
      preferIdle,
      ...(formalityDelta !== 0 ? { formalityDelta } : {}),
    };

    const followUps: string[] = [];
    if (formalityDelta >= 0) followUps.push('换得更休闲随性一点');
    if (formalityDelta <= 0) followUps.push('换得更正式利落一点');
    if (weatherCondition !== '雨') followUps.push('如果待会儿下雨，避开怕水单品');
    if (!preferIdle) followUps.push('优先帮我唤醒 90 天未穿的闲置单品');
    followUps.push('降温 5°C，帮我加一件防风外套');
    const defaultFollowUps = followUps.slice(0, 4);

    if (recommendations.length === 0) {
      return {
        reply: '当前在柜「可穿」衣物不足以凑出符合这些条件的搭配，可以先去衣橱录入几件基础单品，或放宽筛选条件后再试。',
        mode: 'local',
        recommendations: [],
        followUps: ['放宽条件按日常通勤推荐'],
        appliedConstraints,
      };
    }

    // Dual-track: if external LLM/vLLM configured, perform grounded rerank & reply
    const vlmConfig = this.settings.getRawVlmConfig();
    const vlmModel = this.settings.getRawVlmModel();
    if (vlmConfig.endpoint) {
      const llmRes = await this.tryRunGroundedAgentChat(
        vlmConfig.endpoint,
        vlmConfig.apiKey,
        vlmModel,
        messages,
        recommendations,
        appliedConstraints,
        this.settings.getUserProfile(),
      );
      if (llmRes) {
        return {
          reply: llmRes.reply,
          mode: 'llm',
          modelUsed: llmRes.modelUsed,
          recommendations: llmRes.orderedRecs,
          followUps: llmRes.followUps.length > 0 ? llmRes.followUps : defaultFollowUps,
          appliedConstraints,
        };
      }
    }

    // Pure local rule-based multi-turn stylist reply
    const top = recommendations[0]!;
    const constraintNotes: string[] = [];
    if (weatherTemp !== undefined) constraintNotes.push(`体感温度 ${weatherTemp}°C`);
    if (weatherCondition) constraintNotes.push(`天气「${weatherCondition}」`);
    if (scene) constraintNotes.push(`场合「${scene}」`);
    if (formalityDelta < 0) constraintNotes.push('已调低正式度更偏休闲');
    if (formalityDelta > 0) constraintNotes.push('已提高正式度更偏利落');
    if (preferIdle) constraintNotes.push('优先唤醒闲置');

    const recentMsg = top.recentRepeatCount > 0
      ? `（注：包含 ${top.recentRepeatCount} 件近7天穿过的单品）`
      : '（全部单品近7天未重复穿着）';

    const reply =
      `已结合你这轮的需求（${constraintNotes.length > 0 ? constraintNotes.join('、') : latestUserText}），从真实在柜衣物中筛选出 ${recommendations.length} 套方案。` +
      `首推「${top.title}」（命中 ${top.matchScore}% · ${top.colorHarmonyLabel} · 适穿 ${top.tempRange}）${recentMsg}：${top.reasoning}`;

    return {
      reply,
      mode: 'local',
      recommendations,
      followUps: defaultFollowUps,
      appliedConstraints,
    };
  }

  private synthesizeCombinations(
    wearableItems: WardrobeItemView[],
    ctx: {
      weatherTemp?: number;
      weatherCondition?: string;
      targetScene?: string;
      preferIdle: boolean;
      formalityDelta: number;
      lockedItemIds: string[];
      recentWornCounts: Map<string, number>;
      userProfile: UserProfile;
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

    const thermalOffset =
      ctx.userProfile.thermalPref === '偏怕冷' ? -2 : ctx.userProfile.thermalPref === '偏怕热' ? 2 : 0;
    const effectiveTemp = ctx.weatherTemp !== undefined ? ctx.weatherTemp + thermalOffset : undefined;
    const isRainy = Boolean(ctx.weatherCondition && /雨|雪/.test(ctx.weatherCondition));
    const lockedSet = new Set(ctx.lockedItemIds);
    const avoidTags = ctx.userProfile.avoidTags ?? [];

    const rankItem = (item: WardrobeItemView): number => {
      let s = 0;
      if (lockedSet.has(item.id)) s += 200;
      if (ctx.ftsMatchedItemIds.has(item.id) || itemMatchesText(item, ctx.searchTerms)) s += 30;
      if (item.lastWornDays !== null && item.lastWornDays >= 90) s += ctx.preferIdle ? 40 : 20;
      if (item.favorite) s += 5;
      if ((ctx.recentWornCounts.get(item.id) ?? 0) > 0) s -= 15;

      const meta = toMetaInput(item);
      const aggSingle = aggregateOutfitMeta([meta]);
      const attrs = (item.currentVersion.attributes && typeof item.currentVersion.attributes === 'object'
        ? item.currentVersion.attributes
        : {}) as Record<string, unknown>;
      const flags = Array.isArray(attrs.weatherFlags) ? attrs.weatherFlags.map(String) : [];
      if (isRainy && flags.includes('怕雨')) s -= 24;
      if (isRainy && flags.includes('防水')) s += 14;
      if (ctx.weatherCondition === '风' && flags.includes('防风')) s += 12;

      if (effectiveTemp !== undefined) {
        const minT = typeof attrs.tempMin === 'number' ? attrs.tempMin : aggSingle.tempMin;
        const maxT = typeof attrs.tempMax === 'number' ? attrs.tempMax : aggSingle.tempMax;
        if (effectiveTemp >= minT && effectiveTemp <= maxT) s += 16;
        else if (effectiveTemp < minT - 4 || effectiveTemp > maxT + 4) s -= 15;
      }

      if (avoidTags.length > 0 && avoidTags.some((t) => (item.currentVersion.name ?? '').includes(t) || (item.currentVersion.tags ?? []).includes(t))) {
        s -= 30;
      }

      const formality = typeof attrs.formality === 'number' ? attrs.formality : 3;
      if (ctx.formalityDelta < 0 && formality <= 2) s += 10;
      if (ctx.formalityDelta > 0 && formality >= 4) s += 10;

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
    const needOuter = effectiveTemp !== undefined ? effectiveTemp < 22 : outers.length > 0;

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

        // Enforce lockedItemIds if provided
        if (ctx.lockedItemIds.length > 0) {
          for (const lid of ctx.lockedItemIds) {
            const lockedItem = wearableItems.find((w) => w.id === lid);
            if (!lockedItem) continue;
            const lCat = normalizeSlotCategory(lockedItem.currentVersion.category);
            if (lCat === '连衣裙') continue;
            if (!items.some((x) => x.id === lid)) {
              const filtered = items.filter((x) => normalizeSlotCategory(x.currentVersion.category) !== lCat);
              filtered.push(lockedItem);
              items.splice(0, items.length, ...filtered);
            }
          }
        }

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
      if (ctx.lockedItemIds.length > 0 && !ctx.lockedItemIds.every((lid) => items.some((x) => x.id === lid))) {
        continue;
      }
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
      weatherCondition?: string;
      preferIdle: boolean;
      formalityDelta: number;
      recentWornCounts: Map<string, number>;
      userProfile: UserProfile;
      ftsMatchedItemIds: Set<string>;
      ftsMatchedOutfitIds: Set<string>;
    },
  ): RagRecommendationView {
    const { items, outfit } = candidate;
    const metaInputs = items.map(toMetaInput);
    const aggMeta = aggregateOutfitMeta(metaInputs, {
      scene: candidate.scene,
      userProfile: ctx.userProfile,
    });

    let score = items.length >= 3 ? 66 : 60;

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
      score += Math.min(24, matchedItemHits * 12);
    }

    // Thermal & layering comfort band (adjusted by user thermalPref)
    const thermalOffset =
      ctx.userProfile.thermalPref === '偏怕冷' ? -2 : ctx.userProfile.thermalPref === '偏怕热' ? 2 : 0;
    const effectiveTemp = ctx.weatherTemp !== undefined ? ctx.weatherTemp + thermalOffset : undefined;
    const hasOuter = items.some((i) => normalizeSlotCategory(i.currentVersion.category) === '外套');
    const hasWinter = items.some((i) => i.season === '冬季');
    const hasSummer = items.some((i) => i.season === '夏季');

    if (effectiveTemp !== undefined) {
      if (effectiveTemp >= aggMeta.tempMin && effectiveTemp <= aggMeta.tempMax) {
        score += 14;
      } else if (effectiveTemp < aggMeta.tempMin - 3 || effectiveTemp > aggMeta.tempMax + 3) {
        score -= 14;
      }
      if (effectiveTemp < 15 && hasSummer && !hasOuter) score -= 12;
      if (effectiveTemp > 26 && (hasWinter || hasOuter)) score -= 12;
    }

    // Weather safety (Rain / Snow / Wind)
    let rainRisk = false;
    if (ctx.weatherCondition && /雨|雪/.test(ctx.weatherCondition)) {
      if (aggMeta.weatherFlags.includes('怕雨')) {
        score -= 18;
        rainRisk = true;
      }
      if (aggMeta.weatherFlags.includes('防水') || aggMeta.weatherFlags.includes('防风')) {
        score += 8;
      }
    } else if (ctx.weatherCondition === '风' && aggMeta.weatherFlags.includes('防风')) {
      score += 8;
    }

    // HSL Color Harmony & Silhouette
    score += Math.round((aggMeta.colorHarmonyScore - 78) * 0.45);
    if (aggMeta.silhouetteNote) score += 4;

    // Formality consistency & delta preference
    const targetFormality = Math.max(
      1,
      Math.min(5, (ctx.targetScene === '正式场合' ? 4 : ctx.targetScene === '周末休闲' ? 2 : 3) + ctx.formalityDelta),
    );
    const formalityDiff = Math.abs(aggMeta.formalityAvg - targetFormality);
    score += formalityDiff <= 0.8 ? 8 : formalityDiff >= 1.8 ? -8 : 0;

    if (ctx.targetScene) {
      const candidateText = `${candidate.title} ${candidate.scene} ${items.map((i) => `${i.currentVersion.name ?? ''} ${(i.currentVersion.tags ?? []).join(' ')}`).join(' ')}`;
      if (candidate.scene === ctx.targetScene || inferSceneFromText(candidateText) === ctx.targetScene) {
        score += 10;
      }
    }

    // Recent 7-day calendar anti-repeat penalty
    const recentRepeatCount = items.filter((i) => (ctx.recentWornCounts.get(i.id) ?? 0) > 0).length;
    if (recentRepeatCount > 0) {
      score -= Math.min(18, recentRepeatCount * 9);
    }

    // User profile preferred styles & avoid tags
    const allTagsText = items.map((i) => `${i.currentVersion.name ?? ''} ${(i.currentVersion.tags ?? []).join(' ')}`).join(' ');
    for (const st of ctx.userProfile.preferredStyles ?? []) {
      if (allTagsText.includes(st)) {
        score += 6;
        break;
      }
    }
    for (const avoid of ctx.userProfile.avoidTags ?? []) {
      if (allTagsText.includes(avoid)) {
        score -= 22;
        break;
      }
    }

    // 90-day idle item revival bonus
    const idleItem = items
      .filter((i) => i.lastWornDays !== null && i.lastWornDays >= 90)
      .sort((a, b) => (b.lastWornDays ?? 0) - (a.lastWornDays ?? 0))[0];

    if (idleItem) {
      score += 25;
      if (ctx.preferIdle) score += 10;
    }

    const matchScore = Math.max(50, Math.min(99, Math.round(score)));
    const season = outfit ? (outfit.season as WardrobeSeason) : deriveSeason(items, ctx.weatherTemp);
    const tempRange = outfit?.tempRange ? outfit.tempRange : aggMeta.tempRange;

    const styleTags = Array.from(
      new Set(
        [
          candidate.scene,
          ...(idleItem ? ['唤醒闲置'] : []),
          ...(aggMeta.silhouetteNote ? [aggMeta.silhouetteNote.split('·')[0]!.trim()] : []),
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
    reasonParts.push(`色彩${aggMeta.colorHarmonyLabel}`);
    if (rainRisk) {
      reasonParts.push('提示含怕雨单品');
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
      colorHarmonyScore: aggMeta.colorHarmonyScore,
      colorHarmonyLabel: aggMeta.colorHarmonyLabel,
      paletteHex: aggMeta.paletteHex,
      silhouetteNote: aggMeta.silhouetteNote,
      weatherWarning: aggMeta.weatherWarning,
      recentRepeatCount,
      outfitPrompt: aggMeta.outfitPrompt,
    };
  }

  private async tryPolishReasonings(
    endpoint: string,
    apiKey: string,
    configuredModel: string,
    queryText: string,
    results: RagRecommendationView[],
    wearableMap: Map<string, WardrobeItemView>,
  ): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
      const resolvedModel = await this.settings.resolveVlmModel(endpoint, apiKey, configuredModel);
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
        tempRange: r.tempRange,
        colorHarmony: r.colorHarmonyLabel,
        items: r.itemIds.map((id) => wearableMap.get(id)?.currentVersion.name ?? id),
        revivesIdle: Boolean(r.revivesIdleId),
      }));

      const response = await this.fetchImpl(chatUrl, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: resolvedModel,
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

  private async tryRunGroundedAgentChat(
    endpoint: string,
    apiKey: string,
    configuredModel: string,
    messages: RecommendationChatMessage[],
    candidates: RagRecommendationView[],
    constraints: RecommendationChatResponse['appliedConstraints'],
    userProfile: UserProfile,
  ): Promise<{ reply: string; modelUsed: string; orderedRecs: RagRecommendationView[]; followUps: string[] } | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const modelUsed = await this.settings.resolveVlmModel(endpoint, apiKey, configuredModel);
      const cleanEndpoint = endpoint.replace(/\/+$/, '');
      const chatUrl = cleanEndpoint.endsWith('/chat/completions')
        ? cleanEndpoint
        : `${cleanEndpoint}/chat/completions`;
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      const candidateSummary = candidates.map((c) => ({
        id: c.id,
        title: c.title,
        scene: c.scene,
        tempRange: c.tempRange,
        colorHarmony: `${c.colorHarmonyLabel}(${c.colorHarmonyScore})`,
        silhouette: c.silhouetteNote,
        weatherWarning: c.weatherWarning,
        recentRepeatCount: c.recentRepeatCount,
        outfitPrompt: c.outfitPrompt,
        revivesIdle: Boolean(c.revivesIdleId),
      }));

      const systemPrompt =
        '你是 ATELIER 私人穿搭顾问。你只能从下方提供的真实衣橱候选方案(candidates)中挑选并排序，绝不可编造不存在的衣物或ID。' +
        `当前约束：${JSON.stringify(constraints)}；人物档案：${JSON.stringify(userProfile)}；` +
        `真实候选方案：${JSON.stringify(candidateSummary)}。` +
        '请用简洁专业的中文回复，并严格返回 JSON 对象：' +
        '{ "reply": "不超过90字的造型建议", "pickIds": ["候选方案id按推荐顺序排列"], "followUps": ["2-3句简短可追问的下一步微调建议"] }。';

      const response = await this.fetchImpl(chatUrl, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: modelUsed,
          temperature: 0.35,
          messages: [
            { role: 'system', content: systemPrompt },
            ...messages.slice(-8).map((m) => ({ role: m.role, content: m.content })),
          ],
        }),
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as Record<string, unknown>;
      const choices = Array.isArray(body.choices) ? body.choices : [];
      const firstChoice = isRecord(choices[0]) ? choices[0] : undefined;
      const msg = firstChoice && isRecord(firstChoice.message) ? firstChoice.message : undefined;
      const content = typeof msg?.content === 'string' ? msg.content.trim() : '';
      if (!content) return undefined;

      const stripped = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(stripped) as unknown;
      if (!isRecord(parsed) || typeof parsed.reply !== 'string' || !parsed.reply.trim()) {
        return undefined;
      }

      const candById = new Map(candidates.map((c) => [c.id, c]));
      const orderedRecs: RagRecommendationView[] = [];
      const seen = new Set<string>();
      if (Array.isArray(parsed.pickIds)) {
        for (const id of parsed.pickIds) {
          if (typeof id === 'string' && candById.has(id) && !seen.has(id)) {
            seen.add(id);
            orderedRecs.push(candById.get(id)!);
          }
        }
      }
      for (const c of candidates) {
        if (!seen.has(c.id)) orderedRecs.push(c);
      }

      const followUps = Array.isArray(parsed.followUps)
        ? parsed.followUps.filter((f): f is string => typeof f === 'string' && f.trim() !== '').map((f) => f.trim()).slice(0, 4)
        : [];

      return {
        reply: parsed.reply.trim(),
        modelUsed,
        orderedRecs,
        followUps,
      };
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
