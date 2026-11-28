/**
 * 地形跟随航线简化。
 *
 * 目标：在保证相对地面高度（AGL）偏差不超过阈值的条件下，
 * 尽可能删除中间航点，把密集航点压缩为稀疏折线航段。
 *
 * 算法：
 * 1. 按航向角把航点切分为若干单向航段；
 * 2. 每段保留首两点与末两点作为「守护点」；
 * 3. 对相邻守护点构成的直线段，按坡度外推每个中间点的期望高度，
 *    找到偏差最大的点，若超过阈值则注入为新的守护点；
 * 4. 迭代注入，直到所有中间点的 AGL 偏差都在阈值内。
 */
import { lonLatToMercator } from './geo'
import type { Waypoint } from './types'

type TerraPoint = {
  index: number
  x: number
  y: number
  z: number
}

/** 按航向把航点切分为连续航段。 */
function extractLines(waypoints: Waypoint[]): Waypoint[][] {
  const lines: Waypoint[][] = []
  let current: Waypoint[] = []
  let lastHeading: number | null = null

  for (const waypoint of waypoints) {
    const heading = waypoint.heading
    if (lastHeading !== null && heading !== lastHeading) {
      lines.push(current)
      current = []
    }
    current.push(waypoint)
    lastHeading = heading
  }
  if (current.length > 0) lines.push(current)
  return lines
}

/**
 * 在相邻守护点之间注入必要的中间点，使 AGL 偏差不超过阈值。
 */
function inject(keeperIndices: number[], points: TerraPoint[], threshold: number): number[] {
  const positionByIndex = new Map<number, number>()
  points.forEach((point, position) => positionByIndex.set(point.index, position))

  const result: number[] = []
  for (let segment = 0; segment < keeperIndices.length - 1; segment += 1) {
    const startIndex = keeperIndices[segment]
    const endIndex = keeperIndices[segment + 1]
    const startPosition = positionByIndex.get(startIndex)
    const endPosition = positionByIndex.get(endIndex)
    result.push(startIndex)

    if (startPosition === undefined || endPosition === undefined || endPosition - startPosition <= 1) {
      continue
    }

    const first = points[startPosition]
    const last = points[endPosition]
    const run = Math.hypot(last.x - first.x, last.y - first.y)
    const rise = last.z - first.z
    const slope = run === 0 ? 0 : rise / run

    let maxDifference = 0
    let injectionPosition = -1

    for (let position = startPosition + 1; position < endPosition; position += 1) {
      const point = points[position]
      const pointRun = Math.hypot(point.x - first.x, point.y - first.y)
      const expectedZ = first.z + pointRun * slope
      const difference = Math.abs(point.z - expectedZ)
      if (difference > maxDifference && difference > threshold) {
        maxDifference = difference
        injectionPosition = position
      }
    }

    if (injectionPosition >= 0) result.push(points[injectionPosition].index)
  }

  if (keeperIndices.length > 0) result.push(keeperIndices[keeperIndices.length - 1])
  return result
}

/** 压缩单个航段。 */
function trimLine(line: Waypoint[], threshold: number): Waypoint[] {
  if (line.length <= 4) return line

  const points: TerraPoint[] = line.map((waypoint) => {
    const mercator = lonLatToMercator([waypoint.lon, waypoint.lat])
    return { index: waypoint.index, x: mercator.x, y: mercator.y, z: waypoint.altitude }
  })

  let keepers = [points[0].index, points[1].index, points[points.length - 2].index, points[points.length - 1].index]
  let next = inject(keepers, points, threshold)
  while (new Set(next).size !== new Set(keepers).size) {
    keepers = next
    next = inject(keepers, points, threshold)
  }

  const keepSet = new Set(next)
  return line.filter((waypoint) => keepSet.has(waypoint.index))
}

/**
 * 把航点方案简化为地形跟随航线。
 *
 * 保留首个航点（通常为起飞点），对其余航点按航向分段压缩，
 * 最后重排连续序号。
 */
export function simplifyWaylines(waypoints: Waypoint[], threshold: number): Waypoint[] {
  if (waypoints.length <= 1) return waypoints

  const [first, ...rest] = waypoints
  const lines = extractLines(rest)
  const simplified: Waypoint[] = [first]
  for (const line of lines) simplified.push(...trimLine(line, threshold))

  return simplified.map((waypoint, index) => ({ ...waypoint, index }))
}
