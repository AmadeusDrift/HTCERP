from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase

from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import workbooks
from mcp_server import request_result
from product_names import apply_product_names, read_product_names


class GaoLuWorkbook(TestCase):
    def test_catalogue_prefers_the_most_specific_colour_and_reports_unknown_skus(self):
        with TemporaryDirectory() as folder:
            file = Path(folder) / "master.xlsx"
            book = Workbook()
            book.active.append(("商品代码", "商品名称"))
            book.active.append(("HUC.FXJP", "方形军牌"))
            book.active.append(("HUC.FXJP-JIT-RG", "方形军牌（玫瑰金）"))
            book.save(file)
            rows = [
                SimpleNamespace(factory="高璐工厂", sku="HUCFXJP-JIT-RG-001", product_name="English title"),
                SimpleNamespace(factory="高璐工厂", sku="UNKNOWN", product_name="Unmapped"),
            ]
            report = apply_product_names(rows, read_product_names(file))
            self.assertEqual(rows[0].product_name, "方形军牌（玫瑰金）")
            self.assertEqual(report["unresolved"], ["UNKNOWN"])

    def test_mcp_exposes_the_workflow_as_separate_calls(self):
        tools = request_result("tools/list", {})["tools"]
        self.assertEqual(len(tools), 7)
        self.assertEqual({tool["name"] for tool in tools if tool["annotations"]["readOnlyHint"]},
                         {"inspect_orders", "check_names", "search_prints"})
        self.assertTrue(request_result("tools/call", {"name": "check_names", "arguments": {
            "package": "relative.zip", "catalogue": "master.xlsx",
        }})["isError"])

    def test_compacts_template_and_uses_one_product_name(self):
        source = BytesIO()
        book = Workbook()
        sheet = book.active
        sheet.title = "订单明细"
        sheet["A1"], sheet["I3"], sheet["A4"] = "旧表", 0, "序号"
        sheet["G14"] = "reserved"
        for row in range(5, 15):
            sheet.row_dimensions[row].height = 136
        sheet["B15"], sheet["C15"] = "产品名称", "总数量/片"
        sheet["B16"], sheet["D16"] = "伪框画", "HUCWKH"
        sheet["B17"] = "合计总数量"
        sheet.row_dimensions[18].height = 18
        book.save(source)
        line = SimpleNamespace(sku="HUC.WKH-JIT-001", fnsku="X01", units=1, factory="高璐工厂",
            process="UV", eight=True, product_name="伪画框", canonical_name="2020伪框画",
            spec=None, material=None, price=3, packaging=None, accessories=None, note=None,
            work_image=None, product_image=None, transfer_id="order")
        target = BytesIO()
        source.seek(0)
        workbooks.factory_order(source, target, "高璐工厂", "2026-12-02", [line])
        sheet = load_workbook(target, data_only=True).active
        self.assertEqual([sheet[f"B{num}"].value for num in range(5, 9)],
                         ["2020伪框画", "产品名称", "2020伪框画", "合计总数量"])
        self.assertEqual(sheet.max_row, 8)
