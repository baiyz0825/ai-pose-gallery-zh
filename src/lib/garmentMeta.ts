export type GarmentThickness = '轻薄' | '适中' | '加厚'
export type GarmentLength = '无袖' | '短款' | '常规' | '中长' | '长款'
export type GarmentFit = '修身' | '合身' | '宽松'
export type GarmentWeatherFlag = '防风' | '防水' | '透气' | '怕雨'

export interface GarmentAttributes {
  thickness?: GarmentThickness
  sleeveOrLength?: GarmentLength
  fit?: GarmentFit
  tempMin?: number
  tempMax?: number
  weatherFlags?: GarmentWeatherFlag[]
  formality?: number
  enPrompt?: string
  zhPrompt?: string
}

export interface UserProfile {
  gender?: '女' | '男' | '中性'
  heightCm?: number | null
  weightKg?: number | null
  bodyType?: '标准' | '梨形' | '沙漏' | '苹果' | 'H型' | '倒三角' | '偏瘦' | '微胖'
  shoulderWidth?: '窄肩' | '适中' | '宽肩'
  waistCurve?: '平直' | '适中' | '丰满曲线'
  legRatio?: '五五分' | '常规' | '修长'
  skinTone?: '冷白' | '自然中性' | '暖黄' | '小麦'
  thermalPref?: '偏怕冷' | '正常' | '偏怕热'
  defaultSizes?: {
    top?: string
    bottom?: string
    shoes?: string
  }
  preferredStyles?: string[]
  avoidTags?: string[]
  portraitNote?: string
  avatarAssetId?: string | null
}

export type TryOnScenePresetKey =
  | '极简棚拍'
  | '城市街拍'
  | '咖啡馆午后'
  | '写字楼通勤'
  | '美术馆柔光'
  | '公园自然光'

export const TRYON_SCENE_PRESETS: ReadonlyArray<{
  key: TryOnScenePresetKey
  label: string
  promptCue: string
}> = [
  { key: '极简棚拍', label: '极简棚拍', promptCue: '高级极简暖米灰影棚纯色背景，柔和棚拍漫反射光影' },
  { key: '城市街拍', label: '城市街拍', promptCue: '质感城市街头石板步道自然日光街拍氛围，背景街景轻微浅景深虚化' },
  { key: '咖啡馆午后', label: '咖啡馆午后', promptCue: '温暖法式复古咖啡馆午后窗边柔和自然侧光氛围' },
  { key: '写字楼通勤', label: '写字楼通勤', promptCue: '现代明亮商务写字楼石材大堂与自然玻璃日间光影' },
  { key: '美术馆柔光', label: '美术馆柔光', promptCue: '极简现代美术馆纯净墙面与天窗柔和散射光氛围' },
  { key: '公园自然光', label: '公园自然光', promptCue: '城市绿荫公园清新柔和户外自然光，轻微斑驳日光质感' },
]

export function computeBmiSummary(
  heightCm?: number | null,
  weightKg?: number | null,
): { bmi: number; label: string } | null {
  if (!heightCm || !weightKg || heightCm < 120 || weightKg < 30) return null
  const hM = heightCm / 100
  const bmi = Math.round((weightKg / (hM * hM)) * 10) / 10
  let label = '标准匀称'
  if (bmi < 18.5) label = '纤瘦轻盈'
  else if (bmi < 22.0) label = '标准匀称'
  else if (bmi < 24.5) label = '微肉匀称'
  else if (bmi < 27.5) label = '微胖丰满'
  else label = '大码丰润'
  return { bmi, label }
}

export function describeUserBodyProfile(profile?: UserProfile): string {
  if (!profile) return ''
  const parts: string[] = []
  if (profile.gender) {
    parts.push(profile.gender === '女' ? '女性身形' : profile.gender === '男' ? '男性身形' : '中性利落身形')
  }
  if (profile.heightCm) parts.push(`身高约${profile.heightCm}cm比例`)
  const bmiInfo = computeBmiSummary(profile.heightCm, profile.weightKg)
  if (profile.weightKg && bmiInfo) {
    parts.push(`体重${profile.weightKg}kg（${bmiInfo.label}体态，真实肩背手臂及腿围肉感）`)
  } else if (profile.weightKg) {
    parts.push(`体重约${profile.weightKg}kg真实体态`)
  }
  if (profile.bodyType && profile.bodyType !== '标准') parts.push(`${profile.bodyType}身材轮廓`)
  if (profile.shoulderWidth && profile.shoulderWidth !== '适中') parts.push(`${profile.shoulderWidth}肩线`)
  if (profile.waistCurve && profile.waistCurve !== '适中') parts.push(`${profile.waistCurve}腰臀比例`)
  if (profile.legRatio && profile.legRatio !== '常规') parts.push(`${profile.legRatio}下身比例`)
  if (profile.skinTone) parts.push(`${profile.skinTone}肤色`)
  if (profile.portraitNote?.trim()) parts.push(profile.portraitNote.trim())
  return parts.join('、')
}

export interface OutfitAggregatedMeta {
  tempMin: number
  tempMax: number
  tempRange: string
  weatherFlags: GarmentWeatherFlag[]
  weatherWarning: string | null
  formalityAvg: number
  colorHarmonyScore: number
  colorHarmonyLabel: string
  silhouetteNote: string | null
  paletteHex: string[]
  outfitPrompt: string
}

export interface MetaGarmentInput {
  id?: string
  name?: string
  category?: string
  season?: string
  colorHex?: string
  colorName?: string
  material?: string
  tags?: string[]
  attributes?: unknown
}

const LEGACY_MAP: Record<string, string> = {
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
}

function normCat(raw?: string | null): string {
  const t = (raw ?? '').trim()
  if (!t) return '其他'
  return LEGACY_MAP[t.toLowerCase()] ?? t
}

export function readGarmentAttributes(item: {
  attributes?: unknown
  currentVersion?: { attributes?: unknown }
}): GarmentAttributes {
  const raw = item.currentVersion?.attributes ?? item.attributes
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return raw as GarmentAttributes
}

export function buildGarmentZhPrompt(spec: {
  name?: string
  category?: string
  colorName?: string
  material?: string
  fit?: GarmentFit
  sleeveOrLength?: GarmentLength
}): string {
  const baseName = (spec.name ?? '').trim() || normCat(spec.category) || '服装单品'
  const prefixes: string[] = []
  const candidates = [
    spec.colorName?.trim(),
    spec.fit?.trim(),
    spec.sleeveOrLength && spec.sleeveOrLength !== '常规' ? spec.sleeveOrLength.trim() : undefined,
    spec.material?.trim(),
  ]
  for (const cand of candidates) {
    if (!cand) continue
    const stem = cand.replace(/色$/, '')
    if (baseName.includes(cand) || (stem.length >= 2 && baseName.includes(stem))) continue
    if (prefixes.some((p) => p.includes(cand) || cand.includes(p) || (stem.length >= 2 && p.includes(stem)))) continue
    prefixes.push(cand)
  }
  return `${prefixes.join('')}${baseName}`.trim()
}

function hexToHsl(hex: string): { h: number; s: number; l: number; neutral: boolean } | null {
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return { h: 0, s: 0, l: l * 100, neutral: true }
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  h *= 60
  const sPct = s * 100
  const lPct = l * 100
  return { h, s: sPct, l: lPct, neutral: sPct < 18 || lPct > 90 || lPct < 14 }
}

export function computeColorHarmony(hexList: string[]): { score: number; label: string } {
  const parsed = hexList.map(hexToHsl).filter((x): x is NonNullable<ReturnType<typeof hexToHsl>> => x !== null)
  if (parsed.length === 0) return { score: 85, label: '经典中性' }
  const chromatic = parsed.filter((c) => !c.neutral)
  if (chromatic.length === 0) return { score: 94, label: '极简中性色' }
  if (chromatic.length === 1) return { score: 92, label: '中性基调+单色点缀' }
  let maxHueDiff = 0
  let highSatCount = 0
  for (let i = 0; i < chromatic.length; i += 1) {
    if (chromatic[i]!.s >= 48) highSatCount += 1
    for (let j = i + 1; j < chromatic.length; j += 1) {
      const diff = Math.abs(chromatic[i]!.h - chromatic[j]!.h)
      const c = Math.min(diff, 360 - diff)
      if (c > maxHueDiff) maxHueDiff = c
    }
  }
  if (maxHueDiff <= 22) return { score: 95, label: '同色系呼应' }
  if (maxHueDiff <= 55) return { score: 89, label: '邻近色协调' }
  if (highSatCount <= 1 || maxHueDiff >= 145) {
    return highSatCount >= 3 ? { score: 70, label: '高饱和对比偏强' } : { score: 85, label: '高级对比色' }
  }
  return highSatCount >= 2 ? { score: 72, label: '撞色较活跃' } : { score: 83, label: '层次混搭' }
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
])

export function aggregateOutfitMetaClient(
  items: Array<{
    name?: string
    category?: string
    season?: string
    colorHex?: string
    colorName?: string
    material?: string
    currentVersion?: { name?: string; category?: string; attributes?: unknown }
    attributes?: unknown
  }>,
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
    }
  }

  const normalized = items
    .map((item) => {
      const cat = normCat(item.currentVersion?.category ?? item.category)
      const name = item.currentVersion?.name ?? item.name ?? ''
      const attrs = readGarmentAttributes(item)
      const defaultMin = cat === '外套' ? 11 : item.season === '冬季' ? 4 : item.season === '夏季' ? 23 : 15
      const defaultMax = cat === '外套' ? 21 : item.season === '冬季' ? 17 : item.season === '夏季' ? 34 : 25
      return {
        cat,
        name,
        colorHex: item.colorHex,
        colorName: item.colorName,
        material: item.material,
        attrs: {
          ...attrs,
          tempMin: attrs.tempMin ?? defaultMin,
          tempMax: attrs.tempMax ?? defaultMax,
          formality: attrs.formality ?? 3,
          weatherFlags: attrs.weatherFlags ?? (cat === '外套' ? ['防风'] : []),
        },
      }
    })
    .sort((a, b) => (LAYER_ORDER.get(a.cat) ?? 99) - (LAYER_ORDER.get(b.cat) ?? 99))

  const core = normalized.filter((e) => !['包袋', '帽子', '配饰', '袜饰'].includes(e.cat))
  const tempSrc = core.length > 0 ? core : normalized
  const hasOuter = normalized.some((e) => e.cat === '外套')
  const hasInnerAndTop = normalized.some((e) => e.cat === '内搭') && normalized.some((e) => e.cat === '上衣')
  const layerShift = (hasOuter ? -3 : 0) + (hasInnerAndTop ? -2 : 0)

  const tempMin = Math.max(-8, Math.min(32, Math.round(Math.min(...tempSrc.map((e) => e.attrs.tempMin)) + layerShift)))
  const tempMax = Math.max(
    tempMin + 4,
    Math.min(38, Math.round(Math.max(...tempSrc.map((e) => Math.min(e.attrs.tempMax, 28))) - (hasOuter ? 2 : 0))),
  )

  const weatherSet = new Set<GarmentWeatherFlag>()
  for (const e of normalized) {
    for (const f of e.attrs.weatherFlags) weatherSet.add(f)
  }
  const weatherFlags = Array.from(weatherSet)
  const weatherWarning = weatherSet.has('怕雨')
    ? '含浅色或娇贵面料单品，雨雪天慎穿'
    : weatherSet.has('防风')
      ? '外层防风保暖，适合作风大降温天出行'
      : null

  const formalityAvg =
    Math.round((normalized.reduce((acc, e) => acc + e.attrs.formality, 0) / normalized.length) * 10) / 10
  const paletteHex = Array.from(
    new Set(normalized.map((i) => i.colorHex).filter((h): h is string => Boolean(h && /^#[0-9a-fA-F]{6}$/.test(h)))),
  ).slice(0, 6)
  const harmony = computeColorHarmony(paletteHex)

  const topLike = normalized.find((e) => e.cat === '上衣' || e.cat === '外套')
  const bottom = normalized.find((e) => e.cat === '下装')
  const dress = normalized.find((e) => e.cat === '连衣裙')
  let silhouetteNote: string | null = null
  if (dress) {
    silhouetteNote = dress.attrs.fit === '修身' ? '修身一体廓形 · 利落显比例' : '优雅一体裙装廓形'
  } else if (topLike && bottom) {
    if (topLike.attrs.sleeveOrLength === '短款' && bottom.attrs.sleeveOrLength === '长款') {
      silhouetteNote = '上短下长 · 黄金高腰比例'
    } else if (topLike.attrs.fit === '宽松' && bottom.attrs.fit === '修身') {
      silhouetteNote = '上松下紧 · 利落显瘦'
    } else if (topLike.attrs.fit === '修身' && bottom.attrs.fit === '宽松') {
      silhouetteNote = '上紧下松 · 松弛平衡'
    } else if (hasOuter) {
      silhouetteNote = '多层次立体叠穿'
    }
  }

  const segments = normalized.map((e) => {
    const phrase =
      e.attrs.zhPrompt?.trim() ||
      buildGarmentZhPrompt({
        name: e.name,
        category: e.cat,
        colorName: e.colorName,
        material: e.material,
        fit: e.attrs.fit,
        sleeveOrLength: e.attrs.sleeveOrLength,
      })
    if (e.cat === '内搭') return `内搭${phrase}`
    if (e.cat === '上衣') return `上身穿着${phrase}`
    if (e.cat === '连衣裙') return `穿着${phrase}`
    if (e.cat === '外套') return `外搭${phrase}`
    if (e.cat === '下装') return `下搭${phrase}`
    if (e.cat === '袜饰') return `搭配${phrase}`
    if (e.cat === '鞋履') return `脚穿${phrase}`
    if (e.cat === '包袋') return `手提/肩背${phrase}`
    if (e.cat === '帽子') return `佩戴${phrase}`
    if (e.cat === '配饰') return `点缀${phrase}`
    return phrase
  })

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
  }
}

export function buildTryOnPromptClient(
  items: Parameters<typeof aggregateOutfitMetaClient>[0],
  options?: {
    scene?: string
    scenePreset?: string
    userProfile?: UserProfile
    outfitPrompt?: string
    poseMode?: 'dwpose' | 'original'
  },
): string {
  const agg = aggregateOutfitMetaClient(items)
  const desc = options?.outfitPrompt?.trim() || agg.outfitPrompt
  const bodyText = describeUserBodyProfile(options?.userProfile)
  const profileClause = bodyText
    ? `（严格按「${bodyText}」控制身高比例、肩宽与腰臀腿围，禁止拉瘦或照搬图3模特体型）`
    : '（身材胖瘦与比例严格遵循图1，禁止被图3带偏体态）'

  const hasLowerOrDress = items.some((i) => {
    const c = normCat(i.currentVersion?.category ?? i.category)
    return c === '下装' || c === '连衣裙'
  })
  const lowerFallback = !hasLowerOrDress && items.length > 0 ? '，未指定下装部分搭配简约协调的日常基础下装' : ''
  const presetCue = TRYON_SCENE_PRESETS.find((s) => s.key === options?.scenePreset)?.promptCue
  const sceneText = presetCue || (options?.scene?.trim() ? `${options.scene.trim()}氛围` : '极简棚拍柔和漫反射光')
  const poseClause =
    options?.poseMode === 'dwpose'
      ? '严格按照图3彩色骨骼关键点所示的肢体角度、手部动作与站姿构图生成（忽略图3黑底与线条本身）'
      : '仅提取并严格保持图3的身体动作朝向与全身构图比例（禁止复制图3人台原有身材胖瘦与服饰）'

  if (!desc) {
    return `保持图1人物面部特征、发型与真实全身身材体态${profileClause}，将图2中的整套服装自然真实地穿在图1人物身上，${poseClause}，${sceneText}，还原织物垂感与细节。`
  }

  return (
    `保持图1人物面部特征、发型与真实全身身材体态${profileClause}，忽略图2的无头背景与拼贴阴影，仅将图2中的整套搭配（${desc}${lowerFallback}）按真实穿戴层次自然合身地穿戴在图1人物身上，` +
    `${poseClause}，${sceneText}，还原各面料真实垂感、厚度与五金细节。`
  )
}
