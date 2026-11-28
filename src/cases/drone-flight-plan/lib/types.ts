/**
 * 无人机航测航线规划：共享类型定义。
 *
 * 覆盖参数计算、网格航点、地形跟随简化与 DJI WPML 导出所需的
 * 数据结构，并补充浏览器端三维可视化使用的运行时字段。
 */

/** 经纬度，顺序为 [longitude, latitude]，单位度（EPSG:4326）。 */
export type LonLat = [number, number]

/** Web 墨卡托平面坐标，单位米（EPSG:3857）。 */
export type XY = { x: number; y: number }

/** `calculate_parameters` 的计算结果。 */
export type FlightParameters = {
  /** 航向（纵向）单张照片覆盖高度，米。 */
  forwardPhotoHeight: number
  /** 旁向（横向）单张照片覆盖宽度，米。 */
  sidePhotoWidth: number
  /** 航向拍照间距，米。 */
  forwardSpacing: number
  /** 旁向航线间距，米。 */
  sideSpacing: number
  /** 飞行地速，米/秒。 */
  groundSpeed: number
  /** 相对地面飞行高度（AGL），米。 */
  altitudeAboveGroundLevel: number
  forwardOverlap: number
  sideOverlap: number
  imageInterval: number
  /** 地面分辨率，厘米/像素。 */
  gsd: number
}

/** 单个航点，含 DJI WPML 所需属性。 */
export type Waypoint = {
  /** 航点序号，从 0 开始连续。 */
  index: number
  lon: number
  lat: number
  /** 航向角，度。 */
  heading: number
  /** 到达该点是否拍照。 */
  takePhoto: boolean
  /** 云台俯仰角，度。 */
  gimbalAngle: number
  /** 地表绝对高程，米；未采样地形时为空。 */
  terrainHeight?: number
  /** 相对起飞点执行高度，米（WPML executeHeight）。 */
  altitude: number
  /** 航点速度，米/秒（WPML waypointSpeed）。 */
  speed: number
}

/** 航线构建入参。 */
export type FlightPlanInput = {
  /** 测区边界，闭合或非闭合的经纬度环。 */
  aoi: LonLat[]
  /** 禁飞区，闭合经纬度环集合。 */
  noFlyZones?: LonLat[][]
  /** 起飞点经纬度。 */
  takeoff?: LonLat
  /** 相对地面高度，米。 */
  agl: number
  /** 地面分辨率，厘米/像素；提供时反算 AGL。 */
  gsd?: number
  forwardOverlap: number
  sideOverlap: number
  imageInterval: number
  /** 航线网格旋转角，度。 */
  rotationAngle: number
  /** 航线模式：waylines 仅保留每段首尾与转折点，waypoints 保留全部航点。 */
  mode: 'waylines' | 'waypoints'
}

/** 完整航线方案。 */
export type FlightPlan = {
  waypoints: Waypoint[]
  parameters: FlightParameters
  aoi: LonLat[]
  noFlyZones: LonLat[][]
  takeoff?: LonLat
  /** 水平航程，米。 */
  distanceMeters: number
  /** 预计飞行时长，秒。 */
  durationSeconds: number
}
