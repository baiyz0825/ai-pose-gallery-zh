import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import { normalizeCutoutPng } from '../assets/pngNormalizer.js';
import type { SqliteDatabase } from '../db/database.js';
import { utcNow } from '../db/database.js';
import { AssetsRepository, type AssetRecord } from '../db/repositories/assetsRepository.js';
import type { ComfyClient, ComfyHistoryEntry } from '../render/comfyClient.js';
import { ComfyUnavailableError } from '../render/comfyClient.js';
import type { ComfySerialQueue } from '../render/comfyQueue.js';
import { SettingsService } from '../settings/settingsService.js';
import { CategoryRepository } from './categoryRepository.js';
import {
  extractGarmentAttributes,
  normalizeGarmentAttributes,
  type GarmentAttributes,
} from './garmentMeta.js';
import { standardizeSingleGarment } from './garmentStandardizer.js';
import type { WardrobeSeason } from './wardrobeRepository.js';
import { WardrobeService, type WardrobeItemView } from './wardrobeService.js';

const PER_IMAGE_COMFY_TIMEOUT_MS = 45_000;
const BATCH_COMFY_TIMEOUT_MS = 240_000;
const VLM_TIMEOUT_MS = 20_000;
const MAX_PNG_DIMENSION = 16_384;
const MAX_PNG_PIXELS = 33_554_432;
const MAX_PNG_IDAT_BYTES = 64 * 1024 * 1024;
const VALID_SEASONS = new Set<WardrobeSeason>(['春秋', '夏季', '冬季', '四季']);

const FALLBACK_REMBG_WORKFLOW: Record<string, unknown> = {
  '1': { class_type: 'LoadImage', inputs: { image: 'garment_input.png' } },
  '2': { class_type: 'InspyrenetRembg', inputs: { image: ['1', 0], torchscript_jit: 'default' } },
  '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: 'atelier/rembg' } },
};

const FALLBACK_FLORENCE2_WORKFLOW: Record<string, unknown> = {
  '1': { class_type: 'LoadImage', inputs: { image: 'garment_input.png' } },
  '2': {
    class_type: 'Florence2ModelLoader',
    inputs: { model: 'Florence-2-large-PromptGen-v2.0', precision: 'fp16', convert_to_safetensors: false },
  },
  '3': {
    class_type: 'Florence2Run',
    inputs: {
      image: ['1', 0],
      florence2_model: ['2', 0],
      text_input: '',
      task: 'prompt_gen_mixed_caption_plus',
      fill_mask: false,
      keep_model_loaded: false,
      max_new_tokens: 512,
      num_beams: 3,
      do_sample: false,
      output_mask_select: '',
      seed: 42,
    },
  },
  '4': { class_type: 'PreviewAny', inputs: { source: ['3', 2] } },
};

export type StandardizeStatus = 'idle' | 'queued' | 'processing' | 'done' | 'failed';

export type SmartImportDraft = {
  id: string;
  assetId: string;
  cutoutAssetId: string | null;
  standardizedAssetId?: string | null;
  standardizedImageUrl?: string | null;
  standardizeStatus?: StandardizeStatus;
  standardizeError?: string | null;
  imageUrl: string;
  name: string;
  category: string;
  season: WardrobeSeason;
  colorHex: string;
  colorName: string;
  size?: string;
  material: string;
  tags: string[];
  attributes?: GarmentAttributes;
  confidence: number;
  duplicate: boolean;
  duplicateItemId?: string;
};

export type SmartImportAnalyzeMode = 'vlm' | 'florence2' | 'fallback';

export type SmartImportAnalyzeResponse = {
  sessionId: string;
  mode: SmartImportAnalyzeMode;
  drafts: SmartImportDraft[];
};

export type SmartImportSessionView = {
  sessionId: string;
  status: string;
  drafts: SmartImportDraft[];
  progress: {
    total: number;
    completed: number;
    failed: number;
    running: number;
  };
};

export type ItemStandardizeJobView = {
  jobId: string;
  itemId: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  standardizedAssetId?: string | null;
  standardizedImageUrl?: string | null;
  cutoutAssetId?: string | null;
  cutoutImageUrl?: string | null;
  error?: string | null;
  item?: WardrobeItemView;
};

export type SmartImportFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export type SmartImportServiceOptions = {
  database: SqliteDatabase;
  contentStore: ContentAddressedStore;
  getComfyClient: () => ComfyClient | undefined;
  comfyQueue: ComfySerialQueue;
  fetchImpl?: SmartImportFetch;
  pollIntervalMs?: number;
  perImageTimeoutMs?: number;
  batchTimeoutMs?: number;
  standardizeTimeoutMs?: number;
  contentBase?: string;
};

export class SmartImportServiceError extends Error {
  public constructor(
    public readonly code:
      | 'VALIDATION_ERROR'
      | 'ASSET_NOT_FOUND'
      | 'SESSION_NOT_FOUND'
      | 'ITEM_NOT_FOUND'
      | 'JOB_NOT_FOUND'
      | 'CONFIGURATION_REQUIRED',
    message: string,
  ) {
    super(message);
    this.name = 'SmartImportServiceError';
  }
}

function fail(message: string): never {
  throw new SmartImportServiceError('VALIDATION_ERROR', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function loadWorkflowJson(filename: string, fallback: Record<string, unknown>): Record<string, unknown> {
  const candidates = [
    new URL(`../../../src/workflows/${filename}`, import.meta.url),
    path.resolve(process.cwd(), `src/workflows/${filename}`),
    path.resolve(process.cwd(), `../src/workflows/${filename}`),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (isRecord(parsed)) return parsed;
      }
    } catch {
      // ignore and fall back
    }
  }
  return structuredClone(fallback);
}

const COLOR_PALETTE: Array<{ name: string; hex: string; rgb: [number, number, number] }> = [
  { name: '象牙白', hex: '#F6F4EE', rgb: [246, 244, 238] },
  { name: '米杏色', hex: '#E3D7C3', rgb: [227, 215, 195] },
  { name: '卡其棕', hex: '#B89B78', rgb: [184, 155, 120] },
  { name: '焦糖棕', hex: '#8F5A38', rgb: [143, 90, 56] },
  { name: '浅粉色', hex: '#EABEC3', rgb: [234, 190, 195] },
  { name: '酒红色', hex: '#7A2E3A', rgb: [122, 46, 58] },
  { name: '雾霾蓝', hex: '#7E96B2', rgb: [126, 150, 178] },
  { name: '牛仔蓝', hex: '#4B6B94', rgb: [75, 107, 148] },
  { name: '藏青色', hex: '#28344B', rgb: [40, 52, 75] },
  { name: '鼠尾草绿', hex: '#8CA08A', rgb: [140, 160, 138] },
  { name: '橄榄绿', hex: '#5E6846', rgb: [94, 104, 70] },
  { name: '燕麦灰', hex: '#A9A6A0', rgb: [169, 166, 160] },
  { name: '炭黑色', hex: '#26272B', rgb: [38, 39, 43] },
  { name: '暖黄色', hex: '#E5C36E', rgb: [229, 195, 110] },
  { name: '香芋紫', hex: '#B39EC7', rgb: [179, 158, 199] },
];

function nearestColorName(r: number, g: number, b: number): string {
  let best = COLOR_PALETTE[0]!;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const entry of COLOR_PALETTE) {
    const dr = r - entry.rgb[0];
    const dg = g - entry.rgb[1];
    const db = b - entry.rgb[2];
    const dist = dr * dr + dg * dg + db * db;
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best.name;
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0').toUpperCase())
      .join('')
  );
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function samplePngCentralColor(bytes: Uint8Array): { colorHex: string; colorName: string } | undefined {
  try {
    if (bytes.byteLength < 33) return undefined;
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < 8; i += 1) {
      if (bytes[i] !== pngSig[i]) return undefined;
    }

    let offset = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks: Uint8Array[] = [];
    let palette: Uint8Array | undefined;

    while (offset + 12 <= bytes.byteLength) {
      const length =
        ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0;
      const type = String.fromCharCode(
        bytes[offset + 4]!,
        bytes[offset + 5]!,
        bytes[offset + 6]!,
        bytes[offset + 7]!,
      );
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > bytes.byteLength) break;
      const chunkData = bytes.subarray(dataStart, dataEnd);

      if (type === 'IHDR' && chunkData.byteLength >= 13) {
        width = ((chunkData[0]! << 24) | (chunkData[1]! << 16) | (chunkData[2]! << 8) | chunkData[3]!) >>> 0;
        height = ((chunkData[4]! << 24) | (chunkData[5]! << 16) | (chunkData[6]! << 8) | chunkData[7]!) >>> 0;
        bitDepth = chunkData[8]!;
        colorType = chunkData[9]!;
        interlace = chunkData[12]!;
      } else if (type === 'PLTE') {
        palette = chunkData;
      } else if (type === 'IDAT') {
        idatChunks.push(chunkData);
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4;
    }

    if (width === 0 || height === 0 || bitDepth !== 8 || interlace !== 0 || idatChunks.length === 0) {
      return undefined;
    }
    if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS) {
      return undefined;
    }
    const channelsMap: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
    const bpp = channelsMap[colorType];
    if (!bpp) return undefined;

    const totalIdatLen = idatChunks.reduce((acc, c) => acc + c.byteLength, 0);
    if (totalIdatLen === 0 || totalIdatLen > MAX_PNG_IDAT_BYTES) {
      return undefined;
    }
    const idatCombined = new Uint8Array(totalIdatLen);
    let pos = 0;
    for (const chunk of idatChunks) {
      idatCombined.set(chunk, pos);
      pos += chunk.byteLength;
    }

    const stride = width * bpp;
    const expectedRawBytes = (stride + 1) * height;
    const raw = inflateSync(idatCombined, { maxOutputLength: expectedRawBytes });
    if (raw.byteLength < expectedRawBytes) return undefined;

    const recon = new Uint8Array(stride * height);
    for (let y = 0; y < height; y += 1) {
      const filterType = raw[y * (stride + 1)]!;
      const rowInStart = y * (stride + 1) + 1;
      const rowOutStart = y * stride;
      const prevOutStart = (y - 1) * stride;

      for (let x = 0; x < stride; x += 1) {
        const val = raw[rowInStart + x]!;
        const left = x >= bpp ? recon[rowOutStart + x - bpp]! : 0;
        const up = y > 0 ? recon[prevOutStart + x]! : 0;
        const upLeft = y > 0 && x >= bpp ? recon[prevOutStart + x - bpp]! : 0;
        let out = val;
        if (filterType === 1) out = (val + left) & 0xff;
        else if (filterType === 2) out = (val + up) & 0xff;
        else if (filterType === 3) out = (val + ((left + up) >> 1)) & 0xff;
        else if (filterType === 4) out = (val + paethPredictor(left, up, upLeft)) & 0xff;
        recon[rowOutStart + x] = out;
      }
    }

    const x0 = Math.floor(width * 0.25);
    const x1 = Math.max(x0 + 1, Math.ceil(width * 0.75));
    const y0 = Math.floor(height * 0.25);
    const y1 = Math.max(y0 + 1, Math.ceil(height * 0.75));
    const stepX = Math.max(1, Math.floor((x1 - x0) / 32));
    const stepY = Math.max(1, Math.floor((y1 - y0) / 32));

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (let y = y0; y < y1; y += stepY) {
      for (let x = x0; x < x1; x += stepX) {
        const idx = (y * width + x) * bpp;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 255;

        if (colorType === 0) {
          r = g = b = recon[idx]!;
        } else if (colorType === 4) {
          r = g = b = recon[idx]!;
          a = recon[idx + 1]!;
        } else if (colorType === 2) {
          r = recon[idx]!;
          g = recon[idx + 1]!;
          b = recon[idx + 2]!;
        } else if (colorType === 6) {
          r = recon[idx]!;
          g = recon[idx + 1]!;
          b = recon[idx + 2]!;
          a = recon[idx + 3]!;
        } else if (colorType === 3 && palette) {
          const pIdx = recon[idx]! * 3;
          if (pIdx + 2 < palette.byteLength) {
            r = palette[pIdx]!;
            g = palette[pIdx + 1]!;
            b = palette[pIdx + 2]!;
          }
        }

        if (a < 128) continue;
        sumR += r;
        sumG += g;
        sumB += b;
        count += 1;
      }
    }

    if (count === 0) return undefined;
    const avgR = sumR / count;
    const avgG = sumG / count;
    const avgB = sumB / count;
    return {
      colorHex: toHex(avgR, avgG, avgB),
      colorName: nearestColorName(avgR, avgG, avgB),
    };
  } catch {
    return undefined;
  }
}

const EN_COLOR_MAP: Array<{ pattern: RegExp; colorName: string; colorHex: string }> = [
  { pattern: /\b(ivory|cream|off-white)\b/i, colorName: '象牙白', colorHex: '#F6F4EE' },
  { pattern: /\b(white)\b/i, colorName: '奶白色', colorHex: '#F7F7F4' },
  { pattern: /\b(beige|khaki|tan|camel|oatmeal|sand)\b/i, colorName: '米杏卡其', colorHex: '#D8C7AE' },
  { pattern: /\b(brown|coffee|chocolate)\b/i, colorName: '焦糖棕', colorHex: '#8F5A38' },
  { pattern: /\b(light pink|blush|pastel pink|pink|rose)\b/i, colorName: '浅粉色', colorHex: '#EABEC3' },
  { pattern: /\b(burgundy|wine|maroon|red)\b/i, colorName: '酒红色', colorHex: '#8E3542' },
  { pattern: /\b(navy|dark blue)\b/i, colorName: '藏青色', colorHex: '#28344B' },
  { pattern: /\b(light blue|sky blue|denim|blue)\b/i, colorName: '牛仔蓝', colorHex: '#5A7CA8' },
  { pattern: /\b(olive|army green)\b/i, colorName: '橄榄绿', colorHex: '#5E6846' },
  { pattern: /\b(green|sage|mint)\b/i, colorName: '鼠尾草绿', colorHex: '#8CA08A' },
  { pattern: /\b(grey|gray|charcoal|silver)\b/i, colorName: '燕麦灰', colorHex: '#9E9C97' },
  { pattern: /\b(black)\b/i, colorName: '炭黑色', colorHex: '#26272B' },
  { pattern: /\b(yellow|gold|mustard)\b/i, colorName: '暖黄色', colorHex: '#E5C36E' },
  { pattern: /\b(purple|lavender|violet)\b/i, colorName: '香芋紫', colorHex: '#B39EC7' },
];

const EN_MATERIAL_MAP: Array<{ pattern: RegExp; material: string }> = [
  { pattern: /\b(corduroy)\b/i, material: '灯芯绒' },
  { pattern: /\b(denim|jeans)\b/i, material: '牛仔' },
  { pattern: /\b(knit|knitted|sweater|cardigan|ribbed)\b/i, material: '针织' },
  { pattern: /\b(silk|satin)\b/i, material: '真丝缎面' },
  { pattern: /\b(cashmere|wool|tweed)\b/i, material: '羊毛呢' },
  { pattern: /\b(linen)\b/i, material: '亚麻' },
  { pattern: /\b(cotton)\b/i, material: '纯棉' },
  { pattern: /\b(leather|suede)\b/i, material: '皮革' },
  { pattern: /\b(straw|woven)\b/i, material: '草编' },
  { pattern: /\b(lace|chiffon)\b/i, material: '蕾丝雪纺' },
];

type GarmentRule = {
  pattern: RegExp;
  category: string;
  zhLabel: string;
  defaultSeason: WardrobeSeason;
};

const GARMENT_RULES: GarmentRule[] = [
  { pattern: /\b(trench coat|overcoat|coat|jacket|blazer|parka|puffer|windbreaker)\b/i, category: '外套', zhLabel: '外套', defaultSeason: '春秋' },
  { pattern: /\b(cardigan)\b/i, category: '外套', zhLabel: '针织开衫', defaultSeason: '春秋' },
  { pattern: /\b(dress|one-piece|gown|sundress)\b/i, category: '连衣裙', zhLabel: '连衣裙', defaultSeason: '春秋' },
  { pattern: /\b(sweater|pullover)\b/i, category: '上衣', zhLabel: '针织毛衣', defaultSeason: '冬季' },
  { pattern: /\b(hoodie|sweatshirt)\b/i, category: '上衣', zhLabel: '卫衣', defaultSeason: '春秋' },
  { pattern: /\b(blouse|shirt|t-shirt|tee|top|polo)\b/i, category: '上衣', zhLabel: '上衣', defaultSeason: '四季' },
  { pattern: /\b(camisole|tank top|vest|inner)\b/i, category: '内搭', zhLabel: '内搭背心', defaultSeason: '四季' },
  { pattern: /\b(mini skirt|skirt|pleated skirt)\b/i, category: '下装', zhLabel: '半身裙', defaultSeason: '春秋' },
  { pattern: /\b(jeans|trousers|pants|slacks|shorts|leggings)\b/i, category: '下装', zhLabel: '长裤', defaultSeason: '四季' },
  { pattern: /\b(knee-high socks|thighhighs|socks|stockings)\b/i, category: '袜饰', zhLabel: '中筒袜', defaultSeason: '四季' },
  { pattern: /\b(sneakers|boots|heels|loafers|sandals|shoes)\b/i, category: '鞋履', zhLabel: '鞋履', defaultSeason: '四季' },
  { pattern: /\b(handbag|tote|bag|backpack|purse|basket)\b/i, category: '包袋', zhLabel: '手袋', defaultSeason: '四季' },
  { pattern: /\b(straw hat|hat|cap|beret|beanie)\b/i, category: '帽子', zhLabel: '帽饰', defaultSeason: '夏季' },
  { pattern: /\b(scarf|belt|glasses|sunglasses|necklace|earrings|ribbon)\b/i, category: '配饰', zhLabel: '配饰', defaultSeason: '四季' },
];

function extractColorFromPhrase(phrase: string, fallback: { colorHex: string; colorName: string }): { colorHex: string; colorName: string } {
  for (const rule of EN_COLOR_MAP) {
    if (rule.pattern.test(phrase)) {
      return { colorName: rule.colorName, colorHex: rule.colorHex };
    }
  }
  return fallback;
}

function extractMaterialFromPhrase(phrase: string): string {
  for (const rule of EN_MATERIAL_MAP) {
    if (rule.pattern.test(phrase)) {
      return rule.material;
    }
  }
  return '';
}

const SUBCATEGORY_ZH_MAP: Record<string, string> = {
  outerwear: '外套',
  coat: '外套',
  jacket: '外套',
  blazer: '外套',
  trench: '外套',
  cardigan: '外套',
  upper: '上衣',
  top: '上衣',
  shirt: '上衣',
  blouse: '上衣',
  sweater: '上衣',
  hoodie: '上衣',
  inner: '内搭',
  underwear: '内衣',
  lower: '下装',
  bottom: '下装',
  pants: '下装',
  trousers: '下装',
  jeans: '下装',
  skirt: '下装',
  shorts: '下装',
  onepiece: '连衣裙',
  dress: '连衣裙',
  socks: '袜饰',
  shoes: '鞋履',
  bag: '包袋',
  hat: '帽子',
  accessory: '配饰',
  other: '其他',
  // Chinese sub-categories
  风衣: '外套',
  大衣: '外套',
  夹克: '外套',
  羽绒服: '外套',
  西装外套: '外套',
  西装: '外套',
  开衫: '外套',
  棉服: '外套',
  冲锋衣: '外套',
  皮衣: '外套',
  棒球服: '外套',
  牛仔外套: '外套',
  衬衫: '上衣',
  衬衣: '上衣',
  毛衣: '上衣',
  针织衫: '上衣',
  卫衣: '上衣',
  't恤': '上衣',
  t恤衫: '上衣',
  短袖: '上衣',
  长袖: '上衣',
  polo衫: '上衣',
  雪纺衫: '上衣',
  上装: '上衣',
  罩衫: '上衣',
  打底衫: '内搭',
  背心: '内搭',
  吊带: '内搭',
  吊带衫: '内搭',
  秋衣: '内搭',
  文胸: '内衣',
  内裤: '内衣',
  睡衣: '内衣',
  家居服: '内衣',
  半身裙: '下装',
  长裤: '下装',
  短裤: '下装',
  牛仔裤: '下装',
  阔腿裤: '下装',
  西裤: '下装',
  休闲裤: '下装',
  百褶裙: '下装',
  短裙: '下装',
  运动裤: '下装',
  打底裤: '下装',
  下衣: '下装',
  裙子: '连衣裙',
  长裙: '连衣裙',
  礼服: '连衣裙',
  背带裙: '连衣裙',
  吊带裙: '连衣裙',
  连体裤: '连衣裙',
  袜子: '袜饰',
  短袜: '袜饰',
  长袜: '袜饰',
  连裤袜: '袜饰',
  丝袜: '袜饰',
  靴子: '鞋履',
  短靴: '鞋履',
  长靴: '鞋履',
  运动鞋: '鞋履',
  休闲鞋: '鞋履',
  高跟鞋: '鞋履',
  平底鞋: '鞋履',
  乐福鞋: '鞋履',
  凉鞋: '鞋履',
  拖鞋: '鞋履',
  帆布鞋: '鞋履',
  皮鞋: '鞋履',
  鞋子: '鞋履',
  手提包: '包袋',
  背包: '包袋',
  单肩包: '包袋',
  斜挎包: '包袋',
  托特包: '包袋',
  双肩包: '包袋',
  帆布包: '包袋',
  钱包: '包袋',
  包包: '包袋',
  草帽: '帽子',
  鸭舌帽: '帽子',
  棒球帽: '帽子',
  贝雷帽: '帽子',
  渔夫帽: '帽子',
  毛线帽: '帽子',
  围巾: '配饰',
  丝巾: '配饰',
  腰带: '配饰',
  皮带: '配饰',
  眼镜: '配饰',
  墨镜: '配饰',
  太阳镜: '配饰',
  项链: '配饰',
  耳环: '配饰',
  手链: '配饰',
  发饰: '配饰',
  领带: '配饰',
};

const BUILTIN_ZH_CATEGORIES = new Set([
  '外套',
  '上衣',
  '内搭',
  '内衣',
  '下装',
  '连衣裙',
  '袜饰',
  '鞋履',
  '包袋',
  '帽子',
  '配饰',
  '其他',
]);

export function normalizeCategoryName(raw: string, acceptedCategories?: Set<string>): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  let candidate: string;
  if (SUBCATEGORY_ZH_MAP[lower]) {
    candidate = SUBCATEGORY_ZH_MAP[lower]!;
  } else if (SUBCATEGORY_ZH_MAP[trimmed]) {
    candidate = SUBCATEGORY_ZH_MAP[trimmed]!;
  } else if (acceptedCategories?.has(trimmed) || BUILTIN_ZH_CATEGORIES.has(trimmed)) {
    candidate = trimmed;
  } else if (/连衣裙|礼服|背带裙|吊带裙|连体裤/.test(trimmed)) {
    candidate = '连衣裙';
  } else if (/外套|风衣|大衣|夹克|羽绒|西装|开衫|棉服|冲锋衣|皮衣/.test(trimmed)) {
    candidate = '外套';
  } else if (/打底|背心|吊带|内搭/.test(trimmed)) {
    candidate = '内搭';
  } else if (/半身裙|长裤|短裤|牛仔裤|阔腿裤|西裤|休闲裤|裤|裙/.test(trimmed)) {
    candidate = '下装';
  } else if (/衬衫|毛衣|针织|卫衣|t恤|短袖|长袖|上衣|衫/i.test(trimmed)) {
    candidate = '上衣';
  } else if (/鞋|靴/.test(trimmed)) {
    candidate = '鞋履';
  } else if (/包/.test(trimmed)) {
    candidate = '包袋';
  } else if (/帽/.test(trimmed)) {
    candidate = '帽子';
  } else if (/袜/.test(trimmed)) {
    candidate = '袜饰';
  } else if (/围巾|丝巾|腰带|皮带|眼镜|墨镜|项链|耳环|饰/.test(trimmed)) {
    candidate = '配饰';
  } else {
    candidate = trimmed || '其他';
  }

  if (acceptedCategories) {
    return acceptedCategories.has(candidate) ? candidate : '其他';
  }
  return BUILTIN_ZH_CATEGORIES.has(candidate) ? candidate : '其他';
}

function normalizeSeason(raw: unknown): WardrobeSeason {
  if (typeof raw === 'string' && VALID_SEASONS.has(raw.trim() as WardrobeSeason)) {
    return raw.trim() as WardrobeSeason;
  }
  return '四季';
}

export function parseFlorence2Caption(
  captionText: string,
  fallbackColor: { colorHex: string; colorName: string },
): Array<{
  name: string;
  category: string;
  season: WardrobeSeason;
  colorHex: string;
  colorName: string;
  size?: string;
  material: string;
  tags: string[];
  attributes?: GarmentAttributes;
  confidence: number;
}> {
  const sections = captionText
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const structuredSection = sections.find((s) => /\b(clothing|pants|shoes|accessory):/i.test(s)) ?? '';
  const tagsSection = sections.length >= 2 ? sections[1]! : '';
  const proseSection = sections[0] ?? captionText;

  const candidatePhrases: string[] = [];

  if (structuredSection) {
    const kvRegex = /\b(clothing|pants|shoes|accessory|outerwear)\s*:\s*([^,\n]+(?:,\s*(?!(?:camera_angle|art_style|location|background|text|distance_to_camera|clothing|image_composition|pants|accessory|shoes|action|facing_direction|eye_direction|facial_expression|ear|eye_color|gender|hair_color|hair_style|race|body)\s*:)[^,\n]+)*)/gi;
    let match: RegExpExecArray | null;
    while ((match = kvRegex.exec(structuredSection)) !== null) {
      const value = match[2]!.trim();
      if (value && value.toUpperCase() !== 'NA') {
        for (const sub of value.split(',')) {
          const clean = sub.trim();
          if (clean && clean.toUpperCase() !== 'NA') {
            candidatePhrases.push(clean);
          }
        }
      }
    }
  }

  for (const tag of tagsSection.split(',')) {
    const clean = tag.trim();
    if (clean) candidatePhrases.push(clean);
  }
  if (candidatePhrases.length === 0) {
    candidatePhrases.push(proseSection);
  }

  const results: Array<{
    name: string;
    category: string;
    season: WardrobeSeason;
    colorHex: string;
    colorName: string;
    material: string;
    tags: string[];
    attributes: GarmentAttributes;
    confidence: number;
  }> = [];

  const seenKey = new Set<string>();

  for (const phrase of candidatePhrases) {
    for (const rule of GARMENT_RULES) {
      if (!rule.pattern.test(phrase)) continue;

      const color = extractColorFromPhrase(phrase, fallbackColor);
      const material = extractMaterialFromPhrase(phrase);
      let zhLabel = rule.zhLabel;
      if (/\bshorts\b/i.test(phrase)) zhLabel = '短裤';
      else if (/\bsneakers\b/i.test(phrase)) zhLabel = '运动鞋';
      else if (/\bboots\b/i.test(phrase)) zhLabel = '短靴';
      else if (/\bheels\b/i.test(phrase)) zhLabel = '高跟鞋';
      else if (/\bhat\b/i.test(phrase) && /\bstraw\b/i.test(phrase)) zhLabel = '草帽';
      else if (/\btrench coat\b/i.test(phrase)) zhLabel = '风衣';
      else if (/\bblazer\b/i.test(phrase)) zhLabel = '西装外套';
      else if (/\bskirt\b/i.test(phrase)) zhLabel = '半身裙';

      let season = rule.defaultSeason;
      if (/\b(shorts|sandals|straw|sleeveless|sundress)\b/i.test(phrase)) season = '夏季';
      else if (/\b(overcoat|parka|puffer|wool|cashmere)\b/i.test(phrase)) season = '冬季';

      const dedupKey = `${rule.category}:${zhLabel}`;
      if (seenKey.has(dedupKey)) continue;
      seenKey.add(dedupKey);

      const cleanColorPrefix = color.colorName.replace(/色$/, '');
      const name = `${cleanColorPrefix}${material && !zhLabel.includes(material) ? material : ''}${zhLabel}`;
      const tags = Array.from(
        new Set(
          [
            rule.category,
            color.colorName,
            ...(material ? [material] : []),
            'Florence2',
          ].filter(Boolean),
        ),
      );

      const attributes = extractGarmentAttributes({
        name,
        category: rule.category,
        season,
        material,
        colorName: color.colorName,
        tags,
        enCaption: phrase,
      });

      results.push({
        name,
        category: rule.category,
        season,
        colorHex: color.colorHex,
        colorName: color.colorName,
        material,
        tags,
        attributes,
        confidence: structuredSection ? 86 : 80,
      });
    }
  }

  return results;
}

export class SmartImportService {
  private readonly assets: AssetsRepository;
  private readonly categories: CategoryRepository;
  private readonly settings: SettingsService;
  private readonly wardrobe: WardrobeService;
  private readonly fetchImpl: SmartImportFetch;
  private readonly pollIntervalMs: number;
  private readonly perImageTimeoutMs: number;
  private readonly batchTimeoutMs: number;
  private readonly standardizeTimeoutMs: number;
  private readonly contentBase: string;
  private readonly activeSessionLoops = new Set<string>();
  private readonly itemJobs = new Map<string, ItemStandardizeJobView>();

  public constructor(private readonly options: SmartImportServiceOptions) {
    this.assets = new AssetsRepository(options.database);
    this.categories = new CategoryRepository(options.database);
    this.settings = new SettingsService(options.database, options.fetchImpl);
    this.wardrobe = new WardrobeService(options.database, options.contentBase ?? '/api/assets');
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.pollIntervalMs = options.pollIntervalMs ?? 350;
    this.perImageTimeoutMs = options.perImageTimeoutMs ?? PER_IMAGE_COMFY_TIMEOUT_MS;
    this.batchTimeoutMs = options.batchTimeoutMs ?? BATCH_COMFY_TIMEOUT_MS;
    this.standardizeTimeoutMs = options.standardizeTimeoutMs ?? 240_000;
    this.contentBase = options.contentBase ?? '/api/assets';
  }

  public async analyze(input: unknown): Promise<SmartImportAnalyzeResponse> {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (key !== 'assetIds') fail(`unknown field: ${key}`);
    }
    if (!Array.isArray(input.assetIds) || input.assetIds.length === 0 || input.assetIds.length > 20) {
      fail('assetIds must contain 1-20 asset IDs');
    }
    const assetIds: string[] = [];
    for (const rawId of input.assetIds) {
      if (typeof rawId !== 'string' || rawId.trim() === '') {
        fail('assetIds must contain non-empty strings');
      }
      assetIds.push(rawId.trim());
    }

    const assetRecords: AssetRecord[] = [];
    for (const assetId of assetIds) {
      const record = this.assets.findById(assetId);
      if (!record) {
        throw new SmartImportServiceError('ASSET_NOT_FOUND', `Asset ${assetId} was not found`);
      }
      assetRecords.push(record);
    }

    const activeItems = this.wardrobe.list({ includeArchived: false });
    const activeBySha256 = new Map<string, string>();
    for (const item of activeItems) {
      const asset = this.assets.findById(item.currentVersion.assetId);
      if (asset) activeBySha256.set(asset.sha256, item.id);
      if (item.currentVersion.cutoutAssetId) {
        const cutout = this.assets.findById(item.currentVersion.cutoutAssetId);
        if (cutout) activeBySha256.set(cutout.sha256, item.id);
      }
    }

    const acceptedCategories = this.categories.listAcceptedValues();
    const allDrafts: SmartImportDraft[] = [];
    let usedVlm = false;
    let usedFlorence2 = false;
    const batchDeadline = Date.now() + this.batchTimeoutMs;
    let comfyCircuitOpen = false;

    for (const asset of assetRecords) {
      const assetBytes = await this.readAssetBytes(asset);
      const comfyClient = this.options.getComfyClient();

      // Step 1: Background removal via ComfyUI InspyrenetRembg (optional)
      let cutoutAssetId: string | null = null;
      let cutoutBytes: Uint8Array | undefined;
      let uploadedInputName: string | undefined;

      if (comfyClient && !comfyCircuitOpen && Date.now() < batchDeadline) {
        const rembgTimeout = Math.min(this.perImageTimeoutMs, Math.max(100, batchDeadline - Date.now()));
        const rembgAttempt = await this.tryRunRembg(comfyClient, asset, assetBytes, rembgTimeout);
        if (rembgAttempt.circuitTripped) {
          comfyCircuitOpen = true;
        } else if (rembgAttempt.result) {
          cutoutAssetId = rembgAttempt.result.cutoutAssetId;
          cutoutBytes = rembgAttempt.result.cutoutBytes;
          uploadedInputName = rembgAttempt.result.uploadedInputName;
        }
      }

      const sampledColor =
        (cutoutBytes ? samplePngCentralColor(cutoutBytes) : undefined) ??
        samplePngCentralColor(assetBytes) ??
        { colorHex: '#DDD5C7', colorName: '自然中性' };

      const displayAssetId = cutoutAssetId ?? asset.id;
      const imageUrl = `${this.contentBase}/${encodeURIComponent(displayAssetId)}/content`;

      // Step 2: 3-tier recognition (VLM -> Florence2 -> Fallback)
      let recognizedItems: Array<{
        name: string;
        category: string;
        season: WardrobeSeason;
        colorHex: string;
        colorName: string;
        material: string;
        tags: string[];
        attributes?: GarmentAttributes;
        confidence: number;
      }> = [];

      const vlmConfig = this.settings.getRawVlmConfig();
      const vlmModel = this.settings.getRawVlmModel();
      if (vlmConfig.endpoint) {
        const vlmItems = await this.tryRunVlm(
          vlmConfig.endpoint,
          vlmConfig.apiKey,
          vlmModel,
          asset,
          assetBytes,
          sampledColor,
          acceptedCategories,
        );
        if (vlmItems && vlmItems.length > 0) {
          recognizedItems = vlmItems;
          usedVlm = true;
        }
      }

      if (recognizedItems.length === 0 && comfyClient && !comfyCircuitOpen && Date.now() < batchDeadline) {
        const fl2Timeout = Math.min(this.perImageTimeoutMs, Math.max(100, batchDeadline - Date.now()));
        const fl2Attempt = await this.tryRunFlorence2(
          comfyClient,
          asset,
          assetBytes,
          uploadedInputName,
          sampledColor,
          fl2Timeout,
        );
        if (fl2Attempt.circuitTripped) {
          comfyCircuitOpen = true;
        } else if (fl2Attempt.items && fl2Attempt.items.length > 0) {
          recognizedItems = fl2Attempt.items;
          usedFlorence2 = true;
        }
      }

      if (recognizedItems.length === 0) {
        const fallbackName = `${sampledColor.colorName.replace(/色$/, '')}衣物单品`;
        const fallbackTags = ['待确认', '本地录入'];
        recognizedItems = [
          {
            name: fallbackName,
            category: '上衣',
            season: '四季',
            colorHex: sampledColor.colorHex,
            colorName: sampledColor.colorName,
            material: '',
            tags: fallbackTags,
            attributes: extractGarmentAttributes({
              name: fallbackName,
              category: '上衣',
              season: '四季',
              colorName: sampledColor.colorName,
              tags: fallbackTags,
            }),
            confidence: 70,
          },
        ];
      }

      const shaMatchItemId = activeBySha256.get(asset.sha256);

      for (const item of recognizedItems) {
        const nameCatMatch = activeItems.find(
          (existing) =>
            normalizeCategoryName(existing.currentVersion.category ?? '', acceptedCategories) === item.category &&
            existing.currentVersion.name?.trim().toLowerCase() === item.name.trim().toLowerCase(),
        );
        const duplicateItemId = shaMatchItemId ?? nameCatMatch?.id;
        allDrafts.push({
          id: randomUUID(),
          assetId: asset.id,
          cutoutAssetId,
          standardizedAssetId: null,
          standardizedImageUrl: null,
          standardizeStatus: 'idle',
          standardizeError: null,
          imageUrl,
          name: item.name,
          category: item.category,
          season: item.season,
          colorHex: item.colorHex,
          colorName: item.colorName,
          material: item.material,
          tags: item.tags,
          ...(item.attributes ? { attributes: item.attributes } : {}),
          confidence: item.confidence,
          duplicate: Boolean(duplicateItemId),
          ...(duplicateItemId ? { duplicateItemId } : {}),
        });
      }
    }

    const mode: SmartImportAnalyzeMode = usedVlm ? 'vlm' : usedFlorence2 ? 'florence2' : 'fallback';
    const sessionId = randomUUID();
    this.options.database
      .prepare('INSERT INTO import_sessions (id, status, drafts_json, created_at) VALUES (?, ?, ?, ?)')
      .run(sessionId, 'analyzed', JSON.stringify(allDrafts), utcNow());

    return {
      sessionId,
      mode,
      drafts: allDrafts,
    };
  }

  public commit(input: unknown): { items: WardrobeItemView[] } {
    if (!isRecord(input)) fail('request body must be an object');
    for (const key of Object.keys(input)) {
      if (key !== 'sessionId' && key !== 'items') fail(`unknown field: ${key}`);
    }

    let sessionId: string | undefined;
    if (input.sessionId !== undefined && input.sessionId !== null) {
      if (typeof input.sessionId !== 'string' || input.sessionId.trim() === '') {
        fail('sessionId must be a non-empty string');
      }
      sessionId = input.sessionId.trim();
      const sessionExists = this.options.database
        .prepare('SELECT id FROM import_sessions WHERE id = ?')
        .get(sessionId);
      if (!sessionExists) {
        throw new SmartImportServiceError('SESSION_NOT_FOUND', 'Import session was not found');
      }
    }

    if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 50) {
      fail('items must contain 1-50 wardrobe items');
    }

    const acceptedCategories = this.categories.listAcceptedValues();
    const createdItems = this.options.database.transaction(() => {
      const results: WardrobeItemView[] = [];
      for (const rawItem of input.items as unknown[]) {
        if (!isRecord(rawItem)) fail('each item must be an object');
        const normalizedCategory =
          typeof rawItem.category === 'string' && rawItem.category.trim() !== ''
            ? normalizeCategoryName(rawItem.category, acceptedCategories)
            : rawItem.category;
        const payload: Record<string, unknown> = {
          name: rawItem.name,
          category: normalizedCategory,
          season: rawItem.season ?? '四季',
          assetId: rawItem.assetId,
          status: 'confirmed',
        };
        if (rawItem.cutoutAssetId !== undefined && rawItem.cutoutAssetId !== null) {
          payload.cutoutAssetId = rawItem.cutoutAssetId;
        }
        if (rawItem.standardizedAssetId !== undefined && rawItem.standardizedAssetId !== null) {
          payload.standardizedAssetId = rawItem.standardizedAssetId;
        }
        if (rawItem.colorHex !== undefined) payload.colorHex = rawItem.colorHex;
        if (rawItem.colorName !== undefined) payload.colorName = rawItem.colorName;
        if (rawItem.size !== undefined) payload.size = rawItem.size;
        if (rawItem.material !== undefined) payload.material = rawItem.material;
        if (rawItem.tags !== undefined) payload.tags = rawItem.tags;
        if (rawItem.attributes !== undefined) {
          payload.attributes =
            normalizeGarmentAttributes(rawItem.attributes, {
              name: typeof rawItem.name === 'string' ? rawItem.name : undefined,
              category: typeof normalizedCategory === 'string' ? normalizedCategory : '上衣',
              season: typeof rawItem.season === 'string' ? rawItem.season : '四季',
              colorName: typeof rawItem.colorName === 'string' ? rawItem.colorName : undefined,
              material: typeof rawItem.material === 'string' ? rawItem.material : undefined,
            }) ?? rawItem.attributes;
        }

        results.push(this.wardrobe.create(payload));
      }

      if (sessionId) {
        this.options.database
          .prepare("UPDATE import_sessions SET status = 'committed' WHERE id = ?")
          .run(sessionId);
      }

      return results;
    })();

    return { items: createdItems };
  }

  public getSession(sessionId: string): SmartImportSessionView {
    const cleanId = sessionId.trim();
    if (!cleanId) fail('sessionId must be a non-empty string');
    const row = this.options.database
      .prepare('SELECT id, status, drafts_json FROM import_sessions WHERE id = ?')
      .get(cleanId) as { id: string; status: string; drafts_json: string } | undefined;
    if (!row) {
      throw new SmartImportServiceError('SESSION_NOT_FOUND', 'Import session was not found');
    }
    const drafts = JSON.parse(row.drafts_json) as SmartImportDraft[];
    return this.buildSessionView(row.id, row.status, drafts);
  }

  public startSessionStandardize(sessionId: string, input: unknown = {}): SmartImportSessionView {
    const comfyClient = this.options.getComfyClient();
    if (!comfyClient) {
      throw new SmartImportServiceError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
    }

    if (input !== undefined && input !== null && !isRecord(input)) {
      fail('request body must be an object');
    }
    let draftIdsFilter: Set<string> | undefined;
    if (isRecord(input) && input.draftIds !== undefined) {
      if (!Array.isArray(input.draftIds) || input.draftIds.some((id) => typeof id !== 'string' || !id.trim())) {
        fail('draftIds must be an array of non-empty strings');
      }
      draftIdsFilter = new Set(input.draftIds.map((id) => id.trim()));
    }

    type DraftOverride = {
      id: string;
      name?: string;
      category?: string;
      colorName?: string;
      material?: string;
      size?: string;
      attributes?: GarmentAttributes;
    };
    const overridesById = new Map<string, DraftOverride>();
    if (isRecord(input) && input.draftOverrides !== undefined) {
      if (!Array.isArray(input.draftOverrides)) {
        fail('draftOverrides must be an array');
      }
      for (const entry of input.draftOverrides) {
        if (!isRecord(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
          fail('each draftOverride must have a non-empty string id');
        }
        const readOptional = (val: unknown, field: string): string | undefined => {
          if (val === undefined || val === null) return undefined;
          if (typeof val !== 'string') fail(`draftOverrides.${field} must be a string`);
          const trimmed = val.trim();
          if (trimmed.length > 120) fail(`draftOverrides.${field} must be <= 120 characters`);
          return trimmed || undefined;
        };
        const cleanId = entry.id.trim();
        overridesById.set(cleanId, {
          id: cleanId,
          name: readOptional(entry.name, 'name'),
          category: readOptional(entry.category, 'category'),
          colorName: readOptional(entry.colorName, 'colorName'),
          material: readOptional(entry.material, 'material'),
          size: readOptional(entry.size, 'size'),
          ...(isRecord(entry.attributes) ? { attributes: normalizeGarmentAttributes(entry.attributes) } : {}),
        });
      }
    }

    const acceptedCategories = this.categories.listAcceptedValues();
    const current = this.getSession(sessionId);
    const updatedDrafts = current.drafts.map((draft) => {
      const ov = overridesById.get(draft.id);
      const mergedName = ov?.name ?? draft.name;
      const mergedCategory = ov?.category !== undefined
        ? normalizeCategoryName(ov.category, acceptedCategories)
        : draft.category;
      const mergedColorName = ov?.colorName ?? draft.colorName;
      const mergedMaterial = ov?.material ?? draft.material;
      const patchedDraft: SmartImportDraft = ov
        ? {
            ...draft,
            name: mergedName,
            category: mergedCategory,
            colorName: mergedColorName,
            material: mergedMaterial,
            ...(ov.size !== undefined ? { size: ov.size } : {}),
            attributes: normalizeGarmentAttributes(
              {
                ...(draft.attributes ?? {}),
                ...(ov.attributes ?? {}),
                zhPrompt: ov.attributes?.zhPrompt,
              },
              {
                name: mergedName,
                category: mergedCategory,
                season: draft.season,
                colorName: mergedColorName,
                material: mergedMaterial,
              },
            ),
          }
        : draft;
      const targeted = draftIdsFilter ? draftIdsFilter.has(patchedDraft.id) : patchedDraft.standardizeStatus !== 'done';
      if (!targeted) return patchedDraft;
      if (patchedDraft.standardizeStatus === 'processing') return patchedDraft;
      return {
        ...patchedDraft,
        standardizeStatus: 'queued' as const,
        standardizeError: null,
      };
    });

    this.saveSessionDrafts(current.sessionId, updatedDrafts);

    if (!this.activeSessionLoops.has(current.sessionId)) {
      this.activeSessionLoops.add(current.sessionId);
      void this.runSessionStandardizeLoop(current.sessionId).finally(() => {
        this.activeSessionLoops.delete(current.sessionId);
      });
    }

    return this.getSession(current.sessionId);
  }

  public startItemStandardize(itemId: string): ItemStandardizeJobView {
    const comfyClient = this.options.getComfyClient();
    if (!comfyClient) {
      throw new SmartImportServiceError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
    }
    const item = this.wardrobe.find(itemId);
    if (!item) {
      throw new SmartImportServiceError('ITEM_NOT_FOUND', 'Wardrobe item was not found');
    }
    const asset = this.assets.findById(item.currentVersion.assetId);
    if (!asset) {
      throw new SmartImportServiceError('ASSET_NOT_FOUND', 'Referenced wardrobe asset was not found');
    }

    const jobId = randomUUID();
    const job: ItemStandardizeJobView = {
      jobId,
      itemId: item.id,
      status: 'queued',
      standardizedAssetId: item.currentVersion.standardizedAssetId ?? null,
      standardizedImageUrl: item.currentVersion.standardizedContentUrl ?? null,
      cutoutAssetId: item.currentVersion.cutoutAssetId ?? null,
      cutoutImageUrl: item.currentVersion.cutoutContentUrl ?? null,
    };
    this.itemJobs.set(jobId, job);

    void this.runItemStandardizeJob(jobId, item, asset);
    return { ...job };
  }

  public getStandardizeJob(jobId: string): ItemStandardizeJobView {
    const cleanId = jobId.trim();
    if (!cleanId) fail('jobId must be a non-empty string');
    const job = this.itemJobs.get(cleanId);
    if (!job) {
      throw new SmartImportServiceError('JOB_NOT_FOUND', 'Standardize job was not found');
    }
    return { ...job };
  }

  private buildSessionView(sessionId: string, status: string, drafts: SmartImportDraft[]): SmartImportSessionView {
    const targets = drafts.filter((d) => d.standardizeStatus && d.standardizeStatus !== 'idle');
    const completed = targets.filter((d) => d.standardizeStatus === 'done').length;
    const failed = targets.filter((d) => d.standardizeStatus === 'failed').length;
    const running = targets.filter((d) => d.standardizeStatus === 'queued' || d.standardizeStatus === 'processing').length;
    return {
      sessionId,
      status,
      drafts,
      progress: {
        total: targets.length,
        completed,
        failed,
        running,
      },
    };
  }

  private saveSessionDrafts(sessionId: string, drafts: SmartImportDraft[]): void {
    this.options.database
      .prepare('UPDATE import_sessions SET drafts_json = ? WHERE id = ?')
      .run(JSON.stringify(drafts), sessionId);
  }

  private async runSessionStandardizeLoop(sessionId: string): Promise<void> {
    while (true) {
      const session = this.getSession(sessionId);
      const nextDraft = session.drafts.find((d) => d.standardizeStatus === 'queued');
      if (!nextDraft) break;

      const processingDrafts = session.drafts.map((d) =>
        d.id === nextDraft.id ? { ...d, standardizeStatus: 'processing' as const, standardizeError: null } : d,
      );
      this.saveSessionDrafts(sessionId, processingDrafts);

      try {
        const comfyClient = this.options.getComfyClient();
        if (!comfyClient) {
          throw new SmartImportServiceError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
        }
        const asset = this.assets.findById(nextDraft.assetId);
        if (!asset) {
          throw new SmartImportServiceError('ASSET_NOT_FOUND', `Asset ${nextDraft.assetId} was not found`);
        }
        const assetBytes = await this.readAssetBytes(asset);
        const res = await standardizeSingleGarment({
          comfyClient,
          comfyQueue: this.options.comfyQueue,
          contentStore: this.options.contentStore,
          assets: this.assets,
          asset,
          assetBytes,
          spec: {
            name: nextDraft.name,
            category: nextDraft.category,
            colorName: nextDraft.colorName,
            material: nextDraft.material,
            attributes: nextDraft.attributes,
          },
          pollIntervalMs: this.pollIntervalMs,
          timeoutMs: this.standardizeTimeoutMs,
        });
        const color = samplePngCentralColor(res.cutoutBytes);

        const latest = this.getSession(sessionId);
        const doneDrafts = latest.drafts.map((d) =>
          d.id === nextDraft.id
            ? {
                ...d,
                standardizedAssetId: res.standardizedAssetId,
                standardizedImageUrl: `${this.contentBase}/${encodeURIComponent(res.standardizedAssetId)}/content`,
                cutoutAssetId: res.cutoutAssetId,
                imageUrl: `${this.contentBase}/${encodeURIComponent(res.cutoutAssetId)}/content`,
                ...(color ? { colorHex: color.colorHex, colorName: color.colorName } : {}),
                standardizeStatus: 'done' as const,
                standardizeError: null,
              }
            : d,
        );
        this.saveSessionDrafts(sessionId, doneDrafts);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Standardize failed';
        const latest = this.getSession(sessionId);
        const failedDrafts = latest.drafts.map((d) =>
          d.id === nextDraft.id
            ? {
                ...d,
                standardizeStatus: 'failed' as const,
                standardizeError: message,
              }
            : d,
        );
        this.saveSessionDrafts(sessionId, failedDrafts);
      }
    }
  }

  private async runItemStandardizeJob(jobId: string, item: WardrobeItemView, asset: AssetRecord): Promise<void> {
    const job = this.itemJobs.get(jobId);
    if (!job) return;
    job.status = 'processing';
    try {
      const comfyClient = this.options.getComfyClient();
      if (!comfyClient) {
        throw new SmartImportServiceError('CONFIGURATION_REQUIRED', 'ComfyUI endpoint is not configured');
      }
      const assetBytes = await this.readAssetBytes(asset);
      const res = await standardizeSingleGarment({
        comfyClient,
        comfyQueue: this.options.comfyQueue,
        contentStore: this.options.contentStore,
        assets: this.assets,
        asset,
        assetBytes,
        spec: {
          name: item.currentVersion.name ?? '衣物单品',
          category: item.currentVersion.category ?? '上衣',
          colorName: item.colorName,
          material: item.material,
          attributes: normalizeGarmentAttributes(item.currentVersion.attributes),
        },
        pollIntervalMs: this.pollIntervalMs,
        timeoutMs: this.standardizeTimeoutMs,
      });
      const color = samplePngCentralColor(res.cutoutBytes);
      const updated = this.wardrobe.update(item.id, {
        standardizedAssetId: res.standardizedAssetId,
        cutoutAssetId: res.cutoutAssetId,
        ...(color ? { colorHex: color.colorHex, colorName: color.colorName } : {}),
      });
      job.status = 'done';
      job.standardizedAssetId = res.standardizedAssetId;
      job.standardizedImageUrl = `${this.contentBase}/${encodeURIComponent(res.standardizedAssetId)}/content`;
      job.cutoutAssetId = res.cutoutAssetId;
      job.cutoutImageUrl = `${this.contentBase}/${encodeURIComponent(res.cutoutAssetId)}/content`;
      job.item = updated;
    } catch (error) {
      job.status = 'failed';
      job.error = error instanceof Error ? error.message : 'Standardize failed';
    }
  }

  private async readAssetBytes(asset: AssetRecord): Promise<Buffer> {
    const filePath = await this.options.contentStore.resolve(asset.storageKey);
    return await readFile(filePath);
  }

  private async tryRunRembg(
    comfyClient: ComfyClient,
    asset: AssetRecord,
    bytes: Buffer,
    timeoutBudgetMs: number,
  ): Promise<{
    result?: { cutoutAssetId: string; cutoutBytes: Uint8Array; uploadedInputName: string };
    circuitTripped: boolean;
  }> {
    const deadline = Date.now() + timeoutBudgetMs;
    try {
      const result = await this.options.comfyQueue.runExclusive(async () => {
        if (Date.now() >= deadline) {
          throw new ComfyUnavailableError();
        }
        const filename = `import_${asset.id.slice(0, 12)}.${asset.extension}`;
        const upload = await comfyClient.uploadImage(bytes, filename, {
          timeoutMs: this.remainingTimeout(deadline),
        });

        const workflow = loadWorkflowJson('atelier_rembg_inspyrenet.api.json', FALLBACK_REMBG_WORKFLOW);
        if (isRecord(workflow['1']) && isRecord(workflow['1'].inputs)) {
          workflow['1'].inputs.image = upload.name;
        }

        const submitted = await comfyClient.submitPrompt(workflow, `atelier-rembg-${randomUUID().slice(0, 8)}`, {
          timeoutMs: this.remainingTimeout(deadline),
        });

        const entry = await this.pollComfyHistory(comfyClient, submitted.promptId, deadline);
        if (!entry || entry.status?.status_str === 'error') {
          return undefined;
        }

        const firstImage = this.extractFirstImageMeta(entry);
        if (!firstImage) return undefined;

        const view = await comfyClient.getView(firstImage.filename, firstImage.subfolder, firstImage.type, {
          timeoutMs: this.remainingTimeout(deadline),
        });
        const normalizedBytes = normalizeCutoutPng(view.bytes);
        const stored = await this.options.contentStore.put(normalizedBytes, firstImage.filename);
        const existingAsset = this.assets.findBySha256(stored.sha256);
        const savedAsset = existingAsset ?? this.assets.create({
          kind: 'wardrobe',
          source: 'import',
          sha256: stored.sha256,
          mime: stored.mime,
          extension: stored.extension,
          byteSize: stored.byteSize,
          width: stored.width,
          height: stored.height,
          storageKey: stored.storageKey,
          metadataStatus: 'confirmed',
        });

        return {
          cutoutAssetId: savedAsset.id,
          cutoutBytes: normalizedBytes,
          uploadedInputName: upload.name,
        };
      });
      return { result, circuitTripped: Date.now() >= deadline && !result };
    } catch (error) {
      const circuitTripped =
        error instanceof ComfyUnavailableError ||
        (error instanceof Error && error.name === 'AbortError') ||
        Date.now() >= deadline;
      return { circuitTripped };
    }
  }

  private async tryRunFlorence2(
    comfyClient: ComfyClient,
    asset: AssetRecord,
    bytes: Buffer,
    existingUploadName: string | undefined,
    fallbackColor: { colorHex: string; colorName: string },
    timeoutBudgetMs: number,
  ): Promise<{
    items?: ReturnType<typeof parseFlorence2Caption>;
    circuitTripped: boolean;
  }> {
    const deadline = Date.now() + timeoutBudgetMs;
    try {
      const captionText = await this.options.comfyQueue.runExclusive(async () => {
        if (Date.now() >= deadline) {
          throw new ComfyUnavailableError();
        }
        let inputName = existingUploadName;
        if (!inputName) {
          const upload = await comfyClient.uploadImage(
            bytes,
            `import_fl2_${asset.id.slice(0, 12)}.${asset.extension}`,
            { timeoutMs: this.remainingTimeout(deadline) },
          );
          inputName = upload.name;
        }

        const workflow = loadWorkflowJson('atelier_florence2_caption.api.json', FALLBACK_FLORENCE2_WORKFLOW);
        if (isRecord(workflow['1']) && isRecord(workflow['1'].inputs)) {
          workflow['1'].inputs.image = inputName;
        }

        const submitted = await comfyClient.submitPrompt(workflow, `atelier-fl2-${randomUUID().slice(0, 8)}`, {
          timeoutMs: this.remainingTimeout(deadline),
        });

        const entry = await this.pollComfyHistory(comfyClient, submitted.promptId, deadline);
        if (!entry || entry.status?.status_str === 'error') {
          return undefined;
        }
        return this.extractTextOutput(entry);
      });

      if (!captionText) {
        return { circuitTripped: Date.now() >= deadline };
      }
      return { items: parseFlorence2Caption(captionText, fallbackColor), circuitTripped: false };
    } catch (error) {
      const circuitTripped =
        error instanceof ComfyUnavailableError ||
        (error instanceof Error && error.name === 'AbortError') ||
        Date.now() >= deadline;
      return { circuitTripped };
    }
  }

  private async tryRunVlm(
    endpoint: string,
    apiKey: string,
    configuredModel: string,
    asset: AssetRecord,
    bytes: Buffer,
    fallbackColor: { colorHex: string; colorName: string },
    acceptedCategories: Set<string>,
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(VLM_TIMEOUT_MS, this.perImageTimeoutMs));
    try {
      const resolvedModel = await this.settings.resolveVlmModel(endpoint, apiKey, configuredModel);
      const cleanEndpoint = endpoint.replace(/\/+$/, '');
      const chatUrl = cleanEndpoint.endsWith('/chat/completions')
        ? cleanEndpoint
        : `${cleanEndpoint}/chat/completions`;
      const dataUrl = `data:${asset.mime};base64,${bytes.toString('base64')}`;

      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json',
      };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      const response = await this.fetchImpl(chatUrl, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: resolvedModel,
          temperature: 0.2,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'text',
                  text: 'Analyze all clothing items in this image and return ONLY a JSON array of objects with fields: name (Chinese), category (one of 外套/上衣/内搭/内衣/下装/连衣裙/袜饰/鞋履/包袋/帽子/配饰/其他), season (春秋/夏季/冬季/四季), colorName (Chinese), colorHex (#RRGGBB), material (Chinese), thickness (轻薄/适中/加厚), sleeveOrLength (无袖/短款/常规/中长/长款), fit (修身/合身/宽松), tempMin (integer °C), tempMax (integer °C), weatherFlags (array subset of 防风/防水/透气/怕雨), formality (1-5 integer), enPrompt (short English visual caption), tags (string[]), confidence (0-100).',
                },
                {
                  type: 'image_url',
                  image_url: { url: dataUrl },
                },
              ],
            },
          ],
        }),
      });

      if (!response.ok) return undefined;
      const body = (await response.json()) as Record<string, unknown>;
      const choices = Array.isArray(body.choices) ? body.choices : [];
      const firstChoice = isRecord(choices[0]) ? choices[0] : undefined;
      const message = firstChoice && isRecord(firstChoice.message) ? firstChoice.message : undefined;
      const content = typeof message?.content === 'string' ? message.content : '';
      if (!content.trim()) return undefined;

      const stripped = content
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
      const parsed = JSON.parse(stripped) as unknown;
      const rawItems = Array.isArray(parsed)
        ? parsed
        : isRecord(parsed) && Array.isArray(parsed.items)
          ? parsed.items
          : [];

      const drafts = rawItems
        .filter((entry): entry is Record<string, unknown> => isRecord(entry))
        .map((entry) => {
          const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 100) : '未命名衣物';
          const category = normalizeCategoryName(
            typeof entry.category === 'string' ? entry.category : '上衣',
            acceptedCategories,
          );
          const season = normalizeSeason(entry.season);
          const colorHex =
            typeof entry.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(entry.colorHex.trim())
              ? entry.colorHex.trim().toUpperCase()
              : fallbackColor.colorHex;
          const colorName =
            typeof entry.colorName === 'string' && entry.colorName.trim()
              ? entry.colorName.trim().slice(0, 32)
              : fallbackColor.colorName;
          const material = typeof entry.material === 'string' ? entry.material.trim().slice(0, 48) : '';
          const tags = Array.isArray(entry.tags)
            ? entry.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim()).slice(0, 12)
            : [];
          const attributes = normalizeGarmentAttributes(entry, {
            name,
            category,
            season,
            colorName,
            material,
            tags,
          });
          const rawConf = typeof entry.confidence === 'number' && Number.isFinite(entry.confidence) ? entry.confidence : 90;
          const confidence = Math.max(10, Math.min(100, Math.round(rawConf)));
          return { name, category, season, colorHex, colorName, material, tags, attributes, confidence };
        });

      return drafts.length > 0 ? drafts : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  private async pollComfyHistory(
    comfyClient: ComfyClient,
    promptId: string,
    deadline: number,
  ): Promise<ComfyHistoryEntry | undefined> {
    while (Date.now() < deadline) {
      const entry = await comfyClient.getHistory(promptId, {
        timeoutMs: this.remainingTimeout(deadline),
      });
      if (entry) {
        const statusStr = entry.status?.status_str;
        const completed = entry.status?.completed;
        if (completed === true || statusStr === 'success' || statusStr === 'error') {
          return entry;
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(this.pollIntervalMs, remaining)));
    }
    return undefined;
  }

  private remainingTimeout(deadline: number): number {
    return Math.max(100, deadline - Date.now());
  }

  private extractFirstImageMeta(
    entry: ComfyHistoryEntry,
  ): { filename: string; subfolder: string; type: string } | undefined {
    const outputs = entry.outputs;
    if (!isRecord(outputs)) return undefined;
    const preferred = isRecord(outputs['3']) ? [outputs['3']] : [];
    const candidates = [...preferred, ...Object.values(outputs)];
    for (const nodeOut of candidates) {
      if (!isRecord(nodeOut) || !Array.isArray(nodeOut.images)) continue;
      for (const img of nodeOut.images) {
        if (isRecord(img) && typeof img.filename === 'string' && img.filename.trim() !== '') {
          return {
            filename: img.filename,
            subfolder: typeof img.subfolder === 'string' ? img.subfolder : '',
            type: typeof img.type === 'string' ? img.type : 'output',
          };
        }
      }
    }
    return undefined;
  }

  private extractTextOutput(entry: ComfyHistoryEntry): string | undefined {
    const outputs = entry.outputs;
    if (!isRecord(outputs)) return undefined;
    const preferred = isRecord(outputs['4']) ? [outputs['4']] : [];
    const candidates = [...preferred, ...Object.values(outputs)];
    for (const nodeOut of candidates) {
      if (!isRecord(nodeOut)) continue;
      if (Array.isArray(nodeOut.text)) {
        const first = nodeOut.text.find((t): t is string => typeof t === 'string' && t.trim() !== '');
        if (first) return first.trim();
      }
      if (typeof nodeOut.caption === 'string' && nodeOut.caption.trim() !== '') {
        return nodeOut.caption.trim();
      }
    }
    return undefined;
  }
}
