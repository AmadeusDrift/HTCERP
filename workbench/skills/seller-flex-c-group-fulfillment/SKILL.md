---
name: seller-flex-c-group-fulfillment
description: 当用户提供 ERP 导出的 Seller Flex Pack 订单 C 组工作包，要求处理首批或补充批、生成每件印花、烫画排版、水晶标、八点半订单或工厂备货 ZIP 时使用。适用于本地履约交接及确认待核对工厂后的补齐。
---

# HTC每日订单分拣

接收 ERP 的 C 组工作包 ZIP 或解压目录。读取件数、完整订单 ID、SKU、FNSKU、工厂和工艺。订单合批、交付 ZIP 和「00订单交接」日期子文件夹使用包内的 Seller Flex 日期。本次工厂备货单和八点半 Excel 默认用运行 Skill 时的香港当天，只有用户主动指定其他日期时才传入 `--preparation-date`。历史工作包的日期处理见[日期规则](references/workflow.md#日期规则)。工厂、工艺和八点半去向直接使用 ERP 已保存的规则，只对用户口头确认的工厂做本批覆盖。

1. 出图前用 [操作命令](references/workflow.md#操作命令) 的 `preflight` 读取批次、ERP 主图、官方标签和共享印花库。同目录有完整包时，按订单日、批次 ID、完整订单 ID、SKU、FNSKU 和件数匹配后使用完整包。新版包每次独立处理，早期按批次导出的工作包仍可接续首批。
2. **先查印花库，再生图。** 优先复用同 SKU、同 ERP 源图、同重建规则的库图。没有可复用印花时按[印花重建与比例](references/workflow.md#印花重建与比例)用 imagegen 重建。生成的 PNG 直接传给 `--artwork`，继续排版、嵌图和交付。共享库不可读取时记录访问问题并继续处理。
3. 用 `stage` 生成印花 PNG、工厂原模板备货单和 FNSKU 标签 PDF。**只有 SKU 没匹配到工厂时才生成「待核对」。** 素材缺项写入本地运行日志，已匹配工厂的订单照常备货。标签 PDF 按各厂备货单的明细行序排页，同一行几件连续放几张。3040 三联每套在第一幅行对应一张标签。
   水晶标用完整 SKU 命名，同 SKU 多件依次加 `-2`、`-3`。王总工厂的水晶标随厂交付，其余收在顶层 `水晶标`。
   用户说某个 SKU 单独发货时，按[单独发货](references/workflow.md#单独发货)传入 `--separate-sku`。工厂和订单 ID 从当天 ERP 工作包匹配，用户只需提供完整 SKU。
4. 如有烫画，调用技能的 `run-layout.ps1` 在本机 Photoshop 运行 `job.jsx`，直接从排版画布导出透明整版 PNG。
5. 执行 `finalize` 生成交付 ZIP，并归档新生成的单张到[印花库](references/workflow.md#出单印花库)。脚本自动检查 PNG 格式、透明度或比例、嵌图引用、件数和官方标签页序。印花生成后无需人工验收或另行批准。
6. 共享盘已获授权时，按 Seller Flex 订单日，把各厂 Excel、工艺生产目录和清单放进日期目录。用户要求 ZIP 时再在共享盘交付 ZIP。具体备货日和补发规则见[日期规则](references/workflow.md#日期规则)。

订单清单、标签、固定收货资料和暂存目录在本地处理。Pack TXT 供已授权的 Seller Flex 操作流程使用。此技能的交付止于本地备货产物。
