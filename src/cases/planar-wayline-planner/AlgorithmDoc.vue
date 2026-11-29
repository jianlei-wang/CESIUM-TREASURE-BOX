<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

const emit = defineEmits<{ close: [] }>()

const sections = [
  { id: 'pwp-overview', label: '1. 总览与输入输出' },
  { id: 'pwp-project', label: '2. 坐标系与局部投影' },
  { id: 'pwp-footprint', label: '3. 相机覆盖与间距' },
  { id: 'pwp-angle', label: '4. 候选航向与自动择优' },
  { id: 'pwp-rows', label: '5. 扫描行布设' },
  { id: 'pwp-clip', label: '6. 扫描线裁剪' },
  { id: 'pwp-groups', label: '7. 拍照分块' },
  { id: 'pwp-order', label: '8. 蛇形排序与代价' },
  { id: 'pwp-path', label: '9. 测区内最短转场' },
  { id: 'pwp-stats', label: '10. 照片数与时长' },
  { id: 'pwp-render', label: '11. 三维渲染与回放' },
  { id: 'pwp-tuning', label: '12. 参数影响与调参' },
  { id: 'pwp-limits', label: '13. 边界条件与限制' },
  { id: 'pwp-glossary', label: '14. 术语与符号' }
]

function scrollTo(id: string): void {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="doc-overlay" role="dialog" aria-modal="true" aria-label="面状区域正射航线算法详细说明">
    <header class="doc-head">
      <div class="doc-head-text">
        <h2>面状区域正射航线算法详解</h2>
        <p>局部投影 · 覆盖推导 · 扫描裁剪 · 拍照分块 · 可见图最短转场</p>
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
            本案例把「自由多边形测区、相机参数与重叠率」转换为一条可在三维地球上执行的正射航线。
            算法在局部平面内完成几何计算，再把结果回投到经纬度用于渲染与回放。整体流程如下：
          </p>
          <ol>
            <li>投影：以测区中心建立局部东北天平面，把经纬度转换为米制坐标。</li>
            <li>覆盖：由相对高度与视场角计算单张照片覆盖尺寸，再结合重叠率得到航带间距与拍照间距。</li>
            <li>定角：收集测区各边走向作为候选扫描角，逐一评分并选出综合代价最小的方向。</li>
            <li>布行：在旋转坐标系中按航带间距布置平行扫描线，裁剪为测区内部的扫描区间。</li>
            <li>分块：把相邻航带上沿线重叠的区间合并为拍照分块，形成连续的拍摄单元。</li>
            <li>排序：枚举四种往返起始方式，按蛇形方式排列区间并计算总代价。</li>
            <li>转场：在测区可见图内用最短路径连接相邻区间，避免转场穿出边界。</li>
            <li>统计与回放：得到航程、转弯数、照片数与时长，并在场景中渲染与飞行回放。</li>
          </ol>

          <h4>输入</h4>
          <table>
            <thead><tr><th>输入项</th><th>含义</th><th>约束</th></tr></thead>
            <tbody>
              <tr><td>测区多边形</td><td>经纬度顶点环</td><td>至少 3 个非共线顶点，允许凹多边形</td></tr>
              <tr><td>相对高度 H</td><td>相机到地面高度，米</td><td>大于 0</td></tr>
              <tr><td>水平视场角 hfov</td><td>相机横向视场，度</td><td>0~179 度</td></tr>
              <tr><td>垂直视场角 vfov</td><td>相机纵向视场，度</td><td>0~179 度</td></tr>
              <tr><td>旁向重叠率 Os</td><td>相邻航带照片的横向重叠比例</td><td>0~100%</td></tr>
              <tr><td>航向重叠率 Of</td><td>同航带相邻照片的纵向重叠比例</td><td>0~100%</td></tr>
              <tr><td>扫描角模式</td><td>自动择优或手动指定</td><td>手动角 0~179 度</td></tr>
              <tr><td>起飞点</td><td>用于进近段与时长估算</td><td>可选，可位于测区外</td></tr>
              <tr><td>巡航速度</td><td>航段飞行速度，米/秒</td><td>大于 0</td></tr>
            </tbody>
          </table>

          <h4>输出</h4>
          <table>
            <thead><tr><th>输出项</th><th>内容</th></tr></thead>
            <tbody>
              <tr><td>航线分段</td><td>扫描段与转场段，扫描段带拍照分块编号</td></tr>
              <tr><td>连续航迹</td><td>去除重复点后的完整点列，用于渲染与回放</td></tr>
              <tr><td>覆盖参数</td><td>航带间距、拍照间距、单张覆盖宽高</td></tr>
              <tr><td>统计量</td><td>扫描航程、转场航程、总航程、转弯数、照片数、时长</td></tr>
              <tr><td>评分</td><td>总航程、进近距离与转弯惩罚的加权代价</td></tr>
            </tbody>
          </table>
        </section>

        <section :id="sections[1].id">
          <h3>2. 坐标系与局部投影</h3>
          <p>
            输入使用 WGS84 经纬度。为了在同一平面上完成旋转、裁剪与最短路径计算，先在测区中心建立
            局部切平面坐标：x 轴指向东，y 轴指向北，单位米。
          </p>
          <h4>2.1 正投影</h4>
          <p>设参考点经度 λ0、纬度 φ0，经纬度每度对应的米数近似为：</p>
          <div class="formula">
            <code>mx = 111320 · cos(φ0)</code>
            <code>my = 110540</code>
          </div>
          <p>任意点（λ, φ）的局部坐标为：</p>
          <div class="formula">
            <code>x = (λ - λ0) · mx</code>
            <code>y = (φ - φ0) · my</code>
          </div>
          <h4>2.2 反投影</h4>
          <div class="formula">
            <code>λ = λ0 + x / mx</code>
            <code>φ = φ0 + y / my</code>
          </div>
          <h4>2.3 精度说明</h4>
          <p>
            局部切平面在几公里范围内误差很小，适合航线规划。经度方向用 cos(φ0) 缩放，使
            东西向距离与南北向距离具有一致的米制含义。若测区跨越较大纬度范围，可在采样时按
            每个点的纬度重新计算 mx，以进一步减小误差。
          </p>
          <h4>2.4 坐标约定</h4>
          <ul>
            <li>方位角以正北为 0 度，顺时针增大；方向向量为 (sinθ, cosθ)。</li>
            <li>旋转坐标系中以 along 表示沿扫描方向的坐标，以 cross 表示垂直扫描方向的坐标。</li>
            <li>所有几何谓词（点在多边形内、线段在多边形内）都在局部平面内计算。</li>
          </ul>
        </section>

        <section :id="sections[2].id">
          <h3>3. 相机覆盖与间距推导</h3>
          <h4>3.1 单张覆盖尺寸</h4>
          <p>相机光轴垂直向下时，地面覆盖宽度与长度由视场角和相对高度决定：</p>
          <div class="formula">
            <code>Wp = 2 · H · tan(hfov / 2)</code>
            <code>Lp = 2 · H · tan(vfov / 2)</code>
          </div>
          <p>其中 Wp 是横向覆盖宽度，Lp 是纵向覆盖长度。</p>

          <h4>3.2 航带间距</h4>
          <p>相邻航带需要满足旁向重叠率 Os，因此航带中心间距为：</p>
          <div class="formula">
            <code>ds = Wp · (1 - Os / 100)</code>
          </div>
          <p>Os 越大，ds 越小，航带越密，覆盖越充分，航程也越长。</p>

          <h4>3.3 拍照间距</h4>
          <p>同一航带内相邻照片需要满足航向重叠率 Of，因此拍照间距为：</p>
          <div class="formula">
            <code>df = Lp · (1 - Of / 100)</code>
          </div>
          <p>df 用于估算照片数量；飞行速度与快门能力结合后决定实际触发间隔。</p>

          <h4>3.4 参数校验</h4>
          <ul>
            <li>H 必须大于 0，否则无法定义覆盖范围。</li>
            <li>视场角需在 0~179 度之间，避免 tan 发散或退化。</li>
            <li>重叠率需在 0~100% 之间，等于 100% 时间距为 0，算法会拒绝。</li>
          </ul>
        </section>

        <section :id="sections[3].id">
          <h3>4. 候选航向与自动择优</h3>
          <h4>4.1 候选角来源</h4>
          <p>
            多边形扫描的最优方向通常与其长边或主轴走向一致。算法遍历测区每条边，计算边的方位角：
          </p>
          <div class="formula">
            <code>θ = atan2(Δx, Δy) · 180 / π</code>
            <code>θaxis = ((θ mod 180) + 180) mod 180</code>
          </div>
          <p>
            由于扫描轴是无向的，0 度与 180 度等价，因此把角度归一化到 0~180 度，并对相差小于
            0.1 度的方向去重。
          </p>

          <h4>4.2 自动择优流程</h4>
          <ol>
            <li>对每个候选角生成扫描行与区间。</li>
            <li>对每个角枚举四种往返起始方式，得到四条候选航线。</li>
            <li>按代价函数评分，保留该角度下的最优解。</li>
            <li>在所有角度中取全局代价最小者作为最终航线。</li>
          </ol>

          <h4>4.3 代价函数</h4>
          <div class="formula">
            <code>cost = Ltotal + Lentry + Nturn · max(ds, 5)</code>
          </div>
          <p>
            Ltotal 是扫描与转场航程之和，Lentry 是起飞点到首航点的进近距离，Nturn 是方向变化超过
            5 度的转弯次数。转弯惩罚让算法倾向选择转弯更少、更顺直的方向。
          </p>

          <h4>4.4 手动指定</h4>
          <p>
            手动模式下只计算给定角度，适合已有测绘经验、需要固定航带走向或规避特定区域的场景。
            手动角同样会归一化到 0~180 度。
          </p>
        </section>

        <section :id="sections[4].id">
          <h3>5. 扫描行布设</h3>
          <h4>5.1 旋转到扫描坐标系</h4>
          <p>给定扫描角 θ，把每个顶点转换为 along/cross 坐标：</p>
          <div class="formula">
            <code>along = x · sinθ + y · cosθ</code>
            <code>cross = x · cosθ - y · sinθ</code>
          </div>

          <h4>5.2 以中心为基准等距展开</h4>
          <p>
            计算所有顶点 cross 的最小值与最大值，取其中点作为基准线，然后按航带间距向两侧等距展开：
          </p>
          <div class="formula">
            <code>c0 = (crossMin + crossMax) / 2</code>
            <code>ci = c0 ± k · ds, k = 1, 2, 3, ...</code>
          </div>
          <p>
            当某一侧的新位置超出 cross 范围时停止该侧扩展，直到两侧都无法再新增为止。以中心
            为基准可以保证航带分布对称，避免整体偏移造成的边缘空隙。
          </p>

          <h4>5.3 航带数量</h4>
          <p>航带数量由测区在 cross 方向的跨度与航带间距决定，理论上约为：</p>
          <div class="formula">
            <code>Nrow ≈ ceil((crossMax - crossMin) / ds) + 1</code>
          </div>
          <p>实现中最多生成 400 条航带，避免极端参数导致计算量失控。</p>
        </section>

        <section :id="sections[5].id">
          <h3>6. 扫描线裁剪</h3>
          <p>
            一条扫描线在旋转坐标系中表示为 cross = c 的直线。为了得到测区内部的有效区间，需要
            求它与多边形各边的交点。
          </p>
          <h4>6.1 交点条件</h4>
          <p>对每条边 (p, q)，当且仅当两个端点的 cross 值跨越 c 时存在交点：</p>
          <div class="formula">
            <code>(p.cross ≤ c 且 q.cross &gt; c) 或 (q.cross ≤ c 且 p.cross &gt; c)</code>
          </div>
          <p>交点沿扫描方向的坐标为：</p>
          <div class="formula">
            <code>t = (c - p.cross) / (q.cross - p.cross)</code>
            <code>along = p.along + (q.along - p.along) · t</code>
          </div>

          <h4>6.2 排序与配对</h4>
          <p>
            把所有交点按 along 升序排列并去除重复值。对于简单多边形，相邻两个交点之间的线段
            位于多边形内部，因此按顺序两两配对即得到内部区间：
          </p>
          <div class="formula">
            <code>interval = [along[0], along[1]], [along[2], along[3]], ...</code>
          </div>
          <p>
            凹多边形会自然产生多个区间，算法逐段保留，不会把跨过凹陷区域的线段误当成有效航段。
          </p>

          <h4>6.3 回投平面坐标</h4>
          <div class="formula">
            <code>x = sinθ · along + cosθ · cross</code>
            <code>y = cosθ · along - sinθ · cross</code>
          </div>
          <p>每个区间保存起点、终点、起止 along 值与所属拍照分块编号。</p>
        </section>

        <section :id="sections[6].id">
          <h3>7. 拍照分块</h3>
          <p>
            当测区存在凹陷或分叉时，同一条航带会出现多个不相连的区间。相邻航带上沿线方向有重叠
            的区间实际上属于同一块连续拍摄区域，应视为一个分块。
          </p>
          <h4>7.1 并查集</h4>
          <p>
            把所有区间视为节点，初始化每个节点的父节点为自身。对每一对相邻航带上的区间，判断
            它们的 along 区间是否重叠：
          </p>
          <div class="formula">
            <code>overlapStart = max(left.startAlong, right.startAlong)</code>
            <code>overlapEnd = min(left.endAlong, right.endAlong)</code>
            <code>若 overlapEnd ≥ overlapStart，则合并</code>
          </div>
          <p>
            合并使用带路径压缩的并查集，时间复杂度接近线性。合并完成后，把每个连通分量映射为
            紧凑的分块编号。
          </p>

          <h4>7.2 分块的意义</h4>
          <ul>
            <li>渲染时按分块着色，一眼看出测区被切成几块连续拍摄单元。</li>
            <li>照片数按分块分别统计，避免跨块累计造成重复计数。</li>
            <li>同分块内的转场可以保留分块编号，便于后续按块组织拍摄任务。</li>
          </ul>
        </section>

        <section :id="sections[7].id">
          <h3>8. 蛇形排序与代价</h3>
          <h4>8.1 四种枚举</h4>
          <p>为了找到综合代价最低的遍历顺序，算法枚举两个布尔开关：</p>
          <ul>
            <li>是否反转航带顺序（从 cross 小到大或从大到小）；</li>
            <li>第一条航带的初始飞行方向（正向或反向）。</li>
          </ul>
          <p>
            两者组合共四种方案。相邻航带交替反向，形成经典的蛇形（弓字形）扫描，使航带之间的
            转场距离尽量短。
          </p>

          <h4>8.2 排序规则</h4>
          <p>对每条航带内的多个区间先按 along 升序排列，若该航带需要反向则整体反转。</p>
          <div class="formula">
            <code>reverse = (rowIndex 为偶数) ? initialReverse : !initialReverse</code>
          </div>

          <h4>8.3 评分</h4>
          <p>
            每种方案在装配阶段得到扫描航程、转场航程、转弯数与进近距离，再计算：
          </p>
          <div class="formula">
            <code>score = Lscan + Ltransit + Lentry + Nturn · max(ds, 5)</code>
          </div>
          <p>取四种方案中 score 最小者作为该角度的最终航线。</p>
        </section>

        <section :id="sections[8].id">
          <h3>9. 测区内最短转场</h3>
          <p>
            相邻两个扫描区间之间的连接不能简单用直线，否则在凹多边形中可能穿出测区。算法使用
            可见图与 Dijkstra 求测区内部的最短路径。
          </p>
          <h4>9.1 可见图构建</h4>
          <p>
            节点集合由起点、终点与全部多边形顶点组成。对任意两个节点，若连接线段始终位于多边形
            内部或边界上，则建立一条边，边权为两点距离。
          </p>
          <h4>9.2 线段可见性判定</h4>
          <p>
            求线段与每条多边形边的交点参数（包含共线重叠端点），把所有参数限制到 [0, 1] 并排序
            去重。对相邻参数之间的中点判断是否位于多边形内部；只要有一个中点位于外部，线段就
            不可见。
          </p>
          <div class="formula">
            <code>中点 = lerp(start, end, (t[i] + t[i+1]) / 2)</code>
          </div>
          <h4>9.3 Dijkstra</h4>
          <p>
            在可见图上以起点为源点运行 Dijkstra，记录前驱节点，回溯得到最短路径。若起终点本身
            可见，则直接返回两点。若搜索失败，退化为「起点—最近的可见顶点—终点」的折线，保证
            不会中断规划。
          </p>
          <h4>9.4 复杂度</h4>
          <p>
            节点数为 m + 2（m 为多边形顶点数），边判断为 O(m)，Dijkstra 为 O(m²)。对于几十个
            顶点的测区和上百条航带，整体计算量很小，可在浏览器中实时重算。
          </p>
        </section>

        <section :id="sections[9].id">
          <h3>10. 照片数与时长</h3>
          <h4>10.1 照片数</h4>
          <p>
            对每个拍照分块，累加其扫描段长度，按拍照间距计算该块的拍照数：
          </p>
          <div class="formula">
            <code>photos(block) = floor(length(block) / df) + 1</code>
          </div>
          <p>把所有分块的拍照数相加即得总照片数。只在扫描段统计，转场段不计入拍照。</p>

          <h4>10.2 航程</h4>
          <div class="formula">
            <code>Lscan = Σ 扫描区间长度</code>
            <code>Ltransit = Σ 转场路径长度</code>
            <code>Ltotal = Lscan + Ltransit</code>
          </div>

          <h4>10.3 时长</h4>
          <p>进近段与航段使用不同速度：</p>
          <div class="formula">
            <code>T = Lentry / vTakeoff + Ltotal / vCruise</code>
          </div>
          <p>
            界面上额外计入每次转弯约 3 秒的减速与对准时间，得到更贴近实际的预计时长。
          </p>
        </section>

        <section :id="sections[10].id">
          <h3>11. 三维渲染与回放</h3>
          <h4>11.1 图层组织</h4>
          <ul>
            <li>测区面：半透明蓝色填充加高亮边线，贴地显示。</li>
            <li>扫描段：带发光的折线，颜色按拍照分块循环取自调色板。</li>
            <li>转场段：灰色虚线，宽度更细，与扫描段区分。</li>
            <li>航点：扫描区间端点绘制小圆点；航线起点用红色标记。</li>
            <li>起飞点：黄色标记与标签，并用黄色虚线连接到首航点。</li>
            <li>无人机：沿航迹移动，按航向旋转。</li>
          </ul>

          <h4>11.2 回放策略</h4>
          <p>
            回放以时间为参数。设总时长为 T，当前已飞行时间为 t，则进度比例为 r = t / T。
            将 r 映射到累计距离 L = r · Ltotal，再在累计距离数组中定位所在线段并插值出位置。
          </p>
          <div class="formula">
            <code>r = elapsed / duration</code>
            <code>L = r · Ltotal</code>
            <code>heading = atan2(Δx, Δy)</code>
          </div>

          <h4>11.3 跟随视角</h4>
          <p>
            开启跟随后，相机以无人机位置为目标，用航向、俯仰角与跟随距离构造
            HeadingPitchRange，并通过 lookAt 锁定在无人机后上方。关闭跟随时解除相机变换并
            回到全局俯视。
          </p>
        </section>

        <section :id="sections[11].id">
          <h3>12. 参数影响与调参</h3>
          <table>
            <thead><tr><th>调整项</th><th>直接影响</th><th>结果</th></tr></thead>
            <tbody>
              <tr><td>提高相对高度</td><td>单张覆盖变大，间距变大</td><td>航带减少、航程缩短、分辨率下降</td></tr>
              <tr><td>增大水平视场</td><td>航带间距变大</td><td>航带减少，边缘覆盖需关注</td></tr>
              <tr><td>增大垂直视场</td><td>拍照间距变大</td><td>照片减少</td></tr>
              <tr><td>提高旁向重叠</td><td>航带间距变小</td><td>航带增多、航程与照片增加</td></tr>
              <tr><td>提高航向重叠</td><td>拍照间距变小</td><td>照片增多</td></tr>
              <tr><td>切换扫描角</td><td>航带走向改变</td><td>改变航带数与转弯次数</td></tr>
              <tr><td>提高巡航速度</td><td>时长缩短</td><td>单位时间覆盖更大</td></tr>
            </tbody>
          </table>
          <h4>推荐调参流程</h4>
          <ol>
            <li>先根据成图比例与安全高度确定相对高度。</li>
            <li>按相机实际参数设置水平与垂直视场角。</li>
            <li>先设航向重叠高于旁向重叠，通常航向 75~85%，旁向 65~75%。</li>
            <li>先用自动择优观察扫描角与航带数，再决定是否手动指定。</li>
            <li>结合照片数、航程与预计时长调整重叠率，直到满足任务要求。</li>
          </ol>
        </section>

        <section :id="sections[12].id">
          <h3>13. 边界条件与限制</h3>
          <ul>
            <li>局部投影适用于几公里量级的测区，超大范围测区建议分块规划。</li>
            <li>航带数上限为 400，极端小间距参数会被截断。</li>
            <li>扫描线裁剪假设多边形为简单多边形，自相交多边形需要先修复。</li>
            <li>起点、终点与多边形顶点共线时，可见性判定按边界可见处理。</li>
            <li>照片数为几何估算，未考虑相机快门上限、存储与电池约束。</li>
            <li>时长为水平航程估算，不含爬升、下降、转弯减速与风的影响。</li>
            <li>本算法输出为规划航迹，不替代空域审批、障碍物避让与返航策略评估。</li>
            <li>三维场景中的高度为相对椭球面的常量高度，未叠加实景地形起伏。</li>
          </ul>
        </section>

        <section :id="sections[13].id">
          <h3>14. 术语与符号</h3>
          <table>
            <thead><tr><th>术语 / 符号</th><th>含义</th></tr></thead>
            <tbody>
              <tr><td>H</td><td>相对地面高度，米</td></tr>
              <tr><td>hfov / vfov</td><td>水平 / 垂直视场角，度</td></tr>
              <tr><td>Os / Of</td><td>旁向 / 航向重叠率，百分比</td></tr>
              <tr><td>Wp / Lp</td><td>单张照片横向覆盖宽度 / 纵向覆盖长度，米</td></tr>
              <tr><td>ds / df</td><td>航带间距 / 拍照间距，米</td></tr>
              <tr><td>along / cross</td><td>扫描坐标系中的沿线 / 横向坐标</td></tr>
              <tr><td>扫描区间</td><td>扫描线位于测区内部的一段有效线段</td></tr>
              <tr><td>拍照分块</td><td>相邻航带上路径重叠、属于同一连续拍摄区域的区间集合</td></tr>
              <tr><td>可见图</td><td>以多边形顶点与起终点为节点、以内部可见线段为边的图</td></tr>
              <tr><td>转场段</td><td>连接相邻扫描区间、位于测区内部的连接路径</td></tr>
              <tr><td>代价函数</td><td>综合航程、进近距离与转弯惩罚的评分</td></tr>
            </tbody>
          </table>
          <p class="doc-end">
            以上内容覆盖从局部投影、覆盖推导、扫描裁剪、拍照分块到可见图最短转场的完整算法链路。
            调参时可结合场景中的分块着色与统计指标交叉验证。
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
