import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const CityWindFieldDemo = defineAsyncComponent(() => import('./CityWindFieldDemo.vue'))

const cityWindFieldCase: DemoCard = {
  id: 'city-wind-field',
  title: '城市局部风场',
  category: 'weather',
  description:
    '把大气当作一层有厚度的流体，用三维噪声与示踪浓度做光线步进体积渲染：颜色表示该点风速，楼体会截断视线、在楼壁加速绕流并在背风侧留下低速尾流，风向风速随时间平滑漂移。',
  tag: 'Cesium + WebGL2 · 体积渲染',
  updatedAt: '2026-11-28',
  component: CityWindFieldDemo,
  icon
}

export default cityWindFieldCase
