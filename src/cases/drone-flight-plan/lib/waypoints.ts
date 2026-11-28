/**
 * 网格航点与航线生成。
 *
 * 处理流程：
 * 1. 测区投影到 EPSG:3857；
 * 2. 以航向/旁向间距在测区包围盒内生成规则网格，按旋转角回投并裁剪到测区；
 * 3. 按行组织为往返蛇形航线，在每段首尾各补一个「转向缓冲点」；
 * 4. waylines 模式仅保留每段首两点与末两点，丢弃中间拍照点；
 * 5. 剔除落入禁飞区的航点，并在需要时前置起飞点。
 *
 * 本实现采用二维航测语义，不展开三维双角度采集。
 */
import { calculateParameters } from './parameters'
import {
  distanceBetween,
  isPointInBufferedRing,
  isPointInRing,
  lonLatToMercator,
  mercatorToLonLat,
  polygonCentroid,
  ringBounds,
  rotateAbout,
  unionBounds
} from './geo'
import type { FlightPlan, FlightPlanInput, FlightParameters, LonLat, Waypoint, XY } from './types'

type GridPoint = { x: number; y: number; angle: number }

type PathPoint = {
  x: number
  y: number
  angle: number
  takePhoto: boolean
  gimbalAngle: number
}

type AngleSegment = { indices: number[]; angle: number }

const GIMBAL_ANGLE = -80

/**
 * 在测区包围盒内生成规则网格并裁剪到测区。
 *
 * 先把测区旋转 30° 扩展包围盒，保证按任意旋转角回投后仍能覆盖测区，
 * 再以 `forwardSpacing` 为 X 间距、`sideSpacing` 为 Y 间距布点，
 * 逐行交替航向 -90°/90°。
 */
function generateGrid(
  polygon: XY[],
  xSpacing: number,
  ySpacing: number,
  rotationAngle: number
): GridPoint[] {
  const centroid = polygonCentroid(polygon)
  const rotatedPolygon = polygon.map((point) => rotateAbout(point, centroid, 30))
  const bounds = unionBounds(ringBounds(polygon), ringBounds(rotatedPolygon))

  const xCount = Math.floor((bounds.maxX - bounds.minX) / xSpacing) + 1
  const yCount = Math.floor((bounds.maxY - bounds.minY) / ySpacing) + 1

  const points: GridPoint[] = []
  let currentAxis: 'x' | 'y' = 'x'

  for (let yi = 0; yi < yCount; yi += 1) {
    for (let xi = 0; xi < xCount; xi += 1) {
      const x = bounds.minX + xi * xSpacing
      const y = bounds.minY + yi * ySpacing
      const rotated = rotateAbout({ x, y }, centroid, rotationAngle)
      const angle = currentAxis === 'x' ? -90 : 90
      if (isPointInBufferedRing(rotated, polygon, xSpacing)) {
        points.push({ x: rotated.x, y: rotated.y, angle })
      }
    }
    currentAxis = currentAxis === 'x' ? 'y' : 'x'
  }

  return points
}

/**
 * 按角度把网格点切分为连续行，并将 angle === -90 的行倒序，
 * 使往返蛇形航线首尾相接。
 */
function processAngleSegments(points: GridPoint[]): { processed: GridPoint[]; segments: AngleSegment[] } {
  const processed = points.slice()
  const segments: AngleSegment[] = []
  let current: number[] = []
  let currentAngle: number | null = null

  points.forEach((point, index) => {
    if (currentAngle === null) currentAngle = point.angle
    if (point.angle === currentAngle) {
      current.push(index)
    } else {
      segments.push({ indices: current, angle: currentAngle })
      current = [index]
      currentAngle = point.angle
    }
  })
  if (current.length > 0 && currentAngle !== null) segments.push({ indices: current, angle: currentAngle })

  for (const segment of segments) {
    if (segment.angle !== -90) continue
    const values = segment.indices.map((index) => points[index])
    const reversed = values.slice().reverse()
    segment.indices.forEach((originalIndex, offset) => {
      processed[originalIndex] = reversed[offset]
    })
  }

  return { processed, segments }
}

/**
 * 裁剪每段落在测区外的首尾点：
 * 首末两段（edge segment）为保持相邻网格重叠不做裁剪；
 * 若段内落在测区外的点多于 2 个，则去掉最外侧的首尾两点。
 */
function filterSegmentInPolygon(
  segmentPoints: GridPoint[],
  polygon: XY[] | undefined,
  isEdgeSegment: boolean
): GridPoint[] {
  if (!polygon || isEdgeSegment) return segmentPoints
  const outside = segmentPoints.filter(
    (point) =>
      !isPointInRing({ x: point.x, y: point.y }, polygon) && !isOnRing({ x: point.x, y: point.y }, polygon)
  )
  if (outside.length > 2) {
    const first = outside[0]
    const last = outside[outside.length - 1]
    return segmentPoints.filter((point) => point !== first && point !== last)
  }
  return segmentPoints
}

/** 粗略判断点是否贴在环上。 */
function isOnRing(point: XY, ring: XY[], tolerance = 1e-6): boolean {
  for (let i = 0; i < ring.length; i += 1) {
    const next = ring[(i + 1) % ring.length]
    const distance = distanceToSegmentQuick(point, ring[i], next)
    if (distance <= tolerance) return true
  }
  return false
}

function distanceToSegmentQuick(point: XY, start: XY, end: XY): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return Math.hypot(point.x - start.x, point.y - start.y)
  let t = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy))
}

/**
 * 由网格点构建连续航线，并在每段首尾补转向缓冲点。
 */
function createPath(
  points: GridPoint[],
  forwardSpacing: number,
  rotationAngle: number,
  polygon: XY[] | undefined
): PathPoint[] {
  const { processed, segments } = processAngleSegments(points)
  const result: PathPoint[] = []

  segments.forEach((segment, segmentIndex) => {
    const isEdgeSegment = segmentIndex === 0 || segmentIndex === segments.length - 1
    let segmentPoints = segment.indices.map((index) => processed[index])
    segmentPoints = filterSegmentInPolygon(segmentPoints, polygon, isEdgeSegment)
    if (segmentPoints.length === 0) return

    const first = segmentPoints[0]
    const startX = segment.angle === -90 ? first.x + forwardSpacing : segment.angle === 90 ? first.x - forwardSpacing : first.x
    const startPoint = rotateAbout({ x: startX, y: first.y }, { x: first.x, y: first.y }, rotationAngle)
    result.push({ x: startPoint.x, y: startPoint.y, angle: segment.angle, takePhoto: false, gimbalAngle: GIMBAL_ANGLE })

    for (const point of segmentPoints) {
      result.push({ x: point.x, y: point.y, angle: point.angle, takePhoto: true, gimbalAngle: GIMBAL_ANGLE })
    }

    const last = segmentPoints[segmentPoints.length - 1]
    const endX = segment.angle === -90 ? last.x - forwardSpacing : segment.angle === 90 ? last.x + forwardSpacing : last.x
    const endPoint = rotateAbout({ x: endX, y: last.y }, { x: last.x, y: last.y }, rotationAngle)
    result.push({ x: endPoint.x, y: endPoint.y, angle: segment.angle, takePhoto: false, gimbalAngle: GIMBAL_ANGLE })
  })

  return result
}

/**
 * waylines 模式压缩：每段仅保留首两点与末两点，所有点标记为不拍照。
 */
function removeMiddlePoints(data: PathPoint[]): PathPoint[] {
  const processed: PathPoint[] = []
  let index = 0
  while (index < data.length) {
    const angle = data[index].angle
    const start = index
    while (index < data.length && data[index].angle === angle) index += 1
    const end = index
    if (end - start > 4) {
      processed.push(...data.slice(start, start + 2))
      processed.push(...data.slice(end - 2, end))
    } else {
      processed.push(...data.slice(start, end))
    }
  }
  for (const point of processed) point.takePhoto = false
  return processed
}

/** 剔除落入禁飞区的航点。 */
function excludeNoFlyZones(points: PathPoint[], zones: XY[][]): PathPoint[] {
  if (zones.length === 0) return points
  return points.filter((point) => !zones.some((zone) => isPointInRing({ x: point.x, y: point.y }, zone)))
}

/** 让测区环闭合，便于后续几何计算。 */
function closedRing(ring: LonLat[]): LonLat[] {
  if (ring.length < 2) return ring
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (first[0] === last[0] && first[1] === last[1]) return ring
  return [...ring, first]
}

/** 计算航程与时长，并重排航点序号。 */
export function recomputePlanStats(plan: Omit<FlightPlan, 'distanceMeters' | 'durationSeconds'>): FlightPlan {
  let distanceMeters = 0
  for (let i = 0; i < plan.waypoints.length - 1; i += 1) {
    const a = plan.waypoints[i]
    const b = plan.waypoints[i + 1]
    distanceMeters += Math.hypot(
      (b.lon - a.lon) * 111320 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180)),
      (b.lat - a.lat) * 111320
    )
  }
  const speed = plan.parameters.groundSpeed > 0 ? plan.parameters.groundSpeed : 1
  return {
    ...plan,
    waypoints: plan.waypoints.map((waypoint, index) => ({ ...waypoint, index })),
    distanceMeters,
    durationSeconds: distanceMeters / speed
  }
}

/**
 * 生成完整航测航线方案。
 *
 * `mode` 支持 `waylines / waypoints`，并额外支持禁飞区与起飞点前置。
 */
export function buildFlightPlan(input: FlightPlanInput): FlightPlan {
  const parameters: FlightParameters = calculateParameters({
    forwardOverlap: input.forwardOverlap,
    sideOverlap: input.sideOverlap,
    agl: input.agl,
    gsd: input.gsd,
    imageInterval: input.imageInterval
  })

  const aoi = closedRing(input.aoi)
  const aoiMercator = aoi.map(lonLatToMercator)

  const grid = generateGrid(aoiMercator, parameters.forwardSpacing, parameters.sideSpacing, input.rotationAngle)
  let path = createPath(grid, parameters.forwardSpacing, input.rotationAngle, aoiMercator)

  if (input.takeoff) {
    const takeoffMercator = lonLatToMercator(input.takeoff)
    if (path.length > 0) {
      const first = path[0]
      const last = path[path.length - 1]
      const distanceToFirst = distanceBetween(takeoffMercator, { x: first.x, y: first.y })
      const distanceToLast = distanceBetween(takeoffMercator, { x: last.x, y: last.y })
      if (distanceToLast < distanceToFirst) path.reverse()
    }
    path.unshift({
      x: takeoffMercator.x,
      y: takeoffMercator.y,
      angle: 0,
      takePhoto: false,
      gimbalAngle: GIMBAL_ANGLE
    })
  }

  if (input.mode === 'waylines') {
    path = removeMiddlePoints(path)
  }

  const noFlyZones = (input.noFlyZones ?? []).map((zone) => closedRing(zone).map(lonLatToMercator))
  path = excludeNoFlyZones(path, noFlyZones)

  const waypoints: Waypoint[] = path.map((point, index) => {
    const [lon, lat] = mercatorToLonLat({ x: point.x, y: point.y })
    return {
      index,
      lon,
      lat,
      heading: point.angle,
      takePhoto: point.takePhoto,
      gimbalAngle: point.gimbalAngle,
      altitude: parameters.altitudeAboveGroundLevel,
      speed: parameters.groundSpeed
    }
  })

  return recomputePlanStats({
    waypoints,
    parameters,
    aoi,
    noFlyZones: input.noFlyZones ? input.noFlyZones.map(closedRing) : [],
    takeoff: input.takeoff
  })
}
