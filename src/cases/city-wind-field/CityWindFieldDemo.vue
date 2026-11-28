<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { ImageryLayer, Viewer } from 'cesium'
import {
  BoxGeometry,
  Cartesian2,
  Cartesian3,
  Color,
  GeometryInstance,
  Math as CesiumMath,
  Material,
  MaterialAppearance,
  Matrix4,
  Primitive,
  SceneTransforms,
  Transforms,
  VertexFormat
} from 'cesium'
import { createMapScene, destroyScene, loadBingImagery } from '../../lib/cesium-scene'
import { buildHeightField, generateCity } from './city-buildings.js'
import { WindFieldLayer } from './wind-field-layer.js'

const CITY = { lon: 113.894981, lat: 35.29057 }
const DOMAIN = { halfX: 6400, halfY: 4400 }
const BLD_FIELD_HALF = 6400
const BLD_FIELD_SIZE = 2048
const HOME = { dLon: -0.012, dLat: -0.045, height: 2600, heading: 20, pitch: -26 }
const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北']

type ParamDef = {
  key: string
  label: string
  min: number
  max: number
  step: number
  fmt: (value: number) => string
}

type ParamGroup = { title: string; params: ParamDef[] }

const paramGroups: ParamGroup[] = [
  {
    title: '来流',
    params: [
      { key: 'windSpeed', label: '基础风速', min: 0.5, max: 30, step: 0.5, fmt: (v) => v.toFixed(1) + ' m/s' },
      { key: 'windDir', label: '主风向', min: 0, max: 360, step: 1, fmt: (v) => v.toFixed(0) + '°' },
      { key: 'turbulence', label: '湍流强度', min: 0, max: 1.2, step: 0.02, fmt: (v) => v.toFixed(2) }
    ]
  },
  {
    title: '风层高度',
    params: [
      { key: 'baseZ', label: '层底高度', min: 0, max: 900, step: 10, fmt: (v) => v.toFixed(0) + ' m' },
      { key: 'topZ', label: '层顶高度', min: 40, max: 1800, step: 20, fmt: (v) => v.toFixed(0) + ' m' },
      { key: 'layerWave', label: '顶面起伏', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2) }
    ]
  },
  {
    title: '浓度与形态',
    params: [
      { key: 'density', label: '浓度', min: 0.1, max: 8, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: 'threshold', label: '疏密对比', min: 0.15, max: 0.75, step: 0.01, fmt: (v) => v.toFixed(2) },
      { key: 'noiseSize', label: '涡团尺度', min: 600, max: 3000, step: 50, fmt: (v) => v.toFixed(0) + ' m' },
      { key: 'vertScale', label: '层理厚度', min: 30, max: 300, step: 5, fmt: (v) => v.toFixed(0) + ' m' },
      { key: 'warp', label: '扭曲强度', min: 0, max: 4, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: 'brightness', label: '亮度', min: 0.4, max: 3.2, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: 'extinction', label: '遮挡强度', min: 0.2, max: 4, step: 0.05, fmt: (v) => v.toFixed(2) }
    ]
  },
  {
    title: '建筑关系',
    params: [
      { key: 'shear', label: '绕流强度', min: 0, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: 'wake', label: '尾流强度', min: 0, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) }
    ]
  },
  {
    title: '运动',
    params: [
      { key: 'flowPx', label: '飘动速度', min: 4, max: 120, step: 2, fmt: (v) => v.toFixed(0) + ' px/s' },
      { key: 'churn', label: '翻滚强度', min: 0, max: 1.5, step: 0.05, fmt: (v) => v.toFixed(2) },
      { key: 'meander', label: '蜿蜒幅度', min: 0, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) }
    ]
  },
  {
    title: '配色',
    params: [{ key: 'maxSpeed', label: '配色上限', min: 3, max: 40, step: 1, fmt: (v) => v.toFixed(0) + ' m/s' }]
  }
]

function sliderMin(param: ParamDef): number {
  return param.key === 'topZ' ? Math.max(param.min, params.baseZ + 20) : param.min
}

function sliderMax(param: ParamDef): number {
  return param.key === 'baseZ' ? Math.max(param.min, Math.min(param.max, params.topZ - 20)) : param.max
}

const params = reactive<Record<string, number>>({
  windSpeed: 8,
  windDir: 45,
  turbulence: 0.45,
  baseZ: 0,
  topZ: 260,
  layerWave: 0.3,
  density: 4.2,
  threshold: 0.4,
  noiseSize: 1500,
  vertScale: 85,
  warp: 2,
  brightness: 1.75,
  extinction: 1,
  shear: 1,
  wake: 1,
  flowPx: 30,
  churn: 0.85,
  meander: 1,
  maxSpeed: 11
})

const container = ref<HTMLElement | null>(null)
const windCanvas = ref<HTMLCanvasElement | null>(null)
const arrowCanvas = ref<HTMLCanvasElement | null>(null)
const loading = ref(true)
const status = ref('正在初始化…')
const fatal = ref('')
const panelCollapsed = ref(false)

const palette = ref('rainbow')
const quality = ref('mid')
const basemap = ref('bing')
const showWind = ref(true)
const showBuildings = ref(true)
const useBuildings = ref(true)
const paused = ref(false)
const showArrows = ref(true)
const buildingFieldReady = ref(false)

const legendCss = ref('')
const topHint = ref('')
const hudDir = ref('—')
const hudSpd = ref('—')
const hudFps = ref('—')

let viewer: Viewer | undefined
let layer: any
let buildingPrimitives: Primitive[] = []
let bingLayer: ImageryLayer | undefined
let city: any
let removePostRender: (() => void) | undefined
let disposed = false

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

function applyLegend(): void {
  if (layer) legendCss.value = layer.getPaletteCss()
}

function syncTopHint(): void {
  if (!layer) return
  const top = layer.getOption('topZ') as number
  const tallest = layer.buildingField ? layer.buildingField.maxHeight : 0
  if (!tallest) {
    topHint.value = ''
    return
  }
  if (top < tallest * 0.5) {
    topHint.value = '（远低于楼高 ' + tallest + ' m：贴地风，楼群从气流中穿出）'
  } else if (top < tallest) {
    topHint.value = '（低于最高楼 ' + tallest + ' m：只有高楼能探出风层）'
  } else {
    topHint.value = '（高于最高楼 ' + tallest + ' m：整片城区都在风层内）'
  }
}

function flyHome(duration: number): void {
  if (!viewer) return
  viewer.camera.flyTo({
    destination: Cartesian3.fromDegrees(CITY.lon + HOME.dLon, CITY.lat + HOME.dLat, HOME.height),
    orientation: {
      heading: CesiumMath.toRadians(HOME.heading),
      pitch: CesiumMath.toRadians(HOME.pitch),
      roll: 0
    },
    duration
  })
}

type ArrowParticle = { x: number; y: number; zf: number }

let arrowParticles: ArrowParticle[] = []
let arrowCtx: CanvasRenderingContext2D | null = null
let enuToFixed: Matrix4 | undefined
const arrowPos = new Cartesian3()
const arrowAhead = new Cartesian3()
const arrowToPoint = new Cartesian3()

function initArrowParticles(): void {
  enuToFixed = Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(CITY.lon, CITY.lat, 0))
  arrowParticles = []
  for (let i = 0; i < 300; i++) {
    arrowParticles.push({
      x: (Math.random() * 2 - 1) * DOMAIN.halfX * 0.96,
      y: (Math.random() * 2 - 1) * DOMAIN.halfY * 0.96,
      zf: 0.1 + Math.random() * 0.82
    })
  }
}

function drawWindArrows(dt: number): void {
  const canvas = arrowCanvas.value
  const scene = viewer?.scene
  if (!canvas || !scene || !enuToFixed) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const width = Math.max(1, Math.round(canvas.clientWidth * dpr))
  const height = Math.max(1, Math.round(canvas.clientHeight * dpr))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  if (!arrowCtx) arrowCtx = canvas.getContext('2d')
  const ctx = arrowCtx
  if (!ctx) return
  const cssW = canvas.clientWidth
  const cssH = canvas.clientHeight
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, cssW, cssH)
  if (!showArrows.value || !layer) return

  const stats = layer.getStats()
  const speed = Math.max(stats.windSpeed, 0.1)
  const angle = (stats.windAngleDeg * Math.PI) / 180
  const dirX = Math.sin(angle)
  const dirY = Math.cos(angle)
  const gain = Math.min(Math.max(params.flowPx / Math.max(stats.pxPerMeter * speed, 1e-3), 0.4), 90)
  const travel = Math.min(dt, 0.1) * speed * gain
  const span = Math.max(params.topZ - params.baseZ, 12)
  const camera = scene.camera

  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (const particle of arrowParticles) {
    if (!paused.value) {
      particle.x += dirX * travel
      particle.y += dirY * travel
      if (Math.abs(particle.x) > DOMAIN.halfX || Math.abs(particle.y) > DOMAIN.halfY) {
        particle.x = (Math.random() * 2 - 1) * DOMAIN.halfX * 0.92
        particle.y = (Math.random() * 2 - 1) * DOMAIN.halfY * 0.92
      }
    }
    const z = params.baseZ + particle.zf * span
    Cartesian3.fromElements(particle.x, particle.y, z, arrowPos)
    Matrix4.multiplyByPoint(enuToFixed, arrowPos, arrowPos)
    Cartesian3.subtract(arrowPos, camera.positionWC, arrowToPoint)
    if (Cartesian3.dot(arrowToPoint, camera.directionWC) <= 0) continue
    const tail = SceneTransforms.worldToWindowCoordinates(scene, arrowPos)
    if (!tail) continue
    Cartesian3.fromElements(particle.x + dirX * 90, particle.y + dirY * 90, z, arrowAhead)
    Matrix4.multiplyByPoint(enuToFixed, arrowAhead, arrowAhead)
    const tip = SceneTransforms.worldToWindowCoordinates(scene, arrowAhead)
    if (!tip) continue

    let dx = tip.x - tail.x
    let dy = tip.y - tail.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-3) continue
    dx /= len
    dy /= len
    if (tail.x < -24 || tail.x > cssW + 24 || tail.y < -24 || tail.y > cssH + 24) continue

    const size = 13
    const headX = tail.x + dx * size
    const headY = tail.y + dy * size
    const wing = 4.6
    const color = layer.getSpeedColor(speed * (0.72 + 0.5 * particle.zf), 0.95)

    ctx.strokeStyle = 'rgba(4, 14, 26, 0.55)'
    ctx.lineWidth = 3.4
    ctx.beginPath()
    ctx.moveTo(tail.x, tail.y)
    ctx.lineTo(headX, headY)
    ctx.stroke()

    ctx.strokeStyle = color
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.moveTo(tail.x, tail.y)
    ctx.lineTo(headX, headY)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(headX - dx * wing + dy * wing, headY - dy * wing - dx * wing)
    ctx.lineTo(headX, headY)
    ctx.lineTo(headX - dx * wing - dy * wing, headY - dy * wing + dx * wing)
    ctx.stroke()
  }
}

type BuildingBox = { x: number; y: number; w: number; d: number; h: number; color: string }

const BUILDING_TINTS = ['#c2ccd6', '#b4c1ce', '#a6b6c6', '#97acbf', '#8aa2b8', '#7d97af']

function createWindowTexture(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  ctx.fillStyle = '#f2f6fb'
  ctx.fillRect(0, 0, 64, 64)
  ctx.fillStyle = '#d7e0ea'
  ctx.fillRect(0, 57, 64, 7)
  ctx.fillStyle = '#607890'
  ctx.fillRect(14, 15, 36, 26)
  ctx.fillStyle = '#8aa0b6'
  ctx.fillRect(16, 17, 14, 9)
  ctx.fillStyle = '#465a70'
  ctx.fillRect(34, 17, 14, 22)
  ctx.fillStyle = '#f2f6fb'
  ctx.fillRect(31, 15, 2, 26)
  ctx.fillStyle = '#d2dce7'
  ctx.fillRect(14, 42, 36, 3)
  return canvas
}

function createBuildingPrimitives(boxes: BuildingBox[]): Primitive[] {
  const enu = Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(CITY.lon, CITY.lat, 0))
  const image = createWindowTexture()
  const grouped = new Map<string, BuildingBox[]>()
  for (const box of boxes) {
    const list = grouped.get(box.color)
    if (list) list.push(box)
    else grouped.set(box.color, [box])
  }

  const primitives: Primitive[] = []
  for (const [tint, list] of grouped) {
    const tier = Math.max(0, BUILDING_TINTS.indexOf(tint))
    const geometry = BoxGeometry.fromDimensions({
      dimensions: new Cartesian3(1, 1, 1),
      vertexFormat: VertexFormat.POSITION_NORMAL_AND_ST
    })
    const instances = list.map((b) => {
      const local = Matrix4.multiply(
        Matrix4.fromTranslation(new Cartesian3(b.x, b.y, b.h / 2)),
        Matrix4.fromScale(new Cartesian3(b.w, b.d, b.h)),
        new Matrix4()
      )
      return new GeometryInstance({
        geometry,
        modelMatrix: Matrix4.multiply(enu, local, new Matrix4())
      })
    })
    const material = Material.fromType('Image', {
      image,
      repeat: new Cartesian2(2 + tier, 3 + tier * 2),
      color: Color.fromCssColorString(tint)
    })
    primitives.push(
      new Primitive({
        geometryInstances: instances,
        appearance: new MaterialAppearance({
          material,
          flat: false,
          translucent: false
        }),
        asynchronous: false
      })
    )
  }

  const roofGeometry = BoxGeometry.fromDimensions({
    dimensions: new Cartesian3(1, 1, 1),
    vertexFormat: VertexFormat.POSITION_NORMAL_AND_ST
  })
  const roofInstances = boxes.map((b) => {
    const local = Matrix4.multiply(
      Matrix4.fromTranslation(new Cartesian3(b.x, b.y, b.h + 1)),
      Matrix4.fromScale(new Cartesian3(b.w * 1.004, b.d * 1.004, 2)),
      new Matrix4()
    )
    return new GeometryInstance({
      geometry: roofGeometry,
      modelMatrix: Matrix4.multiply(enu, local, new Matrix4())
    })
  })
  primitives.push(
    new Primitive({
      geometryInstances: roofInstances,
      appearance: new MaterialAppearance({
        material: Material.fromType('Color', { color: Color.fromCssColorString('#d5dfea') }),
        flat: true,
        translucent: false
      }),
      asynchronous: false
    })
  )
  return primitives
}

async function boot(): Promise<void> {
  if (!container.value || !windCanvas.value) return
  try {
    viewer = createMapScene(container.value, {
      onStatus: (message) => {
        if (message) status.value = message
      }
    })
    const creditContainer = viewer.cesiumWidget?.creditContainer
    if (creditContainer instanceof HTMLElement) creditContainer.style.display = 'none'
    viewer.scene.globe.depthTestAgainstTerrain = true

    loadBingImagery(
      viewer,
      {
        onStatus: (message) => {
          if (message) status.value = message
        }
      },
      (imagery) => {
        bingLayer = imagery
      }
    )

    status.value = '正在生成城市建筑…'
    await nextFrame()
    city = generateCity({
      lon0: CITY.lon,
      lat0: CITY.lat,
      halfX: DOMAIN.halfX,
      halfY: DOMAIN.halfY,
      seed: 20261128
    })
    if (disposed) return

    status.value = '正在栅格化建筑场…'
    await nextFrame()
    const bldField = await buildHeightField({
      geojson: city.geojson,
      lon0: CITY.lon,
      lat0: CITY.lat,
      half: BLD_FIELD_HALF,
      size: BLD_FIELD_SIZE,
      heightProp: 'TrueHeight'
    })
    if (disposed || !viewer) return

    buildingFieldReady.value = !!bldField

    status.value = '正在生成三维噪声（128³，约 0.4 秒）…'
    await nextTick()
    await nextFrame()
    layer = new WindFieldLayer({
      canvas: windCanvas.value,
      viewer,
      origin: Cartesian3.fromDegrees(CITY.lon, CITY.lat, 0),
      domain: DOMAIN,
      buildingField: bldField,
      options: {
        windSpeed: params.windSpeed,
        windDir: params.windDir,
        turbulence: params.turbulence,
        useBuildings: !!bldField,
        palette: palette.value,
        quality: quality.value
      }
    })

    for (const key of Object.keys(params)) layer.setOption(key, params[key])
    layer.setOption('palette', palette.value)
    layer.setOption('quality', quality.value)
    layer.setOption('visible', showWind.value)
    layer.setOption('paused', paused.value)
    layer.setOption('useBuildings', useBuildings.value && !!bldField)

    if (!bldField) useBuildings.value = false
    applyLegend()
    syncTopHint()

    status.value = '正在构建城市模型…'
    await nextFrame()
    buildingPrimitives = createBuildingPrimitives(city.boxes)
    if (disposed || !viewer) {
      for (const primitive of buildingPrimitives) primitive.destroy()
      buildingPrimitives = []
      return
    }
    for (const primitive of buildingPrimitives) {
      viewer.scene.primitives.add(primitive)
      primitive.show = showBuildings.value
    }

    flyHome(0)
    initArrowParticles()

    let last = performance.now()
    let fpsAcc = 0
    let fpsN = 0
    let hudAcc = 0
    const onPostRender = () => {
      if (!layer || !viewer) return
      const now = performance.now()
      const dt = Math.min((now - last) / 1000, 0.1)
      last = now
      layer.update(dt)
      drawWindArrows(dt)

      fpsAcc += dt
      fpsN++
      if (fpsAcc >= 0.4) {
        hudFps.value = (fpsN / fpsAcc).toFixed(0)
        fpsAcc = 0
        fpsN = 0
      }

      hudAcc += dt
      if (hudAcc >= 0.2) {
        hudAcc = 0
        const stats = layer.getStats()
        let deg = stats.windAngleDeg % 360
        if (deg < 0) deg += 360
        hudDir.value = deg.toFixed(0) + '° ' + DIRS[Math.round(deg / 45) % 8]
        hudSpd.value = stats.windSpeed.toFixed(1) + ' m/s'
      }
    }
    viewer.scene.postRender.addEventListener(onPostRender)
    removePostRender = () => viewer?.scene.postRender.removeEventListener(onPostRender)

    loading.value = false
  } catch (error) {
    fatal.value = error instanceof Error ? error.message : String(error)
    loading.value = false
  }
}

watch(
  () => ({ ...params }),
  (next, previous) => {
    if (!layer) return
    for (const key of Object.keys(next)) {
      if (next[key] === previous[key]) continue
      layer.setOption(key, next[key])
      if (key === 'topZ' || key === 'baseZ') syncTopHint()
    }
  }
)

watch(palette, (value) => {
  if (!layer) return
  layer.setOption('palette', value)
  applyLegend()
})

watch(quality, (value) => {
  if (layer) layer.setOption('quality', value)
})

watch(basemap, (value) => {
  if (bingLayer) bingLayer.show = value === 'bing'
})

watch(showWind, (value) => {
  if (layer) layer.setOption('visible', value)
})

watch(showBuildings, (value) => {
  for (const primitive of buildingPrimitives) primitive.show = value
})

watch(useBuildings, (value) => {
  if (layer) layer.setOption('useBuildings', value && buildingFieldReady.value)
})

watch(paused, (value) => {
  if (layer) layer.setOption('paused', value)
})

onMounted(boot)

onBeforeUnmount(() => {
  disposed = true
  removePostRender?.()
  removePostRender = undefined
  try {
    layer?.destroy()
  } catch {
    // ignore
  }
  layer = undefined
  if (viewer && !viewer.isDestroyed()) {
    for (const primitive of buildingPrimitives) {
      viewer.scene.primitives.remove(primitive)
      primitive.destroy()
    }
    buildingPrimitives = []
  }
  destroyScene(viewer)
  viewer = undefined
})
</script>

<template>
  <div class="wind-shell">
    <div ref="container" class="cesium-container"></div>
    <canvas ref="windCanvas" class="wind-canvas"></canvas>
    <canvas ref="arrowCanvas" class="wind-arrows"></canvas>

    <div class="wind-panel" :class="{ collapsed: panelCollapsed }">
      <button class="panel-toggle" @click="panelCollapsed = !panelCollapsed">
        {{ panelCollapsed ? '▸' : '▾' }} 城市局部风场 · 参数
      </button>
      <div v-show="!panelCollapsed" class="panel-body">
        <div v-for="group in paramGroups" :key="group.title" class="param-group">
          <div class="group-title">{{ group.title }}</div>
          <div v-for="param in group.params" :key="param.key" class="param-block">
            <div class="param-row">
              <span class="param-label">{{ param.label }}</span>
              <input
                v-model.number="params[param.key]"
                class="param-slider"
                type="range"
                :min="sliderMin(param)"
                :max="sliderMax(param)"
                :step="param.step"
              />
              <span class="param-value">{{ param.fmt(params[param.key]) }}</span>
            </div>
            <div v-if="param.key === 'topZ' && topHint" class="param-note">{{ topHint }}</div>
          </div>
        </div>

        <div class="param-group">
          <div class="group-title">配色方案</div>
          <select v-model="palette" class="param-select">
            <option value="rainbow">彩虹（风速）</option>
            <option value="aurora">极光</option>
            <option value="ember">烈焰</option>
            <option value="ocean">深海</option>
          </select>
        </div>

        <div class="param-group">
          <div class="group-title">显示</div>
          <div class="param-row">
            <span class="param-label">渲染质量</span>
            <select v-model="quality" class="param-select">
              <option value="low">低（流畅）</option>
              <option value="mid">中（推荐）</option>
              <option value="high">高（吃显卡）</option>
            </select>
          </div>
          <div class="param-row">
            <span class="param-label">底图</span>
            <select v-model="basemap" class="param-select">
              <option value="bing">Bing 影像</option>
              <option value="none">不显示</option>
            </select>
          </div>
          <div class="checks">
            <label><input v-model="showWind" type="checkbox" />显示风场</label>
            <label><input v-model="showBuildings" type="checkbox" />显示建筑</label>
            <label :class="{ disabled: !buildingFieldReady }">
              <input v-model="useBuildings" type="checkbox" :disabled="!buildingFieldReady" />建筑影响
            </label>
            <label><input v-model="paused" type="checkbox" />暂停</label>
            <label><input v-model="showArrows" type="checkbox" />风向箭头</label>
          </div>
        </div>

        <button class="reset-button" @click="flyHome(1.5)">复位视角</button>
        <p class="hint">
          风场按「示踪浓度」做体渲染：颜色 =
          该点风速（蓝慢→红快），浓度高处偏白。风向与风速会随时间自动漂移。把「层顶高度」压到 120 m
          以下，风就只在楼脚穿行；拉到 600 m
          以上，整片楼群都浸在气流里。黄色箭头粒子沿当前风向漂移，可在「显示」里单独关闭。
        </p>
      </div>
    </div>

    <div class="wind-legend">
      <div class="legend-title">瞬时风速（m/s）</div>
      <div class="legend-bar" :style="{ background: 'linear-gradient(90deg,' + legendCss + ')' }"></div>
      <div class="legend-scale">
        <span>0</span><span>{{ (params.maxSpeed / 2).toFixed(0) }}</span
        ><span>{{ params.maxSpeed.toFixed(0) }}</span>
      </div>
    </div>

    <div class="wind-hud">
      <div>
        <span class="k">当前风向</span><span class="v">{{ hudDir }}</span>
      </div>
      <div>
        <span class="k">当前风速</span><span class="v">{{ hudSpd }}</span>
      </div>
      <div>
        <span class="k">帧率</span><span class="v">{{ hudFps }}</span>
      </div>
    </div>

    <div v-if="loading" class="wind-loading">
      <span>{{ status }}</span>
    </div>
    <div v-if="fatal" class="wind-fatal">{{ fatal }}</div>
  </div>
</template>

<style scoped>
.wind-shell {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
  border-radius: 8px;
  background: #0b1020;
}
.cesium-container {
  position: absolute;
  inset: 0;
}
.wind-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 5;
  pointer-events: none;
}
.wind-arrows {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 6;
  pointer-events: none;
}
.wind-panel {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 20;
  width: 268px;
  max-height: calc(100% - 24px);
  display: flex;
  flex-direction: column;
  border-radius: 9px;
  background: rgba(10, 26, 52, 0.82);
  border: 1px solid rgba(157, 188, 224, 0.22);
  backdrop-filter: blur(8px);
  color: #dce8f5;
  overflow: hidden;
}
.panel-toggle {
  width: 100%;
  padding: 8px 11px;
  text-align: left;
  border: 0;
  border-bottom: 1px solid rgba(157, 188, 224, 0.18);
  background: rgba(32, 74, 130, 0.5);
  color: #cfe4ff;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  cursor: pointer;
}
.panel-body {
  padding: 8px 11px 12px;
  overflow-y: auto;
}
.param-group {
  margin-bottom: 9px;
}
.group-title {
  margin: 7px 0 5px;
  padding-top: 6px;
  border-top: 1px solid rgba(157, 188, 224, 0.14);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  color: #7f9bc0;
}
.param-group:first-child .group-title {
  margin-top: 1px;
  padding-top: 0;
  border-top: none;
}
.param-block {
  margin-bottom: 6px;
}
.param-row {
  display: flex;
  align-items: center;
  gap: 7px;
}
.param-label {
  flex: 0 0 52px;
  font-size: 11px;
  color: #c4d3e8;
}
.param-slider {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: #4fc3f7;
}
.param-value {
  flex: 0 0 48px;
  text-align: right;
  font-size: 10px;
  color: #8ea5c2;
}
.param-note {
  margin: 2px 0 0 59px;
  font-size: 10px;
  line-height: 1.45;
  color: #7f9bc0;
}
.param-select {
  flex: 1;
  min-width: 0;
  padding: 3px 5px;
  border-radius: 5px;
  border: 1px solid rgba(157, 188, 224, 0.3);
  background: rgba(255, 255, 255, 0.07);
  color: #dce8f5;
  font-size: 11px;
  outline: none;
}
.param-select option {
  background: #10213d;
  color: #dce8f5;
}
.checks {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 8px;
  margin-top: 7px;
}
.checks label {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: #c4d3e8;
  cursor: pointer;
}
.checks label.disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.checks input {
  accent-color: #4fc3f7;
}
.reset-button {
  width: 100%;
  margin-top: 8px;
  padding: 6px;
  border-radius: 6px;
  border: 1px solid rgba(79, 195, 247, 0.4);
  background: rgba(79, 195, 247, 0.18);
  color: #9fd0ff;
  font-size: 12px;
  cursor: pointer;
}
.reset-button:hover {
  background: rgba(79, 195, 247, 0.3);
}
.hint {
  margin: 8px 0 0;
  font-size: 10px;
  line-height: 1.55;
  color: #7f9bc0;
}
.wind-legend {
  position: absolute;
  left: 12px;
  bottom: 12px;
  z-index: 20;
  width: 268px;
  padding: 8px 11px;
  border-radius: 9px;
  background: rgba(10, 26, 52, 0.82);
  border: 1px solid rgba(157, 188, 224, 0.22);
  backdrop-filter: blur(8px);
  color: #dce8f5;
}
.legend-title {
  margin-bottom: 5px;
  font-size: 11px;
  color: #c4d3e8;
}
.legend-bar {
  height: 9px;
  border-radius: 5px;
}
.legend-scale {
  display: flex;
  justify-content: space-between;
  margin-top: 3px;
  font-size: 10px;
  color: #8ea5c2;
}
.wind-hud {
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 20;
  padding: 7px 12px;
  text-align: left;
  border-radius: 9px;
  background: rgba(10, 26, 52, 0.82);
  border: 1px solid rgba(157, 188, 224, 0.22);
  backdrop-filter: blur(8px);
  color: #dce8f5;
  font-size: 11px;
  line-height: 1.7;
}
.wind-hud .k {
  margin-right: 6px;
  color: #8ea5c2;
}
.wind-hud .v {
  color: #6ee7ff;
  font-weight: 700;
}
.wind-loading {
  position: absolute;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #0b1020;
  color: #9fd0ff;
  font-size: 14px;
}
.wind-fatal {
  position: absolute;
  top: 40%;
  left: 50%;
  z-index: 50;
  max-width: 560px;
  padding: 18px 22px;
  transform: translate(-50%, -50%);
  border-radius: 9px;
  border: 1px solid rgba(255, 120, 120, 0.5);
  background: rgba(60, 16, 24, 0.95);
  color: #ffd9d9;
  font-size: 13px;
  line-height: 1.7;
}
</style>
