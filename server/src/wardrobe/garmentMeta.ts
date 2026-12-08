export type GarmentThickness = '轻薄' | '适中' | '加厚';
export type GarmentLength = '无袖' | '短款' | '常规' | '中长' | '长款';
export type GarmentFit = '修身' | '合身' | '宽松';
export type GarmentWeatherFlag = '防风' | '防水' | '透气' | '怕雨';

export type GarmentAttributes = {
  thickness?: GarmentThickness;
  sleeveOrLength?: GarmentLength;
  fit?: GarmentFit;
  tempMin?: number;
  tempMax?: number;
  weatherFlags?: GarmentWeatherFlag[];
  formality?: number;
  enPrompt?: string;
  zhPrompt?: string;
};

export type UserProfile = {
  gender?: '女' | '男' | '中性';
  heightCm?: number | null;
  weightKg?: number | null;
  bodyType?: '标准' | '梨形' | '沙漏' | '苹果' | 'H型' | '倒三角' | '偏瘦' | '微胖';
  shoulderWidth?: '窄肩' | '适中' | '宽肩';
  waistCurve?: '平直' | '适中' | '丰满曲线';
  legRatio?: '五五分' | '常规' | '修长';
  skinTone?: '冷白' | '自然中性' | '暖黄' | '小麦';
  thermalPref?: '偏怕冷' | '正常' | '偏怕热';
  defaultSizes?: {
    top?: string;
    bottom?: string;
    shoes?: string;
  };
  preferredStyles?: string[];
  avoidTags?: string[];
  portraitNote?: string;
  avatarAssetId?: string | null;
};

export type TryOnScenePresetKey =
  | '极简棚拍'
  | '城市街拍'
  | '咖啡馆午后'
  | '写字楼通勤'
  | '美术馆柔光'
  | '公园自然光';

export const TRYON_SCENE_PRESETS: ReadonlyArray<{
  key: TryOnScenePresetKey;
  label: string;
  promptCue: string;
}> = [
  { key: '极简棚拍', label: '极简棚拍', promptCue: '高级极简暖米灰影棚纯色背景，柔和棚拍漫反射光影' },
  { key: '城市街拍', label: '城市街拍', promptCue: '质感城市街头石板步道自然日光街拍氛围，背景街景轻微浅景深虚化' },
  { key: '咖啡馆午后', label: '咖啡馆午后', promptCue: '温暖法式复古咖啡馆午后窗边柔和自然侧光氛围' },
  { key: '写字楼通勤', label: '写字楼通勤', promptCue: '现代明亮商务写字楼石材大堂与自然玻璃日间光影' },
  { key: '美术馆柔光', label: '美术馆柔光', promptCue: '极简现代美术馆纯净墙面与天窗柔和散射光氛围' },
  { key: '公园自然光', label: '公园自然光', promptCue: '城市绿荫公园清新柔和户外自然光，轻微斑驳日光质感' },
];

export function computeBmiSummary(
  heightCm?: number | null,
  weightKg?: number | null,
): { bmi: number; label: string } | null {
  if (!heightCm || !weightKg || heightCm < 120 || weightKg < 30) return null;
  const hM = heightCm / 100;
  const bmi = Math.round((weightKg / (hM * hM)) * 10) / 10;
  let label = '标准匀称';
  if (bmi < 18.5) label = '纤瘦轻盈';
  else if (bmi < 22.0) label = '标准匀称';
  else if (bmi < 24.5) label = '微肉匀称';
  else if (bmi < 27.5) label = '微胖丰满';
  else label = '大码丰润';
  return { bmi, label };
}

export function describeUserBodyProfile(profile?: UserProfile): string {
  if (!profile) return '';
  const parts: string[] = [];
  if (profile.gender) {
    parts.push(profile.gender === '女' ? '女性身形' : profile.gender === '男' ? '男性身形' : '中性利落身形');
  }
  if (profile.heightCm) parts.push(`身高约${profile.heightCm}cm比例`);
  const bmiInfo = computeBmiSummary(profile.heightCm, profile.weightKg);
  if (profile.weightKg && bmiInfo) {
    parts.push(`体重${profile.weightKg}kg（${bmiInfo.label}体态，真实肩背手臂及腿围肉感）`);
  } else if (profile.weightKg) {
    parts.push(`体重约${profile.weightKg}kg真实体态`);
  }
  if (profile.bodyType && profile.bodyType !== '标准') {
    parts.push(`${profile.bodyType}身材轮廓`);
  }
  if (profile.shoulderWidth && profile.shoulderWidth !== '适中') {
    parts.push(`${profile.shoulderWidth}肩线`);
  }
  if (profile.waistCurve && profile.waistCurve !== '适中') {
    parts.push(`${profile.waistCurve}腰臀比例`);
  }
  if (profile.legRatio && profile.legRatio !== '常规') {
    parts.push(`${profile.legRatio}下身比例`);
  }
  if (profile.skinTone) {
    parts.push(`${profile.skinTone}肤色`);
  }
  if (profile.portraitNote?.trim()) {
    parts.push(profile.portraitNote.trim());
  }
  return parts.join('、');
}

export function buildAvatarGeneratePrompt(profile?: UserProfile): string {
  const bodyDesc =
    describeUserBodyProfile(profile) || '女性标准匀称身高165cm身材，真实健康自然四肢比例';
  const leanGuard =
    (profile?.weightKg && profile.weightKg >= 56) || profile?.bodyType === '微胖' || profile?.bodyType === '梨形'
      ? '，绝对不要瘦成纸片超模身材，保留真实的腰胯肉感与腿围'
      : '';
  return (
    `严格保持图1人物的面部五官特征、神态、发型与肤色（100%还原同一人），` +
    `将其完整扩展补全为一张正面自然站立的全身棚拍素体参考底图（从头顶到脚尖完整入镜，四周留白均匀）：` +
    `身材特征为「${bodyDesc}」${leanGuard}；` +
    '统一穿着极简合身的浅灰纯色短袖T恤、深灰修身九分打底裤与极简小白鞋，双手自然垂落身体两侧。' +
    '纯净均匀浅暖米灰棚拍纯色背景（#F4F2EE），柔和影棚漫反射光影，写实皮肤纹理，画质清晰。'
  );
}

export type OutfitAggregatedMeta = {
  tempMin: number;
  tempMax: number;
  tempRange: string;
  weatherFlags: GarmentWeatherFlag[];
  weatherWarning: string | null;
  formalityAvg: number;
  colorHarmonyScore: number;
  colorHarmonyLabel: string;
  silhouetteNote: string | null;
  paletteHex: string[];
  outfitPrompt: string;
};

export type MetaGarmentInput = {
  id?: string;
  name?: string;
  category?: string;
  season?: string;
  colorHex?: string;
  colorName?: string;
  material?: string;
  tags?: string[];
  attributes?: unknown;
};

const VALID_THICKNESS = new Set<GarmentThickness>(['轻薄', '适中', '加厚']);
const VALID_LENGTH = new Set<GarmentLength>(['无袖', '短款', '常规', '中长', '长款']);
const VALID_FIT = new Set<GarmentFit>(['修身', '合身', '宽松']);
const VALID_WEATHER_FLAGS = new Set<GarmentWeatherFlag>(['防风', '防水', '透气', '怕雨']);

const CATEGORY_MAP: Record<string, string> = {
  outerwear: '外套',
  upper: '上衣',
  top: '上衣',
  inner: '内搭',
  underwear: '内衣',
  lower: '下装',
  bottom: '下装',
  onepiece: '连衣裙',
  dress: '连衣裙',
  socks: '袜饰',
  shoes: '鞋履',
  bag: '包袋',
  hat: '帽子',
  accessory: '配饰',
  other: '其他',
};

export function normalizeCategoryZh(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '其他';
  return CATEGORY_MAP[trimmed.toLowerCase()] ?? trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function categoryDefaultMeta(category: string, season?: string): Required<Pick<GarmentAttributes, 'thickness' | 'sleeveOrLength' | 'fit' | 'tempMin' | 'tempMax' | 'weatherFlags' | 'formality'>> {
  const cat = normalizeCategoryZh(category);
  const s = (season ?? '四季').trim();

  if (cat === '外套') {
    if (s === '冬季') {
      return { thickness: '加厚', sleeveOrLength: '中长', fit: '宽松', tempMin: 0, tempMax: 13, weatherFlags: ['防风'], formality: 3 };
    }
    return { thickness: '适中', sleeveOrLength: '常规', fit: '合身', tempMin: 11, tempMax: 21, weatherFlags: ['防风'], formality: 3 };
  }
  if (cat === '上衣') {
    if (s === '冬季') {
      return { thickness: '加厚', sleeveOrLength: '长款', fit: '合身', tempMin: 6, tempMax: 18, weatherFlags: [], formality: 3 };
    }
    if (s === '夏季') {
      return { thickness: '轻薄', sleeveOrLength: '短款', fit: '合身', tempMin: 23, tempMax: 35, weatherFlags: ['透气'], formality: 2 };
    }
    return { thickness: '适中', sleeveOrLength: '常规', fit: '合身', tempMin: 16, tempMax: 26, weatherFlags: ['透气'], formality: 3 };
  }
  if (cat === '内搭') {
    return { thickness: '轻薄', sleeveOrLength: '常规', fit: '修身', tempMin: 12, tempMax: 28, weatherFlags: ['透气'], formality: 2 };
  }
  if (cat === '连衣裙') {
    if (s === '夏季') {
      return { thickness: '轻薄', sleeveOrLength: '短款', fit: '合身', tempMin: 22, tempMax: 34, weatherFlags: ['透气'], formality: 3 };
    }
    return { thickness: '适中', sleeveOrLength: '中长', fit: '合身', tempMin: 17, tempMax: 27, weatherFlags: ['透气'], formality: 3 };
  }
  if (cat === '下装') {
    if (s === '冬季') {
      return { thickness: '加厚', sleeveOrLength: '长款', fit: '合身', tempMin: 2, tempMax: 17, weatherFlags: ['防风'], formality: 3 };
    }
    if (s === '夏季') {
      return { thickness: '轻薄', sleeveOrLength: '短款', fit: '宽松', tempMin: 23, tempMax: 35, weatherFlags: ['透气'], formality: 2 };
    }
    return { thickness: '适中', sleeveOrLength: '长款', fit: '合身', tempMin: 13, tempMax: 26, weatherFlags: [], formality: 3 };
  }
  if (cat === '鞋履') {
    return { thickness: '适中', sleeveOrLength: '常规', fit: '合身', tempMin: 8, tempMax: 32, weatherFlags: [], formality: 3 };
  }
  if (cat === '包袋' || cat === '帽子' || cat === '配饰' || cat === '袜饰') {
    return { thickness: '适中', sleeveOrLength: '常规', fit: '合身', tempMin: 5, tempMax: 34, weatherFlags: [], formality: 3 };
  }
  return { thickness: '适中', sleeveOrLength: '常规', fit: '合身', tempMin: 14, tempMax: 26, weatherFlags: [], formality: 3 };
}

export function buildGarmentZhPrompt(spec: {
  name?: string;
  category?: string;
  colorName?: string;
  material?: string;
  fit?: GarmentFit;
  sleeveOrLength?: GarmentLength;
}): string {
  const baseName = (spec.name ?? '').trim() || normalizeCategoryZh(spec.category) || '服装单品';
  const prefixes: string[] = [];
  const candidates = [
    spec.colorName?.trim(),
    spec.fit?.trim(),
    spec.sleeveOrLength && spec.sleeveOrLength !== '常规' ? spec.sleeveOrLength.trim() : undefined,
    spec.material?.trim(),
  ];

  for (const cand of candidates) {
    if (!cand) continue;
    const stem = cand.replace(/色$/, '');
    if (baseName.includes(cand) || (stem.length >= 2 && baseName.includes(stem))) continue;
    if (prefixes.some((p) => p.includes(cand) || cand.includes(p) || (stem.length >= 2 && p.includes(stem)))) continue;
    prefixes.push(cand);
  }

  return `${prefixes.join('')}${baseName}`.trim();
}

export function extractGarmentAttributes(input: {
  name?: string;
  category: string;
  season?: string;
  material?: string;
  colorName?: string;
  tags?: string[];
  enCaption?: string;
}): GarmentAttributes {
  const cat = normalizeCategoryZh(input.category);
  const defaults = categoryDefaultMeta(cat, input.season);
  const combinedEn = (input.enCaption ?? '').toLowerCase();
  const combinedZh = [input.name ?? '', input.material ?? '', ...(input.tags ?? [])].join(' ');
  const fullText = `${combinedEn} ${combinedZh}`.toLowerCase();

  let thickness: GarmentThickness = defaults.thickness;
  let sleeveOrLength: GarmentLength = defaults.sleeveOrLength;
  let fit: GarmentFit = defaults.fit;
  let tempMin = defaults.tempMin;
  let tempMax = defaults.tempMax;
  let formality = defaults.formality;
  const flags = new Set<GarmentWeatherFlag>(defaults.weatherFlags);

  // Thickness detection
  if (/\b(puffer|down|padded|parka|fleece|heavy|chunky|wool coat|trench coat|faux\s+fur|fur\s+coat|fur\s+jacket|fluffy|shearling)\b|羽绒|棉服|大衣|羊绒|毛呢|加厚|摇粒绒|皮草|毛绒/.test(fullText)) {
    thickness = '加厚';
    tempMin = cat === '外套' ? 0 : 4;
    tempMax = cat === '外套' ? 14 : 17;
  } else if (/\b(sheer|chiffon|silk|satin|linen|mesh|lace|sleeveless|tank|camisole|shorts|tee|t-shirt)\b|轻薄|真丝|雪纺|亚麻|吊带|蕾丝|短袖|背心|防晒/.test(fullText)) {
    thickness = '轻薄';
    tempMin = Math.max(tempMin, 20);
    tempMax = Math.max(tempMax, 33);
    flags.add('透气');
  } else if (/\b(knit|sweater|cardigan|denim|corduroy|blazer|sweatshirt|hoodie)\b|针织|毛衣|牛仔|灯芯绒|卫衣|西装|风衣/.test(fullText)) {
    thickness = '适中';
  }

  // Length / Sleeve detection
  if (/\b(sleeveless|camisole|tank|halter|spaghetti strap)\b|无袖|吊带|背心/.test(fullText)) {
    sleeveOrLength = '无袖';
    tempMin = Math.max(tempMin, 23);
    tempMax = Math.max(tempMax, 35);
    flags.add('透气');
  } else if (/\b(short sleeve|cropped|crop|mini skirt|mini dress|shorts)\b|短袖|短款|超短|半截袖|短裤|迷你裙/.test(fullText)) {
    sleeveOrLength = '短款';
    if (cat === '上衣' || cat === '连衣裙' || cat === '下装') {
      tempMin = Math.max(tempMin, cat === '下装' ? 20 : 21);
      tempMax = Math.max(tempMax, 34);
    }
  } else if (
    /\b(long sleeve|long trench|long coat|maxi|full-length|ankle-length|overcoat|trousers|wide-leg)\b|长袖|长款|长风衣|拖地|落地|长裤|大衣|长裙/.test(fullText) &&
    !/(?:中长|midi|knee-length)/.test(fullText)
  ) {
    sleeveOrLength = '长款';
  } else if (/\b(midi|knee-length|mid-length|trench)\b|中长|及膝|七分/.test(fullText)) {
    sleeveOrLength = '中长';
  }

  // Fit detection
  if (/\b(oversized|loose|baggy|relaxed|wide-leg|wide leg|flowy|a-line)\b|宽松|廓形|阔腿|松弛|蝙蝠/.test(fullText)) {
    fit = '宽松';
  } else if (/\b(slim|fitted|tight|bodycon|skinny|ribbed)\b|修身|紧身|收腰|贴身|包臀/.test(fullText)) {
    fit = '修身';
  }

  // Weather flags
  if (/\b(trench|windbreaker|leather|jacket|parka|wool)\b|风衣|冲锋衣|夹克|皮衣|呢大衣/.test(fullText)) {
    flags.add('防风');
  }
  if (/\b(waterproof|raincoat|nylon|shell|gorpcore)\b|防水|冲锋|尼龙|雨/.test(fullText)) {
    flags.add('防水');
    flags.delete('怕雨');
  }
  if (/\b(suede|silk|satin|linen|cashmere|white sneakers|canvas|faux\s+fur|fur|shearling)\b|麂皮|绒面|真丝|缎面|羊绒|帆布|毛绒|皮草/.test(fullText) ||
      ((cat === '下装' || cat === '鞋履') && /白|象牙|浅粉|米白/.test(input.colorName ?? input.name ?? ''))) {
    flags.add('怕雨');
  }

  // Formality (1=Sporty/Lounge, 2=Casual, 3=Smart Casual, 4=Commute/Business, 5=Formal)
  if (/\b(blazer|suit|trousers|slacks|loafers|heels|oxford|shirt|blouse|trench)\b|西装|西裤|衬衫|乐福|高跟|通勤|利落|风衣/.test(fullText)) {
    formality = 4;
  }
  if (/\b(gown|evening|tuxedo)\b|礼服|晚宴|正装/.test(fullText)) {
    formality = 5;
  }
  if (/\b(hoodie|sweatshirt|sneakers|sporty|jogger|track|leggings|t-shirt|jeans|denim)\b|卫衣|运动|牛仔|T恤|休闲|帆布鞋|老爹鞋/i.test(fullText)) {
    formality = 2;
  }
  if (/\b(pajama|lounge|sweatpants)\b|家居|睡衣|瑜伽/.test(fullText)) {
    formality = 1;
  }

  // Ensure sensible temp bounds
  tempMin = Math.max(-10, Math.min(35, Math.round(tempMin)));
  tempMax = Math.max(tempMin + 4, Math.min(40, Math.round(tempMax)));

  const zhPrompt = buildGarmentZhPrompt({
    name: input.name,
    category: cat,
    colorName: input.colorName,
    material: input.material,
    fit,
    sleeveOrLength,
  });

  const cleanEn = (input.enCaption ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);

  return {
    thickness,
    sleeveOrLength,
    fit,
    tempMin,
    tempMax,
    weatherFlags: Array.from(flags),
    formality,
    ...(cleanEn ? { enPrompt: cleanEn } : {}),
    zhPrompt,
  };
}

export function normalizeGarmentAttributes(
  raw: unknown,
  context?: { name?: string; category: string; season?: string; material?: string; colorName?: string; tags?: string[] },
): GarmentAttributes | undefined {
  if (raw === undefined || raw === null) return undefined;
  const obj = isRecord(raw) ? raw : {};
  const fallback = context ? extractGarmentAttributes(context) : {};

  const thickness =
    typeof obj.thickness === 'string' && VALID_THICKNESS.has(obj.thickness as GarmentThickness)
      ? (obj.thickness as GarmentThickness)
      : fallback.thickness;

  const sleeveOrLength =
    typeof obj.sleeveOrLength === 'string' && VALID_LENGTH.has(obj.sleeveOrLength as GarmentLength)
      ? (obj.sleeveOrLength as GarmentLength)
      : fallback.sleeveOrLength;

  const fit =
    typeof obj.fit === 'string' && VALID_FIT.has(obj.fit as GarmentFit)
      ? (obj.fit as GarmentFit)
      : fallback.fit;

  const rawMin = typeof obj.tempMin === 'number' && Number.isFinite(obj.tempMin) ? Math.round(obj.tempMin) : fallback.tempMin;
  const rawMax = typeof obj.tempMax === 'number' && Number.isFinite(obj.tempMax) ? Math.round(obj.tempMax) : fallback.tempMax;
  const tempMin = rawMin !== undefined ? Math.max(-20, Math.min(40, rawMin)) : undefined;
  const tempMax = rawMax !== undefined ? Math.max(tempMin !== undefined ? tempMin + 1 : -10, Math.min(45, rawMax)) : undefined;

  const weatherFlags = Array.isArray(obj.weatherFlags)
    ? Array.from(
        new Set(
          obj.weatherFlags.filter(
            (f): f is GarmentWeatherFlag => typeof f === 'string' && VALID_WEATHER_FLAGS.has(f as GarmentWeatherFlag),
          ),
        ),
      )
    : fallback.weatherFlags;

  const formality =
    typeof obj.formality === 'number' && Number.isFinite(obj.formality)
      ? Math.max(1, Math.min(5, Math.round(obj.formality)))
      : fallback.formality;

  const enPrompt =
    typeof obj.enPrompt === 'string' && obj.enPrompt.trim() !== ''
      ? obj.enPrompt.trim().slice(0, 320)
      : fallback.enPrompt;

  const zhPrompt =
    typeof obj.zhPrompt === 'string' && obj.zhPrompt.trim() !== ''
      ? obj.zhPrompt.trim().slice(0, 160)
      : context
        ? buildGarmentZhPrompt({
            name: context.name,
            category: context.category,
            colorName: context.colorName,
            material: context.material,
            fit,
            sleeveOrLength,
          })
        : fallback.zhPrompt;

  return {
    ...(thickness ? { thickness } : {}),
    ...(sleeveOrLength ? { sleeveOrLength } : {}),
    ...(fit ? { fit } : {}),
    ...(tempMin !== undefined ? { tempMin } : {}),
    ...(tempMax !== undefined ? { tempMax } : {}),
    ...(weatherFlags ? { weatherFlags } : {}),
    ...(formality !== undefined ? { formality } : {}),
    ...(enPrompt ? { enPrompt } : {}),
    ...(zhPrompt ? { zhPrompt } : {}),
  };
}

function hexToHsl(hex: string): { h: number; s: number; l: number; neutral: boolean } | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l: l * 100, neutral: true };
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  const sPct = s * 100;
  const lPct = l * 100;
  const neutral = sPct < 18 || lPct > 90 || lPct < 14;
  return { h, s: sPct, l: lPct, neutral };
}

export function computeColorHarmony(hexList: string[]): { score: number; label: string } {
  const parsed = hexList.map(hexToHsl).filter((x): x is NonNullable<ReturnType<typeof hexToHsl>> => x !== null);
  if (parsed.length === 0) return { score: 85, label: '经典中性' };

  const chromatic = parsed.filter((c) => !c.neutral);
  if (chromatic.length === 0) {
    return { score: 94, label: '极简中性色' };
  }
  if (chromatic.length === 1) {
    return { score: 92, label: '中性基调+单色点缀' };
  }

  let maxHueDiff = 0;
  let highSatCount = 0;
  for (let i = 0; i < chromatic.length; i += 1) {
    if (chromatic[i]!.s >= 48) highSatCount += 1;
    for (let j = i + 1; j < chromatic.length; j += 1) {
      const diff = Math.abs(chromatic[i]!.h - chromatic[j]!.h);
      const circularDiff = Math.min(diff, 360 - diff);
      if (circularDiff > maxHueDiff) maxHueDiff = circularDiff;
    }
  }

  if (maxHueDiff <= 22) return { score: 95, label: '同色系呼应' };
  if (maxHueDiff <= 55) return { score: 89, label: '邻近色协调' };
  if (highSatCount <= 1 || maxHueDiff >= 145) {
    return highSatCount >= 3 ? { score: 70, label: '高饱和对比偏强' } : { score: 85, label: '高级对比色' };
  }
  return highSatCount >= 2 ? { score: 72, label: '撞色较活跃' } : { score: 83, label: '层次混搭' };
}

const LAYER_ORDER = new Map<string, number>([
  ['内衣', 1],
  ['内搭', 2],
  ['上衣', 3],
  ['连衣裙', 4],
  ['外套', 5],
  ['下装', 6],
  ['袜饰', 7],
  ['鞋履', 8],
  ['包袋', 9],
  ['帽子', 10],
  ['配饰', 11],
]);

export function sortItemsByWearingLayer<T extends MetaGarmentInput>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const ca = LAYER_ORDER.get(normalizeCategoryZh(a.category)) ?? 99;
    const cb = LAYER_ORDER.get(normalizeCategoryZh(b.category)) ?? 99;
    return ca - cb;
  });
}

function itemAttrs(item: MetaGarmentInput): GarmentAttributes {
  return normalizeGarmentAttributes(item.attributes, {
    name: item.name,
    category: item.category ?? '上衣',
    season: item.season,
    material: item.material,
    colorName: item.colorName,
    tags: item.tags,
  }) ?? {};
}

function itemPhrase(item: MetaGarmentInput, attrs: GarmentAttributes): string {
  return (
    attrs.zhPrompt?.trim() ||
    buildGarmentZhPrompt({
      name: item.name,
      category: item.category,
      colorName: item.colorName,
      material: item.material,
      fit: attrs.fit,
      sleeveOrLength: attrs.sleeveOrLength,
    })
  );
}

export function aggregateOutfitMeta(
  items: MetaGarmentInput[],
  _options?: { scene?: string; userProfile?: UserProfile },
): OutfitAggregatedMeta {
  if (items.length === 0) {
    return {
      tempMin: 18,
      tempMax: 25,
      tempRange: '18°C – 25°C',
      weatherFlags: [],
      weatherWarning: null,
      formalityAvg: 3,
      colorHarmonyScore: 88,
      colorHarmonyLabel: '极简中性色',
      silhouetteNote: null,
      paletteHex: [],
      outfitPrompt: '',
    };
  }

  const ordered = sortItemsByWearingLayer(items);
  const attrsList = ordered.map((item) => ({ item, attrs: itemAttrs(item), cat: normalizeCategoryZh(item.category) }));

  // Layered temperature comfort calculation
  const coreItems = attrsList.filter((e) => !['包袋', '帽子', '配饰', '袜饰'].includes(e.cat));
  const tempSources = coreItems.length > 0 ? coreItems : attrsList;
  const mins = tempSources.map((e) => e.attrs.tempMin ?? 16);
  const maxs = tempSources.map((e) => e.attrs.tempMax ?? 25);

  const hasOuter = attrsList.some((e) => e.cat === '外套');
  const hasInnerAndTop = attrsList.some((e) => e.cat === '内搭') && attrsList.some((e) => e.cat === '上衣');
  const layerShift = (hasOuter ? -3 : 0) + (hasInnerAndTop ? -2 : 0);

  const rawMin = Math.round(Math.min(...mins) + layerShift);
  const rawMax = Math.round(Math.min(36, Math.max(...maxs.map((m) => Math.min(m, 28))) - (hasOuter ? 2 : 0)));
  const tempMin = Math.max(-8, Math.min(32, rawMin));
  const tempMax = Math.max(tempMin + 4, Math.min(38, rawMax));

  const weatherSet = new Set<GarmentWeatherFlag>();
  for (const { attrs } of attrsList) {
    for (const flag of attrs.weatherFlags ?? []) weatherSet.add(flag);
  }
  const weatherFlags = Array.from(weatherSet);
  const weatherWarning = weatherSet.has('怕雨')
    ? '含浅色或娇贵面料单品，雨雪天慎穿'
    : weatherSet.has('防风')
      ? '外层防风保暖，适合作风大降温天出行'
      : null;

  const formalitySum = attrsList.reduce((acc, e) => acc + (e.attrs.formality ?? 3), 0);
  const formalityAvg = Math.round((formalitySum / attrsList.length) * 10) / 10;

  const paletteHex = Array.from(
    new Set(ordered.map((i) => i.colorHex).filter((h): h is string => Boolean(h && /^#[0-9a-fA-F]{6}$/.test(h)))),
  ).slice(0, 6);
  const harmony = computeColorHarmony(paletteHex);

  // Silhouette ratio insight
  const topLike = attrsList.find((e) => e.cat === '上衣' || e.cat === '外套');
  const bottom = attrsList.find((e) => e.cat === '下装');
  const dress = attrsList.find((e) => e.cat === '连衣裙');
  let silhouetteNote: string | null = null;
  if (dress) {
    silhouetteNote = dress.attrs.fit === '修身' ? '修身一体廓形 · 利落显比例' : '优雅一体裙装廓形';
  } else if (topLike && bottom) {
    if (topLike.attrs.sleeveOrLength === '短款' && bottom.attrs.sleeveOrLength === '长款') {
      silhouetteNote = '上短下长 · 黄金高腰比例';
    } else if (topLike.attrs.fit === '宽松' && bottom.attrs.fit === '修身') {
      silhouetteNote = '上松下紧 · 利落显瘦';
    } else if (topLike.attrs.fit === '修身' && bottom.attrs.fit === '宽松') {
      silhouetteNote = '上紧下松 · 松弛平衡';
    } else if (hasOuter) {
      silhouetteNote = '多层次立体叠穿';
    }
  }

  // Layered outfit prompt description
  const segments: string[] = [];
  for (const { item, attrs, cat } of attrsList) {
    const phrase = itemPhrase(item, attrs);
    if (cat === '内搭') segments.push(`内搭${phrase}`);
    else if (cat === '上衣') segments.push(`上身穿着${phrase}`);
    else if (cat === '连衣裙') segments.push(`穿着${phrase}`);
    else if (cat === '外套') segments.push(`外搭${phrase}`);
    else if (cat === '下装') segments.push(`下搭${phrase}`);
    else if (cat === '袜饰') segments.push(`搭配${phrase}`);
    else if (cat === '鞋履') segments.push(`脚穿${phrase}`);
    else if (cat === '包袋') segments.push(`手提/肩背${phrase}`);
    else if (cat === '帽子') segments.push(`佩戴${phrase}`);
    else if (cat === '配饰') segments.push(`点缀${phrase}`);
    else segments.push(phrase);
  }

  return {
    tempMin,
    tempMax,
    tempRange: `${tempMin}°C – ${tempMax}°C`,
    weatherFlags,
    weatherWarning,
    formalityAvg,
    colorHarmonyScore: harmony.score,
    colorHarmonyLabel: harmony.label,
    silhouetteNote,
    paletteHex,
    outfitPrompt: segments.join('，'),
  };
}

export function buildOutfitSynthesizePrompt(
  items: MetaGarmentInput[],
  options?: { scene?: string },
): string {
  const agg = aggregateOutfitMeta(items, options);
  const sceneCue = options?.scene?.trim() ? `${options.scene.trim()}质感` : '极简杂志棚拍';
  const outfitDesc = agg.outfitPrompt || '整套精选搭配单品';

  return (
    `将图1中平铺拼贴的所有服装单品融合重绘为一张高定电商无头隐形人台立体穿搭成品图（${outfitDesc}）。` +
    '严格以图1中实际出现的服装单品为准，绝对禁止凭空新增图1中不存在的外套、内搭、裙装、裤装或包鞋配饰；' +
    '忠实保留每一件单品的颜色、面料纹理、图案、版型剪裁与所在穿搭比例，按照真实人体站立穿着的立体层次自然叠穿与自然重力垂坠，' +
    '外套与内搭贴合自然、鞋履落地并带有淡淡自然脚底阴影、包袋帽饰悬空置于真实穿戴位置。' +
    `统一${sceneCue}的柔和棚拍漫反射光影，抚平多余折痕并消除拼贴边缘与生硬贴纸投影，` +
    '绝对不要出现真实人物头脸、五官、颈部皮肤、手臂或双腿，仅以纯净高级浅暖米灰棚拍纯色背景（#F4F2EE）完整2:3全身居中呈现。'
  );
}

export function buildTryOnPrompt(
  items: MetaGarmentInput[],
  options?: {
    scene?: string;
    scenePreset?: string;
    userProfile?: UserProfile;
    outfitPrompt?: string;
    poseMode?: 'dwpose' | 'original';
  },
): string {
  const agg = aggregateOutfitMeta(items, options);
  const desc = options?.outfitPrompt?.trim() || agg.outfitPrompt;

  const bodyText = describeUserBodyProfile(options?.userProfile);
  const profileClause = bodyText ? `（严格按「${bodyText}」控制身高比例、肩宽与腰臀腿围，禁止拉瘦或照搬图3模特体型）` : '（身材胖瘦与比例严格遵循图1，禁止被图3带偏体态）';

  const hasLowerOrDress = items.some((i) => {
    const c = normalizeCategoryZh(i.category);
    return c === '下装' || c === '连衣裙';
  });
  const lowerFallback = !hasLowerOrDress && items.length > 0 ? '，未指定下装部分搭配简约协调的日常基础下装' : '';

  const presetCue = TRYON_SCENE_PRESETS.find((s) => s.key === options?.scenePreset)?.promptCue;
  const sceneText = presetCue || (options?.scene?.trim() ? `${options.scene.trim()}氛围` : '极简棚拍柔和漫反射光');
  const poseClause =
    options?.poseMode === 'dwpose'
      ? '严格按照图3彩色骨骼关键点所示的肢体角度、手部动作与站姿构图生成（忽略图3黑底与线条本身）'
      : '仅提取并严格保持图3的身体动作朝向与全身构图比例（禁止复制图3人台原有身材胖瘦与服饰）';

  if (!desc) {
    return `保持图1人物面部特征、发型与真实全身身材体态${profileClause}，将图2中的整套服装自然真实地穿在图1人物身上，${poseClause}，${sceneText}，还原织物垂感与细节。`;
  }

  return (
    `保持图1人物面部特征、发型与真实全身身材体态${profileClause}，忽略图2的无头背景与拼贴阴影，仅将图2中的整套搭配（${desc}${lowerFallback}）按真实穿戴层次自然合身地穿戴在图1人物身上，` +
    `${poseClause}，${sceneText}，还原各面料真实垂感、厚度与五金细节。`
  );
}
