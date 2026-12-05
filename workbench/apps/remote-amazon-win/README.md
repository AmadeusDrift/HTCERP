# HTCERP 异地采集端（Windows 10 联调版）

0.4.3 使用 Windows DPAPI 保存大订单页和查询结果，可沿用旧版配置及断点。采集端支持 U4 美国站的 FBA 库存报表和库存增量、商品 Listing 报表、Haul 订单和业绩同步，以及销量指标、刊登查询、目录、报价、评论主题、评价统计报告、商品原图和配送费估算。采集端在异地电脑向 Amazon 换令牌、取得数据并回传 HTCERP。U2 使用现有 HTCERP 直连路径。两家店共用数据解析、业绩计算和去重规则。Seller Flex Pack 由 U2 使用。

## 已配对电脑升级

退出采集端，保留当前 Windows 用户，把 ZIP 内文件解压覆盖原程序目录，然后运行 `Start.cmd`。启动行会显示 `U4 Collector 0.4.3 started.`。现有 DPAPI 配置、配对及断点继续可用。若采集端由任务计划自动运行，先在任务计划程序结束当前实例，覆盖文件后再运行任务。若显示 `COLLECTOR_ALREADY_RUNNING`，原实例仍在运行。

## 在异地电脑操作

1. 解压到固定目录，例如 `%LOCALAPPDATA%\HTCERP-AmazonCollectorApp`。用有权限的 Windows 用户操作，并保留该用户供日常运行。
2. HTCERP 管理员在「业绩 → 运营报表下载 → 亚马逊 SP-API → U4」点击「生成 U4 配对码」。双击 `Configure.cmd`，依次填入 U4 的 LWA Client ID、Client Secret、Refresh Token 和配对码。可以在每个 Windows 输入框按 Ctrl+V，也可以复制后点 **Paste**。密钥框会遮住内容。配对码已绑定 Seller ID 和美国站，窗口会显示绑定结果。凭据由 Windows 按当前用户加密保存在本机。
3. 双击 `Start.cmd` 开始运行。保留该窗口和网络连接。需要登录后自动运行时双击 `Start-at-logon.cmd`。需要无人值守重启时，用配置采集端的同一 Windows 管理员用户以管理员身份运行 `Start-at-boot.cmd`。在本机按提示提供该 Windows 用户的密码给任务计划程序，Windows Hello PIN 不能用于这个步骤。两个启动方式任选其一。
4. 联调人员在 U4 报表面板下发只读任务。回传完成后可在该面板下载 U4 CSV。退出窗口会暂停采集，重新启动会继续处理当前任务。

更换电脑时，由管理员撤销旧设备后生成新码。DPAPI 配置绑定当前 Windows 用户和电脑。配置更新前先停采集程序，再运行 `Configure.cmd`。

配置时若显示 `AMAZON_LWA_HTTP_401` 或 `INVALID_CLIENT`，先核对 Client ID 和 Client Secret 来自同一个 Amazon SP-API 应用，并使用该应用为 U4 授权产生的 Refresh Token。`INVALID_GRANT` 时检查 U4 授权和 Refresh Token。若显示 `ERP_PAIR_HTTP_401`，回到 HTCERP 的 U4 页检查配对码是否仍有效。只需提供错误代码即可协助排查。

## HTCERP 联调入口

现有会话和写入来源校验保护管理端 `/api/connections/remote-amazon`。下列操作由 HTCERP 管理员完成。

| 方法 | 路径                | 请求                                                                                                                                                                                                        |
| ---- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST | `/pair`             | 发送 `{"shop":"U4"}`。HTCERP 从现有店铺目录确定 U4 的 Seller ID 和美国站                                                                                                                                    |
| GET  | `/devices`          | 设备 ID、绑定范围、最近在线时间和 ERP 观测 IP                                                                                                                                                               |
| POST | `/jobs`             | `deviceId` 与 `kind`（`inventory`、`listings` 或 `orders`，默认 `inventory`）。订单可传 `day` 获取该美西经营日的下单记录，也可传 `from`、`through` 和 `basis` 手动指定 UTC 窗口，结束时间至少早于当前三分钟 |
| GET  | `/jobs/{id}`        | 任务状态、文件字节数、摘要及店铺归属                                                                                                                                                                        |
| GET  | `/jobs/{id}/report` | 私有原始 TSV 或 TSV.GZ 文件                                                                                                                                                                                 |
| POST | `/reads`            | 提交 U4 扩展读取任务。`kind` 支持 `sales`、`listing`、`listings`、`catalog`、`offer`、`feedback` 和 `image`                                                                                                 |
| GET  | `/reads/{id}`       | 查询状态及使用共用业务规则解析后的结果                                                                                                                                                                      |
| POST | `/revoke`           | `deviceId`                                                                                                                                                                                                  |

报表回传上限暂定 16 MiB，单页订单暂定 4 MiB。U4 库存下载沿用 U2 的 Amazon Low-Cost Store 口径。U4 订单下载要求所选经营日已完整采集。U4 每日销量归档使用美西经营日，管理员可通过 `/api/operations-exports/u4/sales/daily?day=YYYY-MM-DD` 查询。
