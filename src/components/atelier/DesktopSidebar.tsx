import { useLocation, useNavigate } from '@tanstack/react-router'
import { Icon } from '@/components/atelier/Icons'
import { t } from '@/i18n'
import { useAtelier } from '@/store/atelierStore'

export function DesktopSidebar() {
  const location = useLocation()
  const navigate = useNavigate()
  const {
    activeWardrobe,
    totalOutfitCount,
    remainingCredits,
    weeklyBudget,
    studioRun,
    activeRenderCount,
    unreadCompletedCount,
    clearUnreadCompleted,
    setTaskDrawerOpen,
  } = useAtelier()

  const pathname = location.pathname
  const search = location.search as { rail?: string }
  const isOutfitsActive =
    pathname === '/outfits' ||
    pathname === '/costumes' ||
    (pathname === '/wardrobe' && search?.rail === '套装')
  const isWardrobeActive = pathname === '/wardrobe' && search?.rail !== '套装'
  const isGalleryActive = pathname === '/poses' || pathname === '/portraits'
  const isSettingsActive = pathname === '/settings' || pathname === '/guide'

  return (
    <aside className="desktop-sidebar">
      <div className="brand-block">
        <span className="brand-wordmark">ATELIER</span>
        <span className="brand-sub">PERSONAL WARDROBE</span>
      </div>

      <div className="sidebar-group">
        <span className="sidebar-label">{t('日常创作')}</span>
        <button
          type="button"
          className={`side-link ${pathname === '/compose' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/compose' })}
        >
          <Icon name="spark" size={17} />
          <span>{t('搭配台')}</span>
        </button>
        <button
          type="button"
          className={`side-link ${pathname === '/studio' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/studio' })}
        >
          <Icon name="bolt" size={17} />
          <span>{t('AI 试穿室')}</span>
          {studioRun.status === 'running' && <em className="side-badge is-live">{t('生成中')}</em>}
        </button>
      </div>

      <div className="sidebar-group">
        <span className="sidebar-label">{t('衣橱与灵感')}</span>
        <button
          type="button"
          className={`side-link ${isWardrobeActive ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/wardrobe', search: { rail: '全部' } })}
        >
          <Icon name="wardrobe" size={17} />
          <span>{t('衣橱单品')}</span>
          <em className="side-count">{activeWardrobe.length}</em>
        </button>
        <button
          type="button"
          className={`side-link ${isOutfitsActive ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/wardrobe', search: { rail: '套装' } })}
        >
          <Icon name="layers" size={17} />
          <span>{t('衣橱套装')}</span>
          <em className="side-count">{totalOutfitCount}</em>
        </button>
        <button
          type="button"
          className={`side-link ${pathname === '/inspiration' ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/inspiration' })}
        >
          <Icon name="calendar" size={17} />
          <span>{t('灵感与日历')}</span>
        </button>
      </div>

      <div className="sidebar-group">
        <span className="sidebar-label">{t('参考与系统')}</span>
        <button
          type="button"
          className={`side-link ${isGalleryActive ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/poses' })}
        >
          <Icon name="image" size={17} />
          <span>{t('参考图库')}</span>
        </button>
        <button
          type="button"
          className={`side-link ${isSettingsActive ? 'is-active' : ''}`}
          onClick={() => void navigate({ to: '/settings' })}
        >
          <Icon name="settings" size={17} />
          <span>{t('偏好设置')}</span>
        </button>
      </div>

      <div className="sidebar-footer-stack">
        <button
          type="button"
          className="sidebar-queue-btn"
          onClick={() => {
            clearUnreadCompleted()
            setTaskDrawerOpen(true)
          }}
        >
          <span className="flex items-center gap-2">
            {activeRenderCount > 0 ? (
              <span className="queue-pulse-dot" />
            ) : (
              <Icon name="clock" size={15} />
            )}
            <span>{t('渲染任务队列')}</span>
          </span>
          {activeRenderCount > 0 ? (
            <em className="side-badge is-live">{activeRenderCount}</em>
          ) : unreadCompletedCount > 0 ? (
            <em className="side-badge is-ready">{unreadCompletedCount}</em>
          ) : null}
        </button>

        <div className="sidebar-quota">
        <div className="sidebar-quota-top">
          <span>{t('本周试穿算力')}</span>
          <strong>
            {remainingCredits}/{weeklyBudget}
          </strong>
        </div>
        <div className="quota-track">
          <div
            className="quota-fill"
            style={{
              width: `${Math.min(100, (remainingCredits / Math.max(1, weeklyBudget)) * 100)}%`,
            }}
          />
        </div>
        <small>{t('本地人台组合与画板零算力')}</small>
        </div>
      </div>
    </aside>
  )
}
