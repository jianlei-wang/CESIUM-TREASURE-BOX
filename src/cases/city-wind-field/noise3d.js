/**
 * noise3d.js —— 生成可平铺（tileable）的三维噪声纹理。
 *
 * 体积渲染每帧要做「步数 × 每步若干次」的噪声采样，在着色器里现算噪声
 * 会把预算吃光。这里在 CPU 上预生成一张 N³ 的 RGBA8 三维纹理（默认 N=128），
 * 一次采样拿到 4 路互不相关的信号：
 *
 *   R 通道：2 个八度的 fbm —— 气流团的主体形状
 *   G 通道：超低频噪声     —— 域扭曲
 *   B 通道：高频噪声       —— 打碎重复感、增加边缘细节
 *   A 通道：中频噪声       —— 风速扰动
 *
 * 格点值按周期取模，配合 TEXTURE_WRAP = REPEAT，任意坐标采样都不会出现接缝。
 */

function makeLattice(period) {
  const n = period * period * period
  const a = new Float32Array(n)
  let s = 0x9e3779b9 ^ (period * 2654435761)
  for (let i = 0; i < n; i++) {
    s ^= s << 13
    s |= 0
    s ^= s >>> 17
    s ^= s << 5
    s |= 0
    a[i] = (s >>> 0) / 4294967296
  }
  return a
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function sampleLattice(tab, p, x, y, z) {
  const fx = x * p
  const fy = y * p
  const fz = z * p
  const ix = Math.floor(fx)
  const iy = Math.floor(fy)
  const iz = Math.floor(fz)
  const tx = fade(fx - ix)
  const ty = fade(fy - iy)
  const tz = fade(fz - iz)

  const x0 = ((ix % p) + p) % p
  const x1 = (x0 + 1) % p
  const y0 = ((iy % p) + p) % p
  const y1 = (y0 + 1) % p
  const z0 = ((iz % p) + p) % p
  const z1 = (z0 + 1) % p
  const pp = p * p

  const c000 = tab[z0 * pp + y0 * p + x0]
  const c100 = tab[z0 * pp + y0 * p + x1]
  const c010 = tab[z0 * pp + y1 * p + x0]
  const c110 = tab[z0 * pp + y1 * p + x1]
  const c001 = tab[z1 * pp + y0 * p + x0]
  const c101 = tab[z1 * pp + y0 * p + x1]
  const c011 = tab[z1 * pp + y1 * p + x0]
  const c111 = tab[z1 * pp + y1 * p + x1]

  const a0 = c000 + (c100 - c000) * tx
  const a1 = c010 + (c110 - c010) * tx
  const a2 = c001 + (c101 - c001) * tx
  const a3 = c011 + (c111 - c011) * tx
  const b0 = a0 + (a1 - a0) * ty
  const b1 = a2 + (a3 - a2) * ty
  return b0 + (b1 - b0) * tz
}

export function buildNoiseVolume(N) {
  N = N || 64
  const lat = {
    2: makeLattice(2),
    3: makeLattice(3),
    4: makeLattice(4),
    6: makeLattice(6),
    10: makeLattice(10)
  }

  const out = new Uint8Array(N * N * N * 4)
  let o = 0
  for (let z = 0; z < N; z++) {
    const nz = (z + 0.5) / N
    for (let y = 0; y < N; y++) {
      const ny = (y + 0.5) / N
      for (let x = 0; x < N; x++) {
        const nx = (x + 0.5) / N

        const f1 = sampleLattice(lat[3], 3, nx, ny, nz)
        const f2 = sampleLattice(lat[6], 6, nx, ny, nz)
        let r = f1 * 0.66 + f2 * 0.34

        r = r * r * (3 - 2 * r)
        r = Math.min(1, Math.max(0, (r - 0.1) / 0.8))

        const g = sampleLattice(lat[2], 2, nx, ny, nz)
        const b = sampleLattice(lat[10], 10, nx, ny, nz)
        const a = sampleLattice(lat[2], 2, nx, ny, nz)

        out[o++] = (r * 255) | 0
        out[o++] = (g * 255) | 0
        out[o++] = (b * 255) | 0
        out[o++] = (a * 255) | 0
      }
    }
  }
  return { data: out, size: N }
}
