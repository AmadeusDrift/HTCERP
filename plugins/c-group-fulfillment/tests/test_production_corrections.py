import sys
from pathlib import Path
from types import SimpleNamespace
from tempfile import TemporaryDirectory
from unittest import TestCase
import csv

from PIL import Image
from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fulfillment as f
import heat_layout
import workbooks


class ProductionCorrections(TestCase):
    def test_default_shishi_workbook_charges_the_seven_supplier_rates(self):
        sizes = ["2030", "3030", "3045", "3040", "3090", "2020", "1624"]
        orders = [SimpleNamespace(sku=f"HUC.PROOF-{size}-JIT-1624", fnsku="FN" + size,
                                  units=1, price=999, quantity_column="J", product_image=None, work_image=None)
                  for size in sizes]
        with TemporaryDirectory() as directory:
            destination = Path(directory) / "交厂表.xlsx"
            template = f.get_template([], {}, "石狮工厂")
            workbooks.factory_order(template, destination, "石狮工厂", "2026-12-03", orders)
            book = load_workbook(destination, read_only=True, data_only=True)
            try:
                sheet = book["画芯订单"]
                self.assertEqual((40.2, 7), (sheet["C3"].value, sheet["E3"].value))
                self.assertEqual([2.8, 3.2, 3.8, 8.8, 5.5, 7.8, 8.3], [sheet[c+"4"].value for c in "EFGHIJK"])
                self.assertEqual([1] * 7, [sheet[c+str(i)].value for i, c in enumerate("EFGHIJK", 10)])
            finally:
                book.close()
        with self.assertRaisesRegex(ValueError, "无法确定"):
            workbooks.shishi_template_lane(SimpleNamespace(sku="HUC.UNKNOWN-JIT-1624", quantity_column="J"))

    def test_heat_single_png_has_300_ppi(self):
        with TemporaryDirectory() as folder:
            source, target = (Path(folder) / name for name in ("input.png", "output.png"))
            image = Image.new("RGBA", (1000, 1000))
            image.paste((250, 20, 40, 255), (40, 200, 960, 800))
            image.save(source)
            f.ensure_heat_density(source, target)
            with Image.open(target) as saved:
                self.assertEqual(image.tobytes(), saved.tobytes())
                self.assertAlmostEqual(300, saved.info["dpi"][0], places=1)

    def test_heat_check_rejects_a_centered_motif(self):
        with TemporaryDirectory() as folder:
            file = Path(folder) / "board.png"
            image = Image.new("RGBA", (20, 20))
            image.paste((255, 0, 0, 255), (3, 4, 17, 14))
            image.save(file, dpi=(300, 300))
            piece = {"id": "001", "name": "test.png", "x": 0, "y": 0, "width": 20, "height": 20}
            placed = {**piece, "bounds": [3, 4, 17, 14]}
            with self.assertRaisesRegex(ValueError, "顶边"):
                heat_layout.check_heat_board(file, {"width": 20, "height": 20, "pieces": [piece]},
                                            [placed], None, 1, top_aligned=True)

    def test_shishi_original_lanes_and_three_independent_picks(self):
        with TemporaryDirectory() as folder:
            base = Path(folder)
            template = base / "template.xlsx"
            result = base / "output.xlsx"
            book = Workbook()
            sheet = book.active
            sheet.title = "画芯订单"
            for col, spec, price in (("F", "画芯3030cm", 3.2), ("J", "内绷框2020cm", 7.8), ("K", "内绷框1624cm", 8.3)):
                sheet[col + "4"], sheet[col + "7"], sheet[col + "8"] = price, 1, spec
            book.save(template)
            pictures = []
            for index, color in enumerate(("red", "green", "blue")):
                target = base / f"{index}.png"
                Image.new("RGB", (20, 20), color).save(target)
                pictures.append(target)
            orders = [
                SimpleNamespace(sku="HUC.SLFBHHX-3030-JIT-00001", fnsku="X3030", units=2, price=None,
                                quantity_column="I", panel_art=tuple(pictures), work_image=pictures[0],
                                product_image=None),
                SimpleNamespace(sku="HUC.SLNKFBH-1624-JIT-00001-B", fnsku="X1624", units=1, price=None,
                                quantity_column="J", work_image=pictures[0], product_image=None),
            ]
            self.assertEqual(orders, workbooks.factory_order(template, result, "石狮工厂", "2026-12-02", orders))
            wb = load_workbook(result, read_only=True, data_only=True)
            try:
                sheet = wb["画芯订单"]
                self.assertEqual([f"{orders[0].sku}-{i}" for i in (1, 2, 3)] + [orders[1].sku],
                                 [sheet[f"C{i}"].value for i in range(10, 14)])
                self.assertEqual([2, 2, 2, 1], [sheet[cell].value for cell in ("F10", "F11", "F12", "K13")])
                self.assertAlmostEqual(27.5, sheet["C3"].value)
                self.assertEqual(7, sheet["E3"].value)
            finally:
                wb.close()
            map_file = base / "map.csv"
            f.write_label_map(result, "石狮工厂", map_file, orders)
            with map_file.open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(["2", "0", "0", "1"], [row["应贴标签件数"] for row in rows])

    def test_shishi_archive_uses_the_existing_basename(self):
        self.assertEqual("261202U2店铺 C组 石狮工厂 JIT 备货单", f.shishi_delivery_stem("2026-12-02"))

    def test_final_heat_single_matches_physical_sample(self):
        with TemporaryDirectory() as folder:
            base = Path(folder)
            source = base / "source.png"
            target = base / "output.png"
            image = Image.new("RGBA", (50, 50))
            image.paste((250, 20, 40, 255), (5, 10, 45, 30))
            image.save(source)
            heat_layout.save_print_single(source, target, 3307, 3307)
            with Image.open(target) as saved:
                self.assertEqual((3307, 3307), saved.size)
                self.assertAlmostEqual(300, saved.info["dpi"][0], places=1)
                left, top, right, bottom = saved.getchannel("A").getbbox()
                self.assertLessEqual(abs(left + right - 3307), 1)
                self.assertLessEqual(abs(top + bottom - 3307), 1)
                self.assertEqual(3303, right - left)

    def test_heat_delivery_follows_the_reference_folder_and_zip_names(self):
        from zipfile import ZipFile

        with TemporaryDirectory() as folder:
            base = Path(folder)
            art = base / "交付" / "烫画" / "第一批" / "烫画单张"
            art.mkdir(parents=True)
            image = Image.new("RGBA", (25, 25))
            image.paste((255, 0, 0, 255), (2, 3, 23, 21))
            filename = "HUC.TX-BLACK-JIT-12345-L.png"
            image.save(art / filename)
            piece = {"width": 3307, "height": 3307, "name": filename}
            state = {"jobs": [{"heatTopAligned": True, "batch": 1, "heatPlan": [{"pieces": [piece]}]}]}
            target = base / "正式烫画"
            f.prepare_heat_print_delivery(base, state, target)
            stem = "T恤烫画28cm 28cm"
            self.assertTrue((target / stem / filename).is_file())
            self.assertTrue((target / "打印说明_300dpi.txt").is_file())
            with ZipFile(target / f"{stem}_300dpi.zip") as archive:
                self.assertEqual([f"{stem}_300dpi/{filename}"], archive.namelist())
                self.assertIsNone(archive.testzip())

    def test_cloud_folder_uses_the_order_date_and_export_identity(self):
        import json

        with TemporaryDirectory() as folder:
            base = Path(folder)
            run = base / "run"
            (run / "_local").mkdir(parents=True)
            state = {"date": "2026-12-03", "preparationDate": "2026-12-02",
                     "shippingManifest": {"createdAt": "2026-12-02T08:12:18.844Z", "exportId": "962642ca-1234"}}
            (run / "_local" / "run.json").write_text(json.dumps(state), encoding="utf-8")
            expected = "2026-12-03-发货-161218-962642ca-C组备货"
            share = base / "00订单交接"
            self.assertEqual(share / expected, f.published_folder(run, share))
            self.assertEqual(share / (expected + "-修正版"), f.published_folder(run, share, revised=True))
