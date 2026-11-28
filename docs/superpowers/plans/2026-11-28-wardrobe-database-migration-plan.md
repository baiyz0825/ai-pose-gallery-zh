# Wardrobe 业务数据库与旧图库迁移实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建立业务服务主数据层，将现有图库图片和元数据幂等迁移到 SQLite 与业务资产存储，并让 ComfyUI 只接收业务层生成的输入快照、执行计算、返回结果。

**Architecture:** 新增独立 Node.js 业务服务，与现有 React/Vite 静态前端和 ComfyUI 计算服务分离。SQLite 保存资产、变体、元数据、版本、套装、渲染配方、任务和结果的业务记录；图片二进制由业务资产存储按 SHA-256 内容寻址保存，数据库记录路径、哈希和来源。迁移器从可配置的旧 `data/img/thumbs` 根目录读取图片与 JSON 清单，先复制并校验，再事务写库；支持 dry-run、断点重跑、重复执行不重复插入、缺图/缺元数据留痕。ComfyUI 不保存 Wardrobe 主数据，业务服务在任务提交时读取已确认版本，生成不可变输入快照并上传/传递给 ComfyUI。

**Tech Stack:** Node.js 22, TypeScript via `tsx`, SQLite via `better-sqlite3`, Node `http`/服务层（首期不引入 ORM）, React/Vite, existing ComfyUI HTTP/WebSocket adapter, Python stdlib contract validator.

---

## 存储职责

```text
业务 SQLite
├─ assets / asset_variants / asset_metadata
├─ legacy_asset_refs / migration_batches / migration_entries
├─ wardrobe_items / wardrobe_item_versions
├─ outfits / outfit_versions / outfit_members
├─ render_recipes / render_recipe_inputs
├─ tasks / comfy_jobs / results
└─ audit fields and immutable snapshots

业务资产目录
└─ assets/sha256/ab/<full-sha256>.<ext>

ComfyUI
├─ 接收临时上传或可访问的业务资产输入
├─ 执行工作流
└─ 返回 prompt/job/result 信息
```

ComfyUI 的 `data/img/thumbs` 在迁移完成后只作为迁移源或人工回滚参考，运行时业务列表不再从这些目录读取。

## 核心数据模型

- `assets`：一个逻辑资产，记录 `kind`（reference/wardrobe/generated）、来源、SHA-256、MIME、大小、尺寸、状态和 metadata 状态。
- `asset_variants`：original、thumbnail、normalized、cover、result 等具体文件变体；每个变体有独立哈希和内容寻址路径。
- `asset_metadata`：版本化 JSON 元数据，包含 `sourceMetadata`、标准化字段、候选/确认状态和来源；迁移的未知字段保留在 JSON 中，不伪装成已确认属性。
- `legacy_asset_refs`：旧相对路径、旧 ID、旧清单文件和导入批次，支持回溯和幂等。
- `wardrobe_items` / `wardrobe_item_versions`：用户衣橱对象和冻结版本；Task 1 的纯字段校验作为边界校验器复用。
- `outfits` / `outfit_versions` / `outfit_members`：套装及其成员快照；套装版本引用具体资产版本，不依赖 ComfyUI 文件路径。
- `render_recipes` / `render_recipe_inputs`：渲染配方与不可变输入快照。
- `tasks` / `comfy_jobs` / `results`：业务任务、ComfyUI 关联作业和业务结果；ComfyUI job id 只是外部关联键。

## 迁移规则

1. 只复制允许的图片格式；复制后重新计算 SHA-256，不能信任旧文件名或请求头。
2. 原始文件不删除、不覆盖；资产存储使用临时文件、fsync、rename。
3. 同一旧路径和哈希重复执行只产生一条 `legacy_asset_ref`；不同旧路径但同哈希共享逻辑资产和内容文件。
4. JSON 清单中的未知字段原样保存在 `sourceMetadata`；来源为 `legacy-comfyui`，确认状态为 `unreviewed`。
5. 图片存在但清单缺少元数据时仍导入，`metadataStatus = pending`；清单引用但图片缺失时写入 migration entry 错误，不静默跳过。
6. `--dry-run` 只扫描、哈希和统计，不写数据库、不复制文件。
7. 正式迁移按批次记录 scanned/imported/skipped/conflict/missing/failed；失败项可重试。
8. 迁移必须支持外部 `--source-root`，不依赖当前 sparse-checkout 工作区存在完整图片。

---

## 文件结构与职责

### 业务服务与数据库

- Create: `server/package.json` — 业务服务独立依赖和 scripts。
- Create: `server/tsconfig.json` — 服务端 TypeScript 配置。
- Create: `server/src/db/schema.sql` — SQLite 表、唯一索引、外键和检查约束。
- Create: `server/src/db/database.ts` — SQLite 连接、WAL、迁移版本和事务封装。
- Create: `server/src/db/repositories/assetsRepository.ts` — assets、variants、metadata、legacy refs 查询与写入。
- Create: `server/src/db/repositories/migrationsRepository.ts` — migration batch/entry 持久化。
- Create: `server/tests/database.test.ts` — 临时 SQLite 的 schema、唯一性、事务回滚和重启恢复测试。

### 资产存储和迁移器

- Create: `server/src/assets/contentAddressedStore.ts` — MIME/扩展名、哈希、原子复制和受控读取。
- Create: `server/src/import/legacyScanner.ts` — 扫描图片和 JSON manifest，生成标准化迁移候选。
- Create: `server/src/import/legacyImporter.ts` — dry-run/正式迁移、事务、幂等和错误记录。
- Create: `server/src/cli/migrateLegacy.ts` — `--source-root`, `--db`, `--assets-root`, `--dry-run`, `--batch-id` CLI。
- Create: `server/tests/contentAddressedStore.test.ts` — 哈希路径、损坏/非法格式、原子写入和重复内容测试。
- Create: `server/tests/legacyImporter.test.ts` — fixture 数据的导入、重复执行、缺元数据、缺文件、冲突和 dry-run 测试。

### 业务 API和 ComfyUI 边界

- Create: `server/src/http/server.ts` — 本地业务 API、健康检查、错误映射和 JSON/SSE 基础边界。
- Create: `server/src/wardrobe/wardrobeService.ts` — 单品/版本/套装业务规则和快照。
- Create: `server/src/render/renderSnapshot.ts` — 从 DB 读取已确认输入，生成不可变图片/元数据快照。
- Create: `server/src/render/comfyClient.ts` — ComfyUI 上传、prompt、history、WS 状态适配；不写业务主数据。
- Create: `server/tests/renderSnapshot.test.ts` — 输入冻结、版本引用、缺失资产和元数据传递测试。
- Create: `server/tests/comfyClient.test.ts` — 只验证协议适配和错误映射，不连接真实 GPU。

### 前端与部署（后续闭环）

- Create: `src/api/wardrobe.ts` — 业务服务 API client，不再调用 ComfyUI catalogue 作为 Wardrobe 源。
- Modify: `vite.config.ts` — 开发态 `/api` 代理到业务服务；保留 `/comfy` 只用于计算节点。
- Modify: `docker/nginx.conf.template` — `/api/` 代理业务服务，`/comfy/` 代理 ComfyUI，限制上传并避免路径混淆。
- Modify: `Dockerfile` / add compose file only after service health check is implemented.

---

## 实施任务与提交边界

### Task 1：完成纯契约加固

- [x] `wardrobe_models.py` 的固定枚举、字段、槽位和 JSON-safe 基础校验。
- [x] 13 个 unittest 通过。
- [ ] 补充循环引用和不可深拷贝对象稳定抛 `ValueError`，单独提交。

### Task 2：SQLite schema 与数据库封装

- [ ] 先写临时数据库测试：schema 可创建、外键开启、WAL、迁移版本、重复哈希唯一、事务失败回滚。
- [ ] 创建 `assets`, `asset_variants`, `asset_metadata`, `legacy_asset_refs`, `migration_batches`, `migration_entries` 表。
- [ ] 创建 Wardrobe/Outfit/Render/Task/Result 最小表，但首期只写资产与迁移相关记录；未实现的业务状态不能伪造为已完成。
- [ ] 实现 `better-sqlite3` 连接和事务封装，所有时间用 UTC ISO 8601。
- [ ] 测试重启后数据仍可读取。
- [ ] Commit: `feat: add business asset database foundation`

### Task 3：内容寻址资产存储

- [ ] 先写临时目录测试：同内容得到同 SHA 路径、不同内容不覆盖、非法格式/超限拒绝、写入中断不留下半文件。
- [ ] 实现原子文件写入、文件大小限制、扩展名/MIME/魔数检查、路径只允许在资产根目录内。
- [ ] 记录 `asset_variants`，不把二进制 BLOB 塞入 SQLite。
- [ ] Commit: `feat: add content addressed asset storage`

### Task 4：旧图库自动迁移器

- [ ] 先写 fixture 与失败测试：图片+manifest 导入、无 manifest 导入、缺图错误、重复运行无重复、dry-run 不写入。
- [ ] 实现 source root 扫描，读取 `data` JSON 和 `img`/`thumbs` 图片；无法解析的 JSON 进入批次错误，不阻断其他文件。
- [ ] 写入 `legacy_asset_refs` 和原始 `sourceMetadata`，归一化可确认的 MIME/尺寸/哈希。
- [ ] CLI 输出 JSON summary，包含 batch id、统计和失败路径。
- [ ] Commit: `feat: migrate legacy gallery assets into database`

### Task 5：业务 API 与 Wardrobe 主数据

- [ ] 先写 API contract 测试：资产列表、元数据状态、单品创建/编辑/版本冻结、套装引用、明确 404。
- [ ] 实现 Node 业务服务 API；Wardrobe API 从 DB 读取，不再从 ComfyUI catalogue 读取。
- [ ] 实现图片上传先入资产表，再写 Wardrobe item；失败时事务和文件清理可恢复。
- [ ] Commit: `feat: add wardrobe business api`

### Task 6：ComfyUI 计算节点适配

- [ ] 先写 render snapshot 测试：快照包含 asset version、图片 hash、结构化 metadata 和 workflow version；修改原资产不影响已有快照。
- [ ] 实现上传/提交/状态查询适配；ComfyUI job id 写入 `comfy_jobs`，业务 Task 状态由业务服务维护。
- [ ] 结果回传后复制到业务资产存储并写入 `results`，不把 ComfyUI output 路径当作历史主数据。
- [ ] Commit: `feat: isolate comfyui as render compute node`

### Task 7：前端和部署接入

- [ ] `/wardrobe`、套装、筛选和编辑走 `/api` 业务服务。
- [ ] Studio 选择套装时传递业务 `outfitVersionId`，由服务端生成 ComfyUI 输入，不让浏览器直接持有业务文件路径或 Provider 密钥。
- [ ] Docker Compose/NGINX 明确 `/api` 与 `/comfy` 边界，挂载业务 DB/资产目录。
- [ ] 390px/1280px、断线、空数据、迁移未运行状态验收。
- [ ] Commit: `feat: connect wardrobe ui to business service`

---

## 首期明确不做

- 不在 ComfyUI 插件目录写 Wardrobe JSON 主数据。
- 不让前端直接把 `/data/img/thumbs` 当成 Wardrobe 运行时数据库。
- 不把图片二进制塞进 SQLite BLOB。
- 不在首期实现多用户认证、云端 D1/R2、跨设备同步。
- 不把旧图库未知标签直接标记为人工确认或 AI 确认。
- 不在迁移器中删除旧文件。
- 不把 ComfyUI 的 output 路径直接写进业务历史作为唯一结果地址。
- 不在没有真实 ComfyUI/GPU 的情况下宣称 L2/L3 质量已验收。

## 现有工作区约束

- `scripts/build.sh` 的文件权限变化是用户现有修改，不得覆盖、reset 或混入本计划提交。
- 当前 sparse-checkout 不含完整 `data/img/thumbs`，迁移测试使用独立 fixture；正式迁移通过 `--source-root` 指向完整资源目录。
- 已提交的 `comfyui_plugin/wardrobe_models.py` 只作为输入字段校验器复用，不代表 ComfyUI 继续拥有 Wardrobe 存储职责。
