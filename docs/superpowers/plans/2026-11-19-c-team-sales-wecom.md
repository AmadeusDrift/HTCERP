# C 组企微销量推送实施计划

**目标**是在现有美国站 Haul U2 销量工作流中增加一条 C 组专项推送，按中文产品名和件数展示出单明细。每个时段沿用现有报表的开始时间、截止时间和 C 组归属规则。

## 生产核对

- 正式服务绑定 3 个群机器人，分别为「HAUL精英群 侵权日报BOT」「HAUL精英群 差评周报」「HAUL精英群 销量日报」。另有 1 条「ERP 测试群」旧配置，未绑定正式服务，生产投递表也无该群的成功记录。
- 最新已推送的时段报告覆盖美西 2026-11-19 00:00–19:30，对应北京时间 11 月 19 日 16:00 至 11 月 20 日 11:30。原报告的 C 组为 38 件。
- 生产订单缓存于美西 11 月 19 日 21:00 完成最近一次同步，覆盖至 20:57。按同日起点核对，C 组共 36 个 SKU、38 件，与原推送窗口的结果一致。在该缓存中，19:30 至 20:57 没有新增 C 组件数。36 个 SKU 均有可辨认的 Amazon 商品标题。本批缓存的 C 组记录取消件数为 0。
- 复用生产归属优先级。已启用账号的手工 SKU 归属优先，随后是现有运营规则与已保存归属，再按原有顺序使用销量 SKU 兜底规则。当前 C 组主要规则为 `HUBTX-`、`HUC.`、`HUCTCGJ`、`HUCWKH`。沿用销量日报现行的 `J1T` 单列规则。

## 实施步骤

1. [ ] 在 `workbench/packages/store-sales/daily.ts` 的现有订单汇总中，同一次遍历累计 C 组的 `SKU → 件数`。沿用订单 ID 与行 ID 去重、Haul U2 和 `quantityOrdered` 口径，校验 SKU 件数之和等于 `report.c.units`。在 `workbench/packages/store-sales/jobs.ts` 随原报告保存明细，兼容只有组别总数的历史快照。
2. [ ] 使用用户提供的 SKU 对照和本页确认的系列规则解析中文产品名。按产品名汇总件数，并保留 SKU 明细供对账。方形军牌按黑色和银色分别汇总，两种三联画分别汇总。未知系列以 `待确认品名（SKU）` 展示并计入总数。
3. [ ] 在 `workbench/packages/group-notifications/model.ts`、`routes.ts`、`delivery.ts`、对应 D1 migration 和 `workbench/apps/web/src/infringement-notifications.tsx` 增加独立的 `daily-sales-c` 绑定、预览和试发。将用户提供的 Webhook 通过现有的加密保存流程绑定到「C 组专项销量」机器人。该服务可独立启停，后台只显示脱敏尾号。
4. [ ] 改 `workbench/packages/store-sales/jobs.ts`，任一销量路由启用即可启动同一个定时工作流。从同一快照分别生成全组原报告和 C 组专项报告，复用现有出站队列、限流和失败记录。专项消息标题含统计窗口、产品数和总件数，正文逐行显示「产品名｜N 件」。超出当前 2,000 字节限制时按完整商品行分段，投递 ID 包含报表运行 ID 与分段序号，保证同一窗口重试可去重。
5. [ ] 用生产快照中的 36 个 SKU、38 件对照预览。在 `workbench/tests/integration/store-sales.test.ts` 和 `group-notifications.test.ts` 验证 C 组筛选、总数对账、缺标题、零销量、分段、重跑及独立启停。启用前在 ERP 预览专项报文，试发后核对该群投递状态，再绑定正式时段。

建议 C 组与现有报告同步，北京时间 07:00、11:30、16:00、23:00，沿用从 16:00 起算的累计窗口。

## C 组订单推送预览

「C组集美专项」将总销量报告中的集美（J1T）按产品大类汇总。本次快照中 C 组 38 件、集美 9 件，专项合计 47 件，共 13 项明细。所有行的占比均使用同一时段的合计件数，产品之间空一行。

| 集美产品名称 | 件数 | 占比 |
| --- | ---: | ---: |
| 钱包 | 7 | 14.89% |
| 皮带 | 2 | 4.26% |

下表为 C 组的商品明细。

| 产品名称 | 件数 |
| --- | ---: |
| 伪框画 | 14 |
| 男士T恤黑色 | 8 |
| 方形陶瓷挂件 | 3 |
| 三联帆布内框画1624 | 3 |
| 陶瓷挂件 | 3 |
| 三联帆布画画芯3040 | 2 |
| 方形军牌（黑色） | 1 |
| 方形军牌（银色） | 1 |
| 迷你折叠镜（白色） | 1 |
| 心形水晶挂件 | 1 |
| 圆形军牌（银色） | 1 |
| **合计 11 个产品名称** | **38** |

## C 组出单 SKU 与推送名

品名沿用用户对照。FXTC、FXJP-YIN、SLNKFBH-1624、SLFBHHX-3040 和 XXSJBL 以用户最后确认的名称为准。有点和无点的 WKH 前缀按伪框画合计，有点和无点的 YXJP-YIN 前缀按圆形军牌（银色）合计。

| SKU | ASIN | 推送名 | 件数 |
| --- | --- | --- | ---: |
| `HUC.FXTC-JIT-00190` | `B0HR9NLQT5` | 方形陶瓷挂件 | 3 |
| `HUC.FXJP-HEI-JIT-01445` | `B0HQPQW1S9` | 方形军牌（黑色） | 1 |
| `HUC.FXJP-YIN-JIT-02255` | `B0HQP6M3JW` | 方形军牌（银色） | 1 |
| `HUC.MNZDJ-JIT-WHITE-00027` | `B0HQPB57CR` | 迷你折叠镜（白色） | 1 |
| `HUC.SLFBHHX-3040-JIT-00099` | `B0HQSZQCQV` | 三联帆布画画芯3040 | 1 |
| `HUC.SLFBHHX-3040-JIT-00101` | `B0HQTHLBN7` | 三联帆布画画芯3040 | 1 |
| `HUC.SLNKFBH-1624-JIT-00011-A` | `B0HQT4VDS8` | 三联帆布内框画1624 | 1 |
| `HUC.SLNKFBH-1624-JIT-00011-B` | `B0HQT1J4CB` | 三联帆布内框画1624 | 1 |
| `HUC.SLNKFBH-1624-JIT-00011-C` | `B0HQT7ZDYD` | 三联帆布内框画1624 | 1 |
| `HUC.TX-BLACK-JIT-02284-XXL` | `B0HQPL4VZ6` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-02331-S` | `B0HQPNJHSB` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-03183-XL` | `B0HQPGXS3C` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-03321-L` | `B0HQPWTBQ7` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-03806-L` | `B0HQPYYKQ8` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-03872-L` | `B0HQPSWX4M` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-03903-L` | `B0HQPWCW17` | 男士T恤黑色 | 1 |
| `HUC.TX-BLACK-JIT-04194-L` | `B0HQPR1X7Y` | 男士T恤黑色 | 1 |
| `HUC.WKH-JIT-00219` | `B0HRF166GC` | 伪框画 | 1 |
| `HUC.WKH-JIT-00222` | `B0HRDT9ZWG` | 伪框画 | 1 |
| `HUC.WKH-JIT-00232` | `B0HRDT513H` | 伪框画 | 1 |
| `HUC.WKH-JIT-00453` | `B0HRDGG2RT` | 伪框画 | 1 |
| `HUC.WKH-JIT-00508` | `B0HRDGZQ9D` | 伪框画 | 1 |
| `HUC.WKH-JIT-00596` | `B0HRD9YB91` | 伪框画 | 1 |
| `HUC.WKH-JIT-00668` | `B0HRDXFWQM` | 伪框画 | 1 |
| `HUC.WKH-JIT-00694` | `B0HRDHYY3X` | 伪框画 | 1 |
| `HUC.WKH-JIT-00757` | `B0HRDXL8NG` | 伪框画 | 1 |
| `HUC.WKH-JIT-00831` | `B0HRF653R6` | 伪框画 | 1 |
| `HUC.WKH-JIT-00852` | `B0HRDT2JDM` | 伪框画 | 1 |
| `HUC.WKH-JIT-01467` | `B0HRPQ8LMJ` | 伪框画 | 1 |
| `HUC.WKH-JIT-01598` | `B0HRPJYHLK` | 伪框画 | 1 |
| `HUC.XXSJBL-JIT-00117` | `B0HR9MHV1S` | 心形水晶挂件 | 1 |
| `HUC.YXJP-YIN-JIT-02350` | `B0HQPHBW6H` | 圆形军牌（银色） | 1 |
| `HUCTCGJ-JIT-00032` | `B0HPTHVNHS` | 陶瓷挂件 | 1 |
| `HUCTCGJ-JIT-00104` | `B0HPTKB2W7` | 陶瓷挂件 | 1 |
| `HUCTCGJ-JIT-00158-3` | `B0HQST1CGT` | 陶瓷挂件 | 1 |
| `HUCWKH-JIT-00498` | `B0HQCGF258` | 伪框画 | 1 |
| | | **合计 36 个 SKU** | **38** |
