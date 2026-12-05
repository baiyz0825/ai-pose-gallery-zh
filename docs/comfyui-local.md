# 本地 ComfyUI 三图合成（Qwen Image Edit 2509）

人像（图1：脸与身份）+ 服装（图2：款式、材质、颜色）+ 姿势（图3：动作与构图）→ 一张合成人物图。

## 所需模型（ComfyUI 官方 Comfy-Org/Qwen-Image_ComfyUI 仓库）

| 用途 | 文件 | 目录 | 大小 |
| --- | --- | --- | --- |
| 扩散模型 | `Qwen-Image-Edit-2509-Q4_K_M.gguf` | `models/unet` 或 `models/diffusion_models` | 以模型发布页为准 |
| 文本/视觉编码器 | `Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf` | `models/clip` 或 `models/text_encoders` | 以模型发布页为准 |
| VAE | `qwen_image_vae.safetensors` | `models/vae` | 约 254 MB |
| 4 步加速 LoRA（2509 专用） | `Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors` | `models/loras` | 以模型发布页为准 |

GGUF workflow 使用 `UnetLoaderGGUF` 和 `CLIPLoaderGGUF`，因此需要已安装并启用提供这些节点的 ComfyUI-GGUF custom node。业务镜像不会安装它；请在授权的 ComfyUI 容器中自行准备，并通过 workflow checker 检查节点与文件名。

## 工作流

`src/workflows/qwen_image_edit_2509_3img.api.json`（API 格式，可直接 `POST /prompt`，也可在合成台「导出 .json」）。

- `UNETLoader → LoraLoaderModelOnly(Lightning) → ModelSamplingAuraFlow(shift=3) → CFGNorm → KSampler(4 步, cfg=1, euler/simple)`，与官方模板一致。
- 三张图都送入 `TextEncodeQwenImageEditPlus`（视觉语言理解，按「图1/图2/图3」指代）。
- **只有人像和服装**通过 `ReferenceLatent` 作为像素级参考；姿势图只用于语义理解。
  实测如果把线稿人偶姿势图也作为像素参考，生成结果会照搬人偶的关节球和分块线条。
- 输出尺寸按姿势图比例缩放到约 1 MP（节点 10 的 `megapixels`）。
- cfg=1 时反向提示词不生效，「不要文字/水印」等要求写在正向提示词里。

旧的 Qwen-Image 2.1 预设仍保留，但需要另行安装 2.1 模型；合成台在提交前会检测并列出缺失的模型文件。

## 手动配置与本地可选连接

ComfyUI 是独立计算节点。业务服务不会自动启动 ComfyUI，也不会下载或安装模型、节点或工作流。请先由用户自行运行已准备好的 ComfyUI，再在设置页填写同一个服务地址。

远程部署时，使用用户自己的 `COMFYUI_URL`。在 FNOS 的现有 Compose 中，应用和 ComfyUI 共享 `comfyui_default` 网络时配置为 `COMFYUI_URL=http://comfyui:8188`；仓库不需要把 ComfyUI 合并进应用镜像。Docker Compose 中未设置该变量时，渲染接口返回 `503 CONFIGURATION_REQUIRED`。

Docker 单镜像应用、GHCR 标签、`/data` 持久化和 FNOS 部署步骤见 [docs/deployment-fnos.md](deployment-fnos.md)。

本地 ComfyUI 也可以使用同一配置地址连接。例如本地开发时显式配置可选同源代理：

```bash
COMFYUI_URL=http://127.0.0.1:8188 \
VITE_COMFYUI_BASE_URL=/comfy \
corepack pnpm dev
```

`/comfy` 只是一条可选代理路径，代理目标来自用户提供的 `COMFYUI_URL`；未配置时页面显示“未配置地址”或连接失败。直连远程地址时，按 ComfyUI 部署方式配置 CORS，例如使用 `--enable-cors-header "<网页的来源>"`。

工作流 JSON、模型文件和 ComfyUI 进程均由用户自行管理。

## 显存与速度（RTX 4070 SUPER 12 GB / 32 GB 内存实测）

- 首次生成约 50 秒（含加载模型），之后每张约 25–30 秒。
- 20 GB 的 fp8 模型超过 12 GB 显存，ComfyUI 会自动部分卸载到内存，无需额外设置。
- 8 GB 显卡：把节点 10 的 `megapixels` 调到 0.6，关闭其他占用显卡的程序；显存不足时合成台会提示并调用 `/free` 释放显存。

## 已知限制

- 个别随机种子会在角落生成无意义的“标志”文字，换一个种子重新生成即可。
- 服装名称与图片不一致时（如名称写“牛仔”但图中是粉色），以图片为准，但不能保证每次都正确。
