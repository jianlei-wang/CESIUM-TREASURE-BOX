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
import { calculateGsd, calculatePhotoFootprint, planCoverageRoute, type CoveragePlan } from '../../lib/drone-coverage/coverage'
import AlgorithmDoc from './AlgorithmDoc.vue'

const MODEL_URL = assetUrl('/models/flying_drone/drone_lite.glb')

const AOI: LonLat[] = [
  { lon: 116.3406, lat: 39.902 },
  { lon: 116.36, lat: 39.902 },
  { lon: 116.36, lat: 39.908 },
  { lon: 116.3694, lat: 39.908 },
  { lon: 116.3694, lat: 39.92 },
  { lon: 116.36, lat: 39.92 },
  { lon: 116.36, lat: 39.926 },
  { lon: 116.3406, lat: 39.926 }
]

const TAKEOFF: LonLat = { lon: 116.335, lat: 39.898 }
const ORIGIN = polygonCentroid(AOI.map((point) => ({ x: point.lon, y: point.lat })))
const PROJECTION = createProjection({ lon: ORIGIN.x, lat: ORIGIN.y })
const AOI_LOCAL = AOI.map(PROJECTION.toLocal)
const TAKEOFF_LOCAL = PROJECTION.toLocal(TAKEOFF)
const BLOCK_COLORS = ['#5fffe0', '#74d0ff', '#a0ffb0', '#ffd166', '#ff9ecb', '#c7a6ff']

const container = ref<HTMLElement | null>(null)
const status = ref('正在初始化三维场景…')
const planning = ref(false)
const docOpen = ref(false)

const sensorWidth = ref(13.2)
const sensorHeight = ref(8.8)
const imageWidth = ref(5472)
const focalLength = ref(8.8)
const height = ref(140)
const sideOverlap = ref(70)
const forwardOverlap = ref(80)
const direction = ref(30)
const maxBlocks = ref(3)
const routeSpeed = ref(7)

const plan = shallowRef<CoveragePlan | null>(null)
const playing = ref(false)
const follow = ref(true)
const progress = ref(0)
const playbackSpeed = ref(3)
const cameraRange = ref(360)

const footprint = computed(() => {
  try {
    return calculatePhotoFootprint(sensorWidth.value, sensorHeight.value, height.value, focalLength.value)
  } catch {
    return { width: 0, length: 0 }
  }
})

const gsd = computed(() => {
  try {
    return calculateGsd(sensorWidth.value, height.value, focalLength.value, imageWidth.value) * 100
  } catch {
    return 0
  }
})

const metrics = computed(() => {
  const value = plan.value
  if (!value) return null
  return {
    area: Math.abs(polygonArea(AOI_LOCAL)),
    gsd: gsd.value,
    photoWidth: value.photoWidth,
    photoLength: value.photoLength,
    lineSpacing: value.lineSpacing,
    pointSpacing: value.pointSpacing,
    blockCount: value.blocks.length,
    coverage: value.coverageRate,
    lineCount: value.lineCount,
    waypoints: value.waypointCount,
    total: value.totalDistance,
    scan: value.scanLength,
    transit: value.transitLength,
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

function polygonArea(polygon: Vec2[]): number {
  let area = 0
  for (let index = 0; index < polygon.length; index += 1) {
    const next = (index + 1) % polygon.length
    area += polygon[index].x * polygon[next].y - polygon[next].x * polygon[index].y
  }
  return area / 2
}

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

function renderPlan(value: CoveragePlan): void {
  if (!viewer || viewer.isDestroyed()) return
  const scene = viewer
  const altitude = height.value

  const ring = AOI_LOCAL.map((point) => toCartesian(point, 0))
  addEntity(
    scene.entities.add({
      polygon: {
        hierarchy: new PolygonHierarchy(ring),
        material: Color.fromCssColorString('#37d0ff').withAlpha(0.1)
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
      const color = BLOCK_COLORS[(segment.block ?? 0) % BLOCK_COLORS.length]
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
    destination: Cartesian3.fromDegrees(center.lon, center.lat, 4600),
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

function rebuildPlayback(): void {
  path = plan.value?.path ?? []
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
  const duration = Math.max(1, plan.value.durationSeconds)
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
  applyDrone((progress.value / 100) * totalPathLength, false)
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
    const sizes = calculatePhotoFootprint(sensorWidth.value, sensorHeight.value, height.value, focalLength.value)
    const result = planCoverageRoute({
      polygon: AOI_LOCAL,
      takeoff: TAKEOFF_LOCAL,
      direction: direction.value,
      sideOverlap: sideOverlap.value,
      forwardOverlap: forwardOverlap.value,
      photoWidth: sizes.width,
      photoLength: sizes.length,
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
  <div class="pcp-shell">
    <div ref="container" class="cesium-container"></div>

    <div class="pcp-summary">
      <header class="panel-head">
        <div class="panel-head-text">
          <div class="panel-title">多边形覆盖多次分块航线</div>
          <div class="panel-subtitle">GSD 推算 · 蛇形覆盖 · 多块补飞</div>
        </div>
        <button class="doc-button" @click="docOpen = true">算法文档</button>
      </header>

      <section v-if="metrics" class="metric-grid">
        <div class="metric"><span>测区面积</span><strong>{{ (metrics.area / 1000000).toFixed(3) }} km²</strong></div>
        <div class="metric"><span>地面分辨率</span><strong>{{ metrics.gsd.toFixed(2) }} cm/px</strong></div>
        <div class="metric"><span>单张覆盖</span><strong>{{ metrics.photoWidth.toFixed(0) }} × {{ metrics.photoLength.toFixed(0) }} m</strong></div>
        <div class="metric"><span>航带间距</span><strong>{{ metrics.lineSpacing.toFixed(1) }} m</strong></div>
        <div class="metric"><span>拍照间距</span><strong>{{ metrics.pointSpacing.toFixed(1) }} m</strong></div>
        <div class="metric"><span>分块数量</span><strong>{{ metrics.blockCount }}</strong></div>
        <div class="metric"><span>覆盖率</span><strong>{{ metrics.coverage.toFixed(1) }}%</strong></div>
        <div class="metric"><span>航线条数</span><strong>{{ metrics.lineCount }}</strong></div>
        <div class="metric"><span>航点数量</span><strong>{{ metrics.waypoints }}</strong></div>
        <div class="metric"><span>总航程</span><strong>{{ formatDistance(metrics.total) }}</strong></div>
        <div class="metric"><span>预计拍照</span><strong>{{ metrics.photos }} 张</strong></div>
        <div class="metric"><span>预计时长</span><strong>{{ formatDuration(metrics.duration) }}</strong></div>
      </section>
      <p v-else class="hint">等待规划结果…</p>

      <section class="block">
        <div class="section-title">图例</div>
        <div class="legend">
          <span class="legend-item"><i class="dot scan"></i>扫描航段（按分块着色）</span>
          <span class="legend-item"><i class="dot transit"></i>测区内转场连线</span>
          <span class="legend-item"><i class="dot takeoff"></i>起飞点与进近段</span>
        </div>
      </section>
    </div>

    <div class="pcp-panel">
      <section class="block">
        <div class="section-title">相机传感器</div>
        <label class="param">
          <span>传感器宽</span>
          <input v-model.number="sensorWidth" type="range" min="6" max="36" step="0.1" @change="replan" />
          <b>{{ sensorWidth.toFixed(1) }} mm</b>
        </label>
        <label class="param">
          <span>传感器高</span>
          <input v-model.number="sensorHeight" type="range" min="4" max="24" step="0.1" @change="replan" />
          <b>{{ sensorHeight.toFixed(1) }} mm</b>
        </label>
        <label class="param">
          <span>焦距</span>
          <input v-model.number="focalLength" type="range" min="4" max="35" step="0.1" @change="replan" />
          <b>{{ focalLength.toFixed(1) }} mm</b>
        </label>
        <label class="param">
          <span>图像宽度</span>
          <input v-model.number="imageWidth" type="range" min="2000" max="8000" step="100" @change="replan" />
          <b>{{ imageWidth }} px</b>
        </label>
        <p class="hint">单张覆盖 {{ footprint.width.toFixed(0) }} × {{ footprint.length.toFixed(0) }} m，GSD {{ gsd.toFixed(2) }} cm/px</p>
      </section>

      <section class="block">
        <div class="section-title">高度与重叠</div>
        <label class="param">
          <span>飞行高度</span>
          <input v-model.number="height" type="range" min="60" max="320" step="5" @change="replan" />
          <b>{{ height }} m</b>
        </label>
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
        <div class="section-title">航线方向与分块</div>
        <label class="param">
          <span>航线方向</span>
          <input v-model.number="direction" type="range" min="0" max="179" step="1" @change="replan" />
          <b>{{ direction }}°</b>
        </label>
        <label class="param">
          <span>最大分块</span>
          <input v-model.number="maxBlocks" type="range" min="1" max="5" step="1" @change="replan" />
          <b>{{ maxBlocks }} 块</b>
        </label>
        <p class="hint">覆盖率低于 98% 时，会在未覆盖区域按垂直方向补充规划，直到达到最大分块数。</p>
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
        <p class="hint">进近段按 3 m/s 进入首航点，其余航段按巡航速度估算时长。</p>
      </section>
    </div>

    <AlgorithmDoc v-if="docOpen" @close="docOpen = false" />

    <div v-if="status || planning" class="pcp-status">
      {{ planning ? '正在生成航线…' : status }}
    </div>
  </div>
</template>

<style scoped>
.pcp-shell {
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
.pcp-summary,
.pcp-panel {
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
.pcp-summary {
  left: 12px;
}
.pcp-panel {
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
  flex: 0 0 60px;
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
.pcp-status {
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
