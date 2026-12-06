import { createFileRoute } from '@tanstack/react-router'
import { WardrobeAssetPage } from '@/routes/wardrobe'

export const Route = createFileRoute('/outfits')({
  staticData: { title: '衣橱套装' },
  component: OutfitsRoutePage,
})

function OutfitsRoutePage() {
  return <WardrobeAssetPage initialRail="套装" />
}
