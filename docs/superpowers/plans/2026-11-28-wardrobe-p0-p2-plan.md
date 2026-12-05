# Wardrobe P0–P2 基础闭环实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有 Docker + ComfyUI 插件部署链路上，交付一个可持久化、可验收的 Wardrobe P0–P2 闭环：单品/套装 CRUD、手动属性、图片安全存储、正式 `/wardrobe` 页面，以及套装封面作为 `CostumeItem` 接入现有 Studio。

**Architecture:** 保留现有 React/Vite/Worker/ComfyUI 架构，不在首期新增 Node.js/SQLite 或 Cloudflare D1/R2。Wardrobe 数据由 ComfyUI 插件提供本地单用户 API，JSON 使用临时文件替换与文件锁原子写入，图片落在插件持久卷的 `data/wardrobe`、`img/wardrobe`、`thumbs/wardrobe`。浏览器经现有 `/comfy` 同源代理访问 API；前端通过 `src/api/wardrobe.ts` 隔离 HTTP 契约，`/wardrobe` 路由只负责页面交互。套装使用单一封面图映射为现有 `CostumeItem`，不修改现有三图工作流。

**Tech Stack:** React 19, TypeScript, Vite, TanStack Router/Query, Tailwind 4, existing Radix/shadcn components, Python ComfyUI plugin routes, JSON file storage, Python standard-library locking/atomic writes, Vitest, Python unittest.

---

## 文件结构与职责

### 后端

- Create: `comfyui_plugin/wardrobe_models.py` — 单品、套装、属性、状态和 API payload 的纯数据校验函数；不依赖 ComfyUI。
- Create: `comfyui_plugin/wardrobe_store.py` — Wardrobe JSON 索引、原子写入、文件锁、ID 生成、图片文件路径和删除级联。
- Modify: `comfyui_plugin/routes.py` — 注册 Wardrobe 单品/套装 CRUD 路由；复用现有安全图片读取工具，不改变已有 catalogue/image 路由。
- Create: `comfyui_plugin/tests/test_wardrobe_models.py` — 字段校验、互斥规则和状态转换测试。
- Create: `comfyui_plugin/tests/test_wardrobe_store.py` — 原子写入、重载、删除级联和路径安全测试。
- Create: `comfyui_plugin/tests/test_wardrobe_routes_contract.py` — 以路由调用或契约级测试验证 HTTP 状态码和响应形状；测试不得启动真实 ComfyUI。

### 前端

- Create: `src/types/wardrobe.ts` — 与后端严格对应的单品、套装、属性、状态和请求类型。
- Create: `src/api/wardrobe.ts` — `/comfy/pose_character_atlas/wardrobe` API client；统一错误解析、FormData 上传和 JSON 请求。
- Create: `src/hooks/useWardrobe.ts` — TanStack Query 查询、变更 mutation 和 query invalidation。
- Create: `src/components/wardrobe/WardrobeCard.tsx` — 单品/套装卡片及状态标签。
- Create: `src/components/wardrobe/WardrobeFilters.tsx` — 搜索、类别、状态筛选。
- Create: `src/components/wardrobe/WardrobeEditor.tsx` — 手动属性编辑表单、草稿校验和保存/取消。
- Create: `src/components/wardrobe/OutfitComposer.tsx` — 五行槽位和互斥校验，生成套装草稿并保存。
- Create: `src/components/wardrobe/WardrobeDetailDialog.tsx` — 详情、编辑、删除、生成套装封面入口。
- Create: `src/routes/wardrobe.tsx` — 正式 `/wardrobe` 页面，桌面/移动布局遵循现有视觉 token。
- Modify: `src/routes/__root.tsx` — 增加衣橱主导航入口；保留已有导航顺序和移动底栏结构。
- Modify: `src/routes/studio.tsx` — 仅增加 Wardrobe 套装作为服装选择源的适配，不改变现有 provider 或三图请求。
- Create: `src/api/__tests__/wardrobe.test.ts` — API client 错误和 payload 测试。
- Create: `src/components/wardrobe/__tests__/OutfitComposer.test.tsx` — 五行约束和保存状态测试。
- Create: `src/routes/__tests__/wardrobe.test.tsx` — 页面空态、加载态、错误态和基础 CRUD 交互测试。

### 文档与配置

- Modify: `docs/comfyui-local.md` — 增加 Wardrobe 数据目录、挂载要求、API 路径和备份说明。
- Modify: `README.md` — 增加 `/wardrobe` 启动前提和 Docker 持久卷说明。
- Modify: `Dockerfile` 或同目录运行配置（仅在验证后确定需要时）— 确保 Wardrobe 三个目录在运行时可写；不得把构建产物或用户数据复制进镜像。

---

### Task 1: 建立后端纯数据契约

**Files:**
- Create: `comfyui_plugin/wardrobe_models.py`
- Create: `comfyui_plugin/tests/test_wardrobe_models.py`

- [ ] **Step 1: 写失败测试，覆盖最小单品和套装契约**

测试必须验证：

```python
item = validate_item_payload({
    "name": "黑色短款夹克",
    "category": "outerwear",
    "status": "draft",
    "tags": ["黑色", "短款"],
})
assert item["category"] == "outerwear"
assert item["status"] == "draft"

with pytest.raises(ValueError, match="category"):
    validate_item_payload({"name": "x", "category": "unknown"})

with pytest.raises(ValueError, match="slots"):
    validate_set_payload({
        "name": "错误套装",
        "items": [{"id": "a", "slot": "upper"}, {"id": "b", "slot": "upper"}],
    })
```

测试使用标准 `unittest` 的 `assertRaisesRegex`，不要求安装 pytest；这里的伪代码展示断言语义，实际测试文件使用 `unittest.TestCase`。

- [ ] **Step 2: 运行后端契约测试，确认缺少模块而失败**

Run: `python -m unittest discover -s comfyui_plugin/tests -p 'test_wardrobe_models.py' -v`

Expected: FAIL because `wardrobe_models.py` does not exist.

- [ ] **Step 3: 实现纯校验模块**

实现以下固定契约：

- `category` 只允许 `upper`, `lower`, `onepiece`, `outerwear`, `underwear`, `socks`, `shoes`, `accessory`, `other`。
- `status` 只允许 `draft`, `confirmed`, `archived`。
- `slot` 只允许 `head`, `upper`, `outerwear`, `lower`, `onepiece`, `underwear`, `socks`, `shoes`, `accessory`。
- `name` 去除首尾空格后长度为 1–120。
- `tags` 去重、保持输入顺序，最多 30 个，每个长度 1–40。
- 套装每个槽位最多一个成员；`onepiece` 与 `upper/lower` 不能同时存在；`shoes`、`socks`、`accessory` 可选。
- 所有 ID 必须是非空字符串；创建 payload 不接受客户端指定 `id`、`createdAt`、`updatedAt`。
- patch payload 只允许已知字段，并拒绝空更新。
- AI/识别字段首期只保存 `null` 或人工输入值，不执行模型识别。

导出 `validate_item_payload`, `validate_item_patch`, `validate_set_payload`, `validate_set_patch`, `normalize_tags` 和 `ALLOWED_*` 常量。

- [ ] **Step 4: 运行测试，确认纯契约通过**

Run: `python -m unittest discover -s comfyui_plugin/tests -p 'test_wardrobe_models.py' -v`

Expected: PASS。

- [ ] **Step 5: 提交后端契约闭环**

```bash
git add comfyui_plugin/wardrobe_models.py comfyui_plugin/tests/test_wardrobe_models.py
git commit -m "feat: add wardrobe domain payload validation"
```

---

### Task 2: 实现 JSON 持久化与图片路径安全

**Files:**
- Create: `comfyui_plugin/wardrobe_store.py`
- Create: `comfyui_plugin/tests/test_wardrobe_store.py`

- [ ] **Step 1: 写失败测试**

测试必须使用 `tempfile.TemporaryDirectory`，验证：

- 初次读取返回空 `items`、空 `sets`。
- `create_item` 自动生成稳定唯一 ID、时间戳和 `draft` 状态。
- `update_item` 修改 `updatedAt`，不改变 `createdAt`。
- 写入中断不会留下半写 JSON；通过临时文件 + `os.replace` 完成替换。
- 删除单品会从套装成员中移除对应 ID，并删除其图片文件引用。
- `image_path` 只能返回 `img/wardrobe` 或 `thumbs/wardrobe` 内的路径；`../`, 绝对路径、符号链接目标和扩展名不在白名单时抛出 `ValueError`。

- [ ] **Step 2: 运行测试确认失败**

Run: `python -m unittest discover -s comfyui_plugin/tests -p 'test_wardrobe_store.py' -v`

Expected: FAIL because `wardrobe_store.py` does not exist.

- [ ] **Step 3: 实现 `WardrobeStore`**

固定接口：

```python
class WardrobeStore:
    def __init__(self, root: Path): ...
    def list_items(self) -> list[dict]: ...
    def get_item(self, item_id: str) -> dict | None: ...
    def create_item(self, payload: dict, image: StoredImage | None = None) -> dict: ...
    def update_item(self, item_id: str, payload: dict) -> dict: ...
    def delete_item(self, item_id: str) -> None: ...
    def list_sets(self) -> list[dict]: ...
    def get_set(self, set_id: str) -> dict | None: ...
    def create_set(self, payload: dict, cover: StoredImage | None = None) -> dict: ...
    def update_set(self, set_id: str, payload: dict) -> dict: ...
    def delete_set(self, set_id: str) -> None: ...
```

实现细则：

- 根目录默认从 `WARDROBE_DATA_ROOT` 读取；未设置时使用插件运行目录下的 `data/wardrobe`。
- `index.json` 保存 `{version: 1, items: [], sets: []}`。
- 每次写入先锁定 `index.lock`，写入同目录随机临时文件，`flush` + `os.fsync` 后 `os.replace`。
- 图片只接受 `png`, `jpg`, `jpeg`, `webp`，单文件最大 12 MiB；文件名使用服务端生成的 ID，不使用用户原始文件名。
- 原图与缩略图都记录相对路径，响应时拼接为受控 URL，不暴露绝对文件系统路径。
- 删除操作使用显式 404，不静默成功。
- 所有时间使用 UTC ISO 8601，集合返回按 `updatedAt` 倒序。

- [ ] **Step 4: 运行存储测试**

Run: `python -m unittest discover -s comfyui_plugin/tests -p 'test_wardrobe_store.py' -v`

Expected: PASS。

- [ ] **Step 5: 提交持久化闭环**

```bash
git add comfyui_plugin/wardrobe_store.py comfyui_plugin/tests/test_wardrobe_store.py
git commit -m "feat: add atomic wardrobe file storage"
```

---

### Task 3: 暴露 Wardrobe CRUD API

**Files:**
- Modify: `comfyui_plugin/routes.py`
- Create: `comfyui_plugin/tests/test_wardrobe_routes_contract.py`

- [ ] **Step 1: 写路由契约测试**

覆盖以下 API：

- `GET /pose_character_atlas/wardrobe/items`
- `POST /pose_character_atlas/wardrobe/items`
- `GET /pose_character_atlas/wardrobe/items/{id}`
- `PATCH /pose_character_atlas/wardrobe/items/{id}`
- `DELETE /pose_character_atlas/wardrobe/items/{id}`
- `GET /pose_character_atlas/wardrobe/sets`
- `POST /pose_character_atlas/wardrobe/sets`
- `GET /pose_character_atlas/wardrobe/sets/{id}`
- `PATCH /pose_character_atlas/wardrobe/sets/{id}`
- `DELETE /pose_character_atlas/wardrobe/sets/{id}`

测试响应必须验证：

- 成功创建返回 `201` 和 `{data: object}`。
- 查询不存在返回 `404` 和稳定错误码 `WARDROBE_NOT_FOUND`。
- 非法字段返回 `422` 和 `WARDROBE_VALIDATION_ERROR`。
- 删除有引用的单品先从套装移除，再返回 `204`。
- 文件上传只允许白名单 MIME、大小不超过 12 MiB；不信任 `Content-Type`，至少检查文件头和扩展名。
- 远程 URL 不被接受，避免 SSRF。

- [ ] **Step 2: 运行路由契约测试确认失败**

Run: `python -m unittest discover -s comfyui_plugin/tests -p 'test_wardrobe_routes_contract.py' -v`

Expected: FAIL because routes are not registered.

- [ ] **Step 3: 在现有路由框架中注册 API**

先读取 `comfyui_plugin/routes.py` 的现有装饰器、请求对象和响应对象，使用同一框架注册以上路径；不得手改现有 `find_item` 逻辑或改变 catalogue/image 的响应格式。

路由层只负责：解析请求、调用模型校验和 `WardrobeStore`、将异常映射为稳定 HTTP 错误；不得在路由内拼接任意文件路径。

- [ ] **Step 4: 修正未知 ID 行为**

仅对新的 Wardrobe 路由保证未知 ID 返回 `404`。同时把现有 `find_item` 的普通 ID 静默回退逻辑改为显式异常，并为原有 catalogue/image 流程补一个失败测试，确保错误不会变成第一项图片。

- [ ] **Step 5: 运行后端完整测试**

Run: `python -m unittest discover -s comfyui_plugin/tests -v`

Expected: PASS。

- [ ] **Step 6: 提交 API 闭环**

```bash
git add comfyui_plugin/routes.py comfyui_plugin/tests/test_wardrobe_routes_contract.py
git commit -m "feat: expose wardrobe item and set api"
```

---

### Task 4: 建立前端类型、API client 和 Query hooks

**Files:**
- Create: `src/types/wardrobe.ts`
- Create: `src/api/wardrobe.ts`
- Create: `src/hooks/useWardrobe.ts`
- Create: `src/api/__tests__/wardrobe.test.ts`

- [ ] **Step 1: 写 API client 失败测试**

使用现有测试 mock 方式覆盖：

- `listItems` 将 `{data: [...]}` 解包为数组。
- `createItem` 使用 `FormData`，不手动设置 multipart boundary。
- 非 2xx 响应转为包含 `code`、`message`、`status` 的 `WardrobeApiError`。
- 删除成功接受 `204`，不尝试解析 JSON。
- 查询参数只发送非空的 `q`, `category`, `status`。

- [ ] **Step 2: 运行前端测试确认失败**

Run: `pnpm test -- --run src/api/__tests__/wardrobe.test.ts`

Expected: FAIL because the client module does not exist.

- [ ] **Step 3: 定义严格 TypeScript 类型和 client**

`WardrobeItem` 至少包含：`id`, `name`, `category`, `status`, `tags`, `image`, `thumbnail`, `attributes`, `createdAt`, `updatedAt`。

`WardrobeSet` 至少包含：`id`, `name`, `status`, `members`, `cover`, `createdAt`, `updatedAt`。

API client 统一使用现有 fetch/环境配置方式，base path 固定为 `/comfy/pose_character_atlas/wardrobe`，不要把 ComfyUI 绝对 URL 写死在页面组件中。

- [ ] **Step 4: 实现 Query hooks**

提供：

```ts
useWardrobeItems(filters)
useWardrobeItem(id)
useCreateWardrobeItem()
useUpdateWardrobeItem()
useDeleteWardrobeItem()
useWardrobeSets()
useCreateWardrobeSet()
useUpdateWardrobeSet()
useDeleteWardrobeSet()
```

mutation 成功后只失效对应 `['wardrobe', 'items']` 或 `['wardrobe', 'sets']`，不要清空整个 Query cache。

- [ ] **Step 5: 运行 API 测试和 lint**

Run: `pnpm test -- --run src/api/__tests__/wardrobe.test.ts`

Expected: PASS。

Run: `pnpm lint`

Expected: PASS。

- [ ] **Step 6: 提交前端数据层闭环**

```bash
git add src/types/wardrobe.ts src/api/wardrobe.ts src/hooks/useWardrobe.ts src/api/__tests__/wardrobe.test.ts
git commit -m "feat: add wardrobe frontend data layer"
```

---

### Task 5: 实现正式 Wardrobe 页面与交互

**Files:**
- Create: `src/components/wardrobe/WardrobeCard.tsx`
- Create: `src/components/wardrobe/WardrobeFilters.tsx`
- Create: `src/components/wardrobe/WardrobeEditor.tsx`
- Create: `src/components/wardrobe/OutfitComposer.tsx`
- Create: `src/components/wardrobe/WardrobeDetailDialog.tsx`
- Create: `src/routes/wardrobe.tsx`
- Modify: `src/routes/__root.tsx`
- Create: `src/components/wardrobe/__tests__/OutfitComposer.test.tsx`
- Create: `src/routes/__tests__/wardrobe.test.tsx`

- [ ] **Step 1: 写组件失败测试**

至少覆盖：

- 空态显示导入入口。
- 加载态不显示“暂无数据”。
- API 错误显示可重试状态。
- `onepiece` 选择后禁用 `upper` 与 `lower`。
- `upper` 与 `lower` 同时存在后允许保存套装；同一 slot 第二项被拒绝。
- 删除操作需要二次确认，取消不会调用 mutation。
- `prefers-reduced-motion` 下不启动装饰性动画。

- [ ] **Step 2: 运行页面测试确认失败**

Run: `pnpm test -- --run src/components/wardrobe/__tests__/OutfitComposer.test.tsx src/routes/__tests__/wardrobe.test.tsx`

Expected: FAIL because route/components do not exist.

- [ ] **Step 3: 实现页面状态和组件**

页面必须包含：

- 单品/套装切换。
- 搜索、类别、状态筛选。
- 空态、加载态、错误态。
- 卡片网格；移动端单列，桌面端响应式网格。
- 新建/编辑单品表单，属性首期全部手动录入。
- 套装组合器按槽位显示，禁止非法组合。
- 详情抽屉或对话框，支持编辑、删除、保存为套装。
- L1 套装封面生成入口使用现有 Canvas 拼贴兜底，不调用未实现的 AI 识别或 L3 工作流。
- 视觉 token 沿用现有项目，不新增独立颜色体系；交互状态提供键盘焦点和 `aria-label`。

- [ ] **Step 4: 注册路由但不手改生成文件**

创建 `src/routes/wardrobe.tsx` 后运行现有 Vite/TanStack Router 生成流程，让 `src/routeTree.gen.ts` 自动更新；若仓库脚本没有单独生成命令，使用 `pnpm build` 触发插件生成，并检查生成 diff。

在 `src/routes/__root.tsx` 增加 `/wardrobe` 入口，确保桌面侧栏和移动底栏都可达。

- [ ] **Step 5: 运行前端测试、lint 和 build**

Run: `pnpm test -- --run src/components/wardrobe/__tests__/OutfitComposer.test.tsx src/routes/__tests__/wardrobe.test.tsx`

Expected: PASS。

Run: `pnpm lint`

Expected: PASS。

Run: `pnpm build`

Expected: PASS and generated route tree contains `/wardrobe`.

- [ ] **Step 6: 提交 Wardrobe UI 闭环**

```bash
git add src/routes/wardrobe.tsx src/routes/__root.tsx src/components/wardrobe src/routes/__tests__
git commit -m "feat: add wardrobe management workspace"
```

---

### Task 6: 将套装封面接入 Studio

**Files:**
- Modify: `src/routes/studio.tsx`
- Modify: `src/types/gallery.ts`
- Modify: `src/store/studioStore.tsx`（只在现有配方类型需要扩展时修改）
- Create: `src/routes/__tests__/studio-wardrobe.test.tsx`

- [ ] **Step 1: 写失败测试**

验证：

- 选择 Wardrobe 套装后，配方保存 `source: 'wardrobe'` 与 `wardrobeSetId`。
- 提交三图任务时只发送套装封面 URL 作为 costume 输入。
- 不选择套装时，现有 `CostumeItem` 路径和请求 payload 完全不变。
- Wardrobe 套装删除后，历史快照仍保留原始封面 URL 和名称，不因查询失效而消失。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm test -- --run src/routes/__tests__/studio-wardrobe.test.tsx`

Expected: FAIL because Studio does not know `wardrobeSetId`.

- [ ] **Step 3: 实现最小适配**

扩展现有 costume selection 类型为联合来源：

```ts
type CostumeSource =
  | { source: 'gallery'; item: CostumeItem }
  | { source: 'wardrobe'; setId: string; name: string; coverUrl: string }
```

在提交前把两种来源归一化为现有三图请求需要的 costume image/name 字段；不要改变 provider 选择、Prompt 生成或 ComfyUI 工作流参数名。

- [ ] **Step 4: 运行 Studio 测试和完整验证**

Run: `pnpm test -- --run src/routes/__tests__/studio-wardrobe.test.tsx`

Expected: PASS。

Run: `pnpm lint && pnpm build`

Expected: PASS。

- [ ] **Step 5: 提交 Studio 衔接闭环**

```bash
git add src/routes/studio.tsx src/types/gallery.ts src/store/studioStore.tsx src/routes/__tests__/studio-wardrobe.test.tsx

git commit -m "feat: use wardrobe sets as studio costumes"
```

---

### Task 7: Docker 持久卷、文档和验收

**Files:**
- Modify: `docs/comfyui-local.md`
- Modify: `README.md`
- Modify: `Dockerfile` only if runtime directory permissions require it
- Create: `docs/superpowers/verification/2026-11-28-wardrobe-p0-p2.md`

- [ ] **Step 1: 添加部署说明**

文档必须明确：

- `/data/wardrobe`、`/img/wardrobe`、`/thumbs/wardrobe` 是用户数据目录。
- 三个目录必须挂载到持久卷，不能只存在容器临时层。
- API base path 和 `/comfy` 代理要求。
- 12 MiB 单文件限制和允许格式。
- 备份时必须同时备份 JSON 索引与图片目录。
- Cloudflare 静态部署不提供可写 Wardrobe 闭环，P0–P2 验收使用 Docker + ComfyUI。

- [ ] **Step 2: 运行静态验证**

Run: `python -m unittest discover -s comfyui_plugin/tests -v`

Expected: PASS。

Run: `pnpm test -- --run`

Expected: PASS。

Run: `pnpm lint && pnpm build`

Expected: PASS。

- [ ] **Step 3: 执行人工验收**

在 Docker + ComfyUI 环境验证：

1. 创建单品并上传 JPG/PNG/WEBP；刷新后仍存在。
2. 编辑名称、类别、标签；刷新后内容不丢失。
3. 创建包含 upper/lower/shoes 的套装；刷新后仍存在。
4. onepiece 与 upper/lower 的冲突被阻止。
5. 删除单品后套装成员被清理，历史 Studio 快照仍可显示。
6. 使用套装封面进入 Studio，并确认现有三图提交路径不变。
7. 上传超过 12 MiB、远程 URL、非法扩展名和路径穿越输入均失败。
8. 390px 宽度下完成创建、筛选、编辑、删除和返回；桌面 1280px 下无布局溢出。
9. 开启 reduced motion 后页面仍可操作。

- [ ] **Step 4: 记录验收结果**

`docs/superpowers/verification/2026-11-28-wardrobe-p0-p2.md` 记录每条验收的命令、环境、结果和未验证项；未运行的 ComfyUI/GPU/真实设备项目必须标为“未验证”，不能写成通过。

- [ ] **Step 5: 提交部署与验收闭环**

```bash
git add README.md docs/comfyui-local.md docs/superpowers/verification/2026-11-28-wardrobe-p0-p2.md Dockerfile
git commit -m "docs: document wardrobe p0-p2 deployment and verification"
```

---

## 首期明确不实现的内容

以下内容严格留到后续独立闭环：

- Node.js + SQLite 正式业务后端迁移。
- Cloudflare D1/R2 多端云存储。
- 云端或本地 VLM 属性识别。
- S1/S2 自动标准化和 GhostAsset 生成。
- L2 隐形人体工作流。
- L3 Qwen Image Edit 2509 三图真实推理。
- SSE 业务任务总线、未知提交对账和跨进程任务恢复。
- 外部人物/姿势授权库重构。
- 生产级多用户鉴权和权限模型。

## 计划自检

- 需求覆盖：P0–P2 数据、CRUD、手动属性、套装槽位、L1 兜底、Studio 衔接、部署和验收均有任务；P3+ 已明确后移。
- 一致性：前后端统一使用 `wardrobe/items`、`wardrobe/sets`、`draft/confirmed/archived`、槽位集合和单一套装封面。
- 安全性：服务端生成文件名、白名单 MIME/扩展名、大小限制、路径校验、禁止远程 URL、显式 404。
- 可回滚性：每个后端/前端/部署闭环单独提交；不混入现有 `scripts/build.sh` 权限变化。
- 资源边界：不手改 `src/routeTree.gen.ts`，不改变现有三图库响应格式，不在首期引入未配置的 Node/SQLite/D1/R2。
