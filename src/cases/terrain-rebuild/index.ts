import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const TerrainRebuildDemo = defineAsyncComponent(() => import('./TerrainRebuildDemo.vue'))

const terrainRebuildCase: DemoCard = {
  id: 'terrain-rebuild',
  title: '空间分析-地形重建',
  category: 'analysis',
  description:
    '先对真实地形采样得到基准高度场，再用一张局部三角网格覆盖编辑区：按住左键可在地表上连续开挖、堆高、整平或平滑，也可一键整块下挖；格网顶点按目标标高形变，配合台阶量化生成平底直壁、等高线与水面，并实时统计挖填方量。编辑结果可导出为 JSON 再载入，实现地形的保存与二次重建。',
  tag: '地形重建, 地形编辑, 挖填方, Three.js',
  icon,
  component: TerrainRebuildDemo,
  updatedAt: '2026-11-29'
}

export default terrainRebuildCase
