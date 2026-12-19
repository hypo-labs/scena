import { createContext, useContext, useMemo } from 'react'
import type { CanvasObject } from './model'
import { layerOrder } from './geometry'

const Layers = createContext<ReadonlyMap<string, number> | undefined>(undefined)
export const LayerProvider = Layers.Provider

// In a legacy board, keep the existing grouping of HTML, ink, images and notes.
// Once a board contains an explicit layer, assign every object a stack position.
// Frames remain beneath their children and pins remain over the artwork.
export function useLayers(objects: CanvasObject[]) {
  const key = useMemo(() => JSON.stringify(objects.map(({ id, kind, layer, color, closed }) => ({ id, kind, layer, color: color === 'transparent' ? color : undefined, closed }))), [objects])
  return useMemo(() => {
    const entries = JSON.parse(key) as Pick<CanvasObject, 'id' | 'kind' | 'layer' | 'color' | 'closed'>[]
    if (!entries.some(object => object.layer !== undefined)) return
    const category = (object: typeof entries[number]) => object.kind === 'frame' ? 0 :
      ['artifact', 'canvas'].includes(object.kind) ? 1 : object.kind === 'image' ? 2 :
      ['note', 'text'].includes(object.kind) ? 4 : 3
    const sorted = entries.filter(object => object.kind !== 'thread').sort((a, b) =>
      Number(b.kind === 'frame') - Number(a.kind === 'frame') ||
      (a.layer ?? 0) - (b.layer ?? 0) || category(a) - category(b) || layerOrder(a, b))
    return new Map(sorted.map((object, index) => [object.id, 2 + index]))
  }, [key])
}

export function useObjectLayer(id: string) {
  return useContext(Layers)?.get(id)
}

export function useLayerMap() {
  return useContext(Layers)
}
