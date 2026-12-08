import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ContentAddressedStore } from '../assets/contentAddressedStore.js';
import { normalizeCutoutPng } from '../assets/pngNormalizer.js';
import { AssetsRepository, type AssetRecord } from '../db/repositories/assetsRepository.js';
import type { ComfyClient, ComfyHistoryEntry } from '../render/comfyClient.js';
import type { ComfySerialQueue } from '../render/comfyQueue.js';
import { buildGarmentZhPrompt, type GarmentAttributes } from './garmentMeta.js';

const STANDARDIZE_TIMEOUT_MS = 240_000;
const ACCESSORY_LIKE_CATEGORIES = new Set(['鞋履', '包袋', '帽子', '配饰', '袜饰']);

const FALLBACK_STANDARDIZE_WORKFLOW: Record<string, unknown> = {
  '1': { class_type: 'LoadImage', inputs: { image: 'garment_input.png' } },
  '4': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: 'Qwen-Image-Edit-2509-Q4_K_M.gguf' } },
  '5': {
    class_type: 'LoraLoaderModelOnly',
    inputs: {
      model: ['4', 0],
      lora_name: 'Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors',
      strength_model: 1.0,
    },
  },
  '6': { class_type: 'ModelSamplingAuraFlow', inputs: { model: ['5', 0], shift: 3.0 } },
  '7': { class_type: 'CFGNorm', inputs: { model: ['6', 0], strength: 1.0 } },
  '8': { class_type: 'CLIPLoaderGGUF', inputs: { clip_name: 'Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf', type: 'qwen_image' } },
  '9': { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_vae.safetensors' } },
  '10': {
    class_type: 'ImageScaleToTotalPixels',
    inputs: { image: ['1', 0], upscale_method: 'lanczos', megapixels: 0.85, resolution_steps: 16 },
  },
  '11': { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['9', 0] } },
  '12': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['8', 0], image1: ['1', 0], prompt: '' } },
  '13': { class_type: 'TextEncodeQwenImageEditPlus', inputs: { clip: ['8', 0], image1: ['1', 0], prompt: '' } },
  '14': {
    class_type: 'KSampler',
    inputs: {
      model: ['7', 0],
      positive: ['24', 0],
      negative: ['26', 0],
      latent_image: ['18', 0],
      seed: 20261207,
      steps: 4,
      cfg: 1.0,
      sampler_name: 'euler',
      scheduler: 'simple',
      denoise: 1.0,
    },
  },
  '15': { class_type: 'VAEDecode', inputs: { samples: ['14', 0], vae: ['9', 0] } },
  '16': { class_type: 'SaveImage', inputs: { images: ['15', 0], filename_prefix: 'atelier/std_white' } },
  '17': { class_type: 'InspyrenetRembg', inputs: { image: ['15', 0], torchscript_jit: 'default' } },
  '18': { class_type: 'EmptySD3LatentImage', inputs: { width: 896, height: 1120, batch_size: 1 } },
  '19': { class_type: 'SaveImage', inputs: { images: ['17', 0], filename_prefix: 'atelier/std_cutout' } },
  '24': { class_type: 'ReferenceLatent', inputs: { conditioning: ['12', 0], latent: ['11', 0] } },
  '26': { class_type: 'ReferenceLatent', inputs: { conditioning: ['13', 0], latent: ['11', 0] } },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function loadStandardizeWorkflow(): Record<string, unknown> {
  const filename = 'atelier_garment_standardize.api.json';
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
  return structuredClone(FALLBACK_STANDARDIZE_WORKFLOW);
}

export type GarmentPromptSpec = {
  name: string;
  category: string;
  colorName?: string;
  material?: string;
  attributes?: GarmentAttributes;
};

export function buildGarmentStandardizePrompt(spec: GarmentPromptSpec): string {
  const targetLabel =
    spec.attributes?.zhPrompt?.trim() ||
    buildGarmentZhPrompt({
      name: spec.name,
      category: spec.category,
      colorName: spec.colorName,
      material: spec.material,
      fit: spec.attributes?.fit,
      sleeveOrLength: spec.attributes?.sleeveOrLength,
    }) ||
    spec.category ||
    '目标服装单品';

  const traitCues = [
    spec.attributes?.sleeveOrLength,
    spec.attributes?.fit,
    spec.attributes?.thickness,
    spec.material?.trim(),
  ]
    .filter((v): v is string => Boolean(v && !targetLabel.includes(v)))
    .join('/');
  const categoryClause = traitCues ? `类目：${spec.category}，特征：${traitCues}` : `类目：${spec.category}`;

  if (ACCESSORY_LIKE_CATEGORIES.has(spec.category)) {
    return (
      `从图1中单独提取「${targetLabel}」（${categoryClause}），生成标准电商纯白底高清商品静物图。` +
      '彻底去除人物身体、手部、其他衣物以及杂乱背景。' +
      '对单品进行清晰化与质感美化：修复轻微反光、压痕或遮挡，轮廓端正对称、细节锐利，柔和均匀的棚拍白底布光，' +
      '忠实保持原单品的颜色、材质、纹理与版型比例，居中完整展示在纯净纯白背景（#FFFFFF）上，四周留有均匀白边，不要任何文字、水印或吊牌。'
    );
  }

  return (
    `从图1中只单独提取「${targetLabel}」（${categoryClause}）这一件服装，生成标准化电商纯白底平铺/隐形人台展示图。` +
    '彻底去除模特人台底座/颈塞/人体四肢与头脸、衣架、其他搭配衣物、画面中所有中英文宣传文字/商标水印以及原有室内或棚拍背景。' +
    '重点进行版型整理与美化优化：自然抚平褶皱、折痕与拍摄透视畸变，将服装对称扶正并平整舒展为标准正面平铺或隐形立体廓形，' +
    '自然补全因穿着、手臂、其他单品遮挡而缺失的局部边缘，增强针织/牛仔/毛绒等真实面料纹理清晰度与柔和棚拍布光质感，' +
    '严格保留原衣物的颜色、图案、领型、门襟、纽扣与剪裁细节，居中完整置于纯净纯白底（#FFFFFF）上，四周留白均匀，不要出现人物、人台道具、文字、水印或多余配饰。'
  );
}

function extractNodeImageMeta(
  entry: ComfyHistoryEntry,
  preferredNodeId: string,
): { filename: string; subfolder: string; type: string } | undefined {
  const outputs = entry.outputs;
  if (!isRecord(outputs)) return undefined;
  const nodeOut = outputs[preferredNodeId];
  if (!isRecord(nodeOut) || !Array.isArray(nodeOut.images)) return undefined;
  for (const img of nodeOut.images) {
    if (isRecord(img) && typeof img.filename === 'string' && img.filename.trim() !== '') {
      return {
        filename: img.filename,
        subfolder: typeof img.subfolder === 'string' ? img.subfolder : '',
        type: typeof img.type === 'string' ? img.type : 'output',
      };
    }
  }
  return undefined;
}

export type StandardizeGarmentResult = {
  standardizedAssetId: string;
  standardizedBytes: Uint8Array;
  cutoutAssetId: string;
  cutoutBytes: Uint8Array;
  seed: number;
};

export async function standardizeSingleGarment(options: {
  comfyClient: ComfyClient;
  comfyQueue: ComfySerialQueue;
  contentStore: ContentAddressedStore;
  assets: AssetsRepository;
  asset: AssetRecord;
  assetBytes: Uint8Array;
  spec: GarmentPromptSpec;
  seed?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): Promise<StandardizeGarmentResult> {
  const timeoutMs = options.timeoutMs ?? STANDARDIZE_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? 500;
  const seed = options.seed ?? Math.floor(100_000 + Math.random() * 899_999);
  const prompt = buildGarmentStandardizePrompt(specOrFallback(options.spec));
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(200, deadline - Date.now());

  return options.comfyQueue.runExclusive(async () => {
    if (Date.now() >= deadline) {
      throw new Error('Standardize job timed out before dispatch');
    }

    const inputFilename = `std_in_${options.asset.id.slice(0, 12)}_${randomUUID().slice(0, 6)}.${options.asset.extension}`;
    const uploaded = await options.comfyClient.uploadImage(options.assetBytes, inputFilename, {
      timeoutMs: remaining(),
    });

    const workflow = loadStandardizeWorkflow();
    if (isRecord(workflow['1']) && isRecord(workflow['1'].inputs)) {
      workflow['1'].inputs.image = uploaded.name;
    }
    if (isRecord(workflow['12']) && isRecord(workflow['12'].inputs)) {
      workflow['12'].inputs.prompt = prompt;
    }
    if (isRecord(workflow['14']) && isRecord(workflow['14'].inputs)) {
      workflow['14'].inputs.seed = seed;
    }

    const submitted = await options.comfyClient.submitPrompt(
      workflow,
      `atelier-std-${randomUUID().slice(0, 8)}`,
      { timeoutMs: remaining() },
    );

    let historyEntry: ComfyHistoryEntry | undefined;
    while (Date.now() < deadline) {
      const entry = await options.comfyClient.getHistory(submitted.promptId, { timeoutMs: remaining() });
      if (entry) {
        const statusStr = entry.status?.status_str;
        const completed = entry.status?.completed;
        if (completed === true || statusStr === 'success' || statusStr === 'error') {
          historyEntry = entry;
          break;
        }
      }
      const waitMs = Math.min(pollIntervalMs, Math.max(0, deadline - Date.now()));
      if (waitMs <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }

    if (!historyEntry || historyEntry.status?.status_str === 'error') {
      throw new Error('ComfyUI garment standardization execution failed or timed out');
    }

    const whiteMeta = extractNodeImageMeta(historyEntry, '16');
    if (!whiteMeta) {
      throw new Error('ComfyUI garment standardization did not produce white-background output');
    }

    const whiteView = await options.comfyClient.getView(whiteMeta.filename, whiteMeta.subfolder, whiteMeta.type, {
      timeoutMs: remaining(),
    });
    const whiteStored = await options.contentStore.put(whiteView.bytes, whiteMeta.filename);
    const whiteAsset =
      options.assets.findBySha256(whiteStored.sha256) ??
      options.assets.create({
        kind: 'wardrobe',
        source: 'standardize_white',
        sha256: whiteStored.sha256,
        mime: whiteStored.mime,
        extension: whiteStored.extension,
        byteSize: whiteStored.byteSize,
        width: whiteStored.width,
        height: whiteStored.height,
        storageKey: whiteStored.storageKey,
        metadataStatus: 'confirmed',
      });

    const cutoutMeta = extractNodeImageMeta(historyEntry, '19');
    let cutoutAsset = whiteAsset;
    let cutoutBytes: Uint8Array = whiteView.bytes;

    if (cutoutMeta) {
      const cutoutView = await options.comfyClient.getView(cutoutMeta.filename, cutoutMeta.subfolder, cutoutMeta.type, {
        timeoutMs: remaining(),
      });
      cutoutBytes = normalizeCutoutPng(cutoutView.bytes);
      const cutoutStored = await options.contentStore.put(cutoutBytes, cutoutMeta.filename);
      cutoutAsset =
        options.assets.findBySha256(cutoutStored.sha256) ??
        options.assets.create({
          kind: 'wardrobe',
          source: 'standardize_cutout',
          sha256: cutoutStored.sha256,
          mime: cutoutStored.mime,
          extension: cutoutStored.extension,
          byteSize: cutoutStored.byteSize,
          width: cutoutStored.width,
          height: cutoutStored.height,
          storageKey: cutoutStored.storageKey,
          metadataStatus: 'confirmed',
        });
    }

    return {
      standardizedAssetId: whiteAsset.id,
      standardizedBytes: whiteView.bytes,
      cutoutAssetId: cutoutAsset.id,
      cutoutBytes,
      seed,
    };
  });
}

function specOrFallback(spec: GarmentPromptSpec): GarmentPromptSpec {
  return {
    name: spec.name?.trim() || '服装单品',
    category: spec.category?.trim() || '上衣',
    ...(spec.colorName ? { colorName: spec.colorName } : {}),
    ...(spec.material ? { material: spec.material } : {}),
    ...(spec.attributes ? { attributes: spec.attributes } : {}),
  };
}
