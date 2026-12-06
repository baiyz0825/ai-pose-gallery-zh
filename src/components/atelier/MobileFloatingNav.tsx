import { useLocation, useNavigate } from '@tanstack/react-router'
import { Icon, type IconName } from '@/components/atelier/Icons'
import { t } from '@/i18n'

export function MobileFloatingNav() {
  const location = useLocation()
  const navigate = useNavigate()
  const pathname = location.pathname

  if (pathname === '/studio' || pathname === '/guide') {
    return null
  }

  const isGallery =
    pathname === '/poses' || pathname === '/costumes' || pathname === '/portraits'

  const tabs: ReadonlyArray<{
    path: '/compose' | '/inspiration' | '/wardrobe' | '/poses' | '/settings'
    label: string
    icon: IconName
    active: boolean
  }> = [
    { path: '/compose', label: t('搭配'), icon: 'spark', active: pathname === '/compose' },
    { path: '/inspiration', label: t('灵感'), icon: 'calendar', active: pathname === '/inspiration' },
    {
      path: '/wardrobe',
      label: t('衣橱'),
      icon: 'wardrobe',
      active: pathname === '/wardrobe' || pathname === '/outfits',
    },
    { path: '/poses', label: t('图库'), icon: 'image', active: isGallery },
    { path: '/settings', label: t('设置'), icon: 'settings', active: pathname === '/settings' },
  ]

  return (
    <div className="floating-nav-wrap">
      <nav className="floating-tabbar" aria-label={t('主导航')}>
        {tabs.map((item) => (
          <button
            key={item.path}
            type="button"
            className={`floating-tab ${item.active ? 'is-active' : ''}`}
            onClick={() => {
              if (item.path === '/wardrobe') {
                void navigate({ to: '/wardrobe', search: { rail: '全部' } })
              } else {
                void navigate({ to: item.path })
              }
            }}
          >
            <Icon name={item.icon} size={19} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  )
}
