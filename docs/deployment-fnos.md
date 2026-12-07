# Docker 单镜像部署与 FNOS 运维指南

本项目的 Docker 发布产物是一个单镜像多进程应用容器，同时包含：

- **Nginx**：提供前端 Vite 构建静态资源（含 PWA `manifest.webmanifest`、图标资产），反代 `/api/` 到同容器 Node 业务服务，反代 `/comfy/` 到独立 ComfyUI 服务；
- **Node 业务服务（`server/dist/main.js`）**：提供 SQLite（WAL）持久化、内容寻址 `/data/assets` 存储、衣橱 3 层 Meta 与智能拆件、天气/多轮穿搭推荐、身材捏人与全身底图生成、串联调度 `RenderService` 及算力账本；
- **ComfyUI 保持独立 GPU 容器**：应用镜像不会自启或修改 ComfyUI 容器，也不捆绑模型文件与节点源码。

---

## 1. 镜像地址与本地构建

GitHub Actions 会在推送分支与发布 `v*` 标签时自动构建并推送 `linux/amd64` 镜像：

```text
ghcr.io/baiyz0825/ai-pose-gallery-zh:latest
ghcr.io/baiyz0825/ai-pose-gallery-zh:<branch>
ghcr.io/baiyz0825/ai-pose-gallery-zh:<short-sha>
```

本地手动构建：

```bash
docker build --build-arg VITE_COMFYUI_BASE_URL=/comfy -t ai-pose-gallery:local .
```

`VITE_COMFYUI_BASE_URL` 默认为 `/comfy`，生产运行时通过环境变量 `COMFYUI_URL` 指定外部或同网络 ComfyUI 地址，浏览器无需直连 ComfyUI。

---

## 2. Docker Compose / FNOS 部署模板

与已有 ComfyUI 服务共网互联（以 Compose 服务名 `comfyui` 为例）：

```yaml
services:
  pose-gallery:
    image: ghcr.io/baiyz0825/ai-pose-gallery-zh:latest
    container_name: ai-pose-gallery
    restart: unless-stopped
    ports:
      - "${PORT:-5173}:80"
    volumes:
      - ./ai-pose-gallery/data:/data
    environment:
      COMFYUI_URL: ${COMFYUI_URL:-http://comfyui:8188}
      COMFYUI_API_KEY: ${COMFYUI_API_KEY:-}
    networks:
      - comfyui

networks:
  comfyui:
    external: true
    name: ${COMFYUI_NETWORK:-comfyui_default}
```

### 常用环境变量说明

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `COMFYUI_URL` | `''` | ComfyUI 内网访问地址（例如 `http://comfyui:8188`）；同时注入 Nginx `/comfy/` 与业务节点 |
| `COMFYUI_API_KEY` | `''` | 如 ComfyUI 前置网关启用了鉴权 Token，通过此项安全传递，永不暴露给前端 |
| `BUSINESS_DB_PATH` | `/data/business.sqlite` | 业务 SQLite 数据库持久化路径 |
| `BUSINESS_ASSETS_ROOT` | `/data/assets` | 用户上传图、抠图、全身底图与试穿成片存储目录 |
| `BUSINESS_CATALOG_ROOT` | `/app/catalog` | 容器内只读内置图库（姿势/深度/服装/人像） |

### 首次启动与日常无感升级

```bash
mkdir -p ai-pose-gallery/data
docker compose pull pose-gallery
docker compose up -d pose-gallery
```

仅更新应用自身而不干扰正在运行或缓存显存的 ComfyUI 容器：

```bash
docker compose pull pose-gallery && docker compose up -d --no-deps pose-gallery
```

---

## 3. ComfyUI 节点与工作流前置要求

ATELIER 后端工作流在 ComfyUI 容器内需要以下模型与扩展节点可用（本地三图试穿模型细节见 [comfyui-local.md](comfyui-local.md)，实测标定记录见 [comfyui-atelier-calibration.md](comfyui-atelier-calibration.md)）：

| 功能 | 对应工作流 | 所需主要模型与自定义节点 |
| --- | --- | --- |
| **真人 AI 试穿** | `qwen_image_edit_2509_3img_gguf.api.json` | Qwen-Image-Edit 底座 + 4-step Lightning LoRA；开启 DWPose 锁姿时需 `DWPreprocessor`（来自 `comfyui_controlnet_aux`） |
| **2:3 全身底图生成** | `atelier_avatar_generate.api.json` | 同 Qwen-Image-Edit 4-step 底座，输出 `832×1248` |
| **3D 立体套装合成** | `atelier_outfit_synthesize.api.json` | 同 Qwen-Image-Edit 4-step 底座，输出 `832×1248` |
| **衣橱透明抠图拆件** | `InspyrenetRembg` 动态工作流 | 需在 ComfyUI 安装 `InspyrenetRembg` 透明背景抠图节点 |

---

## 4. 上线后健康检查与浏览器验收

```bash
# 容器健康检查
docker inspect -f '{{.State.Health.Status}}' ai-pose-gallery

# 接口与 PWA 资源检查（将 <NAS_HOST> 替换为实际局域网 IP 或域名）
curl -fsS http://<NAS_HOST>:5173/healthz
curl -fsS http://<NAS_HOST>:5173/api/settings
curl -fsS http://<NAS_HOST>:5173/api/catalog/manifest
curl -fsS http://<NAS_HOST>:5173/manifest.webmanifest
curl -fsS http://<NAS_HOST>:5173/comfy/system_stats
```

### 浏览器端核心验收点
1. **桌面与移动端零报错、零横向溢出**：访问 `/compose`、`/wardrobe`、`/inspiration`、`/studio`、`/poses`、`/settings` 确认 Console 无异常且 Network 中无非预期 4xx/5xx；
2. **后台排队配置与主题同步**：`/api/settings` 默认返回 `"renderDispatchMode":"background"`；切换浅色白天 / 深色夜间后，移动端状态栏与顶部导航保持无断层沉浸配色；
3. **局域网 HTTP 与手机相机说明**：
   - 在局域网纯 `http://` 访问时，移动端（iOS/Android）点击「拍照录入 / 拍照自拍」会调用 `<input type="file" capture>` 拉起原生系统相机；
   - 桌面浏览器处于 `http://`（非 HTTPS/localhost）时出于 W3C 安全限制会禁用 `getUserMedia`，应用会自动隐藏网页摄像头流而直接使用本地文件/拖拽选图，不会报错；若配置了 HTTPS 反向代理，则桌面端也可启用实时摄像头拍照窗口。

---

## 5. 最新应用界面展示

| 桌面端（浅色）：搭配台 & AI 试穿室 | 桌面端（深色）：身材捏人与偏好设置 |
| :---: | :---: |
| ![搭配台](screenshots/pc-compose-light.png) ![试穿室](screenshots/pc-studio-light.png) | ![身材捏人](screenshots/pc-settings-dark.png) |

| 移动端（浅色）：我的衣橱 | 移动端（深色）：搭配台 & 灵感日历 |
| :---: | :---: |
| ![移动端衣橱](screenshots/mob-wardrobe-light.png) | ![移动端搭配台](screenshots/mob-compose-dark.png) ![移动端灵感](screenshots/mob-inspiration-dark.png) |
