# Wardrobe 前端数据库接入设计

## 目标

把衣橱页面接入业务服务的 SQLite 主数据，提供与产品设计对应的衣橱浏览和编辑入口。页面不再把 ComfyUI catalogue 当作衣橱数据源。

## 页面与导航

新增 `/wardrobe` 路由，复用现有根布局、侧栏、面包屑、PageHeader、Card、Badge、Button、Input、Select、Dialog 和 EmptyState。导航新增“衣橱”入口；管理页隐藏与生成无关的 RecipeDock。

页面展示业务服务返回的衣橱单品卡片：当前版本图片、名称、分类、标签、状态和更新时间。支持搜索、分类和状态筛选；空数据、加载中和错误状态均使用现有 UI 组件。图片只使用 Wardrobe API 返回的 `assetContentUrl`。

## 数据与 API

新增独立的 `src/types/wardrobe.ts` 和 `src/api/wardrobe.ts`。API client 只访问 `/api/wardrobe/items`、`/api/wardrobe/items/:id`、`/api/wardrobe/items/:id/versions` 和 `/api/assets`，解包 `{ data }` 响应，解析 `{ error: { code, message } }` 错误，并正确处理 DELETE 的 204 响应。

Query key 使用 `['wardrobe', 'items']`、`['wardrobe', 'item', id]` 和 `['assets']`。创建、版本更新和归档成功后失效列表及相关详情查询。资产选择只使用业务 `/api/assets` 返回的可用图片，过滤 ComfyUI catalogue 和本地文件路径。

## 编辑交互

创建单品表单要求 slug、名称、分类和已有业务资产，可选状态、标签与 JSON 属性。版本更新复用当前版本作为默认值，提交部分更新。API 不提供上传接口，因此页面明确从已有资产中选择图片；上传能力留到资产服务闭环完成后接入。

## 开发代理

Vite 开发环境增加 `/api` 到业务服务的代理配置，并保留 `/comfy` 到 ComfyUI 的计算节点代理。Wardrobe 请求不得落入 ComfyUI 代理。

## 验收

- `/wardrobe` 能通过导航访问并显示数据库 API 数据。
- 创建、版本更新、归档后列表和详情缓存保持一致。
- API 错误、空列表、加载状态和不可用资产有明确反馈。
- 前端类型检查和现有 lint/build 验证通过。
- 完成功能后独立提交，不包含 `scripts/build.sh` 的既有权限变化。
