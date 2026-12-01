import * as THREE from 'three'
import {
  buildContourSegments,
  brushCenterHeight,
  metersPerDegLng,
  niceContourInterval,
  smoothstep,
  terrainDeltaColor,
  terrainVertexColor,
  type TerrainGrid,
  type TerrainLngLat
} from './terrainCore'

const METERS_PER_DEG_LAT = 111319.49079327358

export interface TerrainViewAnchor {
  lon: number
  lat: number
  height: number
}

export interface TerrainViewOptions {
  waterLevel?: number | null
  contourVisible?: boolean
  contourInterval?: number
}

/**
 * 把编辑格网渲染成 Three.js 网格，并叠加水面、等高线与笔刷光标。
 * 网格顶点按 ENU（东-上-北）局部坐标组织：three.x = east，three.y = up，three.z = -north。
 */
export class TerrainMeshView {
  readonly group = new THREE.Group()

  private anchor: TerrainViewAnchor
  private grid: TerrainGrid | null = null
  private polygon: TerrainLngLat[] = []
  private surface: THREE.Mesh | null = null
  private surfaceGeometry: THREE.BufferGeometry | null = null
  private surfacePositions: Float32Array | null = null
  private surfaceColors: Float32Array | null = null
  private surfaceUvs: Float32Array | null = null
  private surfaceMap: THREE.Texture | null = null
  private alphaTexture: THREE.Texture | null = null
  private water: THREE.Mesh | null = null
  private contour: THREE.LineSegments | null = null
  private boundary: THREE.LineLoop | null = null
  private cursor: THREE.Group | null = null
  private waterLevel: number | null = null
  private contourVisible = true
  private contourInterval = 0

  constructor(parent: THREE.Object3D, anchor: TerrainViewAnchor, options: TerrainViewOptions = {}) {
    this.anchor = { ...anchor }
    this.waterLevel = options.waterLevel ?? null
    this.contourVisible = options.contourVisible ?? true
    this.contourInterval = options.contourInterval ?? 0
    this.group.name = 'terrain-rebuild'
    parent.add(this.group)
  }

  setAnchor(anchor: TerrainViewAnchor): void {
    this.anchor = { ...anchor }
  }

  /** 重建整个编辑块（格网几何变化时调用） */
  build(grid: TerrainGrid, polygon: TerrainLngLat[]): void {
    this.grid = grid
    this.polygon = polygon
    this.disposeSurface()
    this.buildSurface(grid)
    this.buildAlphaTexture(grid)
    this.updateSurface()
    this.updateBoundary(grid, polygon)
    this.refreshWater()
    this.refreshContours()
  }

  /** 挂上影像贴图；传 null 时退回顶点色高程配色 */
  setSurfaceTexture(texture: THREE.Texture | null): void {
    this.surfaceMap = texture
    const material = this.surface?.material as THREE.MeshBasicMaterial | undefined
    if (material) {
      material.map = texture
      material.needsUpdate = true
    }
    this.updateSurface()
  }

  getSurfaceMesh(): THREE.Mesh | null {
    return this.surface
  }

  private buildSurface(grid: TerrainGrid): void {
    const geometry = new THREE.BufferGeometry()
    const positions = new Float32Array(grid.vertexCount * 3)
    const colors = new Float32Array(grid.vertexCount * 3)
    const uvs = new Float32Array(grid.vertexCount * 2)
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))

    const indices: number[] = []
    const stride = grid.stride
    for (let row = 0; row < grid.segments; row++) {
      for (let col = 0; col < grid.segments; col++) {
        const a = row * stride + col
        const b = a + 1
        const c = a + stride
        const d = c + 1
        // 整块矩形都铺面：编辑区外围的顶点高度等于原始地形，
        // 与剪裁洞口的边缘严丝合缝，不会在编辑区外沿留下一圈空隙。
        indices.push(a, b, c, b, d, c)
      }
    }
    geometry.setIndex(indices)

    const material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      map: this.surfaceMap,
      alphaMap: this.alphaTexture,
      transparent: true,
      alphaTest: 0.02,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'terrain-rebuild-surface'
    mesh.renderOrder = 2

    this.surfaceGeometry = geometry
    this.surfacePositions = positions
    this.surfaceColors = colors
    this.surfaceUvs = uvs
    this.surface = mesh
    this.group.add(mesh)
  }

  /** 边缘羽化：编辑区外圈渐渐透明，叠在保留的 Cesium 地形上，避免生硬接缝 */
  private buildAlphaTexture(grid: TerrainGrid): void {
    this.alphaTexture?.dispose()
    this.alphaTexture = null
    if (typeof document === 'undefined') return
    const b = grid.bounds
    const inner = grid.innerBounds ?? b
    const insetU = (inner.minLng - b.minLng) / (b.maxLng - b.minLng)
    const insetV = (inner.minLat - b.minLat) / (b.maxLat - b.minLat)
    if (!(insetU > 0.001) || !(insetV > 0.001)) return

    const size = 128
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const image = ctx.createImageData(size, size)
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) / size
      const dv = Math.min(v, 1 - v) / insetV
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) / size
        const du = Math.min(u, 1 - u) / insetU
        const a = Math.round(smoothstep(Math.min(1, Math.min(du, dv))) * 255)
        const offset = (y * size + x) * 4
        image.data[offset] = a
        image.data[offset + 1] = a
        image.data[offset + 2] = a
        image.data[offset + 3] = 255
      }
    }
    ctx.putImageData(image, 0, 0)
    const texture = new THREE.CanvasTexture(canvas)
    texture.needsUpdate = true
    this.alphaTexture = texture
    const material = this.surface?.material as THREE.MeshBasicMaterial | undefined
    if (material) {
      material.alphaMap = texture
      material.needsUpdate = true
    }
  }

  /** 按当前高度场刷新顶点坐标与颜色 */
  updateSurface(): void {
    const grid = this.grid
    const positions = this.surfacePositions
    const colors = this.surfaceColors
    const uvs = this.surfaceUvs
    if (!grid || !positions || !colors || !uvs || !this.surfaceGeometry) return

    let min = Infinity
    let max = -Infinity
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      const h = grid.current[i]
      if (h < min) min = h
      if (h > max) max = h
    }
    if (!Number.isFinite(min)) {
      min = 0
      max = 1
    }
    const span = Math.max(1, max - min)
    const textured = this.surfaceMap !== null
    const width = grid.bounds.maxLng - grid.bounds.minLng
    const height = grid.bounds.maxLat - grid.bounds.minLat
    const stride = grid.stride
    for (let row = 0; row < stride; row++) {
      for (let col = 0; col < stride; col++) {
        const i = row * stride + col
        const lng = grid.bounds.minLng + col * grid.dLng
        const lat = grid.bounds.minLat + row * grid.dLat
        const h = grid.current[i]
        const p = this.toLocal(lng, lat, h)
        positions[i * 3] = p.x
        positions[i * 3 + 1] = p.y + 0.25
        positions[i * 3 + 2] = p.z
        uvs[i * 2] = (lng - grid.bounds.minLng) / width
        uvs[i * 2 + 1] = (lat - grid.bounds.minLat) / height

        const underwater = this.waterLevel !== null && h < this.waterLevel
        const color = textured
          ? terrainDeltaColor(h - grid.base[i], this.hash(row, col), underwater)
          : terrainVertexColor((max - h) / span, this.hash(row, col), underwater)
        let shade = 1
        if (textured) {
          const edited = Math.min(1, Math.abs(h - grid.base[i]) / 3)
          if (edited > 0) {
            const above = row > 0 ? i - stride : i
            const below = row < stride - 1 ? i + stride : i
            const left = col > 0 ? i - 1 : i
            const right = col < stride - 1 ? i + 1 : i
            const dhx = (grid.current[right] - grid.current[left]) / (2 * grid.cellSize)
            const dhz = (grid.current[below] - grid.current[above]) / (2 * grid.cellSize)
            const slope = Math.hypot(dhx, dhz)
            shade = 1 - Math.min(0.34, slope * 0.3) * edited
          }
        }
        colors[i * 3] = color[0] * shade
        colors[i * 3 + 1] = color[1] * shade
        colors[i * 3 + 2] = color[2] * shade
      }
    }

    const posAttr = this.surfaceGeometry.getAttribute('position') as THREE.BufferAttribute
    const colorAttr = this.surfaceGeometry.getAttribute('color') as THREE.BufferAttribute
    const uvAttr = this.surfaceGeometry.getAttribute('uv') as THREE.BufferAttribute
    posAttr.needsUpdate = true
    colorAttr.needsUpdate = true
    uvAttr.needsUpdate = true
    this.surfaceGeometry.computeBoundingSphere()
  }

  private hash(row: number, col: number): number {
    let h = Math.imul(row + 1, 374761393) + Math.imul(col + 1, 668265263)
    h = (h ^ (h >>> 13)) * 1274126177
    h = h ^ (h >>> 16)
    return (h >>> 0) / 4294967295
  }

  setWaterLevel(level: number | null): void {
    this.waterLevel = level
    this.refreshWater()
    this.updateSurface()
  }

  getWaterLevel(): number | null {
    return this.waterLevel
  }

  setContourVisible(visible: boolean): void {
    this.contourVisible = visible
    if (this.contour) this.contour.visible = visible
  }

  setContourInterval(interval: number): void {
    this.contourInterval = interval
    this.refreshContours()
  }

  /** 根据水面高度重建水面网格 */
  refreshWater(): void {
    this.disposeWater()
    const grid = this.grid
    const level = this.waterLevel
    if (!grid || level === null || Number.isNaN(level)) return

    const stride = grid.stride
    const positions = new Float32Array(grid.vertexCount * 3)
    for (let row = 0; row < stride; row++) {
      const lat = grid.bounds.minLat + row * grid.dLat
      for (let col = 0; col < stride; col++) {
        const lng = grid.bounds.minLng + col * grid.dLng
        const i = row * stride + col
        const p = this.toLocal(lng, lat, level)
        positions[i * 3] = p.x
        positions[i * 3 + 1] = p.y + 0.15
        positions[i * 3 + 2] = p.z
      }
    }

    const indices: number[] = []
    for (let row = 0; row < grid.segments; row++) {
      for (let col = 0; col < grid.segments; col++) {
        const a = row * stride + col
        const b = a + 1
        const c = a + stride
        const d = c + 1
        if (!grid.inside[a] || !grid.inside[b] || !grid.inside[c] || !grid.inside[d]) continue
        if (
          grid.current[a] >= level ||
          grid.current[b] >= level ||
          grid.current[c] >= level ||
          grid.current[d] >= level
        ) {
          continue
        }
        indices.push(a, b, c, b, d, c)
      }
    }
    if (!indices.length) return

    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geometry.setIndex(indices)
    geometry.computeVertexNormals()
    const material = new THREE.MeshStandardMaterial({
      color: 0x1f8fc6,
      transparent: true,
      opacity: 0.82,
      roughness: 0.16,
      metalness: 0.32,
      side: THREE.DoubleSide,
      depthWrite: false
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = 'terrain-rebuild-water'
    mesh.renderOrder = 3
    this.water = mesh
    this.group.add(mesh)
  }

  /** 重建等高线 */
  refreshContours(): void {
    this.disposeContours()
    const grid = this.grid
    if (!grid) return
    if (!this.contourVisible) return

    let min = Infinity
    let max = -Infinity
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      if (grid.current[i] < min) min = grid.current[i]
      if (grid.current[i] > max) max = grid.current[i]
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return
    const interval = this.contourInterval > 0 ? this.contourInterval : niceContourInterval(max - min)
    const segments = buildContourSegments(grid, interval)
    if (!segments.length) return

    const positions = new Float32Array(segments.length * 6)
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]
      const level = seg.level
      const a = this.toLocal(seg.a.lng, seg.a.lat, level)
      const b = this.toLocal(seg.b.lng, seg.b.lat, level)
      positions[i * 6] = a.x
      positions[i * 6 + 1] = a.y + 0.55
      positions[i * 6 + 2] = a.z
      positions[i * 6 + 3] = b.x
      positions[i * 6 + 4] = b.y + 0.55
      positions[i * 6 + 5] = b.z
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const material = new THREE.LineBasicMaterial({
      color: 0xffe08a,
      transparent: true,
      opacity: 0.72,
      depthTest: true
    })
    const lines = new THREE.LineSegments(geometry, material)
    lines.name = 'terrain-rebuild-contour'
    lines.renderOrder = 4
    this.contour = lines
    this.group.add(lines)
  }

  private updateBoundary(grid: TerrainGrid, polygon: TerrainLngLat[]): void {
    if (this.boundary) {
      this.boundary.geometry.dispose()
      ;(this.boundary.material as THREE.Material).dispose()
      this.group.remove(this.boundary)
      this.boundary = null
    }
    if (polygon.length < 3) return
    const points: THREE.Vector3[] = []
    const stepsPerEdge = 24
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]
      const b = polygon[(i + 1) % polygon.length]
      for (let s = 0; s < stepsPerEdge; s++) {
        const t = s / stepsPerEdge
        const lng = a.lng + (b.lng - a.lng) * t
        const lat = a.lat + (b.lat - a.lat) * t
        const h = brushCenterHeight(grid, lng, lat, grid.base)
        const p = this.toLocal(lng, lat, h)
        p.y += 2.5
        points.push(p)
      }
    }
    const geometry = new THREE.BufferGeometry().setFromPoints(points)
    const material = new THREE.LineBasicMaterial({ color: 0x7fe3ff, transparent: true, opacity: 0.95 })
    const line = new THREE.LineLoop(geometry, material)
    line.name = 'terrain-rebuild-boundary'
    line.renderOrder = 5
    this.boundary = line
    this.group.add(line)
  }

  /** 更新笔刷光标（跟随地表起伏） */
  updateCursor(lng: number, lat: number, radius: number): void {
    const grid = this.grid
    if (!grid) return
    const group = this.ensureCursor()
    const ring = group.children[0] as THREE.LineLoop
    const disc = group.children[1] as THREE.Mesh
    const ringAttr = ring.geometry.getAttribute('position') as THREE.BufferAttribute
    const segments = ringAttr.count
    const mLng = metersPerDegLng(lat)
    const lift = 1.6

    const put = (attr: THREE.BufferAttribute, index: number, angle: number, scale = 1) => {
      const dlng = (Math.cos(angle) * radius * scale) / mLng
      const dlat = (Math.sin(angle) * radius * scale) / METERS_PER_DEG_LAT
      const h = brushCenterHeight(grid, lng + dlng, lat + dlat)
      const p = this.toLocal(lng + dlng, lat + dlat, h)
      attr.array[index * 3] = p.x
      attr.array[index * 3 + 1] = p.y + lift
      attr.array[index * 3 + 2] = p.z
    }

    for (let i = 0; i < segments; i++) put(ringAttr, i, (i / segments) * Math.PI * 2)
    const discAttr = disc.geometry.getAttribute('position') as THREE.BufferAttribute
    discAttr.array[0] = 0
    discAttr.array[1] = 0
    discAttr.array[2] = 0
    const center = this.toLocal(lng, lat, brushCenterHeight(grid, lng, lat))
    discAttr.array[0] = center.x
    discAttr.array[1] = center.y + lift
    discAttr.array[2] = center.z
    for (let i = 0; i < segments; i++) put(discAttr, i + 1, (i / segments) * Math.PI * 2)
    ringAttr.needsUpdate = true
    discAttr.needsUpdate = true
    ring.geometry.computeBoundingSphere()
    disc.geometry.computeBoundingSphere()
    group.visible = true
  }

  hideCursor(): void {
    if (this.cursor) this.cursor.visible = false
  }

  private ensureCursor(): THREE.Group {
    if (this.cursor) return this.cursor
    const segments = 96
    const ringGeometry = new THREE.BufferGeometry()
    ringGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(segments * 3), 3))
    const ring = new THREE.LineLoop(
      ringGeometry,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false })
    )
    ring.renderOrder = 900

    const discGeometry = new THREE.BufferGeometry()
    discGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array((segments + 1) * 3), 3))
    const discIndices: number[] = []
    for (let i = 0; i < segments; i++) discIndices.push(0, i + 1, ((i + 1) % segments) + 1)
    discGeometry.setIndex(discIndices)
    const disc = new THREE.Mesh(
      discGeometry,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.12,
        depthTest: false,
        side: THREE.DoubleSide
      })
    )
    disc.renderOrder = 899

    const group = new THREE.Group()
    group.name = 'terrain-rebuild-cursor'
    group.add(ring)
    group.add(disc)
    group.visible = false
    this.cursor = group
    this.group.add(group)
    return group
  }

  toLocal(lng: number, lat: number, height: number): THREE.Vector3 {
    const east = (lng - this.anchor.lon) * metersPerDegLng(this.anchor.lat)
    const north = (lat - this.anchor.lat) * METERS_PER_DEG_LAT
    const up = height - this.anchor.height
    return new THREE.Vector3(east, up, -north)
  }

  /** 把本地坐标反算成经纬度 */
  toLngLat(local: THREE.Vector3): TerrainLngLat {
    const lng = this.anchor.lon + local.x / metersPerDegLng(this.anchor.lat)
    const lat = this.anchor.lat + -local.z / METERS_PER_DEG_LAT
    return { lng, lat }
  }

  private disposeSurface(): void {
    if (this.surface) {
      this.surfaceGeometry?.dispose()
      ;(this.surface.material as THREE.Material).dispose()
      this.group.remove(this.surface)
    }
    this.surface = null
    this.surfaceGeometry = null
    this.surfacePositions = null
    this.surfaceColors = null
    this.surfaceUvs = null
    this.alphaTexture?.dispose()
    this.alphaTexture = null
  }

  private disposeWater(): void {
    if (this.water) {
      this.water.geometry.dispose()
      ;(this.water.material as THREE.Material).dispose()
      this.group.remove(this.water)
    }
    this.water = null
  }

  private disposeContours(): void {
    if (this.contour) {
      this.contour.geometry.dispose()
      ;(this.contour.material as THREE.Material).dispose()
      this.group.remove(this.contour)
    }
    this.contour = null
  }

  dispose(): void {
    this.disposeSurface()
    this.disposeWater()
    this.disposeContours()
    if (this.boundary) {
      this.boundary.geometry.dispose()
      ;(this.boundary.material as THREE.Material).dispose()
      this.group.remove(this.boundary)
      this.boundary = null
    }
    if (this.cursor) {
      this.cursor.traverse((child) => {
        const mesh = child as THREE.Mesh
        if (mesh.geometry) mesh.geometry.dispose()
        const material = (mesh as unknown as { material?: THREE.Material }).material
        if (material) material.dispose()
      })
      this.group.remove(this.cursor)
      this.cursor = null
    }
    this.group.removeFromParent()
    this.grid = null
  }
}
