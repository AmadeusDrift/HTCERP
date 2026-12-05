"""Workflow boundaries exposed to Codex MCP tools."""

from argparse import Namespace
from pathlib import Path
import subprocess

import fulfillment as engine
from art_lookup import find_prints, key
from print_library import file_hash
from product_names import read_product_names, report_names
from special_products import canvas_ratio, full_bleed_uv, is_print_triptych, panel_skus, print_rule


WORKFLOW_PRINT_ROOT = Path(r"\\192.168.1.141\团队文件-13_Peter\陈凯歌第一工作流")
PANJIAOYU_PRINT_ROOT = WORKFLOW_PRINT_ROOT.with_name("潘家宇")
WORKFLOW_PRINT_FOLDERS = (
    "HUC.WKH伪框画/03_SKU命名图片",
    "WKH.新/03_SKU命名图片",
    "军牌/第一工作流金色/03_SKU命名图片",
    "军牌/第一工作流银色军牌/03_SKU命名图片",
    "军牌/第一工作流黑色军牌/POD第一工作流_黑色军牌_20261113_v01/03_SKU命名图片",
)


def path_arg(value):
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError(f"请使用绝对路径：{value}")
    return path


def inspect_orders(package, library_root=None):
    return engine.preflight(path_arg(package), path_arg(library_root) if library_root else None)


def check_names(package, catalogue=None, factory_overrides=None):
    with engine.package_root(engine.complete_package(path_arg(package))) as root:
        day, _, lines = engine.read_work_package(root)
        if factory_overrides:
            engine.apply_overrides(lines, engine.read_json(path_arg(factory_overrides)))
        engine.apply_fulfillment_routes(lines)
        names = report_names(lines, read_product_names(path_arg(catalogue)) if catalogue else {})
    return {"订单日": day, "商品": names, "待补": sorted(item["sku"] for item in names if item["canonical"] is None)}


def search_prints(package=None, skus=None, root=None, factory_overrides=None,
                  refresh=False, filenames_only=False, subdirectories=None, full_scan=False):
    if not package and not skus:
        raise ValueError("请提供 ERP 工作包或完整 SKU 清单")
    if full_scan and subdirectories:
        raise ValueError("请选总目录查询或指定子目录查询")
    requested = {key(sku): {"sku": sku.strip()} for sku in (skus or []) if sku.strip()}
    entries = {} if package else requested
    expanded = set()
    if package:
        with engine.package_root(engine.complete_package(path_arg(package))) as folder:
            _, _, lines = engine.read_work_package(folder)
            if factory_overrides:
                engine.apply_overrides(lines, engine.read_json(path_arg(factory_overrides)))
            engine.apply_fulfillment_routes(lines)
            for line in lines:
                variants = panel_skus(line) if is_print_triptych(line) else (line.sku,)
                if requested and key(line.sku) not in requested and not any(key(sku) in requested for sku in variants):
                    continue
                if len(variants) > 1:
                    expanded.add(key(line.sku))
                ratio = canvas_ratio(line)
                source = line.product_image
                fingerprint = file_hash(source) if source else None
                for sku in variants:
                    if requested and key(sku) not in requested and key(line.sku) not in requested:
                        continue
                    entries[key(sku)] = {
                        "sku": sku, "craft": line.process, "ratio": ratio,
                        "full_bleed": full_bleed_uv(line.process, sku),
                        "render_rule": print_rule(line, ratio),
                        "source_sha256": fingerprint,
                        "source_path": source.relative_to(folder).as_posix() if source else None,
                    }
        for sku, request in requested.items():
            if sku not in entries and sku not in expanded:
                entries[sku] = request
    if not entries:
        raise ValueError("没有可查询的完整 SKU")
    if not root and not subdirectories:
        return find_prints(WORKFLOW_PRINT_ROOT.parent, entries.values(), refresh=refresh, filenames_only=filenames_only,
                           subdirectories=(WORKFLOW_PRINT_ROOT.name, PANJIAOYU_PRINT_ROOT.name))
    base = path_arg(root) if root else WORKFLOW_PRINT_ROOT
    named_folders = WORKFLOW_PRINT_FOLDERS if not full_scan and base == WORKFLOW_PRINT_ROOT else ()
    return find_prints(base, entries.values(), refresh=refresh, filenames_only=filenames_only,
                       subdirectories=subdirectories or named_folders, direct=bool(named_folders and not subdirectories))


def prepare_stock(packages, catalogue=None, run=None, artwork=None, templates=None, previous_run=None,
                  factory_overrides=None, library_root=None, preparation_date=None,
                  separate_sku=None, separate_dispatch=None, needs_restoration=None, eight_order_id=None):
    if separate_sku and separate_dispatch:
        raise ValueError("单独发货请提供 SKU 清单或发货配置，二者选一")
    args = Namespace(
        package=[path_arg(package) for package in packages],
        product_catalogue=path_arg(catalogue) if catalogue else None, run=path_arg(run), use_erp_names=True,
        eight_order_id=eight_order_id,
        artwork=[path_arg(folder) for folder in (artwork or ())],
        template=[f"{factory}={path_arg(template)}" for factory, template in (templates or {}).items()],
        previous_run=path_arg(previous_run) if previous_run else None,
        factory_overrides=path_arg(factory_overrides) if factory_overrides else None,
        library_root=path_arg(library_root) if library_root else None,
        preparation_date=preparation_date, worker=None, needs_restoration=needs_restoration or (),
        separate_dispatch=path_arg(separate_dispatch) if separate_dispatch else None,
        separate_sku=separate_sku or (), standard=True,
    )
    run_folder = engine.stage(args)
    state = engine.read_json(run_folder / "_local" / "run.json")
    gaps = run_folder / "_local" / "素材缺项.csv"
    return {"暂存": str(run_folder), "订单日": state["date"], "备货日": state["preparationDate"],
            "已备印花明细": len(state["units"]), "缺项清单": str(gaps) if gaps.is_file() else None,
            "品名待补": state["productNames"]["unresolved"], "烫画排版任务": len(state["jobs"])}


def run_layout(run):
    folder = path_arg(run)
    state = engine.read_json(folder / "_local" / "run.json")
    if not state["jobs"]:
        return {"已安排的烫画任务": 0}
    script = Path(__file__).with_name("run-layout.ps1")
    completed = subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-File", str(script), "-Run", str(folder)],
                               capture_output=True)
    if completed.returncode:
        diagnostics = completed.stderr.decode("utf-8", errors="replace").strip()
        raise ValueError(f"Photoshop 排版失败：{diagnostics}")
    engine.prepare_layout_outputs(folder, state)
    return {"已完成的烫画任务": len(state["jobs"]), "暂存": str(folder)}


def verified_input(folder):
    state = engine.read_json(folder / "_local" / "run.json")
    if "productNames" not in state:
        raise ValueError("请先通过插件生成含商品主表快照的备货暂存")
    return state


def verify_delivery(run):
    folder = path_arg(run)
    state = verified_input(folder)
    engine.require_ready(folder)
    summary = engine.standard_summary(folder, state)
    engine.prepare_layout_outputs(folder, state)
    engine.verify_crystal_boards(folder, state)
    return summary


def publish_delivery(run, share_root=None, revised=False):
    folder = path_arg(run)
    verified_input(folder)
    root = path_arg(share_root) if share_root else engine.ORDER_HANDOFF_ROOT
    destination = engine.published_folder(folder, root, revised=revised)
    return {"交付文件夹": str(engine.publish_standard(folder, destination))}
