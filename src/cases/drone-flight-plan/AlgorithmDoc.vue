<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

const emit = defineEmits<{ close: [] }>()

const sections = [
  { id: 'dfp-doc-overview', label: '1. 总览与输入输出' },
  { id: 'dfp-doc-coordinate', label: '2. 坐标系统与投影' },
  { id: 'dfp-doc-parameters', label: '3. 航测参数推导' },
  { id: 'dfp-doc-grid', label: '4. 测区网格生成' },
  { id: 'dfp-doc-serpentine', label: '5. 蛇形航线构造' },
  { id: 'dfp-doc-takeoff', label: '6. 起飞点与禁飞区' },
  { id: 'dfp-doc-modes', label: '7. 航线模式与统计' },
  { id: 'dfp-doc-terrain', label: '8. 地形采样与执行高度' },
  { id: 'dfp-doc-following', label: '9. 地形跟随简化算法' },
  { id: 'dfp-doc-wpml', label: '10. WPML 与 GeoJSON 导出' },
  { id: 'dfp-doc-render', label: '11. 三维渲染与回放' },
  { id: 'dfp-doc-tuning', label: '12. 参数影响与调参' },
  { id: 'dfp-doc-limits', label: '13. 边界条件与限制' },
  { id: 'dfp-doc-glossary', label: '14. 术语与符号' }
]

function scrollTo(id: string): void {
  const target = document.getElementById(id)
  target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="doc-overlay" role="dialog" aria-modal="true" aria-label="无人机航测航线算法详细说明">
    <header class="doc-head">
      <div class="doc-head-text">
        <h2>无人机航测航线算法详解</h2>
        <p>坐标投影 · 参数推导 · 网格与蛇形航线 · 地形跟随简化 · WPML 导出</p>
      </div>
      <button class="doc-close" @click="emit('close')">关闭</button>
    </header>

    <div class="doc-body">
      <nav class="doc-toc" aria-label="文档目录">
        <button v-for="section in sections" :key="section.id" class="toc-item" @click="scrollTo(section.id)">
          {{ section.label }}
        </button>
      </nav>

      <article class="doc-content">
        <section :id="sections[0].id">
          <h3>1. 总览与输入输出</h3>
          <p>
            本案例把「测区边界 + 航测参数」转换为一条可执行的无人机航测航线，并进一步生成可导入
            DJI 飞行器的 WPML 航线包与可供 GIS 复核的 GeoJSON。完整流程分为六步：
          </p>
          <ol>
            <li>投影：把经纬度测区转换到平面米制坐标，便于距离、角度与缓冲计算。</li>
            <li>参数：由相机视场角、相对地面高度或 GSD、重叠度与拍照间隔推导航带间距与地速。</li>
            <li>网格：在测区包围盒内按间距布点，按旋转角回投，并裁剪到测区。</li>
            <li>航线：把网格点按行组织为往返蛇形航线，补齐转向缓冲点，前置起飞点并剔除禁飞区。</li>
            <li>地形：采样地表高程，计算相对起飞点的执行高度，并按容差压缩地形跟随航点。</li>
            <li>导出与回放：生成 KMZ / GeoJSON，在三维场景中渲染航线并支持飞行回放。</li>
          </ol>

          <h4>输入</h4>
          <table>
            <thead>
              <tr><th>输入项</th><th>含义</th><th>约束与说明</th></tr>
            </thead>
            <tbody>
              <tr><td>测区边界 AOI</td><td>经纬度多边形环</td><td>至少 3 个不同顶点；自动闭合；可凹多边形</td></tr>
              <tr><td>禁飞区</td><td>若干经纬度多边形环</td><td>落在环内的航点会被剔除</td></tr>
              <tr><td>起飞点</td><td>经纬度点</td><td>可选；用于选择航线入口并作为执行高度基准</td></tr>
              <tr><td>相对地面高度 AGL</td><td>米</td><td>与 GSD 二选一；提供 GSD 时由 GSD 反算</td></tr>
              <tr><td>地面分辨率 GSD</td><td>厘米/像素</td><td>提供时优先于 AGL</td></tr>
              <tr><td>航向重叠度</td><td>百分比</td><td>沿飞行方向的照片重叠比例</td></tr>
              <tr><td>旁向重叠度</td><td>百分比</td><td>相邻航带之间的照片重叠比例</td></tr>
              <tr><td>拍照间隔</td><td>秒</td><td>用于由航向间距推导地速</td></tr>
              <tr><td>航线旋转角</td><td>度</td><td>调整航带走向，0 度表示沿投影 X 轴</td></tr>
              <tr><td>航线模式</td><td>waypoints / waylines</td><td>逐点拍照或折线压缩</td></tr>
              <tr><td>地形跟随容差</td><td>米</td><td>压缩航点时允许的最大 AGL 偏差</td></tr>
            </tbody>
          </table>

          <h4>输出</h4>
          <table>
            <thead>
              <tr><th>输出项</th><th>内容</th></tr>
            </thead>
            <tbody>
              <tr><td>航点序列</td><td>经纬度、航向、拍照标记、云台角、执行高度、速度、地表高程</td></tr>
              <tr><td>参数集</td><td>AGL、GSD、覆盖范围、航向/旁向间距、地速</td></tr>
              <tr><td>航线统计</td><td>水平航程与预计飞行时长</td></tr>
              <tr><td>KMZ</td><td>template.kml 与 waylines.wpml，符合 DJI WPML 1.0.2</td></tr>
              <tr><td>GeoJSON</td><td>带执行高度的航点集合，附参数与统计属性</td></tr>
            </tbody>
          </table>
        </section>

        <section :id="sections[1].id">
          <h3>2. 坐标系统与投影</h3>
          <p>
            输入与输出均使用 WGS84 经纬度（EPSG:4326），内部几何计算使用 Web 墨卡托
            （EPSG:3857，单位米）。这样可以统一处理距离、旋转、包围盒与点包含判断。
          </p>
          <h4>2.1 投影公式</h4>
          <p>设经度 λ（弧度）、纬度 φ（弧度）、地球半径 R = 6378137 米，则：</p>
          <div class="formula">
            <code>x = R * λ</code>
            <code>y = R * ln(tan(π / 4 + φ / 2))</code>
          </div>
          <p>反算公式为：</p>
          <div class="formula">
            <code>λ = x / R</code>
            <code>φ = 2 * atan(exp(y / R)) - π / 2</code>
          </div>

          <h4>2.2 为什么使用平面坐标</h4>
          <ul>
            <li>网格布点、旋转、包围盒与缓冲判断都可以用平面几何直接完成。</li>
            <li>多边形面积重心、点在多边形内、点到线段距离都有稳定的线性算法。</li>
            <li>避免在经纬度球面上直接做旋转与缓冲带来的复杂性。</li>
          </ul>

          <h4>2.3 尺度因子说明</h4>
          <p>
            Web 墨卡托在纬度 φ 处的局部比例因子为 k = 1 / cos(φ)，即投影平面上的 1 米对应地面
            约 cos(φ) 米。当前实现在投影平面上直接使用航向/旁向间距，因此中纬度地区的实际地面
            间距约为「投影间距 * cos(φ)」。以 φ = 34.2 度为例，cos(φ) 约为 0.827，实际地面间距
            会比设定值小，实际照片重叠度略高于设定值。这是一种偏保守的处理：照片更多、覆盖率更
            充分，代价是航程与飞行时长略有增加。
          </p>
          <p>
            如果需要严格等于设定重叠度，可把间距换算到投影平面后再布点，即
            <code>投影间距 = 地面间距 / cos(φ)</code>。本案例保留投影平面直接布点的做法，以便
            保持规则网格在各纬度上的形状稳定。
          </p>
        </section>

        <section :id="sections[2].id">
          <h3>3. 航测参数推导</h3>
          <p>
            相机视场角决定了在给定高度下单张照片覆盖的地面范围。参数计算以相对地面高度 AGL 为
            核心，结合航向/旁向重叠度得到航带间距，再由拍照间隔得到飞行地速。
          </p>
          <h4>3.1 常量</h4>
          <table>
            <thead>
              <tr><th>常量</th><th>数值</th><th>含义</th></tr>
            </thead>
            <tbody>
              <tr><td>VERTICAL_FOV</td><td>0.71 rad</td><td>相机垂直视场角，决定航向覆盖高度</td></tr>
              <tr><td>HORIZONTAL_FOV</td><td>1.26 rad</td><td>相机水平视场角，决定旁向覆盖宽度</td></tr>
              <tr><td>GSD_TO_AGL_CONST</td><td>29.7</td><td>GSD（厘米/像素）与 AGL（米）的换算系数</td></tr>
              <tr><td>MAX_GROUND_SPEED</td><td>12 m/s</td><td>地速上限</td></tr>
              <tr><td>CAPPED_GROUND_SPEED</td><td>11.5 m/s</td><td>超过上限时采用的实际地速</td></tr>
              <tr><td>GIMBAL_ANGLE</td><td>-80 度</td><td>航测默认云台俯仰角</td></tr>
            </tbody>
          </table>

          <h4>3.2 主公式</h4>
          <div class="formula">
            <code>GSD = AGL / 29.7</code>
            <code>AGL = GSD * 29.7</code>
            <code>Hf = AGL * VERTICAL_FOV</code>
            <code>Ws = AGL * HORIZONTAL_FOV</code>
            <code>df = Hf * (1 - Of / 100)</code>
            <code>ds = Ws * (1 - Os / 100)</code>
            <code>v = df / Δt</code>
            <code>if v &gt; 12 then v = 11.5</code>
          </div>
          <p>其中：</p>
          <ul>
            <li>Hf 为单张照片在航向上的地面覆盖高度；</li>
            <li>Ws 为单张照片在旁向上的地面覆盖宽度；</li>
            <li>Of、Os 分别为航向与旁向重叠度百分比；</li>
            <li>df、ds 分别为航向拍照间距与旁向航带间距；</li>
            <li>Δt 为拍照间隔，v 为飞行地速。</li>
          </ul>

          <h4>3.3 数值示例</h4>
          <p>取 AGL = 120 米、Of = 75%、Os = 70%、Δt = 2 秒：</p>
          <table>
            <thead>
              <tr><th>参数</th><th>计算</th><th>结果</th></tr>
            </thead>
            <tbody>
              <tr><td>GSD</td><td>120 / 29.7</td><td>4.04 cm/px</td></tr>
              <tr><td>Hf</td><td>120 * 0.71</td><td>85.2 m</td></tr>
              <tr><td>Ws</td><td>120 * 1.26</td><td>151.2 m</td></tr>
              <tr><td>df</td><td>85.2 * (1 - 0.75)</td><td>21.3 m</td></tr>
              <tr><td>ds</td><td>151.2 * (1 - 0.70)</td><td>45.36 m</td></tr>
              <tr><td>v</td><td>21.3 / 2</td><td>10.65 m/s</td></tr>
            </tbody>
          </table>

          <h4>3.4 地速上限</h4>
          <p>
            当推导出的地速超过 12 m/s 时，实际地速取 11.5 m/s，而不是直接截断到 12 m/s。这样可以
            留出控制余量，避免在最大速度附近飞行。地速上限由飞行器性能与遥控链路决定，属于飞行
            安全约束。
          </p>
        </section>

        <section :id="sections[3].id">
          <h3>4. 测区网格生成</h3>
          <p>
            网格生成的输入是平面坐标下的测区多边形、航向间距 df、旁向间距 ds 与航线旋转角 θ。
            输出是一组带航向角的网格点。
          </p>

          <h4>4.1 测区重心</h4>
          <p>使用多边形面积重心，退化时回退到顶点均值。面积重心公式为：</p>
          <div class="formula">
            <code>A = 0.5 * Σ (x_i * y_(i+1) - x_(i+1) * y_i)</code>
            <code>Cx = (1 / (6A)) * Σ (x_i + x_(i+1)) * (x_i * y_(i+1) - x_(i+1) * y_i)</code>
            <code>Cy = (1 / (6A)) * Σ (y_i + y_(i+1)) * (x_i * y_(i+1) - x_(i+1) * y_i)</code>
          </div>
          <p>当 |A| 小于 1e-9 时，认为多边形退化，改用顶点坐标平均值作为重心。</p>

          <h4>4.2 扩展包围盒</h4>
          <p>
            为了在旋转后仍能覆盖整个测区，先取原测区包围盒，再取测区绕重心旋转 30 度后的包围盒，
            两者取并集作为布点范围。这样可以避免旋转后网格在测区边缘出现缺口。
          </p>
          <div class="formula">
            <code>bounds = union(bounds(AOI), bounds(rotate(AOI, 30°, centroid)))</code>
            <code>xCount = floor((maxX - minX) / df) + 1</code>
            <code>yCount = floor((maxY - minY) / ds) + 1</code>
          </div>

          <h4>4.3 布点与裁剪</h4>
          <ol>
            <li>在扩展包围盒内按 df 与 ds 生成规则网格点。</li>
            <li>把每个点绕重心旋转 θ 度，得到实际航带方向下的坐标。</li>
            <li>判断旋转后的点是否落在「测区向外缓冲 df 米」的范围内。</li>
            <li>保留落在范围内的点，并记录该点所在行的航向角。</li>
          </ol>
          <p>
            缓冲判断等价于：点在多边形内，或点到多边形边界的最近距离不超过 df。缓冲的作用是让
            最外侧航带略微越出测区边界，保证测区边缘也有足够覆盖。
          </p>

          <h4>4.4 行航向</h4>
          <p>
            每一行交替使用 -90 度与 90 度航向。相邻两行方向相反，使航线在行末自然折返，形成往返
            蛇形路径。行航向在后续蛇形构造中还会被用于分段与倒序。
          </p>

          <h4>4.5 复杂度</h4>
          <p>
            设网格点数为 N，测区边界顶点数为 E，则布点阶段的时间复杂度为 O(N * E)，空间复杂度为
            O(N)。对于公里级测区与米级间距，N 通常在数百到数千量级，浏览器端可以实时完成。
          </p>
        </section>

        <section :id="sections[4].id">
          <h3>5. 蛇形航线构造</h3>
          <p>
            网格点本身是无序集合。蛇形构造把同一行的点连成一条单向航段，并让相邻航段首尾相接，
            形成一条连续的往返航线。
          </p>

          <h4>5.1 按航向分段</h4>
          <p>
            顺序扫描网格点，连续相同航向的点归为同一段。每一段记录其点索引与航向角。然后对所有
            -90 度的段做倒序处理，使该段的方向与相邻段衔接。
          </p>

          <h4>5.2 边缘段处理</h4>
          <p>
            第一段与最后一段称为边缘段。边缘段不裁剪落在测区外的点，以保持与相邻网格的重叠。对
            中间段，若落在测区外的点数超过 2 个，则去掉最外侧的首尾两个外点；若不超过 2 个，则
            保留整段。这样可以减少无效航程，同时避免在测区边缘产生覆盖缺口。
          </p>

          <h4>5.3 转向缓冲点</h4>
          <p>
            每段在首尾各补一个不拍照的缓冲点，为转弯留出空间。设段首点为 (x0, y0)，航向为 a，
            航向间距为 df，则缓冲点偏移为：
          </p>
          <div class="formula">
            <code>a = -90: startX = x0 + df, endX = x1 - df</code>
            <code>a = +90: startX = x0 - df, endX = x1 + df</code>
            <code>buffer = rotate((offsetX, y), θ, origin=(x, y))</code>
          </div>
          <p>
            偏移后再绕该点旋转 θ 度，使缓冲点与旋转后的航带方向一致。缓冲点标记为不拍照，但仍
            作为航线的一部分参与航程与时长统计。
          </p>

          <h4>5.4 段结构</h4>
          <p>构造完成后，每一段的结构为：</p>
          <div class="formula">
            <code>[bufferStart, p0, p1, ..., pn, bufferEnd]</code>
          </div>
          <p>
            其中 p0 到 pn 为拍照点，bufferStart 与 bufferEnd 为转向缓冲点。相邻段之间通过首尾
            缓冲点平滑衔接，形成完整的蛇形航线。
          </p>
        </section>

        <section :id="sections[5].id">
          <h3>6. 起飞点与禁飞区</h3>
          <h4>6.1 起飞点前置</h4>
          <p>
            若提供了起飞点，先比较起飞点到航线首点与末点的距离。如果起飞点离末点更近，则把整条
            航线倒序，使飞行器从更近的一端进入。然后在校验后的航线最前面插入起飞点，航向为 0
            度，云台角为 -80 度，不拍照。
          </p>
          <div class="formula">
            <code>if dist(takeoff, last) &lt; dist(takeoff, first) then reverse(path)</code>
            <code>path = [takeoff, ...path]</code>
          </div>

          <h4>6.2 禁飞区剔除</h4>
          <p>
            禁飞区使用射线法判断点是否落在多边形内。对每个航点，只要落在任意一个禁飞区内，就从
            航线中剔除。剔除发生在航线模式压缩之后，因此被剔除的点不会留下空位。
          </p>
          <div class="formula">
            <code>inside = false</code>
            <code>for each edge (i, j):</code>
            <code>  if ((yi &gt; y) != (yj &gt; y)) and (x &lt; (xj - xi) * (y - yi) / (yj - yi) + xi):</code>
            <code>    inside = not inside</code>
          </div>
          <p>
            射线法对凹多边形同样有效。边界上的点按约定视为不在禁飞区内；如果需要严格排除边界，
            可以额外做点到边界的距离判断。
          </p>

          <h4>6.3 处理顺序</h4>
          <ol>
            <li>生成网格与蛇形航线。</li>
            <li>按起飞点距离决定是否倒序，并前置起飞点。</li>
            <li>按模式压缩航点（waylines 模式）。</li>
            <li>剔除禁飞区内的航点。</li>
            <li>重排连续序号并统计航程与时长。</li>
          </ol>
        </section>

        <section :id="sections[6].id">
          <h3>7. 航线模式与统计</h3>
          <h4>7.1 waypoints 模式</h4>
          <p>
            保留全部网格拍照点与转向缓冲点。每个拍照点都带有拍照动作，适合需要逐点触发快门或
            逐点设置云台的场景。航点数量较多，文件体积与飞控解析压力也更大。
          </p>

          <h4>7.2 waylines 模式</h4>
          <p>
            把每一段压缩为折线：若段内点数大于 4，只保留首两点与末两点；否则保留整段。压缩后
            所有点的拍照标记设为 false，航线以折线航段方式执行，适合由飞行器按航段连续飞行、
            由载荷按间隔拍照的场景。
          </p>
          <div class="formula">
            <code>if (segmentEnd - segmentStart) &gt; 4:</code>
            <code>  keep first two and last two points</code>
            <code>else: keep the whole segment</code>
          </div>
          <p>
            注意：waylines 模式不再携带逐点拍照动作。如果需要逐点拍照，请使用 waypoints 模式，
            或使用地形跟随简化后的 waypoints 航线。
          </p>

          <h4>7.3 航程与时长</h4>
          <p>
            航程按相邻航点的平面距离累加，纬度方向使用每度约 111320 米，经度方向再乘以
            cos(平均纬度)。预计时长等于航程除以地速。
          </p>
          <div class="formula">
            <code>dx = (lon2 - lon1) * 111320 * cos((lat1 + lat2) / 2)</code>
            <code>dy = (lat2 - lat1) * 111320</code>
            <code>distance += sqrt(dx * dx + dy * dy)</code>
            <code>duration = distance / groundSpeed</code>
          </div>
          <p>
            这里的航程是水平投影距离，不包含爬升、下降与转弯减速。实际飞行时长通常略大于该估计。
          </p>
        </section>

        <section :id="sections[7].id">
          <h3>8. 地形采样与执行高度</h3>
          <h4>8.1 地形采样</h4>
          <p>
            使用世界地形服务对每个航点采样地表高程。采样按每批 512 个点分批执行，避免单次请求
            过大。采样结果写入航点的 terrainHeight 字段，用于三维渲染与执行高度计算。
          </p>
          <div class="formula">
            <code>for batch in chunks(waypoints, 512):</code>
            <code>  sampleTerrainMostDetailed(terrainProvider, batch)</code>
          </div>

          <h4>8.2 相对起飞点的执行高度</h4>
          <p>
            DJI WPML 的 executeHeight 采用相对起飞点的高度。以航线首点的地表高程为基准，逐点
            叠加地形高差，得到每个航点的执行高度：
          </p>
          <div class="formula">
            <code>executeHeight_i = AGL + (terrainHeight_i - terrainHeight_base)</code>
          </div>
          <p>
            其中 terrainHeight_base 为首个航点的地表高程。这样飞行器在起伏地形上可以保持相对
            地面的恒定高度，同时 WPML 中记录的是相对起飞点的统一高度基准。
          </p>

          <h4>8.3 无地形时的退化</h4>
          <p>
            如果地形服务不可用或未启用地形，terrainHeight 为空，执行高度退化为常量 AGL。此时
            航线在椭球面上是水平的，地形跟随简化也不会产生额外压缩。
          </p>
        </section>

        <section :id="sections[8].id">
          <h3>9. 地形跟随简化算法</h3>
          <p>
            地形跟随的目标是：在保证相对地面高度偏差不超过容差 T 的前提下，尽可能删除中间航点，
            把密集航点压缩为稀疏折线。这样既保留了地形跟随效果，又减少了航点数量与文件体积。
          </p>

          <h4>9.1 数据准备</h4>
          <p>
            对每个航段，把航点转换到 EPSG:3857 平面坐标 (x, y)，高度 z 使用相对起飞点的执行
            高度。由于所有点减去同一个基准高度，高差的比较结果与使用绝对地形高程一致。
          </p>

          <h4>9.2 算法步骤</h4>
          <ol>
            <li>保留航线首个航点（通常是起飞点）。</li>
            <li>对其余航点按航向角切分为若干单向航段。</li>
            <li>对每个航段，若点数不超过 4，直接保留整段。</li>
            <li>否则，初始保留首两点与末两点，作为「守护点」。</li>
            <li>在相邻守护点之间执行注入，找到偏差最大且超过容差的中间点。</li>
            <li>重复注入，直到所有中间点的偏差都在容差内。</li>
            <li>按守护点集合过滤原航段，并重排连续序号。</li>
          </ol>

          <h4>9.3 注入过程</h4>
          <p>
            设相邻守护点为 A 与 B，位置为 pa 与 pb，高度为 za 与 zb。对 A、B 之间的每个中间点
            Pj，按直线插值计算期望高度，并求实际高度与期望高度之差：
          </p>
          <div class="formula">
            <code>run = |B - A|</code>
            <code>slope = (zb - za) / run        (run &gt; 0)</code>
            <code>drift_j = |Pj - A|</code>
            <code>expected_j = za + drift_j * slope</code>
            <code>diff_j = |zj - expected_j|</code>
          </div>
          <p>
            在所有 diff_j 中找最大值。如果最大值大于容差 T，就把对应点插入守护点集合；否则该段
            不需要更多点。每个段每次最多注入一个点。
          </p>

          <h4>9.4 迭代与终止</h4>
          <p>
            注入后守护点集合增大，下一次迭代会在更短的区间上重新检查。由于每次迭代要么不新增
            守护点，要么至少新增一个，算法必然在有限步内终止。最坏情况下所有中间点都会成为
            守护点，此时退化为原始密集航线。
          </p>
          <div class="formula">
            <code>keep = {p0, p1, p(n-2), p(n-1)}</code>
            <code>repeat:</code>
            <code>  next = inject(keep)</code>
            <code>  if next == keep: break</code>
            <code>  keep = next</code>
          </div>

          <h4>9.5 数值示例</h4>
          <p>
            取一段 6 个点，x 分别为 0、10、20、30、40、50，z 分别为 100、101、103、100、99、100，
            容差 T = 2.0 米。初始守护点为第 0、1、4、5 点。
          </p>
          <table>
            <thead>
              <tr><th>点</th><th>x</th><th>z</th><th>到 A 的距离</th><th>期望高度</th><th>偏差</th><th>结论</th></tr>
            </thead>
            <tbody>
              <tr><td>P1 (A)</td><td>10</td><td>101</td><td>0</td><td>101.00</td><td>0.00</td><td>守护点</td></tr>
              <tr><td>P2</td><td>20</td><td>103</td><td>10</td><td>100.33</td><td>2.67</td><td>注入</td></tr>
              <tr><td>P3</td><td>30</td><td>100</td><td>20</td><td>99.67</td><td>0.33</td><td>可删除</td></tr>
              <tr><td>P4 (B)</td><td>40</td><td>99</td><td>30</td><td>99.00</td><td>0.00</td><td>守护点</td></tr>
            </tbody>
          </table>
          <p>
            最大偏差 2.67 米大于容差 2.0 米，因此注入 P2。注入后 P1 到 P2、P2 到 P4 之间都没有
            中间点，迭代结束。最终保留 P0、P1、P2、P4、P5，删除 P3。若容差改为 3.0 米，则最大
            偏差小于容差，P2 与 P3 都可以删除。
          </p>

          <h4>9.6 复杂度与正确性</h4>
          <p>
            设航段点数为 n。每次注入扫描当前守护点之间的全部中间点，单次扫描最多 O(n)；最多注入
            n - 4 个点，因此最坏时间复杂度为 O(n^2)，空间复杂度为 O(n)。实际地形通常较平滑，
            注入次数远小于最坏情况，复杂度接近 O(n log n)。
          </p>
          <p>
            正确性依据：每次只注入当前偏差最大的点，且注入后该点成为守护点，区间被切分得更短。
            当算法终止时，任意相邻守护点之间的所有中间点偏差都不超过容差，因此整条航线的 AGL
            偏差都被容差约束。
          </p>

          <h4>9.7 边界情况</h4>
          <ul>
            <li>航段点数不超过 4：不压缩，直接保留。</li>
            <li>run 为 0：坡度取 0，避免除零。</li>
            <li>容差很小：几乎所有点都会被保留，结果接近原始航线。</li>
            <li>容差很大：只保留首两点与末两点，压缩率最高。</li>
            <li>航向变化处：分段处理，不会跨段插值。</li>
          </ul>
        </section>

        <section :id="sections[9].id">
          <h3>10. WPML 与 GeoJSON 导出</h3>
          <h4>10.1 KMZ 结构</h4>
          <div class="formula">
            <code>wpmz/</code>
            <code>  template.kml   任务级配置</code>
            <code>  waylines.wpml  航点与动作</code>
          </div>

          <h4>10.2 template.kml</h4>
          <table>
            <thead>
              <tr><th>字段</th><th>取值</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr><td>flyToWaylineMode</td><td>safely</td><td>安全模式飞向航线起点</td></tr>
              <tr><td>finishAction</td><td>goHome</td><td>任务结束后返航</td></tr>
              <tr><td>exitOnRCLost</td><td>goContinue</td><td>遥控失联时的退出策略</td></tr>
              <tr><td>executeRCLostAction</td><td>goBack</td><td>遥控失联时的执行动作</td></tr>
              <tr><td>globalTransitionalSpeed</td><td>2.5 m/s</td><td>全局过渡速度</td></tr>
              <tr><td>globalRTHHeight</td><td>首点执行高度</td><td>全局返航高度</td></tr>
              <tr><td>droneEnumValue</td><td>68</td><td>机型枚举占位值，按实际机型调整</td></tr>
            </tbody>
          </table>

          <h4>10.3 waylines.wpml</h4>
          <p>Folder 级字段包括：</p>
          <ul>
            <li>templateId、waylineId：航线标识；</li>
            <li>executeHeightMode：relativeToStartPoint，表示执行高度相对起点；</li>
            <li>distance、duration：航程与时长估计；</li>
            <li>globalWaypointTurnMode：航点转弯模式；</li>
            <li>globalUseStraightLine：直线航段开关；</li>
            <li>autoFlightSpeed：自动飞行速度。</li>
          </ul>
          <p>每个 Placemark 包含：</p>
          <ul>
            <li>Point 与 coordinates：经度、纬度（高度由 executeHeight 单独给出）；</li>
            <li>wpml:index：连续航点序号；</li>
            <li>wpml:executeHeight：相对起点的执行高度；</li>
            <li>wpml:waypointSpeed：该航点速度；</li>
            <li>wpml:waypointHeadingParam：航向模式、航向角、兴趣点等；</li>
            <li>actionGroup 1：到达点触发，拍照或云台旋转；</li>
            <li>actionGroup 2：云台均匀旋转动作。</li>
          </ul>

          <h4>10.4 动作规则</h4>
          <p>
            拍照点使用 takePhoto 动作。不拍照的点使用 gimbalRotate 动作，把云台俯仰设置到指定
            角度。45 度横滚角会被转换为 -90 度俯仰加 -45 度横滚，以兼容横滚控制。每个航点还
            附带一个 gimbalEvenlyRotate 动作，用于在航段间平滑调整云台。
          </p>

          <h4>10.5 GeoJSON</h4>
          <p>
            GeoJSON 输出为 FeatureCollection，每个航点是一个 Point，坐标为经度、纬度、执行高度。
            属性包含序号、航向、拍照标记、云台角、速度、执行高度与地表高程。集合级属性记录重叠度、
            AGL、GSD、地速、航程与时长，便于在 GIS 工具中复核。
          </p>
          <p>坐标输出保留 8 位小数，约等于厘米级定位精度；执行高度保留 2 位小数。</p>
        </section>

        <section :id="sections[10].id">
          <h3>11. 三维渲染与回放</h3>
          <h4>11.1 场景图层</h4>
          <ul>
            <li>测区多边形：半透明蓝色填充与高亮边线，贴地显示；</li>
            <li>禁飞区：半透明红色填充与边线，贴地显示；</li>
            <li>航线：带发光的折线，高度为地表高程加 AGL；</li>
            <li>航点：起飞点、拍照点、普通航点使用不同颜色与尺寸；</li>
            <li>无人机模型：按航向旋转，沿航线移动。</li>
          </ul>

          <h4>11.2 回放数学</h4>
          <p>
            回放以地面距离为参数。先对航线累计每段水平距离，得到累计距离数组。给定飞行时间 t
            与地速 v，目标距离为 t * v。在累计距离数组中定位所在线段，按比例插值得到经纬度与
            高度，再由线段方向计算航向角。
          </p>
          <div class="formula">
            <code>distance = elapsed * groundSpeed</code>
            <code>t = (distance - cum[i]) / (cum[i+1] - cum[i])</code>
            <code>position = lerp(point[i], point[i+1], t)</code>
            <code>heading = atan2(dLon * cos(lat), dLat)</code>
          </div>

          <h4>11.3 跟随视角</h4>
          <p>
            开启跟随后，相机以无人机位置为目标，使用航向角、俯仰角与跟随距离构造
            HeadingPitchRange，并调用 lookAt 把相机锁定在无人机后方。关闭跟随时解除相机变换，
            恢复自由视角。
          </p>

          <h4>11.4 地形与影像</h4>
          <p>
            场景加载世界地形与 Bing 影像。地形采样使用最高细节级别，保证执行高度与渲染高度
            一致。若地形服务不可用，自动退化为椭球面，并在状态栏提示。
          </p>
        </section>

        <section :id="sections[11].id">
          <h3>12. 参数影响与调参</h3>
          <table>
            <thead>
              <tr><th>调整项</th><th>直接影响</th><th>结果</th></tr>
            </thead>
            <tbody>
              <tr><td>提高 AGL</td><td>GSD 增大、覆盖范围增大、间距增大</td><td>分辨率降低，航点减少，航程缩短</td></tr>
              <tr><td>提高航向重叠度</td><td>航向间距减小</td><td>拍照点增多，航程与时长增加</td></tr>
              <tr><td>提高旁向重叠度</td><td>旁向间距减小</td><td>航带数增多，航程与时长增加</td></tr>
              <tr><td>提高拍照间隔</td><td>地速降低</td><td>飞行更慢，时长增加</td></tr>
              <tr><td>调整旋转角</td><td>航带走向改变</td><td>影响航带数量与转弯次数</td></tr>
              <tr><td>提高地形跟随容差</td><td>允许更大的 AGL 偏差</td><td>航点更少，压缩率更高</td></tr>
              <tr><td>启用 GSD 优先</td><td>由 GSD 反算 AGL</td><td>直接锁定分辨率目标</td></tr>
            </tbody>
          </table>

          <h4>推荐调参流程</h4>
          <ol>
            <li>先确定成图比例与 GSD 目标，必要时启用 GSD 优先。</li>
            <li>根据地形起伏与安全余量设置 AGL，确保最低离地高度满足要求。</li>
            <li>设置航向与旁向重叠度，通常航向高于旁向。</li>
            <li>根据相机快门能力与地速上限设置拍照间隔。</li>
            <li>用航线旋转角减少转弯次数或避开禁飞区。</li>
            <li>开启地形跟随，按地形复杂度调整容差，观察航点数量与 AGL 偏差。</li>
          </ol>
        </section>

        <section :id="sections[12].id">
          <h3>13. 边界条件与限制</h3>
          <ul>
            <li>
              投影尺度：间距在投影平面上使用，中纬度地区实际地面间距约为投影间距乘以 cos(纬度)，
              实际重叠度略高于设定值。
            </li>
            <li>
              包围盒扩展使用固定 30 度旋转。对于非常狭长的测区与远离 30 度的旋转角，可能出现
              边缘覆盖不足，建议通过三维场景检查覆盖情况。
            </li>
            <li>当前为二维航测语义，不生成倾斜摄影的双角度三维航点。</li>
            <li>
              waylines 模式会清除逐点拍照标记。若需要逐点快门，应使用 waypoints 模式或地形跟随
              简化后的 waypoints 航线。
            </li>
            <li>机型枚举值为固定占位值，导出后需按实际飞行器型号调整。</li>
            <li>航程与时长为水平投影估计，不包含爬升、下降、转弯减速与风的影响。</li>
            <li>本算法不处理空域审批、障碍物避让、电量与返航策略，实际飞行前需另行评估。</li>
            <li>地形采样依赖地形服务可用性，服务异常时执行高度退化为常量 AGL。</li>
          </ul>
        </section>

        <section :id="sections[13].id">
          <h3>14. 术语与符号</h3>
          <table>
            <thead>
              <tr><th>术语 / 符号</th><th>含义</th></tr>
            </thead>
            <tbody>
              <tr><td>AGL</td><td>相对地面高度，米</td></tr>
              <tr><td>GSD</td><td>地面分辨率，厘米/像素</td></tr>
              <tr><td>Of / Os</td><td>航向重叠度 / 旁向重叠度，百分比</td></tr>
              <tr><td>Hf / Ws</td><td>单张照片的航向覆盖高度 / 旁向覆盖宽度，米</td></tr>
              <tr><td>df / ds</td><td>航向拍照间距 / 旁向航带间距，米</td></tr>
              <tr><td>Δt</td><td>拍照间隔，秒</td></tr>
              <tr><td>θ</td><td>航线旋转角，度</td></tr>
              <tr><td>T</td><td>地形跟随容差，米</td></tr>
              <tr><td>AOI</td><td>测区边界多边形</td></tr>
              <tr><td>wayline</td><td>单向航段，由同一航向的连续航点组成</td></tr>
              <tr><td>executeHeight</td><td>WPML 中相对起飞点的执行高度，米</td></tr>
              <tr><td>RTH</td><td>返航高度，米</td></tr>
              <tr><td>KMZ</td><td>包含 KML / WPML 文件的压缩包</td></tr>
              <tr><td>WPML</td><td>DJI 航线文件格式，本案例使用 1.0.2</td></tr>
            </tbody>
          </table>
          <p class="doc-end">
            以上内容覆盖从坐标投影、参数推导、网格与蛇形航线、地形跟随简化到 WPML 导出的完整
            算法链路。调参时可结合三维场景与导出文件交叉验证。
          </p>
        </section>
      </article>
    </div>
  </div>
</template>

<style scoped>
.doc-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  background: rgba(4, 18, 30, 0.97);
  color: #dbedf5;
  font-family: 'Segoe UI', 'Microsoft YaHei', Arial, sans-serif;
}
.doc-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid rgba(91, 255, 226, 0.22);
  background: rgba(8, 30, 46, 0.96);
}
.doc-head-text h2 {
  margin: 0 0 4px;
  font-size: 16px;
  letter-spacing: 0.03em;
}
.doc-head-text p {
  margin: 0;
  font-size: 11px;
  color: #7da9b8;
}
.doc-close {
  flex: none;
  padding: 6px 14px;
  border: 1px solid rgba(91, 255, 226, 0.42);
  border-radius: 6px;
  background: rgba(25, 60, 80, 0.9);
  color: #bff7ec;
  font-size: 12px;
  cursor: pointer;
}
.doc-close:hover {
  background: rgba(35, 86, 110, 0.98);
  color: #ffffff;
}
.doc-body {
  flex: 1;
  display: flex;
  min-height: 0;
}
.doc-toc {
  flex: none;
  width: 210px;
  overflow-y: auto;
  padding: 12px 8px 24px;
  border-right: 1px solid rgba(91, 255, 226, 0.14);
  background: rgba(6, 24, 38, 0.92);
}
.toc-item {
  display: block;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #8fbac8;
  font-size: 11.5px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}
.toc-item:hover {
  background: rgba(30, 70, 92, 0.7);
  color: #e6fbff;
}
.doc-content {
  flex: 1;
  overflow-y: auto;
  padding: 16px 22px 60px;
  font-size: 12.5px;
  line-height: 1.75;
  scroll-behavior: smooth;
}
.doc-content section {
  padding-bottom: 18px;
  margin-bottom: 18px;
  border-bottom: 1px solid rgba(91, 255, 226, 0.1);
  scroll-margin-top: 12px;
}
.doc-content h3 {
  margin: 0 0 10px;
  font-size: 15px;
  color: #9ff3e4;
  letter-spacing: 0.02em;
}
.doc-content h4 {
  margin: 16px 0 6px;
  font-size: 13px;
  color: #cfeef7;
}
.doc-content p {
  margin: 6px 0;
  color: #c2dce6;
}
.doc-content ul,
.doc-content ol {
  margin: 6px 0;
  padding-left: 20px;
  color: #c2dce6;
}
.doc-content li {
  margin: 3px 0;
}
.doc-content table {
  width: 100%;
  margin: 8px 0;
  border-collapse: collapse;
  font-size: 11.5px;
}
.doc-content th,
.doc-content td {
  padding: 5px 8px;
  border: 1px solid rgba(91, 255, 226, 0.16);
  text-align: left;
  vertical-align: top;
}
.doc-content th {
  background: rgba(20, 58, 78, 0.85);
  color: #bff7ec;
  font-weight: 600;
}
.doc-content td {
  background: rgba(10, 34, 50, 0.55);
}
.doc-content code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(16, 48, 66, 0.9);
  color: #8fe3ff;
  font-family: 'JetBrains Mono', Consolas, monospace;
  font-size: 11.5px;
}
.formula {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 8px 0;
  padding: 8px 10px;
  border-left: 3px solid rgba(91, 255, 226, 0.5);
  border-radius: 4px;
  background: rgba(12, 40, 56, 0.75);
}
.formula code {
  background: transparent;
  padding: 0;
  color: #9ff3e4;
}
.doc-end {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 5px;
  background: rgba(20, 58, 78, 0.6);
  color: #9fc7d3;
  font-size: 11.5px;
}
@media (max-width: 720px) {
  .doc-toc {
    display: none;
  }
  .doc-content {
    padding: 12px 14px 40px;
  }
}
</style>
