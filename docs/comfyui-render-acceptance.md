# ComfyUI + Qwen Image Edit 2509 真实 GPU 验收

这份手册用于在有真实 GPU、ComfyUI 和 Qwen Image Edit 2509 模型的机器上执行一次可追溯的业务闭环。它覆盖业务 server、ComfyUI、浏览器 UI 和 `scripts/gpu-render-smoke.sh` 的 HTTP 验收。

验收状态使用以下三种值：

- `PASS`：smoke 脚本完成任务、确认 ComfyUI 历史与输出、确认业务 server 创建了 generated asset，并成功读取该 asset 内容。
- `BLOCKED`：机器没有 GPU、模型或服务没有准备好、依赖命令缺失，或者无法连接真实环境。报告中必须保留 `BLOCKED`，不能改写成 `PASS`。
- `FAIL`：任务执行或契约校验失败。

任务失败、输出为空、输入资产错误、结果内容不可读或契约不一致都记为 `FAIL`。`BLOCKED` 不表示任务失败，也不表示已经生成图片。

## 1. 版本、端口和前提

### 服务端口

| 组件 | 地址 | 说明 |
| --- | --- | --- |
| ComfyUI HTTP | 由 `COMFYUI_ORIGIN` 显式配置 | 独立的远程 GPU 计算节点，提供 `/system_stats`、`/prompt`、`/history`、`/queue`、`/view` 和 `/upload/image` |
| business server | `http://127.0.0.1:8787` | `/healthz` 与 `/api/render/*` |
| Vite UI | `http://127.0.0.1:5173` | `/studio` 页面；smoke 脚本不依赖浏览器 |

ComfyUI 默认是远程独立节点，没有安全的隐式本机地址。必须显式设置 `COMFYUI_ORIGIN`；缺失时脚本输出 `CONFIGURATION_REQUIRED` 并以 `BLOCKED` 退出。本地 Docker 或本机 ComfyUI 可以作为用户自行部署后的地址，例如 `http://127.0.0.1:8188`，但本项目不会自动安装、启动或编排 ComfyUI。

脚本默认只读下列环境变量。`BUSINESS_API_ORIGIN` 有本地默认值，`COMFYUI_ORIGIN` 没有默认值：

```sh
BUSINESS_API_ORIGIN=http://127.0.0.1:8787
COMFYUI_ORIGIN=https://<your-remote-comfyui-origin>
WARDROBE_ASSET_ID=...
PORTRAIT_ASSET_ID=...
POSE_ASSET_ID=...
WORKFLOW_JSON_FILE=src/workflows/qwen_image_edit_2509_3img.api.json
PROMPT='保持人物身份，把图2服装穿到图1人物身上，按图3姿势构图；输出干净的写实人物图。'
# 可选：显式要求 workflow 中的模型名与此值完全一致
# REQUIRED_UNET_NAME=qwen_image_edit_2509_fp8_e4m3fn.safetensors
```

脚本只发送 HTTP 请求，不读取或输出任何 API key，也不会把 API key 放到样例命令、URL 或日志中。远程 ComfyUI 若启用了鉴权，应使用验收专用的可访问地址或按部署方式配置网关；本脚本不会猜测鉴权协议。

### ComfyUI 与模型

准备一个包含 Qwen Image Edit 2509 的 ComfyUI 实例。当前默认 FP8 工作流依赖 ComfyUI `0.3.60` 以上的内置节点；项目已有记录的实测版本为 `0.43.0`。实际验收时记录：

```sh
: "${COMFYUI_ORIGIN:?CONFIGURATION_REQUIRED: set COMFYUI_ORIGIN to the remote ComfyUI HTTP origin}"
curl -sS "$COMFYUI_ORIGIN/system_stats" | jq .
curl -sS "$COMFYUI_ORIGIN/object_info/UNETLoader" | jq .
```

脚本从 `WORKFLOW_JSON_FILE` 找到第一个模型加载节点，并按该节点的 class 查询对应的 `/object_info/<class_type>`，再校验 workflow 实际引用的 `unet_name`。默认 FP8 workflow 使用 `UNETLoader` 和 `qwen_image_edit_2509_fp8_e4m3fn.safetensors`。GGUF preset 必须显式选择 `src/workflows/qwen_image_edit_2509_3img_gguf.api.json`，使用 `UnetLoaderGGUF` 和 `Qwen-Image-Edit-2509-Q4_K_M.gguf`，并在节点 8 使用 `CLIPLoaderGGUF`、`Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf` 和 `type=qwen_image`；部署还必须安装提供这两个 GGUF loader 的 custom node，并把对应模型放在 ComfyUI 模型目录中。脚本不会在两个 preset 之间自动 fallback。

`REQUIRED_UNET_NAME` 是可选的显式一致性约束；设置后必须与 workflow 实际引用的模型名完全相同。模型缺失、对应 loader 信息不可用、workflow loader 与显式约束不一致或无法确认时，脚本输出包含实际 loader class/model 的 `BLOCKED` 并以退出码 `2` 结束，随后不会创建 recipe/task，也不会提交 `/prompt`。脚本不会自动下载或安装模型。

必须确认远程节点确实有可用 GPU 和显存。只有看到真实 GPU、模型加载成功并完成一次真实采样，才能报告 `PASS`。没有 GPU、驱动不可用、模型只放在 CPU 或无法加载时报告 `BLOCKED`。

Qwen Image Edit 2509 的文件前提如下：

| 用途 | 文件 | ComfyUI 目录 |
| --- | --- | --- |
| 默认 FP8 扩散模型 | `qwen_image_edit_2509_fp8_e4m3fn.safetensors` | `models/diffusion_models` 或 `models/unet` |
| 默认 FP8 文本/视觉编码器 | `qwen_2.5_vl_7b_fp8_scaled.safetensors` | `models/text_encoders` |
| GGUF 扩散模型 | `Qwen-Image-Edit-2509-Q4_K_M.gguf` | `models/diffusion_models` 或 `models/unet` |
| GGUF 文本/视觉编码器 | `Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf` | `models/text_encoders` |
| VAE | `qwen_image_vae.safetensors` | `models/vae` |
| 4 步 Lightning LoRA | `Qwen-Image-Edit-2509-Lightning-4steps-V1.0-bf16.safetensors` | `models/loras` |

工作流必须是 API 格式，至少包含三个 `LoadImage` 节点、一个 `TextEncodeQwenImageEditPlus` 正向节点和最终 `SaveImage` 节点。默认文件是 `src/workflows/qwen_image_edit_2509_3img.api.json`。smoke 脚本按 workflow JSON 中节点 key 的顺序，把前三个 `LoadImage` 绑定为人像、服装、姿势，并把 `PROMPT` 写入 `TextEncodeQwenImageEditPlus` 节点；请保持这三个节点的顺序为 portrait、wardrobe、pose。

远程官方验证过的 GGUF 兼容三图链路使用 `src/workflows/qwen_image_edit_2509_3img_gguf.api.json`：图 1 人像、图 2 服装、图 3 姿势进入 `TextEncodeQwenImageEditPlus`，再经两个 `ReferenceLatent` 组合后采样，实测输出为 `880x1184` 且视觉正常。该 preset 的节点 8 必须保持 `CLIPLoaderGGUF`、`Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf`、`type=qwen_image` 的组合；缺少对应 loader 或模型时应报告 `BLOCKED`。

### 业务 server 和 UI

在仓库根目录安装依赖并启动 UI：

```sh
corepack pnpm install
corepack pnpm dev
```

在另一个终端启动 business server。业务端口默认是 `8787`；把远程 ComfyUI 地址显式传给 server：

```sh
corepack pnpm --dir server install
COMFYUI_ORIGIN=https://<your-remote-comfyui-origin>
BUSINESS_PORT=8787 COMFYUI_URL="$COMFYUI_ORIGIN" \
  corepack pnpm --dir server start
```

`COMFYUI_ORIGIN` 和 server 的 `COMFYUI_URL` 应指向同一个用户自行维护的远程节点。不要在本手册中加入自动启动本地 Docker/ComfyUI 的 compose 步骤。打开 `http://127.0.0.1:5173/studio`，确认 UI 能加载并显示连接状态。UI 启动成功不代表 GPU 验收成功；smoke 脚本仍必须完成真实任务。

## 2. 准备三份资产

需要三个已经写入 business server 资产库、内容可读取的图像资产：

- `PORTRAIT_ASSET_ID`：人像参考，`kind=reference`。
- `WARDROBE_ASSET_ID`：服装参考，`kind=wardrobe`。
- `POSE_ASSET_ID`：姿势参考，`kind=reference`。

三份内容都必须是可解码的 PNG、JPEG 或 WebP。人像应包含脸部和身份信息；服装图应清楚展示整套服装和配饰；姿势图应清楚展示动作和构图。姿势图可以是项目现有的标准姿势参考图，不能用包含关键点文字或损坏的占位文件。

当前 server 对资产提供读取接口，没有在本验收手册中临时增加上传或数据库写入接口。请使用部署已有的资产导入流程把文件写入业务资产库；项目提供的 legacy 导入命令可用于导入历史参考图：

```sh
corepack pnpm --dir server migrate:legacy -- \
  --source-root /path/to/legacy-assets \
  --db /data/business.sqlite \
  --assets-root /data/assets
```

导入后从 `/api/assets` 找到 ID，并确认每个 ID 的 `kind` 与内容都正确。若部署的导入流程只产生 `reference`，不要把服装图伪装成 `wardrobe`；请使用能写入正确 kind 的正式资产导入流程，然后再继续验收。

逐个检查资产：

```sh
curl -sS "$BUSINESS_API_ORIGIN/api/assets/$PORTRAIT_ASSET_ID" | jq .
curl -sS "$BUSINESS_API_ORIGIN/api/assets/$WARDROBE_ASSET_ID" | jq .
curl -sS "$BUSINESS_API_ORIGIN/api/assets/$POSE_ASSET_ID" | jq .

curl -sS "$BUSINESS_API_ORIGIN/api/assets/$PORTRAIT_ASSET_ID/content" -o /tmp/portrait.bin
curl -sS "$BUSINESS_API_ORIGIN/api/assets/$WARDROBE_ASSET_ID/content" -o /tmp/wardrobe.bin
curl -sS "$BUSINESS_API_ORIGIN/api/assets/$POSE_ASSET_ID/content" -o /tmp/pose.bin
```

三个响应都必须是非空图像内容。脚本会再次检查 kind、下载内容，并通过 ComfyUI `/upload/image` 上传到本次验收的 input 目录；脚本退出时删除临时文件，ComfyUI input 目录中的 `gpu-smoke-*` 文件按清理步骤删除。

## 3. 先做服务检查

不要在服务或 GPU 未准备好时提交任务：

```sh
curl -sS "$BUSINESS_API_ORIGIN/healthz" | jq .
curl -sS "$COMFYUI_ORIGIN/system_stats" | jq .
```

business server 应返回包含 `data.status == "ok"` 的 JSON。ComfyUI `/system_stats` 应返回 JSON 对象，并且系统信息中应能对应到实际 GPU。服务不可达或 GPU 不存在时停止并报告 `BLOCKED`。

## 4. 安全创建 recipe 和 task

HTTP API 的成功响应都包在 `data` 中。recipe 请求要求 `name` 和 `recipe`，输入可以引用资产；task 请求要求 `recipeId` 和 API workflow 对象，且必须带 `Idempotency-Key`。

下面是安全的 recipe 样例。样例不包含 API key：

```sh
curl -sS -X POST "$BUSINESS_API_ORIGIN/api/render/recipes" \
  -H 'content-type: application/json' \
  --data @recipe.json | jq .
```

`recipe.json` 的结构应类似：

```json
{
  "name": "qwen-2509-gpu-acceptance",
  "version": 1,
  "recipe": {
    "acceptance": "ComfyUI Qwen Image Edit 2509",
    "prompt": "保持人物身份，把图2服装穿到图1人物身上，按图3姿势构图；输出干净的写实人物图。"
  },
  "inputs": [
    { "inputKind": "portrait", "assetId": "<portrait-id>", "position": 0 },
    { "inputKind": "wardrobe", "assetId": "<wardrobe-id>", "position": 1 },
    { "inputKind": "pose", "assetId": "<pose-id>", "position": 2 }
  ]
}
```

保存 recipe 响应中的 `.data.id` 为 `RECIPE_ID`。随后读取 API workflow，把提示词写入正向节点后提交 task。`Idempotency-Key` 应由调用方随机生成，并在重放时原样保留：

```sh
IDEMPOTENCY_KEY="gpu-acceptance-$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
jq --arg prompt "$PROMPT" \
  'with_entries(if .value.class_type == "TextEncodeQwenImageEditPlus" then .value.inputs.prompt = $prompt else . end)' \
  "$WORKFLOW_JSON_FILE" > /tmp/qwen-2509-workflow.json

jq -n --arg recipeId "$RECIPE_ID" --arg prompt "$PROMPT" \
  --argfile workflow /tmp/qwen-2509-workflow.json \
  '{recipeId:$recipeId, workflow:$workflow, inputs:[], metadata:{prompt:$prompt, acceptance:"gpu-render-smoke"}}' > /tmp/render-task.json

curl -sS -X POST "$BUSINESS_API_ORIGIN/api/render/tasks" \
  -H 'content-type: application/json' \
  -H "Idempotency-Key: $IDEMPOTENCY_KEY" \
  --data @/tmp/render-task.json | tee /tmp/render-task-first.json | jq .
```

取 `.data.task.id` 为 `TASK_ID`。用完全相同的 body 和 `Idempotency-Key` 再发一次请求，`.data.task.id` 必须与第一次相同：

```sh
curl -sS -X POST "$BUSINESS_API_ORIGIN/api/render/tasks" \
  -H 'content-type: application/json' \
  -H "Idempotency-Key: $IDEMPOTENCY_KEY" \
  --data @/tmp/render-task.json | jq -r '.data.task.id'
```

如果同一 key 搭配不同 body，预期是 `409` 并返回幂等冲突。不要为了“确认”而换 key 重发；服务端已经可能接受了 ComfyUI `/prompt`。

## 5. 从 `/prompt` 到 generated asset 的验收链路

server 创建 task 后只向 ComfyUI 提交一次 `/prompt`，保存返回的 `prompt_id` 为 `job.externalJobId`。后续恢复使用原 task 和原 prompt，不重新提交 `/prompt`。

按以下顺序检查，记录响应时间、HTTP 状态和 task ID：

1. `GET /api/render/tasks/:taskId`：确认 task、Comfy job 和 `externalJobId`。
2. `POST /api/render/tasks/:taskId/reconcile`：server 查询 ComfyUI `/history/:promptId`；history 尚未落盘时查询 `/queue`，区分 pending/running。
3. ComfyUI `/history/:promptId`：完成后应有 `status.status_str=success` 或 `status.completed=true`，并含最终 output 图片。
4. ComfyUI `/queue`：任务未完成时用于确认它仍在 `queue_pending` 或 `queue_running`；不能通过队列总数推断当前任务。
5. ComfyUI `/view?filename=...&subfolder=...&type=output`：读取 history 中的最终 output，不能使用 `temp` 图片作为成功结果。
6. `GET /api/render/tasks/:taskId/results`：必须有至少一个 result，且其 `status=succeeded` 和 `assetId` 非空。
7. `GET /api/assets/:assetId/content`：读取 result 的 generated asset，响应必须是非空图像内容。
8. 再次 `GET /api/render/tasks/:taskId`：确认最终 `data.task.status=succeeded`，并且结果仍然存在。

`renderService` 只接受 ComfyUI history 中 `type=output` 的合法图片，下载后按内容写入 `kind=generated` 资产。相同 output 的并发 reconcile 应只产生一个 result；可以在两个终端同时执行：

```sh
curl -sS -X POST "$BUSINESS_API_ORIGIN/api/render/tasks/$TASK_ID/reconcile" &
curl -sS -X POST "$BUSINESS_API_ORIGIN/api/render/tasks/$TASK_ID/reconcile" &
wait
curl -sS "$BUSINESS_API_ORIGIN/api/render/tasks/$TASK_ID/results" | jq .
```

两次响应都应最终指向同一个 succeeded result。结果内容读取通过业务 server 完成，不能仅凭 ComfyUI 返回的文件名判定验收成功。

## 6. unknown submission 的人工 attach/reconcile

如果 server 提交 `/prompt` 时连接中断或收到无法确认的响应，task 会保留为 `unknown_submission`，HTTP 通常是 `202`。这表示 ComfyUI 可能已经接受任务，绝不能自动再次调用 `/prompt`。

先从 ComfyUI 队列和 history 日志中找到实际的 `prompt_id`，再把它附加到原 task：

```sh
curl -sS "$COMFYUI_ORIGIN/queue" | jq .
curl -sS "$COMFYUI_ORIGIN/history" | jq 'keys'

curl -sS -X POST \
  "$BUSINESS_API_ORIGIN/api/render/tasks/$TASK_ID/reconcile" \
  -H 'content-type: application/json' \
  --data '{"promptId":"<known-prompt-id>"}' | jq .
```

也可以用 query 参数 `?promptId=<known-prompt-id>`，但 JSON body 更容易留存审计记录。若还需要 client ID，可同时传 `clientId`。attach 后继续使用同一个 task 调用 reconcile，直到 history、queue、view、generated asset 和 results 全部通过。

找不到 prompt ID 时保持 `BLOCKED`，保留 `TASK_ID` 和原始日志，等待人工判断。不要新建 recipe、换 idempotency key 或重新提交 `/prompt`。

## 7. smoke 脚本

脚本只使用 `curl` 和 `jq` 调用 HTTP API。business server 默认端口为 `8787`；远程 ComfyUI 地址必须显式提供：

```sh
BUSINESS_API_ORIGIN=http://127.0.0.1:8787 \
COMFYUI_ORIGIN=http://127.0.0.1:8188 \
REQUIRED_UNET_NAME=qwen_image_edit_2509_fp8_e4m3fn.safetensors \
WARDROBE_ASSET_ID=<wardrobe-id> \
PORTRAIT_ASSET_ID=<portrait-id> \
POSE_ASSET_ID=<pose-id> \
WORKFLOW_JSON_FILE=src/workflows/qwen_image_edit_2509_3img.api.json \
PROMPT='保持人物身份，把图2服装穿到图1人物身上，按图3姿势构图；输出干净的写实人物图。' \
sh scripts/gpu-render-smoke.sh
```

脚本行为：

- 先检查 `curl`、`jq` 和显式的 `COMFYUI_ORIGIN`；缺少远程地址输出 `CONFIGURATION_REQUIRED` 并以 `BLOCKED` 退出，再检查 business `/healthz`、ComfyUI `/system_stats` 和由 workflow 首个模型节点决定的 `/object_info/<class_type>`。脚本校验 workflow 实际引用的模型名；`REQUIRED_UNET_NAME` 仅是可选的显式一致性约束。模型缺失、loader 缺失或模型约束不一致时以包含 loader class/model 的 `BLOCKED` 退出 2，不创建 recipe/task，也不提交 `/prompt`；模型不会被自动下载或安装。通过模型前置检查后，脚本再检查三个资产 kind 和 workflow JSON。
- 从 business server 下载三份资产，通过 ComfyUI `/upload/image` 放入本次验收输入目录，并只在内存中改写 workflow 的前三个 `LoadImage` 文件名和正向 prompt。
- 用随机 `Idempotency-Key` 创建 recipe/task，并用同一 key 重放，检查 task ID 相同。
- 轮询 task 和 `/reconcile`；503 临时 reconcile 可以重试，unknown submission 只打印人工 attach 命令，绝不自动重试未知 `/prompt`。
- 验证 ComfyUI `/history`、`/queue`、`/view`，再验证非空 succeeded results 和 generated asset content。
- 异常退出时通过 stderr 打印 `TASK_ID`，供人工恢复。

退出码：`0` 为 `PASS`，`1` 为 `FAIL`，`2` 为 `BLOCKED`。脚本不会因为本机没有 GPU 而伪造成功。

## 8. 失败判定、日志与清理

### 失败判定

以下任一情况都不能报告 `PASS`：

- 缺少环境变量、`curl` 或 `jq`。
- business 或 ComfyUI 服务不可达，或 `/healthz`、`/system_stats` 响应不符合契约。
- 任何输入资产不存在、kind 不匹配、内容为空或 workflow 不是有效 API JSON。
- recipe/task HTTP 请求失败；相同 idempotency key 得到不同 task ID。
- task 为 `failed`、`cancelled`、`terminal_failure`，history 报错，或完成后没有合法 output 图片。
- `results` 为空、result 不是 `succeeded`、generated asset 不存在，或 `/api/assets/:id/content` 为空/不可读。
- unknown submission 没有找到可确认的 prompt ID。
- 机器没有真实 GPU、Qwen 模型缺失、节点缺失、OOM 或采样没有真实执行：这些记录为 `BLOCKED`，不得改为 `PASS`。

### 日志收集

保存以下信息，不保存任何 API key、Authorization header、完整带凭据 URL 或原始 secret：

- 验收日期、commit、GPU 型号、驱动/CUDA、ComfyUI 版本和 business server 配置的非敏感部分。
- `/system_stats` 的 GPU 摘要、`TASK_ID`、`prompt_id`、recipe ID、最终 task/result JSON。
- ComfyUI 启动终端中对应 prompt 的加载、采样、OOM 或节点异常日志。
- business server 启动终端中 task 创建、reconcile、asset 写入和错误日志。
- 脚本 stdout/stderr 和退出码；`BLOCKED` 必须原样保留。

### 清理

确认已经保存 task ID 和日志后：

1. 删除 ComfyUI input/output 目录中的 `gpu-smoke-portrait.*`、`gpu-smoke-wardrobe.*`、`gpu-smoke-pose.*` 和本次输出（若环境策略要求）。
2. 删除 `/tmp` 中的 `recipe.json`、workflow、task body、响应和下载的输入/输出文件。
3. 保留 business 数据库中的 recipe、task、result 和 generated asset，除非验收环境有专门的测试数据清理流程；先记录 ID 再清理。
4. 不要删除仍在运行或 unknown submission 的 task，也不要在未确认 prompt 状态时重启并重新提交。
5. 关闭 UI、business server 和 ComfyUI，或恢复原本的监听配置。
