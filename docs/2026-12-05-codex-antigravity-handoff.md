# Codex → Antigravity 工程交接

交接日期为 2026-12-05，时间均为香港时间。

## 一、仓库收尾与代码基线

- 桌面主仓库位于 `C:\Users\12079\OneDrive\Desktop\自动选品工作台`。桌面检出分支为 `codex/order-sorting`，新建工作区以本地 `main` 为基线。代码归档提交为 `a34b214a611aabd280f4dc4fb4a40a5aac67a0f0`，验收记录随下一笔文档提交交接。交接时用 `git rev-parse main` 获取含本文件的完整基线 SHA。
- **仅本地提交 / 未推送远端**。本次只读查询确认 GitHub `refs/heads/main` 为 `ba8e159e180803b654e4bab11a231ed7bf684e47`。
- `plugins/c-group-fulfillment` 是项目源码，包含插件清单、Python/MCP、Illustrator 排版和测试。石狮工厂模板 `assets/shishi.xlsx` 含业务工作表及外部工作簿链接，留在原机并加入忽略规则。新工作区做石狮出包时，从内部已安装插件取得批准的母版并放回该路径，或向履约工具显式传入该工厂的母版。订单样本、密钥、本地部署配置、缓存、日志和构建产物也留在本机。
- 四个历史 worktree 的分支均停在 `678dfe4`，该提交已包含在本次基线。只读核对时，`network_share_access`、`organize_workspace_codex` 的 Git 状态为空，可按需清理。`cloudflare_connection_status` 有未跟踪的 `.oil-ui/`，`inspect_local_project` 有未跟踪的 `order-sorting-redesign.html`，请先保全这两项。四个 worktree 均原地保留。

### Cloudflare Workers 与 D1

| 对象 | 生产只读核对结果 |
| --- | --- |
| API/Web `xuanpin` | 12-05 20:35，当前版本 `e0c682eb-9ca0-4fce-a8fc-b815a642e7ea`，发布说明为 U4 0.4.3 大断点 DPAPI 兼容和诊断。部署历史也记录了 TK 0.1.3 三店采集。 |
| Jobs `xuanpin-jobs` | 12-05 20:09，当前版本 `0f693e14-2bd1-42b3-b468-00c8ff1f0ab1`，发布说明为 U2 收官 Top 30 采用已审批的运营归属与品类拆分。 |
| D1 `xuanpin-data` | 最新账本条目是 `0106_tk_orders.sql`，12-05 11:20 应用。`0092`–`0106` 中除 `0103_product_monthly_costs.sql` 外，其他文件均有账本记录，两个 `0102` 都已登记。线上 schema 也确认缺少月成本表。 |

Wrangler 还列出 `0054`、`0059`、`0071`、`0073`、`0074`、`0077`、`0079`、`0088`、`0089` 九项历史账本缺口。下一次生产迁移应逐项比对实际 schema、数据修正及迁移账本，再决定补齐方式。线上月成本功能依赖尚缺的 `0103`。Workers 部署记录提供版本和发布说明，其余本地变更是否逐文件上线仍待比对发布构建。此轮仅查询生产。

## 二、11 月 17 日之后的核心改动

| 前端入口 | 当前功能 |
| --- | --- |
| `/product-data` 产品资料管理 | 管理编码和名称、SKU 归组和别名、销量前缀、运营组归属、印花尺寸及月采购价/运费。月成本可预览并导入 Excel，数据接口走产品资料模块。 |
| `/tk-sales` TK 销量汇总 | 查看三店出单汇总、采集状态和设备连接，生成一次性配对码。 |
| 库存同步页的补货设置 | `inventory-sync.tsx` 嵌入 `inventory-replenishment-settings.tsx`，维护阻止补货的 SKU、按销量配置补货规则，并查找已刊登 SKU。 |
| `/order-sorting`、业绩与运营报表 | Pack 全量展开、标签和带图工厂包继续走 ERP 的订单与履约规则。报表增加 U4 采集入口以及销量、排名、店铺维度的读取和导出能力。 |

- `packages/product-data` 管理产品主数据、同品 SKU 归组、销量识别、工艺尺寸与月成本修订。产品资料接口挂在 `/api/order-sorting/product-data`，月成本提供查询、按产品读取、导入预览及提交。
- `packages/remote-amazon` 负责 U4 设备配对、任务租约、回传及与已有 ERP 处理逻辑对接。管理端为 `/api/connections/remote-amazon`，设备端为 `/api/remote-amazon-device`，U4 报表前缀为 `/api/operations-exports/u4`。U2 保持直连，Seller Flex Pack 仅用于 U2。
- `packages/tk-orders` 提供销量读接口 `/api/tk-sales` 和设备配对、订单回传接口 `/api/tk-order-device`。按店铺与第三方单号去重，汇总含取消单。
- `apps/api` 挂载路由、权限和设备鉴权，`apps/jobs` 调度 U4 库存、销量、费用和业绩等任务，并衔接库存、企微推送、标题审核和周反馈。C 组工厂履约规则、带图备货单及历史销量读取也有归档变更。
- 本批 **16 个迁移**，从 `0092_c_team_multi_frame_art.sql` 至 `0106_tk_orders.sql`。两个不同的 `0102_*.sql` 已在线上以完整文件名登记，后续保留原名，新迁移递增编号。

### 插件与 Windows 客户端

- SellerFlex 库存与 Pack 扩展为 **0.8.2**。`pnpm build` 重打下载 ZIP。联动核对 ERP 页面连接、库存导入、原生 XLSX 上传、标签状态和工厂包。
- TK 插件为 **0.1.3**。`pnpm build` 重打下载 ZIP。升级后在 Edge/Chrome 重载插件，已装本机登录组件的机器也运行新版 `Install-Login.cmd`。联动核对一次性配对、三店分页完整性、去重、ERP 汇总、登录刷新和定时触发。
- U4 Windows 采集端为 **0.4.3**。代码在 `workbench/apps/remote-amazon-win`，由该目录单独制作发布 ZIP。保持同一 Windows 用户升级并复用 DPAPI 配置，联动核对报表和大订单页断点续传、配送费与库存增量，以及设备撤销。凭据在采集电脑录入。仓库归档不代替设备升级。

## 三、开发规范与待办

- 必读 [workbench/AGENTS.md](../workbench/AGENTS.md)。产品资料与 SKU 归组复用 `packages/product-data`。后续输出读取新规则，已生成工作包、分拣记录和历史快照保留生成时的规则版本。
- 近期文档包括 [U4 异地采集计划](superpowers/plans/2026-12-04-htcerp-remote-amazon-store.md)、[C 组履约设计](superpowers/specs/2026-11-27-seller-flex-c-group-fulfillment-design.md)、[Pack 接入与分拣设计](superpowers/specs/2026-11-16-pack-order-integration-design.md)、[库存补货设计](superpowers/specs/2026-11-16-inventory-replenishment-design.md)、[带图备货单交接](../workbench/docs/2026-11-17-商品主图与带图备货单.md) 和两份 [U4 客户端说明](../workbench/apps/remote-amazon-win/README.md)、[TK 扩展说明](../workbench/extensions/tk-orders/README.md)。U4 计划中的复选框保留计划原貌，实际状态以本文件的部署记录、代码和验收为准。
- 当前待办为生产迁移账本对账与月成本发布、恢复有失败的工程门禁、用真实设备核对插件和 Windows 端联动。是否升级现用设备及发布生产，沿现有运维入口单独确认。
- Codex 暂勿触碰边界为 **无**。后续交回前，按模块或分支约定写入边界。

## 四、本地环境与验证门禁

在 `workbench/` 运行。要求 Node `>=24.0.0`，仓库固定 pnpm `11.25.0`，本机核对用 Node `24.21.0`、pnpm `11.25.0`。执行 `pnpm install --frozen-lockfile`、`pnpm db:local`、`pnpm dev`，浏览器访问 `http://127.0.0.1:8787`。如果数据库被开发服务占用，先用 `pnpm stop` 释放本地锁。

`db:local` 使用 `wrangler.jobs.jsonc` 和 `.local/state`。没有 `../probe-output/expanded/responses` 时可从空商品库启动。若目录存在，初始化会调用 Python 导入样本，可用 `PYTHON` 指定解释器。Playwright 使用隔离的 `.local/e2e-state`、端口 8788、私有商品样本，以及本机 Edge 或 `PLAYWRIGHT_BROWSER_PATH` 指定的浏览器。运行时应允许 Wrangler 子进程和本机回环。正常本地启动沿用现有配置，连接加密密钥由本地脚本在用户目录生成，生产绑定和设备登录凭据由各环境管理。

| 检查 | 本次结果 |
| --- | --- |
| `pnpm typecheck` | 通过。 |
| `pnpm check:unused` | 通过。 |
| `pnpm check:style` | 失败，扫描 466 个文件，463 条诊断。输出含 Windows CRLF 与项目内既有格式问题，归档保留原有业务改动。 |
| `pnpm test` | 受限环境首跑 821 通过、33 失败、2 跳过。日志包含本地 D1/R2 回环访问与 Edge 启动错误。允许本地进程后重跑仍有失败，见下方复跑记录。 |
| `pnpm build` | 通过，生成两份扩展下载 ZIP，Vite 报依赖指令与大分包警告。 |
| `pnpm check:workers` | Jobs、API dry-run 均成功退出。受限环境下 Wrangler 用户目录日志写入报 EPERM。 |
| 新建隔离 D1 | 通过。Wrangler 从空库应用全部迁移至 `0106`，另用 SQLite 从空库执行 107 个 SQL 文件通过。 |
| 定向 Playwright E2E | 11 通过、2 失败。选跑分拣、Pack、SKU 归组、月成本与月成本导入、U4 六组。失败在分拣页面的产品归属显示和 Pack 后台导出后的 ZIP 链接断言。日志在 `workbench/.local/handoff-e2e-output.log`，trace 在 `workbench/.local/e2e-results/`。 |
| Windows 采集协议测试 | 通过。使用系统 Windows PowerShell 5.1 运行 `tests/integration/remote-amazon-agent.ps1`，覆盖 DPAPI 大断点和诊断。 |
| C 组插件 Python 测试 | `python -m unittest discover -s plugins/c-group-fulfillment/tests`，69 项通过。 |

实际设备联动另覆盖 SellerFlex 的库存和 Pack 下载、TK 三店订单回传、U4 Windows 配对和断点续传。设备侧需各自的授权账号、有效会话及网络，不在本次本地门禁结论内。

全量测试复跑 834 通过、20 失败、2 跳过，所有失败均报超时，涉及 Pack、SellerFlex 库存、自动库存、月成本。复跑与 E2E 和隔离 D1 验证在同一台机器同时执行，超时原因尚未隔离。复跑日志保存在 `workbench/.local/handoff-test-output.log`。

## 五、Codex ↔ Antigravity 协作

1. 同一时间只由一方写入同一工作区。并行时在开始前明确模块和分支边界。
2. 两边共用 `workbench/AGENTS.md`、Biome/Ultracite、Knip、TypeScript 及测试门禁。生产操作另附实际 Worker 版本、D1 迁移账本和联动验证结果。
3. 每次交回应附修改文件清单、接口和迁移范围、实际通过的验收命令、已知问题及遗留事项。
