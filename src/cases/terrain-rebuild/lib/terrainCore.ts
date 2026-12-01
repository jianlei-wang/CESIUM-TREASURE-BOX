/**
 * 地形重建的纯几何工具。
 *
 * 参考 cesium_dev_kit 的 TerrainEdit 实现思路：Cesium 的 terrainProvider 只读，
 * 无法直接改写地形。因此这里先对真实地形采样得到基准高度场，再用一张规则网格
 * 覆盖编辑区，在网格顶点上做开挖 / 堆高 / 整平 / 平滑，从而实现在地球上“重建地形”。
 *
 * 本文件不依赖 Cesium / Three.js，只做与渲染无关的计算：
 * 多边形判定、编辑格网生成、高度形变、台阶量化、土方统计与等高线提取。
 */

/** 经纬度点（单位：度） */
export interface TerrainLngLat {
  lng: number
  lat: number
}

/** 经纬度包围盒 */
export interface TerrainBounds {
  minLng: number
  minLat: number
  maxLng: number
  maxLat: number
}

/** 编辑模式：下沉 / 抬升 / 平整 / 平滑（一次性形变） */
export type TerrainDeformMode = 'sink' | 'raise' | 'flatten' | 'smooth'

/** 笔刷模式：抬升 / 下沉 / 整平 / 平滑（连续涂抹） */
export type TerrainBrushMode = 'raise' | 'lower' | 'level' | 'smooth'

/** 生成编辑格网的参数 */
export interface TerrainGridOptions {
  /** 每边划分数（顶点数 = segments + 1），默认 64，范围 8~256 */
  segments?: number
  /** 包围盒外扩比例，默认 0.06 */
  padRatio?: number
  /** 边缘过渡宽度（米），默认取区域短边的 12%，至少 12 米 */
  slopeWidth?: number
  /** 是否填平多边形内部误判空洞，默认 true */
  fillHoles?: boolean
}

/** 一次地形编辑使用的规则格网 */
export interface TerrainGrid {
  segments: number
  stride: number
  bounds: TerrainBounds
  /** 未外扩的编辑区范围，用来作为裁剪洞口与羽化内边界 */
  innerBounds: TerrainBounds
  dLng: number
  dLat: number
  vertexCount: number
  /** 顶点是否落在多边形内部（1/0） */
  inside: Uint8Array
  /** 顶点到多边形边界的距离（米，内部为正） */
  distance: Float32Array
  /** 形变权重（0 在边界，1 在内圈） */
  weight: Float32Array
  /** 原始地形高度（米） */
  base: Float32Array
  /** 当前地形高度（米） */
  current: Float32Array
  /** 边缘过渡宽度（米） */
  slopeWidth: number
  /** 单元边长（米，近似值） */
  cellSize: number
  /** 单元面积（平方米） */
  cellArea: number
}

/** 一次性形变参数 */
export interface TerrainDeformOptions {
  mode?: TerrainDeformMode
  /** 下沉深度 / 抬升高度 / 平整偏移（米），默认 30 */
  depth?: number
  /** 台阶高度（米），0 表示平滑过渡 */
  stepHeight?: number
  /** 平整目标高度（米），不传时取内圈平均高度 */
  flattenHeight?: number
  /** 平滑迭代次数，默认 2 */
  smoothIterations?: number
}

/** 地形统计 */
export interface TerrainStats {
  area: number
  minHeight: number
  maxHeight: number
  /** 相对原始地形的挖方量（立方米，正值） */
  cutVolume: number
  /** 相对原始地形的填方量（立方米，正值） */
  fillVolume: number
  vertexCount: number
  cellSize: number
}

/** 笔刷参数 */
export interface TerrainBrushOptions {
  mode: TerrainBrushMode
  lng: number
  lat: number
  /** 笔刷半径（米），也是硬边界 */
  radius: number
  /** 向目标标高推进比例 0~1，默认 1 */
  strength?: number
  /** 平整核心占半径比例 0~1，默认 0.9 */
  hardness?: number
  /** 坑口不规则度 0~1，默认 0.28 */
  roughness?: number
  /** 一级台阶落差（米），默认 4 */
  maxDelta?: number
  /** 目标标高（米），不传则按落笔处自动取相邻台阶 */
  targetHeight?: number | null
  /** 本笔开始时的格网高度快照，配合 strokeLimit 使用 */
  strokeBase?: Float32Array | null
  /** 单点累计叠加次数上限，0 表示不限制 */
  strokeLimit?: number
}

/** 笔刷影响范围 */
export interface TerrainBrushImpact {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
  changed: number
  target: number
  gap: number
}

/** 等高线段（经纬度 + 标高） */
export interface TerrainContourSegment {
  a: TerrainLngLat
  b: TerrainLngLat
  level: number
}

const METERS_PER_DEG_LAT = 111319.49079327358

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/** 每经度 1 度对应的米数（随纬度收缩） */
export function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
}

export function smoothstep(t: number): number {
  const x = clamp(t, 0, 1)
  return x * x * (3 - 2 * x)
}

/** 以中心点和边长（米）生成矩形编辑范围 */
export function buildRectanglePolygon(center: TerrainLngLat, sizeMeters: number): TerrainLngLat[] {
  const half = Math.max(40, sizeMeters) / 2
  const dLat = half / METERS_PER_DEG_LAT
  const dLng = half / metersPerDegLng(center.lat)
  return [
    { lng: center.lng - dLng, lat: center.lat - dLat },
    { lng: center.lng + dLng, lat: center.lat - dLat },
    { lng: center.lng + dLng, lat: center.lat + dLat },
    { lng: center.lng - dLng, lat: center.lat + dLat }
  ]
}

/** 计算多边形包围盒 */
export function polygonBounds(polygon: TerrainLngLat[]): TerrainBounds {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  for (const p of polygon) {
    if (p.lng < minLng) minLng = p.lng
    if (p.lng > maxLng) maxLng = p.lng
    if (p.lat < minLat) minLat = p.lat
    if (p.lat > maxLat) maxLat = p.lat
  }
  return { minLng, minLat, maxLng, maxLat }
}

/** 射线法判断点是否在多边形内 */
export function pointInPolygon(lng: number, lat: number, polygon: TerrainLngLat[]): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].lng
    const yi = polygon[i].lat
    const xj = polygon[j].lng
    const yj = polygon[j].lat
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-18) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/** 点到多边形边界的最近距离（米） */
export function distanceToPolygon(lng: number, lat: number, polygon: TerrainLngLat[]): number {
  const mLng = metersPerDegLng(lat)
  let best = Infinity
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const ax = polygon[j].lng
    const ay = polygon[j].lat
    const bx = polygon[i].lng
    const by = polygon[i].lat
    const abx = (bx - ax) * mLng
    const aby = (by - ay) * METERS_PER_DEG_LAT
    const apx = (lng - ax) * mLng
    const apy = (lat - ay) * METERS_PER_DEG_LAT
    const denom = abx * abx + aby * aby
    const t = denom > 0 ? clamp((apx * abx + apy * aby) / denom, 0, 1) : 0
    const dx = apx - abx * t
    const dy = apy - aby * t
    const dist = Math.hypot(dx, dy)
    if (dist < best) best = dist
  }
  return best
}

/** 多边形面积（平方米） */
export function polygonArea(polygon: TerrainLngLat[]): number {
  if (polygon.length < 3) return 0
  const mLng = metersPerDegLng(polygon[0].lat)
  let sum = 0
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    sum += (polygon[j].lng - polygon[i].lng) * mLng * (polygon[j].lat + polygon[i].lat) * METERS_PER_DEG_LAT
  }
  return Math.abs(sum / 2)
}

/** 填平被多边形折返误判出来的内部空洞 */
function fillEnclosedHoles(inside: Uint8Array, stride: number): Uint8Array {
  const filled = new Uint8Array(inside.length)
  if (stride < 3) return filled
  const outside = new Uint8Array(inside.length)
  const queue = new Int32Array(inside.length)
  let head = 0
  let tail = 0
  const push = (index: number) => {
    if (inside[index] || outside[index]) return
    outside[index] = 1
    queue[tail++] = index
  }
  for (let col = 0; col < stride; col++) {
    push(col)
    push((stride - 1) * stride + col)
  }
  for (let row = 0; row < stride; row++) {
    push(row * stride)
    push(row * stride + stride - 1)
  }
  while (head < tail) {
    const index = queue[head++]
    const row = (index / stride) | 0
    const col = index - row * stride
    if (row > 0) push(index - stride)
    if (row < stride - 1) push(index + stride)
    if (col > 0) push(index - 1)
    if (col < stride - 1) push(index + 1)
  }
  for (let i = 0; i < inside.length; i++) {
    if (inside[i] || outside[i]) continue
    inside[i] = 1
    filled[i] = 1
  }
  return filled
}

/** 生成编辑格网（只算几何与权重，不含高度采样） */
export function buildTerrainGrid(polygon: TerrainLngLat[], options: TerrainGridOptions = {}): TerrainGrid {
  if (!polygon || polygon.length < 3) throw new Error('buildTerrainGrid: 至少需要 3 个顶点')
  const segments = Math.round(clamp(options.segments ?? 64, 8, 256))
  const padRatio = clamp(options.padRatio ?? 0.06, 0, 0.5)
  const stride = segments + 1
  const raw = polygonBounds(polygon)
  const padLng = (raw.maxLng - raw.minLng) * padRatio
  const padLat = (raw.maxLat - raw.minLat) * padRatio
  const bounds: TerrainBounds = {
    minLng: raw.minLng - padLng,
    maxLng: raw.maxLng + padLng,
    minLat: raw.minLat - padLat,
    maxLat: raw.maxLat + padLat
  }
  const dLng = (bounds.maxLng - bounds.minLng) / segments
  const dLat = (bounds.maxLat - bounds.minLat) / segments
  const centerLat = (bounds.minLat + bounds.maxLat) / 2
  const mx = metersPerDegLng(centerLat)
  const widthMeters = (bounds.maxLng - bounds.minLng) * mx
  const heightMeters = (bounds.maxLat - bounds.minLat) * METERS_PER_DEG_LAT
  const cellSize = Math.max(widthMeters, heightMeters) / segments
  const slopeWidth = clamp(
    options.slopeWidth ?? Math.max(12, Math.min(widthMeters, heightMeters) * 0.12),
    4,
    Math.max(4, Math.min(widthMeters, heightMeters) * 0.6)
  )

  const vertexCount = stride * stride
  const inside = new Uint8Array(vertexCount)
  const distance = new Float32Array(vertexCount)
  const weight = new Float32Array(vertexCount)

  for (let row = 0; row < stride; row++) {
    const lat = bounds.minLat + row * dLat
    for (let col = 0; col < stride; col++) {
      const lng = bounds.minLng + col * dLng
      const index = row * stride + col
      if (!pointInPolygon(lng, lat, polygon)) continue
      const dist = distanceToPolygon(lng, lat, polygon)
      inside[index] = 1
      distance[index] = dist
      weight[index] = smoothstep(dist / slopeWidth)
    }
  }

  if (options.fillHoles !== false) {
    const filled = fillEnclosedHoles(inside, stride)
    for (let i = 0; i < vertexCount; i++) {
      if (!filled[i]) continue
      distance[i] = slopeWidth
      weight[i] = 1
    }
  }

  return {
    segments,
    stride,
    bounds,
    innerBounds: raw,
    dLng,
    dLat,
    vertexCount,
    inside,
    distance,
    weight,
    base: new Float32Array(vertexCount),
    current: new Float32Array(vertexCount),
    slopeWidth,
    cellSize,
    cellArea: cellSize * cellSize
  }
}

/** 取格网某个顶点的经纬度 */
export function gridLngLat(grid: TerrainGrid, index: number): TerrainLngLat {
  const row = Math.floor(index / grid.stride)
  const col = index % grid.stride
  return {
    lng: grid.bounds.minLng + col * grid.dLng,
    lat: grid.bounds.minLat + row * grid.dLat
  }
}

/** 内圈（权重 >= 0.85）的高度范围与平均值 */
export function innerHeightRange(
  grid: TerrainGrid,
  heights: Float32Array = grid.current
): { min: number; max: number; average: number } {
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let count = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (grid.weight[i] < 0.85) continue
    const h = heights[i]
    if (h < min) min = h
    if (h > max) max = h
    sum += h
    count++
  }
  if (!count) return { min: 0, max: 0, average: 0 }
  return { min, max, average: sum / count }
}

/** 内圈平均高度，作为“平整”的默认目标 */
export function innerAverageHeight(grid: TerrainGrid, heights: Float32Array): number {
  let sum = 0
  let count = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (grid.weight[i] < 0.85) continue
    sum += heights[i]
    count++
  }
  if (count === 0) {
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      sum += heights[i]
      count++
    }
  }
  return count ? sum / count : 0
}

/** 3x3 均值模糊，用于平滑模式 */
function blurHeights(grid: TerrainGrid, heights: Float32Array): Float32Array {
  const { stride } = grid
  const out = new Float32Array(heights)
  for (let row = 1; row < stride - 1; row++) {
    for (let col = 1; col < stride - 1; col++) {
      const index = row * stride + col
      if (!grid.inside[index]) continue
      let sum = 0
      let count = 0
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nIndex = (row + dr) * stride + (col + dc)
          if (!grid.inside[nIndex]) continue
          sum += heights[nIndex]
          count++
        }
      }
      if (count) out[index] = sum / count
    }
  }
  return out
}

/** 按一次性形变参数计算新的高度场（不修改传入格网） */
export function deformTerrain(grid: TerrainGrid, options: TerrainDeformOptions = {}): Float32Array {
  const mode = options.mode ?? 'sink'
  const depth = Math.abs(options.depth ?? 30)
  const flattenOffset = options.depth ?? 0
  const stepHeight = Math.max(0, options.stepHeight ?? 0)
  const next = new Float32Array(grid.current)

  if (mode === 'smooth') {
    const iterations = Math.max(1, Math.round(options.smoothIterations ?? 2))
    const current = new Float32Array(grid.current)
    for (let k = 0; k < iterations; k++) {
      const blurred = blurHeights(grid, current)
      for (let i = 0; i < grid.vertexCount; i++) {
        const w = grid.weight[i]
        if (w <= 0) continue
        current[i] = current[i] * (1 - w * 0.85) + blurred[i] * (w * 0.85)
      }
    }
    return current
  }

  const flattenHeight = options.flattenHeight ?? innerAverageHeight(grid, grid.current)

  for (let i = 0; i < grid.vertexCount; i++) {
    const w = grid.weight[i]
    if (w <= 0) continue
    const origin = grid.current[i]
    let target = origin
    if (mode === 'raise') {
      target = origin + depth * w
    } else if (mode === 'flatten') {
      target = origin + (flattenHeight + flattenOffset - origin) * w
    } else {
      target = origin - depth * w
    }
    if (stepHeight > 0) {
      const diff = target - origin
      target = origin + Math.round(diff / stepHeight) * stepHeight
    }
    next[i] = target
  }
  return next
}

/** 统计面积、最高最低点与挖填方量 */
export function terrainStats(
  grid: TerrainGrid,
  polygon: TerrainLngLat[],
  heights: Float32Array = grid.current
): TerrainStats {
  let minHeight = Infinity
  let maxHeight = -Infinity
  let cutVolume = 0
  let fillVolume = 0
  let vertexCount = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (!grid.inside[i]) continue
    vertexCount++
    const h = heights[i]
    if (h < minHeight) minHeight = h
    if (h > maxHeight) maxHeight = h
    const delta = h - grid.base[i]
    if (delta < 0) cutVolume -= delta * grid.cellArea
    else fillVolume += delta * grid.cellArea
  }
  if (!Number.isFinite(minHeight)) minHeight = 0
  if (!Number.isFinite(maxHeight)) maxHeight = 0
  return {
    area: polygonArea(polygon),
    minHeight,
    maxHeight,
    cutVolume,
    fillVolume,
    vertexCount,
    cellSize: grid.cellSize
  }
}

/** 稳定整数散列，用于顶点明暗扰动 */
export function hash2d(x: number, y: number): number {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)
  h = (h ^ (h >>> 13)) * 1274126177
  h = h ^ (h >>> 16)
  return (h >>> 0) / 4294967295
}

function valueNoise2(x: number, y: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  const u = xf * xf * (3 - 2 * xf)
  const v = yf * yf * (3 - 2 * yf)
  const n00 = hash2d(xi, yi)
  const n10 = hash2d(xi + 1, yi)
  const n01 = hash2d(xi, yi + 1)
  const n11 = hash2d(xi + 1, yi + 1)
  return (n00 * (1 - u) + n10 * u) * (1 - v) + (n01 * (1 - u) + n11 * u) * v
}

const PALETTE: Array<{ stop: number; color: [number, number, number] }> = [
  { stop: 0, color: [0.4, 0.42, 0.3] },
  { stop: 0.35, color: [0.46, 0.38, 0.28] },
  { stop: 0.7, color: [0.32, 0.3, 0.27] },
  { stop: 1, color: [0.17, 0.19, 0.22] }
]
const WATER_TINT: [number, number, number] = [0.1, 0.34, 0.5]

/** 按相对深度取顶点颜色（0 坑口，1 最深） */
export function terrainVertexColor(
  depthRatio: number,
  hash = 0.5,
  underwater = false
): [number, number, number] {
  const k = clamp(depthRatio, 0, 1)
  let from = PALETTE[0]
  let to = PALETTE[PALETTE.length - 1]
  for (let i = 0; i < PALETTE.length - 1; i++) {
    if (k >= PALETTE[i].stop && k <= PALETTE[i + 1].stop) {
      from = PALETTE[i]
      to = PALETTE[i + 1]
      break
    }
  }
  const span = to.stop - from.stop || 1
  const t = clamp((k - from.stop) / span, 0, 1)
  let r = from.color[0] + (to.color[0] - from.color[0]) * t
  let g = from.color[1] + (to.color[1] - from.color[1]) * t
  let b = from.color[2] + (to.color[2] - from.color[2]) * t
  if (underwater) {
    r = r * 0.45 + WATER_TINT[0] * 0.55
    g = g * 0.45 + WATER_TINT[1] * 0.55
    b = b * 0.45 + WATER_TINT[2] * 0.55
  }
  const noise = 0.92 + (hash - 0.5) * 0.16
  return [clamp(r * noise, 0, 1), clamp(g * noise, 0, 1), clamp(b * noise, 0, 1)]
}

const CUT_TINT: [number, number, number] = [0.66, 0.52, 0.36]
const FILL_TINT: [number, number, number] = [0.56, 0.62, 0.42]

/**
 * 贴了影像时使用：未编辑区域保持白色，让 Bing 影像原样显示；
 * 挖方 / 填方区域按高差混入岩土色与草土色，水下再压一层蓝色。
 */
export function terrainDeltaColor(
  delta: number,
  hash = 0.5,
  underwater = false
): [number, number, number] {
  let r = 1
  let g = 1
  let b = 1
  if (delta < -0.8) {
    const t = clamp(-delta / 14, 0, 1)
    r = 1 + (CUT_TINT[0] - 1) * t
    g = 1 + (CUT_TINT[1] - 1) * t
    b = 1 + (CUT_TINT[2] - 1) * t
  } else if (delta > 0.8) {
    const t = clamp(delta / 14, 0, 1)
    r = 1 + (FILL_TINT[0] - 1) * t
    g = 1 + (FILL_TINT[1] - 1) * t
    b = 1 + (FILL_TINT[2] - 1) * t
  }
  if (underwater) {
    r = r * 0.62 + WATER_TINT[0] * 0.38
    g = g * 0.62 + WATER_TINT[1] * 0.38
    b = b * 0.62 + WATER_TINT[2] * 0.38
  }
  const noise = 0.97 + (hash - 0.5) * 0.06
  return [clamp(r * noise, 0, 1), clamp(g * noise, 0, 1), clamp(b * noise, 0, 1)]
}

/** 把高度对齐到台阶标高（dir=-1 向下一级，1 向上一级） */
export function benchHeight(height: number, step: number, dir: -1 | 1): number {
  if (!(step > 0)) return height
  return dir < 0 ? Math.floor(height / step) * step : Math.ceil(height / step) * step
}

/** 格网上任意点的双线性高度 */
export function brushCenterHeight(
  grid: TerrainGrid,
  lng: number,
  lat: number,
  heights: Float32Array = grid.current
): number {
  const { bounds, stride, segments } = grid
  if (segments < 1) return heights[0] || 0
  const fx = ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * segments
  const fy = ((lat - bounds.minLat) / (bounds.maxLat - bounds.minLat)) * segments
  const col = Math.max(0, Math.min(segments - 1, Math.floor(fx)))
  const row = Math.max(0, Math.min(segments - 1, Math.floor(fy)))
  const tx = clamp(fx - col, 0, 1)
  const ty = clamp(fy - row, 0, 1)
  const i00 = row * stride + col
  const a = heights[i00] * (1 - tx) + heights[i00 + 1] * tx
  const b = heights[i00 + stride] * (1 - tx) + heights[i00 + stride + 1] * tx
  return a * (1 - ty) + b * ty
}

/** 3x3 邻域均值 */
function neighborAverage(grid: TerrainGrid, row: number, col: number): number {
  const stride = grid.stride
  let sum = 0
  let count = 0
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      const r = row + dr
      const c = col + dc
      if (r < 0 || c < 0 || r >= stride || c >= stride) continue
      const index = r * stride + c
      if (!grid.inside[index]) continue
      sum += grid.current[index]
      count++
    }
  }
  return count ? sum / count : grid.current[row * stride + col]
}

const DEFAULT_BRUSH_CORE = 0.9
const DEFAULT_BRUSH_ROUGHNESS = 0.28
const BRUSH_WALL_PER_STEP = 0.9

/**
 * 在格网上落一笔笔刷，就地修改 grid.current。
 *
 * 形变模型是“目标标高”：核心圈内权重恒为 1，一圈刷下去高度恰好等于目标标高，
 * 所以坑底是真正平面；核心外一圈线性过渡形成直壁，坑底与原地表之间留下明显坡折。
 */
export function applyBrush(grid: TerrainGrid, options: TerrainBrushOptions): TerrainBrushImpact | null {
  const mode = options.mode
  const radius = Math.max(0.5, options.radius)
  const strength = clamp(options.strength ?? 1, 0.01, 1)
  const step = Math.max(0.01, options.maxDelta ?? 4)
  const hardness = clamp(options.hardness ?? DEFAULT_BRUSH_CORE, 0, 0.95)
  const strokeLimit = Math.max(0, Math.min(500, options.strokeLimit ?? 0))

  const mLng = metersPerDegLng(options.lat)
  const roughness = mode === 'smooth' ? 0 : clamp(options.roughness ?? DEFAULT_BRUSH_ROUGHNESS, 0, 1)
  const rough = roughness > 0
  const cellM = Math.max(grid.dLat * METERS_PER_DEG_LAT, Math.abs(grid.dLng) * mLng) || 1
  const lobeWave = Math.max(radius * 0.9, cellM * 6)

  const centerH = brushCenterHeight(grid, options.lng, options.lat)
  let target = options.targetHeight
  if (target == null || !Number.isFinite(target)) {
    if (mode === 'lower') target = benchHeight(centerH - step, step, -1)
    else if (mode === 'raise') target = benchHeight(centerH + step, step, 1)
    else target = centerH
  }
  const targetHeight = target as number

  const b = grid.bounds
  const radiusDegLng = radius / mLng
  const radiusDegLat = radius / METERS_PER_DEG_LAT
  if (
    options.lng < b.minLng - radiusDegLng ||
    options.lng > b.maxLng + radiusDegLng ||
    options.lat < b.minLat - radiusDegLat ||
    options.lat > b.maxLat + radiusDegLat
  ) {
    return null
  }

  const col0 = Math.max(0, Math.floor((options.lng - radiusDegLng - b.minLng) / grid.dLng))
  const col1 = Math.min(grid.stride - 1, Math.ceil((options.lng + radiusDegLng - b.minLng) / grid.dLng))
  const row0 = Math.max(0, Math.floor((options.lat - radiusDegLat - b.minLat) / grid.dLat))
  const row1 = Math.min(grid.stride - 1, Math.ceil((options.lat + radiusDegLat - b.minLat) / grid.dLat))

  const isSmooth = mode === 'smooth'
  const cellSpan = Math.max(1, cellM * 1.2)
  const skirt = clamp(Math.max(step * BRUSH_WALL_PER_STEP, cellSpan), cellSpan, Math.max(cellSpan, radius * 0.7))
  const padLimit = Math.max(radius * 0.6, cellM * 8)
  const coreR = isSmooth ? 0 : Math.min(radius * hardness, radius - skirt)
  const outerR = isSmooth ? radius : coreR + skirt

  let changed = 0
  let gap = 0

  for (let row = row0; row <= row1; row++) {
    const lat = b.minLat + row * grid.dLat
    const dz = (lat - options.lat) * METERS_PER_DEG_LAT
    for (let col = col0; col <= col1; col++) {
      const index = row * grid.stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const dx = (lng - options.lng) * mLng
      const dist = Math.sqrt(dx * dx + dz * dz)
      if (dist > radius) continue

      let scale = 1
      if (rough) {
        const px = lng * mLng
        const pz = lat * METERS_PER_DEG_LAT
        const lobe = (valueNoise2(px / lobeWave, pz / lobeWave) - 0.5) * 2
        scale = Math.min(1, 1 + roughness * (0.26 * lobe - 0.06))
      }
      const outerK = outerR * scale
      if (dist > outerK) continue
      const w = isSmooth
        ? clamp(1 - dist / outerK, 0, 1)
        : clamp((outerK - dist) / (skirt * scale), 0, 1)
      if (w <= 0) continue

      const h = grid.current[index]
      let next: number
      if (isSmooth) {
        const avg = neighborAverage(grid, row, col)
        next = h + (avg - h) * clamp(w * 1.4, 0, 1)
      } else {
        const base = grid.base[index]
        const shaped = Number.isFinite(base) ? base + (targetHeight - base) * w : targetHeight
        if (shaped - h > padLimit) continue
        next = h + (shaped - h) * strength
        next =
          targetHeight <= base
            ? Math.min(h, Math.max(next, shaped))
            : Math.max(h, Math.min(next, shaped))
        if (w >= 1) {
          const d = Math.abs(next - targetHeight)
          if (d > gap) gap = d
        }
      }

      const sb = options.strokeBase
      if (sb && strokeLimit > 0) {
        const span = step * strokeLimit
        if (next > sb[index] + span) next = sb[index] + span
        else if (next < sb[index] - span) next = sb[index] - span
      }
      if (next !== h) {
        grid.current[index] = next
        changed++
      }
    }
  }

  return { minRow: row0, maxRow: row1, minCol: col0, maxCol: col1, changed, target: targetHeight, gap }
}

/** 依据高度跨度选择一个好看的等高线间距 */
export function niceContourInterval(span: number, targetLines = 12): number {
  const raw = Math.max(0.5, span / Math.max(1, targetLines))
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / pow
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return step * pow
}

/**
 * 用 marching squares 提取等高线段。
 * @param grid 编辑格网
 * @param interval 等高线间距（米）
 */
export function buildContourSegments(grid: TerrainGrid, interval: number): TerrainContourSegment[] {
  const segments: TerrainContourSegment[] = []
  const heights = grid.current
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < grid.vertexCount; i++) {
    if (!grid.inside[i]) continue
    if (heights[i] < min) min = heights[i]
    if (heights[i] > max) max = heights[i]
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 0.5) return segments
  const step = Math.max(0.5, interval)
  const start = Math.ceil(min / step) * step
  const stride = grid.stride
  const dLng = grid.dLng
  const dLat = grid.dLat
  const b = grid.bounds

  const pointAt = (level: number, va: number, vb: number, lngA: number, latA: number, lngB: number, latB: number): TerrainLngLat => {
    const t = Math.abs(vb - va) < 1e-9 ? 0.5 : clamp((level - va) / (vb - va), 0, 1)
    return { lng: lngA + (lngB - lngA) * t, lat: latA + (latB - latA) * t }
  }

  for (let level = start; level <= max; level += step) {
    for (let row = 0; row < grid.segments; row++) {
      for (let col = 0; col < grid.segments; col++) {
        const a = row * stride + col
        const bb = a + 1
        const c = a + stride
        const d = c + 1
        if (!grid.inside[a] || !grid.inside[bb] || !grid.inside[c] || !grid.inside[d]) continue
        const va = heights[a]
        const vb = heights[bb]
        const vc = heights[c]
        const vd = heights[d]
        const minV = Math.min(va, vb, vc, vd)
        const maxV = Math.max(va, vb, vc, vd)
        if (level < minV || level > maxV) continue

        const lngA = b.minLng + col * dLng
        const latA = b.minLat + row * dLat
        const lngB = lngA + dLng
        const latB = latA + dLat
        const pts: TerrainLngLat[] = []
        if ((va - level) * (vb - level) < 0) pts.push(pointAt(level, va, vb, lngA, latA, lngB, latA))
        if ((vb - level) * (vd - level) < 0) pts.push(pointAt(level, vb, vd, lngB, latA, lngB, latB))
        if ((vd - level) * (vc - level) < 0) pts.push(pointAt(level, vd, vc, lngB, latB, lngA, latB))
        if ((vc - level) * (va - level) < 0) pts.push(pointAt(level, vc, va, lngA, latB, lngA, latA))
        if (pts.length >= 2) {
          segments.push({ a: pts[0], b: pts[1], level })
          if (pts.length === 4) segments.push({ a: pts[2], b: pts[3], level })
        }
      }
    }
  }
  return segments
}

/** 把 Float32 高度场编码为 base64（小端，逐位无损），便于序列化保存 */
export function encodeFloat32(values: Float32Array): string {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk)
    binary += String.fromCharCode.apply(null, Array.from(slice))
  }
  return btoa(binary)
}

/** 把 base64 解回 Float32 高度场，并校验长度 */
export function decodeFloat32(text: string, expected: number): Float32Array {
  const binary = atob(text)
  if (binary.length !== expected * 4) {
    throw new Error(`高度数据长度不匹配：期望 ${expected} 个点，实际 ${binary.length / 4} 个点`)
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  const view = new DataView(bytes.buffer)
  const out = new Float32Array(expected)
  for (let i = 0; i < expected; i++) out[i] = view.getFloat32(i * 4, true)
  return out
}
