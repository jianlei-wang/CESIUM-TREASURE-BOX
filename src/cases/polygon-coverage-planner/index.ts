import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const PolygonCoverageDemo = defineAsyncComponent(() => import('./PolygonCoverageDemo.vue'))

const polygonCoverageCase: DemoCard = {
  id: 'polygon-coverage-planner',
  title: '多边形覆盖多次分块航线规划',
  category: 'analysis',
  description:
    '多边形覆盖航线规划案例：由传感器尺寸、焦距与飞行高度反算地面分辨率 GSD 与单张覆盖宽高，结合重叠率推导航带与拍照间距；在指定方向生成平行扫描线并裁剪为测区内部区间，按蛇形顺序与测区内可见图最短转场装配主航线；对测区网格采样评估覆盖率，未覆盖区域经凸包扩展后按垂直方向自动补飞，最多支持多分块迭代，实时统计 GSD、覆盖率、航程、航点数与照片数并支持三维飞行回放。',
  tag: '无人机, 覆盖航线, GSD, 多分块补飞, 航点优化',
  component: PolygonCoverageDemo,
  icon,
  updatedAt: '2026-11-28'
}

export default polygonCoverageCase
