/**
 * 平面几何与坐标投影工具。
 *
 * 用 proj4 完成 EPSG:4326 <-> EPSG:3857 投影，并在平面坐标上实现
 * 点包含、点到边界距离与多边形缓冲判断，为网格生成与航线裁剪提供
 * 几何基础，无需引入额外的几何运行库。
 */
import proj4 from 'proj4'
import type { LonLat, XY } from './types'

export const WGS84 = 'EPSG:4326'
export const WEB_MERCATOR = 'EPSG:3857'

/** 经纬度转 Web 墨卡托（米）。 */
export function lonLatToMercator([lon, lat]: LonLat): XY {
  const [x, y] = proj4(WGS84, WEB_MERCATOR, [lon, lat]) as [number, number]
  return { x, y }
}

/** Web 墨卡托（米）转经纬度。 */
export function mercatorToLonLat({ x, y }: XY): LonLat {
  const [lon, lat] = proj4(WEB_MERCATOR, WGS84, [x, y]) as [number, number]
  return [lon, lat]
}

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number }

/** 计算环的包围盒。 */
export function ringBounds(ring: XY[]): Bounds {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const point of ring) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }
  return { minX, minY, maxX, maxY }
}

/** 合并两个包围盒。 */
export function unionBounds(a: Bounds, b: Bounds): Bounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY)
  }
}

/** 绕指定原点旋转一个点（角度制，逆时针为正）。 */
export function rotateAbout(point: XY, origin: XY, angleDeg: number): XY {
  const radians = (angleDeg * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const dx = point.x - origin.x
  const dy = point.y - origin.y
  return {
    x: origin.x + dx * cos - dy * sin,
    y: origin.y + dx * sin + dy * cos
  }
}

/** 多边形面积重心（Shoelace 公式），退化时回退为顶点均值。 */
export function polygonCentroid(ring: XY[]): XY {
  const points = openRing(ring)
  let area = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i]
    const next = points[(i + 1) % points.length]
    const cross = current.x * next.y - next.x * current.y
    area += cross
    cx += (current.x + next.x) * cross
    cy += (current.y + next.y) * cross
  }
  area *= 0.5
  if (Math.abs(area) < 1e-9) {
    let sx = 0
    let sy = 0
    for (const point of points) {
      sx += point.x
      sy += point.y
    }
    return { x: sx / points.length, y: sy / points.length }
  }
  return { x: cx / (6 * area), y: cy / (6 * area) }
}

/** 去掉闭合环末尾重复的首点。 */
export function openRing(ring: XY[]): XY[] {
  if (ring.length > 1) {
    const first = ring[0]
    const last = ring[ring.length - 1]
    if (Math.abs(first.x - last.x) < 1e-9 && Math.abs(first.y - last.y) < 1e-9) {
      return ring.slice(0, -1)
    }
  }
  return ring
}

/** 射线法判断点是否落在单个环内。 */
export function isPointInRing(point: XY, ring: XY[]): boolean {
  const points = openRing(ring)
  if (points.length < 3) return false
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i].x
    const yi = points[i].y
    const xj = points[j].x
    const yj = points[j].y
    const intersect = yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** 点到线段的距离。 */
export function distanceToSegment(point: XY, start: XY, end: XY): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y)
  let t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
  t = Math.max(0, Math.min(1, t))
  const projX = start.x + t * dx
  const projY = start.y + t * dy
  return Math.hypot(point.x - projX, point.y - projY)
}

/** 点到环边界的最近距离。 */
export function distanceToRing(point: XY, ring: XY[]): number {
  const points = openRing(ring)
  if (points.length < 2) return Number.POSITIVE_INFINITY
  let min = Number.POSITIVE_INFINITY
  for (let i = 0; i < points.length; i += 1) {
    const distance = distanceToSegment(point, points[i], points[(i + 1) % points.length])
    if (distance < min) min = distance
  }
  return min
}

/**
 * 判断点是否落在「多边形向外缓冲 buffer 米」的范围内。
 *
 * 等价于：点在多边形内，或到边界距离不超过 buffer。
 */
export function isPointInBufferedRing(point: XY, ring: XY[], buffer: number): boolean {
  if (isPointInRing(point, ring)) return true
  return distanceToRing(point, ring) <= buffer
}

/** 两点欧氏距离。 */
export function distanceBetween(a: XY, b: XY): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}
