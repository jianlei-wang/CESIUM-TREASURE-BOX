<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { Viewer } from 'cesium'
import {
  createMapScene,
  destroyScene,
  loadBingImagery,
  type SceneCallbacks
} from '../../lib/cesium-scene'
import { OsgbViewer } from './lib/osgb-viewer.js'

type Stats = {
  fps: number
  meshes: number
  triangles: number
  srs: string
  groundOffset: number
  eyeHeight: number
  geo: { lon: number; lat: number; height: number } | null
  pager: {
    loaded: number
    pending: number
    queued: number
    cacheSize: number
    cacheBytes: number
    cacheHits: number
  }
}

const container = ref<HTMLElement | null>(null)
const statusMessage = ref('正在准备场景…')
const errorMessage = ref('')
const loading = ref(true)
const showModel = ref(true)
const useOsgRange = ref(true)
const mirrorTexture = ref(false)

const stats = reactive<Stats>({
  fps: 0,
  meshes: 0,
  triangles: 0,
  srs: '',
  groundOffset: 0,
  eyeHeight: 0,
  geo: null,
  pager: { loaded: 0, pending: 0, queued: 0, cacheSize: 0, cacheBytes: 0, cacheHits: 0 }
})

let viewer: Viewer | undefined
let osgb: OsgbViewer | undefined
let statsTimer: number | undefined
let disposed = false

function refreshStats(): void {
  if (!osgb) return
  const next = osgb.getStats()
  stats.fps = Math.round(next.fps)
  stats.meshes = next.meshes
  stats.triangles = next.triangles
  stats.srs = next.srs
  stats.groundOffset = next.groundOffset
  stats.eyeHeight = next.eyeHeight
  stats.geo = next.geo
  Object.assign(stats.pager, next.pager)
}

function formatMb(bytes: number): string {
  return (bytes / 1048576).toFixed(1)
}

function onShowModelChange(value: boolean): void {
  osgb?.setVisible(value)
}

function onUseOsgRangeChange(value: boolean): void {
  osgb?.setUseOsgRange(value)
}

function onMirrorTextureChange(value: boolean): void {
  osgb?.setFlipTexture(value)
}

function resetModelView(): void {
  osgb?.frameView()
}

function globeView(): void {
  osgb?.globeView()
}

onMounted(async () => {
  if (!container.value) return
  const callbacks: SceneCallbacks = {
    onStatus: (message) => { statusMessage.value = message },
    onBasemapReady: () => { statusMessage.value = '' }
  }

  try {
    viewer = createMapScene(container.value, callbacks)
    viewer.scene.screenSpaceCameraController.minimumZoomDistance = 1
    viewer.scene.screenSpaceCameraController.maximumZoomDistance = 2.0e7
    loadBingImagery(viewer, callbacks)

    statusMessage.value = '正在加载 OSGB 数据…'
    const instance = new OsgbViewer(viewer, container.value)
    osgb = instance
    await instance.init()
    if (disposed) {
      instance.dispose()
      return
    }

    loading.value = false
    statusMessage.value = ''
    refreshStats()
    statsTimer = window.setInterval(refreshStats, 500)
  } catch (error) {
    if (disposed) return
    loading.value = false
    errorMessage.value = error instanceof Error ? error.message : String(error)
    statusMessage.value = ''
  }
})

onBeforeUnmount(() => {
  disposed = true
  if (statsTimer !== undefined) {
    window.clearInterval(statsTimer)
    statsTimer = undefined
  }
  osgb?.dispose()
  osgb = undefined
  destroyScene(viewer)
  viewer = undefined
})
</script>

<template>
  <div class="osgb-shell">
    <div ref="container" class="osgb-stage"></div>

    <div class="osgb-panel">
      <div class="panel-title">OSGB 实景三维模型</div>
      <div class="panel-sub">Cesium 提供地球与相机，OSGB 分块解析后按 ENU 坐标叠加渲染</div>

      <div class="stat-grid">
        <div class="stat"><span class="k">帧率</span><span class="v">{{ stats.fps }} FPS</span></div>
        <div class="stat"><span class="k">网格</span><span class="v">{{ stats.meshes }}</span></div>
        <div class="stat"><span class="k">三角面</span><span class="v">{{ stats.triangles.toLocaleString() }}</span></div>
        <div class="stat"><span class="k">已加载</span><span class="v">{{ stats.pager.loaded }}</span></div>
        <div class="stat"><span class="k">加载中</span><span class="v">{{ stats.pager.pending }}</span></div>
        <div class="stat"><span class="k">排队</span><span class="v">{{ stats.pager.queued }}</span></div>
        <div class="stat"><span class="k">缓存</span><span class="v">{{ formatMb(stats.pager.cacheBytes) }} MB</span></div>
        <div class="stat"><span class="k">视高</span><span class="v">{{ Math.round(stats.eyeHeight) }} m</span></div>
      </div>

      <div class="meta">
        <div>SRS：{{ stats.srs || '-' }}</div>
        <div v-if="stats.geo">
          中心：{{ stats.geo.lon.toFixed(6) }}, {{ stats.geo.lat.toFixed(6) }} · {{ stats.geo.height.toFixed(1) }} m
        </div>
        <div>地面偏移：{{ stats.groundOffset.toFixed(1) }} m</div>
      </div>

      <div class="row">
        <span class="row-label">显示模型</span>
        <button class="toggle" :class="{ on: showModel }" :aria-label="showModel ? '隐藏模型' : '显示模型'" @click="showModel = !showModel; onShowModelChange(showModel)"><i></i></button>
      </div>
      <div class="row">
        <span class="row-label">OSG 自带可见距离</span>
        <button class="toggle" :class="{ on: useOsgRange }" :aria-label="useOsgRange ? '改为屏幕比例切换' : '使用 OSG 距离切换'" @click="useOsgRange = !useOsgRange; onUseOsgRangeChange(useOsgRange)"><i></i></button>
      </div>
      <div class="row">
        <span class="row-label">镜像纹理 V</span>
        <button class="toggle" :class="{ on: mirrorTexture }" :aria-label="mirrorTexture ? '关闭纹理镜像' : '开启纹理镜像'" @click="mirrorTexture = !mirrorTexture; onMirrorTextureChange(mirrorTexture)"><i></i></button>
      </div>

      <div class="btn-row">
        <button class="action" @click="resetModelView">模型视角</button>
        <button class="action" @click="globeView">地球视角</button>
      </div>

      <div v-if="loading" class="loading-tip">正在加载 OSGB 数据库…</div>
      <div v-else-if="errorMessage" class="error-tip">{{ errorMessage }}</div>
      <div v-else class="hint">鼠标左键旋转、右键缩放、中键平移（由 Cesium 相机驱动）。</div>
      <div class="credit">解析器与示例数据：generic-osgb（MIT）</div>
    </div>

    <div v-if="statusMessage" class="status-mask">{{ statusMessage }}</div>
  </div>
</template>

<style scoped>
.osgb-shell { position: relative; width: 100%; height: 100%; min-height: 320px; overflow: hidden; border-radius: 8px; background: #0a1628; }
.osgb-stage { position: absolute; inset: 0; width: 100%; height: 100%; }
.osgb-panel { position: absolute; top: 12px; right: 12px; z-index: 10; display: flex; flex-direction: column; gap: 8px; width: 268px; padding: 12px; border: 1px solid rgba(157, 188, 224, 0.22); border-radius: 9px; background: rgba(10, 26, 52, 0.86); backdrop-filter: blur(6px); color: #dce8f5; }
.panel-title { font-size: 12px; font-weight: 700; letter-spacing: 0.04em; }
.panel-sub { font-size: 10px; color: #7f97b6; line-height: 1.5; }
.stat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; padding: 7px 8px; border: 1px solid rgba(157, 188, 224, 0.14); border-radius: 7px; background: rgba(8, 21, 40, 0.5); }
.stat { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 10px; }
.stat .k { color: #8ea5c2; }
.stat .v { color: #8ff0e0; font-variant-numeric: tabular-nums; }
.meta { display: flex; flex-direction: column; gap: 2px; font-size: 10px; color: #8ea5c2; line-height: 1.5; }
.row { display: flex; align-items: center; justify-content: space-between; }
.row-label { color: #c3d5e8; font-size: 11px; }
.toggle { position: relative; width: 36px; height: 18px; padding: 0; border: 0; border-radius: 999px; background: rgba(157, 188, 224, 0.35); cursor: pointer; }
.toggle i { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #e7f5f8; transition: transform 0.2s; }
.toggle.on { background: #2f80ed; }
.toggle.on i { transform: translateX(18px); }
.btn-row { display: flex; gap: 8px; }
.action { flex: 1; height: 27px; border: 1px solid rgba(137, 210, 233, 0.35); border-radius: 6px; background: rgba(47, 128, 237, 0.18); color: #cfe8f5; font-size: 11px; cursor: pointer; }
.action:hover { background: rgba(47, 128, 237, 0.32); }
.loading-tip { font-size: 10px; color: #8ea5c2; }
.error-tip { font-size: 10px; color: #ff9f9f; line-height: 1.5; word-break: break-all; }
.hint { font-size: 10px; color: #6d84a3; line-height: 1.5; }
.credit { font-size: 9px; color: #4f6480; line-height: 1.4; }
.status-mask { position: absolute; top: 12px; left: 50%; transform: translateX(-50%); z-index: 9; width: max-content; max-width: 380px; padding: 8px 14px; border: 1px solid rgba(137, 210, 233, 0.4); border-radius: 7px; color: #e8f4fa; background: rgba(8, 21, 40, 0.88); box-shadow: 0 3px 12px rgba(0, 0, 0, 0.35); font-size: 12px; pointer-events: none; text-align: center; line-height: 1.5; }
</style>
