import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router'
import { DesktopSidebar } from '@/components/atelier/DesktopSidebar'
import { ImportReviewModal } from '@/components/atelier/ImportReviewModal'
import { MobileFloatingNav } from '@/components/atelier/MobileFloatingNav'
import { RenderTaskDrawer } from '@/components/atelier/RenderTaskDrawer'
import { TryOnConfirmSheet } from '@/components/atelier/TryOnConfirmSheet'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useLang } from '@/i18n'
import { AtelierProvider } from '@/store/atelierStore'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootLayout,
})

function RootLayout() {
  // 切换语言时以语言为 key 重新渲染界面
  const lang = useLang()
  return (
    <TooltipProvider key={lang}>
      <AtelierProvider>
        <div className="atelier-shell">
          <DesktopSidebar />
          <main className="atelier-main">
            <Outlet />
          </main>
          <MobileFloatingNav />
          <TryOnConfirmSheet />
          <RenderTaskDrawer />
          <ImportReviewModal />
        </div>
        <Toaster />
      </AtelierProvider>
    </TooltipProvider>
  )
}
