/**
 * wind-field-layer.js —— 城市局部风场 · 体积渲染图层（Cesium + WebGL2）
 *
 * 把大气当成一层有厚度的流体，用「示踪剂浓度」把它显形：浓度高处颜色浓、
 * 浓度低处近乎透明，颜色代表该点的风速。
 *
 * 渲染流程（两个 Pass，全在 GPU）：
 *   1) 步进 Pass：每个像素从相机出发，求出与风场包围盒的相交区间后沿视线
 *      前进 N 步；进楼二分求精确交点并截断，采三维噪声得浓度、算该点风速查
 *      色表，前向合成输出预乘 alpha。
 *   2) 合成 Pass：低分辨率纹理双线性放大 + 色调映射 + 抖动，画到覆盖
 *      Cesium 的透明画布。
 */
import { Cartesian3, Math as CesiumMath, Matrix4, Transforms } from 'cesium'
import { buildNoiseVolume } from './noise3d.js'

/* 配色：t = 风速 / 上限 -> 颜色（同时用于 GPU 查找表和界面图例） */
export const PALETTES = [
  {
    name: 'rainbow',
    label: '彩虹（风速）',
    stops: [
      [0.0, '#1b2a6b'],
      [0.15, '#1f6fe0'],
      [0.32, '#22c8dc'],
      [0.48, '#4fe07a'],
      [0.64, '#dfe24a'],
      [0.8, '#ff9f2e'],
      [0.92, '#ff5a2a'],
      [1.0, '#ff2d46']
    ]
  },
  {
    name: 'aurora',
    label: '极光',
    stops: [
      [0.0, '#123a7a'],
      [0.22, '#1f7ae0'],
      [0.42, '#22d3ee'],
      [0.62, '#5ef2a0'],
      [0.8, '#f7e34a'],
      [1.0, '#ff5a3d']
    ]
  },
  {
    name: 'ember',
    label: '烈焰',
    stops: [
      [0.0, '#22103a'],
      [0.24, '#7a1f6a'],
      [0.48, '#d7263d'],
      [0.72, '#ff8a1f'],
      [0.88, '#ffd166'],
      [1.0, '#fff3d0']
    ]
  },
  {
    name: 'ocean',
    label: '深海',
    stops: [
      [0.0, '#04203f'],
      [0.3, '#0a6ea1'],
      [0.56, '#25c1d6'],
      [0.8, '#9df7e0'],
      [1.0, '#ffffff']
    ]
  }
]

/* 全屏三角形：不需要任何顶点缓冲 */
const VS_QUAD = `#version 300 es
void main() {
    float x = (gl_VertexID == 1) ? 3.0 : -1.0;
    float y = (gl_VertexID == 2) ? 3.0 : -1.0;
    gl_Position = vec4(x, y, 0.0, 1.0);
}
`

/* 体积步进 */
const FS_MARCH = `#version 300 es
precision highp float;
precision highp sampler2D;
precision highp sampler3D;

uniform sampler3D u_noise;
uniform sampler2D u_bld;
uniform sampler2D u_palette;

uniform vec3  u_camLocal;
uniform vec3  u_camFwd;
uniform vec3  u_camRight;
uniform vec3  u_camUp;
uniform float u_tanX;
uniform float u_tanY;
uniform vec2  u_res;

uniform vec3  u_domMin;
uniform vec3  u_domMax;
uniform float u_baseZ;
uniform float u_topZ;
uniform float u_layerWave;
uniform float u_layerSpan;

uniform float u_time;
uniform vec2  u_adv;
uniform vec2  u_axis;
uniform float u_speed;
uniform float u_turb;
uniform float u_churn;
uniform float u_refH;
uniform float u_noiseScale;
uniform float u_vertScale;
uniform float u_texel;
uniform float u_detail;
uniform float u_warp;
uniform float u_density;
uniform float u_threshold;
uniform float u_extinction;
uniform float u_brightness;
uniform float u_maxSpeed;
uniform float u_whiten;
uniform float u_steps;
uniform float u_wake;
uniform float u_shear;
uniform float u_meander;
uniform float u_useBld;
uniform float u_bldHalf;
uniform float u_bldHeight;

out vec4 fragColor;

float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

float safeInv(float v) {
    if (abs(v) < 1e-7) return v >= 0.0 ? 1e6 : -1e6;
    return 1.0 / v;
}

vec4 bldAt(vec2 xy) {
    vec2 uv = vec2((xy.x + u_bldHalf) / (2.0 * u_bldHalf),
                   (u_bldHalf - xy.y) / (2.0 * u_bldHalf));
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec4(0.0);
    return texture(u_bld, uv);
}

float bldHeight(vec2 xy) { return bldAt(xy).r * u_bldHeight; }

struct LayerInfo {
    vec4  nz;
    vec3  q;
    vec2  qh;
    vec2  relac;
    float vprof;
    float ty;
};

LayerInfo layerAt(vec3 p, vec2 bGrad, float bHs) {
    float hScale = max(u_bldHeight / 255.0, 0.55);
    vec2 bLift = bGrad * (clamp(bHs, 0.0, 130.0 * hScale) * 0.55 * u_shear);
    float mp = dot(p.xy, vec2(u_axis.y, -u_axis.x)) * 0.0022 + u_time * 0.28;
    vec2 meand = vec2(u_axis.y, -u_axis.x) * (sin(mp) + 0.5 * sin(mp * 0.53 + 1.7)) * 60.0 * u_meander;
    vec2 rel = p.xy - u_adv + bLift + meand;
    float along  = dot(rel, u_axis);
    float across = dot(rel, vec2(u_axis.y, -u_axis.x));
    vec2 qh = (u_axis * (along * 0.30) + vec2(u_axis.y, -u_axis.x) * across) * u_noiseScale;

    vec3 q = vec3(qh, p.z * u_vertScale);
    q += vec3(sin(u_time * 0.62 + q.y * 6.2832),
              cos(u_time * 0.49 + q.x * 5.0265),
              sin(u_time * 0.41 + q.y * 4.0000)) * u_churn * 0.30;

    float wf = texture(u_noise, q * 0.5 + vec3(0.11, 0.47, 0.23)).g - 0.5;
    q.xy += vec2(wf, -wf * 0.62) * (0.30 * u_warp);

    vec4 nz = texture(u_noise, q);
    float z0 = u_baseZ + (nz.g - 0.5) * u_layerSpan * u_layerWave;
    float z1 = u_topZ  + (nz.b - 0.5) * u_layerSpan * u_layerWave;
    z1 = max(z1, z0 + 8.0);
    float ty = (p.z - z0) / (z1 - z0);
    float vprof = smoothstep(0.0, 0.22, ty) * (1.0 - smoothstep(0.62, 1.0, ty));

    float edge = min(min(p.x - u_domMin.x, u_domMax.x - p.x),
                     min(p.y - u_domMin.y, u_domMax.y - p.y));
    vprof *= smoothstep(0.0, 600.0, edge);

    LayerInfo L;
    L.nz = nz; L.q = q; L.qh = qh; L.relac = vec2(along, across);
    L.vprof = vprof; L.ty = ty;
    return L;
}

void main() {
    vec2 ndc = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
    vec3 rd = normalize(u_camFwd + u_camRight * (ndc.x * u_tanX) + u_camUp * (ndc.y * u_tanY));
    vec3 ro = u_camLocal;

    vec3 inv = vec3(safeInv(rd.x), safeInv(rd.y), safeInv(rd.z));
    vec3 ta = (u_domMin - ro) * inv;
    vec3 tb = (u_domMax - ro) * inv;
    vec3 tmin = min(ta, tb);
    vec3 tmax = max(ta, tb);
    float tn = max(max(tmin.x, tmin.y), tmin.z);
    float tf = min(min(tmax.x, tmax.y), tmax.z);

    tn = max(tn, 0.0);
    if (tf <= tn) {
        fragColor = vec4(0.0);
        return;
    }
    tf = min(tf, 14000.0);

    int N = int(u_steps);
    float ds = (tf - tn) / float(N);
    float jitter = hash12(gl_FragCoord.xy);

    float T = 1.0;
    vec3 acc = vec3(0.0);

    float layerSpan = max(u_topZ - u_baseZ, 12.0);
    float zAirTop = u_topZ + layerSpan * 0.5 + 40.0;

    for (int i = 0; i < 160; i++) {
        if (i >= N) break;

        float t = tn + (float(i) + jitter) * ds;
        vec3 p = ro + rd * t;

        float wakeF = 0.0;
        float wallF = 0.0;
        vec2  bGrad = vec2(0.0);
        float bH = 0.0;
        float bHs = 0.0;
        float stepLen = ds;
        bool  hitStop = false;

        if (u_useBld > 0.5) {
            vec4 b = bldAt(p.xy);
            bH = b.r * u_bldHeight;
            bHs = b.a * u_bldHeight;
            bGrad = (b.gb - 0.5) * 2.0;

            float hScale = max(u_bldHeight / 255.0, 0.55);
            float dz = p.z - bHs;
            float tall = smoothstep(2.5 * hScale, 14.0 * hScale, bHs);
            wallF = tall * exp(-max(dz, 0.0) / (26.0 * hScale));
            float lee = clamp(0.5 - dot(bGrad, u_axis) * 1.15, 0.0, 1.0);
            wakeF = tall * exp(-max(dz, 0.0) / max(bHs * 0.80, 26.0 * hScale)) * lee;
        }

        LayerInfo L = layerAt(p, bGrad, bHs);
        if (L.vprof < 0.0015) continue;

        if (u_useBld > 0.5 && p.z < bH) {
            float lo = t - ds;
            float hi = t;
            for (int k = 0; k < 5; k++) {
                float mid = 0.5 * (lo + hi);
                vec3 pm = ro + rd * mid;
                if (pm.z < bldHeight(pm.xy)) hi = mid; else lo = mid;
            }
            if ((ro + rd * hi).z > zAirTop) continue;
            p = ro + rd * hi;
            L = layerAt(p, bGrad, bHs);
            if (L.vprof < 0.0015) continue;
            stepLen = max(hi - (t - ds), 0.0);
            hitStop = true;
        }

        vec4 n2 = (texture(u_noise, L.q + u_texel * 0.7) + texture(u_noise, L.q - u_texel * 0.7)) * 0.5;

        float base = n2.r * 0.66 + n2.b * 0.26 + L.nz.b * 0.08;

        float detFade = u_detail * clamp(1.0 - ds / 260.0, 0.0, 1.0);
        if (detFade > 0.004) {
            vec3 dq = L.q * 3.1 + vec3(0.37, 0.11, 0.23);
            float det = (texture(u_noise, dq + u_texel * 2.2).b
                       + texture(u_noise, dq - u_texel * 2.2).b) * 0.5;
            base += (det - 0.5) * 0.20 * detFade;
        }

        float n = smoothstep(u_threshold, u_threshold + 0.42, base);
        n = mix(n, n * n, 0.62);

        float bandPh = L.relac.y * 0.017 + L.nz.a * 11.0 + L.relac.x * 0.0013;
        float band = 0.5 + 0.5 * sin(bandPh);
        band = band * band;
        n *= 0.34 + 1.05 * band;

        n *= (1.0 + 1.10 * wallF) * (1.0 - 0.78 * wakeF * u_wake);

        float sigma = n * u_density * L.vprof;
        if (sigma < 1e-6) continue;

        float prof = clamp(log(max(p.z, 2.0) / 0.8) / log(max(u_refH, 12.0) / 0.8), 0.56, 1.12);
        vec4 nc = texture(u_noise, vec3(L.qh * 1.35, 0.37));
        float hue = 0.36 + 1.00 * mix(L.nz.a, nc.r, 0.38);
        float spd = u_speed * prof * hue;
        spd *= 1.0 + 0.20 * sin(p.z * 0.5 / layerSpan * 6.2832 + 6.2832 * L.nz.a);
        spd *= 1.0 + u_turb * (n2.b - 0.5) * 0.9;
        spd *= 1.0 + 0.55 * wallF;
        spd *= 1.0 - 0.62 * wakeF * u_wake;
        spd = max(spd, 0.0);

        vec3 col = texture(u_palette, vec2(clamp(spd / u_maxSpeed, 0.0, 1.0), 0.5)).rgb;
        col = mix(col, vec3(1.0, 0.97, 0.94), u_whiten * clamp(sigma * 900.0, 0.0, 0.5));
        col *= 0.86 + 0.30 * (1.0 - abs(L.ty - 0.42) * 1.5);

        float a = 1.0 - exp(-sigma * u_extinction * stepLen);
        acc += T * col * a * u_brightness;
        T *= 1.0 - a;
        if (hitStop || T < 0.012) break;
    }

    fragColor = vec4(acc, 1.0 - T);
}
`

/* 合成到画布：放大 + 色调映射 + 抖动 */
const FS_COMPOSITE = `#version 300 es
precision highp float;
uniform sampler2D u_wind;
uniform vec2  u_dst;
uniform float u_exposure;
uniform float u_visible;
out vec4 fragColor;

void main() {
    vec2 uv = gl_FragCoord.xy / u_dst;
    vec4 f = texture(u_wind, uv);

    vec3 c = vec3(1.0) - exp(-f.rgb * u_exposure);

    float d = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    c += d / 255.0;

    fragColor = vec4(max(c, 0.0) * u_visible, clamp(f.a, 0.0, 1.0) * u_visible);
}
`

function compileShader(gl, type, source) {
  const sh = gl.createShader(type)
  gl.shaderSource(sh, source)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh)
    gl.deleteShader(sh)
    throw new Error('着色器编译失败：\n' + log)
  }
  return sh
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc)
  const program = gl.createProgram()
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error('着色器链接失败：\n' + log)
  }
  const u = {}
  const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS)
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(program, i)
    const name = info.name.replace(/\[0\]$/, '')
    u[name] = gl.getUniformLocation(program, name)
  }
  return { program: program, u: u }
}

function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}
function sampleStops(stops, t) {
  t = t < 0 ? 0 : t > 1 ? 1 : t
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]
    const b = stops[i + 1]
    if (t <= b[0]) {
      const k = (t - a[0]) / (b[0] - a[0] || 1)
      const ca = a[1]
      const cb = b[1]
      return [
        Math.round(ca[0] + (cb[0] - ca[0]) * k),
        Math.round(ca[1] + (cb[1] - ca[1]) * k),
        Math.round(ca[2] + (cb[2] - ca[2]) * k)
      ]
    }
  }
  const last = stops[stops.length - 1][1]
  return [last[0], last[1], last[2]]
}
function resolveStops(palette) {
  return palette.stops.map(function (s) {
    return [s[0], hexToRgb(s[1])]
  })
}
function getPalette(name) {
  for (let i = 0; i < PALETTES.length; i++) {
    if (PALETTES[i].name === name) return PALETTES[i]
  }
  return PALETTES[0]
}

const QUALITY = {
  low: { steps: 24, scale: 0.45 },
  mid: { steps: 40, scale: 0.66 },
  high: { steps: 60, scale: 0.86 }
}

const NOISE_SIZE = 128

const DEFAULT_OPTIONS = {
  windSpeed: 8.0,
  windDir: 45,
  turbulence: 0.45,

  baseZ: 0,
  topZ: 260,
  layerWave: 0.3,

  density: 4.2,
  extinction: 1.0,
  threshold: 0.4,
  noiseSize: 1500,
  vertScale: 85,
  warp: 2.0,
  brightness: 1.75,
  whiten: 0.06,

  wake: 1.0,
  shear: 1.0,

  flowPx: 30,
  churn: 0.85,
  meander: 1.0,

  maxSpeed: 11,
  palette: 'rainbow',

  refHeight: 200,
  useBuildings: true,
  visible: true,
  paused: false,
  quality: 'mid',
  maxPixels: 2560 * 1440
}

const BASE_DENSITY = 0.0022

export class WindFieldLayer {
  constructor(opt) {
    opt = opt || {}
    this._opts = Object.assign({}, DEFAULT_OPTIONS, opt.options || {})
    this.canvas = opt.canvas
    this.viewer = opt.viewer
    this.origin = opt.origin
    this.domain = opt.domain || { halfX: 6400, halfY: 4400 }

    this._time = 0
    this._adv = { x: 0, y: 0 }
    this._destroyed = false
    this._frame = 0
    this._lastStats = {}

    this._enuToFixed = Transforms.eastNorthUpToFixedFrame(this.origin)
    this._tmpVec = new Cartesian3()

    const gl = this.canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    })
    if (!gl) throw new Error('当前浏览器 / 显卡不支持 WebGL2，无法运行风场渲染。')
    if (!gl.getExtension('EXT_color_buffer_float')) {
      throw new Error('当前环境不支持浮点渲染目标（EXT_color_buffer_float）。')
    }
    this.gl = gl

    this._initGL()
    this._uploadNoise(NOISE_SIZE)
    this._setPalette(this._opts.palette)
    this.setBuildingField(opt.buildingField || null)
    this.setQuality(this._opts.quality)
  }

  _initGL() {
    const gl = this.gl
    this.progMarch = createProgram(gl, VS_QUAD, FS_MARCH)
    this.progComposite = createProgram(gl, VS_QUAD, FS_COMPOSITE)

    this._vao = gl.createVertexArray()
    gl.bindVertexArray(this._vao)

    this._windTex = null
    this._windFbo = null
    this._bldTex = null
    this._paletteTex = null
    this._noiseTex = null
    this._bldHalf = 3200
    this._bldHeightScale = 255
  }

  _createTexture2D(w, h, internalFormat, format, type, filter, data, wrap) {
    const gl = this.gl
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap || gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap || gl.CLAMP_TO_EDGE)
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, data || null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    return tex
  }

  _createFramebuffer(tex) {
    const gl = this.gl
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('帧缓冲不完整（status=0x' + status.toString(16) + '）。')
    }
    return fbo
  }

  _uploadNoise(N) {
    const gl = this.gl
    const t0 = performance.now()
    const vol = buildNoiseVolume(N)
    this._noiseBuildMs = Math.round(performance.now() - t0)

    if (this._noiseTex) gl.deleteTexture(this._noiseTex)
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_3D, tex)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.REPEAT)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, vol.data)
    gl.bindTexture(gl.TEXTURE_3D, null)
    this._noiseTex = tex
    this._noiseSize = N
  }

  setBuildingField(field) {
    const gl = this.gl
    this.buildingField = field || null
    if (this._bldTex) {
      gl.deleteTexture(this._bldTex)
      this._bldTex = null
    }
    if (!field) {
      this._bldTex = this._createTexture2D(
        1,
        1,
        gl.RGBA8,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        gl.LINEAR,
        new Uint8Array([0, 128, 128, 0])
      )
      this._bldHalf = 3200
      this._bldHeightScale = 255
      this._opts.useBuildings = false
      return
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    this._bldTex = this._createTexture2D(
      field.size,
      field.size,
      gl.RGBA8,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      gl.LINEAR,
      field.data
    )
    this._bldHalf = field.half
    this._bldHeightScale = field.heightScale || 255
  }

  _setPalette(name) {
    const gl = this.gl
    const palette = getPalette(name)
    const stops = resolveStops(palette)
    this._opts.palette = palette.name

    const N = 256
    const px = new Uint8Array(N * 4)
    for (let i = 0; i < N; i++) {
      const c = sampleStops(stops, i / (N - 1))
      px[i * 4] = c[0]
      px[i * 4 + 1] = c[1]
      px[i * 4 + 2] = c[2]
      px[i * 4 + 3] = 255
    }
    if (this._paletteTex) gl.deleteTexture(this._paletteTex)
    this._paletteTex = this._createTexture2D(N, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR, px)
    this._paletteStops = stops
  }

  getSpeedColor(speed, alpha) {
    const stops = this._paletteStops || resolveStops(getPalette(this._opts.palette))
    const t = speed / Math.max(this._opts.maxSpeed, 0.1)
    const c = sampleStops(stops, t)
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (alpha == null ? 1 : alpha) + ')'
  }

  getPaletteCss() {
    const stops = this._paletteStops || resolveStops(getPalette(this._opts.palette))
    return stops
      .map(function (s) {
        return 'rgb(' + s[1][0] + ',' + s[1][1] + ',' + s[1][2] + ') ' + (s[0] * 100).toFixed(1) + '%'
      })
      .join(',')
  }

  setQuality(name) {
    const q = QUALITY[name] || QUALITY.mid
    this._opts.quality = QUALITY[name] ? name : 'mid'
    this._steps = q.steps
    this._scale = q.scale
    this._needResize = true
  }

  _resize() {
    const canvas = this.canvas
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let w = Math.max(1, Math.round(canvas.clientWidth * dpr))
    let h = Math.max(1, Math.round(canvas.clientHeight * dpr))

    const budget = this._opts.maxPixels
    if (w * h > budget) {
      const s = Math.sqrt(budget / (w * h))
      w = Math.max(1, Math.round(w * s))
      h = Math.max(1, Math.round(h * s))
    }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }

    const rw = Math.max(2, Math.round(w * this._scale))
    const rh = Math.max(2, Math.round(h * this._scale))
    if (!this._windTex || this._windW !== rw || this._windH !== rh) {
      const gl = this.gl
      if (this._windTex) gl.deleteTexture(this._windTex)
      if (this._windFbo) gl.deleteFramebuffer(this._windFbo)
      this._windTex = this._createTexture2D(rw, rh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.LINEAR, null)
      this._windFbo = this._createFramebuffer(this._windTex)
      this._windW = rw
      this._windH = rh
    }
    this._needResize = false
  }

  _cameraState() {
    const cam = this.viewer.camera
    const scene = this.viewer.scene
    const enu = Matrix4.inverseTransformation(this._enuToFixed, new Matrix4())

    const posWC = cam.positionWC
    const fwdWC = cam.directionWC
    const upWC = cam.upWC
    const rightWC = cam.rightWC

    const toLocal = (vWC, out) => {
      Matrix4.multiplyByPointAsVector(enu, vWC, out)
      return out
    }
    const camLocal = Matrix4.multiplyByPoint(enu, posWC, new Cartesian3())
    const fwd = Cartesian3.normalize(toLocal(fwdWC, new Cartesian3()), new Cartesian3())
    const up = Cartesian3.normalize(toLocal(upWC, new Cartesian3()), new Cartesian3())
    const right = Cartesian3.normalize(toLocal(rightWC, new Cartesian3()), new Cartesian3())

    const frustum = cam.frustum
    let tanX, tanY
    if (frustum && frustum.fovy !== undefined) {
      tanY = Math.tan(frustum.fovy * 0.5)
      tanX = tanY * (frustum.aspectRatio || scene.canvas.clientWidth / scene.canvas.clientHeight)
    } else {
      tanY = Math.tan(CesiumMath.toRadians(30))
      tanX = tanY * 1.6
    }

    const center = new Cartesian3(this.origin.x, this.origin.y, this.origin.z)
    const dist = Math.max(Cartesian3.distance(posWC, center), 50)
    const focalPx = ((this.canvas.clientHeight || 720) * 0.5) / Math.max(tanY, 1e-3)
    const pxPerMeter = focalPx / dist

    return { camLocal, fwd, up, right, tanX, tanY, pxPerMeter }
  }

  _windAngles() {
    const o = this._opts
    const t = this._time
    const baseRad = (o.windDir * Math.PI) / 180
    const ang =
      baseRad +
      0.6 * Math.sin(t * 0.061) +
      0.32 * Math.sin(t * 0.147) +
      0.17 * Math.sin(t * 0.283) +
      0.09 * Math.sin(t * 0.517)
    const gust = 0.72 + 0.3 * Math.sin(t * 0.093) + 0.18 * Math.sin(t * 0.211) + 0.11 * Math.sin(t * 0.397)
    return { angle: ang, speed: Math.max(o.windSpeed * gust, 0.05) }
  }

  update(dt) {
    if (this._destroyed) return
    const o = this._opts
    if (!o.visible) {
      if (this._wasVisible !== false) {
        const gl = this.gl
        gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        gl.clearColor(0, 0, 0, 0)
        gl.clear(gl.COLOR_BUFFER_BIT)
        this._wasVisible = false
      }
      return
    }
    this._wasVisible = true

    const step = Math.min(Math.max(dt || 0.016, 0), 0.1)
    if (!o.paused) this._time += step

    this._needResize = true
    this._resize()

    const gl = this.gl
    const cam = this._cameraState()
    const wind = this._windAngles()

    if (!o.paused) {
      const gain = Math.min(Math.max(o.flowPx / Math.max(cam.pxPerMeter * wind.speed, 1e-3), 0.4), 90)
      const vwx = Math.sin(wind.angle) * wind.speed * gain
      const vwy = Math.cos(wind.angle) * wind.speed * gain
      this._adv.x += vwx * step
      this._adv.y += vwy * step
    }

    const span = Math.max(o.topZ - o.baseZ, 12)
    const boxTop = o.topZ + span * 0.5 * Math.max(o.layerWave, 0.05) + 30
    const boxBot = Math.max(0, o.baseZ - span * 0.5 * Math.max(o.layerWave, 0.05) - 30)

    gl.bindFramebuffer(gl.FRAMEBUFFER, this._windFbo)
    gl.viewport(0, 0, this._windW, this._windH)
    gl.disable(gl.BLEND)
    gl.useProgram(this.progMarch.program)
    const u = this.progMarch.u

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_3D, this._noiseTex)
    gl.uniform1i(u.u_noise, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this._bldTex)
    gl.uniform1i(u.u_bld, 1)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this._paletteTex)
    gl.uniform1i(u.u_palette, 2)

    gl.uniform3f(u.u_camLocal, cam.camLocal.x, cam.camLocal.y, cam.camLocal.z)
    gl.uniform3f(u.u_camFwd, cam.fwd.x, cam.fwd.y, cam.fwd.z)
    gl.uniform3f(u.u_camRight, cam.right.x, cam.right.y, cam.right.z)
    gl.uniform3f(u.u_camUp, cam.up.x, cam.up.y, cam.up.z)
    gl.uniform1f(u.u_tanX, cam.tanX)
    gl.uniform1f(u.u_tanY, cam.tanY)
    gl.uniform2f(u.u_res, this._windW, this._windH)

    const hx = this.domain.halfX
    const hy = this.domain.halfY
    gl.uniform3f(u.u_domMin, -hx, -hy, boxBot)
    gl.uniform3f(u.u_domMax, hx, hy, boxTop)
    gl.uniform1f(u.u_baseZ, o.baseZ)
    gl.uniform1f(u.u_topZ, o.topZ)
    gl.uniform1f(u.u_layerWave, o.layerWave)
    gl.uniform1f(u.u_layerSpan, span)

    gl.uniform1f(u.u_time, this._time)
    gl.uniform2f(u.u_adv, this._adv.x, this._adv.y)
    gl.uniform2f(u.u_axis, Math.sin((o.windDir * Math.PI) / 180), Math.cos((o.windDir * Math.PI) / 180))
    gl.uniform1f(u.u_speed, wind.speed)
    gl.uniform1f(u.u_turb, o.turbulence)
    gl.uniform1f(u.u_churn, o.churn)
    gl.uniform1f(u.u_refH, o.refHeight)
    gl.uniform1f(u.u_noiseScale, 1 / Math.max(o.noiseSize, 40))
    gl.uniform1f(u.u_vertScale, 1 / Math.max(o.vertScale, 20))
    gl.uniform1f(u.u_texel, 1 / (this._noiseSize || NOISE_SIZE))
    gl.uniform1f(u.u_detail, CesiumMath.clamp((cam.pxPerMeter - 0.5) / 1.4, 0, 1))
    gl.uniform1f(u.u_warp, o.warp)
    gl.uniform1f(u.u_density, o.density * BASE_DENSITY)
    gl.uniform1f(u.u_threshold, o.threshold)
    gl.uniform1f(u.u_extinction, o.extinction)
    gl.uniform1f(u.u_brightness, o.brightness)
    gl.uniform1f(u.u_maxSpeed, Math.max(o.maxSpeed, 0.1))
    gl.uniform1f(u.u_whiten, o.whiten)
    gl.uniform1f(u.u_steps, this._steps)
    gl.uniform1f(u.u_wake, o.wake)
    gl.uniform1f(u.u_shear, o.shear)
    gl.uniform1f(u.u_meander, o.meander)
    gl.uniform1f(u.u_useBld, o.useBuildings && this._bldTex && this.buildingField ? 1 : 0)
    gl.uniform1f(u.u_bldHalf, this._bldHalf)
    gl.uniform1f(u.u_bldHeight, this._bldHeightScale)

    gl.bindVertexArray(this._vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(this.progComposite.program)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this._windTex)
    gl.uniform1i(this.progComposite.u.u_wind, 0)
    gl.uniform2f(this.progComposite.u.u_dst, this.canvas.width, this.canvas.height)
    gl.uniform1f(this.progComposite.u.u_exposure, 1.0)
    gl.uniform1f(this.progComposite.u.u_visible, o.visible ? 1 : 0)

    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.BLEND)

    this._frame++
  }

  setOption(key, value) {
    if (key === 'palette') {
      this._setPalette(value)
      return
    }
    if (key === 'quality') {
      this.setQuality(value)
      return
    }
    if (key === 'useBuildings') {
      this._opts.useBuildings = !!value
      return
    }
    if (key === 'topZ') {
      this._opts.topZ = Math.max(value, this._opts.baseZ + 10)
      return
    }
    if (key === 'baseZ') {
      this._opts.baseZ = Math.max(0, Math.min(value, this._opts.topZ - 10))
      return
    }
    this._opts[key] = value
  }

  getOption(key) {
    return this._opts[key]
  }

  getStats() {
    const wind = this._windAngles()
    const cam = this._cameraState()
    return {
      time: +this._time.toFixed(2),
      frames: this._frame,
      steps: this._steps,
      scale: this._scale,
      windW: this._windW,
      windH: this._windH,
      adv: { x: +this._adv.x.toFixed(1), y: +this._adv.y.toFixed(1) },
      windSpeed: +wind.speed.toFixed(2),
      windAngleDeg: +((wind.angle * 180) / Math.PI).toFixed(1),
      pxPerMeter: +cam.pxPerMeter.toFixed(3),
      noiseBuildMs: this._noiseBuildMs
    }
  }

  destroy() {
    if (this._destroyed) return
    const gl = this.gl
    if (this._windTex) gl.deleteTexture(this._windTex)
    if (this._windFbo) gl.deleteFramebuffer(this._windFbo)
    if (this._bldTex) gl.deleteTexture(this._bldTex)
    if (this._paletteTex) gl.deleteTexture(this._paletteTex)
    if (this._noiseTex) gl.deleteTexture(this._noiseTex)
    if (this._vao) gl.deleteVertexArray(this._vao)
    this._destroyed = true
  }
}
