# ATELIER ComfyUI 工作流与节点实测标定报告

> **标定日期**：2026-12-06  
> **目标节点**：`http://<COMFYUI_HOST>:8188/`（ComfyUI `0.44.0` / PyTorch `2.9.1+cu126`）  
> **硬件环境**：`Tesla V100-SXM2-16GB`（VRAM `16.93 GB`，主机 RAM `17.18 GB`）  
> **调度约束**：所有测试严格**单任务串行**执行，前序任务进入 `/history/{prompt_id}` 终态后才提交下一任务。

---

## 1. 节点环境与显存管理特性

通过 `/system_stats` 与 `/object_info` 实测确认：
- V100 16GB（Volta SM70）配合 16GB 主机内存运行 `Qwen-Image-Edit-2509-Q4_K_M.gguf` + `Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf` 时，ComfyUI 在 `TextEncodeQwenImageEditPlus` 与 `KSampler`/`VAEDecode` 之间会自动在显存与内存间换入换出模型权重；任务结束后会自动释放显存（实测每次结束后 `vram_free` 恢复至 `16.29–16.49 GB`）。
- 全流程 `fast` / `standard` / `hd` / `InspyrenetRembg` / `Florence2` 均无 OOM，但单次生图耗时为 `146s–299s`，因此：
  1. 后端必须保持 `ComfySerialQueue` **进程级严格串行互斥锁**，绝不可并发提交两笔 ComfyUI 任务；
  2. 渲染提交接口 `POST /api/render/tasks` 立即返回 `201/202` 后由前端轮询 `reconcile`（不得同步阻塞 HTTP 连接）；
  3. 智能录入 `SmartImportService`（抠图 + Florence2）单图超时控制为 `45s`（实测冷加载合计约 `32s`），超时即触发 Level 3 降级。

---

## 2. 三图 AI 试穿工作流标定（`src/workflows/qwen_image_edit_2509_3img_gguf.api.json`）

### 2.1 已验证节点映射

| Node ID | `class_type` | 用途 | 后端重写/注入字段 |
| --- | --- | --- | --- |
| `1` | `LoadImage` | 图1：人像参考 (`Portrait`) | `inputs.image`（上传后文件名） |
| `2` | `LoadImage` | 图2：服装/无头套装合成图 (`Wardrobe` / `canonicalAssetId`) | `inputs.image`（上传后文件名） |
| `3` | `LoadImage` | 图3：动作姿势参考 (`Pose`) | `inputs.image`（上传后文件名） |
| `4` | `UnetLoaderGGUF` | `Qwen-Image-Edit-2509-Q4_K_M.gguf` | 保持不变 |
| `5` | `LoraLoaderModelOnly` | `Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors` (`strength_model: 1.0`) | 保持不变 |
| `8` | `CLIPLoaderGGUF` | `Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf` (`type: "qwen_image"`) | 保持不变 |
| `9` | `VAELoader` | `qwen_image_vae.safetensors` | 保持不变 |
| `10` | `ImageScaleToTotalPixels` | 按姿势图比例决定输出分辨率 | `inputs.megapixels` |
| `12` | `TextEncodeQwenImageEditPlus` | 正向提示词（3 图同入编码器） | `inputs.prompt` |
| `14` | `KSampler` | 采样器 (`cfg: 1.0`, `euler`, `simple`) | `inputs.seed`, `inputs.steps` |
| `16` | `SaveImage` | 输出结果 (`subfolder: "pose_studio"`) | 从 `/history/{prompt_id}.outputs["16"].images[0]` 取回 |

### 2.2 分档实测耗时与分辨率对比

测试输入：人像 `f71f980dde3` (`1122×1402`) + 多单品无头穿搭 `SPR-0001` (`1366×2048`) + 姿势 `full_single_P015_front` (`900×1200`)，固定 `seed: 20261031`。

| 档位 (`quality`) | Node `10` `megapixels` | Node `14` `steps` | 实测耗时 | 输出分辨率与格式 | VRAM 结束余量 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| `fast` | `0.7` | `4` | `146.79s` | `736 × 992` (`RGB` PNG) | `16.29 GB` | 人物脸部与多单品细节还原清晰，推荐 1 点档 |
| `standard` | `1.0` | `4` | `159.83s` | `880 × 1184` (`RGB` PNG) | `16.29 GB` | **推荐默认档**：画质锐利，仅比 `fast` 多 `13s` |
| `standard` (对比) | `1.0` | `6` | `217.56s` | `880 × 1184` (`RGB` PNG) | `16.29 GB` | 视觉与 4 步几乎无差异，但多耗 `+58s` (+36%)，**不建议 6 步** |
| `hd` | `1.35` | `8` | `298.51s` | `1024 × 1376` (`RGB` PNG) | `16.29 GB` | 无 OOM，纹理最细腻；耗时约 5 分钟，须严格异步轮询 |

**标定建议**：
- `standard` 档位明确固定为 **`megapixels: 1.0, steps: 4`**（与 Lightning 4-steps LoRA 匹配，性价比最高）。
- `fast` 固定为 **`megapixels: 0.7, steps: 4`**；`hd` 固定为 **`megapixels: 1.35, steps: 8`**。

---

## 3. 智能录入抠图工作流标定（`src/workflows/atelier_rembg_inspyrenet.api.json`）

### 3.1 实测结果

工作流结构（已固化至 `src/workflows/atelier_rembg_inspyrenet.api.json`）：
- **Node `1`** (`LoadImage`)：输入 `inputs.image`
- **Node `2`** (`InspyrenetRembg`)：`inputs.image = ["1", 0]`，`inputs.torchscript_jit = "default"`
- **Node `3`** (`SaveImage`)：`inputs.images = ["2", 0]`，`inputs.filename_prefix = "atelier/rembg"`

实测记录（输入 `1366 × 2048` 服装拼图 `SPR-0001`）：
- **权重状态**：`<COMFYUI_HOST>:8188` 已缓存 `InspyrenetRembg` 所需模型权重，无需额外下载即可直接执行。
- **耗时**：`12.19s – 12.30s`（两次独立串行验证）。
- **输出**：`/history/{prompt_id}.outputs["3"].images[0]` 返回 `subfolder: "atelier"`, `type: "output"`；下载 PNG 后经 Pillow 验证为 **`1366 × 2048` `RGBA` 真透明通道图像**（Alpha 极值 `(0, 255)`，帽檐/风衣/鞋袜边缘干净）。
- **显存**：执行后 `vram_free` 保持 `16.49 GB`。

### 3.2 备选节点与降级策略（`/object_info` 实查）

1. **核心内置节点 `RemoveBackground`（不可直接用作无配置兜底）**：
   - `LoadBackgroundRemovalModel` 的 `bg_removal_name.options` 为空列表 `[]`（该 ComfyUI 节点未放置 `models/bg_removal` 权重），且 `RemoveBackground` 仅输出 `MASK`，还需串接 `JoinImageWithAlpha`。
2. **已安装的自定义备选抠图节点**：
   - `easy imageRemBg`（`custom_nodes.ComfyUI-Easy-Use`，支持 `rem_mode`: `"RMBG-2.0" | "RMBG-1.4" | "Inspyrenet" | "BEN2"`）；
   - `LayerMask: RmBgUltra V2`（`custom_nodes.ComfyUI_LayerStyle`，支持 `VITMatte` / `GuidedFilter` 精细边缘）。
   - 若未来某运行环境缺少 `InspyrenetRembg` 节点（`/object_info/InspyrenetRembg` 返回空），`SmartImportService` 可优先降级尝试上述节点或直接使用原图 `assetId`（Level 3）。

---

## 4. Florence2 视觉识别工作流标定（`src/workflows/atelier_florence2_caption.api.json`）

### 4.1 实测发现的关键节点细节

通过 `/object_info/Florence2ModelLoader` 与 `/object_info/Florence2Run` 实测确认两项关键契约修正：
1. **`Florence2ModelLoader.inputs.model` 精确枚举值**：
   - 节点仅接收模型目录名 **`"Florence-2-large-PromptGen-v2.0"`**（而非 `"llm/Florence-2-large-PromptGen-v2.0/model.safetensors"`）。
   - V100 建议 `precision: "fp16"`、`convert_to_safetensors: false`。
2. **`Florence2Run` 非输出节点（`output_node: false`）**：
   - 直接提交仅含 `LoadImage -> Florence2ModelLoader -> Florence2Run` 的图不会在 `/history/{prompt_id}.outputs` 产生文本。
   - 必须将输出槽 `2`（`caption`, `STRING`）接入 ComfyUI 内置核心输出节点 **`PreviewAny`**（`comfy_extras.nodes_preview_any`, `output_node: true`），历史记录才会在 `outputs["4"].text[0]` 中稳定返回识别文本。
   - 设置 `keep_model_loaded: false`，确保推理完成后立即释放显存（实测 `vram_free` 保持 `16.49 GB`），避免挤占后续 Qwen 试穿显存。

### 4.2 工作流节点与实测输出结构

已固化至 `src/workflows/atelier_florence2_caption.api.json`：
- **Node `1`** (`LoadImage`)：`inputs.image`
- **Node `2`** (`Florence2ModelLoader`)：`model: "Florence-2-large-PromptGen-v2.0"`, `precision: "fp16"`, `convert_to_safetensors: false`
- **Node `3`** (`Florence2Run`)：`task: "prompt_gen_mixed_caption_plus"`, `fill_mask: false`, `keep_model_loaded: false`, `max_new_tokens: 512`, `num_beams: 3`, `do_sample: false`, `seed: 42`
- **Node `4`** (`PreviewAny`)：`source: ["3", 2]`

实测耗时：
- **冷加载**：`18.25s – 19.72s`（含加载模型与推理后卸载）
- **热缓存对比测试**：`6.10s`

实测 `/history/{prompt_id}` 返回结构（`task: "prompt_gen_mixed_caption_plus"`）：
```json
{
  "4": {
    "text": [
      "A photo-realistic shoot ... white off-the-shoulder sweater, a light pink corduroy skirt, and white knee-high socks paired with white sneakers... wide-brimmed straw hat ... woven straw handbag...\n\n1girl, ..., jacket, white thighhighs, shoes, mini skirt, off shoulder, handbag, white shoes, beige jacket, straw hat, white socks, pink skirt, off-the-shoulder sweater, straw bag\n\ncamera_angle: front, ..., clothing: white off-the-shoulder sweater, ..., pants: pink corduroy skirt, accessory: straw hat with ribbon, woven basket, shoes: white sneakers, ..."
    ]
  }
}
```
该返回文本天然包含**三段结构**（空行 `\n\n` 分隔）：
1. **自然语言描述**（可用于季节/风格/细节提取）；
2. **逗号分隔关键词标签**（`jacket, mini skirt, handbag, straw hat, white sneakers...`，适合多单品拆件）；
3. **结构化键值对**（`clothing: ...`, `pants: ...`, `accessory: ...`, `shoes: ...`），供 `SmartImportService`（Level 2）直接映射中文品类、颜色、材质与季节标签。

---

## 5. 单件提取与白底美化工作流标定（`src/workflows/atelier_garment_standardize.api.json`）

### 5.1 节点与双输出结构

针对全身穿搭图或随手拍中的褶皱/遮挡问题，新增单次提交双输出工作流：
- **Node `1`** (`LoadImage`)：原图 / 多件穿搭图
- **Node `4`/`5`/`8`/`9`** (`Qwen-Image-Edit-2509-Q4_K_M.gguf` + `Lightning-4steps` + `Qwen2.5-VL-7B` + `qwen_image_vae`)
- **Node `10`/`11`/`12`/`13`/`24`/`26`**：动态注入针对单件目标的名称/类目/颜色/材质提取与去皱扶正纯白底提示词
- **Node `18`** (`EmptySD3LatentImage`)：`896 × 1120`（4:5 标准电商单品画幅）
- **Node `14`** (`KSampler`)：`steps: 4`, `cfg: 1.0`, `euler/simple`
- **Node `16`** (`SaveImage`)：输出**美化纯白底标准图**（`atelier/std_white`）
- **Node `17` → `19`** (`InspyrenetRembg` → `SaveImage`)：同步输出**二次精抠透明图**（`atelier/std_cutout`），并由服务端 `normalizeCutoutPng` 完成 Alpha 包围盒紧致裁边居中。

### 5.2 `<COMFYUI_HOST>:8188` 串行实测结果

测试输入：`img/costume/SPR-0001.webp`（多件全身穿搭图），提取目标「白色露肩针织毛衣（上衣）」，`seed: 20261207`：
- **实测耗时**：`127.19s`（单次完成提取 + 白底去皱美化 + 二次精抠）
- **纯白底标准图（Node `16`）**：`896 × 1120` PNG（`245,678 bytes`），四角 RGB 为 `(255, 255, 255)` / `(255, 254, 255)`，人物与其余衣物完全去除，褶皱抚平且罗纹/荷叶边清晰对称
- **二次精抠透明图（Node `19` + `normalizeCutoutPng`）**：自动裁去外围透明留白并居中收敛为 `642 × 672` RGBA PNG（`404,566 bytes`，不透明主体 `210,513 px` / 透明区域 `214,085 px`）
- **节点余量**：任务完成后 `/queue` 空闲，VRAM 余量恢复至 `15.17 GB`

---

## 6. 3D 无头隐形人台套装合成工作流标定（`src/workflows/atelier_outfit_synthesize.api.json`）

### 6.1 节点与管线结构

针对用户将多个单品拼合为 2D 拼图后希望得到统一光影、立体垂感（如内置 `SPR-0001` 一致的精品棚拍无头穿搭）而设计：
- **Node `1`** (`LoadImage`)：2D 无头拼图草稿 (`collageAssetId`)
- **Node `4`/`5`/`6`/`7`/`8`/`9`** (`Qwen-Image-Edit-2509-Q4_K_M.gguf` + `Lightning-4steps-V1.0` + `Qwen2.5-VL-7B` + `qwen_image_vae`)
- **Node `10` (`ImageScaleToTotalPixels`, `megapixels: 0.95`) → `11` (`VAEEncode`) → `24`/`26` (`ReferenceLatent`)**
- **Node `12` (`TextEncodeQwenImageEditPlus`)**：由 `buildOutfitSynthesizePrompt(...)` 按真实穿戴顺序动态组装，保留全部单品颜色/材质/版型，统一柔和棚拍光影并消除拼贴边缘与人物头脸四肢
- **Node `18`** (`EmptySD3LatentImage`)：`896 × 1120`（4:5 标准人台套装画幅）
- **Node `14` (`KSampler`: `steps: 4, cfg: 1.0, euler/simple`) → `15` (`VAEDecode`) → `16` (`SaveImage`, `atelier/outfit_synth`)**

### 6.2 `<COMFYUI_HOST>:8188` 串行实测结果

测试输入：跨单品 2D 拼图合成测试图（上身 `AUT-0001` + 下搭/鞋包 `SPR-0001` 拼接，`896 × 1120` 暖米灰底），`seed: 20261208`：
- **实测耗时**：`117.84s`（通过 `ComfySerialQueue` 单任务串行执行，冷热换入无 OOM）
- **合成输出（Node `16`）**：`896 × 1120` RGB PNG（`396,574 bytes`），拼贴接缝与杂乱边缘完全融合为自然立体隐形人台叠穿造型，无人物五官/颈部皮肤/四肢暴露，暖米灰棚拍背景干净均匀
- **资产升级策略**：完成后后端保留原始 `collageAssetId` 供回看拼图，并将 `synthesizedAssetId` 与 `canonicalAssetId` 同步升级为该 3D 合成成片，供后续真人 AI 试穿直接作为高保真参考图 2 使用。

---

## 7. 个人捏人全身底图生成标定（`src/workflows/atelier_avatar_generate.api.json`）

- **目标问题**：预置人脸库（1,499 张）全部为锁骨以上特写，不含身高、胖瘦、肩宽与腰臀曲线信息；直接试穿时模型只能盲猜或被姿势模特身材覆盖。
- **工作流与画幅**：复用 `Qwen-Image-Edit-2509-Q4_K_M.gguf` + `Lightning-4steps-V1.0` + `Qwen2.5-VL-7B`，`EmptySD3LatentImage` 设定为 `832 × 1248`（`2:3` 全身竖构图）。
- **串行实测结果**（输入 `img/portrait/f71f980dde3.webp`，档案设定 `女性 · 160cm · 58kg 微胖丰满梨形身材 · 适中肩宽 · 丰满腰臀曲线 · 自然冷白肤色`）：
  - **耗时**：`120.90s`（`seed: 20261208`，无 OOM）
  - **输出质量**：`832 × 1248` 从头顶到小白鞋完整入镜，面部五官与短发发型 100% 保持原人特征；腰臀比与大腿围度真实符合 160cm/58kg 梨形体态，极简浅灰圆领打底与深灰七分紧身裤干净自然。

---

## 8. 姿势提取方式对比标定（DWPose 深度提取 vs 原始线稿人台）

针对同一份梨形全身底图（`832 × 1248`）+ 预置 `SPR-0001` 套装 + 姿势 `full_single_P015_front`，在 `<COMFYUI_HOST>:8188` 上执行严格串行对比：

1. **前置节点兼容性测试（`DWPreprocessor` / `OpenposePreprocessor`）**：
   - 黑白线条人台图（`img/full_single_P015_front.png`）在 `DWPreprocessor` 与 `OpenposePreprocessor` 下均返回全黑空白（`extrema: (0, 0)`），无法直接提取关键点；
   - **3D 深度灰模图（`img/depth/full_single_P015_front.webp`，即前端 `?depth=1`）**：经 `DWPreprocessor`（`yolox_l.onnx` + `dw-ll_ucoco_384.onnx`）在 **`2.49s`** 内即准确输出完整人体 + 手指骨骼关键点图，且彻底剥离灰模胖瘦轮廓。
2. **完整三图试穿端到端对比**（`seed: 20261209`）：
   - **方案 A（`poseMode: 'dwpose'`，图 3 深度图经 `Node 30 DWPreprocessor` 注入编码器 `image3`）**：耗时 `120.87s`，输出 `880 × 1184` **从头到脚完整入镜**，忠实保留图 1 梨形下半身与真实腿围，手部与衣服边缘清晰自然。
   - **方案 B（`poseMode: 'original'`，图 3 直接传原始黑白线稿）**：耗时 `126.82s`，输出虽保真服装纹理但容易受黑白线稿构图影响裁剪膝盖以下区域。
- **默认策略定档**：内置姿势在试穿时默认开启 **`poseMode = 'dwpose'`**（内置库自动传 `?depth=1` 深度图、用户自传真人姿势图直接过 `DWPreprocessor`），同时保留 `'original'` 切换开关以兼顾纯线条抽象姿势或特殊双人动作。
