import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const ObliqueMultiDirectionDemo = defineAsyncComponent(() => import('./ObliqueMultiDirectionDemo.vue'))

const obliqueMultiDirectionCase: DemoCard = {
  id: 'oblique-multi-direction-planner',
  title: '倾斜摄影多方向航线规划',
  category: 'analysis',
  description:
    '倾斜摄影多方向航线规划案例：根据云台俯仰角自动判定 1、3、4 或 5 个拍摄方向，按倾斜几何与重叠率推导边缘扩展距离并向外扩展作业多边形；每个方向独立生成平行航线、裁剪测区区间、蛇形排序与测区内最短转场，并支持多次分块补飞；实时计算有效覆盖半径与原始测区边缘覆盖率，汇总总航程、航点、照片数与时长，支持多方向三维飞行回放。',
  tag: '无人机, 倾斜摄影, 多方向航线, 边缘扩展, 覆盖率',
  component: ObliqueMultiDirectionDemo,
  icon,
  updatedAt: '2026-11-28'
}

export default obliqueMultiDirectionCase
