import type { OutfitVersion } from '@/api/outfits'
import type { RecipeState } from '@/types/gallery'

export function selectOutfitVersion(recipe: RecipeState, version: OutfitVersion | null): RecipeState {
  if (!version) {
    const { outfitVersionId: _outfitVersionId, wardrobeItemVersionId: _wardrobeItemVersionId, outfitId: _outfitId, ...rest } = recipe
    return rest
  }
  return {
    ...recipe,
    outfitId: version.outfitId,
    outfitVersionId: version.id,
    ...(version.members[0]?.wardrobeItemVersionId
      ? { wardrobeItemVersionId: version.members[0].wardrobeItemVersionId }
      : { wardrobeItemVersionId: undefined }),
  }
}
