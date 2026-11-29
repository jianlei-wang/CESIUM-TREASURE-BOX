export type LonLat = { lon: number; lat: number }
export type Vec2 = { x: number; y: number }

const METERS_PER_DEG_LAT = 110540
const METERS_PER_DEG_LON = 111320
const EPSILON = 1e-7

export type Projection = {
  origin: LonLat
  toLocal: (point: LonLat) => Vec2
  toLonLat: (point: Vec2) => LonLat
}

export function createProjection(origin: LonLat): Projection {
  const cosLat = Math.cos((origin.lat * Math.PI) / 180)
  const lonScale = METERS_PER_DEG_LON * Math.max(cosLat, 1e-6)
  return {
    origin,
    toLocal(point: LonLat): Vec2 {
      return {
        x: (point.lon - origin.lon) * lonScale,
        y: (point.lat - origin.lat) * METERS_PER_DEG_LAT
      }
    },
    toLonLat(point: Vec2): LonLat {
      return {
        lon: origin.lon + point.x / lonScale,
        lat: origin.lat + point.y / METERS_PER_DEG_LAT
      }
    }
  }
}

export function subtract(left: Vec2, right: Vec2): Vec2 {
  return { x: left.x - right.x, y: left.y - right.y }
}

export function add(left: Vec2, right: Vec2): Vec2 {
  return { x: left.x + right.x, y: left.y + right.y }
}

export function scaleVec(point: Vec2, factor: number): Vec2 {
  return { x: point.x * factor, y: point.y * factor }
}

export function dot(left: Vec2, right: Vec2): number {
  return left.x * right.x + left.y * right.y
}

export function cross(left: Vec2, right: Vec2): number {
  return left.x * right.y - left.y * right.x
}

export function distance(left: Vec2, right: Vec2): number {
  return Math.hypot(left.x - right.x, left.y - right.y)
}

export function lerp(start: Vec2, end: Vec2, ratio: number): Vec2 {
  return {
    x: start.x + (end.x - start.x) * ratio,
    y: start.y + (end.y - start.y) * ratio
  }
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

export function normalizeAxisAngle(angle: number): number {
  const normalized = ((angle % 180) + 180) % 180
  return normalized >= 180 - EPSILON ? 0 : normalized
}

export function polygonCentroid(polygon: Vec2[]): Vec2 {
  let x = 0
  let y = 0
  for (const point of polygon) {
    x += point.x
    y += point.y
  }
  return { x: x / polygon.length, y: y / polygon.length }
}

export function signedArea(polygon: Vec2[]): number {
  let doubled = 0
  for (let index = 0; index < polygon.length; index += 1) {
    const next = (index + 1) % polygon.length
    doubled += polygon[index].x * polygon[next].y - polygon[next].x * polygon[index].y
  }
  return doubled / 2
}

export function polylineLength(points: Vec2[]): number {
  let length = 0
  for (let index = 0; index + 1 < points.length; index += 1) {
    length += distance(points[index], points[index + 1])
  }
  return length
}

export function pointOnSegment(point: Vec2, start: Vec2, end: Vec2): boolean {
  const segment = subtract(end, start)
  const offset = subtract(point, start)
  if (Math.abs(cross(segment, offset)) > 1e-6) return false
  const projection = dot(offset, segment)
  const squared = dot(segment, segment)
  return projection >= -1e-6 && projection <= squared + 1e-6
}

export function pointInPolygon(point: Vec2, polygon: Vec2[]): boolean {
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const current = polygon[index]
    const before = polygon[previous]
    if (pointOnSegment(point, before, current)) return true
    const crosses = current.y > point.y !== before.y > point.y
    if (!crosses) continue
    const intersectionX = ((before.x - current.x) * (point.y - current.y)) / (before.y - current.y) + current.x
    if (point.x < intersectionX) inside = !inside
  }
  return inside
}

function intersectionParameters(start: Vec2, end: Vec2, edgeStart: Vec2, edgeEnd: Vec2): number[] {
  const direction = subtract(end, start)
  const edgeDirection = subtract(edgeEnd, edgeStart)
  const offset = subtract(edgeStart, start)
  const denominator = cross(direction, edgeDirection)

  if (Math.abs(denominator) > EPSILON) {
    const parameter = cross(offset, edgeDirection) / denominator
    const edgeParameter = cross(offset, direction) / denominator
    if (parameter >= -EPSILON && parameter <= 1 + EPSILON && edgeParameter >= -EPSILON && edgeParameter <= 1 + EPSILON) {
      return [parameter]
    }
    return []
  }

  if (Math.abs(cross(offset, direction)) > EPSILON) return []

  const squaredLength = dot(direction, direction)
  if (squaredLength <= EPSILON) return []
  const startParameter = dot(subtract(edgeStart, start), direction) / squaredLength
  const endParameter = dot(subtract(edgeEnd, start), direction) / squaredLength
  return [startParameter, endParameter]
}

export function segmentInsidePolygon(start: Vec2, end: Vec2, polygon: Vec2[]): boolean {
  const parameters: number[] = [0, 1]
  for (let index = 0; index < polygon.length; index += 1) {
    const next = (index + 1) % polygon.length
    parameters.push(...intersectionParameters(start, end, polygon[index], polygon[next]))
  }

  parameters.sort((left, right) => left - right)
  const unique: number[] = []
  for (const parameter of parameters) {
    const clamped = clamp(parameter, 0, 1)
    const previous = unique[unique.length - 1]
    if (unique.length === 0 || Math.abs(clamped - previous) > EPSILON) unique.push(clamped)
  }

  for (let index = 0; index + 1 < unique.length; index += 1) {
    const middle = (unique[index] + unique[index + 1]) / 2
    if (!pointInPolygon(lerp(start, end, middle), polygon)) return false
  }
  return true
}

export function distanceToSegment(point: Vec2, start: Vec2, end: Vec2): number {
  const segment = subtract(end, start)
  const squared = dot(segment, segment)
  if (squared <= EPSILON) return distance(point, start)
  const ratio = clamp(dot(subtract(point, start), segment) / squared, 0, 1)
  return distance(point, lerp(start, end, ratio))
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

export function convexHull(points: Vec2[]): Vec2[] {
  if (points.length <= 3) return [...points]
  const sorted = [...points].sort((left, right) => (left.x === right.x ? left.y - right.y : left.x - right.x))
  const build = (source: Vec2[]): Vec2[] => {
    const hull: Vec2[] = []
    for (const point of source) {
      while (hull.length >= 2 && cross(subtract(hull[hull.length - 1], hull[hull.length - 2]), subtract(point, hull[hull.length - 2])) <= 0) {
        hull.pop()
      }
      hull.push(point)
    }
    hull.pop()
    return hull
  }
  const upper = build(sorted)
  const lower = build([...sorted].reverse())
  return [...upper, ...lower]
}

export function ensureCounterClockwise(polygon: Vec2[]): Vec2[] {
  if (polygon.length < 3) return [...polygon]
  return signedArea(polygon) < 0 ? [...polygon].reverse() : [...polygon]
}

export function expandPolygon(polygon: Vec2[], expansionDistance: number): Vec2[] {
  if (polygon.length < 3 || expansionDistance <= EPSILON) return [...polygon]
  const ring = ensureCounterClockwise(polygon)
  const count = ring.length
  const expanded: Vec2[] = []
  for (let index = 0; index < count; index += 1) {
    const current = ring[index]
    const previous = ring[(index - 1 + count) % count]
    const next = ring[(index + 1) % count]
    const edge1 = subtract(current, previous)
    const edge2 = subtract(next, current)
    const normal1 = { x: -edge1.y, y: edge1.x }
    const normal2 = { x: -edge2.y, y: edge2.x }
    let bisector = add(normal1, normal2)
    let length = Math.hypot(bisector.x, bisector.y)
    if (length <= EPSILON) {
      bisector = normal1
      length = Math.hypot(bisector.x, bisector.y)
    }
    if (length <= EPSILON) {
      expanded.push(current)
      continue
    }
    expanded.push({ x: current.x + (bisector.x / length) * expansionDistance, y: current.y + (bisector.y / length) * expansionDistance })
  }
  return expanded
}
