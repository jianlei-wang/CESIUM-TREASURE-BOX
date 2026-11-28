import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const DroneFlightPlanDemo = defineAsyncComponent(() => import('./DroneFlightPlanDemo.vue'))

const droneFlightPlanCase: DemoCard = {
  id: 'drone-flight-plan',
  title: '无人机航测航线规划与 WPML 导出',
  category: 'analysis',
  description:
    '航测航线规划案例：按 DJI Mini 4 Pro 视场角由相对高度反算 GSD 与航向/旁向间距，在测区生成蛇形网格航线并支持航线旋转、重叠度、逐点/折线两种模式；结合世界地形采样实现地形跟随与航点压缩，保证相对地面高度偏差在阈值内，并可导出符合 DJI WPML 1.0.2 的 KMZ 与带高程 GeoJSON，支持三维回放与跟随视角。',
  tag: '无人机, 航测航线, 重叠度, 地形跟随, DJI WPML',
  component: DroneFlightPlanDemo,
  icon,
  updatedAt: '2026-11-28'
}

export default droneFlightPlanCase
