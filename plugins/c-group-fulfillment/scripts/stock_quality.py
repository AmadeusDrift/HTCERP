"""Check factory order layout and the canonical name snapshot before release."""

from collections import Counter

from openpyxl import load_workbook

from product_names import lookup_name, sku_key


def verify_gaolu_sheet(path, matched, procurement=None):
    names = {sku_key(sku): name for sku, name in matched.items()}
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = book["订单明细"]
        rows = list(sheet.iter_rows(min_row=5, max_col=9, values_only=True))
        detail = [(num, row) for num, row in enumerate(rows, 5) if row[6] and row[7] and row[8]]
        header = next((num for num, row in enumerate(rows, 5)
                       if row[1:3] == ("产品名称", "总数量/片")), None)
        total = next((num for num, row in enumerate(rows, 5) if row[1] == "合计总数量"), None)
        if not detail or header != detail[-1][0] + 1 or total is None or total <= header:
            raise ValueError(f"{path.name}：汇总必须紧接最后一行明细")
        if [num for num, _ in detail] != list(range(5, header)):
            raise ValueError(f"{path.name}：明细中存在空行")
        expected = Counter()
        by_sku = Counter()
        for number, row in detail:
            name = lookup_name(names, row[6])
            if not name or row[1] != name:
                raise ValueError(f"{path.name} 第 {number} 行品名与商品主表不符：{row[6]}")
            expected[name] += row[8]
            by_sku[row[6]] += row[8]
        if procurement is not None and by_sku != procurement:
            raise ValueError(f"{path.name}：备货数量与 ERP 采购数量不一致")
        summary = rows[header - 4:total - 5]
        actual = {row[1]: row[2] for row in summary}
        if len(actual) != len(summary) or actual != expected or rows[total - 5][2] != sum(expected.values()):
            raise ValueError(f"{path.name}：汇总品名或采购件数与明细不一致")
        return {"file": path.name, "detail_rows": len(detail), "summary_row": header, "pieces": sum(expected.values())}
    finally:
        book.close()
