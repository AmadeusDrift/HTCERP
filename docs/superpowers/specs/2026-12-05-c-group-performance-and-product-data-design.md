# C 组 + 集美业绩表重构与产品资料管理优化设计

> 日期：2026-12-05  
> 范围：`workbench`（后端 D1/Workers API/Jobs + 前端 `/performance` 与 `/product-data`）

## 1. 目标与边界

1. **业绩表聚焦 C 组与集美（拆分展示）**：
   - 在新 `/performance` 工作台中暂时只展示 **C 组（`c`）** 与 **集美（`jimei`，识别 `J1T` / `HUJM`）** 两个独立主体，不再把两者合并成一个大组。
   - 底层数据模型保留全量多组能力（`a` / `b` / `c` / `jimei`），未来开启 A/B 组无需返工。
   - **企微 C 组专项销量推送**（`packages/store-sales/c-team.ts`）保持 C 组 + 集美合并口径不变。
   - 现有订单同步、旧版 CSV 导出（`performance-exports.tsx`）、船长对账（`captainbi-performance.tsx`）和首页（`/`）继续保留可用；旧版 CSV 导出与船长对账收纳到 `/performance` 右上角「导出与对账」次级抽屉/页签。

2. **统一数据源与消除双页卡顿**：
   - 彻底废弃 Excel `SKU总表`，以 ERP 「产品资料管理」为全系统唯一商品主数据源；新增可选「**重量（g）**」字段（列索引 `18`）。
   - 提供单行产品编辑保存接口 `POST /api/order-sorting/product-data/item`，并消除 `sales-gaps.ts` / `effective-sales.ts` / `live.ts` / `assignments.ts` 的 80-SKU 串行 D1 循环，显著降低保存延迟。
   - 新增日级 SKU 聚合事实表 `performance_daily_sku_facts`（替代冷启动时全表扫 `performance_order_lines` 大 `raw_json`），仅在同步进行中开启轮询，消除 `/performance` 每日首次加载卡顿。

3. **自动化采集与财务兼容核算口径**：
   - 复用 U2/U4 每日巡检已归档在 R2 的 `GET_FBA_MYI_ALL_INVENTORY_DATA` 与 `GET_MERCHANT_LISTINGS_ALL_DATA`，自动沉淀 `performance_sku_catalog_snapshots`（锁定上架时间 `first_listed_at`、实时可售/在途/预留库存、售价与单件体积）。
   - 固定默认汇率 **`6.7`**、佣金率 **`15%`**、默认尾程配送费 **`0.50 USD`**，通过 `performance_settings` 支持后台生效时间版本化配置。
   - 按周自动汇总监控系列（先覆盖 T 恤与 1624 三联框画，后续后台可配置扩展）的近 7 天平均 FBA 尾程配送费，写入 `product_weekly_fulfillment_fees`，按周界切换且不覆盖历史周记录。
   - 毛利公式：`单件估算毛利 (CNY) = (售价 × (1 - 佣金率) - 尾程 FBA 配送费) × 汇率 - 采购单价 (CNY) - 头程单件运费 (CNY)`。
   - **缺失月度成本策略（方案 A）**：展示「成本待补」标签，该行不计入毛利汇总，并提供一键跳转登记成本。
   - 收入、佣金、尾程、采购、头程、仓储与币种/税口径分科目独立存储，兼容后续财务核算与现金流接入。

4. **`/product-data` 五个页签整洁化与交互升级**：
   - 产品资料主表：收拢 4 层工具栏，补充运营组（含独立集美）、工艺、生产工厂、月度成本状态、资料完整度筛选与预设列视图（运营常用 / 规格尺寸 / 全部字段），操作列固定在右侧，成本店铺改为 `U2`/`U4` 下拉。
   - 待补销量资料：按产品系列前缀聚合折叠（一键按系列补齐覆盖整组变体），支持展开看子 SKU 与切回平铺视图。
   - 销量归属：顶部 4 组分布进度卡片 + 按运营组/负责人分组的紧凑视觉卡片布局，淘汰全宽稀疏 4 列表。
   - C 组分拣规则：顶部增加可点击筛选的工厂与规则覆盖分布条，明确状态色彩语义。
   - 导入清单与模板 & 月度成本导入弹窗：统一替换为 `<FileDropZone />` 拖放上传卡片，淘汰原生 Windows 文件选择框。

## 2. 数据库迁移（`0108_performance_refactor.sql`）

1. `performance_daily_sku_facts`：按 `(shop, seller, connection_revision, sale_date, sku)` 汇总日销件数、有效销售额（`known_cents` / `item_cents` / `shipping_cents` / `discount_cents` / `tax_cents`）、取消件数、未知金额件数、渠道（`is_jit` / `is_jimei`）与最新标题/ASIN。
2. `performance_sku_catalog_snapshots`：按 `(shop, seller, sku)` 保存锁定上架时间 `first_listed_at`（优先 `open-date`，回退首次观测时间 `first_seen_at`）、刊登状态、可售/预留/在途库存、当前售价 `price_cents`、单件体积 `unit_volume_cuft`、最近巡检来源与更新时间。
3. `performance_settings`：生效时间版本化参数表（默认初始一条生效记录：`usd_to_cny = 6.7`, `referral_fee_rate = 0.15`, `default_fulfillment_fee_usd = 0.50`, `storage_fee_usd_per_cuft = 0.40`, `new_product_days = 15`, `new_product_daily_target = 0.2`, `safety_days = 14`, `urgent_days = 7`, `lead_time_days = 7`, `overstock_days = 60`, `slow_sale_age_days = 30`, `fee_monitor_series_json`）。
4. `product_weekly_fulfillment_fees`：按 `(shop, series_code, effective_week)` 记录监控系列每周平均 FBA 尾程配送费（`avg_fee_cents`、样本数、生效周起止日期、计算时间与模式 `auto`/`manual`）。

## 3. 核心接口清单

- `POST /api/order-sorting/product-data/item`：单行新增/编辑/删除产品属性（附带重量、分拣规则、销量归属原子更新），仅回传受影响行与新版本号。
- `GET /api/performance/workbench`：读取 C 组 + 集美新业绩工作台聚合数据（参数：`shop=all|U2|U4`, `entity=all|c|jimei`, `range=yesterday|7d|14d|30d|custom`, `from`, `to`），返回 KPI 汇总、C 组 vs 集美对比、每日趋势、运营拆解、品名业绩、SKU 明细、JIT 监控、库存预警、新品追踪、月度复盘、参数快照与同步状态。
- `GET /api/performance/settings` / `POST /api/performance/settings`：查询与更新业绩核算参数（管理员可写）及周尾程监控系列。
- `GET /api/performance/weekly-fees` / `POST /api/performance/weekly-fees`：查询每周平均尾程费并支持管理员手动覆盖或重算。

## 4. 延后待办（不在本次界面实现）

- 手工运营协同跟进（上周行动 / 本周行动 / 下单数量 / 做货中 / 下单中）：独立模块待办。
- 财务月度实收/现金流核算模块：预留分科目字段，独立模块待办。
- A/B 组业绩视图启用：底层口径与开关保留，后续按需开放。
