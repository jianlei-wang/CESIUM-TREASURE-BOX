/**
 * 航测参数计算。
 *
 * 以相机视场角与相对地面高度推导单张照片覆盖范围、航向/旁向间距
 * 与飞行地速。常量按演示所用小型四旋翼相机的视场角配置：
 * - 垂直视场角 VERTICAL_FOV = 0.71 rad
 * - 水平视场角 HORIZONTAL_FOV = 1.26 rad
 * - GSD 与 AGL 换算系数 GSD_TO_AGL_CONST = 29.7
 *
 * 公式：
 * ```
 * forwardPhotoHeight   = AGL * VERTICAL_FOV
 * sidePhotoWidth       = AGL * HORIZONTAL_FOV
 * forwardSpacing       = forwardPhotoHeight * (1 - forwardOverlap / 100)
 * sideSpacing          = sidePhotoWidth     * (1 - sideOverlap / 100)
 * groundSpeed          = forwardSpacing / imageInterval
 * ```
 * 地速上限 12 m/s，超过时取 11.5 m/s（DJI Mini 4 Pro 遥控器限速行为）。
 */
import type { FlightParameters } from './types'

const VERTICAL_FOV = 0.71
const HORIZONTAL_FOV = 1.26
export const GSD_TO_AGL_CONST = 29.7
const MAX_GROUND_SPEED = 12
const CAPPED_GROUND_SPEED = 11.5

export type RawParameters = {
  forwardOverlap: number
  sideOverlap: number
  agl: number
  gsd?: number
  imageInterval: number
}

const round = (value: number, digits: number): number => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function calculateParameters(input: RawParameters): FlightParameters {
  const imageInterval = input.imageInterval > 0 ? input.imageInterval : 2
  let agl = input.agl
  let gsd = input.gsd

  if (gsd !== undefined && Number.isFinite(gsd) && gsd > 0) {
    agl = gsd * GSD_TO_AGL_CONST
  } else if (agl > 0) {
    gsd = agl / GSD_TO_AGL_CONST
  }

  const forwardPhotoHeight = agl * VERTICAL_FOV
  const sidePhotoWidth = agl * HORIZONTAL_FOV
  const forwardOverlapDistance = (forwardPhotoHeight * input.forwardOverlap) / 100
  const sideOverlapDistance = (sidePhotoWidth * input.sideOverlap) / 100
  const forwardSpacing = forwardPhotoHeight - forwardOverlapDistance
  const sideSpacing = sidePhotoWidth - sideOverlapDistance
  let groundSpeed = forwardSpacing / imageInterval
  if (groundSpeed > MAX_GROUND_SPEED) groundSpeed = CAPPED_GROUND_SPEED

  return {
    forwardPhotoHeight: round(forwardPhotoHeight, 0),
    sidePhotoWidth: round(sidePhotoWidth, 0),
    forwardSpacing: round(forwardSpacing, 2),
    sideSpacing: round(sideSpacing, 2),
    groundSpeed: round(groundSpeed, 2),
    altitudeAboveGroundLevel: round(agl, 2),
    forwardOverlap: input.forwardOverlap,
    sideOverlap: input.sideOverlap,
    imageInterval,
    gsd: round(gsd ?? agl / GSD_TO_AGL_CONST, 2)
  }
}
