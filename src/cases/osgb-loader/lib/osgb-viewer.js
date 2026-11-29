// osgb-viewer.js -- Cesium owns the globe and the camera; the parsed OSGB
// database is rebuilt with three.js on a transparent canvas above the globe.
//
// Cesium's scheduler is bound to 3D Tiles, glTF and terrain, so a PagedLOD
// scene graph cannot be handed to it directly. Instead the file bytes are read
// by the WebAssembly OSGB reader, replayed into three.js objects, and drawn in
// the dataset's ENU frame. Every frame the Cesium camera is converted from ECEF
// into that same local frame, which keeps coordinates small and avoids
// per-vertex conversion.

import * as THREE from 'three'
import { Cartesian3, Cartesian4, Math as CesiumMath, Matrix4 } from 'cesium'
import { Reader } from './reader.js'
import { buildScene, setTextureFlipY } from './sceneBuilder.js'
import { DatabasePager } from './databasePager.js'
import { loadModelMetadata, createEnuFrame } from './metadata.js'

const MATERIAL_MAPS = ['map', 'alphaMap', 'emissiveMap', 'normalMap', 'specularMap']

export function osgbAssetUrl(path) {
  const base = (import.meta.env && import.meta.env.BASE_URL) || '/'
  return `${base.replace(/\/?$/, '/')}${path.replace(/^\//, '')}`
}

export class OsgbViewer {
  constructor(viewer, container, options = {}) {
    this.viewer = viewer
    this.container = container
    this.modelUrl = options.modelUrl || osgbAssetUrl('osgb/data/Tile_1/Tile_1.osgb')
    this.metadataUrl = options.metadataUrl || osgbAssetUrl('osgb/data/metadata.xml')
    this.originHeight = Number(options.originHeight) || 0

    this.flipY = true
    this.ready = false
    this.disposed = false
    this.visible = true
    this.groundOffset = 0

    this.frame = null
    this.reader = null
    this.builder = null
    this.pager = null
    this.pagerOptions = null

    this.modelCenter = new THREE.Vector3()
    this.modelRadius = 1
    this.modelCenterECEF = null

    this.renderer = null
    this.scene = null
    this.camera = null
    this.modelRoot = null
    this.removePostRender = null
    this.observer = null

    this.hudTime = performance.now()
    this.hudFrames = 0
    this.fps = 0

    this._localPos = new Cartesian3()
    this._localDir = new Cartesian3()
    this._localUp = new Cartesian3()
    this._dir = new THREE.Vector3()
    this._up = new THREE.Vector3()
    this._right = new THREE.Vector3()
    this._back = new THREE.Vector3()
    this._basis = new THREE.Matrix4()
    this._v0 = new THREE.Vector3()
    this._v1 = new THREE.Vector3()
    this._v2 = new THREE.Vector3()
    this._ab = new THREE.Vector3()
    this._ac = new THREE.Vector3()
    this._cross = new THREE.Vector3()

    this._onPostRender = () => this.renderFrame()
    this._onResize = () => this.resize()
  }

  async init() {
    const meta = await loadModelMetadata(this.metadataUrl)
    if (this.disposed) return
    this.meta = meta
    this.frame = createEnuFrame(meta, this.originHeight)

    this.createOverlay()

    this.reader = await Reader.create()
    if (this.disposed) return
    const ir = await this.reader.readUrl(this.modelUrl)
    if (!ir) throw new Error(`failed to read ${this.modelUrl}`)

    this.builder = await buildScene(ir, { baseUrl: this.modelUrl, flipY: this.flipY })
    if (this.disposed) return
    if (!this.builder.root) throw new Error('the OSGB file produced an empty scene')

    this.modelRoot.add(this.builder.root)
    this.groundOffset = this.alignToGround()

    this.pagerOptions = { baseUrl: this.modelUrl, flipY: this.flipY }
    this.pager = new DatabasePager(this.reader, {
      ratio: 0.25,
      useOsgRange: true,
      maxConcurrent: 4,
      maxPerFrame: 2,
      builderOptions: this.pagerOptions
    })
    this.pager.register(this.builder.root)

    this.computeBounds()
    this.frameView()
    this.ready = true
    this.removePostRender = this.viewer.scene.postRender.addEventListener(this._onPostRender)
    this.renderFrame()
  }

  createOverlay() {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace
    const canvas = renderer.domElement
    Object.assign(canvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      zIndex: '5',
      pointerEvents: 'none'
    })
    this.container.appendChild(canvas)

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 50000)
    const modelRoot = new THREE.Group()
    scene.add(modelRoot)

    scene.add(new THREE.AmbientLight(0xffffff, 1.6))
    const key = new THREE.DirectionalLight(0xffffff, 1.4)
    key.position.set(0.4, -0.6, 0.9)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xffffff, 0.5)
    fill.position.set(-0.7, 0.5, 0.4)
    scene.add(fill)

    this.renderer = renderer
    this.scene = scene
    this.camera = camera
    this.modelRoot = modelRoot

    this.resize()
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(this._onResize)
      this.observer.observe(this.container)
    } else {
      window.addEventListener('resize', this._onResize)
    }
  }

  resize() {
    if (!this.renderer || this.disposed) return
    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    this.renderer.setSize(width, height, false)
    if (this.camera) this.camera.aspect = width / height
    if (this.camera) this.camera.updateProjectionMatrix()
  }

  alignToGround() {
    this.modelRoot.position.set(0, 0, 0)
    this.modelRoot.updateMatrixWorld(true)

    let groundZ = this.estimateGroundZ()
    if (groundZ === null) {
      const box = new THREE.Box3().setFromObject(this.modelRoot)
      if (box.isEmpty() || !Number.isFinite(box.min.z)) return 0
      groundZ = box.min.z
    }

    const offset = -groundZ
    this.modelRoot.position.z = offset
    this.modelRoot.updateMatrixWorld(true)
    return offset
  }

  // The lowest vertex is not the ground: photogrammetry databases often carry a
  // few degenerate triangles below the real surface. Estimate it from the
  // triangle-area distribution and take the 5% area quantile.
  estimateGroundZ() {
    const BIN = 0.5
    const bins = new Map()
    let total = 0

    this.modelRoot.traverse((n) => {
      if (!n.isMesh || !n.geometry) return
      const position = n.geometry.attributes.position
      if (!position) return
      const index = n.geometry.index
      const count = index ? index.count : position.count
      for (let i = 0; i + 2 < count; i += 3) {
        const a = index ? index.getX(i) : i
        const b = index ? index.getX(i + 1) : i + 1
        const c = index ? index.getX(i + 2) : i + 2

        this._v0.fromBufferAttribute(position, a).applyMatrix4(n.matrixWorld)
        this._v1.fromBufferAttribute(position, b).applyMatrix4(n.matrixWorld)
        this._v2.fromBufferAttribute(position, c).applyMatrix4(n.matrixWorld)

        this._ab.subVectors(this._v1, this._v0)
        this._ac.subVectors(this._v2, this._v0)
        const area = this._cross.crossVectors(this._ab, this._ac).length() * 0.5
        if (!(area > 1e-6)) continue

        const key = Math.round(((this._v0.z + this._v1.z + this._v2.z) / 3) / BIN)
        bins.set(key, (bins.get(key) || 0) + area)
        total += area
      }
    })

    if (!total) return null
    const keys = Array.from(bins.keys()).sort((a, b) => a - b)
    const wanted = total * 0.05
    let accumulated = 0
    for (const key of keys) {
      accumulated += bins.get(key)
      if (accumulated >= wanted) return key * BIN
    }
    return keys[keys.length - 1] * BIN
  }

  computeBounds() {
    this.modelRoot.updateMatrixWorld(true)

    let center = null
    let radius = 0
    const box = new THREE.Box3().setFromObject(this.modelRoot)
    if (!box.isEmpty()) {
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      center = sphere.center
      radius = sphere.radius
    } else if (this.builder && this.builder.bounds && this.builder.bounds.radius > 0) {
      center = this.builder.bounds.center.clone()
      center.z += this.groundOffset
      radius = this.builder.bounds.radius
    }

    this.modelCenter.copy(center || new THREE.Vector3())
    this.modelRadius = Math.max(radius || 1, 0.01)
    this.modelCenterECEF = Matrix4.multiplyByPoint(
      this.frame.enuToEcef,
      new Cartesian3(this.modelCenter.x, this.modelCenter.y, this.modelCenter.z),
      new Cartesian3()
    )
  }

  frameView() {
    this.setEnuView(this.modelRadius * 2.4, 25, -35)
  }

  globeView() {
    this.setEnuView(Math.max(this.modelRadius * 100, 8000), 20, -45)
  }

  setEnuView(range, headingDeg, pitchDeg) {
    if (!this.modelCenterECEF || !this.viewer || this.viewer.isDestroyed()) return

    const heading = CesiumMath.toRadians(headingDeg)
    const elevation = CesiumMath.toRadians(-pitchDeg)
    const local = new Cartesian3(
      this.modelCenter.x + Math.sin(heading) * Math.cos(elevation) * range,
      this.modelCenter.y + Math.cos(heading) * Math.cos(elevation) * range,
      this.modelCenter.z + Math.sin(elevation) * range
    )
    const position = Matrix4.multiplyByPoint(this.frame.enuToEcef, local, new Cartesian3())

    const direction = Cartesian3.normalize(
      Cartesian3.subtract(this.modelCenterECEF, position, new Cartesian3()),
      new Cartesian3()
    )
    const up4 = Matrix4.getColumn(this.frame.enuToEcef, 2, new Cartesian4())
    const up = new Cartesian3(up4.x, up4.y, up4.z)

    this.viewer.camera.setView({ destination: position, orientation: { direction, up } })
  }

  renderFrame() {
    if (this.disposed || !this.ready || !this.visible || !this.viewer || this.viewer.isDestroyed()) return
    this.syncCameraFromCesium()
    this.modelRoot.updateMatrixWorld(true)
    if (this.pager) this.pager.update(this.camera)
    this.renderer.render(this.scene, this.camera)
    this.tickFps()
  }

  tickFps() {
    const now = performance.now()
    this.hudFrames += 1
    if (now - this.hudTime >= 500) {
      this.fps = (this.hudFrames * 1000) / (now - this.hudTime)
      this.hudTime = now
      this.hudFrames = 0
    }
  }

  syncCameraFromCesium() {
    const cam = this.viewer.camera
    if (!cam.frustum || typeof cam.frustum.fovy !== 'number') return

    Matrix4.multiplyByPoint(this.frame.ecefToEnu, cam.positionWC, this._localPos)
    Matrix4.multiplyByPointAsVector(this.frame.ecefToEnu, cam.directionWC, this._localDir)
    Matrix4.multiplyByPointAsVector(this.frame.ecefToEnu, cam.upWC, this._localUp)

    this.camera.position.set(this._localPos.x, this._localPos.y, this._localPos.z)
    this._dir.set(this._localDir.x, this._localDir.y, this._localDir.z).normalize()
    this._up.set(this._localUp.x, this._localUp.y, this._localUp.z).normalize()

    this._right.crossVectors(this._dir, this._up).normalize()
    this._up.crossVectors(this._right, this._dir).normalize()
    this._back.copy(this._dir).negate()
    this._basis.makeBasis(this._right, this._up, this._back)
    this.camera.quaternion.setFromRotationMatrix(this._basis)

    const width = Math.max(1, this.container.clientWidth)
    const height = Math.max(1, this.container.clientHeight)
    this.camera.aspect = width / height
    this.camera.fov = CesiumMath.toDegrees(cam.frustum.fovy)
    this.camera.near = Math.max(cam.frustum.near, 0.5)
    this.camera.far = Math.min(cam.frustum.far, 50000)
    this.camera.updateProjectionMatrix()
    this.camera.updateMatrixWorld(true)
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert()
  }

  setVisible(visible) {
    this.visible = !!visible
    if (this.renderer) this.renderer.domElement.style.display = visible ? 'block' : 'none'
  }

  setUseOsgRange(useOsgRange) {
    if (this.pager) this.pager.useOsgRange = useOsgRange
  }

  setFlipTexture(mirror) {
    this.flipY = !mirror
    setTextureFlipY(this.flipY)
    if (this.pagerOptions) this.pagerOptions.flipY = this.flipY
  }

  getStats() {
    const info = this.sceneInfo()
    const stats = (this.pager && this.pager.stats) || {}
    let geo = null
    if (this.modelCenterECEF) {
      const carto = this.viewer && !this.viewer.isDestroyed()
        ? this.viewer.scene.globe.ellipsoid.cartesianToCartographic(this.modelCenterECEF)
        : null
      if (carto) {
        geo = {
          lon: CesiumMath.toDegrees(carto.longitude),
          lat: CesiumMath.toDegrees(carto.latitude),
          height: carto.height
        }
      }
    }
    return {
      fps: this.fps,
      meshes: info.meshes,
      triangles: info.triangles,
      srs: this.meta ? this.meta.srs : '',
      groundOffset: this.groundOffset,
      eyeHeight: this.viewer && !this.viewer.isDestroyed() ? this.viewer.camera.positionCartographic.height : 0,
      geo,
      pager: {
        loaded: stats.loaded || 0,
        pending: stats.pending || 0,
        queued: stats.queued || 0,
        cacheSize: stats.cacheSize || 0,
        cacheBytes: stats.cacheBytes || 0,
        cacheHits: stats.cacheHits || 0
      }
    }
  }

  sceneInfo() {
    let meshes = 0
    let triangles = 0
    if (!this.modelRoot) return { meshes, triangles }
    this.modelRoot.traverse((n) => {
      if (!n.isMesh || !n.geometry) return
      meshes += 1
      const index = n.geometry.index
      const position = n.geometry.attributes.position
      triangles += index ? index.count / 3 : (position ? position.count / 3 : 0)
    })
    return { meshes, triangles: Math.round(triangles) }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.viewer && !this.viewer.isDestroyed() && typeof this.removePostRender === 'function') {
      this.removePostRender()
    }
    this.removePostRender = null
    if (this.observer) this.observer.disconnect()
    else window.removeEventListener('resize', this._onResize)

    if (this.modelRoot) disposeTree(this.modelRoot)
    if (this.renderer) {
      this.renderer.dispose()
      if (this.renderer.domElement && this.renderer.domElement.parentNode) {
        this.renderer.domElement.parentNode.removeChild(this.renderer.domElement)
      }
    }
    this.pager = null
    this.builder = null
    this.reader = null
    this.renderer = null
    this.scene = null
    this.camera = null
    this.modelRoot = null
  }
}

function disposeTree(root) {
  root.traverse((n) => {
    if (n.geometry) n.geometry.dispose()
    const materials = Array.isArray(n.material) ? n.material : [n.material]
    for (const material of materials) {
      if (!material) continue
      for (const slot of MATERIAL_MAPS) {
        if (material[slot] && typeof material[slot].dispose === 'function') material[slot].dispose()
      }
      material.dispose()
    }
  })
}
