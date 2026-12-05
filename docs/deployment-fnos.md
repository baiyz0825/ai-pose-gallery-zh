# Docker 单镜像部署与 FNOS

本项目的 Docker 发布物是一个应用镜像，包含两个进程：

- Nginx 提供 React 静态文件，并代理 `/api/` 到同容器的 business Node 服务；
- Nginx 代理 `/comfy/` 到外部 ComfyUI；
- business 服务提供 SQLite、用户资产、Outfit/wardrobe、渲染任务和 provenance API。

ComfyUI 保持独立容器。应用镜像不会启动 ComfyUI，不会安装 custom nodes，不会下载模型，也不会修改现有 workflow。

## 镜像与构建

GitHub Actions 在默认分支、其他分支、`v*` 标签和手动触发时构建并发布：

```text
ghcr.io/baiyz0825/ai-pose-gallery-zh:latest
ghcr.io/baiyz0825/ai-pose-gallery-zh:<branch>
ghcr.io/baiyz0825/ai-pose-gallery-zh:<short-sha>
ghcr.io/baiyz0825/ai-pose-gallery-zh:<semver>
```

`latest` 只跟随默认分支。构建目标是 `linux/amd64`。镜像内的 `/app/catalog` 是随发布版本打包的只读 catalog；运行时用户数据库和生成资产位于 `/data`。

本地构建：

```bash
docker build --build-arg VITE_COMFYUI_BASE_URL=/comfy -t ai-pose-gallery:local .
```

前端的 `VITE_COMFYUI_BASE_URL` 是构建期参数，默认 `/comfy`。生产环境只需要在运行时设置 `COMFYUI_URL`，浏览器不需要知道 ComfyUI 的真实地址。

## 使用已有 ComfyUI 的 Compose

在已有 ComfyUI Compose 项目中，应用服务应加入同一个 Docker 网络。当前 FNOS Compose 的服务名是 `comfyui`，因此容器内 endpoint 是：

```env
COMFYUI_URL=http://comfyui:8188
```

根目录的 `docker-compose.yml` 是对应模板：

```yaml
services:
  pose-gallery:
    image: ghcr.io/baiyz0825/ai-pose-gallery-zh:latest
    ports:
      - "${PORT:-80}:80"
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

在 FNOS 上，Compose 文件位于 `/vol2/1000/DockerData/comfyui/docker-compose.yaml`，所以绑定挂载：

```text
/vol2/1000/DockerData/comfyui/ai-pose-gallery/data:/data
```

这个目录只保存业务 SQLite、用户上传的引用和生成结果，不复用 ComfyUI 的 `models`、`input`、`output`、`user` 或 `custom_nodes` 目录。

首次部署：

```bash
cd /vol2/1000/DockerData/comfyui
mkdir -p ai-pose-gallery/data
export COMFYUI_URL=http://comfyui:8188
export COMFYUI_NETWORK=comfyui_default
docker compose pull pose-gallery
docker compose up -d pose-gallery
docker compose ps
```

如果宿主机的 80 端口已被占用，可以设置 `PORT=5173` 或其他未占用端口。若继续使用当前 FNOS 配置的 `5173:80`，访问地址是 `http://192.168.9.205:5173`。

## 检查部署

```bash
curl -fsS http://192.168.9.205:5173/healthz
curl -fsS http://192.168.9.205:5173/api/wardrobe/items
curl -fsS http://192.168.9.205:5173/api/catalog/manifest
curl -fsS http://192.168.9.205:5173/comfy/system_stats
```

浏览器检查 `/wardrobe` 和 `/studio`，同时确认 DevTools Console 没有错误、Network 中 `/api/*` 与 `/comfy/*` 没有 4xx/5xx。HTTP 200 或拿到 `prompt_id` 只表示接口连通；Qwen 生成仍需检查人像身份、服装迁移、姿势、全身结构、手部、腿部连续性、文字和水印。

## 为什么选择一个应用镜像

UI 与 business 之前可以拆成两个镜像，优点是进程隔离、独立发布和独立扩缩容。FNOS 单机部署更看重一个 Compose 服务、一个版本号和一个持久化目录，因此当前发布采用一个应用镜像。Nginx 与 Node 由 `dumb-init` 管理，分别负责静态/API 代理和 business 服务。

这个合并只合并应用的 UI 与 business 进程，ComfyUI 仍然是独立 GPU 服务。合并镜像不会把 GPU、模型和 custom nodes 打进应用镜像，也不会改变 ComfyUI 的生命周期。

## 截图

仓库中的界面截图用于说明当前交互布局：

- [画廊总览](preview.jpg)：姿势、服装、人像入口和统一检索；
- [合成台](studio.jpg)：三图参考、业务渲染和 ComfyUI 配置入口；
- [移动端](mobile.jpg)：小屏幕下的导航与卡片布局；
- [FNOS 合成台](fnos-studio.png)：实际 `192.168.9.205:5173/studio` 验收截图；
- [FNOS 衣橱](fnos-wardrobe.png)：实际 `192.168.9.205:5173/wardrobe` 验收截图。

FNOS 验收时 `/wardrobe` 的业务衣橱为空是正常状态，表示持久化数据目录尚未导入 wardrobe 资产；页面与 `/api/wardrobe/items` 仍应正常返回。截图是 UI 参考，不替代后续部署的浏览器级验收。
