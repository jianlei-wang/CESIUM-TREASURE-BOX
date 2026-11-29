import { defineAsyncComponent } from 'vue'
import type { DemoCard } from '../types'
import icon from './icon.webp'

const OsgbLoadDemo = defineAsyncComponent(() => import('./OsgbLoadDemo.vue'))

const osgbLoaderCase: DemoCard = {
  id: 'osgb-loader',
  title: 'OSGB实景三维模型直接加载',
  category: 'tiles',
  description:
    '在浏览器端直接读取 OSGB 实景三维数据库的案例：由 metadata.xml 中的 ENU 原点建立局部地理坐标系，用 WebAssembly 解析器读取 .osgb 二进制序列化对象图，还原几何、材质、纹理与 PagedLOD 分块索引，再按视锥与可见距离在三维地球上按需加载、替换与回收瓦片；Cesium 负责地球、影像与相机，模型解析结果以同一 ENU 坐标系叠加渲染，并实时展示帧率、网格数、三角面数、瓦片驻留/加载/排队与缓存占用。',
  tag: 'OSGB, 实景三维, 模型加载, PagedLOD, ENU',
  component: OsgbLoadDemo,
  icon,
  updatedAt: '2026-11-29'
}

export default osgbLoaderCase
