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
import { createProjection, polygonCentroid, type LonLat, type Vec2 } from './lib/geometry'
import {
  buildCumulative,
  cameraFootprint,
  planPlanarRoute,
  pointAtDistance,
  type PlanarRoutePlan
} from './lib/planner'
import AlgorithmDoc from './AlgorithmDoc.vue'

const MODEL_URL = assetUrl('/models/flying_drone/drone_lite.glb')

const AOI: LonLat[] = [
  { lon: 116.3006, lat: 39.9052 },
  { lon: 116.3294, lat: 39.9052 },
  { lon: 116.3294, lat: 39.9168 },
  { lon: 116.3158, lat: 39.9168 },
  { lon: 116.3158, lat: 39.9246 },
  { lon: 116.3006, lat: 39.9246 }
]

const TAKEOFF: LonLat = { lon: 116.2948, lat: 39.9006 }
const ORIGIN = polygonCentroid(AOI.map((point) => ({ x: point.lon, y: point.lat })))
const PROJECTION = createProjection({ lon: ORIGIN.x, lat: ORIGIN.y })
const AOI_LOCAL = AOI.map(PROJECTION.toLocal)
const TAKEOFF_LOCAL = PROJECTION.toLocal(TAKEOFF)
const SCAN_COLORS = ['#5fffe0', '#74d0ff', '#a0ffb0', '#ffd166', '#ff9ecb', '#c7a6ff', '#8ef0ff', '#ffb86b']

const container = ref<HTMLElement | null>(null)
const status = ref('正在初始化三维场景…')
const planning = ref(false)
const docOpen = ref(false)

const height = ref(130)
const horizontalFov = ref(60)
const verticalFov = ref(45)
const sideOverlap = ref(70)
const forwardOverlap = ref(80)
const autoAngle = ref(true)
const manualAngle = ref(35)
const routeSpeed = ref(7)

const plan = shallowRef<PlanarRoutePlan | null>(null)
const playing = ref(false)
const follow = ref(true)
const progress = ref(0)
const playbackSpeed = ref(3)
const cameraRange = ref(360)

const footprint = computed(() => {
  try {
    return cameraFootprint(height.value, horizontalFov.value, verticalFov.value)
  } catch {
    return { width: 0, length: 0 }
  }
})

const metrics = computed(() => {
  const value = plan.value
  if (!value) return null
  return {
    area: value.area,
    angle: value.angle,
    lineSpacing: value.lineSpacing,
    photoDistance: value.photoDistance,
    rowCount: value.rowCount,
    groupCount: value.captureGroupCount,
    total: value.totalDistance,
    scan: value.scanLength,
    transit: value.transitLength,
    turns: value.turnCount,
    photos: value.photoCount,
    duration: value.durationSeconds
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

function renderPlan(value: PlanarRoutePlan): void {
  if (!viewer || viewer.isDestroyed()) return
  const scene = viewer
  const altitude = height.value

  const ring = AOI_LOCAL.map((point) => toCartesian(point, 0))
  addEntity(
    scene.entities.add({
      polygon: {
        hierarchy: new PolygonHierarchy(ring),
        material: Color.fromCssColorString('#2fa8ff').withAlpha(0.1)
      }
    })
  )
  addEntity(
    scene.entities.add({
      polyline: {
        positions: [...ring, ring[0]],
        width: 2.4,
        clampToGround: true,
        material: Color.fromCssColorString('#8fe3ff')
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

  if (value.path.length > 0) {
    addEntity(
      scene.entities.add({
        polyline: {
          positions: [toCartesian(TAKEOFF_LOCAL, altitude), toCartesian(value.path[0], altitude)],
          width: 1.6,
          material: new PolylineDashMaterialProperty({
            color: Color.fromCssColorString('#ffe066').withAlpha(0.85),
            dashLength: 14
          })
        }
      })
    )
  }

  for (const segment of value.segments) {
    const positions = segment.points.map((point) => toCartesian(point, altitude))
    if (segment.kind === 'scan') {
      const color = SCAN_COLORS[(segment.captureGroup ?? 0) % SCAN_COLORS.length]
      addEntity(
        scene.entities.add({
          polyline: {
            positions,
            width: 4,
            material: new PolylineGlowMaterialProperty({
              color: Color.fromCssColorString(color).withAlpha(0.95),
              glowPower: 0.18,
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
            width: 1.8,
            material: new PolylineDashMaterialProperty({
              color: Color.fromCssColorString('#7da9b8').withAlpha(0.8),
              dashLength: 10
            })
          }
        })
      )
    }
  }

  const markers = new Map<string, Vec2>()
  for (const segment of value.segments) {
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
          pixelSize: 4,
          color: Color.fromCssColorString('#dffbff'),
          outlineColor: Color.fromCssColorString('#0a2233'),
          outlineWidth: 1
        }
      })
    )
  }

  if (value.path.length > 0) {
    const start = value.path[0]
    addEntity(
      scene.entities.add({
        position: toCartesian(start, altitude),
        point: {
          pixelSize: 9,
          color: Color.fromCssColorString('#ff6b81'),
          outlineColor: Color.fromCssColorString('#2b0a12'),
          outlineWidth: 2
        },
        label: {
          text: '航线起点',
          font: '600 11px "Microsoft YaHei", sans-serif',
          fillColor: Color.fromCssColorString('#ff9fb0'),
          outlineColor: Color.fromCssColorString('#2b0a12'),
          outlineWidth: 3,
          style: LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cartesian2(0, 18)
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
    destination: Cartesian3.fromDegrees(center.lon, center.lat, 4300),
    orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 }
  })
}

function rebuildPlayback(): void {
  path = plan.value?.path ?? []
  cumulative = buildCumulative(path)
  totalPathLength = cumulative.length > 0 ? cumulative[cumulative.length - 1] : 0
  elapsed = 0
  progress.value = 0
}

function applyDrone(distanceValue: number, updateCamera: boolean): void {
  if (!drone || !viewer || viewer.isDestroyed()) return
  const sample = pointAtDistance(path, cumulative, distanceValue)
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
  const duration = Math.max(1, plan.value.durationSeconds)
  elapsed = Math.min(duration, elapsed + delta * playbackSpeed.value)
  progress.value = (elapsed / duration) * 100
  const ratio = duration > 0 ? elapsed / duration : 1
  applyDrone(ratio * totalPathLength, true)
  if (elapsed >= duration) {
    playing.value = false
    lastFrame = 0
  }
}

function startPlayback(): void {
  if (!plan.value || path.length === 0) return
  if (elapsed >= plan.value.durationSeconds) elapsed = 0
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
  elapsed = (progress.value / 100) * plan.value.durationSeconds
  const ratio = progress.value / 100
  applyDrone(ratio * totalPathLength, false)
}

function toggleFollow(): void {
  if (!viewer || viewer.isDestroyed()) return
  if (!follow.value) {
    viewer.camera.lookAtTransform(Matrix4.IDENTITY)
    setCamera()
  } else {
    const ratio = plan.value && plan.value.durationSeconds > 0 ? elapsed / plan.value.durationSeconds : 0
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
  status.value = '正在生成航线…'
  await nextTick()
  try {
    const result = planPlanarRoute({
      polygon: AOI_LOCAL,
      takeoff: TAKEOFF_LOCAL,
      height: height.value,
      horizontalFov: horizontalFov.value,
      verticalFov: verticalFov.value,
      sideOverlap: sideOverlap.value,
      forwardOverlap: forwardOverlap.value,
      manualAngle: autoAngle.value ? undefined : manualAngle.value,
      routeSpeed: routeSpeed.value,
      takeoffSpeed: 3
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
  <div class="pwp-shell">
    <div ref="container" class="cesium-container"></div>

    <div class="pwp-summary">
      <header class="panel-head">
        <div class="panel-head-text">
          <div class="panel-title">面状区域正射航线规划</div>
          <div class="panel-subtitle">自动最优角 · 扫描裁剪 · 可视最短路</div>
        </div>
        <button class="doc-button" @click="docOpen = true">算法文档</button>
      </header>

      <section v-if="metrics" class="metric-grid">
        <div class="metric"><span>测区面积</span><strong>{{ (metrics.area / 1000000).toFixed(3) }} km²</strong></div>
        <div class="metric"><span>扫描角度</span><strong>{{ metrics.angle.toFixed(0) }}°</strong></div>
        <div class="metric"><span>航带间距</span><strong>{{ metrics.lineSpacing.toFixed(1) }} m</strong></div>
        <div class="metric"><span>拍照间距</span><strong>{{ metrics.photoDistance.toFixed(1) }} m</strong></div>
        <div class="metric"><span>航带数量</span><strong>{{ metrics.rowCount }}</strong></div>
        <div class="metric"><span>拍照分块</span><strong>{{ metrics.groupCount }}</strong></div>
        <div class="metric"><span>扫描航程</span><strong>{{ formatDistance(metrics.scan) }}</strong></div>
        <div class="metric"><span>转场航程</span><strong>{{ formatDistance(metrics.transit) }}</strong></div>
        <div class="metric"><span>总航程</span><strong>{{ formatDistance(metrics.total) }}</strong></div>
        <div class="metric"><span>转弯次数</span><strong>{{ metrics.turns }}</strong></div>
        <div class="metric"><span>预计拍照</span><strong>{{ metrics.photos }} 张</strong></div>
        <div class="metric"><span>预计时长</span><strong>{{ formatDuration(metrics.duration + metrics.turns * 3) }}</strong></div>
      </section>
      <p v-else class="hint">等待规划结果…</p>

      <section class="block">
        <div class="section-title">图例</div>
        <div class="legend">
          <span class="legend-item"><i class="dot scan"></i>扫描航段（按拍照分块着色）</span>
          <span class="legend-item"><i class="dot transit"></i>测区内转场连线</span>
          <span class="legend-item"><i class="dot takeoff"></i>起飞点与进近段</span>
        </div>
      </section>
    </div>

    <div class="pwp-panel">
      <section class="block">
        <div class="section-title">相机与高度</div>
        <label class="param">
          <span>相对高度</span>
          <input v-model.number="height" type="range" min="60" max="300" step="5" @change="replan" />
          <b>{{ height }} m</b>
        </label>
        <label class="param">
          <span>水平视场</span>
          <input v-model.number="horizontalFov" type="range" min="40" max="110" step="1" @change="replan" />
          <b>{{ horizontalFov }}°</b>
        </label>
        <label class="param">
          <span>垂直视场</span>
          <input v-model.number="verticalFov" type="range" min="30" max="90" step="1" @change="replan" />
          <b>{{ verticalFov }}°</b>
        </label>
        <p class="hint">
          单张覆盖 {{ footprint.width.toFixed(0) }} × {{ footprint.length.toFixed(0) }} m
        </p>
      </section>

      <section class="block">
        <div class="section-title">重叠率</div>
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
      </section>

      <section class="block">
        <div class="section-title">扫描角度</div>
        <div class="chip-row">
          <button class="chip" :class="{ on: autoAngle }" @click="autoAngle = true; replan()">自动最优</button>
          <button class="chip" :class="{ on: !autoAngle }" @click="autoAngle = false; replan()">手动指定</button>
        </div>
        <label class="param">
          <span>指定角度</span>
          <input v-model.number="manualAngle" type="range" min="0" max="179" step="1" :disabled="autoAngle" @change="replan" />
          <b>{{ manualAngle }}°</b>
        </label>
        <p class="hint">自动模式会比较测区各边走向，选择综合代价最小的航带方向。</p>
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
          <input v-model.number="cameraRange" type="range" min="150" max="700" step="20" />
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
        <p class="hint">进近段按 3 m/s 爬升并平飞进入首航点，其余航段按巡航速度估算时长。</p>
      </section>
    </div>

    <AlgorithmDoc v-if="docOpen" @close="docOpen = false" />

    <div v-if="status || planning" class="pwp-status">
      {{ planning ? '正在生成航线…' : status }}
    </div>
  </div>
</template>

<style scoped>
.pwp-shell {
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
.pwp-summary,
.pwp-panel {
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
.pwp-summary {
  left: 12px;
}
.pwp-panel {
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
.dot.scan {
  background: #5fffe0;
}
.dot.transit {
  background: #7da9b8;
}
.dot.takeoff {
  background: #ffe066;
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
  flex: 0 0 52px;
  font-size: 10px;
  color: #9cc9d8;
  text-align: right;
}
.chip-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.button-row {
  display: flex;
  gap: 6px;
}
.chip,
.btn {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 8px;
  border: 1px solid rgba(91, 255, 226, 0.24);
  border-radius: 5px;
  background: rgba(13, 42, 58, 0.78);
  color: #b9dce7;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.chip {
  width: 100%;
  flex: none;
}
.chip.on,
.btn {
  background: #257f9e;
  color: #edfaff;
  border-color: transparent;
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
.chip:disabled,
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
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
.pwp-status {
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
