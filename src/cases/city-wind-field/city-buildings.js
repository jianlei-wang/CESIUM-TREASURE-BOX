/**
 * city-buildings.js —— 由建筑轮廓 GeoJSON 生成「建筑高度场」纹理数据，
 * 并在缺少外部 3DTiles / GeoJSON 资源时生成一套与高度场完全对齐的程序化城市。
 *
 * 高度场输出一张 RGBA8 纹理（一次采样同时拿到高度和梯度）：
 *   R = 楼高（米，0~255）
 *   G = 高度梯度 x（编码：0.5 + g/2）
 *   B = 高度梯度 y（编码同上）
 *   A = 模糊后的楼高（给遮挡边缘做柔化用）
 *
 * 坐标系：局部 ENU（米），原点为城市中心
 *   x = 东向，y = 北向
 *   像素 (0,0) 对应东北角，即 y = +half
 */

const EARTH_R = 6378137.0
const DEG = Math.PI / 180.0

/** 经纬度 -> 局部 ENU 米 */
export function lonLatToEnu(lon, lat, lon0, lat0) {
  const x = (lon - lon0) * DEG * EARTH_R * Math.cos(lat0 * DEG)
  const y = (lat - lat0) * DEG * EARTH_R
  return [x, y]
}

/** 局部 ENU 米 -> 经纬度 */
export function enuToLonLat(x, y, lon0, lat0) {
  const lon = lon0 + x / (DEG * EARTH_R * Math.cos(lat0 * DEG))
  const lat = lat0 + y / (DEG * EARTH_R)
  return [lon, lat]
}

/** 3×3 盒式模糊（两次 = 近似高斯） */
function blur3(src, size) {
  const tmp = new Float32Array(size * size)
  const out = new Float32Array(size * size)
  for (let y = 0; y < size; y++) {
    const y0 = y > 0 ? y - 1 : 0
    const y1 = y < size - 1 ? y + 1 : size - 1
    for (let x = 0; x < size; x++) {
      const x0 = x > 0 ? x - 1 : 0
      const x1 = x < size - 1 ? x + 1 : size - 1
      let s = 0
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) s += src[yy * size + xx]
      }
      tmp[y * size + x] = s / ((y1 - y0 + 1) * (x1 - x0 + 1))
    }
  }
  for (let y = 0; y < size; y++) {
    const y0 = y > 0 ? y - 1 : 0
    const y1 = y < size - 1 ? y + 1 : size - 1
    for (let x = 0; x < size; x++) {
      const x0 = x > 0 ? x - 1 : 0
      const x1 = x < size - 1 ? x + 1 : size - 1
      let s = 0
      for (let yy = y0; yy <= y1; yy++) {
        for (let xx = x0; xx <= x1; xx++) s += tmp[yy * size + xx]
      }
      out[y * size + x] = s / ((y1 - y0 + 1) * (x1 - x0 + 1))
    }
  }
  return out
}

/**
 * 生成建筑高度场
 * @param {Object} opt
 * @param {String} [opt.url]        GeoJSON 地址（需通过 http 访问）
 * @param {Object} [opt.geojson]    直接传入 GeoJSON（优先于 url）
 * @param {Number} opt.lon0         原点经度
 * @param {Number} opt.lat0         原点纬度
 * @param {Number} opt.half         高度场半径（米）
 * @param {Number} opt.size         纹理边长（像素）
 * @param {String} [opt.heightProp] 高度字段名
 * @returns {Promise<Object|null>} { data, size, half, count, maxHeight, heightScale, cell }
 */
export async function buildHeightField(opt) {
  const half = opt.half
  const size = opt.size
  const prop = opt.heightProp || 'TrueHeight'

  let geojson = opt.geojson || null
  if (!geojson) {
    try {
      const resp = await fetch(opt.url, { cache: 'force-cache' })
      if (!resp.ok) throw new Error('HTTP ' + resp.status)
      geojson = await resp.json()
    } catch (e) {
      console.warn('[CityBuildings] 建筑轮廓加载失败，风场将不参与建筑绕流：', e.message)
      return null
    }
  }

  const features = geojson.features || []
  let rawMaxHeight = 0
  for (let i = 0; i < features.length; i++) {
    const raw = parseFloat(features[i].properties && features[i].properties[prop])
    if (raw > rawMaxHeight) rawMaxHeight = raw
  }
  const heightScale = Math.max(1, opt.heightScale || rawMaxHeight || 255)

  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) {
    console.warn('[CityBuildings] 无法创建 2D 上下文，跳过建筑高度场。')
    return null
  }

  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, size, size)
  // 'lighten' = 逐通道取 max，重叠建筑自动保留最高者
  ctx.globalCompositeOperation = 'lighten'

  const k = size / (2 * half)
  let drawn = 0

  for (let i = 0; i < features.length; i++) {
    const f = features[i]
    const geom = f.geometry
    if (!geom || !geom.coordinates) continue
    const h = parseFloat(f.properties && f.properties[prop])
    if (!(h > 0)) continue

    const hv = Math.max(1, Math.min(255, Math.round((h / heightScale) * 255)))
    ctx.fillStyle = 'rgb(' + hv + ',' + hv + ',' + hv + ')'

    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates
    for (let p = 0; p < polys.length; p++) {
      const ring = polys[p] && polys[p][0]
      if (!ring || ring.length < 3) continue
      ctx.beginPath()
      for (let q = 0; q < ring.length; q++) {
        const enu = lonLatToEnu(ring[q][0], ring[q][1], opt.lon0, opt.lat0)
        const px = (enu[0] + half) * k
        const py = (half - enu[1]) * k
        if (q === 0) ctx.moveTo(px, py)
        else ctx.lineTo(px, py)
      }
      ctx.closePath()
      ctx.fill()
    }
    drawn++
  }

  const img = ctx.getImageData(0, 0, size, size).data
  const hRaw = new Float32Array(size * size)
  for (let i = 0; i < size * size; i++) hRaw[i] = img[i * 4]

  const hBlur = blur3(hRaw, size)

  const data = new Uint8Array(size * size * 4)
  const cell = (2 * half) / size
  const GRAD_GAIN = 1 / 2.2
  const decode = heightScale / 255
  let o = 0
  for (let y = 0; y < size; y++) {
    const ym = y > 0 ? y - 1 : y
    const yp = y < size - 1 ? y + 1 : y
    for (let x = 0; x < size; x++) {
      const xm = x > 0 ? x - 1 : x
      const xp = x < size - 1 ? x + 1 : x
      const i = y * size + x

      const gx = ((hBlur[y * size + xp] - hBlur[y * size + xm]) * decode) / (2 * cell)
      const gy = ((hBlur[yp * size + x] - hBlur[ym * size + x]) * decode) / (2 * cell)

      const enc = (v) =>
        Math.max(0, Math.min(255, Math.round((0.5 + 0.5 * Math.max(-1, Math.min(1, v * GRAD_GAIN))) * 255)))

      data[o++] = Math.max(0, Math.min(255, Math.round(hRaw[i])))
      data[o++] = enc(gx)
      data[o++] = enc(gy)
      data[o++] = Math.max(0, Math.min(255, Math.round(hBlur[i])))
    }
  }

  return {
    data: data,
    size: size,
    half: half,
    count: drawn,
    maxHeight: Math.round(rawMaxHeight),
    heightScale: heightScale,
    cell: cell
  }
}

function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const BUILDING_COLORS = ['#c2ccd6', '#b4c1ce', '#a6b6c6', '#97acbf', '#8aa2b8', '#7d97af']
const HEIGHT_GAIN = 4
const MAX_BUILDING_HEIGHT = 760

/**
 * 程序化生成一座与 demo2-1 建筑场对齐的城市。
 * 返回可直接交给 buildHeightField 的 GeoJSON，以及用于 Cesium 绘制的盒体参数。
 */
export function generateCity(opt) {
  const lon0 = opt.lon0
  const lat0 = opt.lat0
  const halfX = opt.halfX || 3200
  const halfY = opt.halfY || 3200
  const seed = opt.seed || 1
  const rand = mulberry32(seed)

  const boxes = []
  const features = []

  const BLOCK = 240
  const ROAD = 34
  const inner = BLOCK - ROAD

  for (let gx = -halfX + BLOCK / 2; gx <= halfX - BLOCK / 2; gx += BLOCK) {
    for (let gy = -halfY + BLOCK / 2; gy <= halfY - BLOCK / 2; gy += BLOCK) {
      const r = Math.hypot(gx, gy * 1.35)
      const centerT = Math.max(0, Math.min(1, 1 - r / 6800))

      if (rand() < 0.045 + (1 - centerT) * 0.035) continue

      const split = centerT > 0.45 ? (rand() < 0.55 ? 3 : 2) : rand() < 0.5 ? 1 : 2
      const lotW = inner / split
      const lotD = inner / split

      for (let ix = 0; ix < split; ix++) {
        for (let iy = 0; iy < split; iy++) {
          if (rand() < 0.14) continue

          const margin = 3 + rand() * 5
          const w = Math.max(7, lotW - margin * 2 - rand() * 7)
          const d = Math.max(7, lotD - margin * 2 - rand() * 7)
          const x = gx - inner / 2 + lotW * (ix + 0.5) + (rand() - 0.5) * 3
          const y = gy - inner / 2 + lotD * (iy + 0.5) + (rand() - 0.5) * 3

          let h
          if (r < 1700 && rand() < 0.2) {
            h = 55 + rand() * 115 * (0.45 + centerT)
          } else if (rand() < 0.2 + 0.24 * centerT) {
            h = 22 + rand() * 42 * (0.5 + centerT)
          } else {
            h = 6 + rand() * 20
          }
          h = Math.round(h * HEIGHT_GAIN)
          h = Math.round(Math.max(16, Math.min(h, MAX_BUILDING_HEIGHT)))
          if (h > 600) h = Math.round(600 + rand() * (MAX_BUILDING_HEIGHT - 600))

          const corners = [
            [x - w / 2, y - d / 2],
            [x + w / 2, y - d / 2],
            [x + w / 2, y + d / 2],
            [x - w / 2, y + d / 2],
            [x - w / 2, y - d / 2]
          ].map(function (p) {
            return enuToLonLat(p[0], p[1], lon0, lat0)
          })

          features.push({
            type: 'Feature',
            properties: { TrueHeight: h },
            geometry: { type: 'Polygon', coordinates: [corners] }
          })

          const colorIndex = Math.min(
            BUILDING_COLORS.length - 1,
            Math.floor((h / MAX_BUILDING_HEIGHT) * BUILDING_COLORS.length)
          )
          boxes.push({ x: x, y: y, w: w, d: d, h: h, color: BUILDING_COLORS[colorIndex] })
        }
      }
    }
  }

  let maxHeight = 0
  for (let i = 0; i < boxes.length; i++) if (boxes[i].h > maxHeight) maxHeight = boxes[i].h

  return {
    geojson: { type: 'FeatureCollection', features: features },
    boxes: boxes,
    maxHeight: maxHeight,
    count: boxes.length
  }
}
