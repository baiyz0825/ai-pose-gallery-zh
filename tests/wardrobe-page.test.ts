import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWardrobeVersionPayload, filterWardrobeItems } from '../src/routes/wardrobe'
import type { WardrobeItem } from '../src/types/wardrobe'

const item = (overrides: Partial<WardrobeItem>): WardrobeItem => ({
  id: 'item-1',
  slug: 'linen-shirt',
  status: 'confirmed',
  createdAt: '2026-01-01T00:00:00.000Z',
  currentVersion: {
    id: 'version-1',
    version: 2,
    assetId: 'asset-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    assetContentUrl: '/api/assets/asset-1/content',
    name: 'Linen Shirt',
    category: 'upper',
    status: 'confirmed',
    tags: ['linen', 'summer'],
  },
  ...overrides,
})

test('filters active wardrobe items by search and category', () => {
  const items = [
    item({ id: 'shirt', slug: 'linen-shirt' }),
    item({
      id: 'shoes',
      slug: 'canvas-shoes',
      currentVersion: {
        ...item({}).currentVersion,
        name: 'Canvas Shoes',
        category: 'shoes',
        tags: ['canvas'],
      },
    }),
  ]

  assert.deepEqual(
    filterWardrobeItems(items, { query: 'linen', category: 'upper', status: 'active' }).map((entry) => entry.id),
    ['shirt'],
  )
  assert.deepEqual(
    filterWardrobeItems(items, { query: '', category: 'shoes', status: 'active' }).map((entry) => entry.id),
    ['shoes'],
  )
  assert.deepEqual(
    filterWardrobeItems([item({ currentVersion: { ...item({}).currentVersion, attributes: { colors: ['深蓝'], material: '亚麻' } } })], { query: '深蓝', category: 'all', status: 'active' }).map((entry) => entry.id),
    ['item-1'],
  )
})

test('shows archived items only when archived status is selected', () => {
  const archived = item({ id: 'archived', status: 'archived', currentVersion: { ...item({}).currentVersion, status: 'archived' } })
  const active = item({ id: 'active' })

  assert.deepEqual(filterWardrobeItems([active, archived], { query: '', category: 'all', status: 'active' }).map((entry) => entry.id), ['active'])
  assert.deepEqual(filterWardrobeItems([active, archived], { query: '', category: 'all', status: 'archived' }).map((entry) => entry.id), ['archived'])
})

test('sends explicit null when editing an item and clearing attributes', () => {
  const current = item({ currentVersion: { ...item({}).currentVersion, attributes: { color: 'blue' } } }).currentVersion

  assert.deepEqual(buildWardrobeVersionPayload({
    name: current.name,
    category: current.category,
    status: current.status,
    tags: current.tags,
    attributes: undefined,
    assetId: current.assetId,
  }, current), { attributes: null })
})
