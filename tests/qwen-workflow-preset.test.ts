import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const defaultWorkflowPath = resolve(root, 'src/workflows/qwen_image_edit_2509_3img.api.json')
const ggufWorkflowPath = resolve(root, 'src/workflows/qwen_image_edit_2509_3img_gguf.api.json')
const generatorPath = resolve(root, 'src/services/aiGenerator.ts')
const galleryTypesPath = resolve(root, 'src/types/gallery.ts')

async function readJson(path: string): Promise<Record<string, any>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, any>
}

test('Qwen 2509 GGUF preset keeps the verified three-image graph and uses GGUF loaders', async () => {
  const [defaultWorkflow, ggufWorkflow] = await Promise.all([
    readJson(defaultWorkflowPath),
    readJson(ggufWorkflowPath),
  ])

  assert.deepEqual(Object.keys(ggufWorkflow['4']), ['class_type', 'inputs', '_meta'])
  assert.equal(ggufWorkflow['4'].class_type, 'UnetLoaderGGUF')
  assert.deepEqual(ggufWorkflow['4'].inputs, { unet_name: 'Qwen-Image-Edit-2509-Q4_K_M.gguf' })

  assert.deepEqual(Object.keys(ggufWorkflow['8']), ['class_type', 'inputs', '_meta'])
  assert.equal(ggufWorkflow['8'].class_type, 'CLIPLoaderGGUF')
  assert.deepEqual(ggufWorkflow['8'].inputs, {
    clip_name: 'Qwen2.5-VL-7B-Instruct-Q4_K_S.gguf',
    type: 'qwen_image',
  })

  assert.equal(defaultWorkflow['8'].class_type, 'CLIPLoader')
  assert.deepEqual(defaultWorkflow['8'].inputs, {
    clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors',
    type: 'qwen_image',
    device: 'default',
  })

  for (const id of Object.keys(defaultWorkflow).filter((nodeId) => !['4', '8'].includes(nodeId))) {
    assert.deepEqual(ggufWorkflow[id], defaultWorkflow[id], `node ${id} must keep the verified graph`)
  }
})

test('Qwen 2509 GGUF preset is registered without changing the default preset', async () => {
  const [generatorSource, galleryTypesSource] = await Promise.all([
    readFile(generatorPath, 'utf8'),
    readFile(galleryTypesPath, 'utf8'),
  ])

  assert.match(generatorSource, /qwen_image_edit_2509_3img_gguf\.api\.json/)
  assert.match(generatorSource, /'qwen2509_3img_gguf'/)
  assert.match(galleryTypesSource, /'qwen2509_3img_gguf'/)
  assert.match(generatorSource, /DEFAULT_COMFY_PRESET: ComfyPresetId = 'qwen2509_3img'/)
  assert.match(generatorSource, /qwen2509_3img_gguf:\s*\{[\s\S]*?promptNodeId: '12',[\s\S]*?portraitNodeId: '1',[\s\S]*?costumeNodeId: '2',[\s\S]*?poseNodeId: '3'/)
})
