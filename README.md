# ATELIER · 个人智能衣橱与 AI 试穿工作台（3合1中文图库增强版）

> **ATELIER 个人智能衣橱 + 真人 AI 试穿工作台 + 三合一中文图库（6,162 条全中文参考数据 / 12,022+ 张本地高清图）**。
> 在原有 ギア 三大参考图库、CharaDB 二次元服装与 Shisei 中国历代服饰之上，全面升级为完整的 **「拍照入柜 → 零算力搭配 → 身材捏人 → 真人后台试穿 → 穿搭日历」** 自托管 AI 衣橱系统，支持 PC 端、手机端沉浸式 PWA（iOS / Android）以及浅色白天 / 深色暖黑 / 跟随系统三档主题。

---

## 界面总览（桌面端 & 移动端 · 浅色 & 深色）

| 桌面端 · 零算力无头人台搭配台（浅色） | 桌面端 · AI 试穿室与场景预设（浅色） |
| :---: | :---: |
| ![桌面端搭配台](docs/screenshots/pc-compose-light.png) | ![桌面端 AI 试穿室](docs/screenshots/pc-studio-light.png) |

| 桌面端 · 身材捏人与系统设置（深色） | 手机端 · 衣橱 / 搭配台 / 灵感（浅色 & 深色） |
| :---: | :---: |
| ![桌面端身材捏人](docs/screenshots/pc-settings-dark.png) | <img src="docs/screenshots/mob-wardrobe-light.png" width="31%" alt="手机端我的衣橱" /> <img src="docs/screenshots/mob-compose-dark.png" width="31%" alt="手机端深色搭配台" /> <img src="docs/screenshots/mob-inspiration-dark.png" width="31%" alt="手机端灵感日历" /> |

> 完整图文使用教程见 [docs/USER-GUIDE.md](docs/USER-GUIDE.md)，NAS / Docker 部署指南见 [docs/deployment-fnos.md](docs/deployment-fnos.md)，ComfyUI 工作流实机标定记录见 [docs/comfyui-atelier-calibration.md](docs/comfyui-atelier-calibration.md)。

---

## 核心功能亮点

### 1. 零算力搭配台（`/compose`）与 3D 套装立体合成
- **三种实时零算力组合模式**：内置 **人台组合**（多品类分区错位叠穿）、**杂志平铺**、**自由画板**（拖拽、缩放、旋转、锁定单品，智能随机「换一套」保留已锁定单品）。
- **单品自动聚合 Meta**：实时汇总整套衣服的穿搭场景、适穿温区、色彩和谐度标签，以及用于生图的中英文聚合提示词。
- **3D 隐形人台立体合成（`/outfits`）**：一键将多件 2D 单品合成 832×1248（`2:3`）高级隐形人台穿衣立体套装图，支持防幻觉约束与落地阴影渲染，直接作为高一致性试穿参考底图。

### 2. 智能衣橱（`/wardrobe`）· 手机拍照 / HEIC 自动转码 / 3 层精细 Meta
- **相机直拍 & 相册批量上传**：针对手机与桌面优化双重入口——手机端支持直呼后置相机拍照录入与图库多选，桌面 HTTPS / `localhost` 环境下自动启用实时摄像头窗口，非安全上下文下优雅回退为本地文件选择与拖拽。
- **客户端无感预处理**：自动识别 iPhone `HEIC` / `AVIF` / 超大图（48MP+ 等），在浏览器内自动等比缩放（`≤ 2560px`）并转码压缩至 PNG/JPEG（`≤ 8MB`），杜绝手机原图上传失败。
- **AI 自动拆件与 3 层精细打标**：支持透明精确抠图（`InspyrenetRembg`）、串行白底去皱标准化，以及视觉大模型（VLM）3 层细粒度属性识别（品类 / 颜色 / 面料 / 版型 / 领型袖型 / 适穿季节 / 中文生图描述），支持无 VLM 时的本地像素兜底与相似单品重复检测。

### 3. 动态身材「捏人」与 2:3 专属全身底图（`/settings`）
- **实时参数化体型预览**：内置 SVG 身材轮廓即时预览与 BMI 换算，可自由调节 **身高（cm）、体重（kg）、身形倾向、体型轮廓（标准 / 梨形 / 沙漏 / 苹果 / H型 / 倒三角 / 偏瘦 / 微胖）、肩宽、腰臀曲线、腿长比例、肤色参考** 与体感冷暖偏好。
- **2:3 专属全身底图生成**：结合你上传的自拍正脸或内置人像库，按捏好的身材比例自动生成穿素色基础款的 `832×1248`（`2:3`）全身照并设为默认试穿底图。**预置人像库仅含大头/半身特写（不含身材），生成专属全身底图后试穿身材还原更稳定**。

### 4. 真人 AI 试穿室（`/studio`）· DWPose 骨架锁定 & 可配置前/后台排队
- **DWPose 姿态骨架锁定（默认开启）**：对 3D 深度姿势图提取彩色骨骼关键点送入生图模型，精准还原动作朝向与头脚全身构图，彻底摆脱原姿势人台胖瘦对试穿人物身材的干扰；仍可随时一键切回原始线稿模式。
- **5 组场景光影预设 + 提示词实时同步**：支持「极简棚拍 / 城市街拍 / 咖啡馆午后 / 写字楼通勤 / 美术馆柔光」一键切换，并实时联动生成试穿提示词与快捷底图/姿势切换。
- **可配置前台 / 后台排队渲染与任务中心**：
  - 在「偏好设置」中支持设置默认方式为 **后台排队（推荐）** 或 **前台实时查看**，并在试穿确认弹窗里支持单次临时切换；
  - 全局多任务串行追踪（同时兼容试穿任务与全身底图任务）、PC 侧栏队列入口 + 手机悬浮底栏上方「灵动状态胶囊」；
  - 渲染完成自动弹出带「**立即查看**」按钮的应用内通知（页面后台时自动辅以系统通知），点击提醒或任务抽屉任意记录即可直接跳转并回显该次完整试穿预览、算力消耗与种子。

### 5. 天气联动推荐、多轮 AI 穿搭顾问与穿搭日历（`/inspiration`）
- **实时天气 RAG 推荐**：根据设置城市拉取天气与降水概率，结合衣橱真实在柜单品与闲置天数生成可落地的今日搭配（支持「降温 -5°C / 雨天避怕水 / 更正式 +1 / 更休闲 -1 / 优先唤醒 90 天闲置」即时微调）。
- **多轮 AI 穿搭顾问对话**：可配置接入云端 OpenAI 兼容接口（Qwen / GPT / DeepSeek 等）或本地 vLLM / Ollama（无配置时自动降级本地规则顾问）。
- **成片画册 & 穿搭日历**：试穿满意后一键存入灵感画册或记入当日日历，事务级自动累加单品与套装的 `wearCount`（穿着次数）。

### 6. 三合一参考图库（`/poses` `/costumes` `/portraits`）、PWA 与主题系统
- **三合一参考库**：1,439 组姿势（素体白模 + 深度图 Depth）+ 3,224 套服装 + 1,499 张高清人像，全部提供中/英/泰三语界面切换。
- **沉浸式 iOS / Android PWA**：完整 `manifest.webmanifest`、定制静奢风多尺寸应用图标、防路由弹出地址栏，并统一移动端顶栏与状态栏配色，消除状态栏断层色差。
- **浅色白天 / 深色暖黑 / 跟随系统**：支持 3 档外观切换与首屏零闪烁注入，18+ 安全模式开关统一收敛于「偏好设置」单处控制。

---

## 系统架构与技术栈

| 层级 | 技术选型与核心模块 |
| --- | --- |
| **前端工作台** | React 19 + TypeScript + Tailwind CSS 4 + shadcn/ui + TanStack Router / Query，全局队列状态托管于 `AtelierProvider` |
| **后端业务服务** | Node.js 22 原生 HTTP 服务（`server/`）+ SQLite（WAL）+ 内容寻址本地资产库 `/data/assets` + 算力账本 + 任务协调引擎 `RenderService` |
| **AI 渲染与视觉** | 独立 ComfyUI 服务（通过 `/comfy/` 同源反代接入）+ 可选 OpenAI 兼容视觉/对话模型（支持云端 API / 本地 vLLM） |
| **工作流资产** | 试穿工作流 `qwen_image_edit_2509_3img*.api.json`、全身底图生成 `atelier_avatar_generate.api.json`、3D 套装合成 `atelier_outfit_synthesize.api.json` |
| **部署交付** | Docker 单镜像（Nginx + `dumb-init` + Node 业务服务），ComfyUI 独立 GPU 容器共网互联 |

---

## 快速开始

### 方式一：Docker / FNOS 一键部署（推荐）

本项目发布为单一 Docker 镜像 `ghcr.io/baiyz0825/ai-pose-gallery-zh:latest`，可与已有的独立 ComfyUI 容器加入同一 Docker 网络运行（详细排障、端口及目录说明见 [docs/deployment-fnos.md](docs/deployment-fnos.md)）：

```bash
mkdir -p ai-pose-gallery/data
export COMFYUI_URL=http://comfyui:8188
export COMFYUI_NETWORK=comfyui_default
docker compose pull pose-gallery
docker compose up -d pose-gallery
```

仅升级应用自身而不重启 ComfyUI GPU 容器：

```bash
docker compose pull pose-gallery && docker compose up -d --no-deps pose-gallery
```

### 方式二：本地源码开发与测试

需要 **Node.js 22+** 与 **pnpm**（`corepack enable`）：

```bash
# 1. 安装前端与后端依赖
pnpm install
pnpm --dir server install

# 2. 启动后端业务服务（示例使用本地临时数据目录）
BUSINESS_PORT=8787 \
BUSINESS_DB_PATH=./.local-data/business.sqlite \
BUSINESS_ASSETS_ROOT=./.local-data/assets \
BUSINESS_CATALOG_ROOT=. \
COMFYUI_URL=http://127.0.0.1:8188 \
pnpm --dir server start

# 3. 另开终端启动前端 Vite 开发服务器（自动代理 /api 与 /comfy）
COMFYUI_URL=http://127.0.0.1:8188 pnpm dev
```

运行全套前后端测试与构建校验：

```bash
pnpm --dir server typecheck && pnpm --dir server test
pnpm lint && pnpm test && pnpm build
```

### ComfyUI 环境依赖

ATELIER 渲染与拆件功能依赖独立运行的 ComfyUI 中已就绪以下节点与模型（本地三图试穿模型清单详见 [docs/comfyui-local.md](docs/comfyui-local.md)）：
- **生图主工作流**：`Qwen-Image-Edit`（GGUF / FP8）+ 4-step Lightning LoRA（试穿 / 3D 套装 / 全身底图共用底座）
- **抠图拆件**：`InspyrenetRembg`（用于服装透明抠图与白底标准化）
- **姿态骨骼锁定**：`comfyui_controlnet_aux` 中的 `DWPreprocessor`（用于对 3D 深度图提取彩色人体骨架）

---

## 文档导航

| 文档 | 内容说明 |
| --- | --- |
| [操作手册 USER-GUIDE.md](docs/USER-GUIDE.md) | 从首次配置、身材捏人、手机拍照录入、搭配合成到后台排队试穿与 PWA 安装的完整使用指南 |
| [部署指南 deployment-fnos.md](docs/deployment-fnos.md) | Docker Compose / FNOS 单镜像部署、环境变量、PWA / 局域网摄像头权限说明与验收步骤 |
| [ComfyUI 本地部署](docs/comfyui-local.md) | Qwen Image Edit 2509 模型清单、目录放置与本地调试说明 |
| [ATELIER 实机标定记录](docs/comfyui-atelier-calibration.md) | ComfyUI 实机标定的 3D 套装、2:3 全身底图与 DWPose 骨骼对比实测记录 |
| [工作流参数与任务追踪](docs/comfyui-workflow-parameters.md) | [任务追踪与恢复](docs/comfyui-task-tracking.md) · [图库发布清单](docs/catalog-release-plane.md) |

---

## Agent 技能（Skills）与 原生插件

- **ComfyUI 原生自定义节点（`comfyui_plugin/`）**：克隆本仓库至 `ComfyUI/custom_nodes/ai-pose-gallery-zh` 后，右键菜单「AI角色三合一参考图集」提供 `PoseGalleryNode`、`CostumeGalleryNode`、`PortraitGalleryNode`、`CharacterRecipeNode` 4 个可视化选图节点。
- **Agent Skills（`skills/`）**：内置 9 套 `SKILL.md` 格式技能目录，方便 AI Agent 检索姿势、现实/二次元服装与人像参考。

---

## 免责声明与版权说明

1. **合法合规与学习用途**：本项目（前端工作台、后端服务、ComfyUI 插件及工作流）仅限个人学习、人体动态研究与合规创意创作使用，严禁用于任何违法违规内容或未经授权的真人肖像换脸与隐私侵害；使用者对其上传素材与生成内容承担全部责任。
2. **NSFW（18+）安全模式**：图库内含少量成人向参考分类，系统默认启用安全模式隐藏；安全模式开关已收敛于「偏好设置」，未满 18 周岁严禁开启。
3. **数据来源归属与开源协议**：原有姿势、现实服装与 CC0 人像数据归原作者 **ギア（@giaaibusi）** 所有；440 套二次元服装源自 **たき AI（@taki_auto）** [CharaDB](https://charadb-2fi.pages.dev/)（[LICENSE](https://github.com/taki-ttt/charadb/blob/main/LICENSE)）；57 套中国历代服饰参考源自 wquguru（CC0）；禁止提取图库图片倒卖。应用代码以 [MIT 协议](LICENSE) 开源（不覆盖 `img/`、`thumbs/`、`data/` 中的原始素材）。
