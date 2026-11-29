import {
  clamp,
  distance,
  distanceToSegment,
  expandPolygon,
  lerp,
  polylineLength,
  type Vec2
} from './geometry'
import { planCoverageRoute, type CoveragePlan } from './coverage'

const STANDARD_5_DIRECTIONS = [0, 72, 144, 216, 288]
const MIN_EFFECTIVE_PITCH = 15
const CROSS_3_PITCH = 30
const ORTHO_4_PITCH = 45

export type ObliqueMode = 'vertical' | 'cross3' | 'ortho4' | 'five'

export type ObliqueOptions = {
  polygon: Vec2[]
  takeoff?: Vec2
  mainDirection: number
  gimbalPitch: number
  sideOverlap: number
  forwardOverlap: number
  photoWidth: number
  photoLength: number
  height: number
  routeSpeed: number
  takeoffSpeed: number
  maxBlocks?: number
}

export type ObliqueDirectionRoute = {
  direction: number
  gimbalPitch: number
  description: string
  distance: number
  plan: CoveragePlan
}

export type ObliquePlan = {
  mode: ObliqueMode
  isOptimized: boolean
  reason: string
  routes: ObliqueDirectionRoute[]
  expandedPolygon: Vec2[]
  expansionDistance: number
  effectiveCoverageRadius: number
  totalDistance: number
  totalWaypoints: number
  edgeCoverageRate: number
}

type DirectionAnalysis = {
  directions: number[]
  descriptions: string[]
  mode: ObliqueMode
  isOptimized: boolean
  reason: string
}

export function analyzeDirections(mainDirection: number, gimbalPitch: number): DirectionAnalysis {
  const pitch = Math.abs(gimbalPitch)
  const base = ((mainDirection % 360) + 360) % 360

  if (pitch < MIN_EFFECTIVE_PITCH) {
    return {
      directions: [base],
      descriptions: ['垂直摄影航线（云台倾角不足）'],
      mode: 'vertical',
      isOptimized: true,
      reason: `云台倾角小于 ${MIN_EFFECTIVE_PITCH} 度，采用单方向垂直摄影`
    }
  }

  if (pitch < CROSS_3_PITCH) {
    return {
      directions: [base, (base + 90) % 360, (base + 180) % 360],
      descriptions: ['主方向倾斜航线', '垂直方向倾斜航线', '反向倾斜航线'],
      mode: 'cross3',
      isOptimized: true,
      reason: `云台倾角 ${pitch.toFixed(0)} 度，采用 3 方向十字交叉摄影提高效率`
    }
  }

  if (pitch < ORTHO_4_PITCH) {
    return {
      directions: [0, 90, 180, 270].map((offset) => (base + offset) % 360),
      descriptions: ['主方向倾斜航线', '东向倾斜航线', '南向倾斜航线', '西向倾斜航线'],
      mode: 'ortho4',
      isOptimized: true,
      reason: `云台倾角 ${pitch.toFixed(0)} 度，采用 4 方向正交摄影保证覆盖质量`
    }
  }

  return {
    directions: STANDARD_5_DIRECTIONS.map((offset) => (base + offset) % 360),
    descriptions: STANDARD_5_DIRECTIONS.map((offset, index) => `第 ${index + 1} 方向倾斜航线（${((base + offset) % 360).toFixed(0)} 度）`),
    mode: 'five',
    isOptimized: false,
    reason: `云台倾角 ${pitch.toFixed(0)} 度，采用完整 5 方向摄影确保无死角覆盖`
  }
}

export function calculateExpansionDistance(options: Pick<ObliqueOptions, 'photoWidth' | 'photoLength' | 'height' | 'gimbalPitch' | 'sideOverlap' | 'forwardOverlap'>): number {
  const pitch = Math.abs(options.gimbalPitch)
  const maximumCoverage = Math.max(options.photoWidth, options.photoLength)
  const tiltOffset = pitch > 5 ? options.height * Math.tan((pitch * Math.PI) / 180) * 0.5 : 0
  const minimumOverlap = Math.min(options.sideOverlap, options.forwardOverlap) / 100
  const overlapFactor = 1 - minimumOverlap * 0.1
  const baseExpansion = maximumCoverage * 0.3
  const expansion = (baseExpansion + tiltOffset * 0.4) * overlapFactor
  const minimumExpansion = maximumCoverage * 0.2
  const maximumExpansion = maximumCoverage * 0.5
  return Math.max(minimumExpansion, Math.min(expansion, maximumExpansion))
}

export function calculateEffectiveCoverageRadius(options: Pick<ObliqueOptions, 'photoWidth' | 'photoLength' | 'gimbalPitch' | 'sideOverlap' | 'forwardOverlap'>): number {
  const baseRadius = Math.max(options.photoWidth, options.photoLength) * 0.5
  const tiltFactor = Math.cos((Math.abs(options.gimbalPitch) * Math.PI) / 180)
  const overlapFactor = Math.min(options.sideOverlap, options.forwardOverlap) / 100
  const effectiveRadius = baseRadius * tiltFactor * (1 - overlapFactor * 0.3)
  return Math.max(effectiveRadius, baseRadius * 0.4)
}

export function planObliqueRoutes(options: ObliqueOptions): ObliquePlan {
  validateOptions(options)

  const analysis = analyzeDirections(options.mainDirection, options.gimbalPitch)
  const expansionDistance = calculateExpansionDistance(options)
  const expandedPolygon = expandPolygon(options.polygon, expansionDistance)
  const effectiveCoverageRadius = calculateEffectiveCoverageRadius(options)

  const routes: ObliqueDirectionRoute[] = []
  for (let index = 0; index < analysis.directions.length; index += 1) {
    const direction = analysis.directions[index]
    const plan = planCoverageRoute({
      polygon: expandedPolygon,
      takeoff: options.takeoff,
      direction,
      sideOverlap: options.sideOverlap,
      forwardOverlap: options.forwardOverlap,
      photoWidth: options.photoWidth,
      photoLength: options.photoLength,
      height: options.height,
      routeSpeed: options.routeSpeed,
      takeoffSpeed: options.takeoffSpeed,
      maxBlocks: options.maxBlocks
    })
    if (plan.path.length === 0) continue
    routes.push({
      direction,
      gimbalPitch: options.gimbalPitch,
      description: analysis.descriptions[index],
      distance: plan.totalDistance,
      plan
    })
  }

  if (routes.length === 0) throw new Error('当前参数无法生成有效的倾斜摄影航线')

  const totalDistance = routes.reduce((sum, route) => sum + route.distance, 0)
  const totalWaypoints = routes.reduce((sum, route) => sum + route.plan.waypointCount, 0)
  const edgeCoverageRate = calculateEdgeCoverageRate(options.polygon, routes)

  return {
    mode: analysis.mode,
    isOptimized: analysis.isOptimized,
    reason: analysis.reason,
    routes,
    expandedPolygon,
    expansionDistance,
    effectiveCoverageRadius,
    totalDistance,
    totalWaypoints,
    edgeCoverageRate
  }
}

function validateOptions(options: ObliqueOptions): void {
  if (options.polygon.length < 3) throw new Error('作业区域至少需要 3 个顶点')
  if (options.gimbalPitch > 0) throw new Error('云台俯仰角应为负值（向下）')
  if (Math.abs(options.gimbalPitch) > 80) throw new Error('云台俯仰角超出合理范围')
  if (options.sideOverlap < 0 || options.sideOverlap >= 100) throw new Error('旁向重叠率需在 0~100 之间')
  if (options.forwardOverlap < 0 || options.forwardOverlap >= 100) throw new Error('航向重叠率需在 0~100 之间')
  if (options.photoWidth <= 0 || options.photoLength <= 0) throw new Error('照片覆盖尺寸必须大于 0')
  if (options.height <= 0) throw new Error('飞行高度必须大于 0')
}

function calculateEdgeCoverageRate(polygon: Vec2[], routes: ObliqueDirectionRoute[]): number {
  const coverageRadius = Math.max(
    routes[0].plan.photoWidth,
    routes[0].plan.photoLength
  ) * 0.6
  const samples: Vec2[] = []
  for (let index = 0; index < polygon.length; index += 1) {
    const start = polygon[index]
    const end = polygon[(index + 1) % polygon.length]
    const length = distance(start, end)
    const count = Math.max(1, Math.ceil(length / 10))
    for (let step = 0; step < count; step += 1) {
      samples.push(lerp(start, end, step / count))
    }
  }
  if (samples.length === 0) return 100

  const segments: Array<{ start: Vec2; end: Vec2 }> = []
  for (const route of routes) {
    for (const segment of route.plan.segments) {
      for (let index = 0; index + 1 < segment.points.length; index += 1) {
        segments.push({ start: segment.points[index], end: segment.points[index + 1] })
      }
    }
  }

  let covered = 0
  for (const sample of samples) {
    let isCovered = false
    for (const segment of segments) {
      if (distanceToSegment(sample, segment.start, segment.end) <= coverageRadius) {
        isCovered = true
        break
      }
    }
    if (isCovered) covered += 1
  }
  return (covered / samples.length) * 100
}

export function routePolylineLength(points: Vec2[]): number {
  return polylineLength(points)
}

export function clampPitch(pitch: number): number {
  return clamp(pitch, -80, -1)
}

export { distanceToSegment }
