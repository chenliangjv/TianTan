// TianTan's named octree folders contain the renderable numeric root "1".
// The named folder itself has no matching JSON or GLB asset.
export function renderableRootCode(rootNodeCode) {
  const code = String(rootNodeCode || '1')
  return /^\d+$/.test(code) ? code : '1'
}
