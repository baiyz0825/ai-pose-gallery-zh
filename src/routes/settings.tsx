import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  CheckIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  RotateCcwIcon,
  ScanSearchIcon,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from '@/lib/notifications'
import { testEngineConnection } from '@/api/atelier'
import { uploadAsset } from '@/api/wardrobe'
import { renderQueueQuery } from '@/api/render'
import { BodySilhouettePreview } from '@/components/atelier/BodySilhouettePreview'
import { CameraCaptureModal } from '@/components/atelier/CameraCaptureModal'
import { Icon } from '@/components/atelier/Icons'
import { Field, Section } from '@/components/common/FormSection'
import { ComfyConnectionStatus } from '@/components/studio/ComfyConnectionStatus'
import { useTheme, type Theme } from '@/components/theme/ThemeProvider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { getLang, LANG_LABELS, LANGS, setLang, t } from '@/i18n'
import {
  autoDetectComfyMappings,
  COMFYUI_WORKFLOW_TEMPLATES,
  detectComfyUi,
  parseComfyWorkflowNodes,
  PROVIDER_META,
} from '@/services/aiGenerator'
import { QUALITY_META, useAtelier } from '@/store/atelierStore'
import { useStudio } from '@/store/studioStore'
import { COMFY_CONNECTION_LABELS } from '@/store/useComfyConnection'
import type { ImagePassMode, ImageProviderId } from '@/types/gallery'
import type { RenderQualityTier } from '@/types/render'
import type { RenderDispatchMode } from '@/types/atelier'
import type { UserProfile } from '@/lib/garmentMeta'
import { canUseLiveCamera, MAX_RAW_UPLOAD_BYTES } from '@/lib/imageUpload'

export const Route = createFileRoute('/settings')({
  staticData: { title: '偏好设置' },
  component: SettingsPage,
})

const PROVIDER_ORDER: ImageProviderId[] = ['gemini', 'gpt', 'qwen', 'doubao', 'pixai', 'comfyui']

function SettingsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const {
    settings,
    remainingCredits,
    weeklyBudget,
    portraitChoices,
    poseChoices,
    studioRun,
    avatarJob,
    startAvatarGenerationJob,
    updateAtelierSettings,
  } = useAtelier()

  const queueRes = useQuery({
    ...renderQueueQuery,
    refetchInterval: 8000,
    retry: false,
  })

  const [vlmEndpoint, setVlmEndpoint] = useState(settings.vlmEndpoint)
  const [vlmModel, setVlmModel] = useState(settings.vlmModel ?? '')
  const [testedModels, setTestedModels] = useState<string[]>([])
  const [vlmApiKey, setVlmApiKey] = useState('')
  const [comfyEndpoint, setComfyEndpoint] = useState(settings.comfyEndpoint)
  const [weatherCity, setWeatherCity] = useState(settings.weatherCity ?? '')
  const [profileDraft, setProfileDraft] = useState<UserProfile>(settings.userProfile ?? {})
  const [avoidTagsText, setAvoidTagsText] = useState(
    (settings.userProfile?.avoidTags ?? []).join('、'),
  )
  const [savingProfile, setSavingProfile] = useState(false)
  const [avatarFaceRef, setAvatarFaceRef] = useState(settings.defaultPortraitRef)
  const [uploadedFaceAssetId, setUploadedFaceAssetId] = useState<string | null>(null)
  const [uploadedFacePreviewUrl, setUploadedFacePreviewUrl] = useState<string | null>(null)
  const [submittingAvatar, setSubmittingAvatar] = useState(false)
  const [avatarCameraOpen, setAvatarCameraOpen] = useState(false)
  const avatarFaceInputRef = useRef<HTMLInputElement | null>(null)
  const avatarCameraInputRef = useRef<HTMLInputElement | null>(null)
  const generatingAvatar =
    submittingAvatar || avatarJob?.status === 'queued' || avatarJob?.status === 'processing'
  const generatedAvatar =
    avatarJob?.status === 'done' && avatarJob.assetId && avatarJob.imageUrl
      ? { assetId: avatarJob.assetId, imageUrl: avatarJob.imageUrl }
      : settings.userProfile?.avatarAssetId
        ? {
            assetId: settings.userProfile.avatarAssetId,
            imageUrl: `/api/assets/${encodeURIComponent(settings.userProfile.avatarAssetId)}/content`,
          }
        : null
  const [budgetDraft, setBudgetDraft] = useState(settings.weeklyBudget)
  const [testingTarget, setTestingTarget] = useState<'vlm' | 'comfyui' | null>(null)
  const [showAdvancedCompat, setShowAdvancedCompat] = useState(false)

  const { theme, setTheme } = useTheme()

  // Legacy 6-provider state (compatibility mode)
  const {
    apiConfig,
    updateApiConfig,
    updateProviderConfig,
    updateComfyUiParams,
    comfyConnection,
    safeMode,
    toggleSafeMode,
  } = useStudio()
  const [showKey, setShowKey] = useState(false)
  const [testingComfyCompat, setTestingComfyCompat] = useState(false)

  useEffect(() => {
    setVlmEndpoint(settings.vlmEndpoint)
    setVlmModel(settings.vlmModel ?? '')
    setComfyEndpoint(settings.comfyEndpoint)
    setWeatherCity(settings.weatherCity ?? '')
    setProfileDraft(settings.userProfile ?? {})
    setAvoidTagsText((settings.userProfile?.avoidTags ?? []).join('、'))
    setBudgetDraft(settings.weeklyBudget)
    setAvatarFaceRef(settings.defaultPortraitRef)
  }, [
    settings.vlmEndpoint,
    settings.vlmModel,
    settings.comfyEndpoint,
    settings.weatherCity,
    settings.userProfile,
    settings.weeklyBudget,
    settings.defaultPortraitRef,
  ])

  const queueStatus = queueRes.data ?? {
    online: false,
    runningCount: 0,
    pendingCount: 0,
    comfyUrl: null,
  }

  const handleTestConnection = async (target: 'vlm' | 'comfyui') => {
    const endpoint = (target === 'vlm' ? vlmEndpoint : comfyEndpoint).trim()
    if (!endpoint) {
      toast.error(t('请先填写服务地址'))
      return
    }
    setTestingTarget(target)
    try {
      const res = await testEngineConnection({
        target,
        endpoint,
        ...(target === 'vlm' && vlmApiKey.trim() ? { apiKey: vlmApiKey.trim() } : {}),
      })
      if (res.ok) {
        if (target === 'vlm' && res.models?.length) {
          setTestedModels(res.models)
        }
        toast.success(
          t('{name} 在线（{ms}ms）· {info}', {
            name: target === 'vlm' ? 'VLM' : 'ComfyUI',
            ms: res.latencyMs,
            info: res.info,
          }),
        )
        void queryClient.invalidateQueries({ queryKey: ['render', 'queue'] })
      } else {
        toast.error(t('连接失败：{info}', { info: res.info }))
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('测试连接失败'))
    } finally {
      setTestingTarget(null)
    }
  }

  const handleSaveEngineConfig = async () => {
    try {
      await updateAtelierSettings({
        vlmEndpoint: vlmEndpoint.trim(),
        vlmModel: vlmModel.trim(),
        comfyEndpoint: comfyEndpoint.trim(),
        weatherCity: weatherCity.trim(),
        ...(vlmApiKey.trim() ? { vlmApiKey: vlmApiKey.trim() } : {}),
      })
      setVlmApiKey('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['render', 'queue'] }),
        queryClient.invalidateQueries({ queryKey: ['atelier', 'weather'] }),
      ])
      toast.success(t('引擎连接配置已保存'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('保存失败'))
    }
  }

  const handleSaveProfile = async () => {
    setSavingProfile(true)
    try {
      const parsedAvoid = avoidTagsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      await updateAtelierSettings({
        userProfile: {
          ...profileDraft,
          avoidTags: parsedAvoid,
        },
      })
      toast.success(t('个人身材与穿搭档案已保存'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('保存档案失败'))
    } finally {
      setSavingProfile(false)
    }
  }

  const handleUploadAvatarFace = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_RAW_UPLOAD_BYTES) {
      toast.error(t('图片超过 50MB 限制'))
      return
    }
    try {
      const asset = await uploadAsset(file, {
        kind: 'reference',
        source: 'upload',
        filename: file.name,
      })
      setUploadedFaceAssetId(asset.id)
      setUploadedFacePreviewUrl(asset.contentUrl)
      toast.success(t('人脸参考照已上传，可点击下方按钮生成全身底图'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('上传人脸照失败'))
    }
  }

  const handleGenerateAvatar = async () => {
    if (generatingAvatar) return
    setSubmittingAvatar(true)
    try {
      const parsedAvoid = avoidTagsText
        .split(/[,，、\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const nextProfile: UserProfile = {
        ...profileDraft,
        avoidTags: parsedAvoid,
      }
      await updateAtelierSettings({ userProfile: nextProfile })
      await startAvatarGenerationJob({
        ...(uploadedFaceAssetId ? { faceAssetId: uploadedFaceAssetId } : { facePortraitRef: avatarFaceRef }),
        userProfile: nextProfile,
        setAsDefault: true,
      })
      toast.info(t('专属全身底图已提交后台生成，完成后将自动更新并提醒'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('启动全身底图生成失败'))
    } finally {
      setSubmittingAvatar(false)
    }
  }

  const pid = apiConfig.activeProvider
  const meta = PROVIDER_META[pid]
  const pCfg = apiConfig.providers[pid]

  const handleDetectComfyCompat = async () => {
    setTestingComfyCompat(true)
    try {
      const found = await detectComfyUi(pCfg.baseUrl, pCfg.apiKey)
      if (!found) {
        toast.error(
          t('未找到可用的 ComfyUI，请确认已手动启动服务并填写正确的远程或本地地址'),
          { duration: 10000 },
        )
        return
      }
      updateProviderConfig('comfyui', { baseUrl: found.baseUrl })
      toast.success(t('已识别：{info}（{url}）', { info: found.info, url: found.baseUrl }))
    } finally {
      setTestingComfyCompat(false)
    }
  }

  const activePortraitTitle =
    portraitChoices.find((r) => r.refKey === settings.defaultPortraitRef)?.title ||
    settings.defaultPortraitRef
  const activePoseTitle =
    poseChoices.find((r) => r.refKey === settings.defaultPoseRef)?.title ||
    settings.defaultPoseRef

  return (
    <section className="page-shell">
      <header className="app-topbar">
        <div className="topbar-left" />
        <div className="topbar-center">
          <h1 className="topbar-title">{t('偏好设置')}</h1>
        </div>
        <div className="topbar-right" />
      </header>

      <div className="page-inner is-narrow">
        {/* Group 1: AI Try-On Defaults */}
        <div className="settings-group">
          <span className="settings-group-title">{t('AI 试穿默认配置')}</span>
          <div className="settings-card">
            <div className="setting-row">
              <div>
                <strong>{t('默认底图')}</strong>
                <small>{activePortraitTitle}</small>
              </div>
              <select
                className="field-select compact"
                value={settings.defaultPortraitRef}
                onChange={(e) =>
                  void updateAtelierSettings({ defaultPortraitRef: e.target.value })
                }
              >
                {portraitChoices.map((p) => (
                  <option key={p.refKey} value={p.refKey}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="setting-row">
              <div>
                <strong>{t('默认动作姿势')}</strong>
                <small>{activePoseTitle}</small>
              </div>
              <select
                className="field-select compact"
                value={settings.defaultPoseRef}
                onChange={(e) =>
                  void updateAtelierSettings({ defaultPoseRef: e.target.value })
                }
              >
                {poseChoices.map((p) => (
                  <option key={p.refKey} value={p.refKey}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
            <div className="setting-row is-stack">
              <div>
                <strong>{t('默认试穿画质')}</strong>
                <small>{t('本地人台组合、RAG 检索与衣橱管理永久零算力')}</small>
              </div>
              <div className="chip-row-inline">
                {(['fast', 'standard', 'hd'] as RenderQualityTier[]).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    className={`chip-btn sm ${settings.quality === tier ? 'is-active' : ''}`}
                    onClick={() => void updateAtelierSettings({ quality: tier })}
                  >
                    {t(QUALITY_META[tier].label)} · {t('{n}点', { n: QUALITY_META[tier].cost })}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Group 2: Budget & Queue */}
        <div className="settings-group">
          <span className="settings-group-title">{t('算力预算与队列')}</span>
          <div className="settings-card">
            <div className="setting-row is-stack">
              <div className="setting-flex-between">
                <strong>{t('每周算力上限')}</strong>
                <span>
                  {t('余 {rem} / {total} 点', { rem: remainingCredits, total: weeklyBudget })}
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={80}
                step={5}
                className="atelier-range"
                value={budgetDraft}
                onChange={(e) => setBudgetDraft(Number(e.target.value))}
                onMouseUp={() => {
                  if (budgetDraft !== settings.weeklyBudget) {
                    void updateAtelierSettings({ weeklyBudget: budgetDraft })
                  }
                }}
                onTouchEnd={() => {
                  if (budgetDraft !== settings.weeklyBudget) {
                    void updateAtelierSettings({ weeklyBudget: budgetDraft })
                  }
                }}
                onBlur={() => {
                  if (budgetDraft !== settings.weeklyBudget) {
                    void updateAtelierSettings({ weeklyBudget: budgetDraft })
                  }
                }}
              />
            </div>
            <div className="setting-row">
              <div>
                <strong>{t('当前队列状态')}</strong>
                <small>
                  {studioRun.status === 'running' || queueStatus.runningCount > 0
                    ? t('{n} 个任务渲染中（排队 {p} 个）', {
                        n: Math.max(1, queueStatus.runningCount),
                        p: queueStatus.pendingCount,
                      })
                    : queueStatus.online
                      ? t('空闲 · 即刻响应')
                      : t('未检测到在线 ComfyUI 节点')}
                </small>
              </div>
              <span
                className={`status-dot-pill ${
                  queueStatus.online || studioRun.status === 'running' ? '' : 'is-offline'
                }`}
              >
                <i />
                {studioRun.status === 'running' || queueStatus.runningCount > 0
                  ? t('渲染中')
                  : queueStatus.online
                    ? t('在线')
                    : t('离线')}
              </span>
            </div>
          </div>
        </div>

        {/* Group 3: VLM / ComfyUI Engine Connection */}
        <div className="settings-group">
          <span className="settings-group-title">{t('VLM / ComfyUI 引擎连接')}</span>
          <div className="settings-card">
            <div className="setting-row is-stack">
              <div className="setting-flex-between">
                <strong>{t('VLM 识别与 RAG 语义服务')}</strong>
                <button
                  type="button"
                  className="chip-btn sm"
                  disabled={testingTarget === 'vlm'}
                  onClick={() => void handleTestConnection('vlm')}
                >
                  {testingTarget === 'vlm' ? t('测试中…') : t('测试连接')}
                </button>
              </div>
              <input
                className="field-input sm"
                value={vlmEndpoint}
                onChange={(e) => setVlmEndpoint(e.target.value)}
                placeholder="https://api.openai.com/v1"
              />
              <input
                type="password"
                className="field-input sm"
                value={vlmApiKey}
                onChange={(e) => setVlmApiKey(e.target.value)}
                placeholder={
                  settings.hasVlmKey
                    ? t('已配置密钥（{mask}），留空保持不变', {
                        mask: settings.vlmApiKeyMasked || '****',
                      })
                    : t('可选：填写 VLM API Key')
                }
              />
              <input
                className="field-input sm"
                value={vlmModel}
                onChange={(e) => setVlmModel(e.target.value)}
                placeholder={t('模型 ID（留空自动探测，如 gpt-4o-mini / Qwen2.5-VL）')}
              />
              {testedModels.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[11px] text-[var(--ink-secondary)]">{t('可用模型：')}</span>
                  {testedModels.slice(0, 8).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`chip-btn sm ${vlmModel === m ? 'is-active' : ''}`}
                      style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                      onClick={() => setVlmModel(m)}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="setting-row is-stack">
              <div className="setting-flex-between">
                <strong>{t('ComfyUI 试穿渲染节点')}</strong>
                <button
                  type="button"
                  className="chip-btn sm"
                  disabled={testingTarget === 'comfyui'}
                  onClick={() => void handleTestConnection('comfyui')}
                >
                  {testingTarget === 'comfyui' ? t('测试中…') : t('测试连接')}
                </button>
              </div>
              <input
                className="field-input sm"
                value={comfyEndpoint}
                onChange={(e) => setComfyEndpoint(e.target.value)}
                placeholder="http://127.0.0.1:8188"
              />
              <div className="setting-flex-between pt-1">
                <strong>{t('默认天气城市（留空自动定位，用于灵感温区参考）')}</strong>
                {weatherCity.trim() !== '' && (
                  <button
                    type="button"
                    className="chip-btn sm"
                    onClick={() => setWeatherCity('')}
                  >
                    {t('恢复自动定位')}
                  </button>
                )}
              </div>
              <input
                className="field-input sm"
                value={weatherCity}
                onChange={(e) => setWeatherCity(e.target.value)}
                placeholder={t('留空自动定位，或输入如：北京 / 上海 / Tokyo')}
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  className="btn-obsidian sm"
                  onClick={() => void handleSaveEngineConfig()}
                >
                  {t('保存连接配置')}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Group 3.5: Personal Body & Styling Profile ("动态捏人") */}
        <div className="settings-group">
          <span className="settings-group-title">{t('个人身材捏人与穿搭档案')}</span>
          <div className="settings-card">
            <div className="setting-row is-stack">
              <div className="grid w-full grid-cols-1 gap-4 md:grid-cols-[176px_1fr]">
                <BodySilhouettePreview profile={profileDraft} />
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <div className="mb-1 flex items-center justify-between text-xs text-[var(--ink-secondary)]">
                        <span>{t('身高 (cm)')}</span>
                        <strong className="text-[var(--ink-primary)]">{profileDraft.heightCm ?? 165} cm</strong>
                      </div>
                      <input
                        type="range"
                        min={145}
                        max={195}
                        step={1}
                        className="w-full accent-[#1C1B19]"
                        value={profileDraft.heightCm ?? 165}
                        onChange={(e) =>
                          setProfileDraft((p) => ({ ...p, heightCm: Number(e.target.value) }))
                        }
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-xs text-[var(--ink-secondary)]">
                        <span>{t('体重 (kg)')}</span>
                        <strong className="text-[var(--ink-primary)]">{profileDraft.weightKg ?? 54} kg</strong>
                      </div>
                      <input
                        type="range"
                        min={38}
                        max={120}
                        step={1}
                        className="w-full accent-[#1C1B19]"
                        value={profileDraft.weightKg ?? 54}
                        onChange={(e) =>
                          setProfileDraft((p) => ({ ...p, weightKg: Number(e.target.value) }))
                        }
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    <div>
                      <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('身形倾向')}</small>
                      <select
                        className="field-select"
                        value={profileDraft.gender ?? '女'}
                        onChange={(e) =>
                          setProfileDraft((p) => ({
                            ...p,
                            gender: e.target.value as UserProfile['gender'],
                          }))
                        }
                      >
                        {(['女', '男', '中性'] as const).map((g) => (
                          <option key={g} value={g}>
                            {g}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('体型轮廓')}</small>
                      <select
                        className="field-select"
                        value={profileDraft.bodyType ?? '标准'}
                        onChange={(e) =>
                          setProfileDraft((p) => ({
                            ...p,
                            bodyType: e.target.value as UserProfile['bodyType'],
                          }))
                        }
                      >
                        {(['标准', '梨形', '沙漏', '苹果', 'H型', '倒三角', '偏瘦', '微胖'] as const).map((bt) => (
                          <option key={bt} value={bt}>
                            {bt}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('肩宽')}</small>
                      <select
                        className="field-select"
                        value={profileDraft.shoulderWidth ?? '适中'}
                        onChange={(e) =>
                          setProfileDraft((p) => ({
                            ...p,
                            shoulderWidth: e.target.value as UserProfile['shoulderWidth'],
                          }))
                        }
                      >
                        {(['窄肩', '适中', '宽肩'] as const).map((sw) => (
                          <option key={sw} value={sw}>
                            {sw}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('腰臀曲线')}</small>
                      <select
                        className="field-select"
                        value={profileDraft.waistCurve ?? '适中'}
                        onChange={(e) =>
                          setProfileDraft((p) => ({
                            ...p,
                            waistCurve: e.target.value as UserProfile['waistCurve'],
                          }))
                        }
                      >
                        {(['平直', '适中', '丰满曲线'] as const).map((wc) => (
                          <option key={wc} value={wc}>
                            {wc}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('腿长比例')}</small>
                      <select
                        className="field-select"
                        value={profileDraft.legRatio ?? '常规'}
                        onChange={(e) =>
                          setProfileDraft((p) => ({
                            ...p,
                            legRatio: e.target.value as UserProfile['legRatio'],
                          }))
                        }
                      >
                        {(['五五分', '常规', '修长'] as const).map((lr) => (
                          <option key={lr} value={lr}>
                            {lr}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('肤色参考')}</small>
                      <select
                        className="field-select"
                        value={profileDraft.skinTone ?? '自然中性'}
                        onChange={(e) =>
                          setProfileDraft((p) => ({
                            ...p,
                            skinTone: e.target.value as UserProfile['skinTone'],
                          }))
                        }
                      >
                        {(['冷白', '自然中性', '暖黄', '小麦'] as const).map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('体感冷暖偏好')}</small>
                    <div className="flex flex-wrap gap-1.5">
                      {(['偏怕冷', '正常', '偏怕热'] as const).map((tp) => (
                        <button
                          key={tp}
                          type="button"
                          className={`chip-btn sm ${(profileDraft.thermalPref ?? '正常') === tp ? 'is-active' : ''}`}
                          onClick={() => setProfileDraft((p) => ({ ...p, thermalPref: tp }))}
                        >
                          {tp}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid w-full grid-cols-3 gap-2">
                <div>
                  <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('上装尺码')}</small>
                  <input
                    className="field-input sm"
                    placeholder="M"
                    value={profileDraft.defaultSizes?.top ?? ''}
                    onChange={(e) =>
                      setProfileDraft((p) => ({
                        ...p,
                        defaultSizes: { ...(p.defaultSizes ?? {}), top: e.target.value },
                      }))
                    }
                  />
                </div>
                <div>
                  <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('下装尺码')}</small>
                  <input
                    className="field-input sm"
                    placeholder="28 / M"
                    value={profileDraft.defaultSizes?.bottom ?? ''}
                    onChange={(e) =>
                      setProfileDraft((p) => ({
                        ...p,
                        defaultSizes: { ...(p.defaultSizes ?? {}), bottom: e.target.value },
                      }))
                    }
                  />
                </div>
                <div>
                  <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('鞋码')}</small>
                  <input
                    className="field-input sm"
                    placeholder="38"
                    value={profileDraft.defaultSizes?.shoes ?? ''}
                    onChange={(e) =>
                      setProfileDraft((p) => ({
                        ...p,
                        defaultSizes: { ...(p.defaultSizes ?? {}), shoes: e.target.value },
                      }))
                    }
                  />
                </div>
              </div>

              <div className="w-full">
                <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('常穿偏好风格')}</small>
                <div className="flex flex-wrap gap-1.5">
                  {['极简', '法式', '通勤利落', '松弛休闲', '复古学院', '轻奢优雅', '日系', '运动街头'].map((style) => {
                    const selected = (profileDraft.preferredStyles ?? []).includes(style)
                    return (
                      <button
                        key={style}
                        type="button"
                        className={`chip-btn sm ${selected ? 'is-active' : ''}`}
                        onClick={() =>
                          setProfileDraft((p) => {
                            const curr = p.preferredStyles ?? []
                            return {
                              ...p,
                              preferredStyles: selected ? curr.filter((s) => s !== style) : [...curr, style],
                            }
                          })
                        }
                      >
                        {style}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="grid w-full grid-cols-1 gap-2 sm:grid-cols-2">
                <div>
                  <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('避雷元素（逗号分隔）')}</small>
                  <input
                    className="field-input sm"
                    placeholder={t('如：荧光色、紧身、易皱')}
                    value={avoidTagsText}
                    onChange={(e) => setAvoidTagsText(e.target.value)}
                  />
                </div>
                <div>
                  <small className="mb-1 block text-xs text-[var(--ink-secondary)]">{t('试穿生图身形备注')}</small>
                  <input
                    className="field-input sm"
                    placeholder={t('如：高腰显腿长、肩线自然')}
                    value={profileDraft.portraitNote ?? ''}
                    onChange={(e) => setProfileDraft((p) => ({ ...p, portraitNote: e.target.value }))}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs text-[var(--ink-secondary)]">
                  {t('提示：预置人脸库不含身材，建议下方生成专属全身底图，试穿才能精确还原你的真实体态')}
                </span>
                <button
                  type="button"
                  className="btn-obsidian sm"
                  disabled={savingProfile}
                  onClick={() => void handleSaveProfile()}
                >
                  {savingProfile ? t('保存中…') : t('保存身材档案')}
                </button>
              </div>

              <div className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg-stone)]/60 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <strong className="text-sm text-[var(--ink-primary)]">{t('AI 生成专属全身身材底图')}</strong>
                    <p className="text-xs text-[var(--ink-secondary)]">
                      {t('选一张自拍正脸或预置人脸，按上方捏人参数生成穿着素色基础款的 2:3 全身底图并设为默认')}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      ref={avatarFaceInputRef}
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      onChange={(e) => {
                        void handleUploadAvatarFace(e.target.files?.[0])
                        e.target.value = ''
                      }}
                    />
                    <input
                      ref={avatarCameraInputRef}
                      type="file"
                      accept="image/*"
                      capture="user"
                      className="sr-only"
                      onChange={(e) => {
                        void handleUploadAvatarFace(e.target.files?.[0])
                        e.target.value = ''
                      }}
                    />
                    <button
                      type="button"
                      className="chip-btn sm"
                      onClick={() => {
                        if (canUseLiveCamera()) {
                          setAvatarCameraOpen(true)
                        } else {
                          avatarCameraInputRef.current?.click()
                        }
                      }}
                    >
                      <Icon name="camera" size={13} />
                      {t('拍照自拍')}
                    </button>
                    <button
                      type="button"
                      className="chip-btn sm"
                      onClick={() => avatarFaceInputRef.current?.click()}
                    >
                      {uploadedFaceAssetId ? t('更换自拍人脸') : t('相册选脸')}
                    </button>
                    <button
                      type="button"
                      className="btn-obsidian sm"
                      disabled={generatingAvatar}
                      onClick={() => void handleGenerateAvatar()}
                    >
                      <Icon name="spark" size={13} />
                      {generatingAvatar ? t('全身底图生成中…') : t('生成全身身材底图')}
                    </button>
                  </div>
                </div>
                <CameraCaptureModal
                  open={avatarCameraOpen}
                  facingMode="user"
                  title={t('拍摄正面人脸自拍')}
                  onClose={() => setAvatarCameraOpen(false)}
                  onCapture={(file) => void handleUploadAvatarFace(file)}
                />

                <div className="flex flex-wrap items-center gap-3">
                  {!uploadedFaceAssetId && (
                    <div className="min-w-[200px] flex-1">
                      <small className="mb-1 block text-[11px] text-[var(--ink-secondary)]">{t('或选用人脸参考')}</small>
                      <select
                        className="field-select"
                        value={avatarFaceRef}
                        onChange={(e) => setAvatarFaceRef(e.target.value)}
                      >
                        {portraitChoices.slice(0, 12).map((p) => (
                          <option key={p.refKey} value={p.refKey}>
                            {p.title}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {uploadedFacePreviewUrl && (
                    <div className="flex items-center gap-2 text-xs">
                      <img
                        src={uploadedFacePreviewUrl}
                        alt="face"
                        className="h-12 w-10 rounded-lg object-cover border border-[var(--border-strong)]"
                      />
                      <button
                        type="button"
                        className="chip-btn sm"
                        onClick={() => {
                          setUploadedFaceAssetId(null)
                          setUploadedFacePreviewUrl(null)
                        }}
                      >
                        {t('恢复预置人脸')}
                      </button>
                    </div>
                  )}
                  {generatedAvatar && (
                    <div className="flex items-center gap-2.5 rounded-lg bg-[var(--bg-pure)] p-2 border border-[var(--border)]">
                      <img
                        src={generatedAvatar.imageUrl}
                        alt="avatar"
                        className="h-16 w-11 rounded object-cover"
                      />
                      <div className="text-xs">
                        <strong className="block text-[var(--ink-primary)]">{t('专属全身底图已就绪')}</strong>
                        <span className="text-[var(--ink-secondary)]">{t('已在「参考图库 → 我的底图」存档')}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Group 4: Notifications & Guide */}
        <div className="settings-group">
          <span className="settings-group-title">{t('通知与说明')}</span>
          <div className="settings-card">
            <div className="setting-row">
              <div>
                <strong>{t('成片生成提醒')}</strong>
                <small>{t('后台试穿完成后及时通知')}</small>
              </div>
              <button
                type="button"
                className={`switch-pill ${settings.notifyDone ? 'is-on' : ''}`}
                onClick={() =>
                  void updateAtelierSettings({ notifyDone: !settings.notifyDone })
                }
                aria-label={t('成片生成提醒')}
              >
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <strong>{t('闲置衣物唤醒提醒')}</strong>
                <small>{t('定期在灵感推荐中唤醒 90 天未穿单品')}</small>
              </div>
              <button
                type="button"
                className={`switch-pill ${settings.notifyIdle ? 'is-on' : ''}`}
                onClick={() =>
                  void updateAtelierSettings({ notifyIdle: !settings.notifyIdle })
                }
                aria-label={t('闲置衣物唤醒提醒')}
              >
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <strong>{t('默认试穿渲染方式')}</strong>
                <small>{t('后台排队不打断挑衣与搭配，完成后提醒；发起弹窗仍可单次切换')}</small>
              </div>
              <div className="flex flex-wrap justify-end gap-1.5">
                {(
                  [
                    { value: 'background', label: t('后台排队（推荐）') },
                    { value: 'foreground', label: t('前台实时查看') },
                  ] as ReadonlyArray<{ value: RenderDispatchMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`chip-btn sm ${(settings.renderDispatchMode ?? 'background') === opt.value ? 'is-active' : ''}`}
                    onClick={() => void updateAtelierSettings({ renderDispatchMode: opt.value })}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-row">
              <div>
                <strong>{t('显示 18+ 敏感图库内容')}</strong>
                <small>
                  {safeMode
                    ? t('当前已开启安全模式，隐藏敏感姿势与服装分类（未满 18 周岁请勿开启）')
                    : t('当前已解锁 18+ 完整图库，关闭后将重新隐藏敏感姿势与服装分类')}
                </small>
              </div>
              <button
                type="button"
                className={`switch-pill ${!safeMode ? 'is-on' : ''}`}
                onClick={toggleSafeMode}
                aria-label={t('显示 18+ 敏感图库内容')}
              >
                <span />
              </button>
            </div>

            <div className="setting-row">
              <div>
                <strong>{t('界面语言')}</strong>
                <small>{t('支持中文、English 与 ไทย 切换')}</small>
              </div>
              <select
                className="field-select compact"
                value={getLang()}
                onChange={(e) => void setLang(e.target.value as (typeof LANGS)[number])}
              >
                {LANGS.map((l) => (
                  <option key={l} value={l}>
                    {LANG_LABELS[l]}
                  </option>
                ))}
              </select>
            </div>

            <div className="setting-row">
              <div>
                <strong>{t('外观主题')}</strong>
                <small>{t('支持浅色白天、深色夜间或自动跟随系统')}</small>
              </div>
              <div className="flex flex-wrap justify-end gap-1.5">
                {(
                  [
                    { value: 'system', label: t('跟随系统') },
                    { value: 'light', label: t('浅色白天') },
                    { value: 'dark', label: t('深色夜间') },
                  ] as ReadonlyArray<{ value: Theme; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`chip-btn sm ${theme === opt.value ? 'is-active' : ''}`}
                    onClick={() => setTheme(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              className="setting-row is-clickable"
              onClick={() => void navigate({ to: '/guide' })}
            >
              <div>
                <strong>{t('使用说明与隐私免责声明')}</strong>
                <small>{t('零算力机制、无头原图与真人成片说明')}</small>
              </div>
              <Icon name="chevron" size={17} />
            </button>
          </div>
        </div>

        {/* Collapsible Compatibility Section: 6-Provider & Custom ComfyUI Workflow */}
        <div className="settings-group">
          <div className="settings-card">
            <button
              type="button"
              className="setting-row is-clickable"
              onClick={() => setShowAdvancedCompat((v) => !v)}
            >
              <div>
                <strong>{t('高级模型引擎与工作流（兼容模式）')}</strong>
                <small>{t('保留 6 厂商 API、自定义 ComfyUI 工作流 JSON 与节点映射')}</small>
              </div>
              <Icon name="chevron" size={17} />
            </button>

            {showAdvancedCompat && (
              <div className="space-y-4 border-t p-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {PROVIDER_ORDER.map((id) => {
                    const itemMeta = PROVIDER_META[id]
                    const isActive = pid === id
                    const hasKey =
                      id === 'comfyui'
                        ? Boolean(apiConfig.providers.comfyui.baseUrl.trim())
                        : Boolean(apiConfig.providers[id].apiKey.trim())
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => updateApiConfig({ activeProvider: id })}
                        className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left text-xs transition-all ${
                          isActive
                            ? 'border-primary bg-primary/6 font-semibold'
                            : 'border-border/60 bg-card hover:bg-muted/40'
                        }`}
                      >
                        <span className="min-w-0">
                          <span className="block leading-snug break-words">{t(itemMeta.name)}</span>
                          <span className="block text-[11px] font-normal text-muted-foreground">
                            {id === 'comfyui'
                              ? t(COMFY_CONNECTION_LABELS[comfyConnection.status])
                              : hasKey
                                ? t('已配置')
                                : t('未配置 Key')}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>

                {pid === 'comfyui' && <ComfyConnectionStatus />}

                <Section
                  title={t('{name} 连接配置', { name: t(meta.name) })}
                  actions={
                    <div className="flex items-center gap-1.5">
                      {pid === 'comfyui' && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={handleDetectComfyCompat}
                          disabled={testingComfyCompat}
                        >
                          <ScanSearchIcon className="size-3.5" />
                          {t('自动识别')}
                        </Button>
                      )}
                      <Button variant="ghost" size="sm" asChild>
                        <a href={meta.docUrl} target="_blank" rel="noreferrer">
                          <ExternalLinkIcon className="size-3.5" />
                          {t('文档')}
                        </a>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          updateProviderConfig(pid, {
                            baseUrl: meta.defaultBaseUrl,
                            model: meta.models[0].value,
                          })
                          toast.success(t('已恢复默认'))
                        }}
                      >
                        <RotateCcwIcon className="size-3.5" />
                        {t('重置')}
                      </Button>
                    </div>
                  }
                >
                  <Field label={pid === 'comfyui' ? t('ComfyUI 地址 (Base URL)') : 'Base URL'}>
                    <Input
                      disabled={pid === 'pixai'}
                      type={pid === 'comfyui' ? 'text' : 'url'}
                      value={pCfg.baseUrl}
                      onChange={(e) => updateProviderConfig(pid, { baseUrl: e.target.value })}
                      placeholder={
                        pid === 'comfyui' ? t('填写用户配置的 ComfyUI 地址') : meta.defaultBaseUrl
                      }
                    />
                  </Field>

                  <Field label={pid === 'comfyui' ? t('API Key（可选，本地留空）') : 'API Key'}>
                    <div className="relative">
                      <Input
                        type={showKey ? 'text' : 'password'}
                        value={pCfg.apiKey}
                        onChange={(e) => updateProviderConfig(pid, { apiKey: e.target.value })}
                        placeholder={
                          pid === 'comfyui'
                            ? t('本地 ComfyUI 无需填写，远程鉴权可填 Token')
                            : t('输入 API Key（仅保存在本地浏览器）')
                        }
                        className="pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowKey((s) => !s)}
                        className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showKey ? (
                          <EyeOffIcon className="size-4" />
                        ) : (
                          <EyeIcon className="size-4" />
                        )}
                      </button>
                    </div>
                  </Field>

                  {pid !== 'comfyui' && (
                    <Field label={t('默认模型 ID')}>
                      <Select
                        value={pCfg.model}
                        onValueChange={(v) => updateProviderConfig(pid, { model: v })}
                      >
                        <SelectTrigger className="w-full font-mono text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {meta.models.map((m) => (
                            <SelectItem key={m.value} value={m.value} className="font-mono text-xs">
                              {t(m.label)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  )}

                  {pid !== 'comfyui' && pCfg.model === 'custom' && (
                    <Field label={t('自定义模型 ID')}>
                      <Input
                        value={pCfg.customModel}
                        onChange={(e) =>
                          updateProviderConfig(pid, { customModel: e.target.value })
                        }
                        placeholder={
                          pid === 'doubao' ? t('ep-2026xxxx 或模型 ID') : t('输入模型 ID')
                        }
                        className="font-mono text-xs"
                      />
                    </Field>
                  )}

                  {pid === 'comfyui' && (
                    <Field label={t('ComfyUI API 工作流 JSON')}>
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const tpl = COMFYUI_WORKFLOW_TEMPLATES.qwen2509_3img
                              updateComfyUiParams({
                                workflowPreset: 'qwen2509_3img',
                                workflowJson: JSON.stringify(tpl.workflow, null, 2),
                                ...tpl.defaults,
                              })
                              toast.success(t('已重置为内置 Qwen 2509 试穿工作流'))
                            }}
                          >
                            {t('恢复默认工作流')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              const info = parseComfyWorkflowNodes(
                                apiConfig.comfyuiParams.workflowJson,
                              )
                              if (!info.valid) {
                                toast.error(t(info.error || '工作流 JSON 无效'))
                                return
                              }
                              const detected = autoDetectComfyMappings(
                                apiConfig.comfyuiParams.workflowJson,
                              )
                              updateComfyUiParams(detected)
                              toast.success(
                                t('已自动重新识别节点：{images} 个图片节点、{prompts} 个提示词节点', {
                                  images: info.imageNodes.length,
                                  prompts: info.promptNodes.length,
                                }),
                              )
                            }}
                          >
                            {t('自动识别节点')}
                          </Button>
                        </div>
                        <Textarea
                          value={apiConfig.comfyuiParams.workflowJson}
                          onChange={(e) =>
                            updateComfyUiParams({
                              workflowPreset: 'custom',
                              workflowJson: e.target.value,
                            })
                          }
                          rows={8}
                          className="font-mono text-xs leading-relaxed"
                        />
                      </div>
                    </Field>
                  )}
                </Section>

                {pid !== 'comfyui' && (
                  <Section title={t('全局请求选项')}>
                    {pid !== 'pixai' && (
                      <Field label={t('参考图传参方式')}>
                        <Select
                          value={apiConfig.imagePassMode}
                          onValueChange={(v) =>
                            updateApiConfig({ imagePassMode: v as ImagePassMode })
                          }
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="url">
                              {t('传递图片 URL（免上传文件，推荐）')}
                            </SelectItem>
                            <SelectItem value="base64">{t('转 Base64 编码传输')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>
                    )}

                    <Field label={t('服务端 CORS 代理 (/api/proxy)')}>
                      <div className="flex h-9 items-center justify-between rounded-xl border bg-background px-3">
                        <span className="text-xs text-muted-foreground">
                          {apiConfig.useProxy
                            ? t('已启用（解决跨域限制）')
                            : t('已关闭（浏览器直连）')}
                        </span>
                        <Switch
                          checked={apiConfig.useProxy}
                          onCheckedChange={(v) => updateApiConfig({ useProxy: v })}
                        />
                      </div>
                    </Field>
                  </Section>
                )}

                <div className="flex justify-end">
                  <Button size="sm" onClick={() => toast.success(t('配置已保存'))}>
                    <CheckIcon className="size-4" />
                    {t('保存配置')}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
