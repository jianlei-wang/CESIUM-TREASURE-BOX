<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

const emit = defineEmits<{ close: [] }>()

const sections = [
  { id: 'omd-overview', label: '1. 总览与输入输出' },
  { id: 'omd-geometry', label: '2. 倾斜摄影几何' },
  { id: 'omd-strategy', label: '3. 云台俯仰定级' },
  { id: 'omd-angles', label: '4. 多方向角度集合' },
  { id: 'omd-expand', label: '5. 边缘扩展多边形' },
  { id: 'omd-distance', label: '6. 扩展距离推导' },
  { id: 'omd-routes', label: '7. 各方向航线生成' },
  { id: 'omd-radius', label: '8. 有效覆盖半径' },
  { id: 'omd-edge', label: '9. 边缘覆盖率评估' },
  { id: 'omd-stats', label: '10. 统计与时长' },
  { id: 'omd-render', label: '11. 三维渲染与回放' },
  { id: 'omd-tuning', label: '12. 参数影响与调参' },
  { id: 'omd-limits', label: '13. 边界条件与限制' },
  { id: 'omd-glossary', label: '14. 术语与符号' }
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
  <div class="doc-overlay" role="dialog" aria-modal="true" aria-label="倾斜摄影多方向航线算法详细说明">
    <header class="doc-head">
      <div class="doc-head-text">
        <h2>倾斜摄影多方向航线算法详解</h2>
        <p>云台俯仰定级 · 方向集合推导 · 边缘扩展 · 有效覆盖 · 边缘覆盖率</p>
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
            倾斜摄影需要让相机以一定俯仰角斜视地面，从而同时获取建筑立面与侧面纹理。单方向航线只能
            斜视一侧，容易产生遮挡与阴影侧缺失。本案例根据云台俯仰角自动决定采用 1、3、4 或 5 个方向，
            并在每个方向生成独立的平行航线，最后统计总航程与边缘覆盖率。
          </p>
          <h4>处理流程</h4>
          <ol>
            <li>参数校验：检查多边形、云台俯仰角、重叠率、照片尺寸与高度。</li>
            <li>投影：建立局部平面坐标系。</li>
            <li>定级：由云台俯仰角确定方向数量与方向集合。</li>
            <li>扩展：按倾斜几何推导边缘扩展距离，向外扩展作业多边形。</li>
            <li>生成：对每个方向在扩展多边形上生成覆盖航线，可含多次分块补飞。</li>
            <li>评估：计算有效覆盖半径与原始测区的边缘覆盖率。</li>
            <li>统计与回放：汇总总航程、航点、照片数、时长并支持三维回放。</li>
          </ol>

          <h4>输入</h4>
          <table>
            <thead><tr><th>输入项</th><th>含义</th><th>约束</th></tr></thead>
            <tbody>
              <tr><td>作业区域多边形</td><td>经纬度顶点环</td><td>至少 3 个非共线顶点</td></tr>
              <tr><td>云台俯仰角</td><td>相机向下倾斜角，度</td><td>负值，范围约 -80~-1 度</td></tr>
              <tr><td>主方向</td><td>主航线方向，度</td><td>0~179 度</td></tr>
              <tr><td>照片宽度/长度</td><td>单张照片地面覆盖尺寸，米</td><td>大于 0</td></tr>
              <tr><td>飞行高度</td><td>相机到地面高度，米</td><td>大于 0</td></tr>
              <tr><td>旁向/航向重叠率</td><td>相邻航带与照片的重叠比例</td><td>0~100%</td></tr>
              <tr><td>最大分块</td><td>单一方向允许的分块补飞上限</td><td>1~4</td></tr>
              <tr><td>巡航速度</td><td>航段飞行速度，米/秒</td><td>大于 0</td></tr>
            </tbody>
          </table>

          <h4>输出</h4>
          <table>
            <thead><tr><th>输出项</th><th>内容</th></tr></thead>
            <tbody>
              <tr><td>摄影模式</td><td>单方向垂直、3 方向十字、4 方向正交或 5 方向完整</td></tr>
              <tr><td>方向航线</td><td>每个方向的扫描与转场段、距离、说明</td></tr>
              <tr><td>扩展多边形</td><td>按扩展距离向外偏移后的作业边界</td></tr>
              <tr><td>覆盖参数</td><td>扩展距离、有效覆盖半径</td></tr>
              <tr><td>统计量</td><td>总航程、航点总数、照片数、边缘覆盖率、时长</td></tr>
            </tbody>
          </table>
        </section>

        <section :id="sections[1].id">
          <h3>2. 倾斜摄影几何</h3>
          <h4>2.1 斜视投影偏移</h4>
          <p>
            相机光轴与竖直方向夹角为 |pitch|，相机中心到地面成像中心的水平偏移量近似为：
          </p>
          <div class="formula">
            <code>offset = height · tan(|pitch|)</code>
          </div>
          <p>倾角越大，斜视距离越远，远处地物的立面信息越丰富，但近端容易出现遮挡。</p>

          <h4>2.2 倾斜对有效覆盖的影响</h4>
          <p>斜视时单张照片投影到水平地面的形状与面积会随倾角变化，有效覆盖半径随之收缩：</p>
          <div class="formula">
            <code>tiltFactor = cos(|pitch|)</code>
          </div>
          <p>
            倾角较小时近似垂直摄影，tiltFactor 接近 1；倾角较大时 tiltFactor 下降，需要更多方向或更密
            的航线来保证覆盖。
          </p>

          <h4>2.3 立面与遮挡</h4>
          <p>
            倾斜摄影的价值在于获取建筑物侧面。单个方向只能看到建筑的一侧，反向与正交方向可以补齐
            另外几侧，从而减少三维重建中的空洞与纹理缺失。
          </p>
        </section>

        <section :id="sections[2].id">
          <h3>3. 云台俯仰定级</h3>
          <p>算法按云台俯仰角绝对值把任务划分为四个等级：</p>
          <table>
            <thead><tr><th>俯仰角范围</th><th>摄影模式</th><th>方向数量</th></tr></thead>
            <tbody>
              <tr><td>小于 15 度</td><td>单方向垂直摄影</td><td>1</td></tr>
              <tr><td>15~30 度</td><td>3 方向十字交叉摄影</td><td>3</td></tr>
              <tr><td>30~45 度</td><td>4 方向正交摄影</td><td>4</td></tr>
              <tr><td>大于等于 45 度</td><td>5 方向完整摄影</td><td>5</td></tr>
            </tbody>
          </table>

          <h4>3.1 定级依据</h4>
          <ul>
            <li>倾角很小时斜视效果不明显，单方向垂直摄影即可满足正射需求。</li>
            <li>倾角适中时增加一横一纵的反向航线，用较少代价改善侧面覆盖。</li>
            <li>倾角较大时四个正交方向能覆盖建筑四面，避免单侧遮挡。</li>
            <li>倾角很大时采用均匀分布的五个方向，减少方向间的覆盖空隙。</li>
          </ul>

          <h4>3.2 优化标记</h4>
          <p>
            前三种模式视为经过方向裁剪的优化结果，第五种视为完整覆盖的保守结果。界面会展示对应的
            优化原因说明，便于判断是否值得增加方向。
          </p>
        </section>

        <section :id="sections[3].id">
          <h3>4. 多方向角度集合</h3>
          <p>设主方向为 θ，各模式的航线方向集合为：</p>
          <div class="formula">
            <code>1 方向：{ θ }</code>
            <code>3 方向：{ θ, θ+90, θ+180 }</code>
            <code>4 方向：{ θ, θ+90, θ+180, θ+270 }</code>
            <code>5 方向：{ θ, θ+72, θ+144, θ+216, θ+288 }</code>
          </div>
          <h4>4.1 方向归一化</h4>
          <p>航线方向是无向的，统一归一化到 0~180 度：</p>
          <div class="formula">
            <code>θaxis = ((θ mod 180) + 180) mod 180</code>
          </div>
          <p>
            归一化后 3 方向的 θ 与 θ+180 会落到同一扫描轴，但它们在倾斜摄影中表示相反朝向的斜视，
            需要分别保留为独立的拍摄方向。
          </p>

          <h4>4.2 方向与朝向</h4>
          <p>
            每个方向既决定航带的走向，也隐含相机的斜视朝向。相反方向用于拍摄建筑背面，正交方向用于
            拍摄侧面，五个方向则均匀覆盖一圈。
          </p>
        </section>

        <section :id="sections[4].id">
          <h3>5. 边缘扩展多边形</h3>
          <p>
            倾斜摄影时相机斜视，靠近测区边缘的地物可能落在视野之外。为保证边缘完整覆盖，需要把作业
            多边形向外扩展一定距离后再布设航线。
          </p>

          <h4>5.1 方向统一</h4>
          <p>先把多边形整理为逆时针方向，使每条边的外侧法向量方向一致：</p>
          <div class="formula">
            <code>signedArea &lt; 0 → 反转顶点顺序</code>
          </div>

          <h4>5.2 顶点外扩</h4>
          <p>对每个顶点，取相邻两条边的法向量并求角平分线，沿角平分线向外移动扩展距离：</p>
          <div class="formula">
            <code>normal1 = (-edge1.y, edge1.x)</code>
            <code>normal2 = (-edge2.y, edge2.x)</code>
            <code>bisector = normalize(normal1 + normal2)</code>
            <code>vertex' = vertex + bisector · expansionDistance</code>
          </div>

          <h4>5.3 退化处理</h4>
          <p>
            当两条边接近共线导致角平分线长度接近 0 时，退化为使用第一条边的法向量；若法向量也退化，
            则保持顶点不变，避免产生异常尖刺。
          </p>
        </section>

        <section :id="sections[5].id">
          <h3>6. 扩展距离推导</h3>
          <p>扩展距离综合照片覆盖尺寸、倾斜偏移与重叠率三方面因素：</p>
          <div class="formula">
            <code>maxCoverage = max(photoWidth, photoLength)</code>
            <code>tiltOffset = height · tan(|pitch|) · 0.5   (|pitch| &gt; 5)</code>
            <code>overlapFactor = 1 - min(sideOverlap, forwardOverlap) / 100 · 0.1</code>
            <code>baseExpansion = maxCoverage · 0.3</code>
            <code>expansion = (baseExpansion + tiltOffset · 0.4) · overlapFactor</code>
          </div>

          <h4>6.1 上下界约束</h4>
          <div class="formula">
            <code>minExpansion = maxCoverage · 0.2</code>
            <code>maxExpansion = maxCoverage · 0.5</code>
            <code>expansionDistance = clamp(expansion, minExpansion, maxExpansion)</code>
          </div>
          <p>
            上界取照片覆盖尺寸的一半，使原始边界始终落在最外侧航带照片的覆盖带内；下界保证即使倾角
            很小也有基本边缘余量，避免边界样本落在覆盖半径之外。
          </p>

          <h4>6.2 倾斜偏移系数</h4>
          <p>
            理论斜视偏移为 height · tan(|pitch|)，算法只取其一半的四成作为补充量，再与照片覆盖尺寸
            叠加并受上界约束。这样倾角增大时扩展距离单调增加，同时不会因斜视偏移过大而使边缘失去
            覆盖。
          </p>
        </section>

        <section :id="sections[6].id">
          <h3>7. 各方向航线生成</h3>
          <p>每个方向都在扩展后的多边形上执行一次覆盖航线规划，流程与面状覆盖一致：</p>
          <ol>
            <li>由照片尺寸与重叠率得到航带间距与拍照间距。</li>
            <li>在方向 θ 下旋转坐标系，等距布设平行扫描线。</li>
            <li>扫描线与扩展多边形求交，裁剪为内部区间。</li>
            <li>相邻航带交替反向形成蛇形扫描。</li>
            <li>区间之间用测区内可见图最短路径连接。</li>
            <li>如覆盖率不足，按正交方向补飞，最多达到最大分块数。</li>
          </ol>

          <h4>7.1 航带间距与拍照间距</h4>
          <div class="formula">
            <code>lineSpacing = photoWidth × (1 - sideOverlap / 100)</code>
            <code>pointSpacing = photoLength × (1 - forwardOverlap / 100)</code>
          </div>

          <h4>7.2 方向独立性</h4>
          <p>
            每个方向独立生成完整航线，互不共享航段。不同方向的角度通常不同，航带间距与转弯结构也随之
            不同，因此需要分别统计距离与航点。
          </p>
        </section>

        <section :id="sections[7].id">
          <h3>8. 有效覆盖半径</h3>
          <p>有效覆盖半径用于评估单张照片在倾斜状态下能够覆盖的水平范围：</p>
          <div class="formula">
            <code>baseRadius = max(photoWidth, photoLength) / 2</code>
            <code>tiltFactor = cos(|pitch|)</code>
            <code>overlapFactor = min(sideOverlap, forwardOverlap) / 100</code>
            <code>effectiveRadius = baseRadius · tiltFactor · (1 - overlapFactor · 0.3)</code>
          </div>
          <h4>8.1 下界保护</h4>
          <div class="formula">
            <code>effectiveRadius = max(effectiveRadius, baseRadius · 0.4)</code>
          </div>
          <p>
            倾角很大时 cos(|pitch|) 显著下降，若无下界保护，覆盖半径会过小导致评估过于悲观。下界保证
            半径不低于基础半径的 40%。
          </p>

          <h4>8.2 重叠率的折减</h4>
          <p>
            重叠率越高，相邻照片间距越小，单张照片的独立贡献被更多共享，因此在评估中用 0.3 的折减系数
            体现这一冗余效应。
          </p>
        </section>

        <section :id="sections[8].id">
          <h3>9. 边缘覆盖率评估</h3>
          <p>边缘覆盖率衡量原始测区边界被所有方向航点覆盖的比例。</p>
          <h4>9.1 边界采样</h4>
          <p>沿多边形每条边按约 10 米间隔采样：</p>
          <div class="formula">
            <code>count = ceil(edgeLength / 10)</code>
            <code>sample = lerp(start, end, step / count)</code>
          </div>

          <h4>9.2 覆盖判定</h4>
          <div class="formula">
            <code>coverageRadius = max(photoWidth, photoLength) · 0.6</code>
            <code>covered = minDistance(sample, allWaypoints) ≤ coverageRadius</code>
          </div>
          <p>边缘覆盖率等于已覆盖边界样本数占总样本数之比：</p>
          <div class="formula">
            <code>edgeCoverageRate = coveredPoints / edgeSamplePoints × 100%</code>
          </div>

          <h4>9.3 与扩展距离的关系</h4>
          <p>
            扩展距离越大，航线越远离原始边界，但每个航点仍能覆盖到边界；扩展距离过小则边界样本可能
            落在覆盖半径之外，导致边缘覆盖率下降。
          </p>
        </section>

        <section :id="sections[9].id">
          <h3>10. 统计与时长</h3>
          <h4>10.1 总航程</h4>
          <div class="formula">
            <code>totalDistance = Σ routeDistance(direction)</code>
          </div>
          <p>每个方向的航程包含该方向的扫描段与转场段，以及补飞分块的航程。</p>

          <h4>10.2 航点与照片</h4>
          <div class="formula">
            <code>totalWaypoints = Σ route.waypointCount</code>
            <code>totalPhotos = Σ route.photoCount</code>
          </div>

          <h4>10.3 时长</h4>
          <div class="formula">
            <code>T = Σ (entryDistance / takeoffSpeed + routeDistance / routeSpeed)</code>
          </div>
          <p>多方向总时长为各方向时长之和，进近段与主航段使用不同速度。</p>
        </section>

        <section :id="sections[10].id">
          <h3>11. 三维渲染与回放</h3>
          <h4>11.1 图层组织</h4>
          <ul>
            <li>原始测区：半透明蓝色填充加高亮边线。</li>
            <li>扩展多边形：橙色虚线边界，直观显示边缘扩展范围。</li>
            <li>方向航线：每个方向一种颜色，扫描段发光，转场段细虚线。</li>
            <li>航点：按方向着色的小圆点。</li>
            <li>方向标签：在每个方向首航点处标注方向说明。</li>
            <li>起飞点：黄色标记与进近虚线。</li>
            <li>无人机：沿各方向航迹依次回放。</li>
          </ul>

          <h4>11.2 多方向回放</h4>
          <p>回放路径由各方向航迹顺序拼接，总时长为各方向时长之和：</p>
          <div class="formula">
            <code>path = route1.path + route2.path + ...</code>
            <code>duration = Σ route.durationSeconds</code>
          </div>

          <h4>11.3 跟随视角</h4>
          <p>
            开启跟随时相机锁定无人机并根据航向调整方位角；关闭时回到全局俯视。跟随距离可调，便于观察
            单个建筑立面或整体航线布局。
          </p>
        </section>

        <section :id="sections[11].id">
          <h3>12. 参数影响与调参</h3>
          <table>
            <thead><tr><th>调整项</th><th>直接影响</th><th>结果</th></tr></thead>
            <tbody>
              <tr><td>增大云台倾角</td><td>方向数量增加、扩展距离增大</td><td>覆盖更完整，航程显著增加</td></tr>
              <tr><td>减小云台倾角</td><td>方向数量减少、斜视偏移减小</td><td>航程下降，立面信息减少</td></tr>
              <tr><td>增大照片覆盖</td><td>航带间距与扩展距离增大</td><td>航带减少，边缘余量增大</td></tr>
              <tr><td>提高旁向重叠</td><td>航带间距变小</td><td>航带增多、航程增加</td></tr>
              <tr><td>提高航向重叠</td><td>拍照间距变小</td><td>照片增多</td></tr>
              <tr><td>改变主方向</td><td>所有方向同步旋转</td><td>航带走向与转弯结构变化</td></tr>
              <tr><td>增加最大分块</td><td>允许更多补飞</td><td>覆盖率提升，航程增加</td></tr>
            </tbody>
          </table>
          <h4>推荐流程</h4>
          <ol>
            <li>根据立面纹理需求确定云台俯仰角，先观察方向数量与优化原因。</li>
            <li>按相机与高度确定照片覆盖尺寸。</li>
            <li>设置旁向与航向重叠，通常高于纯正射任务。</li>
            <li>查看边缘覆盖率，若不足则适当增大照片覆盖或扩展距离。</li>
            <li>在航程可接受的前提下，逐步增加最大分块以补足凹陷区域。</li>
          </ol>
        </section>

        <section :id="sections[12].id">
          <h3>13. 边界条件与限制</h3>
          <ul>
            <li>云台俯仰角必须为负值，正值表示向上拍摄，算法会拒绝。</li>
            <li>扩展多边形基于顶点外扩，尖角处可能出现轻微自交，需在渲染与规划前关注。</li>
            <li>方向数量按阈值离散判定，阈值附近的微小角度变化会切换模式。</li>
            <li>有效覆盖半径为几何近似，未精确建模斜视投影的梯形变形。</li>
            <li>边缘覆盖率按航点距离估算，未考虑建筑遮挡导致的可见性缺失。</li>
            <li>多方向航程为各方向之和，未合并不同方向之间的重复飞行。</li>
            <li>时长为水平航程估算，不含爬升、下降、转向与风的影响。</li>
            <li>输出为规划航迹，不替代空域审批、障碍物避让与三维重建质量评估。</li>
          </ul>
        </section>

        <section :id="sections[13].id">
          <h3>14. 术语与符号</h3>
          <table>
            <thead><tr><th>术语 / 符号</th><th>含义</th></tr></thead>
            <tbody>
              <tr><td>pitch</td><td>云台俯仰角，负值表示向下倾斜</td></tr>
              <tr><td>θ / mainDirection</td><td>主航线方向角，度</td></tr>
              <tr><td>tiltOffset</td><td>倾斜摄影产生的斜视水平偏移</td></tr>
              <tr><td>expansionDistance</td><td>作业多边形向外扩展的距离，米</td></tr>
              <tr><td>effectiveRadius</td><td>倾斜状态下的有效覆盖半径，米</td></tr>
              <tr><td>tiltFactor</td><td>倾角对覆盖的折减因子，等于 cos(|pitch|)</td></tr>
              <tr><td>方向集合</td><td>当前模式下所有航线的角度集合</td></tr>
              <tr><td>边缘覆盖率</td><td>原始测区边界样本被航点覆盖的比例</td></tr>
              <tr><td>扩展多边形</td><td>用于布设航线的外扩作业边界</td></tr>
              <tr><td>分块</td><td>单一方向内一次独立规划并可补飞的航线集合</td></tr>
            </tbody>
          </table>
          <p class="doc-end">
            以上内容覆盖从倾斜几何、俯仰定级、方向集合、边缘扩展、方向航线生成到边缘覆盖率评估的完整链路。
            调参时可结合场景中的扩展边界与方向着色交叉验证。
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
