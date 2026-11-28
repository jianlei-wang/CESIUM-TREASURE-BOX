/**
 * 航点执行高度计算。
 *
 * DJI WPML 的 `executeHeight` 采用相对起飞点的高度：以首个航点的
 * 地表高程为基准，逐点叠加地形高差，得到相对起飞点的执行高度。
 * 未提供地形采样时退化为常量 AGL。
 */
import type { FlightPlan, Waypoint } from './types'

const round = (value: number, digits = 2): number => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** 计算每个航点的执行高度与速度，返回新的方案对象。 */
export function applyPlacemarks(plan: FlightPlan): FlightPlan {
  const agl = plan.parameters.altitudeAboveGroundLevel
  const baseTerrain = plan.waypoints[0]?.terrainHeight

  const waypoints: Waypoint[] = plan.waypoints.map((waypoint) => {
    let altitude = agl
    if (waypoint.terrainHeight !== undefined && baseTerrain !== undefined) {
      const differenceInElevation = baseTerrain - waypoint.terrainHeight
      altitude = round(agl - differenceInElevation)
    }
    return {
      ...waypoint,
      altitude,
      speed: plan.parameters.groundSpeed
    }
  })

  return { ...plan, waypoints }
}
