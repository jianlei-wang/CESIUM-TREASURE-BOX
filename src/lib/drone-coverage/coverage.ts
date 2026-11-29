import {
  clamp,
  convexHull,
  cross,
  distance,
  distanceToSegment,
  dot,
  expandPolygon,
  lerp,
  pointInPolygon,
  polylineLength,
  segmentInsidePolygon,
  signedArea,
  subtract,
  type Vec2
} from './geometry'

const EPSILON = 1e-7
const MIN_TURN_PENALTY = 5
const TURN_THRESHOLD = (5 * Math.PI) / 180
const MAX_LINES = 600

export type RouteSegmentKind = 'scan' | 'transit'

export type RouteSegment = {
  kind: RouteSegmentKind
  points: Vec2[]
  block?: number
}

export type CoverageBlock = {
  index: number
  direction: number
  segments: RouteSegment[]
  path: Vec2[]
  scanLength: number
  transitLength: number
  distance: number
  lineCount: number
}

export type CoverageOptions = {
  polygon: Vec2[]
  takeoff?: Vec2
  direction: number
  sideOverlap: number
  forwardOverlap: number
  photoWidth: number
  photoLength: number
  height: number
  routeSpeed: number
  takeoffSpeed: number
  maxBlocks?: number
}

export type CoveragePlan = {
  direction: number
  lineSpacing: number
  pointSpacing: number
  photoWidth: number
  photoLength: number
  blocks: CoverageBlock[]
  segments: RouteSegment[]
  path: Vec2[]
  scanLength: number
  transitLength: number
  totalDistance: number
  lineCount: number
  waypointCount: number
  photoCount: number
  coverageRate: number
  durationSeconds: number
}

type ScanInterval = {
  start: Vec2
  end: Vec2
  startAlong: number
  endAlong: number
}

type ScanRow = {
  cross: number
  intervals: ScanInterval[]
}

type ScanPoint = { along: number; cross: number }
type Vec2Like = { along: number; cross: number }

type SingleResult = {
  segments: RouteSegment[]
  path: Vec2[]
  scanLength: number
  transitLength: number
  lineCount: number
}

export function calculateGsd(sensorWidth: number, height: number, focalLength: number, imageWidth: number): number {
  if (sensorWidth <= 0 || height <= 0 || focalLength <= 0 || imageWidth <= 0) throw new Error('传感器宽度、高度、焦距与图像宽度必须大于 0')
  return (sensorWidth * height) / (focalLength * imageWidth)
}

export function calculatePhotoFootprint(sensorWidth: number, sensorHeight: number, height: number, focalLength: number): { width: number; length: number } {
  if (sensorWidth <= 0 || sensorHeight <= 0 || height <= 0 || focalLength <= 0) throw new Error('传感器尺寸、高度与焦距必须大于 0')
  return {
    width: (sensorWidth * height) / focalLength,
    length: (sensorHeight * height) / focalLength
  }
}

export function planCoverageRoute(options: CoverageOptions): CoveragePlan {
  validateOptions(options)
  const lineSpacing = options.photoWidth * (1 - options.sideOverlap / 100)
  const pointSpacing = options.photoLength * (1 - options.forwardOverlap / 100)
  if (!Number.isFinite(lineSpacing) || lineSpacing <= 0) throw new Error('航带间距无效，请检查照片宽度与旁向重叠率')
  if (!Number.isFinite(pointSpacing) || pointSpacing <= 0) throw new Error('拍照间距无效，请检查照片长度与航向重叠率')

  const direction = ((options.direction % 360) + 360) % 360
  const maxBlocks = clamp(Math.round(options.maxBlocks ?? 3), 1, 6)
  const coverageRadius = Math.max(options.photoWidth, options.photoLength) * 0.5

  const primary = planSingleDirection(options.polygon, direction, lineSpacing, pointSpacing)
  const blocks: CoverageBlock[] = []
  let combinedPath = [...primary.path]
  let combinedSegments: RouteSegment[] = primary.segments.map((segment) => ({ ...segment, block: 0 }))
  let coverage = evaluateCoverage(options.polygon, combinedPath, pointSpacing, coverageRadius)
  blocks.push({ index: 0, direction, ...primary, distance: polylineLength(primary.path) })

  for (let blockIndex = 1; blockIndex < maxBlocks; blockIndex += 1) {
    if (coverage.rate >= 98 || coverage.uncovered.length < 5) break
    const hull = convexHull(coverage.uncovered)
    if (hull.length < 3) break
    const area = Math.abs(signedArea(hull))
    if (area < lineSpacing * lineSpacing) break
    const region = expandPolygon(hull, lineSpacing * 0.6)
    const blockDirection = (direction + 90 * blockIndex) % 360
    const supplement = planSingleDirection(region, blockDirection, lineSpacing, pointSpacing)
    if (supplement.path.length < 2) break
    const blockSegments = supplement.segments.map((segment) => ({ ...segment, block: blockIndex }))
    blocks.push({ index: blockIndex, direction: blockDirection, ...supplement, distance: polylineLength(supplement.path) })
    combinedPath = [...combinedPath, ...supplement.path]
    combinedSegments = [...combinedSegments, ...blockSegments]
    coverage = evaluateCoverage(options.polygon, combinedPath, pointSpacing, coverageRadius)
  }

  const optimizedPath = simplifyPath(combinedPath)
  let scanLength = 0
  let transitLength = 0
  for (const block of blocks) {
    scanLength += block.scanLength
    transitLength += block.transitLength
  }
  const totalDistance = scanLength + transitLength
  const entryDistance = options.takeoff && optimizedPath.length > 0 ? distance(options.takeoff, optimizedPath[0]) : 0
  const photoCount = scanLength > 0 ? Math.floor(scanLength / pointSpacing) + 1 : 0
  const routeSpeed = Math.max(0.1, options.routeSpeed)
  const takeoffSpeed = Math.max(0.1, options.takeoffSpeed)
  const durationSeconds = entryDistance / takeoffSpeed + totalDistance / routeSpeed

  return {
    direction,
    lineSpacing,
    pointSpacing,
    photoWidth: options.photoWidth,
    photoLength: options.photoLength,
    blocks,
    segments: combinedSegments,
    path: optimizedPath,
    scanLength,
    transitLength,
    totalDistance,
    lineCount: blocks.reduce((sum, block) => sum + block.lineCount, 0),
    waypointCount: optimizedPath.length,
    photoCount,
    coverageRate: coverage.rate,
    durationSeconds
  }
}

function validateOptions(options: CoverageOptions): void {
  if (options.polygon.length < 3) throw new Error('测区至少需要 3 个顶点')
  if (Math.abs(signedArea(options.polygon)) <= EPSILON) throw new Error('测区面积无效')
  if (options.sideOverlap < 0 || options.sideOverlap >= 100) throw new Error('旁向重叠率需在 0~100 之间')
  if (options.forwardOverlap < 0 || options.forwardOverlap >= 100) throw new Error('航向重叠率需在 0~100 之间')
  if (options.photoWidth <= 0 || options.photoLength <= 0) throw new Error('照片覆盖尺寸必须大于 0')
  if (options.height <= 0) throw new Error('飞行高度必须大于 0')
}

function toScanFrame(point: Vec2, angle: number): ScanPoint {
  const radians = (angle * Math.PI) / 180
  const directionX = Math.sin(radians)
  const directionY = Math.cos(radians)
  return {
    along: point.x * directionX + point.y * directionY,
    cross: point.x * directionY - point.y * directionX
  }
}

function fromScanFrame(along: number, crossValue: number, angle: number): Vec2 {
  const radians = (angle * Math.PI) / 180
  const directionX = Math.sin(radians)
  const directionY = Math.cos(radians)
  return {
    x: directionX * along + directionY * crossValue,
    y: directionY * along - directionX * crossValue
  }
}

function buildScanRows(polygon: Vec2[], angle: number, lineSpacing: number): ScanRow[] {
  const rotated = polygon.map((point) => toScanFrame(point, angle))
  let minimumCross = Number.POSITIVE_INFINITY
  let maximumCross = Number.NEGATIVE_INFINITY
  for (const point of rotated) {
    minimumCross = Math.min(minimumCross, point.cross)
    maximumCross = Math.max(maximumCross, point.cross)
  }
  const positions = scanLinePositions(minimumCross, maximumCross, lineSpacing)
  const rows: ScanRow[] = []
  for (const crossValue of positions) {
    const intervals = clipAtCross(rotated, angle, crossValue)
    if (intervals.length > 0) rows.push({ cross: crossValue, intervals })
  }
  return rows
}

function scanLinePositions(minimumCross: number, maximumCross: number, lineSpacing: number): number[] {
  const center = (minimumCross + maximumCross) / 2
  const positions = [center]
  for (let offset = lineSpacing; positions.length < MAX_LINES; offset += lineSpacing) {
    let added = false
    const lower = center - offset
    const upper = center + offset
    if (lower > minimumCross + EPSILON) {
      positions.push(lower)
      added = true
    }
    if (upper < maximumCross - EPSILON) {
      positions.push(upper)
      added = true
    }
    if (!added) break
  }
  positions.sort((left, right) => left - right)
  return positions
}

function clipAtCross(rotated: Vec2Like[], angle: number, crossValue: number): ScanInterval[] {
  const intersections: number[] = []
  for (let index = 0; index < rotated.length; index += 1) {
    const next = (index + 1) % rotated.length
    const start = rotated[index]
    const end = rotated[next]
    const crosses = (start.cross <= crossValue && end.cross > crossValue) || (end.cross <= crossValue && start.cross > crossValue)
    if (!crosses) continue
    const ratio = (crossValue - start.cross) / (end.cross - start.cross)
    intersections.push(start.along + (end.along - start.along) * ratio)
  }
  intersections.sort((left, right) => left - right)
  const unique: number[] = []
  for (const value of intersections) {
    const previous = unique[unique.length - 1]
    if (unique.length === 0 || Math.abs(value - previous) > EPSILON) unique.push(value)
  }
  const intervals: ScanInterval[] = []
  for (let index = 0; index + 1 < unique.length; index += 2) {
    const startAlong = unique[index]
    const endAlong = unique[index + 1]
    if (endAlong - startAlong <= EPSILON) continue
    intervals.push({
      start: fromScanFrame(startAlong, crossValue, angle),
      end: fromScanFrame(endAlong, crossValue, angle),
      startAlong,
      endAlong
    })
  }
  return intervals
}

function orderIntervals(rows: ScanRow[], reverseRows: boolean, initialReverse: boolean): ScanInterval[] {
  const orderedRows = reverseRows ? [...rows].reverse() : rows
  const result: ScanInterval[] = []
  for (let rowIndex = 0; rowIndex < orderedRows.length; rowIndex += 1) {
    const reverse = rowIndex % 2 === 0 ? initialReverse : !initialReverse
    const intervals = [...orderedRows[rowIndex].intervals].sort((left, right) => left.startAlong - right.startAlong)
    if (reverse) intervals.reverse()
    for (const interval of intervals) {
      result.push(
        reverse
          ? { start: interval.end, end: interval.start, startAlong: interval.endAlong, endAlong: interval.startAlong }
          : interval
      )
    }
  }
  return result
}

function planSingleDirection(polygon: Vec2[], direction: number, lineSpacing: number, pointSpacing: number): SingleResult {
  const rows = buildScanRows(polygon, direction, lineSpacing)
  if (rows.length === 0) return { segments: [], path: [], scanLength: 0, transitLength: 0, lineCount: 0 }

  let best: SingleResult | null = null
  let bestCost = Number.POSITIVE_INFINITY
  const turnPenalty = Math.max(lineSpacing, MIN_TURN_PENALTY)

  for (const reverseRows of [false, true]) {
    for (const initialReverse of [false, true]) {
      const intervals = orderIntervals(rows, reverseRows, initialReverse)
      const candidate = assembleSingle(polygon, intervals, pointSpacing)
      const cost = candidate.scanLength + candidate.transitLength + countTurns(candidate.path) * turnPenalty
      if (cost < bestCost) {
        bestCost = cost
        best = candidate
      }
    }
  }

  return best ?? { segments: [], path: [], scanLength: 0, transitLength: 0, lineCount: rows.length }
}

function assembleSingle(polygon: Vec2[], intervals: ScanInterval[], pointSpacing: number): SingleResult {
  const segments: RouteSegment[] = []
  let scanLength = 0
  let transitLength = 0
  let previousEnd: Vec2 | null = null

  for (const interval of intervals) {
    if (previousEnd) {
      const transit = shortestPathInsidePolygon(previousEnd, interval.start, polygon)
      const length = polylineLength(transit)
      if (length > EPSILON) {
        segments.push({ kind: 'transit', points: transit })
        transitLength += length
      }
    }
    segments.push({ kind: 'scan', points: [interval.start, interval.end] })
    scanLength += distance(interval.start, interval.end)
    previousEnd = interval.end
  }

  return {
    segments,
    path: flattenSegments(segments),
    scanLength,
    transitLength,
    lineCount: intervals.length
  }
}

export function shortestPathInsidePolygon(start: Vec2, end: Vec2, polygon: Vec2[]): Vec2[] {
  if (distance(start, end) <= EPSILON) return [start]
  if (segmentInsidePolygon(start, end, polygon)) return [start, end]

  const nodes: Vec2[] = [start, end, ...polygon]
  const count = nodes.length
  const distances = new Array<number>(count).fill(Number.POSITIVE_INFINITY)
  const previous = new Array<number>(count).fill(-1)
  const visited = new Array<boolean>(count).fill(false)
  distances[0] = 0

  for (let step = 0; step < count; step += 1) {
    let current = -1
    let best = Number.POSITIVE_INFINITY
    for (let index = 0; index < count; index += 1) {
      if (!visited[index] && distances[index] < best) {
        best = distances[index]
        current = index
      }
    }
    if (current === -1) break
    visited[current] = true
    for (let neighbor = 0; neighbor < count; neighbor += 1) {
      if (neighbor === current || visited[neighbor]) continue
      if (!segmentInsidePolygon(nodes[current], nodes[neighbor], polygon)) continue
      const candidate = distances[current] + distance(nodes[current], nodes[neighbor])
      if (candidate < distances[neighbor]) {
        distances[neighbor] = candidate
        previous[neighbor] = current
      }
    }
  }

  if (previous[1] === -1) {
    const probe = polygon
      .map((vertex) => ({ vertex, deviation: distanceToSegment(vertex, start, end) }))
      .sort((left, right) => left.deviation - right.deviation)
    for (const candidate of probe) {
      if (segmentInsidePolygon(start, candidate.vertex, polygon) && segmentInsidePolygon(candidate.vertex, end, polygon)) {
        return [start, candidate.vertex, end]
      }
    }
    return [start, end]
  }

  const route: Vec2[] = []
  let cursor = 1
  while (cursor !== -1) {
    route.push(nodes[cursor])
    if (cursor === 0) break
    cursor = previous[cursor]
  }
  route.reverse()
  return route
}

function flattenSegments(segments: RouteSegment[]): Vec2[] {
  const points: Vec2[] = []
  for (const segment of segments) {
    for (const point of segment.points) {
      const previous = points[points.length - 1]
      if (!previous || distance(previous, point) > EPSILON) points.push(point)
    }
  }
  return points
}

function countTurns(points: Vec2[]): number {
  let turns = 0
  for (let index = 1; index + 1 < points.length; index += 1) {
    const incoming = subtract(points[index], points[index - 1])
    const outgoing = subtract(points[index + 1], points[index])
    const incomingLength = Math.hypot(incoming.x, incoming.y)
    const outgoingLength = Math.hypot(outgoing.x, outgoing.y)
    if (incomingLength <= EPSILON || outgoingLength <= EPSILON) continue
    const cosine = clamp(dot(incoming, outgoing) / (incomingLength * outgoingLength), -1, 1)
    if (Math.acos(cosine) > TURN_THRESHOLD) turns += 1
  }
  return turns
}

function simplifyPath(path: Vec2[]): Vec2[] {
  if (path.length <= 2) return [...path]
  const result: Vec2[] = [path[0]]
  for (let index = 1; index < path.length - 1; index += 1) {
    const previous = result[result.length - 1]
    const current = path[index]
    const next = path[index + 1]
    const before = subtract(current, previous)
    const after = subtract(next, current)
    const beforeLength = Math.hypot(before.x, before.y)
    const afterLength = Math.hypot(after.x, after.y)
    if (beforeLength <= EPSILON || afterLength <= EPSILON) continue
    const sine = Math.abs(cross(before, after)) / (beforeLength * afterLength)
    const cosine = dot(before, after) / (beforeLength * afterLength)
    if (sine < 1e-4 && cosine > 0) continue
    result.push(current)
  }
  result.push(path[path.length - 1])
  return result
}

export type CoverageEvaluation = { rate: number; uncovered: Vec2[] }

export function evaluateCoverage(polygon: Vec2[], path: Vec2[], pointSpacing: number, coverageRadius: number): CoverageEvaluation {
  if (path.length < 2) {
    return { rate: 0, uncovered: sampleInterior(polygon, coverageRadius) }
  }
  const photoCenters = sampleAlongPath(path, Math.max(pointSpacing, 1))
  const samples = sampleInterior(polygon, coverageRadius)
  if (samples.length === 0) return { rate: 100, uncovered: [] }
  const uncovered: Vec2[] = []
  let covered = 0
  for (const sample of samples) {
    if (nearestDistance(sample, photoCenters) <= coverageRadius + EPSILON) {
      covered += 1
    } else {
      uncovered.push(sample)
    }
  }
  return { rate: (covered / samples.length) * 100, uncovered }
}

function sampleAlongPath(path: Vec2[], step: number): Vec2[] {
  const result: Vec2[] = []
  for (let index = 0; index + 1 < path.length; index += 1) {
    const start = path[index]
    const end = path[index + 1]
    const length = distance(start, end)
    const count = Math.max(1, Math.ceil(length / step))
    for (let k = 0; k <= count; k += 1) {
      if (index > 0 && k === 0) continue
      result.push(lerp(start, end, k / count))
    }
  }
  return result
}

function sampleInterior(polygon: Vec2[], coverageRadius: number): Vec2[] {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const point of polygon) {
    minX = Math.min(minX, point.x)
    minY = Math.min(minY, point.y)
    maxX = Math.max(maxX, point.x)
    maxY = Math.max(maxY, point.y)
  }
  const width = Math.max(maxX - minX, EPSILON)
  const height = Math.max(maxY - minY, EPSILON)
  const area = width * height
  const target = 3000
  const step = Math.max(coverageRadius * 0.6, Math.sqrt(area / target))
  const samples: Vec2[] = []
  for (let y = minY + step / 2; y <= maxY; y += step) {
    for (let x = minX + step / 2; x <= maxX; x += step) {
      const point = { x, y }
      if (pointInPolygon(point, polygon)) samples.push(point)
    }
  }
  return samples
}

function nearestDistance(point: Vec2, candidates: Vec2[]): number {
  let best = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    const current = distance(point, candidate)
    if (current < best) {
      best = current
      if (best <= EPSILON) break
    }
  }
  return best
}
