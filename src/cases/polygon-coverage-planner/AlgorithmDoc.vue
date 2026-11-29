<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

const emit = defineEmits<{ close: [] }>()

const sections = [
  { id: 'pcp-overview', label: '1. 总览与输入输出' },
  { id: 'pcp-sensor', label: '2. 传感器模型与 GSD' },
  { id: 'pcp-footprint', label: '3. 覆盖尺寸与间距' },
  { id: 'pcp-rows', label: '4. 平行航线生成' },
  { id: 'pcp-clip', label: '5. 航线裁剪与区间' },
  { id: 'pcp-order', label: '6. 蛇形排序与代价' },
  { id: 'pcp-path', label: '7. 测区内转场' },
  { id: 'pcp-coverage', label: '8. 覆盖率评估' },
  { id: 'pcp-blocks', label: '9. 多次分块补飞' },
  { id: 'pcp-optimize', label: '10. 航点优化与统计' },
  { id: 'pcp-render', label: '11. 三维渲染与回放' },
  { id: 'pcp-tuning', label: '12. 参数影响与调参' },
  { id: 'pcp-limits', label: '13. 边界条件与限制' },
  { id: 'pcp-glossary', label: '14. 术语与符号' }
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
  <div class="doc-overlay" role="dialog" aria-modal="true" aria-label="多边形覆盖多次分块航线算法详细说明">
    <header class="doc-head">
      <div class="doc-head-text">
        <h2>多边形覆盖多次分块航线算法详解</h2>
        <p>传感器模型 · GSD 反算 · 蛇形覆盖 · 覆盖率评估 · 多块补飞</p>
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
            本案例面向单镜头正射测绘，在任意多边形测区内生成平行航线，并通过覆盖率评估与多次分块补飞
            提升边缘和凹陷区域的覆盖完整度。算法以传感器参数为起点，先推算地面分辨率与单张覆盖尺寸，
            再据此生成扫描航线，最后分析未覆盖区域并按需追加补充航线。
          </p>
          <h4>处理流程</h4>
          <ol>
            <li>参数校验：检查多边形、重叠率、照片尺寸与飞行高度。</li>
            <li>投影：建立局部平面坐标系，把经纬度转换为米制坐标。</li>
            <li>覆盖推导：由传感器与高度计算 GSD、单张覆盖宽高，再结合重叠率得到航带与拍照间距。</li>
            <li>主航线：在指定方向上生成平行扫描线，裁剪为测区内部区间，按蛇形顺序装配。</li>
            <li>覆盖评估：在测区内网格采样，统计被照片覆盖与未覆盖的样本点。</li>
            <li>多块补飞：对未覆盖区域求凸包并向外扩展，按垂直方向生成补充航线并追加。</li>
            <li>航点优化：合并同一直线上的冗余点，输出连续航迹。</li>
            <li>统计与回放：输出航程、航线条数、航点数、照片数、覆盖率与时长，并支持三维回放。</li>
          </ol>

          <h4>输入</h4>
          <table>
            <thead><tr><th>输入项</th><th>含义</th><th>约束</th></tr></thead>
            <tbody>
              <tr><td>测区多边形</td><td>经纬度顶点环</td><td>至少 3 个非共线顶点，允许凹多边形</td></tr>
              <tr><td>传感器宽度/高度</td><td>相机感光元件物理尺寸，毫米</td><td>大于 0</td></tr>
              <tr><td>焦距</td><td>相机镜头焦距，毫米</td><td>大于 0</td></tr>
              <tr><td>图像宽度</td><td>照片横向像素数</td><td>大于 0</td></tr>
              <tr><td>飞行高度</td><td>相机到地面高度，米</td><td>大于 0</td></tr>
              <tr><td>旁向重叠率</td><td>相邻航带的横向重叠比例</td><td>0~100%</td></tr>
              <tr><td>航向重叠率</td><td>同航带相邻照片的纵向重叠比例</td><td>0~100%</td></tr>
              <tr><td>航线方向</td><td>主扫描方向，度</td><td>0~179 度</td></tr>
              <tr><td>最大分块</td><td>允许补飞的分块数量上限</td><td>1~5</td></tr>
              <tr><td>巡航速度</td><td>航段飞行速度，米/秒</td><td>大于 0</td></tr>
            </tbody>
          </table>

          <h4>输出</h4>
          <table>
            <thead><tr><th>输出项</th><th>内容</th></tr></thead>
            <tbody>
              <tr><td>航线分段</td><td>扫描段与转场段，扫描段带分块编号</td></tr>
              <tr><td>连续航迹</td><td>去重并合并共线点后的完整点列</td></tr>
              <tr><td>覆盖参数</td><td>GSD、单张覆盖宽高、航带间距、拍照间距</td></tr>
              <tr><td>分块信息</td><td>每个分块的方向、扫描与转场长度、航线条数</td></tr>
              <tr><td>统计量</td><td>总航程、航线条数、航点数、照片数、覆盖率、时长</td></tr>
            </tbody>
          </table>
        </section>

        <section :id="sections[1].id">
          <h3>2. 传感器模型与 GSD</h3>
          <h4>2.1 地面分辨率</h4>
          <p>地面采样距离 GSD 表示单个像素在地面覆盖的长度，由传感器宽度、飞行高度、焦距与图像宽度决定：</p>
          <div class="formula">
            <code>GSD = (sensorWidth × height) / (focalLength × imageWidth)</code>
          </div>
          <p>GSD 越小，地面细节越清晰。工程上常用厘米每像素表示：</p>
          <div class="formula">
            <code>GSD(cm/px) = GSD(m/px) × 100</code>
          </div>

          <h4>2.2 高度反算</h4>
          <p>若先给定目标 GSD，可反推所需飞行高度：</p>
          <div class="formula">
            <code>height = (GSD × focalLength × imageWidth) / sensorWidth</code>
          </div>

          <h4>2.3 参数一致性</h4>
          <ul>
            <li>传感器宽高比应与图像宽高比一致，否则覆盖形状会与照片形状不匹配。</li>
            <li>焦距与传感器尺寸需来自同一相机型号的实际参数。</li>
            <li>高度为相对地面高度，未考虑地形起伏带来的相对变化。</li>
          </ul>
        </section>

        <section :id="sections[2].id">
          <h3>3. 覆盖尺寸与间距</h3>
          <h4>3.1 单张覆盖尺寸</h4>
          <p>光轴垂直向下时，单张照片在地面的覆盖宽高为：</p>
          <div class="formula">
            <code>photoWidth = (sensorWidth × height) / focalLength</code>
            <code>photoLength = (sensorHeight × height) / focalLength</code>
          </div>

          <h4>3.2 航带间距</h4>
          <p>相邻航带需满足旁向重叠率，因此航带中心间距为：</p>
          <div class="formula">
            <code>lineSpacing = photoWidth × (1 - sideOverlap / 100)</code>
          </div>

          <h4>3.3 拍照间距</h4>
          <p>同航带相邻照片需满足航向重叠率，因此拍照间距为：</p>
          <div class="formula">
            <code>pointSpacing = photoLength × (1 - forwardOverlap / 100)</code>
          </div>

          <h4>3.4 重叠率与冗余</h4>
          <p>
            重叠率越大，间距越小，覆盖越密，照片与航程随之增加。旁向重叠主要影响航带数量，
            航向重叠主要影响单条航带的照片数量。两者共同决定最终照片规模。
          </p>
        </section>

        <section :id="sections[3].id">
          <h3>4. 平行航线生成</h3>
          <h4>4.1 坐标旋转</h4>
          <p>给定航线方向 θ，把每个顶点转换到扫描坐标系：</p>
          <div class="formula">
            <code>along = x · sinθ + y · cosθ</code>
            <code>cross = x · cosθ - y · sinθ</code>
          </div>

          <h4>4.2 等距布行</h4>
          <p>
            取所有顶点 cross 范围的中点作为基准，按航带间距向两侧等距展开，直到超出测区 cross 范围：
          </p>
          <div class="formula">
            <code>c0 = (crossMin + crossMax) / 2</code>
            <code>ci = c0 ± k · lineSpacing</code>
          </div>
          <p>对称布行可避免整体偏移造成的单侧边缘空隙，航带数上限为 600。</p>

          <h4>4.3 回投平面</h4>
          <div class="formula">
            <code>x = sinθ · along + cosθ · cross</code>
            <code>y = cosθ · along - sinθ · cross</code>
          </div>
        </section>

        <section :id="sections[4].id">
          <h3>5. 航线裁剪与区间</h3>
          <p>扫描线 cross = c 与多边形各边求交，得到测区内部的有效区间。</p>
          <h4>5.1 交点条件</h4>
          <div class="formula">
            <code>(p.cross ≤ c 且 q.cross &gt; c) 或 (q.cross ≤ c 且 p.cross &gt; c)</code>
          </div>
          <h4>5.2 交点坐标</h4>
          <div class="formula">
            <code>t = (c - p.cross) / (q.cross - p.cross)</code>
            <code>along = p.along + (q.along - p.along) · t</code>
          </div>
          <h4>5.3 排序与配对</h4>
          <p>交点按 along 升序去重后两两配对，相邻交点之间的线段位于多边形内部：</p>
          <div class="formula">
            <code>[along[0], along[1]], [along[2], along[3]], ...</code>
          </div>
          <p>凹多边形会自然产生多个区间，逐段保留可避免跨过凹陷区域的无效航段。</p>
        </section>

        <section :id="sections[5].id">
          <h3>6. 蛇形排序与代价</h3>
          <h4>6.1 方向交替</h4>
          <p>相邻航带交替反向形成蛇形扫描，使航带间转场距离尽量短：</p>
          <div class="formula">
            <code>reverse = (rowIndex 为偶数) ? initialReverse : !initialReverse</code>
          </div>

          <h4>6.2 四种枚举</h4>
          <p>枚举「是否反转航带顺序」与「首航带初始方向」两种开关，共四种方案。</p>

          <h4>6.3 代价函数</h4>
          <div class="formula">
            <code>cost = Lscan + Ltransit + Nturn · max(lineSpacing, 5)</code>
          </div>
          <p>对每种方案计算扫描长度、转场长度与转弯数，取综合代价最小者作为该分块的航线。</p>
        </section>

        <section :id="sections[6].id">
          <h3>7. 测区内转场</h3>
          <p>相邻区间之间的连接必须在多边形内部完成，算法使用可见图与 Dijkstra 求最短路径。</p>
          <h4>7.1 可见图</h4>
          <p>节点为起点、终点与多边形顶点；若两点连线始终位于内部或边界，则建立一条边，边权为距离。</p>
          <h4>7.2 可见性判定</h4>
          <p>
            求线段与各边的交点参数，限制到 [0, 1] 后排序去重；对相邻参数之间的中点判断是否位于
            多边形内部，全部内部才判定可见。
          </p>
          <div class="formula">
            <code>中点 = lerp(start, end, (t[i] + t[i+1]) / 2)</code>
          </div>
          <h4>7.3 Dijkstra 与回退</h4>
          <p>
            在可见图上运行 Dijkstra 并回溯前驱得到路径。若起终点本身可见则直接连接；若搜索失败，
            退化为「起点—最近的可见顶点—终点」的折线，保证规划不中断。
          </p>
        </section>

        <section :id="sections[7].id">
          <h3>8. 覆盖率评估</h3>
          <h4>8.1 采样点</h4>
          <p>在测区外接矩形内按网格采样，保留落在多边形内部的点。步长根据测区面积自适应，样本数上限约 3000。</p>
          <div class="formula">
            <code>step = max(coverageRadius × 0.6, sqrt(area / 3000))</code>
          </div>

          <h4>8.2 照片中心</h4>
          <p>沿航线路径按拍照间距采样，近似得到照片触发位置：</p>
          <div class="formula">
            <code>centers = sampleAlongPath(path, pointSpacing)</code>
          </div>

          <h4>8.3 覆盖判定</h4>
          <p>若采样点到最近照片中心的距离不超过覆盖半径，则判定为已覆盖：</p>
          <div class="formula">
            <code>coverageRadius = max(photoWidth, photoLength) / 2</code>
            <code>covered = minDistance(sample, centers) ≤ coverageRadius</code>
          </div>
          <p>覆盖率等于已覆盖样本数与总样本数之比：</p>
          <div class="formula">
            <code>coverageRate = coveredSamples / totalSamples × 100%</code>
          </div>
        </section>

        <section :id="sections[8].id">
          <h3>9. 多次分块补飞</h3>
          <p>主航线完成后，若覆盖率低于 98% 且存在成片的未覆盖样本，则启动补充规划。</p>
          <h4>9.1 未覆盖区域聚类</h4>
          <p>将未覆盖样本点作为点集，求其凸包作为待补区域：</p>
          <div class="formula">
            <code>hull = convexHull(uncoveredSamples)</code>
          </div>
          <p>当凸包面积小于一个航带间距平方时停止，避免无效补飞。</p>

          <h4>9.2 区域扩展</h4>
          <p>对凸包向外扩展半个航带间距，确保补充航线的边缘能够覆盖到原未覆盖区域：</p>
          <div class="formula">
            <code>region = expandPolygon(hull, lineSpacing × 0.6)</code>
          </div>

          <h4>9.3 补充方向</h4>
          <p>每个补充分块相对主方向旋转 90 度，用正交方向覆盖主航线之间的狭缝：</p>
          <div class="formula">
            <code>blockDirection = (direction + 90 × blockIndex) mod 180</code>
          </div>

          <h4>9.4 迭代终止</h4>
          <ul>
            <li>覆盖率达到 98%；</li>
            <li>未覆盖样本少于 5 个；</li>
            <li>补飞区域过小无法生成有效航线；</li>
            <li>达到最大分块数量。</li>
          </ul>
        </section>

        <section :id="sections[9].id">
          <h3>10. 航点优化与统计</h3>
          <h4>10.1 合并共线点</h4>
          <p>若连续三点近似共线且方向一致，中间点不改变航迹形状，可安全删除：</p>
          <div class="formula">
            <code>|cross(before, after)| / (|before| · |after|) &lt; 1e-4 且 dot &gt; 0 → 删除中间点</code>
          </div>

          <h4>10.2 照片数</h4>
          <p>按总扫描长度与拍照间距估算：</p>
          <div class="formula">
            <code>photoCount = floor(scanLength / pointSpacing) + 1</code>
          </div>

          <h4>10.3 时长</h4>
          <div class="formula">
            <code>T = entryDistance / takeoffSpeed + totalDistance / routeSpeed</code>
          </div>
          <p>进近段使用较低的起飞速度，主航段使用巡航速度。</p>
        </section>

        <section :id="sections[10].id">
          <h3>11. 三维渲染与回放</h3>
          <h4>11.1 图层组织</h4>
          <ul>
            <li>测区面：半透明蓝色填充加高亮边线，贴地显示。</li>
            <li>扫描段：发光线段，颜色按分块编号循环取自调色板。</li>
            <li>转场段：灰色虚线，与扫描段区分。</li>
            <li>航点：扫描区间端点绘制小圆点。</li>
            <li>起飞点：黄色标记与进近虚线。</li>
            <li>无人机：沿连续航迹移动，按航向旋转。</li>
          </ul>

          <h4>11.2 回放映射</h4>
          <p>回放进度映射到累计距离，再在累计距离数组中定位线段并插值：</p>
          <div class="formula">
            <code>L = (elapsed / duration) × totalPathLength</code>
            <code>heading = atan2(Δx, Δy)</code>
          </div>

          <h4>11.3 跟随视角</h4>
          <p>
            开启跟随后，相机以无人机位置为目标，用航向、俯仰角与跟随距离构造 HeadingPitchRange，
            并通过 lookAt 锁定；关闭跟随时解除相机变换回到全局俯视。
          </p>
        </section>

        <section :id="sections[11].id">
          <h3>12. 参数影响与调参</h3>
          <table>
            <thead><tr><th>调整项</th><th>直接影响</th><th>结果</th></tr></thead>
            <tbody>
              <tr><td>提高飞行高度</td><td>GSD 变大，单张覆盖变大</td><td>航带与照片减少，分辨率下降</td></tr>
              <tr><td>增大焦距</td><td>单张覆盖变小，GSD 变小</td><td>航带与照片增加，分辨率提升</td></tr>
              <tr><td>增大传感器宽度</td><td>单张覆盖变大，GSD 变大</td><td>航带减少</td></tr>
              <tr><td>提高旁向重叠</td><td>航带间距变小</td><td>航带增多、航程增加</td></tr>
              <tr><td>提高航向重叠</td><td>拍照间距变小</td><td>照片增多</td></tr>
              <tr><td>改变航线方向</td><td>航带走向改变</td><td>航带数与转弯次数变化</td></tr>
              <tr><td>增加最大分块</td><td>允许更多补充航线</td><td>覆盖率提升，航程与时长增加</td></tr>
            </tbody>
          </table>
          <h4>推荐流程</h4>
          <ol>
            <li>按目标 GSD 与相机参数确定飞行高度。</li>
            <li>设置旁向与航向重叠，通常航向不低于旁向。</li>
            <li>先固定水平方向，观察主航线的覆盖率与航带数。</li>
            <li>逐步增大最大分块，直到覆盖率满足要求且航程可接受。</li>
            <li>如果补飞过多，考虑调整主航线方向使其贴合测区主轴。</li>
          </ol>
        </section>

        <section :id="sections[12].id">
          <h3>13. 边界条件与限制</h3>
          <ul>
            <li>局部投影适用于几公里量级的测区，超大范围建议分块规划。</li>
            <li>航带数上限为 600，极端小间距参数会被截断。</li>
            <li>扫描裁剪假设多边形为简单多边形，自相交多边形需要先修复。</li>
            <li>覆盖率为几何估算，未考虑相机快门上限、存储与电池约束。</li>
            <li>补飞区域使用凸包近似，对高度不规则的凹区域可能覆盖不足。</li>
            <li>时长为水平航程估算，不含爬升、下降、转弯减速与风的影响。</li>
            <li>输出为规划航迹，不替代空域审批、障碍物避让与返航策略评估。</li>
          </ul>
        </section>

        <section :id="sections[13].id">
          <h3>14. 术语与符号</h3>
          <table>
            <thead><tr><th>术语 / 符号</th><th>含义</th></tr></thead>
            <tbody>
              <tr><td>GSD</td><td>地面采样距离，单个像素对应的地面长度</td></tr>
              <tr><td>sensorWidth / sensorHeight</td><td>传感器物理宽高，毫米</td></tr>
              <tr><td>focalLength</td><td>镜头焦距，毫米</td></tr>
              <tr><td>photoWidth / photoLength</td><td>单张照片地面覆盖宽高，米</td></tr>
              <tr><td>lineSpacing</td><td>相邻航带中心间距，米</td></tr>
              <tr><td>pointSpacing</td><td>同航带相邻照片间距，米</td></tr>
              <tr><td>分块</td><td>一次独立规划的航线集合，可包含多个扫描与转场段</td></tr>
              <tr><td>覆盖率</td><td>测区内被照片覆盖的采样点比例</td></tr>
              <tr><td>可见图</td><td>以顶点与起终点为节点、以内部可见线段为边的图</td></tr>
              <tr><td>补飞</td><td>对未覆盖区域追加的补充航线</td></tr>
            </tbody>
          </table>
          <p class="doc-end">
            以上内容覆盖从传感器模型、覆盖推导、平行航线生成、蛇形排序、覆盖率评估到多块补飞的完整链路。
            调参时可结合场景中的分块着色与覆盖率指标交叉验证。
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
