# web/vendor 本地依赖说明（D-026：无构建、无 CDN，答辩可完全离线）

| 文件 | 版本 | 来源 | 许可证 |
|---|---|---|---|
| echarts.min.js | 5.5.1 | https://registry.npmmirror.com/echarts/5.5.1/files/dist/echarts.min.js（与 unpkg.com/echarts@5.5.1/dist/echarts.min.js 内容一致，1,030,855 字节） | Apache-2.0 |

- SHA-256：`E84270BD0CD5BDF60FEFC26D00C2A391CB2E81F4D26A7A9EE16185A54773A3CF`（2026-12-03 下载核验）。
- 文件头部保留 Apache 基金会版权声明，未做任何修改。
- 前端仅在浏览器侧使用本文件，不经过 npm/构建；服务端不依赖它。
