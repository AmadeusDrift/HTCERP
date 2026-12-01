# HTCERP 业务 API

在 HTCERP 的「设置 → 业务 API」创建接入。令牌默认有效 7 天，可选 1–90 天，只在创建和轮换时展示。令牌绑定当前 HTCERP 配置的美国站店铺。调用方从自己的后台发送 `Authorization: Bearer <HTCERP令牌>`。

本机 HTC Haul ERP 使用 `https://htcerp.app/api/partner/v1`。新建专用接入后，保留「商品 Listing 与上架数据」，再开启「Haul 订单商品同步」。在本机设置中填写相同 Seller ID、美国站 `ATVPDKIKX0DER`、币种 `USD` 和接入令牌，然后手动刷新。Windows 按当前系统用户加密保存令牌。令牌轮换后，在本机更新令牌即可继续增量同步。

## 读取接口

| 方法及路径 | 权限 | 输入与输出 |
| --- | --- | --- |
| `GET /connection` | 有效令牌 | 当前卖家、站点、到期时间和权限清单 |
| `GET /sales` | `sales.read` | `date=YYYY-MM-DD`，可选 `sku`。返回 Amazon Haul 件数、销售额、截止时间和数据更新时间。按美西日期统计。 |
| `GET /orders` | `orders.read` | `since`、`until`、可选 `cursor`。按更新时间同步 Haul 订单商品，返回 SKU、件数、金额、折扣、状态和稳定的替代标识。 |
| `GET /listings` | `listings.read` | 同上。仅返回有 Haul 标识的 Listing，包含创建时间和父子类型。 |
| `GET /inventory` | `inventory.read` | `sku`。返回当前授权对应的 Haul FBA 报告快照、时间戳和 FNSKU，范围是报告覆盖的 JIT 或 J1T SKU。 |
| `GET /catalog` | `catalog.read` | `query`。返回最多 10 条商品目录命中。 |
| `GET /product-image` | `images.read` | 传 `sku` 或 `asin` 中的一项。返回主图的 ASIN、宽高、格式、字节数和 `download_path`。按 ASIN 查询时 `sku` 为 `null`。 |
| `GET /product-image/download` | `images.read` | 同样传一项标识，返回 JPEG 或 PNG 原始文件。 |
| `GET /offers` | `offers.read` | `asin`。返回商品报价摘要。 |
| `GET /feedback` | `feedback.read` | `asin`。返回评论主题及指标。 |
| `GET /listing-issues` | `issues.read` | `sku`。返回问题代码、严重程度和受影响字段。 |
| `GET /reports` | `reports.read` | 最新完整库存与 Listing 报告的时间和行数。 |

默认开启销量、Listing 和库存读取。订单、目录、报价、评论、问题及报告权限由管理员单独开启。库存 `item: null` 表示快照未覆盖该 SKU。库存 `item.fnsku` 仅在有唯一匹配时返回字符串，`item.fnskus` 返回当前 Haul 快照中该 SKU 的所有 FNSKU；数组为空表示快照未提供匹配。更换 Amazon 凭据后，库存和报告等待新凭据生成的完整快照。

商品主图权限默认关闭，在「设置 → 业务 API → Amazon 读取权限」可单独授权。两个主图接口都会优先使用当前店铺的 ERP 缓存，缺缓存时才向 Amazon 取图。同一个 ASIN 可以复用同店铺已有的 SKU 图片。下载时在 `https://htcerp.app` 后拼接返回的 `download_path`，仍须发送 Bearer Key。每个图片请求返回一张主图。

```bash
curl -H "Authorization: Bearer <HTCERP令牌>" 'https://htcerp.app/api/partner/v1/product-image?sku=EXAMPLE-SKU'
curl -H "Authorization: Bearer <HTCERP令牌>" 'https://htcerp.app/api/partner/v1/product-image/download?asin=B000000079' -o main-image.jpg
```

订单和 Listing 的时间范围使用带时区的 ISO 8601，左闭右开，最多 7 天，结束时间至少早于当前两分钟。Listing 遇到高密度范围会在服务端自动拆窗。调用方保持原始的 `since` 和 `until`，逐次带回 `next_cursor`，直到它为 `null`。即使本页 `items` 为空，有游标也必须继续。游标绑定接入方、操作和查询范围，有效 30 分钟。游标过期或收到 `LISTING_WINDOW_CHANGED` 时，用相同范围从第一页恢复，按 SKU 或订单商品稳定标识幂等合并。极少数单个时间戳达到上限的窗口会返回 `WINDOW_TOO_LARGE`，需用商品报告补齐。

`complete: false` 表示不能推进同步水位。部分取消、金额口径无法确认的订单商品行进入待核对。`/sales` 使用 Amazon 销量指标，和本机从订单商品重算的商品金额可能存在口径差异。`429` 时按 `Retry-After` 等待，再用原参数和原游标重试。`401` 检查令牌是否暂停、过期或已轮换，`403` 检查权限，`409 CONNECTION_CHANGED` 联系管理员重新绑定。

## ERP 模块只读接口

使用同一枚 `htc_` Key，地址前缀为 `https://htcerp.app/api/partner/v1/erp/`。新建接入默认开启运营对照和业务规则两项读取权限，其余 ERP 模块由管理员单独授权。管理员可在「设置 → 业务 API → ERP 模块读取权限」调整。通过 `GET /api/partner/v1/connection` 可检查已授予的权限。

下表路径相对于 `/api/partner/v1/erp/`，请求方法均为 `GET`。分页列表接受 `limit`（默认 100、最大 200）和从 0 开始的 `offset`，返回 `{ "items": [], "next_offset": null }`。把 `next_offset` 传给下一次请求，直到它为 `null`。分页大小是单次返回的行数。合作方可以按返回的记录标识去重，并定期重扫变化的数据。

开启对应模块权限后，可以用下面的命令读取分拣批次或业绩表。

```bash
curl -H "Authorization: Bearer <HTCERP令牌>" 'https://htcerp.app/api/partner/v1/erp/sorting-batches?limit=50'
curl -H "Authorization: Bearer <HTCERP令牌>" 'https://htcerp.app/api/partner/v1/erp/performance/report?from=2026-11-10&to=2026-11-16'
```

| 模块权限 | 可用路径 |
| --- | --- |
| `erp.sorting.read` 分拣 | `sorting-runs`、`sorting-config`、`sorting-batches`、`sorting-rows`、`sorting-label-files` |
| `erp.picking.read` 拣货与备货 | `picking-rows`、`picking/pack/{id}/groups`、`picking/pack/{id}/files/{group}` |
| `erp.inventory_patrol.read` 库存巡检 | `inventory-patrols`、`inventory-patrol-items`、`inventory-order-history`、`inventory-deltas` |
| `erp.replenishment.read` 补货执行 | `replenishment-jobs`、`replenishment-items`、`replenishment-trials`、`replenishment-trial-items` |
| `erp.performance.read` 业绩表 | `performance/report`、`performance/order-lines`、`performance/sync-runs`、`performance/sync-coverage` |
| `erp.sales.read` 销量报表 | `sales/reports` |
| `erp.selection.read` 选品与资料 | `catalog-products`、`catalog-observations`、`selection-candidates`、`selection-history`、`selection-jobs`、`selection-job-steps`、`selection-job-products` |
| `erp.selection_reports.read` 选品报告 | `selection-reports`、`selection-report-products` |
| `erp.comparison.read` 比价 | `comparison-matches`、`comparison-prices`、`comparison-runs`、`comparison-candidates` |
| `erp.title_audit.read` 标题体检 | `title-audit-runs`、`title-audit-results`、`title-audit-hits`、`title-audit-terms` |
| `erp.infringement.read` 侵权记录 | `infringement-listings`、`infringement-events`、`infringement-issues` |
| `erp.feedback.read` 周反馈 | `weekly-feedback-runs`、`weekly-feedback-listings`、`weekly-feedback-results`、`weekly-feedback-topics`、`weekly-feedback-actions`、`weekly-feedback-action-history` |
| `erp.reviews.read` 评论分析 | `product-review-reports`、`product-review-topics` |
| `erp.notifications.read` 通知送达 | `notifications/deliveries`，按日期、服务和状态汇总 |
| `erp.ownership_rules.read` 运营归属与团队对照 | `rules/sku-operators`、`rules/operator-matches`、`rules/sku-teams`、`rules/operator-teams`、`rules/resolve-operator?sku=...` |
| `erp.business_rules.read` 业绩与业务规则 | `rules/performance-policy`、`rules/performance-workbook` |

`performance/report` 接受美西时间的 `from`、`to`（`YYYY-MM-DD`，含首尾），每次最多七个已结束的自然日，默认最近七天。金额字段 `cents` 以美元分计，`null` 表示无法确认。

`picking/pack/{id}/groups` 返回分组及文件就绪状态。`picking/pack/{id}/files/{group}` 返回已经生成的 XLSX，分组名按 URL 编码，文件未就绪时返回 `503 PICKING_UNAVAILABLE`。下载路径使用批次 ID，不接收存储键或任意文件名。

Pack 批次按绑定店铺和仓库隔离。业绩、巡检和补货按店铺与凭据版本隔离。目录、选品、比价、通知汇总及手工分拣批次概况属于 ERP 共享工作区数据。接口提供业务字段和汇总。内部账号标识、接入密钥、买家信息、私有会话、原始上传文件和无法核实店铺归属的历史明细保留在 ERP 后台。

### 运营对照与业绩规则

`sku-operators` 返回当前店铺保存的 `sku`、`operator`、`source`、`updated_at` 和 `operator_active`。`operator` 是 ERP 中使用的运营名称。`operator-matches` 返回 `match_type`、`pattern`、`priority`、`operator` 和 `operator_active`。SKU 匹配忽略大小写，优先级数字越小越先匹配。同一最高优先级命中不同运营，或命中停用运营时，该规则不产生归属。`prefix_suffix` 和 `contains_suffix` 都要求匹配段后仍有字符。

`resolve-operator?sku=...` 按业绩表的实际逻辑返回一项解析结果，依次使用人工归属、自动匹配、已有记录。没有有效归属时 `operator` 和 `source` 为 `null`。`sku-teams` 返回 ERP 日报使用的精确 SKU→团队对照，`operator-teams` 返回运营→团队。团队字母 `a`、`b`、`c` 对应 A、B、C 组，团队对照属于 ERP 共享工作区数据。日报对照与业绩表的运营解析是两个业务维度。

`performance-policy` 返回当前 ERP 实际使用的统计口径与确认状态。`performance-workbook` 返回《双店业绩汇总_公式版_修正21.xlsx》的 30 条原表规则、11 项参数和 11 段款式标签判断顺序。每条公式规则含源单元格。该接口以 `kind=workbook_reference` 标记原表参考口径。

原表 U2 的 SKU 主档中，生产已保存的 92 条运营归属有 48 条可按 SKU 对照，48 条一致。12 条线上匹配规则回放到原表 U2，6,472 条得到唯一结果，6,468 条一致，4 条 `HUNI` 历史 SKU 有差异。生产 238 条 SKU→团队对照有 116 条 SKU 出现在原表，其中 108 条可用原表运营及现有团队表交叉确认，8 条缺团队对应依据。对照接口返回 ERP 当前保存的数据。

## 写入接口

| 路径 | 权限 | JSON 参数 |
| --- | --- | --- |
| `POST /inventory/requests` | `inventory.request` | `sku`、`quantity`，可选 `expectedQuantity` |
| `POST /inventory/quantity` | `inventory.quantity.write` | `sku`、`quantity`、`expectedQuantity` |
| `POST /prices` | `price.write` | `sku`、`audience`、`cents`、`expectedCents`。`BZR` 是 Haul 报价，`ALL` 是普通报价。 |
| `GET /requests/{id}` | 同一提交方的有效令牌 | 查询申请状态、Amazon 提交编号和核对结果。 |

写入总开关和每项写入权限初始均关闭。管理员开启总开关并授予对应权限后，接入方可提交申请。每个写请求发送 `Content-Type: application/json` 和唯一 `Idempotency-Key`。网络重试继续使用相同键和相同内容。一个键对应一个写入申请，内容变化返回 `409`。成功提交申请返回 `202 PENDING`。系统在管理员逐笔批准后检查当前值和 Amazon 预检，验证通过才提交实际修改。库存数量直接写入支持普通卖家自配送的 `DEFAULT` 渠道。SellerFlex 的 JIT/J1T 库存交由管理员使用现有仓库流程处理，再登记结果。Amazon 接收请求后返回 `ACCEPTED`，核对到目标值才记为 `CONFIRMED`。遇到发送结果不明时先核对 Amazon。

暂停接入、关闭写入、收回权限或轮换令牌都会阻止后续授权。尚待审批的相关申请会被取消。管理员可以在同一页看到接入方、调用范围、时间、状态和返回行数。请求频率受 Amazon 上游限流影响。收到 `429` 时，按 `Retry-After` 重试。

合作方联调用合成数据。正式接入之前，应按 Amazon 的授权用途核实接收方和数据范围。令牌由管理员放到获准的运行环境。参考 [Amazon 可接受使用政策](https://sellercentral.amazon.com/solution-provider/policy?policyType=AUP&locale=en_US)。
