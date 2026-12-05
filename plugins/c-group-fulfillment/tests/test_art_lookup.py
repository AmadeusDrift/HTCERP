from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from art_lookup import find_prints, workflow_candidates
from operations import search_prints
from print_library import artwork_hash, write_png


class ArtLookupTest(TestCase):
    def test_dkh_route_keeps_full_filename_used_by_erp(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            target = root / "多画框2030/多框画20和30-SKU命名图片/HUC.DKH-JIT-03017"
            target.mkdir(parents=True)
            expected = target / "HUC.DKH-JIT-2020-03017.png"
            Image.new("RGB", (4, 4)).save(expected)
            self.assertEqual(workflow_candidates(root, expected.stem), [expected])
            self.assertEqual(workflow_candidates(root, "HUC.DKH-JIT-2020-0301"), [])

    def test_scoped_search_does_not_double_count_or_search_siblings(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "selected" / "inner").mkdir(parents=True)
            Image.new("RGB", (4, 4)).save(root / "selected/inner/DEMO.png")
            Image.new("RGB", (4, 4)).save(root / "OUTSIDE.png")
            result = find_prints(root, [{"sku": "DEMO"}, {"sku": "OUTSIDE"}],
                                 subdirectories=["selected", "selected/inner"], filenames_only=True)
            self.assertEqual(result["索引图片数"], 1)
            self.assertEqual(result["命中印花SKU"], 1)
            self.assertEqual(len(result["查找范围"]), 1)

    def test_reviewed_source_and_duplicate_pixels_are_reported_separately(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            sku = "HUC.WKH-JIT-100"
            artwork = Image.new("RGB", (1000, 1000), "blue").convert("RGBA")
            metadata = {"version": 1, "craft": "UV", "sku": sku, "sourceSha256": "a" * 64,
                        "renderRule": "imagegen-print-v1-uv-square-full-bleed",
                        "artSha256": artwork_hash(artwork, None)}
            write_png(root / "reviewed" / f"{sku}.png", artwork, None, metadata)
            (root / "copy").mkdir()
            artwork.save(root / "copy" / f"{sku}.png")
            report = find_prints(root, [{
                "sku": sku, "craft": "UV", "full_bleed": True, "source_sha256": "a" * 64,
                "render_rule": metadata["renderRule"],
            }], refresh=True)
            self.assertEqual(report["源图验证SKU"], 1)
            self.assertEqual(report["结果"][0]["素材状态"], "源图和规则已验证")
            self.assertEqual(report["结果"][0]["不同PNG画面数"], 1)

    def test_matches_only_full_sku_and_keeps_distinct_candidates(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for subfolder in ("印花", "套图"):
                (root / subfolder).mkdir()
            artwork = Image.new("RGBA", (1000, 1000))
            artwork.paste("red", (50, 50, 950, 950))
            artwork.save(root / "印花/HUC.DEMO-012.png")
            artwork.save(root / "印花/HUC.DEMO-012-A.png")
            Image.new("RGB", (500, 500), "white").save(root / "套图/huc.demo-012.jpg")
            requests = [{"sku": "HUC.DEMO-012", "craft": "烫画"},
                        {"sku": "HUC.DEMO-01"}, {"sku": "HUC.DEMO-012-A"}]
            report = find_prints(root, requests, refresh=True)
            hit, missing, panel = report["结果"]
            self.assertEqual(report["命中印花SKU"], 2)
            self.assertEqual(len(hit["候选"]), 2)
            self.assertEqual(hit["候选"][0]["状态"], "规格符合，待核画面")
            self.assertEqual(hit["候选"][1]["状态"], "需另核使用场景")
            self.assertEqual(missing["候选"], [])
            self.assertEqual(len(panel["候选"]), 1)

    def test_batch_index_can_be_reused_and_refreshed(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            first = find_prints(root, [{"sku": "DEMO"}], refresh=True)
            Image.new("RGB", (4, 4)).save(root / "DEMO.png")
            cached = find_prints(root, [{"sku": "DEMO"}])
            refreshed = find_prints(root, [{"sku": "DEMO"}], refresh=True)
            self.assertFalse(first["复用索引"])
            self.assertTrue(cached["复用索引"])
            self.assertEqual(cached["命中印花SKU"], 0)
            self.assertEqual(refreshed["命中印花SKU"], 1)

    def test_tshirt_lookup_keeps_exact_size_first_and_labels_parent_as_candidate(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            parent = "HUC.NVTX-BIACK-JIT-00538"
            sku = parent + "-L"
            for name in (sku, parent, parent + "-XL", "HUC.NVTX-WHITE-JIT-00538"):
                Image.new("RGBA", (30, 30), (10, 50, 100, 150)).save(root / f"{name}.png", dpi=(300, 300))

            report = search_prints(root=folder, skus=[sku, "HUC.NVTX-BIACK-JIT-00538-2XL"])
            sized, parent_only = report["结果"]
            self.assertEqual(report["命中印花SKU"], 2)
            self.assertEqual(report["同名候选文件"], 1)
            self.assertEqual(report["别名命中SKU"], 2)
            self.assertEqual([Path(item["路径"]).stem for item in sized["候选"]], [sku, parent])
            self.assertEqual([Path(item["路径"]).stem for item in parent_only["候选"]], [parent])
            self.assertEqual(parent_only["候选"][0]["匹配方式"], "T恤父SKU")
            self.assertEqual(parent_only["候选"][0]["状态"], "别名候选，待核画面与规格")

    def test_triptych_parent_and_letter_panel_keep_the_requested_position(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            parent = "HUC.SLFBHHX-3030-JIT-001417"
            for name in (parent, f"{parent}-B", f"{parent}-C", "HUC.SLFBHHX-3040-JIT-001417"):
                Image.new("RGB", (18, 6)).save(root / f"{name}.jpg")

            report = search_prints(root=folder, skus=[f"{parent}-2"], filenames_only=True)
            candidates = report["结果"][0]["候选"]
            self.assertEqual([(Path(item["路径"]).stem, item["分幅"], item["匹配方式"]) for item in candidates], [
                (f"{parent}-B", "中", "三联分幅编号"), (parent, "中", "三联整套图"),
            ])

    def test_triptych_legacy_lookup_uses_confirmed_mapping_and_original_archive_only(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            originals = root / "三联画/三联成品"
            originals.mkdir(parents=True)
            for file in (root / "temu__034_A.jpg", originals / "temu__034_A.jpg",
                         root / "HUC.SLNKH-1624-川IT-01532.jpg", root / "HUC.SLNKH-1624-川IT-01533.jpg",
                         root / "HUC.SLNKH-1624-川IT-00144.jpg"):
                Image.new("RGB", (18, 6)).save(file)

            report = search_prints(root=folder, skus=["HUC.SLFBHHX-3040-JIT-01533-3",
                                                     "HUC.SLFBHHX-3040-JIT-00145-1"])
            hit, missing = report["结果"]
            self.assertEqual(report["源图验证SKU"], 0)
            self.assertEqual(report["规格符合SKU"], 0)
            self.assertEqual([Path(item["路径"]) for item in hit["候选"]], [
                originals / "temu__034_A.jpg", root / "HUC.SLNKH-1624-川IT-01532.jpg",
            ])
            for item in hit["候选"]:
                self.assertEqual(item["旧编号"], "HUC.SLNKH-1624-川IT-01532")
                self.assertEqual(item["分幅"], "右")
            self.assertEqual(missing["候选"], [])

    def test_default_search_batches_both_archives_and_preserves_an_explicit_root(self):
        with TemporaryDirectory() as folder:
            share = Path(folder).resolve()
            first = share / "陈凯歌第一工作流"
            second = share / "潘家宇"
            for target in (first / "未定向品类", second):
                target.mkdir(parents=True)
            Image.new("RGB", (20, 25)).save(first / "未定向品类/A.png")
            Image.new("RGB", (20, 25)).save(second / "B.png")
            Image.new("RGB", (20, 25)).save(share / "C.png")

            with patch("operations.WORKFLOW_PRINT_ROOT", first), patch("operations.PANJIAOYU_PRINT_ROOT", second):
                report = search_prints(skus=["A", "B", "C"], filenames_only=True)
                explicit = search_prints(skus=["A", "B"], root=str(second), filenames_only=True)

            self.assertEqual(set(report["查找范围"]), {str(first), str(second)})
            self.assertEqual(report["命中印花SKU"], 2)
            self.assertEqual([entry["素材状态"] for entry in report["结果"]],
                             ["待核对候选", "待核对候选", "未找到候选"])
            self.assertEqual(explicit["查找范围"], [str(second)])
            self.assertEqual(explicit["命中印花SKU"], 1)

    def test_unavailable_archive_marks_a_miss_as_incomplete(self):
        with TemporaryDirectory() as folder:
            share = Path(folder).resolve()
            first = share / "陈凯歌第一工作流"
            second = share / "潘家宇"
            first.mkdir()
            Image.new("RGB", (20, 25)).save(first / "A.png")

            with patch("operations.WORKFLOW_PRINT_ROOT", first), patch("operations.PANJIAOYU_PRINT_ROOT", second):
                report = search_prints(skus=["A", "B"], filenames_only=True)

            self.assertEqual(report["目录读取错误数"], 1)
            self.assertFalse(report["查找完整"])
            self.assertEqual([entry["素材状态"] for entry in report["结果"]],
                             ["待核对候选", "归档未查全"])
