# ComfyUI API 工作流静态工具

仓库提供两个只处理本地文件的工具。它们不会调用 ComfyUI，也不会提示上传、安装、下载或启动服务。

## 检查 API JSON

```sh
python3 -I scripts/check_comfyui_workflow.py \
  src/workflows/qwen_image_edit_2509_3img.api.json
```

检查器确认输入是有效的 ComfyUI API JSON，并检查：

- 前三个 `LoadImage` 的元数据顺序为人像、服装、姿势；
- 正向文本节点、采样器和 `SaveImage`；
- loader 的 class 与模型文件名字段；
- 可选的精确模型名约束。

缺少必需的节点结构报告 `FAIL` 并返回 1。缺少角色或模型名称等必需元数据报告 `BLOCKED` 并返回 2。检查器只读源文件。

例如，要求工作流使用指定模型：

```sh
python3 -I scripts/check_comfyui_workflow.py workflow.api.json \
  --required-unet-name qwen_image_edit_2509_fp8_e4m3fn.safetensors
```

## 安全导入副本

导入命令必须同时给出源文件和目标文件。它先执行同样的检查，通过后才把格式化 JSON 原子复制到目标路径：

```sh
python3 -I scripts/import_comfyui_workflow.py \
  workflow.api.json \
  /path/to/approved/workflow.api.json
```

目标父目录可以不存在，工具会创建它。源文件不会被改写；检查失败时不会创建目标文件。目标路径必须明确指定，不能省略，也不能与源文件相同。

运行针对工具行为的测试：

```sh
python3 -I scripts/test_comfyui_workflow.py
```
