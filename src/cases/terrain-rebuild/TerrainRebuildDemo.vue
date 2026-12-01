<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import {
  Cartesian2,
  Cartesian3,
  Cartographic,
  ClippingPolygon,
  ClippingPolygonCollection,
  KeyboardEventModifier,
  Math as CesiumMath,
  sampleTerrainMostDetailed,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type TerrainProvider,
  type Viewer
} from 'cesium'
import * as THREE from 'three'
import {
  createMapScene,
  destroyScene,
  loadBingImagery,
  loadWorldTerrain,
  type SceneCallbacks
} from '../../lib/cesium-scene'
import { GeoThreeStage } from '../cesium-three-lib/stage'
import { TerrainMeshView, type TerrainViewAnchor } from './lib/TerrainMeshView'
import { buildImageryDrape, type ImageryDrape } from './lib/terrainDrape'
import {
  applyBrush,
  benchHeight,
  brushCenterHeight,
  buildRectanglePolygon,
  buildTerrainGrid,
  decodeFloat32,
  deformTerrain,
  encodeFloat32,
  gridLngLat,
  innerHeightRange,
  metersPerDegLng,
  terrainStats,
  type TerrainBrushMode,
  type TerrainBounds,
  type TerrainGrid,
  type TerrainLngLat
} from './lib/terrainCore'

const CENTER: TerrainLngLat = { lng: 117.1, lat: 36.25 }
const METERS_PER_DEG_LAT = 111319.49079327358

const container = ref<HTMLElement | null>(null)
const status = ref('正在加载 Bing 影像…')
const ready = ref(false)
const working = ref(false)
const cameraMode = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const params = reactive({
  size: 1800,
  segments: 80,
  mode: 'lower' as TerrainBrushMode,
  radius: 110,
  step: 4,
  depth: 40,
  waterOn: false,
  waterRatio: 0.35,
  contour: true
})

const stats = reactive({
  area: 0,
  cut: 0,
  fill: 0,
  min: 0,
  max: 0,
  vertices: 0
})

const modeOptions: Array<{ value: TerrainBrushMode; label: string }> = [
  { value: 'lower', label: '下沉' },
  { value: 'raise', label: '抬升' },
  { value: 'level', label: '整平' },
  { value: 'smooth', label: '平滑' }
]

let viewer: Viewer | null = null
let stage: GeoThreeStage | null = null
let meshView: TerrainMeshView | null = null
let grid: TerrainGrid | null = null
let polygon: TerrainLngLat[] = []
let anchor: TerrainViewAnchor = { lon: CENTER.lng, lat: CENTER.lat, height: 0 }
let terrainProvider: TerrainProvider | null = null
let handler: ScreenSpaceEventHandler | null = null
let disposed = false
let drape: ImageryDrape | null = null
let drapeToken = 0
let drapeKey = ''

let painting = false
let strokeTarget: number | null = null
let strokeBase: Float32Array | null = null
let sprayTimer = 0
let sprayLng = 0
let sprayLat = 0
let lastMoveAt = 0
let lastPaint = { lng: 0, lat: 0 }
let lastContourAt = 0
let prevRotate: unknown
let prevTilt: unknown

const undoStack: Float32Array[] = []
const raycaster = new THREE.Raycaster()

function formatVolume(value: number): string {
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿 m³`
  if (value >= 1e4) return `${(value / 1e4).toFixed(1)} 万 m³`
  return `${Math.round(value)} m³`
}

function refreshStats(): void {
  if (!grid) return
  const result = terrainStats(grid, polygon)
  stats.area = result.area
  stats.cut = result.cutVolume
  stats.fill = result.fillVolume
  stats.min = result.minHeight
  stats.max = result.maxHeight
  stats.vertices = result.vertexCount
}

function computeWaterLevel(): number | null {
  if (!grid || !params.waterOn) return null
  const current = innerHeightRange(grid, grid.current)
  const bench = innerHeightRange(grid, grid.base).average
  const floor = current.min
  const top = Math.max(floor + 0.5, bench)
  return floor + (top - floor) * params.waterRatio
}

function syncWater(): void {
  meshView?.setWaterLevel(computeWaterLevel())
}

function afterEdit(refreshTopology = true): void {
  if (!meshView || !grid) return
  meshView.updateSurface()
  if (refreshTopology) {
    meshView.refreshWater()
    meshView.refreshContours()
  }
  refreshStats()
}

function pushHistory(): void {
  if (!grid) return
  undoStack.push(new Float32Array(grid.current))
  if (undoStack.length > 24) undoStack.shift()
}

async function sampleHeights(target: TerrainGrid): Promise<void> {
  const cartos: Cartographic[] = []
  for (let i = 0; i < target.vertexCount; i++) {
    const ll = gridLngLat(target, i)
    cartos.push(Cartographic.fromDegrees(ll.lng, ll.lat))
  }
  let sampled: Cartographic[] | null = null
  if (terrainProvider) {
    try {
      sampled = await sampleTerrainMostDetailed(terrainProvider, cartos)
    } catch {
      sampled = null
    }
  }
  for (let i = 0; i < target.vertexCount; i++) {
    const h = sampled?.[i]?.height
    const value = typeof h === 'number' && Number.isFinite(h) ? h : 0
    target.base[i] = value
    target.current[i] = value
  }
}

function boundsPolygon(bounds: TerrainBounds): TerrainLngLat[] {
  return [
    { lng: bounds.minLng, lat: bounds.minLat },
    { lng: bounds.maxLng, lat: bounds.minLat },
    { lng: bounds.maxLng, lat: bounds.maxLat },
    { lng: bounds.minLng, lat: bounds.maxLat }
  ]
}

function applyClip(bounds: TerrainBounds): void {
  if (!viewer || viewer.isDestroyed()) return
  const positions = boundsPolygon(bounds).map((p) => Cartesian3.fromDegrees(p.lng, p.lat))
  const globe = viewer.scene.globe as unknown as { clippingPolygons?: ClippingPolygonCollection }
  globe.clippingPolygons = new ClippingPolygonCollection({
    polygons: [new ClippingPolygon({ positions })]
  })
}

function clearClip(): void {
  if (!viewer || viewer.isDestroyed()) return
  const globe = viewer.scene.globe as unknown as { clippingPolygons?: ClippingPolygonCollection }
  globe.clippingPolygons = undefined
}

function setCamera(): void {
  if (!stage) return
  stage.setView({ range: params.size * 1.7, pitch: -46, heading: 24, targetY: 0 })
}

async function refreshDrape(target: TerrainGrid): Promise<void> {
  if (!viewer || viewer.isDestroyed()) return
  const token = ++drapeToken
  const key = [target.bounds.minLng, target.bounds.minLat, target.bounds.maxLng, target.bounds.maxLat]
    .map((value) => value.toFixed(6))
    .join(',')
  if (drapeKey && drapeKey !== key) {
    meshView?.setSurfaceTexture(null)
    drapeKey = ''
  }
  try {
    const result = await buildImageryDrape(viewer, target.bounds, {
      maxSize: 2048,
      maxTiles: 36,
      metersPerPixel: 1.2
    })
    if (token !== drapeToken || disposed || !meshView) {
      result?.dispose()
      return
    }
    const previous = drape
    drape = result
    drapeKey = result ? key : ''
    meshView.setSurfaceTexture(result?.texture ?? null)
    previous?.dispose()
  } catch {
    /* 影像贴图失败时保持顶点色高程配色 */
  }
}

async function rebuildRegion(resample = true, restored?: { base: Float32Array; current: Float32Array }): Promise<void> {
  if (!viewer || !stage || !meshView || working.value) return
  working.value = true
  ready.value = false
  status.value = '正在采样真实地形…'
  try {
    const region = buildRectanglePolygon(CENTER, params.size)
    const next = buildTerrainGrid(region, { segments: params.segments })
    if (resample) {
      await sampleHeights(next)
    } else if (restored) {
      next.base.set(restored.base)
      next.current.set(restored.current)
    }
    if (disposed || !viewer || viewer.isDestroyed() || !stage || !meshView) return

    polygon = region
    grid = next
    undoStack.length = 0

    const centerIndex = Math.floor(next.vertexCount / 2)
    anchor = { lon: CENTER.lng, lat: CENTER.lat, height: next.base[centerIndex] || 0 }
    meshView.setAnchor(anchor)
    stage.setAnchor(anchor)
    meshView.build(next, region)
    meshView.setContourVisible(params.contour)
    syncWater()
    applyClip(next.innerBounds)
    refreshStats()
    setCamera()
    void refreshDrape(next)
    status.value = ''
    ready.value = true
  } catch (error) {
    status.value = error instanceof Error ? error.message : String(error)
  } finally {
    working.value = false
  }
}

function pickLngLat(x: number, y: number): TerrainLngLat | null {
  if (!viewer || !meshView) return null
  const width = viewer.canvas.clientWidth || 1
  const height = viewer.canvas.clientHeight || 1
  if (stage) {
    const ndc = new THREE.Vector2((x / width) * 2 - 1, -(y / height) * 2 + 1)
    raycaster.setFromCamera(ndc, stage.camera)
    const mesh = meshView.getSurfaceMesh()
    if (mesh) {
      const hits = raycaster.intersectObject(mesh, false)
      if (hits.length) return meshView.toLngLat(hits[0].point)
    }
  }
  const ray = viewer.camera.getPickRay(new Cartesian2(x, y))
  if (!ray) return null
  const picked = viewer.scene.globe.pick(ray, viewer.scene)
  if (!picked) return null
  const carto = Cartographic.fromCartesian(picked)
  if (!carto) return null
  return { lng: CesiumMath.toDegrees(carto.longitude), lat: CesiumMath.toDegrees(carto.latitude) }
}

function applyAt(lng: number, lat: number): void {
  if (!grid || !meshView) return
  const impact = applyBrush(grid, {
    mode: params.mode,
    lng,
    lat,
    radius: params.radius,
    maxDelta: params.step,
    targetHeight: strokeTarget,
    strokeBase
  })
  if (!impact || !impact.changed) return
  meshView.updateSurface()
  refreshStats()
  const now = performance.now()
  if (now - lastContourAt > 140) {
    lastContourAt = now
    meshView.refreshContours()
  }
}

function startSpray(): void {
  if (sprayTimer) return
  sprayTimer = window.setInterval(() => {
    if (!painting || !grid) return
    const now = performance.now()
    if (now - lastMoveAt < 130) return
    if ((params.mode === 'lower' || params.mode === 'raise') && strokeTarget !== null) {
      strokeTarget += params.mode === 'lower' ? -params.step : params.step
    }
    applyAt(sprayLng, sprayLat)
  }, 90)
}

function stopSpray(): void {
  if (sprayTimer) {
    window.clearInterval(sprayTimer)
    sprayTimer = 0
  }
}

function beginStroke(hit: TerrainLngLat): void {
  if (!grid) return
  pushHistory()
  painting = true
  strokeBase = new Float32Array(grid.current)
  const centerH = brushCenterHeight(grid, hit.lng, hit.lat)
  if (params.mode === 'lower') strokeTarget = benchHeight(centerH - params.step, params.step, -1)
  else if (params.mode === 'raise') strokeTarget = benchHeight(centerH + params.step, params.step, 1)
  else if (params.mode === 'level') strokeTarget = centerH
  else strokeTarget = null
  sprayLng = hit.lng
  sprayLat = hit.lat
  lastMoveAt = performance.now()
  lastPaint = { lng: hit.lng, lat: hit.lat }
  applyAt(hit.lng, hit.lat)
  startSpray()
}

function endStroke(): void {
  if (!painting) return
  painting = false
  stopSpray()
  strokeTarget = null
  strokeBase = null
  meshView?.refreshWater()
  meshView?.refreshContours()
  refreshStats()
}

function moveDistance(a: TerrainLngLat, b: TerrainLngLat): number {
  const dx = (b.lng - a.lng) * metersPerDegLng(b.lat)
  const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

function onMouseDown(event: { position: Cartesian2 }): void {
  if (!ready.value || cameraMode.value) return
  const hit = pickLngLat(event.position.x, event.position.y)
  if (!hit) return
  beginStroke(hit)
}

function onMouseMove(event: { endPosition: Cartesian2 }): void {
  if (!ready.value) return
  if (cameraMode.value) {
    meshView?.hideCursor()
    return
  }
  const hit = pickLngLat(event.endPosition.x, event.endPosition.y)
  if (hit) {
    meshView?.updateCursor(hit.lng, hit.lat, params.radius)
  } else {
    meshView?.hideCursor()
  }
  if (!painting || !hit) return
  lastMoveAt = performance.now()
  sprayLng = hit.lng
  sprayLat = hit.lat
  if (moveDistance(lastPaint, hit) >= Math.max(4, params.radius * 0.2)) {
    lastPaint = { lng: hit.lng, lat: hit.lat }
    applyAt(hit.lng, hit.lat)
  }
}

function applyOneShot(): void {
  if (!grid || !ready.value) return
  pushHistory()
  grid.current = deformTerrain(grid, { mode: 'sink', depth: params.depth, stepHeight: params.step })
  afterEdit()
}

function resetSurface(): void {
  if (!grid) return
  pushHistory()
  grid.current.set(grid.base)
  afterEdit()
}

function undo(): void {
  if (!grid || !undoStack.length) return
  const previous = undoStack.pop()
  if (!previous) return
  grid.current = previous
  afterEdit()
}

function setMode(mode: TerrainBrushMode): void {
  params.mode = mode
}

function onContourToggle(): void {
  meshView?.setContourVisible(params.contour)
  if (params.contour) meshView?.refreshContours()
}

function onWaterToggle(): void {
  syncWater()
}

function onWaterRatio(): void {
  syncWater()
}

function onRadius(): void {
  meshView?.updateCursor(sprayLng, sprayLat, params.radius)
}

function exportData(): void {
  if (!grid) return
  const payload = {
    kind: 'terrain-rebuild',
    version: 1,
    center: CENTER,
    size: params.size,
    segments: grid.segments,
    polygon,
    base: encodeFloat32(grid.base),
    current: encodeFloat32(grid.current),
    waterLevel: meshView?.getWaterLevel() ?? null
  }
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'terrain-rebuild.json'
  link.click()
  URL.revokeObjectURL(url)
}

function triggerImport(): void {
  fileInput.value?.click()
}

async function onImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const payload = JSON.parse(await file.text()) as {
      kind?: string
      size?: number
      segments?: number
      base?: string
      current?: string
      waterLevel?: number | null
    }
    if (payload.kind !== 'terrain-rebuild' || !payload.base || !payload.current) {
      status.value = '不是本案例导出的地形数据'
      return
    }
    const segments = Math.round(payload.segments ?? params.segments)
    params.segments = Math.min(128, Math.max(32, segments))
    if (payload.size) params.size = payload.size
    const probe = buildTerrainGrid(buildRectanglePolygon(CENTER, params.size), { segments: params.segments })
    const base = decodeFloat32(payload.base, probe.vertexCount)
    const current = decodeFloat32(payload.current, probe.vertexCount)
    await rebuildRegion(false, { base, current })
    if (payload.waterLevel !== null && payload.waterLevel !== undefined) {
      params.waterOn = true
      meshView?.setWaterLevel(payload.waterLevel)
    }
    status.value = ''
  } catch (error) {
    status.value = error instanceof Error ? error.message : String(error)
  }
}

function applyEditCamera(): void {
  if (!viewer || viewer.isDestroyed()) return
  const controller = viewer.scene.screenSpaceCameraController
  controller.rotateEventTypes = [ScreenSpaceEventType.RIGHT_DOWN]
  controller.tiltEventTypes = [
    ScreenSpaceEventType.MIDDLE_DOWN,
    { eventType: ScreenSpaceEventType.LEFT_DOWN, modifier: KeyboardEventModifier.CTRL }
  ]
}

function setCameraMode(mode: boolean): void {
  if (cameraMode.value === mode) return
  cameraMode.value = mode
  if (!viewer || viewer.isDestroyed()) return
  const controller = viewer.scene.screenSpaceCameraController
  if (mode) {
    endStroke()
    stopSpray()
    painting = false
    meshView?.hideCursor()
    if (prevRotate !== undefined) controller.rotateEventTypes = prevRotate as typeof controller.rotateEventTypes
    if (prevTilt !== undefined) controller.tiltEventTypes = prevTilt as typeof controller.tiltEventTypes
    controller.enableRotate = true
    controller.enableTilt = true
  } else {
    applyEditCamera()
  }
}

function bindEvents(): void {
  if (!viewer) return
  const controller = viewer.scene.screenSpaceCameraController
  prevRotate = controller.rotateEventTypes
  prevTilt = controller.tiltEventTypes
  applyEditCamera()

  handler = new ScreenSpaceEventHandler(viewer.canvas)
  handler.setInputAction((event: { position: Cartesian2 }) => onMouseDown(event), ScreenSpaceEventType.LEFT_DOWN)
  handler.setInputAction((event: { endPosition: Cartesian2 }) => onMouseMove(event), ScreenSpaceEventType.MOUSE_MOVE)
  handler.setInputAction(() => endStroke(), ScreenSpaceEventType.LEFT_UP)
  window.addEventListener('mouseup', onWindowUp)
}

function onWindowUp(): void {
  endStroke()
}

function restoreCameraController(): void {
  if (!viewer || viewer.isDestroyed()) return
  const controller = viewer.scene.screenSpaceCameraController
  if (prevRotate !== undefined) controller.rotateEventTypes = prevRotate as typeof controller.rotateEventTypes
  if (prevTilt !== undefined) controller.tiltEventTypes = prevTilt as typeof controller.tiltEventTypes
}

onMounted(async () => {
  if (!container.value) return
  const callbacks: SceneCallbacks = {
    onStatus: (message) => {
      status.value = message
    },
    onBasemapReady: () => {
      status.value = '正在加载 Cesium World Terrain…'
    }
  }
  try {
    viewer = createMapScene(container.value, callbacks)
    loadBingImagery(viewer, callbacks)
    viewer.scene.globe.depthTestAgainstTerrain = true
    viewer.scene.globe.maximumScreenSpaceError = 2
    try {
      terrainProvider = await loadWorldTerrain(viewer)
    } catch {
      terrainProvider = null
    }
    if (disposed || !viewer || viewer.isDestroyed()) return

    stage = new GeoThreeStage(viewer, container.value, { ...anchor })
    meshView = new TerrainMeshView(stage.root, anchor, {
      waterLevel: null,
      contourVisible: params.contour
    })

    bindEvents()
    await rebuildRegion(true)
  } catch (error) {
    status.value = error instanceof Error ? error.message : String(error)
  }
})

onBeforeUnmount(() => {
  disposed = true
  drapeToken += 1
  drape?.dispose()
  drape = null
  drapeKey = ''
  stopSpray()
  painting = false
  window.removeEventListener('mouseup', onWindowUp)
  handler?.destroy()
  handler = null
  restoreCameraController()
  clearClip()
  meshView?.dispose()
  meshView = null
  stage?.dispose()
  stage = null
  destroyScene(viewer ?? undefined)
  viewer = null
  grid = null
})
</script>

<template>
  <div class="rebuild-shell">
    <div ref="container" class="cesium-container"></div>

    <div class="control-panel">
      <div class="panel-title">地形重建</div>
      <div class="panel-sub">采样真实地形，用局部网格重建可开挖 / 堆填的地表</div>

      <div class="mode-group view-switch">
        <button class="mode-button" :class="{ active: !cameraMode }" @click="setCameraMode(false)">编辑地表</button>
        <button class="mode-button" :class="{ active: cameraMode }" @click="setCameraMode(true)">漫游视角</button>
      </div>

      <div class="stat-grid">
        <div class="stat-item">
          <span class="stat-label">挖方</span>
          <span class="stat-value">{{ formatVolume(stats.cut) }}</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">填方</span>
          <span class="stat-value">{{ formatVolume(stats.fill) }}</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">高程</span>
          <span class="stat-value">{{ stats.min.toFixed(1) }} ~ {{ stats.max.toFixed(1) }} m</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">顶点</span>
          <span class="stat-value">{{ stats.vertices }}</span>
        </div>
      </div>

      <div class="section-title">编辑区域</div>
      <div class="control-row">
        <span class="row-label">边长</span>
        <input v-model.number="params.size" type="range" min="1000" max="4000" step="200" :disabled="working" />
        <span class="row-value">{{ params.size }} m</span>
      </div>
      <div class="control-row">
        <span class="row-label">精度</span>
        <select v-model.number="params.segments" :disabled="working">
          <option :value="48">48 × 48</option>
          <option :value="64">64 × 64</option>
          <option :value="80">80 × 80</option>
          <option :value="96">96 × 96</option>
        </select>
        <span class="row-value">格网</span>
      </div>
      <div class="button-row">
        <button class="action-button" :disabled="working" @click="rebuildRegion(true)">
          {{ working ? '重建中…' : '重新采样' }}
        </button>
        <button class="action-button" :disabled="!ready" @click="resetSurface">恢复原貌</button>
      </div>

      <div class="section-title">一键开挖</div>
      <div class="control-row">
        <span class="row-label">深度</span>
        <input v-model.number="params.depth" type="range" min="10" max="120" step="5" :disabled="!ready" />
        <span class="row-value">{{ params.depth }} m</span>
      </div>
      <button class="action-button primary" :disabled="!ready" @click="applyOneShot">整块下挖</button>

      <div class="section-title">笔刷编辑</div>
      <div class="mode-group">
        <button
          v-for="option in modeOptions"
          :key="option.value"
          class="mode-button"
          :class="{ active: params.mode === option.value }"
          :disabled="!ready"
          @click="setMode(option.value)"
        >
          {{ option.label }}
        </button>
      </div>
      <div class="control-row">
        <span class="row-label">半径</span>
        <input v-model.number="params.radius" type="range" min="40" max="220" step="10" :disabled="!ready" @input="onRadius" />
        <span class="row-value">{{ params.radius }} m</span>
      </div>
      <div class="control-row">
        <span class="row-label">台阶</span>
        <input v-model.number="params.step" type="range" min="1" max="12" step="1" :disabled="!ready" />
        <span class="row-value">{{ params.step }} m</span>
      </div>

      <div class="section-title">显示</div>
      <div class="toggle-row">
        <label class="toggle-item">
          <input v-model="params.contour" type="checkbox" :disabled="!ready" @change="onContourToggle" />
          <span>等高线</span>
        </label>
        <label class="toggle-item">
          <input v-model="params.waterOn" type="checkbox" :disabled="!ready" @change="onWaterToggle" />
          <span>水面</span>
        </label>
      </div>
      <div v-if="params.waterOn" class="control-row">
        <span class="row-label">水位</span>
        <input v-model.number="params.waterRatio" type="range" min="0.05" max="0.95" step="0.05" :disabled="!ready" @input="onWaterRatio" />
        <span class="row-value">{{ Math.round(params.waterRatio * 100) }}%</span>
      </div>

      <div class="button-row">
        <button class="action-button" :disabled="!ready" @click="undo">撤销</button>
        <button class="action-button" :disabled="!ready" @click="exportData">导出</button>
        <button class="action-button" :disabled="working" @click="triggerImport">载入</button>
      </div>
      <input ref="fileInput" type="file" accept="application/json" class="file-input" @change="onImportFile" />

      <p class="hint">
        {{ cameraMode
          ? '漫游模式：左键拖动旋转，Ctrl + 左键或中键拖动调整俯仰，滚轮缩放。切回「编辑地表」后左键恢复涂抹。'
          : '编辑模式：左键拖动涂抹，右键拖动旋转，Ctrl + 左键或中键拖动调整俯仰，滚轮缩放。' }}
      </p>
    </div>

    <div v-if="status" class="status-mask">{{ status }}</div>
  </div>
</template>

<style scoped>
.rebuild-shell { position: relative; width: 100%; height: 100%; min-height: 320px; overflow: hidden; border-radius: 8px; background: #152b4c; }
.cesium-container { width: 100%; height: 100%; }
.control-panel { position: absolute; top: 12px; right: 12px; z-index: 10; width: 286px; max-height: calc(100% - 24px); overflow-y: auto; padding: 12px; border: 1px solid rgba(157, 188, 224, 0.28); border-radius: 9px; background: rgba(10, 26, 52, 0.88); backdrop-filter: blur(6px); color: #dce8f5; box-sizing: border-box; }
.control-panel::-webkit-scrollbar { width: 4px; }
.control-panel::-webkit-scrollbar-thumb { background: rgba(140, 170, 205, 0.4); border-radius: 2px; }
.panel-title { font-size: 13px; font-weight: 700; letter-spacing: 0.04em; }
.panel-sub { margin-top: 3px; font-size: 10px; color: #8ea5c2; line-height: 1.5; }
.stat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 9px; }
.stat-item { display: flex; flex-direction: column; gap: 1px; padding: 5px 7px; border-radius: 5px; background: rgba(47, 128, 237, 0.13); }
.stat-label { font-size: 10px; color: #8ea5c2; }
.stat-value { font-size: 11px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #d8ecff; }
.section-title { margin-top: 12px; margin-bottom: 6px; font-size: 11px; color: #8ea5c2; }
.control-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 3px 0; }
.row-label { flex: 0 0 30px; color: #c3d5e8; font-size: 11px; }
.row-value { flex: 0 0 52px; text-align: right; color: #9fb8d4; font-size: 10px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.control-row input[type='range'] { flex: 1; min-width: 0; accent-color: #2f80ed; }
.control-row select { flex: 1; min-width: 0; height: 22px; border: 1px solid rgba(140, 170, 205, 0.35); border-radius: 4px; background: rgba(16, 34, 62, 0.9); color: #dce8f5; font-size: 11px; }
.mode-group { display: flex; gap: 4px; }
.view-switch { margin-top: 8px; }
.mode-button { flex: 1; height: 24px; border: 1px solid rgba(140, 170, 205, 0.35); border-radius: 4px; background: rgba(16, 34, 62, 0.85); color: #c3d5e8; font-size: 11px; cursor: pointer; }
.mode-button.active { border-color: #2f80ed; background: rgba(47, 128, 237, 0.32); color: #eef4ff; }
.button-row { display: flex; gap: 6px; margin-top: 8px; }
.action-button { flex: 1; height: 27px; border: 0; border-radius: 5px; cursor: pointer; font-size: 11px; background: #33506f; color: #e7f1ff; }
.action-button.primary { width: 100%; margin-top: 6px; background: #2f80ed; }
.action-button:disabled { opacity: 0.45; cursor: not-allowed; }
.toggle-row { display: flex; gap: 14px; padding: 2px 0 4px; }
.toggle-item { display: flex; align-items: center; gap: 5px; font-size: 11px; color: #c3d5e8; cursor: pointer; }
.toggle-item input { accent-color: #2f80ed; }
.file-input { display: none; }
.hint { margin: 10px 0 0; font-size: 10px; color: #9fb8d4; line-height: 1.55; }
.status-mask { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 9; width: max-content; max-width: 380px; padding: 8px 14px; border: 1px solid rgba(137, 210, 233, 0.4); border-radius: 7px; color: #e8f4fa; background: rgba(8, 21, 40, 0.88); box-shadow: 0 3px 12px rgba(0, 0, 0, 0.35); font-size: 12px; pointer-events: none; text-align: center; line-height: 1.5; }
</style>
