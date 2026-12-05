# Wardrobe 前端数据库接入 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将 `/wardrobe` 页面接入业务 Wardrobe API，完成衣橱浏览、资产选择、创建、版本更新和归档，并保持 ComfyUI 只负责计算。

**Architecture:** 新增独立的 Wardrobe 类型和 API/query 层；页面通过 TanStack Router loader 与 Query 读取 `/api/wardrobe/items` 和 `/api/assets`，使用现有根布局和 UI 组件。导航只新增 `/wardrobe`，Vite 的 `/api` 代理指向业务服务，`/comfy` 代理保持不变。

**Tech Stack:** React 19、TypeScript、TanStack Router、TanStack Query、Tailwind 4、Vite。

---

### Task 1: Wardrobe contracts and API query layer

**Files:**
- Create: `src/types/wardrobe.ts`
- Create: `src/api/wardrobe.ts`
- Test: `tests/wardrobe-api.test.ts`

- [ ] **Step 1: Write the failing API contract tests**

Create `tests/wardrobe-api.test.ts` with `node:test` and a temporary `globalThis.fetch` implementation. Assert that successful item/asset responses are unwrapped from `{ data }`, API errors surface the nested `{ error: { message } }` text, and a 204 archive response does not attempt JSON parsing. Run `pnpm test` and confirm these tests fail because `src/api/wardrobe.ts` does not exist yet.

- [ ] **Step 2: Define the API response types**

Add exact types for `WardrobeCategory`, `WardrobeStatus`, `WardrobeAssetSummary`, `WardrobeVersion`, `WardrobeItem`, `WardrobeItemsResponse`, `AssetsResponse`, and create/version payloads. `WardrobeVersion.assetId` and `assetContentUrl` are required strings because the server maps missing assets to 503.

- [ ] **Step 3: Add a shared JSON request helper**

Implement a small `requestJson<T>(input, init)` in `src/api/wardrobe.ts` that:

```ts
const response = await fetch(input, init);
const text = await response.text();
const body = text ? (JSON.parse(text) as unknown) : undefined;
if (!response.ok) {
  const error = body as { error?: { code?: string; message?: string } } | undefined;
  throw new Error(error?.error?.message ?? `Wardrobe request failed (${response.status})`);
}
return body as T;
```

Handle DELETE separately with `requestNoContent`, which accepts 204 without attempting JSON parsing.

- [ ] **Step 4: Define query keys and query options**

Export query options using the existing TanStack Query version:

```ts
export const wardrobeItemsQuery = queryOptions({
  queryKey: ['wardrobe', 'items'] as const,
  queryFn: async () => (await requestJson<{ data: WardrobeItem[] }>('/api/wardrobe/items')).data,
});

export const wardrobeAssetsQuery = queryOptions({
  queryKey: ['assets'] as const,
  queryFn: async () => (await requestJson<{ data: WardrobeAssetSummary[] }>('/api/assets')).data,
});
```

Also export `createWardrobeItem`, `createWardrobeVersion`, and `archiveWardrobeItem`. Mutation functions must use JSON headers and invalidate both list and relevant detail keys in the route component.

- [ ] **Step 5: Run the frontend type check**

Run `pnpm exec tsc --noEmit` from the repository root. Expected: the new types and API module compile without changing generated route files.

- [ ] **Step 6: Commit the API layer**

```bash
git add src/types/wardrobe.ts src/api/wardrobe.ts tests/wardrobe-api.test.ts
git commit -m "feat: add wardrobe frontend api client"
```

The commit message must end with the HAPI and Claude Code attribution lines required by the repository workflow.

---

### Task 2: Wardrobe page, editor, and navigation

**Files:**
- Create: `src/routes/wardrobe.tsx`
- Modify: `src/components/layout/nav.ts`
- Modify: `src/components/layout/RecipeDock.tsx` (or the actual file containing its route visibility list)
- Test: `pnpm exec tsc --noEmit` route generation check

- [ ] **Step 1: Capture the route generation baseline**

Run `pnpm exec tsc --noEmit` and record that the current generated route tree has no `/wardrobe` entry. This is the baseline for the route change; the post-implementation typecheck must regenerate the route tree and expose `Route.fullPath === '/wardrobe'`.

- [ ] **Step 2: Create the route loader**

Use the existing route pattern:

```tsx
export const Route = createFileRoute('/wardrobe')({
  staticData: { title: '衣橱' },
  loader: ({ context }) => Promise.all([
    context.queryClient.ensureQueryData(wardrobeItemsQuery),
    context.queryClient.ensureQueryData(wardrobeAssetsQuery),
  ]),
  pendingComponent: WardrobePending,
  component: WardrobePage,
});
```

Do not hand-edit `src/routeTree.gen.ts`; the TanStack Router Vite plugin regenerates it when the app typechecks/builds.

- [ ] **Step 3: Build the page shell and data states**

Render the existing `PageHeader`, a responsive card grid, `EmptyState` when the filtered result is empty, and the existing Skeleton while loading. Use `useSuspenseQuery` for both queries. Filter in `useMemo` by search text, category, and status; default to all active database items and show archived only when the user selects the archived filter.

Each card must show `currentVersion.assetContentUrl`, name, category, tags, status badge, and version number. Never call `costumesQuery`, `galleryImageUrl`, `poseThumbPath`, or any `/comfy/pose_character_atlas` endpoint.

- [ ] **Step 4: Add the create/edit dialog**

Use the existing Dialog, Input, Select, Button, and form primitives. The form must select an existing asset from `wardrobeAssetsQuery` filtered to `kind === 'wardrobe'`, then submit:

```ts
{
  slug,
  name,
  category,
  status: 'draft' | 'confirmed',
  tags: tags.split(',').map((tag) => tag.trim()).filter(Boolean),
  attributes: attributesText ? JSON.parse(attributesText) : undefined,
  assetId,
}
```

For an existing item, submit only changed fields to `/versions`; for a new item submit the complete required payload. On success invalidate `['wardrobe', 'items']` and the edited item key, close the dialog, and show the existing toast pattern. On API failure keep the dialog open and show the server error message.

- [ ] **Step 5: Add archive action**

Add an archive button to the item editor/detail dialog. Confirm through the existing Dialog pattern, call DELETE, invalidate list/detail queries, close the dialog, and show the existing success/error toast. A 204 response must be treated as success.

- [ ] **Step 6: Add navigation and hide the recipe dock**

Add `/wardrobe` to the single `navGroups` source with title `衣橱` and the existing icon convention. Add `/wardrobe` to the RecipeDock hidden management routes. Do not duplicate navigation entries in `AppSidebar` or `AppHeader`.

- [ ] **Step 7: Run the route type check and lint**

Run `pnpm exec tsc --noEmit` and `pnpm lint`. Expected: the route plugin generates the `/wardrobe` route type and both commands exit 0.

- [ ] **Step 8: Commit the page closure**

```bash
git add src/routes/wardrobe.tsx src/components/layout/nav.ts src/components/layout/RecipeDock.tsx src/routeTree.gen.ts
git commit -m "feat: add wardrobe management page"
```

Include only generated route changes caused by the new route; preserve `scripts/build.sh` mode changes.

---

### Task 3: Business API development proxy

**Files:**
- Modify: `vite.config.ts`
- Modify: `package.json` only if an existing dev-server command needs an explicit business server process
- Test: `vite.config.ts` typecheck/build

- [ ] **Step 1: Add the business API proxy**

Add a `/api` proxy target configured from `VITE_BUSINESS_API_ORIGIN`, defaulting to `http://127.0.0.1:8787`, before the existing `/api/proxy` middleware if ordering requires it. Keep `/api/proxy` behavior for the current ComfyUI adapter and keep `/comfy` unchanged. The `/api/wardrobe` and `/api/assets` requests must reach the Node business server.

- [ ] **Step 2: Verify proxy separation**

Run the Vite config typecheck/build and inspect the resolved proxy rules. Expected: `/api/wardrobe/*` and `/api/assets/*` target the business server; `/comfy/*` still targets ComfyUI; no Wardrobe request is rewritten to `/comfy/pose_character_atlas`.

- [ ] **Step 3: Commit the proxy closure**

```bash
git add vite.config.ts
 git commit -m "feat: proxy wardrobe api in development"
```

Include the required attribution lines and no unrelated changes.

---

### Task 4: End-to-end frontend acceptance

**Files:**
- Modify only files needed to resolve verified type/lint/build failures.
- Test: existing frontend checks and the route/API integration checks above.

- [ ] **Step 1: Run the complete frontend checks**

Run from the repository root:

```bash
pnpm exec tsc --noEmit
pnpm lint
pnpm build
```

Expected: all commands exit 0 and `src/routeTree.gen.ts` contains `/wardrobe` generated by the plugin.

- [ ] **Step 2: Inspect the final diff**

Run:

```bash
git diff --check
rg -n "pose_character_atlas|costumesQuery|galleryImageUrl|poseThumbPath" src/routes/wardrobe.tsx src/api/wardrobe.ts src/types/wardrobe.ts
```

Expected: the Wardrobe files contain no ComfyUI catalogue dependency, and `git status --short` shows only the intentional `scripts/build.sh` mode change after all commits.

- [ ] **Step 3: Commit verified fixes separately**

If the acceptance checks require a code fix, add only that fix and its regression test, rerun the complete checks, and commit it with a focused `fix:` message and the required attribution lines. Otherwise leave the three feature commits as the final frontend closure.
