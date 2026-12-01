# 船长 BI 开放平台 API 离线参考

本地原始规范为 [CaptainBI-openapi.json](CaptainBI-openapi.json)。该快照包含亚马逊和沃尔玛的全部公开 OpenAPI 路径与操作，以及接口描述、参数、请求体、响应、嵌套字段和示例。此 Markdown 用于定位接口，完整字段以同目录 JSON 为准。两个文件均可离线阅读。

- 快照日期为 2026-11-23。接口规范版本为 OpenAPI 3.0.0，船长 API 版本为 1.0。
- 共 143 个路径、143 项操作，包含 85 个 GET 和 58 个 POST，分为 11 组。
- 原始发布入口为[开放平台 Swagger](https://doc.captainbi.com/)，下载源为[官方 OpenAPI JSON](https://doc.captainbi.com/openapi.json)。

## 鉴权与额度

- 自用客户向 `https://openapi.captainbi.com/oauth2/token` 发起 POST，用 APPID 和密钥作为 `client_id` 与 `client_secret`。业务请求发送 `Authorization: Bearer <access_token>`。按店铺调用时，按接口要求在头部传 `OpenChannelId`，取值来自授权店铺列表的 `open_channel_id`。令牌接口在调用手册中说明，未列入本次 OpenAPI 快照。 [官方调用手册](https://m.captainbi.com/amz_faq_list-217.html)
- API 授权按选中的店铺开通。新版 API 公布的免费试用额度为 100 次/日。实际套餐和剩余次数以船长账号页面为准。 [官方授权手册](https://m.captainbi.com/amz_faq_list-216.html)

## HTCERP 订单对账速查

| 目的 | 接口 | 查阅要点 |
| --- | --- | --- |
| 找到店铺及站点 | `GET /v1/open_user/get_channel_list`、`GET /v1/open_user/get_site_list` | 店铺记录包含 `Merchant_ID`、`open_channel_id`、`site_id` 和 `status`。按商户与站点核实和 ERP 的对应关系。 |
| 逐单比对 | `GET /v1/open_order/get_order_list` | 按店铺、更新时间窗口和页码查询。每页最多 100 笔，单次更新时间跨度最多 31 天。订单内嵌 `order_item`。支持传 `amazon_order_id`。 |
| 查退货与退款 | `GET /v1/open_order/get_return_report`、`GET /v1/open_order/get_refund_list` | 分开核对退货和退款。对齐日期归属，以及退款金额是否含运费、税费和折扣。 |
| 查商品与 FBA 库存 | `GET /v1/open_goods/get_goods_list`、`GET /v1/open_fba/inventory_list` | 分别查询商品资料与 FBA 库存。两者均按页取，每页最多 100 条。 |
| 查店铺费用 | `GET /v1/open_channel_finance/get_analysis_by_order`、`GET /v1/open_channel_finance/get_analysis_by_finance` | 下单口径与财务口径分别调用。下单口径可传 `report_date` 的日或月格式，并用 `fields` 选字段。 |

用 Amazon 订单号和订单行 ID 对齐两套来源，再对比 SKU、订购数量、订单状态、币种、商品金额、运费、税费与折扣。船长文档提示部分时间戳存在偏移，转换到账日期前要拿同一订单与 SP-API 样本核对。取数窗口按更新时间，业绩按美西下单日。Haul 覆盖、金额字段填充率和同步延迟需要真实样本验证。订单结构也列有买家和地址字段，业绩对账只保留所需字段。

## 在 HTCERP 中使用

管理员进入「设置 → 船长 BI」。在船长后台为自用应用勾选需要的 Amazon 店铺，将 AppID 和密钥填入「配置连接」。ERP 在服务端加密保存凭据和令牌。保存后可以随时离开，首次读数据由管理员发起。

| 操作 | 会访问什么 | 如何核实结果 |
| --- | --- | --- |
| 检测网络 | 从 ERP 向船长 OAuth 地址发送无凭据请求 | 收到预期的客户端身份拒绝表明认证地址可达。 |
| 验证凭据 | 仅用已保存的 AppID 与密钥申请令牌 | 设置页显示最近成功验证时间。 |
| 读取授权店铺 | 读取站点表和分页授权店铺表 | 核对店名、Seller ID、站点和是否与直连 Haul 重合。新发现的店铺默认关闭自动同步。 |
| 在业绩表选择船长 BI、店铺和经营日 | 打开页面只读 ERP 已保存的结果。手动同步每次请求一页订单。 | 有后续页时继续同步。整日分页完成后一次性发布，新一轮中断时仍可查看上一份完整结果。 |
| 为单店打开自动同步 | 后台每五分钟在已启用的美国站美元店铺中轮换，一次推进一家的一页 | 设置页显示最近完成的经营日或错误。更换凭据后需重新发现店铺和启用。 |

手动同步可选最近七个已结束的洛杉矶经营日。每页最多 100 笔订单；遇到刚好 100 笔时，再读一页才能确认结束。ERP 按北京时间自然日累计本系统发出的鉴权及业务请求，默认最多 100 次。无凭据网络测试不计入 ERP 预算。船长后台显示的剩余额度还取决于套餐、计费口径和其他调用方。

同店首次验证时，先选双方已覆盖的同一个完整经营日。用 Amazon 订单号和订单行 ID 对齐，分别看 SKU、订购件数、整行商品金额及金额缺失行。SP-API 业绩数据的范围是 Haul，船长返回该店整店订单；仅船长有记录的行会列为 Haul 归属待核实。金额缺失时保留未知，整店商品金额待补齐。先核对日期交界和差异样单，再判断覆盖率及准确性。订单明细与结果按来源、授权版本和店铺隔离。

2026-11-23 首次上线验收时，HTCERP 生产库中的船长连接、授权店铺及订单行均为零。使用正式客户端的无凭据探针，从本机和 HTCERP 所在账户的 Cloudflare 临时预览分别收到船长 OAuth 的 `HTTP 400 / invalid_client`。模拟测试覆盖鉴权、分页、每日预算、跨店隔离、权限变更、1,500 条订单行的本地 D1 对账以及浏览器操作。真实账号的授权范围、订单更新时间与数据一致性留待录入凭据后验证。 [线上设置](https://htcerp.app/settings?tab=captainbi) · [线上船长业绩](https://htcerp.app/performance?source=captainbi)

## 离线查一个接口

在仓库根目录运行 PowerShell，可直接展开某项操作的完整 schema。替换路径和最后的 `.get` 或 `.post` 即可查其他接口。

```powershell
$captainSpec = Get-Content -Raw -Encoding utf8 'workbench/docs/CaptainBI-openapi.json' | ConvertFrom-Json -AsHashtable
$captainSpec.paths['/v1/open_order/get_order_list'].get | ConvertTo-Json -Depth 100
```

## 全量接口索引

请求参数栏中的 `?` 表示规范未标记为必填。请求头栏列出常用必填鉴权头，Beta 表示来源规范标注了测试状态。请求体一栏记录规范声明的媒体类型，字段、其余请求头及响应结构见本地 JSON。状态码为规范声明的 HTTP 响应，业务结果还应检查返回体。规范中部分 GET 也声明了请求体，联调时应核对实际传参方式。

### 亚马逊-商品信息接口（11 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/open_user/get_child_list` | `authorization` | `page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_user/get_channel_list` | `authorization` | `platform?`、`page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_user/get_site_list` | `authorization` | — | — | `200` |
| `POST /v1/open_user/set_channel_operation_mode` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_goods/get_goods_list` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`start_modified_time`、`end_modified_time` | — | `200` |
| `GET /v1/open_goods/get_goods_item_list` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`page`、`rows`、`start_modified_time`、`end_modified_time` | — | `200` |
| `POST /v1/open_goods/set_goods_operate_user` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_goods/set_goods_group` | `authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_goods/edit_goods_group` | `authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_goods_relevant/get_group_list` | `authorization` | `page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_goods_relevant/get_tags_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |

### 亚马逊-销售数据接口（11 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/open_order/get_order_list` | `OpenChannelId`、`authorization` | `amazon_order_id?`、`page`、`rows`、`start_modified_time`、`end_modified_time` | — | `200` |
| `GET /v1/open_order/get_return_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time`、`end_modified_time`、`report_date?` | — | `200` |
| `GET /v1/open_order/get_refund_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time`、`end_modified_time`、`report_date?` | — | `200` |
| `POST /v1/open_order/upload_fbm_order_ship_info` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_order/get_fbm_order_ship_info` | `OpenChannelId`、`authorization` | `feed_id` | — | `200` |
| `GET /v1/open_channel_finance/get_analysis_by_order` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_channel_finance/get_month_analysis_by_order` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_goods_finance/get_analysis_by_order` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_goods_finance/get_month_analysis_by_order` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_goods_finance/get_operation_analysis_by_order` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_goods/get_business_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_create_time`、`end_create_time` | — | `200` |

### 亚马逊-财务数据接口（13 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/open_channel_finance/get_analysis_by_finance` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_channel_finance/get_month_analysis_by_finance` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`fields?` | `application/form-data` | `200` |
| `GET /v1/open_channel_finance/get_transaction_data` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_report_time`、`end_report_time` | — | `200` |
| `GET /v1/open_channel_finance/get_vat_report_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time`、`end_modified_time`、`report_date?` | — | `200` |
| `GET /v1/open_finance/operating_expenses_breakdown` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_finance/get_payment_record` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_finance/get_store_performance` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_finance/get_classify` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_finance/set_rule` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_finance/set_goods_cost` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_goods_finance/get_analysis_by_finance` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_goods_finance/get_month_analysis_by_finance` | `OpenChannelId`、`authorization` | `sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`report_date`、`fields?` | — | `200` |
| `GET /v1/open_goods_finance/get_transaction_data` | `OpenChannelId`、`authorization` | `amazon_order_id?`、`sku?`、`asin?`、`parent_asin?`、`page`、`rows`、`start_modified_time`、`end_modified_time`、`report_date?` | — | `200` |

### 亚马逊-FBA数据接口（29 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/open_goods_finance/get_claim_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time`、`end_modified_time` | — | `200` |
| `GET /v1/open_finance/get_amazon_finance_storage_fee_report_list` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_fba/inventory_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`sku?`、`asin?`、`start_modified_time`、`end_modified_time` | — | `200` |
| `GET /v1/open_fba/abnormal_distribution_fee` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_fba/get_amazon_shipment_list` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_fba/get_amazon_awd_shipment_list` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_fba/get_amazon_asin_monitor_list` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/sync_shipment` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/set_prep_details` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/list_prep_details` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/create_inbound_plan` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/get_inbound_operation_status` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/generate_packing_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/list_packing_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/list_packing_group_items` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/confirm_packing_option` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/set_packing_information` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/generate_placement_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/list_placement_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/get_shipment` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/confirm_placement_option` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/generate_delivery_window_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/list_delivery_window_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/confirm_delivery_window_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/generate_transportation_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/list_transportation_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/confirm_transportation_options` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/update_shipment_plan` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_fba/get_labels` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |

### 亚马逊-广告数据接口（39 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `POST /v1/open_cpc/create_advertise_mix` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_advertise_mix` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_mix` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_mix_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_advertise_campaign` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_advertise_campaign` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_campaign` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_campaign_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_advertise_group` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_advertise_group` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_group` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_group_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_advertise` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_advertise` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_keyword` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_keyword_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_advertise_placement` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_advertise_placement` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_placement` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_expression` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/product_targeting_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_advertise_all` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_negative_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_negative_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/negative_advertise_keyword` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/create_negative_advertise_placement` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `POST /v1/open_cpc/update_negative_advertise_placement` | `OpenChannelId`、`authorization`、Beta | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/negative_advertise_placement` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/negative_advertise_expression` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/advertise_campaign_placement_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/search_term_keywords_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/search_term_placement_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/purchase_product_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/attribution_performance_report` | `OpenChannelId`、`authorization` | — | `application/form-data` | `200` |
| `GET /v1/open_cpc/operation_log` | `OpenChannelId`、`authorization` | `start_create_time`、`end_create_time`、`page?`、`rows?` | — | `200` |

### 亚马逊-其他接口（6 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/open_goods/get_removal_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_request_date_int`、`end_request_date_int`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_goods/get_monitoring_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time`、`end_modified_time` | — | `200` |
| `GET /v1/open_goods/get_reviews_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_goods/get_feedback_monitoring` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_goods/get_followup_monitoring_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_modified_time?`、`end_modified_time?` | — | `200` |
| `GET /v1/open_goods/get_hijacked_record` | `OpenChannelId`、`authorization` | `page`、`rows`、`monitor_id` | — | `200` |

### 沃尔玛店铺利润（1 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/walmart/open_channel_finance/get_analysis_by_finance` | `OpenChannelId`、`authorization` | `report_date`、`fields?` | — | `200`、`401` |

### 沃尔玛广告（24 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `POST /v1/walmart/open_cpc/create_advertise_campaign` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `POST /v1/walmart/open_cpc/update_advertise_campaign` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_campaign` | `OpenChannelId`、`authorization` | `page`、`rows`、`campaignId?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_campaign_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`fields?` | — | `200`、`401` |
| `POST /v1/walmart/open_cpc/create_advertise_group` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `POST /v1/walmart/open_cpc/update_advertise_group` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_group` | `OpenChannelId`、`authorization` | `page`、`rows`、`campaignId?`、`adGroupId?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_group_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`fields?` | — | `200`、`401` |
| `POST /v1/walmart/open_cpc/create_advertise` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `POST /v1/walmart/open_cpc/update_advertise` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise` | `OpenChannelId`、`authorization` | `page`、`rows`、`campaignId?`、`adGroupId?`、`sku?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`fields?` | — | `200`、`401` |
| `POST /v1/walmart/open_cpc/create_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `POST /v1/walmart/open_cpc/update_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_keyword` | `OpenChannelId`、`authorization` | `page`、`rows`、`campaignId?`、`keyword_text?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_keyword_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`fields?` | — | `200`、`401` |
| `POST /v1/walmart/open_cpc/create_advertise_all` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `POST /v1/walmart/open_cpc/create_negative_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `POST /v1/walmart/open_cpc/update_negative_advertise_keyword` | `OpenChannelId`、`authorization`、Beta | — | `application/json` | `200`、`401` |
| `GET /v1/walmart/open_cpc/negative_advertise_keyword` | `OpenChannelId`、`authorization` | `page`、`rows`、`campaignId?`、`keywordText?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/search_term_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`searched_keyword?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_platform_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/advertise_item_keyword_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`report_date`、`campaignId?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_cpc/operation_log` | `OpenChannelId`、`authorization` | `page`、`rows`、`start_create_time`、`end_create_time`、`fields?` | — | `200`、`401` |

### 沃尔玛商品（2 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/walmart/open_goods/get_goods_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`sku?`、`item_id?`、`variant_group_id?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_goods/get_goods_item_list` | `OpenChannelId`、`authorization` | `sku`、`fields?` | — | `200`、`401` |

### 沃尔玛订单（6 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/walmart/open_order/get_order_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`purchase_order_id?`、`customer_order_id?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_order/get_order_item_list` | `OpenChannelId`、`authorization` | `purchase_order_id?`、`customer_order_id?`、`fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_order/get_real_time_sales_summary` | `OpenChannelId`、`authorization` | `fields?` | — | `200`、`401` |
| `GET /v1/walmart/open_order/get_real_time_sales` | `OpenChannelId`、`authorization` | `page`、`rows`、`sku`、`item_id?`、`variant_group_id?`、`site_date?`、`fields?` | — | `200`、`401` |
| `POST /v1/walmart/open_order/ship_order` | `OpenChannelId`、`authorization` | — | `application/json` | `200`、`401` |
| `GET /v1/walmart/open_order/get_return_report` | `OpenChannelId`、`authorization` | `page`、`rows`、`return_order_id?`、`purchase_order_id?`、`sku?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |

### 沃尔玛库存（1 项）

| 方法与路径 | 鉴权头与状态 | 请求参数 | 请求体媒体类型 | HTTP 响应 |
| --- | --- | --- | --- | --- |
| `GET /v1/walmart/open_wfs/inventory_list` | `OpenChannelId`、`authorization` | `page`、`rows`、`sku?`、`item_id?`、`start_modified_time?`、`end_modified_time?`、`fields?` | — | `200`、`401` |

## 快照校验

原始 JSON 共 1,862,309 字节，SHA-256 为 `c42f14366a65ba07e786ba57f1ac4c967000259c76a3969b40aa05ff1b9124d7`。
