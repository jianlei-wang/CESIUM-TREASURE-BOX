/**
 * DJI WPML 1.0.2 航线文件导出。
 *
 * 输出符合 DJI Cloud API WPML 规范的 KMZ 包：
 * ```
 * wpmz/
 * ├── template.kml   # 任务配置（missionConfig）
 * └── waylines.wpml  # 航点与动作（Placemark / actionGroup）
 * ```
 * WPML 版本：1.0.2。
 */
import JSZip from 'jszip'
import type { FlightPlan, Waypoint } from './types'

const WPML_NS = 'http://www.dji.com/wpmz/1.0.2'
const KML_NS = 'http://www.opengis.net/kml/2.2'

const fixed = (value: number, digits = 2): string => value.toFixed(digits)

function buildMissionConfig(globalRthHeight: number): string {
  return `      <wpml:missionConfig>
        <wpml:flyToWaylineMode>safely</wpml:flyToWaylineMode>
        <wpml:finishAction>goHome</wpml:finishAction>
        <wpml:exitOnRCLost>goContinue</wpml:exitOnRCLost>
        <wpml:executeRCLostAction>goBack</wpml:executeRCLostAction>
        <wpml:globalTransitionalSpeed>2.5</wpml:globalTransitionalSpeed>
        <wpml:globalRTHHeight>${fixed(globalRthHeight, 0)}</wpml:globalRTHHeight>
        <wpml:droneInfo>
          <wpml:droneEnumValue>68</wpml:droneEnumValue>
          <wpml:droneSubEnumValue>0</wpml:droneSubEnumValue>
        </wpml:droneInfo>
      </wpml:missionConfig>`
}

function buildTakePhotoAction(): string {
  return `          <wpml:action>
            <wpml:actionId>1</wpml:actionId>
            <wpml:actionActuatorFunc>takePhoto</wpml:actionActuatorFunc>
            <wpml:actionActuatorFuncParam>
              <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
            </wpml:actionActuatorFuncParam>
          </wpml:action>`
}

function buildGimbalRotateAction(gimbalAngle: number): string {
  // 约定：45° 横滚角转为 -90° 俯仰 + -45° 横滚。
  const isReference45 = Math.abs(gimbalAngle - 45) < 1e-6
  const pitch = isReference45 ? -90 : gimbalAngle
  const rollEnable = isReference45 ? 1 : 0
  const rollAngle = isReference45 ? -45 : 0
  return `          <wpml:action>
            <wpml:actionId>1</wpml:actionId>
            <wpml:actionActuatorFunc>gimbalRotate</wpml:actionActuatorFunc>
            <wpml:actionActuatorFuncParam>
              <wpml:gimbalHeadingYawBase>aircraft</wpml:gimbalHeadingYawBase>
              <wpml:gimbalRotateMode>absoluteAngle</wpml:gimbalRotateMode>
              <wpml:gimbalPitchRotateEnable>1</wpml:gimbalPitchRotateEnable>
              <wpml:gimbalPitchRotateAngle>${fixed(pitch)}</wpml:gimbalPitchRotateAngle>
              <wpml:gimbalRollRotateEnable>${rollEnable}</wpml:gimbalRollRotateEnable>
              <wpml:gimbalRollRotateAngle>${fixed(rollAngle)}</wpml:gimbalRollRotateAngle>
              <wpml:gimbalYawRotateEnable>0</wpml:gimbalYawRotateEnable>
              <wpml:gimbalYawRotateAngle>0</wpml:gimbalYawRotateAngle>
              <wpml:gimbalRotateTimeEnable>0</wpml:gimbalRotateTimeEnable>
              <wpml:gimbalRotateTime>0</wpml:gimbalRotateTime>
              <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
            </wpml:actionActuatorFuncParam>
          </wpml:action>`
}

function buildPlacemark(waypoint: Waypoint): string {
  const coordinates = `${waypoint.lon.toFixed(8)},${waypoint.lat.toFixed(8)}`
  const firstAction = waypoint.takePhoto ? buildTakePhotoAction() : buildGimbalRotateAction(waypoint.gimbalAngle)

  return `        <Placemark>
          <Point>
            <coordinates>${coordinates}</coordinates>
          </Point>
          <wpml:index>${waypoint.index}</wpml:index>
          <wpml:executeHeight>${fixed(waypoint.altitude)}</wpml:executeHeight>
          <wpml:waypointSpeed>${fixed(waypoint.speed)}</wpml:waypointSpeed>
          <wpml:waypointHeadingParam>
            <wpml:waypointHeadingMode>followWayline</wpml:waypointHeadingMode>
            <wpml:waypointHeadingAngle>${fixed(waypoint.heading)}</wpml:waypointHeadingAngle>
            <wpml:waypointPoiPoint>0.000000,0.000000,0.000000</wpml:waypointPoiPoint>
            <wpml:waypointHeadingAngleEnable>1</wpml:waypointHeadingAngleEnable>
          </wpml:waypointHeadingParam>
          <wpml:actionGroup>
            <wpml:actionGroupId>1</wpml:actionGroupId>
            <wpml:actionGroupStartIndex>${waypoint.index}</wpml:actionGroupStartIndex>
            <wpml:actionGroupEndIndex>${waypoint.index}</wpml:actionGroupEndIndex>
            <wpml:actionGroupMode>parallel</wpml:actionGroupMode>
            <wpml:actionTrigger>
              <wpml:actionTriggerType>reachPoint</wpml:actionTriggerType>
            </wpml:actionTrigger>
${firstAction}
          </wpml:actionGroup>
          <wpml:actionGroup>
            <wpml:actionGroupId>2</wpml:actionGroupId>
            <wpml:actionGroupStartIndex>0</wpml:actionGroupStartIndex>
            <wpml:actionGroupEndIndex>1</wpml:actionGroupEndIndex>
            <wpml:actionGroupMode>parallel</wpml:actionGroupMode>
            <wpml:actionTrigger>
              <wpml:actionTriggerType>reachPoint</wpml:actionTriggerType>
            </wpml:actionTrigger>
            <wpml:action>
              <wpml:actionId>2</wpml:actionId>
              <wpml:actionActuatorFunc>gimbalEvenlyRotate</wpml:actionActuatorFunc>
              <wpml:actionActuatorFuncParam>
                <wpml:gimbalPitchRotateAngle>${fixed(waypoint.gimbalAngle)}</wpml:gimbalPitchRotateAngle>
                <wpml:payloadPositionIndex>0</wpml:payloadPositionIndex>
              </wpml:actionActuatorFuncParam>
            </wpml:action>
          </wpml:actionGroup>
        </Placemark>`
}

function buildFolder(plan: FlightPlan): string {
  const placemarks = plan.waypoints.map((waypoint) => buildPlacemark(waypoint)).join('\n')
  const distance = Math.round(plan.distanceMeters)
  const duration = Math.round(plan.durationSeconds)
  return `    <Folder>
      <wpml:templateId>0</wpml:templateId>
      <wpml:executeHeightMode>relativeToStartPoint</wpml:executeHeightMode>
      <wpml:waylineId>0</wpml:waylineId>
      <wpml:distance>${distance}</wpml:distance>
      <wpml:duration>${duration}</wpml:duration>
      <wpml:globalWaypointTurnMode>toPointAndStopWithDiscontinuityCurvature</wpml:globalWaypointTurnMode>
      <wpml:globalUseStraightLine>0</wpml:globalUseStraightLine>
      <wpml:autoFlightSpeed>${fixed(plan.parameters.groundSpeed)}</wpml:autoFlightSpeed>
${placemarks}
    </Folder>`
}

/** 生成 template.kml 内容（任务级配置）。 */
export function buildTemplateKml(plan: FlightPlan): string {
  const rthHeight = plan.waypoints[0]?.altitude ?? plan.parameters.altitudeAboveGroundLevel
  const timestamp = Date.now()
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="${KML_NS}" xmlns:wpml="${WPML_NS}">
  <Document>
    <wpml:author>cesium-treasure-box</wpml:author>
    <wpml:createTime>${timestamp}</wpml:createTime>
    <wpml:updateTime>${timestamp}</wpml:updateTime>
${buildMissionConfig(rthHeight)}
  </Document>
</kml>`
}

/** 生成 waylines.wpml 内容（航点与动作）。 */
export function buildWaylinesWpml(plan: FlightPlan): string {
  const rthHeight = plan.waypoints[0]?.altitude ?? plan.parameters.altitudeAboveGroundLevel
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="${KML_NS}" xmlns:wpml="${WPML_NS}">
  <Document>
${buildMissionConfig(rthHeight)}
${buildFolder(plan)}
  </Document>
</kml>`
}

/** 打包为 KMZ（ZIP）Blob。 */
export async function buildKmzBlob(plan: FlightPlan): Promise<Blob> {
  const zip = new JSZip()
  const wpmz = zip.folder('wpmz')
  if (!wpmz) throw new Error('无法创建 wpmz 目录')
  wpmz.file('template.kml', buildTemplateKml(plan))
  wpmz.file('waylines.wpml', buildWaylinesWpml(plan))
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}

/** 生成带高程的 GeoJSON，便于在 GIS 工具中复核。 */
export function buildGeoJson(plan: FlightPlan): string {
  const features = plan.waypoints.map((waypoint) => ({
    type: 'Feature' as const,
    geometry: {
      type: 'Point' as const,
      coordinates: [Number(waypoint.lon.toFixed(8)), Number(waypoint.lat.toFixed(8)), Number(waypoint.altitude.toFixed(2))]
    },
    properties: {
      index: waypoint.index,
      heading: waypoint.heading,
      take_photo: waypoint.takePhoto,
      gimbal_angle: waypoint.gimbalAngle,
      speed: waypoint.speed,
      altitude: waypoint.altitude,
      terrain_height: waypoint.terrainHeight ?? null
    }
  }))
  return JSON.stringify(
    {
      type: 'FeatureCollection',
      name: `drone-flight-plan-${Date.now()}`,
      features,
      properties: {
        forward_overlap: plan.parameters.forwardOverlap,
        side_overlap: plan.parameters.sideOverlap,
        altitude_above_ground_level: plan.parameters.altitudeAboveGroundLevel,
        gsd: plan.parameters.gsd,
        ground_speed: plan.parameters.groundSpeed,
        distance_meters: Math.round(plan.distanceMeters),
        duration_seconds: Math.round(plan.durationSeconds),
        source: 'cesium-treasure-box / drone-flight-plan'
      }
    },
    null,
    2
  )
}

/** 触发浏览器下载。 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** 下载文本文件。 */
export function downloadText(text: string, filename: string, mime = 'application/json'): void {
  downloadBlob(new Blob([text], { type: `${mime};charset=utf-8` }), filename)
}
