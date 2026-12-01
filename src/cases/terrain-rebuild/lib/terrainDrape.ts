import { Cartographic, Math as CesiumMath, type ImageryProvider, type Viewer } from 'cesium'
import * as THREE from 'three'
import type { TerrainBounds } from './terrainCore'

const BASE_RESOLUTION = 156543.03392804097

export interface ImageryDrapeOptions {
  /** 画布长边上限，默认 2048 */
  maxSize?: number
  /** 单次最多请求的瓦片数，默认 36 */
  maxTiles?: number
  /** 期望地面分辨率（米/像素），默认 1.2 */
  metersPerPixel?: number
}

export interface ImageryDrape {
  texture: THREE.CanvasTexture
  level: number
  tiles: number
  dispose(): void
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function toCartographic(lng: number, lat: number): Cartographic {
  return Cartographic.fromRadians(
    CesiumMath.toRadians(lng),
    CesiumMath.toRadians(lat),
    0
  )
}

/**
 * 从当前影像图层抓取编辑区范围的瓦片，拼成一张 canvas 纹理。
 * 网格改用这张贴图后，未编辑区域与周围 Cesium 影像同色，不会出现一块灰斑。
 */
export async function buildImageryDrape(
  viewer: Viewer,
  bounds: TerrainBounds,
  options: ImageryDrapeOptions = {}
): Promise<ImageryDrape | null> {
  if (typeof document === 'undefined') return null
  const layers = viewer.imageryLayers
  if (!layers || layers.length === 0) return null

  for (let i = 0; i < layers.length; i++) {
    const layer = layers.get(i)
    if (!layer || !layer.show) continue
    if (layer.ready === false) {
      try {
        await Promise.race([
          new Promise<void>((resolve) => {
            const remove = layer.readyEvent.addEventListener(() => {
              remove()
              resolve()
            })
          }),
          new Promise<void>((resolve) => setTimeout(resolve, 1500))
        ])
      } catch {
        continue
      }
    }
    const provider = layer.imageryProvider
    if (!provider) continue
    const result = await drapeFromProvider(provider, bounds, options)
    if (result) return result
  }
  return null
}

async function drapeFromProvider(
  provider: ImageryProvider,
  bounds: TerrainBounds,
  options: ImageryDrapeOptions
): Promise<ImageryDrape | null> {
  const scheme = provider.tilingScheme
  if (
    !scheme ||
    typeof scheme.positionToTileXY !== 'function' ||
    typeof scheme.tileXYToRectangle !== 'function'
  ) {
    return null
  }

  const dLng = bounds.maxLng - bounds.minLng
  const dLat = bounds.maxLat - bounds.minLat
  if (!(dLng > 0) || !(dLat > 0)) return null

  const maxSize = clamp(Math.round(options.maxSize ?? 2048), 256, 4096)
  const maxTiles = clamp(Math.round(options.maxTiles ?? 36), 1, 256)
  const targetMpp = Math.max(0.15, options.metersPerPixel ?? 1.2)
  const centerLat = (bounds.minLat + bounds.maxLat) / 2

  const maxLevel = Math.min(provider.maximumLevel ?? 19, 19)
  const minLevel = provider.minimumLevel ?? 0
  const wanted = Math.log2(
    (BASE_RESOLUTION * Math.cos(CesiumMath.toRadians(centerLat))) / targetMpp
  )

  const rangeAt = (level: number) => {
    const sw = scheme.positionToTileXY(toCartographic(bounds.minLng, bounds.minLat), level)
    const ne = scheme.positionToTileXY(toCartographic(bounds.maxLng, bounds.maxLat), level)
    if (!sw || !ne) return null
    return {
      x0: Math.min(sw.x, ne.x),
      x1: Math.max(sw.x, ne.x),
      y0: Math.min(sw.y, ne.y),
      y1: Math.max(sw.y, ne.y)
    }
  }

  const tileWidth = provider.tileWidth || 256
  const tileHeight = provider.tileHeight || 256
  let level = clamp(Math.floor(wanted), minLevel, maxLevel)
  let range = rangeAt(level)
  while (range) {
    const cols = range.x1 - range.x0 + 1
    const rows = range.y1 - range.y0 + 1
    if (cols * rows <= maxTiles && cols * tileWidth <= maxSize && rows * tileHeight <= maxSize) break
    if (level <= minLevel) break
    level--
    range = rangeAt(level)
  }
  if (!range) return null

  const cols = range.x1 - range.x0 + 1
  const rows = range.y1 - range.y0 + 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(64, cols * tileWidth)
  canvas.height = Math.max(64, rows * tileHeight)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#6b6f5f'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const jobs: Promise<void>[] = []
  let tiles = 0
  for (let y = range.y0; y <= range.y1; y++) {
    for (let x = range.x0; x <= range.x1; x++) {
      const rect = scheme.tileXYToRectangle(x, y, level)
      if (!rect) continue
      const west = CesiumMath.toDegrees(rect.west)
      const east = CesiumMath.toDegrees(rect.east)
      const south = CesiumMath.toDegrees(rect.south)
      const north = CesiumMath.toDegrees(rect.north)
      const px = ((west - bounds.minLng) / dLng) * canvas.width
      const py = ((bounds.maxLat - north) / dLat) * canvas.height
      const pw = ((east - west) / dLng) * canvas.width
      const ph = ((north - south) / dLat) * canvas.height
      if (px + pw < 0 || px > canvas.width || py + ph < 0 || py > canvas.height) continue

      jobs.push(
        Promise.resolve()
          .then(() => provider.requestImage(x, y, level))
          .then((image) => {
            if (!image) return
            const iw = image.width || 0
            const ih = image.height || 0
            if (!iw || !ih) return
            try {
              ctx.drawImage(
                image,
                0,
                0,
                iw,
                ih,
                Math.floor(px),
                Math.floor(py),
                Math.ceil(pw) + 1,
                Math.ceil(ph) + 1
              )
              tiles++
            } catch {
              /* 单张瓦片失败不影响整体 */
            }
          })
          .catch(() => undefined)
      )
    }
  }
  await Promise.all(jobs)
  if (!tiles) return null

  try {
    ctx.getImageData(0, 0, 1, 1)
  } catch {
    return null
  }

  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.anisotropy = 4
  texture.needsUpdate = true

  return {
    texture,
    level,
    tiles,
    dispose() {
      texture.dispose()
    }
  }
}
