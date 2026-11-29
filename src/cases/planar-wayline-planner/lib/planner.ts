import {
  clamp,
  cross,
  distance,
  distanceToSegment,
  dot,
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

export type RouteSegmentKind = 'scan' | 'transit'

export type RouteSegment = {
  kind: RouteSegmentKind
  points: Vec2[]
  captureGroup?: number
}

export type PlanarRouteOptions = {
  polygon: Vec2[]
  takeoff?: Vec2
  height: number
  horizontalFov: number
  verticalFov: number
  sideOverlap: number
  forwardOverlap: number
  manualAngle?: number
  routeSpeed: number
  takeoffSpeed: number
}

export type PlanarRoutePlan = {
  angle: number
  lineSpacing: number
  photoDistance: number
  footprintWidth: number
  footprintLength: number
  area: number
  scanLength: number
  transitLength: number
  totalDistance: number
  turnCount: number
  entryDistance: number
  score: number
  rowCount: number
  captureGroupCount: number
  photoCount: number
  durationSeconds: number
  segments: RouteSegment[]
  path: Vec2[]
}

type ScanInterval = {
  start: Vec2
  end: Vec2
  startAlong: number
  endAlong: number
  captureGroup: number
}

type ScanRow = {
  cross: number
  intervals: ScanInterval[]
}

type ScanPoint = { along: number; cross: number }

export function cameraFootprint(height: number, horizontalFov: number, verticalFov: number): { width: number; length: number } {
  if (!Number.isFinite(height) || height <= 0) throw new Error('相对高度必须大于 0')
  if (!Number.isFinite(horizontalFov) || horizontalFov <= 0 || horizontalFov >= 179) throw new Error('水平视场角无效')
  if (!Number.isFinite(verticalFov) || verticalFov <= 0 || verticalFov >= 179) throw new Error('垂直视场角无效')
  const halfHorizontal = (horizontalFov * Math.PI) / 360
  const halfVertical = (verticalFov * Math.PI) / 360
  return {
    width: 2 * height * Math.tan(halfHorizontal),
    length: 2 * height * Math.tan(halfVertical)
  }
}

export function planPlanarRoute(options: PlanarRouteOptions): PlanarRoutePlan {
  validateOptions(options)

  const footprint = cameraFootprint(options.height, options.horizontalFov, options.verticalFov)
  const lineSpacing = footprint.width * (1 - options.sideOverlap / 100)
  const photoDistance = footprint.length * (1 - options.forwardOverlap / 100)
  if (!Number.isFinite(lineSpacing) || lineSpacing <= 0) throw new Error('航带间距无效，请检查视场角与旁向重叠率')
  if (!Number.isFinite(photoDistance) || photoDistance <= 0) throw new Error('拍照间距无效，请检查视场角与航向重叠率')

  const angles = options.manualAngle === undefined ? candidateAngles(options.polygon) : [normalizeAxisAngle(options.manualAngle)]
  let best: PlanarRoutePlan | null = null

  for (const angle of angles) {
    const rows = buildScanRows(options.polygon, angle, lineSpacing)
    if (rows.length === 0) continue
    for (const reverseRows of [false, true]) {
      for (const initialReverse of [false, true]) {
        const intervals = orderIntervals(rows, reverseRows, initialReverse)
        const candidate = assemblePlan(options, intervals, angle, lineSpacing, photoDistance, footprint, rows.length)
        if (!best || candidate.score < best.score) best = candidate
      }
    }
  }

  if (!best) throw new Error('当前测区无法生成有效航线')
  return best
}

function validateOptions(options: PlanarRouteOptions): void {
  if (options.polygon.length < 3) throw new Error('测区至少需要 3 个顶点')
  if (Math.abs(signedArea(options.polygon)) <= EPSILON) throw new Error('测区面积无效')
  if (options.sideOverlap < 0 || options.sideOverlap >= 100) throw new Error('旁向重叠率需在 0~100 之间')
  if (options.forwardOverlap < 0 || options.forwardOverlap >= 100) throw new Error('航向重叠率需在 0~100 之间')
}

function normalizeAxisAngle(angle: number): number {
  const normalized = ((angle % 180) + 180) % 180
  return normalized >= 180 - EPSILON ? 0 : normalized
}

function axisDifference(left: number, right: number): number {
  const difference = Math.abs(left - right) % 180
  return Math.min(difference, 180 - difference)
}

function candidateAngles(polygon: Vec2[]): number[] {
  const angles: number[] = []
  for (let index = 0; index < polygon.length; index += 1) {
    const next = (index + 1) % polygon.length
    const deltaX = polygon[next].x - polygon[index].x
    const deltaY = polygon[next].y - polygon[index].y
    if (Math.hypot(deltaX, deltaY) <= EPSILON) continue
    const angle = normalizeAxisAngle(Math.round((Math.atan2(deltaX, deltaY) * 180) / Math.PI))
    if (!angles.some((existing) => axisDifference(existing, angle) < 0.1)) angles.push(angle)
  }
  return angles.length > 0 ? angles : [0]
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
  assignCaptureGroups(rows)
  return rows
}

function scanLinePositions(minimumCross: number, maximumCross: number, lineSpacing: number): number[] {
  const center = (minimumCross + maximumCross) / 2
  const positions = [center]
  const limit = 400
  for (let offset = lineSpacing; positions.length < limit; offset += lineSpacing) {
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
      endAlong,
      captureGroup: -1
    })
  }
  return intervals
}

type Vec2Like = { along: number; cross: number }

function assignCaptureGroups(rows: ScanRow[]): void {
  const parents: number[] = []
  const rowNodes: number[][] = []
  const intervals: ScanInterval[] = []

  for (const row of rows) {
    const nodes: number[] = []
    for (const interval of row.intervals) {
      const node = intervals.length
      intervals.push(interval)
      parents.push(node)
      nodes.push(node)
    }
    rowNodes.push(nodes)
  }

  for (let rowIndex = 0; rowIndex + 1 < rows.length; rowIndex += 1) {
    for (const leftNode of rowNodes[rowIndex]) {
      const left = intervals[leftNode]
      for (const rightNode of rowNodes[rowIndex + 1]) {
        const right = intervals[rightNode]
        const overlapStart = Math.max(left.startAlong, right.startAlong)
        const overlapEnd = Math.min(left.endAlong, right.endAlong)
        if (overlapEnd >= overlapStart - EPSILON) union(parents, leftNode, rightNode)
      }
    }
  }

  const groupIds = new Map<number, number>()
  for (let index = 0; index < intervals.length; index += 1) {
    const root = findRoot(parents, index)
    let group = groupIds.get(root)
    if (group === undefined) {
      group = groupIds.size
      groupIds.set(root, group)
    }
    intervals[index].captureGroup = group
  }
}

function findRoot(parents: number[], index: number): number {
  let root = index
  while (parents[root] !== root) root = parents[root]
  let current = index
  while (parents[current] !== current) {
    const next = parents[current]
    parents[current] = root
    current = next
  }
  return root
}

function union(parents: number[], left: number, right: number): void {
  const leftRoot = findRoot(parents, left)
  const rightRoot = findRoot(parents, right)
  if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot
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
          ? {
              start: interval.end,
              end: interval.start,
              startAlong: interval.endAlong,
              endAlong: interval.startAlong,
              captureGroup: interval.captureGroup
            }
          : interval
      )
    }
  }
  return result
}

function assemblePlan(
  options: PlanarRouteOptions,
  intervals: ScanInterval[],
  angle: number,
  lineSpacing: number,
  photoDistance: number,
  footprint: { width: number; length: number },
  rowCount: number
): PlanarRoutePlan {
  const segments: RouteSegment[] = []
  const groupLengths = new Map<number, number>()
  let scanLength = 0
  let transitLength = 0
  let previousEnd: Vec2 | null = null
  let previousGroup: number | undefined

  for (const interval of intervals) {
    if (previousEnd) {
      const transit = shortestPathInsidePolygon(previousEnd, interval.start, options.polygon)
      const length = polylineLength(transit)
      if (length > EPSILON) {
        segments.push({
          kind: 'transit',
          points: transit,
          captureGroup: previousGroup === interval.captureGroup ? interval.captureGroup : undefined
        })
        transitLength += length
      }
    }
    segments.push({ kind: 'scan', points: [interval.start, interval.end], captureGroup: interval.captureGroup })
    const length = distance(interval.start, interval.end)
    scanLength += length
    groupLengths.set(interval.captureGroup, (groupLengths.get(interval.captureGroup) ?? 0) + length)
    previousEnd = interval.end
    previousGroup = interval.captureGroup
  }

  const path = flattenSegments(segments)
  const turnCount = countTurns(path)
  const first = path[0]
  const entryDistance = options.takeoff && first ? distance(options.takeoff, first) : 0
  const totalDistance = scanLength + transitLength
  const turnPenalty = Math.max(lineSpacing, MIN_TURN_PENALTY)
  const score = totalDistance + entryDistance + turnCount * turnPenalty
  const photoCount = countPhotos(groupLengths, scanLength, photoDistance)
  const routeSpeed = Math.max(0.1, options.routeSpeed)
  const takeoffSpeed = Math.max(0.1, options.takeoffSpeed)
  const durationSeconds = entryDistance / takeoffSpeed + totalDistance / routeSpeed

  return {
    angle,
    lineSpacing,
    photoDistance,
    footprintWidth: footprint.width,
    footprintLength: footprint.length,
    area: Math.abs(signedArea(options.polygon)),
    scanLength,
    transitLength,
    totalDistance,
    turnCount,
    entryDistance,
    score,
    rowCount,
    captureGroupCount: groupLengths.size,
    photoCount,
    durationSeconds,
    segments,
    path
  }
}

function countPhotos(groupLengths: Map<number, number>, scanLength: number, photoDistance: number): number {
  if (!Number.isFinite(photoDistance) || photoDistance <= 0) return 0
  if (groupLengths.size === 0) return scanLength > 0 ? Math.floor(scanLength / photoDistance) + 1 : 0
  let total = 0
  for (const length of groupLengths.values()) {
    if (length > 0) total += Math.floor(length / photoDistance) + 1
  }
  return total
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
    const fallback = findFallbackPath(start, end, polygon)
    return fallback.length > 0 ? fallback : [start, end]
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

function findFallbackPath(start: Vec2, end: Vec2, polygon: Vec2[]): Vec2[] {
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

export function routeAltitudePoints(plan: PlanarRoutePlan, takeoff?: Vec2): Vec2[] {
  if (!takeoff) return plan.path
  return [takeoff, ...plan.path]
}

export function nearestPathIndex(path: Vec2[], target: Vec2): number {
  let best = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < path.length; index += 1) {
    const current = distance(path[index], target)
    if (current < bestDistance) {
      bestDistance = current
      best = index
    }
  }
  return best
}

export function pointAtDistance(path: Vec2[], cumulative: number[], target: number): { point: Vec2; heading: number; index: number } | null {
  if (path.length === 0) return null
  if (path.length === 1) return { point: path[0], heading: 0, index: 0 }
  const total = cumulative[cumulative.length - 1]
  const clamped = clamp(target, 0, total)
  let index = 0
  while (index < cumulative.length - 2 && cumulative[index + 1] < clamped) index += 1
  const start = cumulative[index]
  const end = cumulative[index + 1]
  const ratio = end > start ? (clamped - start) / (end - start) : 0
  const a = path[index]
  const b = path[index + 1] ?? a
  const point = lerp(a, b, ratio)
  const heading = Math.atan2(b.x - a.x, b.y - a.y)
  return { point, heading, index }
}

export function buildCumulative(path: Vec2[]): number[] {
  const cumulative = [0]
  for (let index = 1; index < path.length; index += 1) {
    cumulative.push(cumulative[index - 1] + distance(path[index - 1], path[index]))
  }
  return cumulative
}

export function pathMidpoint(path: Vec2[]): Vec2 {
  if (path.length === 0) return { x: 0, y: 0 }
  return path[Math.floor(path.length / 2)]
}

export function planBoundingRadius(polygon: Vec2[]): number {
  let maximum = 0
  for (const point of polygon) maximum = Math.max(maximum, Math.hypot(point.x, point.y))
  return maximum
}

export function segmentLength(points: Vec2[]): number {
  return polylineLength(points)
}

export function closestPointOnPolygon(point: Vec2, polygon: Vec2[]): Vec2 {
  let best: Vec2 = polygon[0]
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < polygon.length; index += 1) {
    const next = (index + 1) % polygon.length
    const start = polygon[index]
    const end = polygon[next]
    const segment = subtract(end, start)
    const squared = dot(segment, segment)
    const ratio = squared > EPSILON ? clamp(dot(subtract(point, start), segment) / squared, 0, 1) : 0
    const candidate = lerp(start, end, ratio)
    const current = distance(point, candidate)
    if (current < bestDistance) {
      bestDistance = current
      best = candidate
    }
  }
  return best
}

export { pointInPolygon }
