import { createFileRoute } from '@tanstack/react-router'
import { WardrobeAssetPage } from '@/routes/wardrobe'

export const Route = createFileRoute('/costumes')({
  staticData: { title: '系统预置套装' },
  component: CostumesRedirectPage,
})

function CostumesRedirectPage() {
  return <WardrobeAssetPage initialRail="套装" initialTab="preset" />
}
