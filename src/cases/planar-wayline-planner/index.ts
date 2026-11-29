import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const PlanarWaylineDemo = defineAsyncComponent(() => import('./PlanarWaylineDemo.vue'))

const planarWaylineCase: DemoCard = {
  id: 'planar-wayline-planner',
  title: '面状区域正射航线规划',
  category: 'analysis',
  description:
    '面状测区正射航线规划案例：在测区中心建立局部投影平面，由相对高度与相机视场角推导单张覆盖尺寸与航带/拍照间距；以各边走向为候选扫描角自动择优，旋转坐标系布设平行扫描线并裁剪为有效区间，按并查集将相邻航带重叠区间合并为拍照分块，再用蛇形排序与测区内可见图最短转场生成连续航迹，实时统计航程、转弯、照片数与时长并支持三维飞行回放。',
  tag: '无人机, 正射航测, 扫描线覆盖, 拍照分块, 航线优化',
  component: PlanarWaylineDemo,
  icon,
  updatedAt: '2026-11-28'
}

export default planarWaylineCase
