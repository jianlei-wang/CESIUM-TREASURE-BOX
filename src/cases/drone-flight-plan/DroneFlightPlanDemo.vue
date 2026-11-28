<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClassificationType,
  Color,
  ConstantPositionProperty,
  ConstantProperty,
  type Entity,
  HeadingPitchRange,
  HeadingPitchRoll,
  HeightReference,
  LabelStyle,
  Math as CesiumMath,
  Matrix4,
  PolygonHierarchy,
  PolylineGlowMaterialProperty,
  Transforms,
  sampleTerrainMostDetailed,
  type Viewer
} from 'cesium'
import { assetUrl } from '../../lib/asset-url'
import { createMapScene, destroyScene, loadBingImagery, loadWorldTerrain, type SceneCallbacks } from '../../lib/cesium-scene'
import { buildFlightPlan, recomputePlanStats } from './lib/waypoints'
import { applyPlacemarks } from './lib/placemarks'
import { simplifyWaylines } from './lib/terrain-following'
import { buildGeoJson, buildKmzBlob, downloadBlob, downloadText } from './lib/wpml'
import { DEMO_AOI, DEMO_CENTER, DEMO_NO_FLY_ZONE, DEMO_TAKEOFF } from './lib/defaults'
import type { FlightPlan } from './lib/types'
import AlgorithmDoc from './AlgorithmDoc.vue'

const MODEL_URL = assetUrl('/models/flying_drone/drone_lite.glb')
const MAX_MARKERS = 700

const container = ref<HTMLElement | null>(null)
const statusMessage = ref('正在初始化三维场景…')
const planning = ref(false)
const playing = ref(false)
const follow = ref(true)
const progress = ref(0)
const speed = ref(4)
const cameraRange = ref(260)

const agl = ref(120)
const forwardOverlap = ref(75)
const sideOverlap = ref(70)
const rotationAngle = ref(0)
const imageInterval = ref(2)
const useGsd = ref(false)
const gsd = ref(4)
const mode = ref<'waylines' | 'waypoints'>('waylines')
const terrainEnabled = ref(true)
const terrainFollowing = ref(true)
const simplifyThreshold = ref(5)
const takeoffEnabled = ref(true)
const noFlyEnabled = ref(true)
const docOpen = ref(false)

const currentPlan = shallowRef<FlightPlan | null>(null)

const effectiveMode = computed<'waylines' | 'waypoints'>(() => (terrainFollowing.value ? 'waypoints' : mode.value))
const parameters = computed(() => currentPlan.value?.parameters)
const waypointCount = computed(() => currentPlan.value?.waypoints.length ?? 0)
const photoCount = computed(() => currentPlan.value?.waypoints.filter((waypoint) => waypoint.takePhoto).length ?? 0)
const distanceText = computed(() => {
  const distance = currentPlan.value?.distanceMeters ?? 0
  return distance >= 1000 ? `${(distance / 1000).toFixed(2)} km` : `${distance.toFixed(0)} m`
})
const durationText = computed(() => {
  const seconds = currentPlan.value?.durationSeconds ?? 0
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds % 60)
  return minutes > 0 ? `${minutes} 分 ${rest} 秒` : `${rest} 秒`
})

let viewer: Viewer | undefined
const staticEntities: Entity[] = []
let droneEntity: Entity | undefined

let route: Array<{ lon: number; lat: number; alt: number }> = []
let cumulative: number[] = []
let groundSpeed = 1
let duration = 0
let elapsed = 0
let lastFrame = 0

function clearStatic(): void {
  if (!viewer || viewer.isDestroyed()) {
    staticEntities.length = 0
    return
  }
  for (const entity of staticEntities) viewer.entities.remove(entity)
  staticEntities.length = 0
  droneEntity = undefined
}

function addStatic(entity: Entity): Entity {
  staticEntities.push(entity)
  return entity
}

function renderPlan(plan: FlightPlan): void {
  if (!viewer || viewer.isDestroyed()) return
  const activeViewer = viewer

  const aoiPositions = plan.aoi.map(([lon, lat]) => Cartesian3.fromDegrees(lon, lat))
  addStatic(
    viewer.entities.add({
      polygon: {
        hierarchy: new PolygonHierarchy(aoiPositions),
        material: Color.fromCssColorString('#2fa8ff').withAlpha(0.12),
        classificationType: ClassificationType.TERRAIN
      }
    })
  )
  addStatic(
    viewer.entities.add({
      polyline: {
        positions: aoiPositions,
        width: 2.5,
        clampToGround: true,
        material: Color.fromCssColorString('#8fe3ff').withAlpha(0.95)
      }
    })
  )

  for (const zone of plan.noFlyZones) {
    const zonePositions = zone.map(([lon, lat]) => Cartesian3.fromDegrees(lon, lat))
    addStatic(
      viewer.entities.add({
        polygon: {
          hierarchy: new PolygonHierarchy(zonePositions),
          material: Color.fromCssColorString('#ff4d5e').withAlpha(0.18),
          classificationType: ClassificationType.TERRAIN
        }
      })
    )
    addStatic(
      viewer.entities.add({
        polyline: {
          positions: zonePositions,
          width: 2,
          clampToGround: true,
          material: Color.fromCssColorString('#ff7b86').withAlpha(0.95)
        }
      })
    )
  }

  const renderPositions = plan.waypoints.map((waypoint) =>
    Cartesian3.fromDegrees(waypoint.lon, waypoint.lat, (waypoint.terrainHeight ?? 0) + plan.parameters.altitudeAboveGroundLevel)
  )

  if (renderPositions.length >= 2) {
    addStatic(
      viewer.entities.add({
        polyline: {
          positions: renderPositions,
          width: 3,
          material: new PolylineGlowMaterialProperty({
            color: Color.fromCssColorString('#5fffe0'),
            glowPower: 0.22,
            taperPower: 0.6
          })
        }
      })
    )
  }

  const step = Math.max(1, Math.ceil(plan.waypoints.length / MAX_MARKERS))
  plan.waypoints.forEach((waypoint, index) => {
    if (index % step !== 0) return
    const isTakeoff = index === 0 && plan.takeoff !== undefined
    addStatic(
      activeViewer.entities.add({
        position: Cartesian3.fromDegrees(
          waypoint.lon,
          waypoint.lat,
          (waypoint.terrainHeight ?? 0) + plan.parameters.altitudeAboveGroundLevel
        ),
        point: {
          pixelSize: isTakeoff ? 9 : waypoint.takePhoto ? 5 : 4,
          color: isTakeoff
            ? Color.fromCssColorString('#ffe066')
            : waypoint.takePhoto
              ? Color.fromCssColorString('#5fffe0')
              : Color.fromCssColorString('#9fb6c4'),
          outlineColor: Color.fromCssColorString('#062031'),
          outlineWidth: 1.5,
          heightReference: HeightReference.NONE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      })
    )
  })

  if (plan.takeoff) {
    addStatic(
      viewer.entities.add({
        position: Cartesian3.fromDegrees(plan.takeoff[0], plan.takeoff[1], (plan.waypoints[0]?.terrainHeight ?? 0) + 2),
        label: {
          text: '起飞点',
          font: '600 12px "Microsoft YaHei", sans-serif',
          fillColor: Color.fromCssColorString('#ffe066'),
          outlineColor: Color.fromCssColorString('#062031'),
          outlineWidth: 3,
          style: LabelStyle.FILL_AND_OUTLINE,
          pixelOffset: new Cartesian2(0, -20),
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      })
    )
  }

  if (renderPositions.length > 0) {
    droneEntity = addStatic(
      viewer.entities.add({
        position: new ConstantPositionProperty(renderPositions[0]),
        orientation: Transforms.headingPitchRollQuaternion(renderPositions[0], new HeadingPitchRoll(0, 0, 0)),
        model: {
          uri: MODEL_URL,
          minimumPixelSize: 46,
          maximumScale: 320,
          scale: 10
        }
      })
    )
  }

  route = plan.waypoints.map((waypoint) => ({
    lon: waypoint.lon,
    lat: waypoint.lat,
    alt: (waypoint.terrainHeight ?? 0) + plan.parameters.altitudeAboveGroundLevel
  }))
  cumulative = [0]
  for (let i = 1; i < route.length; i += 1) {
    const a = route[i - 1]
    const b = route[i]
    const dx = (b.lon - a.lon) * 111320 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180))
    const dy = (b.lat - a.lat) * 111320
    cumulative.push(cumulative[i - 1] + Math.hypot(dx, dy))
  }
  groundSpeed = plan.parameters.groundSpeed > 0 ? plan.parameters.groundSpeed : 1
  duration = route.length > 1 ? plan.durationSeconds : 0
  elapsed = 0
  progress.value = 0
}

function sampleAt(distance: number): { position: Cartesian3; heading: number } | null {
  if (route.length === 0) return null
  if (route.length === 1 || distance <= 0) {
    const single = route[0]
    return { position: Cartesian3.fromDegrees(single.lon, single.lat, single.alt), heading: 0 }
  }
  const total = cumulative[cumulative.length - 1]
  const clamped = Math.max(0, Math.min(total, distance))
  let index = 0
  while (index < cumulative.length - 2 && cumulative[index + 1] < clamped) index += 1
  const start = cumulative[index]
  const end = cumulative[index + 1]
  const t = end > start ? (clamped - start) / (end - start) : 0
  const a = route[index]
  const b = route[index + 1] ?? a
  const lon = a.lon + (b.lon - a.lon) * t
  const lat = a.lat + (b.lat - a.lat) * t
  const alt = a.alt + (b.alt - a.alt) * t
  const dLon = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180))
  const dLat = b.lat - a.lat
  return { position: Cartesian3.fromDegrees(lon, lat, alt), heading: Math.atan2(dLon, dLat) }
}

function followCamera(position: Cartesian3, heading: number): void {
  if (!viewer || viewer.isDestroyed()) return
  viewer.camera.lookAt(position, new HeadingPitchRange(heading, CesiumMath.toRadians(-32), cameraRange.value))
}

function applyDrone(distance: number, updateCamera: boolean): void {
  const sample = sampleAt(distance)
  if (!sample || !droneEntity) return
  droneEntity.position = new ConstantPositionProperty(sample.position)
  droneEntity.orientation = new ConstantProperty(
    Transforms.headingPitchRollQuaternion(sample.position, new HeadingPitchRoll(sample.heading, 0, 0))
  )
  if (updateCamera && follow.value) followCamera(sample.position, sample.heading)
}

function onFrame(): void {
  if (!viewer || viewer.isDestroyed()) {
    lastFrame = 0
    return
  }
  if (!playing.value) {
    lastFrame = 0
    return
  }
  if (duration <= 0) {
    playing.value = false
    return
  }
  const now = performance.now()
  if (!lastFrame) lastFrame = now
  const delta = Math.min(0.25, (now - lastFrame) / 1000)
  lastFrame = now
  elapsed = Math.min(duration, elapsed + delta * speed.value)
  progress.value = (elapsed / duration) * 100
  applyDrone(elapsed * groundSpeed, true)
  if (elapsed >= duration) {
    playing.value = false
    lastFrame = 0
  }
}

function startPlayback(): void {
  if (!viewer || viewer.isDestroyed() || route.length === 0) return
  if (elapsed >= duration) elapsed = 0
  lastFrame = 0
  playing.value = true
  if (follow.value) {
    const sample = sampleAt(elapsed * groundSpeed)
    if (sample) followCamera(sample.position, sample.heading)
  }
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
  if (!viewer || viewer.isDestroyed()) return
  viewer.camera.lookAtTransform(Matrix4.IDENTITY)
  applyDrone(0, false)
  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(DEMO_CENTER[0], DEMO_CENTER[1], 3800),
    orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 },
    duration: 1.0
  })
}

function onSeek(): void {
  if (!viewer || viewer.isDestroyed() || duration <= 0) return
  playing.value = false
  lastFrame = 0
  elapsed = (progress.value / 100) * duration
  applyDrone(elapsed * groundSpeed, false)
}

function toggleFollow(): void {
  if (!viewer || viewer.isDestroyed()) return
  if (!follow.value) {
    viewer.camera.lookAtTransform(Matrix4.IDENTITY)
  } else {
    applyDrone(elapsed * groundSpeed, true)
  }
}

async function attachTerrain(plan: FlightPlan): Promise<FlightPlan> {
  if (!viewer || viewer.isDestroyed()) return plan
  const provider = viewer.terrainProvider
  const cartographics = plan.waypoints.map((waypoint) => Cartographic.fromDegrees(waypoint.lon, waypoint.lat))
  const batchSize = 512
  for (let start = 0; start < cartographics.length; start += batchSize) {
    await sampleTerrainMostDetailed(provider, cartographics.slice(start, start + batchSize))
  }
  const waypoints = plan.waypoints.map((waypoint, index) => {
    const height = cartographics[index]?.height
    return { ...waypoint, terrainHeight: typeof height === 'number' && Number.isFinite(height) ? height : 0 }
  })
  return { ...plan, waypoints }
}

let replanSeq = 0

async function replan(): Promise<void> {
  if (!viewer || viewer.isDestroyed()) return
  const seq = ++replanSeq
  planning.value = true
  playing.value = false
  lastFrame = 0
  statusMessage.value = '正在生成航线…'
  await nextTick()
  try {
    let plan = buildFlightPlan({
      aoi: DEMO_AOI,
      noFlyZones: noFlyEnabled.value ? [DEMO_NO_FLY_ZONE] : [],
      takeoff: takeoffEnabled.value ? DEMO_TAKEOFF : undefined,
      agl: agl.value,
      gsd: useGsd.value ? gsd.value : undefined,
      forwardOverlap: forwardOverlap.value,
      sideOverlap: sideOverlap.value,
      imageInterval: imageInterval.value,
      rotationAngle: rotationAngle.value,
      mode: effectiveMode.value
    })

    if (terrainEnabled.value) {
      plan = await attachTerrain(plan)
      if (seq !== replanSeq) return
    }
    plan = applyPlacemarks(plan)

    if (terrainFollowing.value) {
      plan = recomputePlanStats({ ...plan, waypoints: simplifyWaylines(plan.waypoints, simplifyThreshold.value) })
    }

    clearStatic()
    currentPlan.value = plan
    renderPlan(plan)
    resetPlayback()
    statusMessage.value = plan.waypoints.length > 1 ? '' : '当前参数未生成有效航点，请调整测区或重叠度'
  } catch (error) {
    if (seq === replanSeq) statusMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (seq === replanSeq) planning.value = false
  }
}

async function exportKmz(): Promise<void> {
  const plan = currentPlan.value
  if (!plan || plan.waypoints.length === 0) return
  try {
    const blob = await buildKmzBlob(plan)
    downloadBlob(blob, `drone-flight-plan-${Date.now()}.kmz`)
  } catch (error) {
    statusMessage.value = error instanceof Error ? error.message : String(error)
  }
}

function exportGeoJson(): void {
  const plan = currentPlan.value
  if (!plan || plan.waypoints.length === 0) return
  downloadText(buildGeoJson(plan), `drone-flight-plan-${Date.now()}.geojson`)
}

const modeLabel = computed(() => (effectiveMode.value === 'waypoints' ? '逐点拍照' : '航线折线'))
const qualityGrade = computed(() => {
  const value = parameters.value
  if (!value) return '—'
  const gsdCm = value.gsd
  if (gsdCm <= 2.5) return '优于 1:500'
  if (gsdCm <= 5) return '1:1000'
  if (gsdCm <= 10) return '1:2000'
  return '1:5000 及更低'
})

onMounted(async () => {
  if (!container.value) return
  const callbacks: SceneCallbacks = {
    onStatus: (message) => {
      statusMessage.value = message
    },
    onBasemapReady: () => {
      statusMessage.value = ''
    }
  }
  try {
    const scene = createMapScene(container.value, callbacks)
    viewer = scene
    loadBingImagery(scene, callbacks)
    scene.camera.setView({
      destination: Cartesian3.fromDegrees(DEMO_CENTER[0], DEMO_CENTER[1], 3800),
      orientation: { heading: 0, pitch: CesiumMath.toRadians(-90), roll: 0 }
    })
    if (terrainEnabled.value) {
      try {
        await loadWorldTerrain(scene)
      } catch {
        terrainEnabled.value = false
      }
    }
    if (viewer !== scene || scene.isDestroyed()) return
    await replan()
    if (viewer === scene && !scene.isDestroyed()) scene.scene.preRender.addEventListener(onFrame)
  } catch (error) {
    statusMessage.value = error instanceof Error ? error.message : String(error)
  }
})

onBeforeUnmount(() => {
  replanSeq += 1
  if (viewer && !viewer.isDestroyed()) {
    viewer.scene.preRender.removeEventListener(onFrame)
    viewer.camera.lookAtTransform(Matrix4.IDENTITY)
    clearStatic()
  }
  destroyScene(viewer)
  viewer = undefined
})
</script>

<template>
  <div class="dfp-shell">
    <div ref="container" class="cesium-container"></div>

    <div class="dfp-summary">
      <header class="panel-head">
        <div class="panel-head-text">
          <div class="panel-title">无人机航测航线规划</div>
          <div class="panel-subtitle">DJI WPML 1.0.2 · 地形跟随 · 重叠度航测</div>
        </div>
        <button class="doc-button" @click="docOpen = true">算法文档</button>
      </header>

      <section class="metric-grid">
        <div class="metric"><span>相对地面高度</span><strong>{{ parameters ? parameters.altitudeAboveGroundLevel.toFixed(1) : '—' }} m</strong></div>
        <div class="metric"><span>地面分辨率 GSD</span><strong>{{ parameters ? parameters.gsd.toFixed(2) : '—' }} cm/px</strong></div>
        <div class="metric"><span>航向覆盖高度</span><strong>{{ parameters ? parameters.forwardPhotoHeight.toFixed(0) : '—' }} m</strong></div>
        <div class="metric"><span>旁向覆盖宽度</span><strong>{{ parameters ? parameters.sidePhotoWidth.toFixed(0) : '—' }} m</strong></div>
        <div class="metric"><span>航向间距</span><strong>{{ parameters ? parameters.forwardSpacing.toFixed(1) : '—' }} m</strong></div>
        <div class="metric"><span>旁向间距</span><strong>{{ parameters ? parameters.sideSpacing.toFixed(1) : '—' }} m</strong></div>
        <div class="metric"><span>飞行地速</span><strong>{{ parameters ? parameters.groundSpeed.toFixed(2) : '—' }} m/s</strong></div>
        <div class="metric"><span>航点 / 拍照动作</span><strong>{{ waypointCount }} / {{ photoCount }}</strong></div>
        <div class="metric"><span>航程</span><strong>{{ distanceText }}</strong></div>
        <div class="metric"><span>预计时长</span><strong>{{ durationText }}</strong></div>
        <div class="metric wide"><span>成图比例参考</span><strong>{{ qualityGrade }} · {{ modeLabel }}</strong></div>
      </section>

      <section class="block">
        <div class="section-title">导出</div>
        <div class="button-row">
          <button class="btn" :disabled="planning || waypointCount === 0" @click="exportKmz">导出 KMZ</button>
          <button class="btn ghost" :disabled="planning || waypointCount === 0" @click="exportGeoJson">导出 GeoJSON</button>
        </div>
        <p class="hint">
          GSD = AGL / 29.7；地速上限 12 m/s（超限取 11.5 m/s）；<br />
          航线遵循 DJI WPML 1.0.2，executeHeight 相对起飞点。<br />
          点击左上方「算法文档」查看完整公式推导、实现步骤与调参说明。
        </p>
      </section>
    </div>

    <div class="dfp-panel">
      <section class="block">
        <div class="section-title">航线参数</div>
        <label class="param">
          <span>相对高度</span>
          <input v-model.number="agl" type="range" min="40" max="300" step="5" :disabled="useGsd" @change="replan" />
          <b>{{ agl }} m</b>
        </label>
        <label class="param">
          <span>航向重叠</span>
          <input v-model.number="forwardOverlap" type="range" min="50" max="90" step="1" @change="replan" />
          <b>{{ forwardOverlap }}%</b>
        </label>
        <label class="param">
          <span>旁向重叠</span>
          <input v-model.number="sideOverlap" type="range" min="50" max="90" step="1" @change="replan" />
          <b>{{ sideOverlap }}%</b>
        </label>
        <label class="param">
          <span>航线旋转</span>
          <input v-model.number="rotationAngle" type="range" min="0" max="180" step="1" @change="replan" />
          <b>{{ rotationAngle }}°</b>
        </label>
        <label class="param">
          <span>拍照间隔</span>
          <input v-model.number="imageInterval" type="range" min="1" max="5" step="1" @change="replan" />
          <b>{{ imageInterval }} s</b>
        </label>
        <label class="param">
          <span>按 GSD</span>
          <input v-model="useGsd" type="checkbox" class="check" @change="replan" />
          <input v-model.number="gsd" type="range" min="1" max="15" step="0.5" :disabled="!useGsd" @change="replan" />
          <b>{{ gsd.toFixed(1) }} cm</b>
        </label>
        <div class="chip-row">
          <button class="chip" :class="{ on: mode === 'waylines' }" :disabled="terrainFollowing" @click="mode = 'waylines'; replan()">航线折线</button>
          <button class="chip" :class="{ on: mode === 'waypoints' }" :disabled="terrainFollowing" @click="mode = 'waypoints'; replan()">逐点拍照</button>
          <button class="chip" :class="{ on: takeoffEnabled }" @click="takeoffEnabled = !takeoffEnabled; replan()">起飞点</button>
          <button class="chip" :class="{ on: noFlyEnabled }" @click="noFlyEnabled = !noFlyEnabled; replan()">禁飞区</button>
        </div>
      </section>

      <section class="block">
        <div class="section-title">地形跟随</div>
        <label class="param">
          <span>启用地形</span>
          <input v-model="terrainEnabled" type="checkbox" class="check" @change="replan" />
          <b>{{ terrainEnabled ? '世界地形' : '椭球面' }}</b>
        </label>
        <label class="param">
          <span>跟随简化</span>
          <input v-model="terrainFollowing" type="checkbox" class="check" @change="replan" />
          <b>{{ terrainFollowing ? '开' : '关' }}</b>
        </label>
        <label class="param">
          <span>高度容差</span>
          <input v-model.number="simplifyThreshold" type="range" min="1" max="20" step="0.5" :disabled="!terrainFollowing" @change="replan" />
          <b>{{ simplifyThreshold.toFixed(1) }} m</b>
        </label>
        <p class="hint">开启后按地形采样高程计算相对起飞点的执行高度，并在 AGL 偏差不超过容差的前提下压缩航点。</p>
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
          <input v-model.number="progress" type="range" min="0" max="100" step="0.5" @input="onSeek" />
          <b>{{ progress.toFixed(0) }}%</b>
        </label>
        <label class="param">
          <span>倍速</span>
          <input v-model.number="speed" type="range" min="1" max="20" step="1" />
          <b>{{ speed }}x</b>
        </label>
        <label class="param">
          <span>跟随距离</span>
          <input v-model.number="cameraRange" type="range" min="120" max="600" step="20" />
          <b>{{ cameraRange }} m</b>
        </label>
        <button class="btn ghost full" :class="{ on: follow }" @click="follow = !follow; toggleFollow()">
          {{ follow ? '跟随视角：开' : '跟随视角：关' }}
        </button>
      </section>
    </div>

    <AlgorithmDoc v-if="docOpen" @close="docOpen = false" />

    <div v-if="statusMessage || planning" class="dfp-status">
      {{ planning ? '正在生成航线…' : statusMessage }}
    </div>
  </div>
</template>

<style scoped>
.dfp-shell {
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
.dfp-summary,
.dfp-panel {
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
.dfp-summary {
  left: 12px;
}
.dfp-panel {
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
.metric.wide {
  grid-column: span 2;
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
.check {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  accent-color: #5fffe0;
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
.dfp-status {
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
