import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from io import BytesIO
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch
import unittest
from zipfile import ZipFile

import pymupdf as fitz
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment
from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fulfillment
import print_library
import workbooks


class FulfillmentTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / "印花库").mkdir()
        self.art = self.root / "approved"
        self.art.mkdir()
        for sku in ("C-001", "C-002", "C-003"):
            image = Image.new("RGBA", (230, 120), (127, 20, 30, 255))
            image.putpixel((0, 0), (0, 0, 0, 0))
            image.save(self.art / f"{sku}.png")
        self.worker = self.root / "worker.jsx"
        self.worker.write_text("#target photoshop\n", encoding="utf-8")

    def test_source_main_image_can_produce_transparent_art_without_an_extra_input(self):
        source = self.root / 'main.jpg'
        result = self.root / 'art.png'
        image = Image.new('RGB', (200, 200), 'white')
        drawer = ImageDraw.Draw(image)
        drawer.rectangle((40, 40, 160, 160), fill='red')
        drawer.rectangle((75, 75, 125, 125), fill='white')
        image.save(source, quality=95)
        fulfillment.print_art(source, result, extract=True)
        with Image.open(result) as artwork:
            self.assertEqual(artwork.size, (1000, 1000))
            self.assertEqual(artwork.getpixel((0, 0))[3], 0)
            self.assertEqual(artwork.getpixel((500, 500)), (255, 255, 255, 255))

    def test_rotation_straightens_the_design_on_a_transparent_canvas(self):
        source = self.root / "tilted.png"
        result = self.root / "upright.png"
        canvas = Image.new("RGBA", (1000, 1000))
        ImageDraw.Draw(canvas).rectangle((270, 380, 730, 620), fill="red")
        canvas.rotate(15).save(source)
        fulfillment.print_art(source, result, rotation=-15)
        with Image.open(result) as image:
            self.assertEqual(image.size, (1000, 1000))
            alpha = image.getchannel("A").point(lambda value: 255 if value >= 128 else 0)
            left, top, right, bottom = alpha.getbbox()
            self.assertAlmostEqual((right - left) / (bottom - top), 461 / 241, delta=0.06)
            self.assertEqual(image.getpixel((0, 0))[3], 0)

    def test_canvas_output_rejects_narrow_panels_and_uses_physical_ratios(self):
        source = self.root / "panel.png"
        target = self.root / "standard.png"
        Image.new("RGB", (685, 998), "red").save(source)
        with self.assertRaisesRegex(ValueError, "比例"):
            fulfillment.print_art(source, target, canvas_size=(3, 4))
        for sample, ratio in [((1200, 1600), (3, 4)), ((1000, 1500), (2, 3))]:
            Image.new("RGB", sample, "red").save(source)
            fulfillment.print_art(source, target, canvas_size=ratio)
            with Image.open(target) as art:
                self.assertEqual(art.size, sample)
                self.assertEqual(art.getchannel("A").getextrema(), (255, 255))

    def test_pending_restoration_bypasses_library_until_verified_art_is_supplied(self):
        package = self.package(1, [("transfer-1", "C-001", "X01", 1, "高璐工厂", "水晶标", "", False)])
        for name, approved in (("pending", []), ("ready", [self.art])):
            run = self.root / name
            with patch.object(fulfillment.PrintLibrary, "locate", return_value=True) as locate:
                self.stage(package, run, artwork=approved, needs_restoration=["C-001"])
                locate.assert_not_called()
            state = fulfillment.read_json(run / "_local" / "run.json")
            self.assertEqual(len(state["units"]), int(bool(approved)))
            if not approved:
                self.assertFalse((run / "交付" / "待核对").exists())
                gaps = run / "_local" / "素材缺项.csv"
                self.assertIn("缺少 imagegen PNG", gaps.read_text(encoding="utf-8-sig"))

    def test_3040_triptych_releases_only_three_individually_validated_prints(self):
        library = Path(self.enterContext(tempfile.TemporaryDirectory(dir=Path.cwd())))
        sku = "HUC.SLFBHHX-3040-JIT-TEST"
        package = self.package(1, [("transfer-1", sku, "X01", 1, "高璐工厂", "帆布画", "", True)])
        for panel in (1, 2, 3):
            size = (685, 998) if panel == 3 else (1200, 1600)
            Image.new("RGB", size, "red").save(self.art / f"{sku}-{panel}.png")
        held = self.root / "held"
        self.stage(package, held)
        delivery = held / "交付"
        self.assertFalse(list((delivery / "8点半").rglob("*.png")))
        self.assertFalse(list((delivery / "8点半").rglob("*.xlsx")))
        self.assertFalse((delivery / "待核对").exists())
        self.assertIn("当日汇总,帆布画,3,0,3", (held / "_local" / "印花数量.csv").read_text(encoding="utf-8-sig"))
        Image.new("RGB", (1200, 1600), "blue").save(self.art / f"{sku}-3.png")
        release = self.root / "released"
        self.stage(package, release, library=library)
        directory = release / "交付" / "8点半" / "当日汇总"
        printed = sorted((directory / "八点半印花").glob("*.png"))
        panel_names = [f"{sku}-{position}" for position in (1, 2, 3)]
        self.assertEqual(panel_names, [path.stem for path in printed])
        self.assertIn("当日汇总,帆布画,3,3,0", (release / "_local" / "印花数量.csv").read_text(encoding="utf-8-sig"))
        for path in printed:
            with Image.open(path) as art:
                self.assertEqual(3 * art.height, 4 * art.width)
        workbook = load_workbook(next(directory.glob("*.xlsx")))
        self.assertEqual(panel_names, [workbook.active[f"C{row}"].value for row in (2, 3, 4)])
        workbook.close()
        factory = release / "交付" / "高璐工厂" / "当日汇总"
        with fitz.open(next(factory.glob("*.pdf"))) as document:
            self.assertEqual(["X01"], [page.get_text().strip() for page in document])
        fulfillment.finalize(release)
        self.assertEqual(3, fulfillment.seed_run(release, library, False))
        cached = self.root / "cached-panels"
        self.stage(package, cached, artwork=[], library=library)
        state = fulfillment.read_json(cached / "_local" / "run.json")
        self.assertEqual(["library"] * 3, [item["origin"] for item in state["units"][0]["prints"]])

    def test_gaolu_procurement_quantity_keeps_one_label_per_ordered_set(self):
        sku = "HUCYXYKL-JIT-00114"
        package = self.package(1, [("transfer", sku, "X01", 1, "高璐工厂", "UV", "", False)])
        manifest = package / "拣货明细.xlsx"
        book = load_workbook(manifest)
        sheet = book.active
        sheet["Q1"], sheet["Q2"] = "采购数量", 2
        sheet["J2"], sheet["K2"], sheet["L2"] = "测试规格", "测试材质", None
        book.save(manifest)
        book.close()
        _, _, lines = fulfillment.read_work_package(package)
        template = package / "高璐工厂" / "备货单.xlsx"
        target = self.root / "备货.xlsx"
        blank_images = []
        labels = workbooks.factory_order(template, target, "高璐工厂", "2026-11-27", lines, blank_images=blank_images)
        result = load_workbook(target, read_only=True, data_only=True)
        try:
            detail = result["订单明细"]
            self.assertEqual(("测试规格", "测试材质", 2), (detail["C5"].value, detail["D5"].value, detail["I5"].value))
            self.assertEqual(1, result["原始订单"]["E2"].value)
        finally:
            result.close()
        self.assertEqual([1], [line.units for line in labels])
        self.assertEqual(["X01"], fulfillment.verify_factory_images(target, "高璐工厂", blank_images))

    def package(self, number, records, flex_date="2026-11-27"):
        package = self.root / f"erp{number}"
        package.mkdir()
        manifest = {"schemaVersion": 1, "date": flex_date, "batches": [{"number": number, "rows": []}]}
        workbook = Workbook()
        workbook.active.title = "拣货明细"
        workbook.active.append(fulfillment.HEADERS)
        for transfer, sku, code, units, factory, process, review, eight in records:
            directory = package / factory
            (directory / "标签").mkdir(parents=True, exist_ok=True)
            with fitz.open() as pdf:
                for _ in range(units):
                    pdf.new_page().insert_text((30, 40), code)
                pdf.save(directory / "标签" / f"{code}.pdf")
            (directory / "产品主图").mkdir(exist_ok=True)
            (directory / "产品主图" / f"{sku}.png").write_bytes((self.art / "C-001.png").read_bytes())
            manifest["batches"][0]["rows"].append(dict(transferId=transfer, sku=sku, fnsku=code, units=units))
            workbook.active.append([number, transfer, sku, code, units, factory, process, review or None, "陶瓷", None, None, 3, None, None, None, eight])
        (package / "批次说明.json").write_text(json.dumps(manifest), encoding="utf-8")
        workbook.save(package / "拣货明细.xlsx")
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = "订单明细"
        sheet["A1"] = "旧数据"
        sheet["A2"] = "包装说明"
        sheet["H3"] = "数量总计"
        sheet["A4"], sheet["E4"], sheet["F4"], sheet["G4"], sheet["H4"], sheet["I4"] = "序号", "主图效果", "图片", "货号/亚马逊sku", "产品条形码/FNSKU", "采购数量"
        sheet["A5"] = 1
        sheet["C16"] = '=SUMIFS($I$5:$I$14,$B$5:$B$14,"陶瓷")'
        sheet["J16"] = "保留说明"
        sheet.merge_cells("J16:M32")
        workbook.create_sheet("亚马逊操作流程")["A1"] = "保留"
        workbook.create_sheet("原始订单").append(["Product title", "SKU", "FNSKU", "Transfer Id", "Units"])
        (package / "高璐工厂").mkdir(exist_ok=True)
        workbook.save(package / "高璐工厂" / "备货单.xlsx")
        if (package / "王总工厂").is_dir():
            workbook.save(package / "王总工厂" / "备货单.xlsx")
        eight = package / "8点半"
        eight.mkdir()
        workbook = Workbook()
        workbook.active.title = "订单"
        workbook.active["A1"], workbook.active["C1"], workbook.active["D1"] = "店铺订单号", "SKU", "数量"
        workbook.active["A2"], workbook.active["I2"] = "旧订单号", "固定收货组"
        workbook.create_sheet("填写说明")["A1"] = "保留说明"
        workbook.save(eight / "八点半.xlsx")
        return package

    def stage(self, package, run, previous=None, factory_overrides=None, artwork=None, library=None,
              needs_restoration=(), preparation_date="2026-11-27", separate_dispatch=None, separate_sku=()):
        return fulfillment.stage(argparse.Namespace(
            package=[package], run=run, previous_run=previous, artwork=[self.art] if artwork is None else artwork,
            needs_restoration=needs_restoration,
            preparation_date=preparation_date,
            separate_dispatch=separate_dispatch,
            separate_sku=separate_sku,
            worker=self.worker, factory_overrides=factory_overrides, template=[],
            library_root=library or self.root / "印花库",
        ))

    def layout_receipt(self, run, batch, transparent=True):
        layout = run / "_local" / "排版" / batch
        result = layout / "成品" / "排版_01_1张_300ppi.png"
        image = Image.new("RGBA" if transparent else "RGB", (6732, 3307))
        image.putpixel((100, 100), (255, 0, 0, 255) if transparent else (255, 0, 0))
        image.save(result, dpi=(300, 300))
        fulfillment.write_json(layout / "result.json", {"success": True, "completed": [0]})
        return result

    def test_separate_dispatch_keeps_exact_orders_and_carries_forward_to_supplement(self):
        first = self.package(1, [
            ("separate-1", "C-001", "X01", 2, "王总工厂", "水晶标", "", False),
            ("normal-1", "C-002", "X02", 1, "王总工厂", "水晶标", "", False),
        ])
        second = self.package(2, [("normal-2", "C-003", "X03", 1, "王总工厂", "水晶标", "", False)])
        config = self.root / "dispatch.json"
        fulfillment.write_json(config, [{"folder": "第四批单独发", "skus": ["C-001"]}])
        first_run, final_run = self.root / "run-first", self.root / "run-final"
        self.stage(first, first_run, separate_dispatch=config)
        self.stage(second, final_run, first_run)
        delivery = final_run / "交付" / "王总工厂"
        for folder, expected_ids, expected_fns in (
            ("第四批单独发", ["separate-1"], ["X01", "X01"]),
            ("第一批", ["normal-1"], ["X02"]),
            ("第二批", ["normal-2"], ["X03"]),
            ("当日汇总", ["normal-1", "normal-2"], ["X02", "X03"]),
        ):
            target = delivery / folder
            self.assertEqual(expected_ids, next(target.glob("*.txt")).read_text(encoding="utf-8").splitlines())
            with fitz.open(next(target.glob("*.pdf"))) as pdf:
                self.assertEqual(expected_fns, [page.get_text().strip() for page in pdf])
            workbook = load_workbook(next(target.glob("*.xlsx")))
            self.assertEqual(expected_ids, [r[3] for r in list(workbook["原始订单"].values)[1:] if r[3]])
            workbook.close()
        self.assertEqual(["C-001-2.png", "C-001.png"],
                         sorted(file.name for file in (delivery / "第四批单独发" / "水晶标印花").glob("*.png")))
        self.assertFalse((delivery / "当日汇总" / "水晶标印花" / "C-001.png").exists())
        with ZipFile(fulfillment.finalize(final_run)) as archive:
            self.assertTrue(any(name.startswith("王总工厂/第四批单独发/") and name.endswith(".txt")
                                for name in archive.namelist()))

    def test_separate_dispatch_rejects_cross_factory_and_duplicate_ids(self):
        lines = [
            SimpleNamespace(transfer_id="shared", sku="C-001", factory="高璐工厂"),
            SimpleNamespace(transfer_id="shared", sku="C-001", factory="王总工厂"),
            SimpleNamespace(transfer_id="own", sku="C-002", factory="高璐工厂"),
        ]
        with self.assertRaisesRegex(ValueError, "跨厂"):
            fulfillment.dispatch_folders(lines, [
                {"factory": "高璐工厂", "folder": "单独发A", "transferIds": ["shared"]},
            ])
        with self.assertRaisesRegex(ValueError, "只能进入一个"):
            fulfillment.dispatch_folders(lines, [
                {"factory": "高璐工厂", "folder": "单独发A", "transferIds": ["own"]},
                {"factory": "高璐工厂", "folder": "单独发B", "transferIds": ["own"]},
            ])

    def test_separate_dispatch_can_resolve_sku_only_and_flags_unspecified_siblings(self):
        lines = [
            SimpleNamespace(transfer_id="one", sku="C-001", factory="高璐工厂"),
            SimpleNamespace(transfer_id="two", sku="C-001", factory="王总工厂"),
        ]
        self.assertEqual({"one": "单独发货", "two": "单独发货"},
                         fulfillment.dispatch_folders(lines, [{"skus": ["C-001"]}]))
        lines.append(SimpleNamespace(transfer_id="two", sku="C-002", factory="王总工厂"))
        with self.assertRaisesRegex(ValueError, "two.*C-002"):
            fulfillment.dispatch_folders(lines, [{"skus": ["C-001"]}])

    def test_flex_date_names_archive_while_hong_kong_date_names_workbooks(self):
        flex_date = "2026-11-30"
        one = self.package(1, [("transfer-1", "C-001", "X01", 1, "高璐工厂", "UV", "", True)], flex_date)
        two = self.package(2, [("transfer-2", "C-002", "X02", 1, "王总工厂", "水晶标", "", False)], flex_date)
        first, second = self.root / "first", self.root / "second"
        with patch.object(fulfillment, "datetime") as clock:
            clock.now.side_effect = lambda tz: datetime(2026, 11, 27, 16, 15, tzinfo=timezone.utc).astimezone(tz)
            self.stage(one, first, preparation_date=None)
            clock.now.side_effect = lambda tz: datetime(2026, 11, 29, 1, tzinfo=timezone.utc).astimezone(tz)
            self.stage(two, second, first, preparation_date=None)
        state = fulfillment.read_json(second / "_local" / "run.json")
        self.assertEqual(flex_date, state["date"])
        self.assertEqual("2026-11-28", state["preparationDate"])
        archive = fulfillment.finalize(second)
        self.assertEqual("261130C组备货.zip", archive.name)
        for factory, batch in (("高璐工厂", "第一批"), ("王总工厂", "第二批")):
            for group in (batch, "当日汇总"):
                directory = second / "交付" / factory / group
                workbook = load_workbook(directory / f"261128{factory} JIT 备货单.xlsx")
                self.assertIn("2026-11-28", workbook.active["A1"].value)
                workbook.close()
                self.assertTrue((directory / f"261130{factory}条码标.pdf").is_file())
        directory = second / "交付" / "8点半" / "当日汇总"
        workbook = load_workbook(directory / "261128八点半.xlsx")
        self.assertEqual("20261128HUC", workbook.active["A2"].value)
        workbook.close()

    def test_order_date_supplement_produces_flat_package_with_unique_export_identity(self):
        package = self.package(1, [("transfer-1", "C-001", "X01", 1, "高璐工厂", "UV", "", True)],
                               "2026-11-28")
        manifest_path = package / "批次说明.json"
        manifest = fulfillment.read_json(manifest_path)
        manifest["dispatch"] = {
            "mode": "flat", "exportId": "524d932a-0c37-467c-a539-65298d457fdd",
            "preparedDate": "2026-11-29", "createdAt": "2026-11-28T16:30:00.000Z", "supplement": True,
        }
        fulfillment.write_json(manifest_path, manifest)
        run = self.root / "shipment"
        self.stage(package, run, preparation_date="2026-11-29")
        archive = fulfillment.finalize(run)
        self.assertEqual("2026-11-28-2026-11-29补发-003000-524d932a-C组备货.zip", archive.name)
        with ZipFile(archive) as shipment:
            self.assertIn("高璐工厂/261129高璐工厂 JIT 备货单.xlsx", shipment.namelist())
            self.assertIn("8点半/261129八点半.xlsx", shipment.namelist())
            self.assertIn("8点半/八点半印花/C-001.png", shipment.namelist())
            self.assertFalse(any("/第一批/" in path or "/当日汇总/" in path for path in shipment.namelist()))
            self.assertEqual("2026-11-28", json.loads(shipment.read("发货说明.json"))["orderDate"])
        manifest["date"] = "2026-11-30"
        manifest["dispatch"].update(factoryOrderDate="2026-11-29", supplement=False)
        fulfillment.write_json(manifest_path, manifest)
        weekend = self.root / "weekend"
        self.stage(package, weekend, preparation_date=None)
        with ZipFile(fulfillment.finalize(weekend)) as shipment:
            self.assertIn("2026-11-30-工厂下单2026-11-29-", Path(shipment.filename).name)
            self.assertNotIn("印花核对.csv", shipment.namelist())
            self.assertEqual("2026-11-29", json.loads(shipment.read("发货说明.json"))["factoryOrderDate"])
        manifest["dispatch"]["factoryOrderDate"] = "2026-11-28"
        fulfillment.write_json(manifest_path, manifest)
        with self.assertRaisesRegex(ValueError, "工厂下单日"):
            self.stage(package, self.root / "mismatched-factory-date")

    def test_dispatch_uses_hong_kong_run_date_and_only_overrides_it_when_requested(self):
        package = self.package(1, [("first", "C-001", "X01", 1, "高璐工厂", "UV", "", True)],
                               "2026-12-01")
        manifest_path = package / "批次说明.json"
        manifest = fulfillment.read_json(manifest_path)
        identity = {
            "mode": "flat", "exportId": "524d932a-0c37-467c-a539-65298d457fdd",
            "createdAt": "2026-11-28T02:00:00Z",
        }
        new_format = {"dateSource": "flex", "exportDate": "2026-11-28"}
        for name, dates, requested, expected in (
            ("existing", {"preparedDate": "2026-11-28"}, None, "2026-11-30"),
            ("new", new_format, None, "2026-11-30"),
            ("override", new_format, "2026-11-29", "2026-11-29"),
        ):
            with self.subTest(format=name):
                manifest["dispatch"] = {**identity, **dates}
                fulfillment.write_json(manifest_path, manifest)
                run = self.root / name
                with patch.object(fulfillment, "datetime", wraps=datetime) as clock:
                    clock.now.side_effect = lambda tz: datetime(2026, 11, 29, 16, 30, tzinfo=timezone.utc).astimezone(tz)
                    self.stage(package, run, preparation_date=requested)
                with ZipFile(fulfillment.finalize(run)) as shipment:
                    short_date = expected[2:].replace("-", "")
                    self.assertIn(f"高璐工厂/{short_date}高璐工厂 JIT 备货单.xlsx", shipment.namelist())
                    self.assertIn(f"8点半/{short_date}八点半.xlsx", shipment.namelist())
                    note = json.loads(shipment.read("发货说明.json"))
                    self.assertEqual(("2026-12-01", "2026-11-28", expected, expected, False),
                                     (note["orderDate"], note["exportDate"], note["preparedDate"],
                                      note["factoryOrderDate"], note["supplement"]))

    def test_heat_transfer_uses_only_png_and_reuses_a_previous_layout(self):
        first_package = self.package(1, [("transfer-1", "C-001", "X01", 1, "高璐工厂", "烫画", "", False)])
        second_package = self.package(2, [("transfer-2", "C-002", "X02", 1, "高璐工厂", "烫画", "", False)])
        first, second = self.root / "first", self.root / "second"
        self.stage(first_package, first)
        job = first / "_local" / "排版" / "第一批" / "job.jsx"
        self.assertIn('"savePsd": false', job.read_text(encoding="ascii"))
        print_png = self.layout_receipt(first, "第一批")
        print_png.with_suffix(".psd").write_bytes(b"old layout")

        self.stage(second_package, second, first)
        reused = second / "_local" / "排版" / "第一批" / "成品" / print_png.name
        self.assertEqual(print_png.read_bytes(), reused.read_bytes())
        self.assertFalse(reused.with_suffix(".psd").exists())
        self.layout_receipt(second, "第二批")
        stale = second / "交付" / "烫画" / "第一批" / "烫画排版" / "旧文件.psd"
        stale.parent.mkdir(parents=True, exist_ok=True)
        stale.write_bytes(b"old delivery")
        with ZipFile(fulfillment.finalize(second)) as archive:
            layouts = [name for name in archive.namelist() if "/当日汇总/烫画排版/" in name and not name.endswith("/")]
            self.assertEqual(2, len(layouts))
            self.assertTrue(all(name.endswith(".png") for name in layouts))
            self.assertFalse(any(name.lower().endswith(".psd") for name in archive.namelist()))

    def test_heat_transfer_rejects_an_opaque_layout(self):
        package = self.package(1, [("transfer-1", "C-001", "X01", 1, "高璐工厂", "烫画", "", False)])
        run = self.root / "opaque"
        self.stage(package, run)
        self.layout_receipt(run, "第一批", transparent=False)
        with self.assertRaisesRegex(ValueError, "透明背景"):
            fulfillment.finalize(run)

    def test_followup_preserves_first_batch_and_blocks_pending_ids(self):
        one = self.package(1, [("123:456:000001", "C-002", "X01", 2, "高璐工厂", "水晶标", "", False)])
        two = self.package(2, [
            ("123:456:000002", "C-002", "X02", 1, "高璐工厂", "水晶标", "跨工厂", False),
            ("123:456:000003", "C-003", "X03", 1, "高璐工厂", "UV", "", True),
        ])
        first, second = self.root / "run1", self.root / "run2"
        self.stage(one, first)
        state_path = first / "_local" / "run.json"
        legacy = fulfillment.read_json(state_path)
        legacy.pop("printNamingVersion", None)
        legacy["units"][0]["names"] = ["1.png", "2.png"]
        fulfillment.write_json(state_path, legacy)
        self.stage(two, second, first)
        delivery = second / "交付"
        self.assertEqual(
            ["C-002-2.png", "C-002-3.png", "C-002.png"],
            sorted(p.name for p in (delivery / "水晶标" / "当日汇总").glob("*.png")),
        )
        self.assertEqual(
            (first / legacy["units"][0]["path"]).read_bytes(),
            (delivery / "水晶标" / "第一批" / "C-002.png").read_bytes(),
        )
        with Image.open(delivery / "水晶标" / "第二批" / "C-002-3.png") as image:
            self.assertEqual(("RGBA", (1000, 1000), 0), (image.mode, image.size, image.getpixel((0, 0))[3]))
        factory = delivery / "高璐工厂" / "当日汇总"
        self.assertEqual(["123:456:000001", "123:456:000003"], next(factory.glob("*.txt")).read_text(encoding="utf-8").splitlines())
        with fitz.open(next(factory.glob("*.pdf"))) as pdf:
            self.assertEqual(["X01", "X01", "X02", "X03"], [p.get_text().strip() for p in pdf])
        with ZipFile(next(factory.glob("*.xlsx"))) as book:
            self.assertIn("xl/cellimages.xml", book.namelist())
            sheet_xml = book.read("xl/worksheets/sheet1.xml")
            self.assertIn(b'DISPIMG', sheet_xml)
            self.assertIn(b'r="E5"', sheet_xml)
            self.assertIn(b'r="F5"', sheet_xml)
        self.assertFalse((delivery / "待核对").exists())
        eight = load_workbook(next((delivery / "8点半" / "当日汇总").glob("*.xlsx")))
        self.assertEqual(["订单", "填写说明"], eight.sheetnames)
        self.assertEqual(("20261127HUC", "C-003", 1, "固定收货组"), tuple(eight.active[c].value for c in ("A2", "C2", "D2", "I2")))
        archive = fulfillment.finalize(second)
        with ZipFile(archive) as exported:
            self.assertEqual(set(fulfillment.DELIVERY), {n.split("/")[0] for n in exported.namelist()})
            self.assertFalse(any("拣货明细" in n for n in exported.namelist()))

    def test_preflight_exposes_same_source_legacy_print_for_review(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        raw = package / "高璐工厂" / "产品主图" / "C-001.png"
        library = self.root / "印花库"
        old = self.root / "old.png"
        fulfillment.print_art(self.art / "C-001.png", old)
        archived = fulfillment.seed_art(library, "水晶标", "C-001", old, source=raw)
        plan = fulfillment.preflight(package, library)
        self.assertEqual("旧版需重建", plan["印花"][0]["状态"])
        self.assertTrue(plan["印花"][0]["候选"].endswith("C-001.png"))
        self.assertTrue(archived.is_file())
        self.assertEqual(0, plan["缺主图"])

    def test_matching_complete_zip_supersedes_the_partial_input(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        complete = self.root / "工作包.zip"
        partial = self.root / "工作包-待补素材.zip"
        for target in (complete, partial):
            with ZipFile(target, "w") as archive:
                for path in package.rglob("*"):
                    relative = path.relative_to(package)
                    if path.is_file() and (target == complete or "产品主图" not in relative.parts):
                        archive.write(path, relative)
        self.assertEqual(complete, fulfillment.complete_package(partial))
        plan = fulfillment.preflight(partial, self.root / "印花库")
        self.assertEqual(complete.resolve(), Path(plan["工作包"]))
        self.assertEqual(0, plan["缺主图"])

    def test_require_ready_catches_removed_production_png(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        run = self.root / "ready"
        self.stage(package, run)
        fulfillment.require_ready(run)
        (run / "交付" / "水晶标" / "当日汇总" / "C-001.png").unlink()
        self.assertRaisesRegex(ValueError, "生产印花", fulfillment.require_ready, run)

    def test_require_ready_catches_removed_official_label(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        run = self.root / "ready"
        self.stage(package, run)
        fulfillment.require_ready(run)
        next((run / "交付/高璐工厂/当日汇总").glob("*.pdf")).unlink()
        self.assertRaisesRegex(ValueError, "官方标签", fulfillment.require_ready, run)

    def test_supplied_print_is_embedded_even_when_erp_main_is_missing(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        (package / "高璐工厂" / "产品主图" / "C-001.png").unlink()
        run = self.root / "main-missing"
        self.stage(package, run)
        self.assertFalse((run / "交付" / "待核对").exists())
        gaps = run / "_local" / "素材缺项.csv"
        self.assertIn("缺 ERP 主图", gaps.read_text(encoding="utf-8-sig"))
        self.assertEqual(1, len(fulfillment.read_json(run / "_local" / "run.json")["units"]))
        factory = run / "交付/高璐工厂/当日汇总"
        book = load_workbook(next(factory.glob("*.xlsx")))
        try:
            self.assertIsNone(book.active["E5"].value)
            self.assertIn("DISPIMG", book.active["F5"].value)
        finally:
            book.close()
        fulfillment.require_ready(run)

    def test_grouped_workbook_uses_available_images_from_same_sku_and_fnsku(self):
        package = self.package(1, [
            ("first", "C-001", "X01", 1, "高璐工厂", "水晶标", "", False),
            ("second", "C-001", "X01", 2, "高璐工厂", "水晶标", "", False),
        ])
        _, _, lines = fulfillment.read_work_package(package)
        lines[0].product_image = None
        lines[1].work_image = self.art / "C-001.png"
        target = self.root / "grouped.xlsx"
        template = package / "高璐工厂" / "备货单.xlsx"
        blank_images = []
        labels = workbooks.factory_order(template, target, "高璐工厂", "2026-11-27", lines,
                                        blank_images=blank_images)
        self.assertEqual(lines, labels)
        self.assertEqual([], blank_images)
        self.assertEqual(["X01", "X01", "X01"], fulfillment.verify_factory_images(target, "高璐工厂"))
        self.assertIsNone(lines[0].product_image)
        self.assertIsNone(lines[0].work_image)

    def test_generated_prints_ship_and_only_unassigned_factory_is_listed(self):
        package = self.package(1, [
            ("ready", "C-001", "X01", 1, "高璐工厂", "烫画", "", False),
            ("no-art", "C-002", "X02", 1, "高璐工厂", "水晶标", "", False),
            ("no-factory", "C-003", "X03", 1, "", "水晶标", "", False),
        ])
        run = self.root / "factory-only"
        (self.art / "C-002.png").unlink()
        self.stage(package, run)
        self.layout_receipt(run, "第一批")
        fulfillment.require_ready(run)
        archive = fulfillment.finalize(run)
        with ZipFile(archive) as output:
            pending = output.read("待核对/当日汇总/待核对.csv").decode("utf-8-sig")
            self.assertIn("no-factory", pending)
            self.assertNotIn("no-art", pending)
            self.assertTrue(any(path.startswith("烫画/当日汇总/烫画排版/") and path.endswith(".png")
                                for path in output.namelist()))
            self.assertNotIn("印花核对.csv", output.namelist())
        self.assertTrue((self.root / "印花库" / "烫画" / "C-001.png").is_file())

    def test_old_heat_layout_is_rebuilt_when_new_art_completes_the_batch(self):
        package = self.package(1, [
            ("first", "C-001", "X01", 1, "高璐工厂", "烫画", "", False),
            ("second", "C-002", "X02", 1, "高璐工厂", "烫画", "", False),
        ])
        incomplete_art = self.root / "incomplete-art"
        incomplete_art.mkdir()
        (incomplete_art / "C-001.png").write_bytes((self.art / "C-001.png").read_bytes())
        first, updated = self.root / "first", self.root / "updated"
        self.stage(package, first, artwork=[incomplete_art])
        self.layout_receipt(first, "第一批")
        self.stage(package, updated, first)
        job = updated / "_local" / "排版" / "第一批" / "job.jsx"
        self.assertTrue(job.is_file())
        self.assertIn("C-002.png", job.read_text(encoding="ascii"))

    def test_gaolu_footer_uses_confirmed_chinese_sku_categories(self):
        records = [
            ("id1", "HUC.FXJP-JIT-RG-00736", "F01", 2, "高璐工厂", "水晶标", "", False),
            ("id2", "HUC.FXJP-JIT-RG-00670", "F02", 1, "高璐工厂", "水晶标", "", False),
            ("id3", "HUC.FXJP-JIT-GD-02229", "F03", 1, "高璐工厂", "水晶标", "", False),
            ("id4", "HUC.NVTX-BIACK-JIT-00415-L", "F04", 1, "高璐工厂", "烫画", "", False),
        ]
        package = self.package(1, records)
        picking = load_workbook(package / "拣货明细.xlsx")
        for row, name in enumerate(["Pumpkin dog tag", "Black Dragon", "Cowboy dog tag", "Women's T-shirt"], 2):
            picking.active.cell(row, 9, name)
        picking.save(package / "拣货明细.xlsx")
        template_path = package / "高璐工厂" / "备货单.xlsx"
        template = load_workbook(template_path)
        template.active["B17"], template.active["C17"] = "产品名称", "总数量/片"
        template.active["B18"], template.active["C18"] = "合计总数量", 0
        template.save(template_path)
        run = self.root / "footer"
        self.stage(package, run)
        result = load_workbook(next((run / "交付/高璐工厂/当日汇总").glob("*.xlsx")), data_only=True)
        rows = dict((r[1], r[2]) for r in result.active.iter_rows(min_row=17, max_col=3, values_only=True) if r[1])
        self.assertEqual({"产品名称": "总数量/片", "方形军牌（玫瑰金）": 3, "方形军牌（金色）": 1,
                          "女士T恤（黑色）": 1, "合计总数量": 5}, rows)

    def test_library_reuses_only_imagegen_art_with_matching_source(self):
        package = self.package(1, [("first-id", "C-001", "F01", 2, "高璐工厂", "水晶标", "", False)])
        first = self.root / "first"
        library = self.root / "印花库"
        archived = library / "水晶标" / "C-001.png"
        raw = package / "高璐工厂" / "产品主图" / "C-001.png"
        old = self.root / "old.png"
        fulfillment.print_art(self.art / "C-001.png", old)
        fulfillment.seed_art(library, "水晶标", "C-001", old, source=raw)
        self.stage(package, self.root / "uncertified", artwork=[])
        self.assertEqual([], fulfillment.read_json(self.root / "uncertified" / "_local" / "run.json")["units"])
        self.stage(package, first)
        fulfillment.finalize(first)
        self.assertTrue(archived.is_file())
        with patch.object(fulfillment, "print_art", side_effect=AssertionError("reviewed image should be reused")):
            self.stage(package, self.root / "cached", artwork=[])
        changed = package / "高璐工厂" / "产品主图" / "C-001.png"
        changed.write_bytes((self.art / "C-002.png").read_bytes() + b"new source")
        self.stage(package, self.root / "recomputed", artwork=[])
        state = fulfillment.read_json(self.root / "recomputed" / "_local" / "run.json")
        self.assertEqual([], state["units"])
        second_library = self.root / "补传印花库"
        self.assertEqual(1, fulfillment.seed_run(first, second_library, False))
        self.assertTrue((second_library / "水晶标" / "C-001.png").is_file())

    def test_wang_crystal_rebuild_moves_previous_approved_prints_into_factory_delivery(self):
        first_package = self.package(1, [
            ("old-wang-id", "C-001", "W01", 2, "王总工厂", "水晶标", "", False),
            ("old-gao-id", "C-002", "G01", 1, "高璐工厂", "水晶标", "", False),
        ])
        second_package = self.package(2, [
            ("new-wang-id", "C-001", "W02", 1, "王总工厂", "水晶标", "", False),
            ("new-gao-id", "C-003", "G02", 1, "高璐工厂", "水晶标", "", False),
        ])
        first, second = self.root / "legacy-route", self.root / "new-route"
        send_art = fulfillment.send_art

        def send_legacy(stage, factory, batch, source, name, subdirectory=None):
            if factory == "王总工厂" and subdirectory == "水晶标印花":
                return send_art(stage, "水晶标", batch, source, name)
            return send_art(stage, factory, batch, source, name, subdirectory)

        with patch.object(fulfillment, "send_art", side_effect=send_legacy):
            self.stage(first_package, first)
        old = first / "交付" / "水晶标" / "第一批" / "C-001.png"
        self.stage(second_package, second, first)
        delivery = second / "交付"
        wang = delivery / "王总工厂"
        relocated = wang / "第一批" / "水晶标印花" / "C-001.png"
        self.assertTrue(relocated.is_file())
        self.assertEqual(old.read_bytes(), relocated.read_bytes())
        self.assertEqual(["C-001-3.png"], sorted(p.name for p in (wang / "第二批" / "水晶标印花").glob("*.png")))
        self.assertEqual(
            ["C-001-2.png", "C-001-3.png", "C-001.png"],
            sorted(p.name for p in (wang / "当日汇总" / "水晶标印花").glob("*.png")),
        )
        self.assertEqual(["C-002.png", "C-003.png"], sorted(p.name for p in (delivery / "水晶标" / "当日汇总").glob("*.png")))
        self.assertEqual(["C-002.png"], sorted(p.name for p in (delivery / "水晶标" / "第一批").glob("*.png")))
        with fitz.open(next((wang / "当日汇总").glob("*.pdf"))) as labels:
            self.assertEqual(["W01", "W01", "W02"], [page.get_text().strip() for page in labels])
        self.assertTrue(load_workbook(next((wang / "当日汇总").glob("*.xlsx"))).active["F5"].value.startswith("=_xlfn.DISPIMG"))

    def test_unavailable_library_does_not_block_local_delivery(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        invalid_root = self.root / "not-a-directory"
        invalid_root.write_text("fixture", encoding="ascii")
        run = self.root / "first"
        with patch("sys.stderr") as stderr:
            self.stage(package, run, library=invalid_root)
            self.assertTrue(fulfillment.finalize(run, approve_art=True).is_file())
        self.assertIn("印花库", str(stderr.write.call_args_list))
        self.assertIn("本地交付 ZIP 已保留", str(stderr.write.call_args_list))

    def test_historical_seed_without_source_cannot_override_or_be_reused_as_verified(self):
        package = self.package(1, [("first-id", "C-001", "F01", 1, "高璐工厂", "水晶标", "", False)])
        print_path = self.root / "approved.png"
        fulfillment.print_art(self.art / "C-001.png", print_path)
        library = self.root / "印花库"
        saved = fulfillment.seed_art(library, "水晶标", "C-001", print_path)
        self.assertTrue(saved.is_file())
        run = self.root / "historical"
        self.stage(package, run, artwork=[])
        state = fulfillment.read_json(run / "_local" / "run.json")
        self.assertEqual([], state["units"])
        fulfilled = self.root / "confirmed"
        self.stage(package, fulfilled)
        fulfillment.finalize(fulfilled)
        canonical = library / "水晶标" / "C-001.png"
        verified = canonical.read_bytes()
        fulfillment.seed_art(library, "水晶标", "C-001", print_path)
        self.assertEqual(verified, canonical.read_bytes())

    def test_parallel_seeds_keep_both_verified_source_versions(self):
        library = self.root / "印花库"
        variants = []
        for number, color in enumerate(("orange", "purple"), 1):
            raw = self.root / f"source{number}.png"
            png = self.root / f"print{number}.png"
            image = Image.new("RGBA", (1000, 1000))
            image.paste(color, (10, 10, 990, 990))
            image.save(raw)
            fulfillment.print_art(raw, png)
            variants.append((raw, png))
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(fulfillment.seed_art, library, "UV", "C-001", png, raw)
                       for raw, png in variants]
            for result in results:
                self.assertTrue(result.result().is_file())
        cache = print_library.PrintLibrary(library)
        for raw, expected in variants:
            output = expected.with_suffix(".cache.png")
            self.assertTrue(cache.locate("UV", "C-001", print_library.file_hash(raw), output))
            with Image.open(expected) as source, Image.open(output) as restored:
                self.assertEqual(source.tobytes(), restored.tobytes())
        self.assertFalse(list(library.rglob("*.tmp")))

    def test_confirmed_factory_uses_exact_official_label_pages(self):
        one = self.package(1, [
            ("123:456:000001", "C-001", "X01", 1, "高璐工厂", "水晶标", "跨工厂", False),
            ("123:456:000002", "C-002", "X01", 1, "高璐工厂", "水晶标", "", False),
        ])
        label = one / "高璐工厂" / "标签" / "X01.pdf"
        with fitz.open() as pdf:
            pdf.new_page().insert_text((30, 40), "KEEP")
            pdf.new_page().insert_text((30, 40), "MOVE")
            label.write_bytes(pdf.tobytes())
        manifest_path = one / "批次说明.json"
        manifest = fulfillment.read_json(manifest_path)
        for index, row in enumerate(manifest["batches"][0]["rows"]):
            row["labelPath"] = "高璐工厂/标签/X01.pdf"
            row["labelPages"] = [1 - index]
        fulfillment.write_json(manifest_path, manifest)
        wang = one / "王总工厂"
        wang.mkdir()
        (wang / "备货单.xlsx").write_bytes((one / "高璐工厂" / "备货单.xlsx").read_bytes())
        override = self.root / "confirmed.json"
        fulfillment.write_json(override, [{
            "transferId": "123:456:000001", "sku": "C-001", "fnsku": "X01", "factory": "王总工厂",
        }])
        run = self.root / "corrected"
        self.stage(one, run, factory_overrides=override)
        delivery = run / "交付"
        self.assertTrue((delivery / "王总工厂" / "当日汇总" / "水晶标印花" / "C-001.png").is_file())
        self.assertFalse((delivery / "水晶标" / "当日汇总" / "C-001.png").exists())
        self.assertTrue((delivery / "水晶标" / "当日汇总" / "C-002.png").is_file())
        for factory, expected, pack, sku in (
            ("高璐工厂", "KEEP", "123:456:000002\n", "C-002"), ("王总工厂", "MOVE", "", "C-001")
        ):
            final = run / "交付" / factory / "当日汇总"
            with fitz.open(next(final.glob("*.pdf"))) as document:
                self.assertEqual([expected], [page.get_text().strip() for page in document])
            self.assertEqual(pack, next(final.glob("*.txt")).read_text(encoding="utf-8"))
            book = load_workbook(next(final.glob("*.xlsx")))
            self.assertEqual(sku, book.active["G5"].value)
            self.assertTrue(book.active["F5"].value.startswith("=_xlfn.DISPIMG"))

    def test_shishi_labels_follow_workbook_order_and_keep_each_unit(self):
        first_code, second_code = "X00000000Z", "X00000000A"
        package = self.package(1, [
            ("first", "C-001", first_code, 1, "石狮工厂", "帆布画", "", False),
            ("second", "C-002", second_code, 1, "石狮工厂", "帆布画", "", False),
            ("third", "C-001", first_code, 2, "石狮工厂", "帆布画", "", False),
            ("fourth", "C-003", first_code, 1, "石狮工厂", "帆布画", "", False),
        ])
        factory = package / "石狮工厂"
        template = Workbook()
        template.active.title = "画芯订单"
        for row, value in ((1, "石狮备货单"), (3, "合计总价"), (5, "总价"), (6, "总张数"), (9, "件数")):
            template.active[f"A{row}"] = value
        template.active["J4"], template.active["J7"] = 8.3, 1
        template.save(factory / "备货单.xlsx")
        with fitz.open() as document:
            for number in (3, 1, 2, 4):
                document.new_page().insert_text((30, 40), f"{first_code}\nLabel {number}")
            (factory / "标签" / f"{first_code}.pdf").write_bytes(document.tobytes())
        manifest_path = package / "批次说明.json"
        manifest = fulfillment.read_json(manifest_path)
        for row, pages in zip(manifest["batches"][0]["rows"], ([1], [0], [2, 0], [3])):
            row["labelPages"] = pages
        fulfillment.write_json(manifest_path, manifest)

        run = self.root / "ordered"
        self.stage(package, run)
        for group in ("第一批", "当日汇总"):
            directory = run / "交付" / "石狮工厂" / group
            book = load_workbook(next(directory.glob("*.xlsx")), read_only=True)
            try:
                self.assertEqual([("C-001", first_code, 3), ("C-002", second_code, 1), ("C-003", first_code, 1)], [
                    tuple(book.active[f"{column}{row}"].value for column in "CDJ") for row in (10, 11, 12)
                ])
            finally:
                book.close()
            with fitz.open(next(directory.glob("*.pdf"))) as document:
                self.assertEqual([f"{first_code}\nLabel {i}" for i in (1, 2, 3)] + [second_code, f"{first_code}\nLabel 4"],
                                 [page.get_text().strip() for page in document])

    def test_mismatched_official_label_is_reported_without_factory_review(self):
        package = self.package(1, [
            ("bad-label", "C-001", "X00000000Z", 1, "王总工厂", "水晶标", "", False),
            ("good-label", "C-002", "X00000000A", 1, "王总工厂", "水晶标", "", False),
        ])
        with fitz.open() as document:
            document.new_page().insert_text((30, 40), "X00000000B")
            (package / "王总工厂" / "标签" / "X00000000Z.pdf").write_bytes(document.tobytes())

        run = self.root / "review-label"
        self.stage(package, run)
        directory = run / "交付" / "王总工厂" / "当日汇总"
        with fitz.open(next(directory.glob("*.pdf"))) as document:
            self.assertEqual(["X00000000A"], [page.get_text().strip() for page in document])
        self.assertEqual("good-label\n", next(directory.glob("*.txt")).read_text(encoding="utf-8"))
        self.assertFalse((run / "交付" / "待核对").exists())
        gaps = run / "_local" / "素材缺项.csv"
        self.assertIn("标签第 1 页为 X00000000B，与备货单 FNSKU 不一致", gaps.read_text(encoding="utf-8-sig"))
        fulfillment.require_ready(run)

    def test_shishi_keeps_native_image_and_mixed_price_formulas(self):
        long_sku = "HUC.SLNKFBH-1624-JIT-00002-C-LONG-SUFFIX"
        template = self.root / "shishi.xlsx"
        book = Workbook()
        sheet = book.active
        sheet.title = "画芯订单"
        sheet["A1"] = "旧数据"
        sheet["B3"] = "合计总价"
        sheet["J4"] = 8.3
        sheet["B5"] = "总价"
        sheet["B6"] = "总张数"
        sheet["J7"] = 1
        sheet["J8"] = "内绷框1624cm"
        sheet["J9"] = "=SUM(J10:J130)"
        sheet["C11"].alignment = Alignment(horizontal="center", shrink_to_fit=True)
        sheet.merge_cells("A1:F1")
        book.create_sheet("操作说明")["A1"] = "模板说明"
        book.save(template)
        deliverable = self.root / "shishi-output.xlsx"
        Image.new("RGB", (882, 1197), "red").save(self.art / "C-001.png")
        lines = [
            SimpleNamespace(sku="C-001", fnsku="X01", units=2, price=8.3,
                            quantity_column="", work_image=self.art / "C-001.png", product_image=None),
            SimpleNamespace(sku=long_sku, fnsku="X02", units=1, price=None,
                            quantity_column="", work_image=self.art / "C-002.png", product_image=None),
        ]
        workbooks.factory_order(template, deliverable, "石狮工厂", "2026-11-27", lines)
        result = load_workbook(deliverable)
        self.assertEqual(["画芯订单", "操作说明"], result.sheetnames)
        self.assertEqual(["A1:F1"], [str(ref) for ref in result.active.merged_cells.ranges])
        self.assertEqual(("C-001", 2, long_sku, 1), tuple(result.active[cell].value
                         for cell in ("C10", "J10", "C11", "J11")))
        self.assertTrue(result.active["C10"].alignment.wrap_text)
        self.assertTrue(result.active["C11"].alignment.wrap_text)
        self.assertFalse(result.active["C11"].alignment.shrink_to_fit)
        self.assertEqual("center", result.active["C11"].alignment.horizontal)
        self.assertEqual(8.3, result.active["J4"].value)
        self.assertEqual('=IF(ISNUMBER(J4),SUM(J10)*8.3+SUM(J11)*J4,"待补单价")', result.active["J5"].value)
        self.assertEqual('=IF(COUNTIF(E5:J5,"待补单价")>0,"待补单价",SUM(E5:J5))', result.active["C3"].value)
        self.assertTrue(result.active["B10"].value.startswith("=_xlfn.DISPIMG"))
        with ZipFile(deliverable) as archive:
            with Image.open(BytesIO(archive.read(next(name for name in archive.namelist()
                           if name.startswith("xl/media/fulfillment_"))))) as preview:
                self.assertEqual((309, 420), preview.size)
        result.close()
        cached = load_workbook(deliverable, read_only=True, data_only=True)
        try:
            self.assertAlmostEqual(24.9, cached.active["C3"].value)
        finally:
            cached.close()


if __name__ == "__main__":
    unittest.main()
