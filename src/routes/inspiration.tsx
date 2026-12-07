import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { toast } from '@/lib/notifications'
import {
  calendarQuery,
  chatRecommendations,
  deleteCalendarEntry,
  deleteInspiration,
  inspirationsQuery,
  patchInspiration,
  queryRecommendations,
  upsertCalendarEntry,
  weatherQuery,
} from '@/api/atelier'
import { createOutfit, outfitsQuery } from '@/api/outfits'
import { Icon } from '@/components/atelier/Icons'
import { OutfitCollage } from '@/components/atelier/OutfitCollage'
import { t } from '@/i18n'
import { deriveOutfitMetadata, getWardrobeItemCategory, getWardrobeItemImage } from '@/lib/composeRules'
import {
  clearCachedGeoCoords,
  getCachedGeoCoords,
  isBrowserGeolocationAvailable,
  requestBrowserGeoCoords,
  trySilentBrowserGeoCoords,
  type CachedGeoCoords,
} from '@/lib/geolocation'
import { exportAndUploadOutfitComposite } from '@/lib/outfitCanvasExport'
import { useAtelier } from '@/store/atelierStore'
import type {
  InspirationItem,
  RagRecommendation,
  RecommendationChatMessage,
} from '@/types/atelier'
import type { WardrobeItem } from '@/types/wardrobe'

export const Route = createFileRoute('/inspiration')({
  staticData: { title: '灵感与日历' },
  component: InspirationHubPage,
})

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatYearMonth(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`
}

function formatDateIso(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

const QUICK_RAG_CHIPS = [
  '18°C 阴雨通勤',
  '唤醒 90 天闲置',
  '法式美术馆约会',
  '见客户利落西装',
  '周末松弛丹宁',
] as const

function InspirationHubPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const {
    activeWardrobe,
    activeItems,
    settings,
    applySelection,
    requestTryOn,
    updateAtelierSettings,
  } = useAtelier()

  const [subTab, setSubTab] = useState<'rag' | 'gallery' | 'calendar'>('rag')
  const [ragPrompt, setRagPrompt] = useState('')
  const [ragResults, setRagResults] = useState<RagRecommendation[]>([])
  const [ragLoading, setRagLoading] = useState(false)
  const [tempOffset, setTempOffset] = useState<0 | -5>(0)
  const [rainSafeOnly, setRainSafeOnly] = useState(false)
  const [formalityDelta, setFormalityDelta] = useState<-1 | 0 | 1>(0)
  const [preferIdleOnly, setPreferIdleOnly] = useState(false)
  const [advisorOpen, setAdvisorOpen] = useState(false)
  const [chatMessages, setChatMessages] = useState<RecommendationChatMessage[]>([])
  const [chatInput, setChatInput] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [chatMeta, setChatMeta] = useState<{
    mode: 'llm' | 'local'
    modelUsed?: string
    followUps: string[]
  } | null>(null)
  const [savingRagId, setSavingRagId] = useState<string | null>(null)
  const [detailInsp, setDetailInsp] = useState<InspirationItem | null>(null)
  const [confirmDeleteInspId, setConfirmDeleteInspId] = useState<string | null>(null)

  const [calMonthDate, setCalMonthDate] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const [selectedDate, setSelectedDate] = useState(() => formatDateIso(new Date()))
  const [logPickerOpen, setLogPickerOpen] = useState(false)

  const monthKey = formatYearMonth(calMonthDate)
  const manualWeatherCity = settings.weatherCity?.trim() || ''
  const [geoCoords, setGeoCoords] = useState<CachedGeoCoords | null>(() => getCachedGeoCoords())
  const [locating, setLocating] = useState(false)
  const [cityEditorOpen, setCityEditorOpen] = useState(false)
  const [cityDraft, setCityDraft] = useState('')

  useEffect(() => {
    if (manualWeatherCity) return
    let cancelled = false

    const locate = async () => {
      if (!isBrowserGeolocationAvailable()) return
      const silent = await trySilentBrowserGeoCoords()
      if (!cancelled && silent) {
        setGeoCoords(silent)
        return
      }
      if (!getCachedGeoCoords()) {
        try {
          if (typeof window !== 'undefined' && window.sessionStorage.getItem('atelier.geo.prompted') === '1') {
            return
          }
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem('atelier.geo.prompted', '1')
          }
          const coords = await requestBrowserGeoCoords(7000)
          if (!cancelled) {
            setGeoCoords(coords)
          }
        } catch {
          // Denied or unavailable — server IP auto-location seamlessly handles it
        }
      }
    }

    void locate()
    return () => {
      cancelled = true
    }
  }, [manualWeatherCity])

  const weatherParams = useMemo(() => {
    if (manualWeatherCity) return { city: manualWeatherCity }
    if (geoCoords) return { lat: geoCoords.lat, lon: geoCoords.lon }
    return { auto: true }
  }, [manualWeatherCity, geoCoords])

  const weatherRes = useQuery({ ...weatherQuery(weatherParams), retry: false })
  const inspirationsRes = useQuery({ ...inspirationsQuery(), retry: false })
  const calendarRes = useQuery({ ...calendarQuery(monthKey), retry: false })
  const outfitsRes = useQuery({ ...outfitsQuery, retry: false })

  const handleApplyManualCity = async () => {
    const nextCity = cityDraft.trim()
    try {
      await updateAtelierSettings({ weatherCity: nextCity })
      await queryClient.invalidateQueries({ queryKey: ['atelier', 'weather'] })
      setCityEditorOpen(false)
      toast.success(nextCity ? t('已切换天气城市：{city}', { city: nextCity }) : t('已恢复自动定位天气'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('保存失败'))
    }
  }

  const handleAutoLocate = async () => {
    setLocating(true)
    try {
      if (manualWeatherCity) {
        await updateAtelierSettings({ weatherCity: '' })
      }
      if (!isBrowserGeolocationAvailable()) {
        clearCachedGeoCoords()
        setGeoCoords(null)
        await queryClient.invalidateQueries({ queryKey: ['atelier', 'weather'] })
        setCityEditorOpen(false)
        toast.info(t('当前为非 HTTPS 访问，已自动切换为网络 IP 定位；如需精确城市可手动输入'))
        return
      }
      try {
        const coords = await requestBrowserGeoCoords(8000)
        setGeoCoords(coords)
        await queryClient.invalidateQueries({ queryKey: ['atelier', 'weather'] })
        setCityEditorOpen(false)
        toast.success(t('已更新为当前位置实时天气'))
      } catch (err) {
        clearCachedGeoCoords()
        setGeoCoords(null)
        await queryClient.invalidateQueries({ queryKey: ['atelier', 'weather'] })
        const code = err instanceof Error ? err.message : ''
        toast.info(
          code === 'denied'
            ? t('定位权限未开启，已使用网络 IP 自动定位')
            : t('GPS 暂不可用，已切换为网络 IP 自动定位'),
        )
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('定位失败'))
    } finally {
      setLocating(false)
    }
  }

  const weather = weatherRes.data
  const effectiveWeatherTemp = weather ? weather.tempC + tempOffset : undefined
  const effectiveWeatherCondition = rainSafeOnly ? '雨' : weather?.condition
  const inspirations = inspirationsRes.data ?? []
  const calendarRecords = calendarRes.data ?? {}
  const outfits = outfitsRes.data ?? []

  const wardrobeMap = useMemo(
    () => new Map(activeWardrobe.map((w) => [w.id, w])),
    [activeWardrobe],
  )

  const resolveItems = (ids: string[]): WardrobeItem[] =>
    ids.map((id) => wardrobeMap.get(id)).filter((g): g is WardrobeItem => Boolean(g))

  const fetchRag = async (q: string) => {
    setRagLoading(true)
    try {
      const list = await queryRecommendations({
        query: q.trim() || undefined,
        weatherTemp: effectiveWeatherTemp,
        weatherCondition: effectiveWeatherCondition,
        preferIdle: preferIdleOnly || undefined,
        formalityDelta: formalityDelta || undefined,
        limit: 6,
      })
      setRagResults(list)
    } catch {
      setRagResults([])
    } finally {
      setRagLoading(false)
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchRag(ragPrompt)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [ragPrompt, effectiveWeatherTemp, effectiveWeatherCondition, preferIdleOnly, formalityDelta])

  const sendAdvisorMessage = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || chatLoading) return
    const nextHistory: RecommendationChatMessage[] = [
      ...chatMessages,
      { role: 'user', content: trimmed },
    ]
    setChatMessages(nextHistory)
    setChatInput('')
    setChatLoading(true)
    try {
      const res = await chatRecommendations({
        messages: nextHistory,
        context: {
          weatherTemp: effectiveWeatherTemp,
          weatherCondition: effectiveWeatherCondition,
          city: weather?.city,
          preferIdle: preferIdleOnly || undefined,
          formalityDelta: formalityDelta || undefined,
        },
      })
      setChatMessages([...nextHistory, { role: 'assistant', content: res.reply }])
      setChatMeta({ mode: res.mode, modelUsed: res.modelUsed, followUps: res.followUps })
      if (res.recommendations.length > 0) {
        setRagResults(res.recommendations)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('对话推荐失败'))
    } finally {
      setChatLoading(false)
    }
  }

  const handleSaveRagAsOutfit = async (rec: RagRecommendation) => {
    const items = resolveItems(rec.itemIds)
    if (items.length === 0) {
      toast.error(t('推荐单品已不在衣橱中'))
      return
    }
    setSavingRagId(rec.id)
    try {
      const composite = await exportAndUploadOutfitComposite(items, { mode: 'mannequin' })
      const meta = deriveOutfitMetadata(items)
      const created = await createOutfit({
        name: rec.title,
        scene: rec.scene,
        season: rec.season || meta.season,
        tempRange: rec.tempRange || meta.tempRange,
        styleTags: rec.styleTags.length ? rec.styleTags : meta.styleTags,
        notes: rec.reasoning,
        canonicalAssetId: composite.id,
        members: items.map((item) => ({
          slot: getWardrobeItemCategory(item),
          wardrobeItemVersionId: item.currentVersion.id,
        })),
      })
      await queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] })
      toast.success(t('已存入衣橱套装「{name}」', { name: created.name }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('保存套装失败'))
    } finally {
      setSavingRagId(null)
    }
  }

  const handleLogCalendar = async (
    dateIso: string,
    payload: {
      name: string
      itemIds: string[]
      outfitId?: string
      inspirationId?: string
      tryOnAssetId?: string
      weather?: string
    },
  ) => {
    try {
      await upsertCalendarEntry(dateIso, payload)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['atelier', 'calendar'] }),
        queryClient.invalidateQueries({ queryKey: ['wardrobe', 'items'] }),
        queryClient.invalidateQueries({ queryKey: ['business', 'outfits'] }),
      ])
      toast.success(t('已记录至 {date} 穿搭日历', { date: dateIso }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('日历打卡失败'))
    }
  }

  const handleClearCalendarDay = async (dateIso: string) => {
    try {
      await deleteCalendarEntry(dateIso)
      await queryClient.invalidateQueries({ queryKey: ['atelier', 'calendar'] })
      toast.success(t('已清除当日穿搭记录'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('清除失败'))
    }
  }

  const handleDeleteInspiration = async (id: string) => {
    try {
      await deleteInspiration(id)
      await queryClient.invalidateQueries({ queryKey: ['atelier', 'inspirations'] })
      setConfirmDeleteInspId(null)
      setDetailInsp(null)
      toast.success(t('已删除成片'))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('删除成片失败'))
    }
  }

  // Real YYYY-MM calendar math (Monday-first grid)
  const calYear = calMonthDate.getFullYear()
  const calMonthIdx = calMonthDate.getMonth()
  const daysInMonth = new Date(calYear, calMonthIdx + 1, 0).getDate()
  const leadingBlanks = (new Date(calYear, calMonthIdx, 1).getDay() + 6) % 7
  const dayNumbers = Array.from({ length: daysInMonth }, (_, i) => i + 1)

  const shiftMonth = (delta: number) => {
    const next = new Date(calYear, calMonthIdx + delta, 1)
    setCalMonthDate(next)
    setSelectedDate(`${formatYearMonth(next)}-01`)
  }

  const dayRecord = calendarRecords[selectedDate]

  return (
    <section className="page-shell">
      <header className="app-topbar">
        <div className="topbar-left" />
        <div className="topbar-center">
          <h1 className="topbar-title">{t('灵感与日历')}</h1>
        </div>
        <div className="topbar-right">
          {subTab === 'calendar' && (
            <button
              type="button"
              className="topbar-pill-btn"
              onClick={() => setLogPickerOpen(true)}
            >
              {t('打卡')}
            </button>
          )}
        </div>
      </header>

      <div className="subtab-bar">
        <button
          type="button"
          className={`subtab-item ${subTab === 'rag' ? 'is-active' : ''}`}
          onClick={() => setSubTab('rag')}
        >
          {t('AI 推荐')}
        </button>
        <button
          type="button"
          className={`subtab-item ${subTab === 'gallery' ? 'is-active' : ''}`}
          onClick={() => setSubTab('gallery')}
        >
          {t('成片画册')}
        </button>
        <button
          type="button"
          className={`subtab-item ${subTab === 'calendar' ? 'is-active' : ''}`}
          onClick={() => setSubTab('calendar')}
        >
          {t('穿搭日历')}
        </button>
      </div>

      {/* TAB 1: WARDROBE AI RAG SMART RECOMMENDATIONS */}
      {subTab === 'rag' && (
        <div className="page-inner">
          <div className="mb-3 rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[var(--ink-secondary)]">
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 font-medium text-[var(--ink-primary)] hover:underline"
                  onClick={() => {
                    setCityDraft(manualWeatherCity)
                    setCityEditorOpen((v) => !v)
                  }}
                >
                  <Icon name="mapPin" size={13} />
                  {weather
                    ? `${weather.city} · ${effectiveWeatherTemp ?? weather.tempC}°C ${effectiveWeatherCondition ?? weather.condition}`
                    : t('今日穿搭气候')}
                </button>
                {weather && (
                  <span>
                    {t('降水 {p}%', { p: weather.rainProb })} ·{' '}
                    {weather.source === 'live' ? t('实时天气') : t('离线参考')}
                  </span>
                )}
                {weather?.locationSource && weather.locationSource !== 'fallback' && (
                  <span className="meta-tag-pill">
                    {weather.locationSource === 'gps'
                      ? t('GPS 定位')
                      : weather.locationSource === 'ip'
                        ? t('网络定位')
                        : t('手动城市')}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  className={`chip-btn sm ${cityEditorOpen ? 'is-active' : ''}`}
                  onClick={() => {
                    setCityDraft(manualWeatherCity)
                    setCityEditorOpen((v) => !v)
                  }}
                >
                  {t('切换城市')}
                </button>
                <button
                  type="button"
                  className={`chip-btn sm ${advisorOpen ? 'is-active' : ''}`}
                  onClick={() => setAdvisorOpen((v) => !v)}
                >
                  <Icon name="spark" size={12} />
                  {advisorOpen ? t('收起穿搭顾问对话') : t('多轮 AI 穿搭顾问')}
                </button>
              </div>
            </div>

            {cityEditorOpen && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2.5">
                <input
                  className="field-input sm min-w-[180px] flex-1"
                  value={cityDraft}
                  onChange={(e) => setCityDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      void handleApplyManualCity()
                    }
                  }}
                  placeholder={t('输入城市名，留空则自动定位')}
                />
                <button
                  type="button"
                  className="btn-obsidian sm"
                  onClick={() => void handleApplyManualCity()}
                >
                  {t('应用')}
                </button>
                <button
                  type="button"
                  className="chip-btn sm"
                  disabled={locating}
                  onClick={() => void handleAutoLocate()}
                >
                  {locating ? t('定位中…') : t('重新定位')}
                </button>
              </div>
            )}
          </div>

          {advisorOpen && (
            <div className="mb-4 rounded-2xl border border-[var(--border)] bg-[var(--surface-elevated)] p-3.5">
              <div className="mb-2 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <strong className="text-[var(--ink-primary)]">{t('多轮智能穿搭顾问')}</strong>
                  {chatMeta && (
                    <span className="meta-tag-pill">
                      {chatMeta.mode === 'llm'
                        ? t('大模型：{model}', { model: chatMeta.modelUsed || 'OpenAI' })
                        : t('本地规则顾问（离线可用）')}
                    </span>
                  )}
                </div>
                {chatMessages.length > 0 && (
                  <button
                    type="button"
                    className="chip-btn sm"
                    onClick={() => {
                      setChatMessages([])
                      setChatMeta(null)
                      void fetchRag(ragPrompt)
                    }}
                  >
                    {t('重置对话')}
                  </button>
                )}
              </div>

              <div className="mb-2.5 max-h-56 space-y-2 overflow-y-auto pr-1 text-xs">
                {chatMessages.length === 0 ? (
                  <p className="rounded-lg bg-[var(--bg-stone)]/60 p-2.5 text-[var(--ink-secondary)]">
                    {t('试试对我说：“明天去见客户但可能下雨，帮我避开白鞋”，或者“我今天降温想穿暖一点”。系统会记住多轮限制并结合衣橱实体推荐。')}
                  </p>
                ) : (
                  chatMessages.map((msg, idx) => (
                    <div
                      key={`${msg.role}-${idx}`}
                      className={`rounded-xl px-3 py-2 leading-relaxed ${
                        msg.role === 'user'
                          ? 'ml-auto max-w-[85%] bg-[var(--ink)] text-[var(--btn-ink-fg)]'
                          : 'mr-auto max-w-[92%] bg-[var(--bg-stone)]/70 text-[var(--ink-primary)]'
                      }`}
                    >
                      {msg.content}
                    </div>
                  ))
                )}
              </div>

              {chatMeta && chatMeta.followUps.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {chatMeta.followUps.map((fq) => (
                    <button
                      key={fq}
                      type="button"
                      className="chip-btn sm"
                      disabled={chatLoading}
                      onClick={() => void sendAdvisorMessage(fq)}
                    >
                      {fq}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex gap-2">
                <input
                  className="field-input sm flex-1"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void sendAdvisorMessage(chatInput)
                    }
                  }}
                  placeholder={t('补充你的限制或需求，如：避开裙装 / 更正式一点…')}
                />
                <button
                  type="button"
                  className="btn-obsidian sm"
                  disabled={chatLoading || !chatInput.trim()}
                  onClick={() => void sendAdvisorMessage(chatInput)}
                >
                  {chatLoading ? t('思考中…') : t('发送')}
                </button>
              </div>
            </div>
          )}

          <div className="rag-composer-card">
            <div className="rag-input-row">
              <Icon name="spark" size={16} />
              <input
                value={ragPrompt}
                onChange={(e) => setRagPrompt(e.target.value)}
                placeholder={t('输入天气、场合或想搭的单品，如：18°C 下雨见客户…')}
              />
              {ragPrompt && (
                <button type="button" onClick={() => setRagPrompt('')}>
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
            <div className="rag-chip-row">
              {QUICK_RAG_CHIPS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className={`chip-btn sm ${ragPrompt === q ? 'is-active' : ''}`}
                  onClick={() => setRagPrompt(q)}
                >
                  {q}
                </button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                className={`chip-btn sm ${formalityDelta === 1 ? 'is-active' : ''}`}
                onClick={() => setFormalityDelta((v) => (v === 1 ? 0 : 1))}
              >
                {t('更正式 +1')}
              </button>
              <button
                type="button"
                className={`chip-btn sm ${formalityDelta === -1 ? 'is-active' : ''}`}
                onClick={() => setFormalityDelta((v) => (v === -1 ? 0 : -1))}
              >
                {t('更休闲 -1')}
              </button>
              <button
                type="button"
                className={`chip-btn sm ${tempOffset === -5 ? 'is-active' : ''}`}
                onClick={() => setTempOffset((v) => (v === -5 ? 0 : -5))}
              >
                {t('降温 -5°C')}
              </button>
              <button
                type="button"
                className={`chip-btn sm ${rainSafeOnly ? 'is-active' : ''}`}
                onClick={() => setRainSafeOnly((v) => !v)}
              >
                {t('雨天避怕水')}
              </button>
              <button
                type="button"
                className={`chip-btn sm ${preferIdleOnly ? 'is-active' : ''}`}
                onClick={() => setPreferIdleOnly((v) => !v)}
              >
                {t('优先唤醒闲置')}
              </button>
            </div>
          </div>

          {ragResults.length === 0 && !ragLoading ? (
            <div className="empty-catalog">
              <Icon name="spark" size={28} />
              <strong>{t('暂无可推荐的搭配组合')}</strong>
              <p>{t('请先在「我的衣橱」录入几件不同品类的单品，AI 推荐将基于真实在柜衣物实时生成')}</p>
            </div>
          ) : (
            <div className={`rag-feed ${ragLoading ? 'is-fading' : ''}`}>
              {ragResults.map((rec) => {
                const items = resolveItems(rec.itemIds)
                const revivedItem = rec.revivesIdleId ? wardrobeMap.get(rec.revivesIdleId) : null
                return (
                  <article key={rec.id} className="rag-card">
                    <div className="rag-card-visual is-mannequin-bg">
                      <OutfitCollage items={items} mode="mannequin" compact />
                      <span className="rag-match-pill">
                        {t('{n}% 命中衣橱', { n: rec.matchScore })}
                      </span>
                    </div>
                    <div className="rag-card-body">
                      <div className="rag-card-head">
                        <span className="eyebrow">
                          {rec.scene} · {rec.tempRange}
                        </span>
                        <h3>{rec.title}</h3>
                      </div>

                      <p className="rag-reasoning">{rec.reasoning}</p>

                      <div className="rag-tags-row">
                        {rec.colorHarmonyLabel && (
                          <span className="meta-tag-pill">
                            {rec.colorHarmonyLabel}
                          </span>
                        )}
                        {rec.silhouetteNote && (
                          <span className="meta-tag-pill">
                            {rec.silhouetteNote}
                          </span>
                        )}
                        {revivedItem && (
                          <span className="meta-tag-pill is-accent">
                            {t('唤醒闲置：{name}', { name: revivedItem.currentVersion.name })}
                          </span>
                        )}
                        {typeof rec.recentRepeatCount === 'number' && rec.recentRepeatCount > 0 && (
                          <span className="meta-tag-pill" style={{ color: '#9c5a20' }}>
                            {t('近7日穿过 {n} 次', { n: rec.recentRepeatCount })}
                          </span>
                        )}
                        {rec.styleTags.map((tag) => (
                          <span key={tag} className="meta-tag-pill">
                            {tag}
                          </span>
                        ))}
                      </div>

                      {(rec.paletteHex && rec.paletteHex.length > 0) && (
                        <div className="mb-2 flex items-center gap-1.5">
                          {rec.paletteHex.map((hex) => (
                            <span
                              key={hex}
                              title={hex}
                              className="inline-block h-3 w-3 rounded-full border border-[var(--border-strong)]"
                              style={{ backgroundColor: hex }}
                            />
                          ))}
                          {rec.weatherWarning && (
                            <span className="ml-1 text-[11px]" style={{ color: '#9c5a20' }}>
                              {rec.weatherWarning}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="rag-item-thumbs">
                        {items.map((g) => (
                          <span key={g.id} title={g.currentVersion.name}>
                            <img src={getWardrobeItemImage(g)} alt={g.currentVersion.name} />
                          </span>
                        ))}
                      </div>

                      <div className="rag-card-actions">
                        <button
                          type="button"
                          className="btn-ghost sm"
                          onClick={() => {
                            applySelection(rec.itemIds)
                            void navigate({ to: '/compose' })
                            toast.success(t('已将「{name}」载入搭配台', { name: rec.title }))
                          }}
                        >
                          {t('去搭配台')}
                        </button>
                        <button
                          type="button"
                          className="btn-ghost sm"
                          disabled={savingRagId === rec.id}
                          onClick={() => void handleSaveRagAsOutfit(rec)}
                        >
                          {savingRagId === rec.id ? t('保存中…') : t('存为套装')}
                        </button>
                        <button
                          type="button"
                          className="btn-obsidian sm"
                          onClick={() => requestTryOn({ items })}
                        >
                          <Icon name="spark" size={13} />
                          {t('AI 试穿')}
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: REAL AI TRY-ON GALLERY (成片画册) */}
      {subTab === 'gallery' && (
        <div className="page-inner">
          {inspirations.length === 0 ? (
            <div className="empty-catalog">
              <Icon name="image" size={28} />
              <strong>{t('成片画册暂无记录')}</strong>
              <p>{t('在 AI 试穿室生成真人试穿成片后，可点击「存入成片画册」归档收藏')}</p>
            </div>
          ) : (
            <div className="lookbook-grid">
              {inspirations.map((insp) => (
                <article
                  key={insp.id}
                  className="editorial-card"
                  onClick={() => setDetailInsp(insp)}
                >
                  <div className="editorial-card-stage">
                    <img
                      src={insp.assetContentUrl}
                      alt={insp.title}
                      className="editorial-photo"
                    />
                    <span className="card-tag-tl is-dark">{t('真人试穿')}</span>
                    {insp.calendarDay && (
                      <span className="card-tag-bl">
                        {t('{day}日已穿', { day: insp.calendarDay })}
                      </span>
                    )}
                    <button
                      type="button"
                      className={`heart-float ${insp.favorite ? 'is-fav' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void patchInspiration(insp.id, { favorite: !insp.favorite }).then(() =>
                          queryClient.invalidateQueries({ queryKey: ['atelier', 'inspirations'] }),
                        )
                      }}
                    >
                      <Icon name="heart" size={14} filled={insp.favorite} />
                    </button>
                  </div>
                  <div className="editorial-card-meta">
                    <strong>{insp.title}</strong>
                    <span>
                      {insp.scene} · {insp.date}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: REAL YYYY-MM CALENDAR */}
      {subTab === 'calendar' && (
        <div className="page-inner">
          <div className="calendar-card">
            <div className="calendar-month-head">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="icon-circle-btn"
                  style={{ width: 28, height: 28 }}
                  onClick={() => shiftMonth(-1)}
                  aria-label={t('上个月')}
                >
                  <Icon name="chevronLeft" size={14} />
                </button>
                <strong>
                  {calYear} 年 {calMonthIdx + 1} 月
                </strong>
                <button
                  type="button"
                  className="icon-circle-btn"
                  style={{ width: 28, height: 28 }}
                  onClick={() => shiftMonth(1)}
                  aria-label={t('下个月')}
                >
                  <Icon name="chevron" size={14} />
                </button>
              </div>
              <span>
                {t('已记录 {n} 天 · 支持关联试穿成片', {
                  n: Object.keys(calendarRecords).length,
                })}
              </span>
            </div>
            <div className="cal-weekdays">
              {['一', '二', '三', '四', '五', '六', '日'].map((d) => (
                <span key={d}>{d}</span>
              ))}
            </div>
            <div className="cal-grid">
              {Array.from({ length: leadingBlanks }).map((_, i) => (
                <div key={`blank-${i}`} className="cal-day is-blank" aria-hidden="true" />
              ))}
              {dayNumbers.map((day) => {
                const dateIso = `${monthKey}-${pad2(day)}`
                const rec = calendarRecords[dateIso]
                const recItems = rec ? resolveItems(rec.itemIds) : []
                return (
                  <button
                    key={dateIso}
                    type="button"
                    className={`cal-day ${selectedDate === dateIso ? 'is-selected' : ''} ${
                      rec ? 'has-look' : ''
                    }`}
                    onClick={() => setSelectedDate(dateIso)}
                  >
                    <em>{day}</em>
                    {rec && (
                      <div className="cal-day-thumb">
                        {rec.tryOnImageUrl ? (
                          <img
                            src={rec.tryOnImageUrl}
                            alt={rec.name}
                            className="cal-tryon-photo"
                          />
                        ) : (
                          <OutfitCollage
                            items={recItems.slice(0, 4)}
                            mode="mannequin"
                            compact
                          />
                        )}
                      </div>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="day-summary-card">
            {dayRecord ? (
              <>
                <div
                  className="day-summary-thumb is-mannequin-bg"
                  onClick={() => {
                    const linked = inspirations.find((x) => x.id === dayRecord.inspirationId)
                    if (linked) setDetailInsp(linked)
                  }}
                >
                  {dayRecord.tryOnImageUrl ? (
                    <img
                      src={dayRecord.tryOnImageUrl}
                      alt={dayRecord.name}
                      className="editorial-photo"
                    />
                  ) : (
                    <OutfitCollage
                      items={resolveItems(dayRecord.itemIds)}
                      mode="mannequin"
                      compact
                    />
                  )}
                </div>
                <div className="day-summary-info">
                  <span className="eyebrow">
                    {selectedDate} · {dayRecord.weather || '19°C 多云'} ·{' '}
                    {dayRecord.tryOnImageUrl ? t('已关联试穿成片') : t('无头套装记录')}
                  </span>
                  <strong>{dayRecord.name}</strong>
                  <div className="day-summary-btns">
                    <button
                      type="button"
                      className="btn-ghost sm"
                      onClick={() => {
                        applySelection(dayRecord.itemIds, {
                          outfitId: dayRecord.outfitId ?? undefined,
                        })
                        void navigate({ to: '/compose' })
                        toast.success(t('已将「{name}」载入搭配台', { name: dayRecord.name }))
                      }}
                    >
                      {t('再搭一次')}
                    </button>
                    {dayRecord.inspirationId ? (
                      <button
                        type="button"
                        className="btn-obsidian sm"
                        onClick={() => {
                          const linked = inspirations.find(
                            (x) => x.id === dayRecord.inspirationId,
                          )
                          if (linked) setDetailInsp(linked)
                        }}
                      >
                        {t('看成片详情')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn-obsidian sm"
                        onClick={() =>
                          requestTryOn({
                            itemIds: dayRecord.itemIds,
                            outfitId: dayRecord.outfitId ?? undefined,
                          })
                        }
                      >
                        {t('补充 AI 试穿')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-danger-ghost"
                      onClick={() => void handleClearCalendarDay(selectedDate)}
                    >
                      {t('清除当日记录')}
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="day-empty-inline">
                <span>{t('{date} 尚未记录穿搭', { date: selectedDate })}</span>
                <button
                  type="button"
                  className="btn-obsidian sm"
                  onClick={() => setLogPickerOpen(true)}
                >
                  {t('选择套装/成片打卡')}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Calendar Checkin Modal */}
      {logPickerOpen && (
        <div className="sheet-backdrop" onClick={() => setLogPickerOpen(false)}>
          <div className="sheet-card" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{t('记录 {date} 穿搭', { date: selectedDate })}</h3>
                <p>{t('可直接选用试穿成片、衣橱套装或当前搭配台造型')}</p>
              </div>
              <button
                type="button"
                className="icon-circle-btn"
                onClick={() => setLogPickerOpen(false)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
            <div className="action-list-sheet">
              <button
                type="button"
                className="is-obsidian"
                onClick={() => {
                  void handleLogCalendar(selectedDate, {
                    name: t('搭配台当日造型'),
                    itemIds: activeItems.map((i) => i.id),
                    weather: weather ? `${weather.tempC}°C ${weather.condition}` : '18°C 多云',
                  })
                  setLogPickerOpen(false)
                }}
              >
                <Icon name="spark" size={16} />
                <span>{t('用当前搭配台组合打卡（{n} 件）', { n: activeItems.length })}</span>
              </button>
              {outfits.map((o) => {
                const linkedInsp = inspirations.find((i) => i.outfitId === o.id)
                const memberItemIds = (o.currentVersion?.members ?? [])
                  .map((m) => m.wardrobeItemId)
                  .filter((id): id is string => Boolean(id))
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      void handleLogCalendar(selectedDate, {
                        name: o.name,
                        itemIds: memberItemIds,
                        outfitId: o.id,
                        inspirationId: linkedInsp?.id,
                        tryOnAssetId: o.tryOnAssetId ?? undefined,
                        weather: o.tempRange || '18°C – 24°C',
                      })
                      setLogPickerOpen(false)
                    }}
                  >
                    <Icon name="layers" size={16} />
                    <span>
                      {o.name}（{o.tryOnImageUrl ? t('含真人试穿成片') : t('无头原图')}）
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* Inspiration Detail Modal */}
      {detailInsp && (
        <div className="sheet-backdrop" onClick={() => setDetailInsp(null)}>
          <div className="sheet-card is-tall" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-grabber" />
            <div className="sheet-head">
              <div>
                <h3>{detailInsp.title}</h3>
                <p>
                  {detailInsp.scene} · {detailInsp.date} · {detailInsp.quality}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="icon-circle-btn"
                  style={{ color: 'var(--danger)' }}
                  title={t('删除成片')}
                  onClick={() => setConfirmDeleteInspId(detailInsp.id)}
                >
                  <Icon name="trash" size={15} />
                </button>
                <button
                  type="button"
                  className="icon-circle-btn"
                  onClick={() => setDetailInsp(null)}
                >
                  <Icon name="x" size={16} />
                </button>
              </div>
            </div>

            {confirmDeleteInspId === detailInsp.id && (
              <div className="confirm-preview-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="text-xs font-medium">{t('确认从画册删除此成片？')}</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="chip-btn sm"
                    onClick={() => setConfirmDeleteInspId(null)}
                  >
                    {t('取消')}
                  </button>
                  <button
                    type="button"
                    className="btn-danger-ghost"
                    onClick={() => void handleDeleteInspiration(detailInsp.id)}
                  >
                    {t('确认删除')}
                  </button>
                </div>
              </div>
            )}

            <div className="insp-detail-hero">
              <img src={detailInsp.assetContentUrl} alt={detailInsp.title} />
            </div>

            <div className="meta-grid-4">
              <div>
                <small>{t('试穿底图')}</small>
                <strong>{detailInsp.portraitLabel || t('默认底图')}</strong>
              </div>
              <div>
                <small>{t('动作姿势')}</small>
                <strong>{detailInsp.poseLabel || t('自然站姿')}</strong>
              </div>
              <div>
                <small>{t('画质档位')}</small>
                <strong>{detailInsp.quality}</strong>
              </div>
              <div>
                <small>{t('随机种子')}</small>
                <strong>{detailInsp.seed || '-'}</strong>
              </div>
            </div>

            <div className="sheet-section">
              <label className="sheet-label">{t('关联衣橱单品（反推复用）')}</label>
              <div className="mini-slot-chips">
                {resolveItems(detailInsp.itemIds).map((g) => (
                  <span key={g.id} className="slot-chip">
                    <img src={getWardrobeItemImage(g)} alt={g.currentVersion.name} />
                    <span>{g.currentVersion.name}</span>
                  </span>
                ))}
              </div>
            </div>

            <div className="sheet-actions is-three">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  const target = detailInsp
                  setDetailInsp(null)
                  void handleLogCalendar(formatDateIso(new Date()), {
                    name: target.title,
                    itemIds: target.itemIds,
                    outfitId: target.outfitId ?? undefined,
                    inspirationId: target.id,
                    tryOnAssetId: target.assetId,
                    weather: weather ? `${weather.tempC}°C ${weather.condition}` : '18°C 多云',
                  })
                }}
              >
                {t('记入日历')}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  const target = detailInsp
                  setDetailInsp(null)
                  applySelection(target.itemIds, {
                    outfitId: target.outfitId ?? undefined,
                    outfitVersionId: target.outfitVersionId ?? undefined,
                  })
                  void navigate({ to: '/compose' })
                }}
              >
                {t('再搭一次')}
              </button>
              <button
                type="button"
                className="btn-obsidian"
                onClick={() => {
                  const target = detailInsp
                  setDetailInsp(null)
                  requestTryOn({
                    itemIds: target.itemIds,
                    outfitId: target.outfitId ?? undefined,
                    outfitVersionId: target.outfitVersionId ?? undefined,
                  })
                }}
              >
                {t('同款再试')}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
