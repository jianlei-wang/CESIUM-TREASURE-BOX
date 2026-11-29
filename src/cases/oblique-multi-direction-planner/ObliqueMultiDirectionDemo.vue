<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  Cartesian2,
  Cartesian3,
  Color,
  ConstantPositionProperty,
  ConstantProperty,
  type Entity,
  HeadingPitchRange,
  HeadingPitchRoll,
  LabelStyle,
  Math as CesiumMath,
  Matrix4,
  PolygonHierarchy,
  PolylineDashMaterialProperty,
  PolylineGlowMaterialProperty,
  Transforms,
  type Viewer
} from 'cesium'
import { assetUrl } from '../../lib/asset-url'
import { createMapScene, destroyScene, loadBingImagery, type SceneCallbacks } from '../../lib/cesium-scene'
import { createProjection, polygonCentroid, type LonLat, type Vec2 } from '../../lib/drone-coverage/geometry'
import { planObliqueRoutes, type ObliquePlan } from '../../lib/drone-coverage/oblique'
import AlgorithmDoc from './AlgorithmDoc.vue'

const MODEL_URL = assetUrl('/models/flying_drone/drone_lite.glb')

const AOI: LonLat[] = [
  { lon: 116.3406, lat: 39.902 },
  { lon: 116.36, lat: 39.902 },
  { lon: 116.3694, lat: 39.908 },
  { lon: 116.3694, lat: 39.92 },
  { lon: 116.36, lat: 39.926 },
  { lon: 116.3406, lat: 39.926 }
]

const TAKEOFF: LonLat = { lon: 116.335, lat: 39.912 }
const ORIGIN = polygonCentroid(AOI.map((point) => ({ x: point.lon, y: point.lat })))
const PROJECTION = createProjection({ lon: ORIGIN.x, lat: ORIGIN.y })
const AOI_LOCAL = AOI.map(PROJECTION.toLocal)
const TAKEOFF_LOCAL = PROJECTION.toLocal(TAKEOFF)
const DIRECTION_COLORS = ['#5fffe0', '#74d0ff', '#a0ffb0', '#ffd166', '#ff9ecb', '#c7a6ff']
const MODE_LABELS: Record<string, string> = {
  vertical: '单方向垂直摄影',
  cross3: '3 方向十字交叉摄影',
  ortho4: '4 方向正交摄影',
  five: '5 方向完整摄影'
}

const container = ref<HTMLElement | null>(null)
const status = ref('正在初始化三维场景…')
const planning = ref(false)
const docOpen = ref(false)

const mainDirection = ref(30)
const gimbalPitch = ref(-35)
const sideOverlap = ref(75)
const forwardOverlap = ref(80)
const photoWidth = ref(120)
const photoLength = ref(90)
const height = ref(140)
const maxBlocks = ref(2)
const routeSpeed = ref(7)

const plan = shallowRef<ObliquePlan | null>(null)
const playing = ref(false)
const follow = ref(true)
const progress = ref(0)
const playbackSpeed = ref(3)
const cameraRange = ref(420)

const metrics = computed(() => {
  const value = plan.value
  if (!value) return null
  const photos = value.routes.reduce((sum, route) => sum + route.plan.photoCount, 0)
  const duration = value.routes.reduce((sum, route) => sum + route.plan.durationSeconds, 0)
  return {
    mode: MODE_LABELS[value.mode] ?? value.mode,
    directionCount: value.routes.length,
    expansion: value.expansionDistance,
    coverageRadius: value.effectiveCoverageRadius,
    total: value.totalDistance,
    waypoints: value.totalWaypoints,
    edgeCoverage: value.edgeCoverageRate,
    photos,
    duration
  }
})

let viewer: Viewer | undefined
let entities: Entity[] = []
let drone: Entity | undefined
let path: Vec2[] = []
let cumulative: number[] = []
let totalPathLength = 0
let elapsed = 0
let lastFrame = 0
let rafId = 0

function toCartesian(point: Vec2, altitude: number): Cartesian3 {
  const coordinate = PROJECTION.toLonLat(point)
  return Cartesian3.fromDegrees(coordinate.lon, coordinate.lat, altitude)
}

function formatDistance(value: number): string {
  return value >= 1000 ? `${(value / 1000).toFixed(2)} km` : `${value.toFixed(0)} m`
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return minutes > 0 ? `${minutes} 分 ${rest} 秒` : `${rest} 秒`
}

function clearEntities(): void {
  if (!viewer || viewer.isDestroyed()) {
    entities = []
    drone = undefined
    return
  }
  for (const entity of entities) viewer.entities.remove(entity)
  entities = []
  drone = undefined
}

function addEntity(entity: Entity): Entity {
  entities.push(entity)
  return entity
}

function renderPlan(value: ObliquePlan): void {
  if (!viewer || viewer.isDestroyed()) return
  const scene = viewer
  const altitude = height.value

  const ring = AOI_LOCAL.map((point) => toCartesian(point, 0))
  addEntity(
    scene.entities.add({
      polygon: {
        hierarchy: new PolygonHierarchy(ring),
        material: Color.fromCssColorString('#37d0ff').withAlpha(0.08)
      }
    })
  )
  addEntity(
    scene.entities.add({
      polyline: {
        positions: [...ring, ring[0]],
        width: 2.6,
        clampToGround: true,
        material: Color.fromCssColorString('#8fe3ff')
      }
    })
  )

  const expandedRing = value.expandedPolygon.map((point) => toCartesian(point, 0))
  addEntity(
    scene.entities.add({
      polyline: {
        positions: [...expandedRing, expandedRing[0]],
        width: 1.8,
        clampToGround: true,
        material: new PolylineDashMaterialProperty({
          color: Color.fromCssColorString('#ffa94d').withAlpha(0.85),
          dashLength: 18
        })
      }
    })
  )

  addEntity(
    scene.entities.add({
      position: toCartesian(TAKEOFF_LOCAL, 6),
      point: {
        pixelSize: 10,
        color: Color.fromCssColorString('#ffe066'),
        outlineColor: Color.fromCssColorString('#0a2233'),
        outlineWidth: 2
      },
      label: {
        text: '起飞点',
        font: '600 12px "Microsoft YaHei", sans-serif',
        fillColor: Color.fromCssColorString('#ffe066'),
        outlineColor: Color.fromCssColorString('#062031'),
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cartesian2(0, -20)
      }
    })
  )

  value.routes.forEach((route, routeIndex) => {
    const color = Color.fromCssColorString(DIRECTION_COLORS[routeIndex % DIRECTION_COLORS.length])
    for (const segment of route.plan.segments) {
      const positions = segment.points.map((point) => toCartesian(point, altitude))
      if (segment.kind === 'scan') {
        addEntity(
          scene.entities.add({
            polyline: {
              positions,
              width: 3.6,
              material: new PolylineGlowMaterialProperty({
                color: color.withAlpha(0.92),
                glowPower: 0.16,
                taperPower: 0.7
              })
            }
          })
        )
      } else {
        addEntity(
          scene.entities.add({
            polyline: {
              positions,
              width: 1.4,
              material: new PolylineDashMaterialProperty({ color: color.withAlpha(0.45), dashLength: 8 })
            }
          })
        )
      }
    }

    const markers = new Map<string, Vec2>()
    for (const segment of route.plan.segments) {
      if (segment.kind !== 'scan') continue
      for (const point of segment.points) {
        const key = `${point.x.toFixed(2)},${point.y.toFixed(2)}`
        if (!markers.has(key)) markers.set(key, point)
      }
    }
    for (const point of markers.values()) {
      addEntity(
        scene.entities.add({
          position: toCartesian(point, altitude),
          point: {
            pixelSize: 3.5,
            color: color.withAlpha(0.95),
            outlineColor: Color.fromCssColorString('#0a2233'),
            outlineWidth: 1
          }
        })
      )
    }

    if (route.plan.path.length > 0) {
      const start = route.plan.path[0]
      addEntity(
        scene.entities.add({
          position: toCartesian(start, altitude),
          point: {
            pixelSize: 8,
            color: color,
            outlineColor: Color.fromCssColorString('#0a2233'),
            outlineWidth: 2
          },
          label: {
            text: route.description,
            font: '600 10px "Microsoft YaHei", sans-serif',
            fillColor: color,
            outlineColor: Color.fromCssColorString('#062031'),
            outlineWidth: 2,
            style: LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cartesian2(0, 16)
          }
        })
      )
    }
  })

  const firstRoute = value.routes.find((route) => route.plan.path.length > 0)
  if (firstRoute) {
    const start = firstRoute.plan.path[0]
    addEntity(
      scene.entities.add({
        polyline: {
          positions: [toCartesian(TAKEOFF_LOCAL, altitude), toCartesian(start, altitude)],
          width: 1.4,
          material: new PolylineDashMaterialProperty({
            color: Color.fromCssColorString('#ffe066').withAlpha(0.8),
            dashLength: 12
          })
        }
      })
    )

    drone = addEntity(
      scene.entities.add({
        position: new ConstantPositionProperty(toCartesian(start, altitude)),
        orientation: new ConstantProperty(Transforms.headingPitchRollQuaternion(toCartesian(start, altitude), new HeadingPitchRoll(0, 0, 0))),
        model: {
          uri: MODEL_URL,
          minimumPixelSize: 42,
          maximumScale: 320,
          scale: 9
        }
      })
    )
  }
}

function setCamera(): void {
  if (!viewer || viewer.isDestroyed()) return
  const center = PROJECTION.toLonLat({ x: 0, y: 0 })
  viewer.camera.setView({
    destination: Cartesian3.fromDegrees(center.lon, center.lat, 5000),
    orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 }
  })
}

function buildCumulative(points: Vec2[]): number[] {
  const result = [0]
  for (let index = 1; index < points.length; index += 1) {
    result.push(result[index - 1] + Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y))
  }
  return result
}

function sampleAt(target: number): { point: Vec2; heading: number } | null {
  if (path.length === 0) return null
  if (path.length === 1) return { point: path[0], heading: 0 }
  const total = cumulative[cumulative.length - 1]
  const clamped = Math.min(Math.max(target, 0), total)
  let index = 0
  while (index < cumulative.length - 2 && cumulative[index + 1] < clamped) index += 1
  const start = cumulative[index]
  const end = cumulative[index + 1]
  const ratio = end > start ? (clamped - start) / (end - start) : 0
  const a = path[index]
  const b = path[index + 1] ?? a
  return {
    point: { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio },
    heading: Math.atan2(b.x - a.x, b.y - a.y)
  }
}

function totalDuration(): number {
  return plan.value ? plan.value.routes.reduce((sum, route) => sum + route.plan.durationSeconds, 0) : 0
}

function rebuildPlayback(): void {
  const combined: Vec2[] = []
  if (plan.value) {
    for (const route of plan.value.routes) {
      for (const point of route.plan.path) combined.push(point)
    }
  }
  path = combined
  cumulative = buildCumulative(path)
  totalPathLength = cumulative.length > 0 ? cumulative[cumulative.length - 1] : 0
  elapsed = 0
  progress.value = 0
}

function applyDrone(distanceValue: number, updateCamera: boolean): void {
  if (!drone || !viewer || viewer.isDestroyed()) return
  const sample = sampleAt(distanceValue)
  if (!sample) return
  const position = toCartesian(sample.point, height.value)
  drone.position = new ConstantPositionProperty(position)
  drone.orientation = new ConstantProperty(Transforms.headingPitchRollQuaternion(position, new HeadingPitchRoll(sample.heading, 0, 0)))
  if (updateCamera && follow.value) {
    viewer.camera.lookAt(position, new HeadingPitchRange(sample.heading, CesiumMath.toRadians(-32), cameraRange.value))
  }
}

function frame(): void {
  rafId = requestAnimationFrame(frame)
  if (!playing.value || !plan.value) {
    lastFrame = 0
    return
  }
  const now = performance.now()
  if (!lastFrame) lastFrame = now
  const delta = Math.min(0.25, (now - lastFrame) / 1000)
  lastFrame = now
  const duration = Math.max(1, totalDuration())
  elapsed = Math.min(duration, elapsed + delta * playbackSpeed.value)
  progress.value = (elapsed / duration) * 100
  applyDrone((elapsed / duration) * totalPathLength, true)
  if (elapsed >= duration) {
    playing.value = false
    lastFrame = 0
  }
}

function startPlayback(): void {
  if (!plan.value || path.length === 0) return
  if (elapsed >= totalDuration()) elapsed = 0
  lastFrame = 0
  playing.value = true
}

function pausePlayback(): void {
  playing.value = false
  lastFrame = 0
}

function resetPlayback(): void {
  playing.value = false
  lastFrame = 0
  elapsed = 0
  progress.value = 0
  if (viewer && !viewer.isDestroyed()) viewer.camera.lookAtTransform(Matrix4.IDENTITY)
  applyDrone(0, false)
  setCamera()
}

function seekPlayback(): void {
  if (!plan.value || viewer?.isDestroyed()) return
  playing.value = false
  lastFrame = 0
  elapsed = (progress.value / 100) * totalDuration()
  applyDrone((progress.value / 100) * totalPathLength, false)
}

function toggleFollow(): void {
  if (!viewer || viewer.isDestroyed()) return
  if (!follow.value) {
    viewer.camera.lookAtTransform(Matrix4.IDENTITY)
    setCamera()
  } else {
    const ratio = totalDuration() > 0 ? elapsed / totalDuration() : 0
    applyDrone(ratio * totalPathLength, true)
  }
}

let replanSeq = 0

async function replan(): Promise<void> {
  if (!viewer || viewer.isDestroyed()) return
  const sequence = ++replanSeq
  planning.value = true
  playing.value = false
  lastFrame = 0
  status.value = '正在生成倾斜摄影航线…'
  await nextTick()
  try {
    const result = planObliqueRoutes({
      polygon: AOI_LOCAL,
      takeoff: TAKEOFF_LOCAL,
      mainDirection: mainDirection.value,
      gimbalPitch: gimbalPitch.value,
      sideOverlap: sideOverlap.value,
      forwardOverlap: forwardOverlap.value,
      photoWidth: photoWidth.value,
      photoLength: photoLength.value,
      height: height.value,
      routeSpeed: routeSpeed.value,
      takeoffSpeed: 3,
      maxBlocks: maxBlocks.value
    })
    if (sequence !== replanSeq) return
    clearEntities()
    plan.value = result
    renderPlan(result)
    rebuildPlayback()
    applyDrone(0, false)
    resetPlayback()
    status.value = ''
  } catch (error) {
    if (sequence === replanSeq) status.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (sequence === replanSeq) planning.value = false
  }
}

onMounted(async () => {
  if (!container.value) return
  const callbacks: SceneCallbacks = {
    onStatus: (message) => {
      status.value = message
    },
    onBasemapReady: () => {
      status.value = ''
    }
  }
  try {
    const scene = createMapScene(container.value, callbacks)
    viewer = scene
    loadBingImagery(scene, callbacks)
    setCamera()
    await replan()
    rafId = requestAnimationFrame(frame)
  } catch (error) {
    status.value = error instanceof Error ? error.message : String(error)
  }
})

onBeforeUnmount(() => {
  replanSeq += 1
  playing.value = false
  cancelAnimationFrame(rafId)
  rafId = 0
  if (viewer && !viewer.isDestroyed()) {
    viewer.camera.lookAtTransform(Matrix4.IDENTITY)
    clearEntities()
  }
  destroyScene(viewer)
  viewer = undefined
})
</script>

<template>
  <div class="omd-shell">
    <div ref="container" class="cesium-container"></div>

    <div class="omd-summary">
      <header class="panel-head">
        <div class="panel-head-text">
          <div class="panel-title">倾斜摄影多方向航线规划</div>
          <div class="panel-subtitle">云台定级 · 边缘扩展 · 多方向覆盖</div>
        </div>
        <button class="doc-button" @click="docOpen = true">算法文档</button>
      </header>

      <section v-if="metrics" class="metric-grid">
        <div class="metric"><span>摄影模式</span><strong>{{ metrics.mode }}</strong></div>
        <div class="metric"><span>方向数量</span><strong>{{ metrics.directionCount }}</strong></div>
        <div class="metric"><span>云台俯仰</span><strong>{{ gimbalPitch }}°</strong></div>
        <div class="metric"><span>扩展距离</span><strong>{{ metrics.expansion.toFixed(1) }} m</strong></div>
        <div class="metric"><span>有效覆盖半径</span><strong>{{ metrics.coverageRadius.toFixed(1) }} m</strong></div>
        <div class="metric"><span>总航程</span><strong>{{ formatDistance(metrics.total) }}</strong></div>
        <div class="metric"><span>航点总数</span><strong>{{ metrics.waypoints }}</strong></div>
        <div class="metric"><span>边缘覆盖率</span><strong>{{ metrics.edgeCoverage.toFixed(1) }}%</strong></div>
        <div class="metric"><span>预计拍照</span><strong>{{ metrics.photos }} 张</strong></div>
        <div class="metric"><span>预计时长</span><strong>{{ formatDuration(metrics.duration) }}</strong></div>
      </section>
      <p v-else class="hint">等待规划结果…</p>

      <section v-if="plan" class="block">
        <div class="section-title">优化策略</div>
        <p class="hint">{{ plan.reason }}</p>
        <div class="legend">
          <span v-for="(route, index) in plan.routes" :key="route.direction" class="legend-item">
            <i class="dot" :style="{ background: DIRECTION_COLORS[index % DIRECTION_COLORS.length] }"></i>
            {{ route.description }}
          </span>
          <span class="legend-item"><i class="dot expand"></i>边缘扩展区域</span>
        </div>
      </section>
    </div>

    <div class="omd-panel">
      <section class="block">
        <div class="section-title">云台与方向</div>
        <label class="param">
          <span>云台俯仰</span>
          <input v-model.number="gimbalPitch" type="range" min="-60" max="-1" step="1" @change="replan" />
          <b>{{ gimbalPitch }}°</b>
        </label>
        <label class="param">
          <span>主方向</span>
          <input v-model.number="mainDirection" type="range" min="0" max="179" step="1" @change="replan" />
          <b>{{ mainDirection }}°</b>
        </label>
        <p class="hint">俯仰角决定方向数量：小于 15° 单方向，15°~30° 三方向，30°~45° 四方向，大于 45° 五方向。</p>
      </section>

      <section class="block">
        <div class="section-title">相机与高度</div>
        <label class="param">
          <span>照片宽度</span>
          <input v-model.number="photoWidth" type="range" min="40" max="260" step="5" @change="replan" />
          <b>{{ photoWidth }} m</b>
        </label>
        <label class="param">
          <span>照片长度</span>
          <input v-model.number="photoLength" type="range" min="40" max="260" step="5" @change="replan" />
          <b>{{ photoLength }} m</b>
        </label>
        <label class="param">
          <span>飞行高度</span>
          <input v-model.number="height" type="range" min="60" max="320" step="5" @change="replan" />
          <b>{{ height }} m</b>
        </label>
      </section>

      <section class="block">
        <div class="section-title">重叠与分块</div>
        <label class="param">
          <span>旁向重叠</span>
          <input v-model.number="sideOverlap" type="range" min="50" max="90" step="1" @change="replan" />
          <b>{{ sideOverlap }}%</b>
        </label>
        <label class="param">
          <span>航向重叠</span>
          <input v-model.number="forwardOverlap" type="range" min="50" max="90" step="1" @change="replan" />
          <b>{{ forwardOverlap }}%</b>
        </label>
        <label class="param">
          <span>最大分块</span>
          <input v-model.number="maxBlocks" type="range" min="1" max="4" step="1" @change="replan" />
          <b>{{ maxBlocks }} 块</b>
        </label>
      </section>

      <section class="block">
        <div class="section-title">飞行回放</div>
        <div class="button-row">
          <button class="btn" @click="startPlayback">开始</button>
          <button class="btn ghost" @click="pausePlayback">暂停</button>
          <button class="btn ghost" @click="resetPlayback">重置</button>
        </div>
        <label class="param">
          <span>进度</span>
          <input v-model.number="progress" type="range" min="0" max="100" step="0.5" @input="seekPlayback" />
          <b>{{ progress.toFixed(0) }}%</b>
        </label>
        <label class="param">
          <span>倍速</span>
          <input v-model.number="playbackSpeed" type="range" min="1" max="10" step="1" />
          <b>{{ playbackSpeed }}x</b>
        </label>
        <label class="param">
          <span>跟随距离</span>
          <input v-model.number="cameraRange" type="range" min="150" max="800" step="20" />
          <b>{{ cameraRange }} m</b>
        </label>
        <button class="btn ghost full" :class="{ on: follow }" @click="follow = !follow; toggleFollow()">
          {{ follow ? '跟随视角：开' : '跟随视角：关' }}
        </button>
      </section>

      <section class="block">
        <div class="section-title">航线速度</div>
        <label class="param">
          <span>巡航速度</span>
          <input v-model.number="routeSpeed" type="range" min="2" max="15" step="0.5" @change="replan" />
          <b>{{ routeSpeed.toFixed(1) }} m/s</b>
        </label>
        <p class="hint">进近段按 3 m/s 进入首航点，其余航段按巡航速度估算时长。</p>
      </section>
    </div>

    <AlgorithmDoc v-if="docOpen" @close="docOpen = false" />

    <div v-if="status || planning" class="omd-status">
      {{ planning ? '正在生成倾斜摄影航线…' : status }}
    </div>
  </div>
</template>

<style scoped>
.omd-shell {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
  border-radius: 8px;
  background: #061421;
  color: #e8fbff;
  font-family: 'Segoe UI', 'Microsoft YaHei', Arial, sans-serif;
}
.cesium-container {
  width: 100%;
  height: 100%;
}
.omd-summary,
.omd-panel {
  position: absolute;
  top: 12px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(288px, calc(50% - 18px));
  max-height: calc(100% - 24px);
  overflow-y: auto;
  padding: 12px;
  border: 1px solid rgba(91, 255, 226, 0.28);
  border-radius: 10px;
  background: rgba(8, 28, 43, 0.92);
  backdrop-filter: blur(8px);
}
.omd-summary {
  left: 12px;
}
.omd-panel {
  right: 12px;
}
.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.panel-head-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.doc-button {
  flex: none;
  padding: 4px 8px;
  border: 1px solid rgba(91, 255, 226, 0.42);
  border-radius: 6px;
  background: rgba(25, 60, 80, 0.85);
  color: #bff7ec;
  font-size: 11px;
  letter-spacing: 0.02em;
  cursor: pointer;
}
.doc-button:hover {
  background: rgba(35, 86, 110, 0.95);
  color: #ffffff;
}
.panel-title {
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.panel-subtitle {
  font-size: 11px;
  color: #7da9b8;
}
.metric-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 1px solid rgba(54, 141, 255, 0.18);
  border-radius: 6px;
  background: rgba(13, 42, 58, 0.6);
}
.metric span {
  font-size: 10px;
  color: #7da9b8;
}
.metric strong {
  font-size: 12px;
  color: #e8fbff;
}
.block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 5px;
  border-top: 1px solid rgba(91, 255, 226, 0.16);
}
.section-title {
  font-size: 11px;
  font-weight: 700;
  color: #5fffe0;
  letter-spacing: 0.04em;
}
.legend {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.legend-item {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
  color: #9cc9d8;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
}
.dot.expand {
  background: #ffa94d;
}
.param {
  display: flex;
  align-items: center;
  gap: 7px;
}
.param span {
  flex: 0 0 58px;
  font-size: 11px;
  color: #bdd9e4;
}
.param input[type='range'] {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: #5fffe0;
}
.param b {
  flex: 0 0 58px;
  font-size: 10px;
  color: #9cc9d8;
  text-align: right;
}
.button-row {
  display: flex;
  gap: 6px;
}
.btn {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid rgba(91, 255, 226, 0.24);
  border-radius: 5px;
  background: #257f9e;
  color: #edfaff;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.btn.ghost {
  background: rgba(13, 42, 58, 0.78);
  border: 1px solid rgba(91, 255, 226, 0.24);
  color: #b9dce7;
}
.btn.ghost.on {
  color: #e8fbff;
  border-color: #5fffe0;
}
.btn.full {
  width: 100%;
}
.hint {
  margin: 0;
  padding: 5px 7px;
  border-radius: 5px;
  background: rgba(13, 42, 58, 0.6);
  color: #7da9b8;
  font-size: 10.5px;
  line-height: 1.5;
}
.omd-status {
  position: absolute;
  inset: 0;
  z-index: 9;
  display: grid;
  place-items: center;
  padding: 24px;
  color: #d9eff6;
  background: rgba(4, 23, 37, 0.72);
  font-size: 13px;
}
</style>
