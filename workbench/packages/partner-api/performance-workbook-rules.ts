// Reference formulas from the verified workbook. Live ERP rules are served separately.
export const performanceWorkbookRules = {
  "kind": "workbook_reference",
  "workbook": "双店业绩汇总_公式版_修正21.xlsx",
  "sha256": "92aa4f469d5aa9df0ff08bd00e45772420e14ee9d19767ae18c8c87f3aeb53f3",
  "rules": [
    {
      "id": "SALE-01",
      "name": "销量合计",
      "source_cells": [
        "数据源(双店)!R4",
        "数据源(双店)!AA4"
      ],
      "formula_logic": "S + AA; AA sums monthly fields before AL"
    },
    {
      "id": "SALE-02",
      "name": "近7天销量",
      "source_cells": [
        "数据源(双店)!CE4"
      ],
      "formula_logic": "Sum 7 adjacent columns ending at largest numeric date header"
    },
    {
      "id": "SALE-03",
      "name": "近7天日均",
      "source_cells": [
        "数据源(双店)!CF4"
      ],
      "formula_logic": "ROUND(units_7d / min(date_column_position,7),0)"
    },
    {
      "id": "SALE-04",
      "name": "估算GMV",
      "source_cells": [
        "数据源(双店)!CG4",
        "每日业绩汇总(双店)!E15"
      ],
      "formula_logic": "Intended units * latest price; CG uses mismatched SUMPRODUCT dimensions"
    },
    {
      "id": "SALE-05",
      "name": "平均件单价",
      "source_cells": [
        "每日业绩汇总(双店)!B7",
        "每日业绩汇总(双店)!G25"
      ],
      "formula_logic": "Estimated GMV / units"
    },
    {
      "id": "SALE-06",
      "name": "单件估算利润",
      "source_cells": [
        "数据源(双店)!Q4",
        "数据源(双店)!CH4",
        "使用说明!B19"
      ],
      "formula_logic": "price_usd * 0.85 * 7 - purchase_cny - coalesce(cost_shipping_usd,0.5) * 7; Q rounds integer"
    },
    {
      "id": "SALE-07",
      "name": "出单SKU数",
      "source_cells": [
        "每日业绩汇总(双店)!B8"
      ],
      "formula_logic": "COUNT rows where units_7d > 0"
    },
    {
      "id": "SALE-08",
      "name": "运营业绩",
      "source_cells": [
        "每日业绩汇总(双店)!C25:H38"
      ],
      "formula_logic": "Sum by current operator; fixed list; stock cover = inventory / (units_7d/7)"
    },
    {
      "id": "TAG-01",
      "name": "款式标签",
      "source_cells": [
        "数据源(双店)!I4"
      ],
      "formula_logic": "First matching ordered_style_rules wins"
    },
    {
      "id": "NEW-01",
      "name": "新品",
      "source_cells": [
        "使用说明!B12",
        "新品跟进(每10天)!L3"
      ],
      "formula_logic": "age_days <= 15"
    },
    {
      "id": "NEW-02",
      "name": "新品累计日均达标",
      "source_cells": [
        "使用说明!B13",
        "新品跟进(每10天)!J3",
        "新品跟进(每10天)!M3"
      ],
      "formula_logic": "age_days > 0 AND lifetime_units / age_days >= 0.2"
    },
    {
      "id": "NEW-03",
      "name": "近7天有出单",
      "source_cells": [
        "新品跟进(每10天)!K3"
      ],
      "formula_logic": "Rounded daily units CF > 0"
    },
    {
      "id": "NEW-04",
      "name": "复盘新品动销达标",
      "source_cells": [
        "每月产品复盘!B12"
      ],
      "formula_logic": "age_days <= 15 AND units_7d > 0"
    },
    {
      "id": "STOCK-01",
      "name": "稳健补货日销",
      "source_cells": [
        "数据源(双店)!DA4",
        "数据源(双店)!DC4",
        "数据源(双店)!CI4"
      ],
      "formula_logic": "ROUND((sum(last14) - max(last14))/max(1,n_dates-1),1)"
    },
    {
      "id": "STOCK-02",
      "name": "不补货前置条件",
      "source_cells": [
        "数据源(双店)!CM4"
      ],
      "formula_logic": "CF=0 OR label contains 下架/万圣节/圣诞节"
    },
    {
      "id": "STOCK-03",
      "name": "新品分档补货",
      "source_cells": [
        "数据源(双店)!CM4"
      ],
      "formula_logic": "age<15: cumulative>3 target12; >2 target10; >1 target8. max(0,target-stock-inbound)"
    },
    {
      "id": "STOCK-04",
      "name": "成熟品补货",
      "source_cells": [
        "数据源(双店)!CM4",
        "使用说明!B14",
        "使用说明!B16"
      ],
      "formula_logic": "age>15: max(0,(14+7)*robust_daily-stock-inbound-1)"
    },
    {
      "id": "STOCK-05",
      "name": "建议后库存",
      "source_cells": [
        "数据源(双店)!CQ4"
      ],
      "formula_logic": "CJ + CL + CM"
    },
    {
      "id": "STOCK-06",
      "name": "预计货值",
      "source_cells": [
        "数据源(双店)!CR4"
      ],
      "formula_logic": "CQ * purchase_unit_cost"
    },
    {
      "id": "STOCK-07",
      "name": "库存覆盖",
      "source_cells": [
        "数据源(双店)!CS4",
        "数据源(双店)!CT4"
      ],
      "formula_logic": "stock or projected stock / robust_daily; zero rate returns0"
    },
    {
      "id": "STOCK-08",
      "name": "断货与积压",
      "source_cells": [
        "数据源(双店)!DD4",
        "数据源(双店)!DE4",
        "每周库存跟进!K3"
      ],
      "formula_logic": "stockout: units7>0 and known stock=0; overstock: cover>60"
    },
    {
      "id": "STOCK-09",
      "name": "库存覆盖预警",
      "source_cells": [
        "数据源(双店)!CY405",
        "使用说明!B14",
        "使用说明!B15"
      ],
      "formula_logic": "zero/blank then no_sales; <7 urgent; <14 replenish; <=30 normal; <=60 promote; <=90 clearance; >90 disposal"
    },
    {
      "id": "STOCK-10",
      "name": "仓储及弃置估算",
      "source_cells": [
        "数据源(双店)!CW4",
        "数据源(双店)!CX4"
      ],
      "formula_logic": "volume * stock * 0.4; purchase_cny+0.2*7+1"
    },
    {
      "id": "MONTH-01",
      "name": "月度新品批次复盘",
      "source_cells": [
        "每月产品复盘!A22",
        "每月产品复盘!C22",
        "每月产品复盘!E22",
        "每月产品复盘!G22",
        "每月产品复盘!X22:Y22"
      ],
      "formula_logic": "Compare creation-month cohorts and their sales in different months"
    },
    {
      "id": "MONTH-02",
      "name": "月度财务金额",
      "source_cells": [
        "每月产品复盘!AB22:AE24",
        "财务月度销售额!A2:AD2"
      ],
      "formula_logic": "Financial month values joined to operator; some summary lacks store restriction"
    },
    {
      "id": "MONTH-03",
      "name": "上新数量",
      "source_cells": [
        "每月产品复盘!A22"
      ],
      "formula_logic": "Count rows by launch date; no relation filter"
    },
    {
      "id": "JIT-01",
      "name": "JIT识别",
      "source_cells": [
        "数据源(双店)!I4",
        "数据源(双店)!DF4",
        "JIT统计表!B4"
      ],
      "formula_logic": "SKU contains JIT case-insensitively"
    },
    {
      "id": "JIT-02",
      "name": "JIT跟进建议",
      "source_cells": [
        "JIT统计表!K28"
      ],
      "formula_logic": "lifetime_units>3 suggests stocking; stock=0 suggests virtual stock; may co-occur"
    },
    {
      "id": "FOLLOW-01",
      "name": "周行动",
      "source_cells": [
        "每周库存跟进!L1:N1"
      ],
      "formula_logic": "Manual previous action/current action/owner columns"
    },
    {
      "id": "QUALITY-01",
      "name": "售价数据标记",
      "source_cells": [
        "数据源(双店)!CZ405"
      ],
      "formula_logic": "Missing/zero price warning; source coverage incomplete"
    }
  ],
  "parameters": [
    {
      "key": "new_product_days",
      "value": 15,
      "source_cell": "使用说明!B12",
      "status": "used"
    },
    {
      "key": "new_product_daily_target",
      "value": 0.2,
      "source_cell": "使用说明!B13",
      "status": "used"
    },
    {
      "key": "safety_days",
      "value": 14,
      "source_cell": "使用说明!B14",
      "status": "used"
    },
    {
      "key": "urgent_days",
      "value": 7,
      "source_cell": "使用说明!B15",
      "status": "used"
    },
    {
      "key": "lead_time_days",
      "value": 7,
      "source_cell": "使用说明!B16",
      "status": "used"
    },
    {
      "key": "daily_average_days_note",
      "value": 7,
      "source_cell": "使用说明!B17",
      "status": "descriptive_not_authoritative"
    },
    {
      "key": "slow_sale_age_days_note",
      "value": 30,
      "source_cell": "使用说明!B18",
      "status": "not_enforced_by_core_tag_rule"
    },
    {
      "key": "default_cost_shipping_usd",
      "value": 0.5,
      "source_cell": "使用说明!B19",
      "status": "used"
    },
    {
      "key": "legacy_fee_fraction",
      "value": 0.15,
      "source_cell": "数据源(双店)!CH4",
      "status": "hardcoded_historical_assumption"
    },
    {
      "key": "legacy_usd_to_cny",
      "value": 7,
      "source_cell": "数据源(双店)!CH4",
      "status": "hardcoded_historical_assumption"
    },
    {
      "key": "legacy_storage_usd_per_cuft",
      "value": 0.4,
      "source_cell": "数据源(双店)!CW4",
      "status": "unit_and_current_tariff_unverified"
    }
  ],
  "ordered_style_rules": [
    {
      "priority": 1,
      "condition": "sku is empty",
      "label": "blank"
    },
    {
      "priority": 2,
      "condition": "sku contains JIT, case-insensitive",
      "label": "JIT"
    },
    {
      "priority": 3,
      "condition": "estimated_unit_profit < 0 OR price = 0 OR price blank",
      "label": "重建下架"
    },
    {
      "priority": 4,
      "condition": "lifetime_units < 10 AND age_days > 40",
      "label": "清仓下架"
    },
    {
      "priority": 5,
      "condition": "lifetime_units < 2 AND age_days < 10",
      "label": "促销"
    },
    {
      "priority": 6,
      "condition": "rounded_daily_units_7d = 0 AND lifetime_units > 1",
      "label": "促销"
    },
    {
      "priority": 7,
      "condition": "previous_month_daily_units > 15",
      "label": "TOP热销款"
    },
    {
      "priority": 8,
      "condition": "previous_month_daily_units > 7",
      "label": "中部稳定款"
    },
    {
      "priority": 9,
      "condition": "lifetime_units > 3 AND age_days < 5",
      "label": "潜力款"
    },
    {
      "priority": 10,
      "condition": "age_days > 0 AND rounded_daily_units_7d > 0",
      "label": "常规补货"
    },
    {
      "priority": 11,
      "condition": "otherwise",
      "label": "观察"
    }
  ]
} as const
