"""Stage, verify, and package a local Seller Flex C-group run."""

from argparse import ArgumentParser
from collections import defaultdict
from contextlib import ExitStack, contextmanager
import csv
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import io
import json
import math
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from openpyxl import load_workbook
from PIL import Image, ImageChops, ImageDraw, ImageOps
import pymupdf as pdf

from print_library import PrintLibrary, file_hash
from special_products import IMAGEGEN_RULE, canvas_ratio, is_triptych_3040, panel_skus
import workbooks

FACTORIES = ("高璐工厂", "王总工厂", "石狮工厂")
DELIVERY = ("8点半", "烫画", "水晶标", *FACTORIES)
PROCESSES = ("UV", "烫画", "水晶标", "帆布画")
DAILY = "当日汇总"
HEADERS = ("批次", "Transshipment ID", "SKU", "FNSKU", "件数", "工厂", "工艺", "待核对",
           "商品名称", "规格", "材质", "单价", "包装", "配件", "备注", "八点半")
PROCUREMENT_HEADER = "采购数量"
ART_EXT = (".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff")
FORBIDDEN = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
PRINTED_FNSKU = re.compile(r"(?:FNSKU\s*[:：]?\s*)?(X[A-Z0-9]{9}|B0[A-Z0-9]{8})")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def optional_text(value):
    return "" if value is None else str(value).strip()


def positive_int(value):
    if isinstance(value, bool):
        raise ValueError(f"应为正整数，实际为 {value!r}")
    integer = int(value)
    if integer != (value if not isinstance(value, str) else float(value)) or integer < 1:
        raise ValueError(f"应为正整数，实际为 {value!r}")
    return integer


def yes(value):
    if value in (True, 1, "1", "是", "true", "TRUE"):
        return True
    if value in (False, 0, None, "", "0", "否", "false", "FALSE"):
        return False
    raise ValueError(f"未知八点半标记 {value!r}")


def parse_price(value):
    if type(value) in (int, float) and math.isfinite(value):
        return value
    if isinstance(value, str) and re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", value.strip()):
        converted = float(value)
        if math.isfinite(converted):
            return converted
    return None


def file_part(value):
    if not isinstance(value, str) or not value or FORBIDDEN.search(value) or value.endswith((" ", ".")) or value in (".", ".."):
        raise ValueError(f"ERP 标识无法作为 Windows 文件名：{value!r}")
    if value.split(".", 1)[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"{p}{n}" for p in ("COM", "LPT") for n in range(1, 10))}:
        raise ValueError(f"ERP 标识是保留的 Windows 文件名：{value!r}")
    return value


def batch_name(number):
    digits = "零一二三四五六七八九"
    if number < 10:
        return f"第{digits[number]}批"
    if number < 100:
        tens, ones = divmod(number, 10)
        return f"第{digits[tens] if tens > 1 else ''}十{digits[ones] if ones else ''}批"
    return f"第{number}批"


def within(directory, relative):
    path = PurePosixPath(relative)
    if path.is_absolute() or "\\" in relative or not path.parts or any(part == ".." for part in path.parts):
        raise ValueError(f"工作包含不安全相对路径 {relative!r}")
    for part in path.parts:
        file_part(part)
    target = directory.joinpath(*path.parts)
    if not target.resolve().is_relative_to(directory.resolve()):
        raise ValueError(f"路径通向工作包之外 {relative!r}")
    return target


@contextmanager
def package_root(path):
    if path.is_dir():
        yield path
        return
    with TemporaryDirectory(prefix="sellerflex-erp-") as temporary, ZipFile(path) as source:
        root = Path(temporary)
        seen = set()
        for record in source.infolist():
            target = within(root, record.filename.rstrip("/"))
            key = str(target).casefold()
            if key in seen:
                raise ValueError(f"ZIP 内路径重复 {record.filename!r}")
            seen.add(key)
            if record.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with source.open(record) as stream, target.open("wb") as output:
                    shutil.copyfileobj(stream, output)
        yield root


@dataclass
class Line:
    batch: int
    transfer_id: str
    sku: str
    fnsku: str
    units: int
    factory: str
    process: str
    review: str
    product_name: str | None
    spec: str | None
    material: str | None
    price: int | float | None
    packaging: str | None
    accessories: str | None
    note: str | None
    eight: bool
    package: Path
    label_path: Path | None
    label_pages: tuple | None
    product_image: Path | None
    quantity_column: str = ""
    work_image: Path | None = None
    panel_art: tuple = (None, None, None)
    panel_order: str | None = None
    procurement_units: int | None = None

    def key(self):
        return self.transfer_id, self.sku, self.fnsku


def read_work_package(root):
    manifest = read_json(root / "批次说明.json")
    if manifest.get("schemaVersion") != 1:
        raise ValueError("批次说明.json 的 schemaVersion 应为 1")
    package_date = date.fromisoformat(manifest["date"]).isoformat()
    expected = {}
    batches = set()
    for batch in manifest["batches"]:
        number = positive_int(batch["number"])
        if number in batches:
            raise ValueError(f"批次说明重复声明 {batch_name(number)}")
        batches.add(number)
        for line in batch["rows"]:
            key = tuple(line[field] for field in ("transferId", "sku", "fnsku"))
            if key in expected:
                raise ValueError(f"批次说明重复订单明细：{key}")
            expected[key] = (number, positive_int(line["units"]), line)
    with (root / "拣货明细.xlsx").open("rb") as stream:
        workbook = load_workbook(stream, read_only=True, data_only=True)
        try:
            records = workbook["拣货明细"].values
            headers = tuple(next(records))
            if headers[:len(HEADERS)] != HEADERS:
                raise ValueError("拣货明细.xlsx 列名与 ERP 工作包 v1 不符")
            procurement_column = headers.index(PROCUREMENT_HEADER) if PROCUREMENT_HEADER in headers else None
            lines = []
            found = set()
            for row in records:
                if all(value is None for value in row):
                    continue
                (batch, tid, sku, fnsku, units, factory, process, review, name, spec,
                 material, price, packaging, accessories, note, eight) = row[:len(HEADERS)]
                key = (tid, sku, fnsku)
                if key not in expected or key in found or expected[key][:2] != (positive_int(batch), positive_int(units)):
                    raise ValueError(f"ERP 两份清单无法按 ID、SKU、FNSKU 核对：{key}")
                if not isinstance(tid, str) or not tid.strip() or tid != tid.strip() or any(char.isspace() for char in tid):
                    raise ValueError("ERP 工作包含无效 Transshipment ID")
                file_part(sku)
                file_part(fnsku)
                found.add(key)
                factory, process, review = map(optional_text, (factory, process, review))
                if factory and factory not in (*FACTORIES, "待核对"):
                    raise ValueError(f"ERP 工作包的工厂不受支持：{factory}")
                if process and process not in PROCESSES:
                    raise ValueError(f"ERP 工作包的工艺不受支持：{process}")
                eight = yes(eight)
                if eight and process not in {"UV", "帆布画"}:
                    raise ValueError(f"八点半标记和工艺不一致：{sku}")
                procurement = row[procurement_column] if procurement_column is not None else None
                procurement = positive_int(procurement) if procurement is not None else None
                metadata = expected[key][2]
                label = within(root, metadata["labelPath"]) if metadata.get("labelPath") else root / (factory or "待核对") / "标签" / f"{fnsku}.pdf"
                page_refs = metadata.get("labelPages")
                if page_refs is not None and (not isinstance(page_refs, list) or not page_refs or
                    any(type(index) is not int or index < 0 for index in page_refs) or len(page_refs) != len(set(page_refs))):
                    raise ValueError(f"ERP 标签页索引无效：{sku}")
                picture = find_art(
                    sku,
                    [root / folder / "产品主图"
                     for folder in dict.fromkeys((factory or "待核对", "待核对", "8点半"))],
                )
                lines.append(Line(positive_int(batch), tid, sku, fnsku, positive_int(units), factory, process,
                                  review, name, spec, material, parse_price(price),
                                  packaging, accessories, note, eight, root,
                                  label if label.is_file() else None,
                                  tuple(page_refs) if page_refs else None, picture,
                                  optional_text(metadata.get("quantityColumn")), procurement_units=procurement))
        finally:
            workbook.close()
    if found != set(expected):
        raise ValueError("批次说明和拣货明细的订单明细数不同")
    return package_date, batches, lines


def complete_package(package):
    suffix = "-待补素材.zip"
    if not package.name.endswith(suffix):
        return package
    complete = package.with_name(package.name[:-len(suffix)] + ".zip")
    if not complete.is_file():
        return package

    def signature(path):
        with package_root(path) as root:
            flex_date, batches, lines = read_work_package(root)
            manifest = read_json(root / "批次说明.json")
            ids = {batch["number"]: batch.get("id") for batch in manifest["batches"]}
            return flex_date, batches, ids, {line.key(): (line.batch, line.units) for line in lines}

    if signature(package) != signature(complete):
        raise ValueError(f"同目录完整包的订单日、批次或明细与待补包不一致：{complete.name}")
    return complete


def preflight(package, library_root):
    package = complete_package(package.resolve())
    library = PrintLibrary(library_root)
    if library.root is not None and not library.root.is_dir():
        library.warn("当前不可读取，请核实网络位置后再判断是否有旧图。")
    with package_root(package) as root:
        flex_date, _, lines = read_work_package(root)
        indexed, _ = label_pages(lines)
        items = {}
        for line in lines:
            if line.factory not in FACTORIES or not line.process:
                continue
            ratio = canvas_ratio(line)
            rule = IMAGEGEN_RULE if ratio is None else f"{IMAGEGEN_RULE}-{ratio[0]}x{ratio[1]}"
            fingerprint = file_hash(line.product_image) if line.product_image else None
            for sku in panel_skus(line) if is_triptych_3040(line) else (line.sku,):
                key = line.process, sku, fingerprint
                if key in items:
                    continue
                available = library.reviewed_version(line.process, sku, fingerprint, render_rule=rule)
                legacy = None if available else library.reviewed_version(line.process, sku, fingerprint)
                status = ("缺主图" if fingerprint is None else "可复用" if available else
                          "旧版需重建" if legacy else "印花库不可用" if library.warned else "待重建")
                items[key] = {"SKU": sku, "工艺": line.process, "状态": status,
                              "候选": str((available or legacy)[0]) if available or legacy else None,
                              "源图路径": line.product_image.relative_to(root).as_posix() if fingerprint else None,
                              "源图SHA256": fingerprint}
        return {"工作包": str(package), "订单日": flex_date, "明细数": len(lines),
                "件数": sum(line.units for line in lines),
                "缺主图": len({line.sku for line in lines if line.product_image is None}),
                "缺有效标签明细": sum(line.key() not in indexed for line in lines),
                "缺工厂明细": sum(line.factory not in FACTORIES for line in lines),
                "缺分拣规则": sum(line.factory not in FACTORIES or not line.process for line in lines),
                "印花库": str(library.root) if library.root else None,
                "印花库可读取": bool(library.root and not library.warned),
                "印花": list(items.values())}


def find_art(sku, directories):
    for directory in directories:
        if not directory.is_dir():
            continue
        matches = [file for file in directory.iterdir()
                   if file.is_file() and file.stem == sku and file.suffix.lower() in ART_EXT]
        if len(matches) > 1:
            raise ValueError(f"完整 SKU {sku} 有多个同名图源，请选定一个")
        if matches:
            return matches[0]
    return None


def apply_overrides(lines, overrides):
    review_ids = {line.transfer_id for line in lines if line.review or line.factory not in FACTORIES}
    by_key = {line.key(): line for line in lines}
    seen = set()
    for override in overrides:
        key = tuple(override[field] for field in ("transferId", "sku", "fnsku"))
        line = by_key.get(key)
        if key in seen or line is None or line.transfer_id not in review_ids:
            raise ValueError(f"本批分厂确认不匹配待核对明细：{key}")
        factory = override["factory"]
        if factory not in FACTORIES:
            raise ValueError(f"确认工厂不受支持：{factory}")
        line.factory = factory
        line.review = f"{line.review or '订单含待核对明细'}；本批工厂已确认：{factory}"
        seen.add(key)
    return review_ids


def dispatch_folders(lines, configuration):
    if not isinstance(configuration, list):
        raise ValueError("单独发货配置须为 JSON 数组")
    order_factories = defaultdict(set)
    order_skus = defaultdict(set)
    for line in lines:
        order_factories[line.transfer_id].add(line.factory)
        order_skus[line.transfer_id].add(line.sku)
    folders = set()
    dispatch = {}
    for item in configuration:
        if not isinstance(item, dict) or set(item) - {"factory", "folder", "skus", "transferIds"}:
            raise ValueError("单独发货配置须填写 skus，可选 folder 和 factory")
        factory = item.get("factory")
        folder = file_part(item.get("folder", "单独发货"))
        if factory is not None and factory not in FACTORIES:
            raise ValueError(f"单独发货工厂不受支持：{factory}")
        if folder == DAILY or re.fullmatch(r"第[零一二三四五六七八九十0-9]+批", folder):
            raise ValueError(f"单独发货目录不能和常规批次同名：{folder}")
        ids = item.get("transferIds")
        if "skus" in item:
            skus = item["skus"]
            if "transferIds" in item or not isinstance(skus, list) or not skus:
                raise ValueError("同一单独发货组请填写非空的 skus 数组")
            wanted = {file_part(sku) for sku in skus}
            matches = [line for line in lines if line.sku in wanted and (factory is None or line.factory == factory)]
            missing = wanted - {line.sku for line in matches}
            if missing:
                raise ValueError(f"当天明细找不到这些单独发货 SKU：{', '.join(sorted(missing))}")
            ids = list(dict.fromkeys(line.transfer_id for line in matches))
            for tid in ids:
                other_skus = order_skus[tid] - wanted
                if other_skus:
                    raise ValueError(f"单独发货订单 {tid} 还含未指定 SKU：{', '.join(sorted(other_skus))}")
        elif factory is None or not isinstance(ids, list) or not ids:
            raise ValueError("单独发货须指定 SKU，按 ID 指定时还须提供工厂")
        group_folders = set()
        for tid in ids:
            factories = order_factories.get(tid, set()) if isinstance(tid, str) else set()
            if len(factories) != 1 or not factories.issubset(FACTORIES) or (factory is not None and factory not in factories):
                raise ValueError(f"单独发货 ID 不属于指定工厂的完整订单，或订单跨厂：{tid!r}")
            if tid in dispatch:
                raise ValueError(f"同一个订单只能进入一个单独发货目录：{tid}")
            group_folders.add((next(iter(factories)), folder.casefold()))
            dispatch[tid] = folder
        if group_folders & folders:
            raise ValueError(f"单独发货目录重复，请在同一组中填写 SKU：{folder}")
        folders.update(group_folders)
    return dispatch


def extract_flat_background(image, source):
    """Only remove a near-uniform backdrop connected to the edge."""
    rgb = image.convert('RGB')
    width, height = rgb.size
    edge = {(x, y) for x in range(0, width, max(1, width // 48)) for y in (0, height - 1)}
    edge.update((x, y) for y in range(0, height, max(1, height // 48)) for x in (0, width - 1))
    samples = [rgb.getpixel(point) for point in edge]
    middle = tuple(sorted(pixel[channel] for pixel in samples)[len(samples) // 2] for channel in range(3))
    nearby = sum(max(abs(a - b) for a, b in zip(pixel, middle)) <= 18 for pixel in samples)
    if nearby < len(samples) * 0.8:
        raise ValueError(f'主图边缘背景不一致，请先提取印花并核对：{source.name}')
    difference = ImageChops.difference(rgb, Image.new('RGB', rgb.size, middle)).split()
    maximum = ImageChops.lighter(ImageChops.lighter(difference[0], difference[1]), difference[2])
    mask = maximum.point(lambda value: 0 if value <= 18 else 255)
    for point in edge:
        if mask.getpixel(point) == 0:
            ImageDraw.floodfill(mask, point, 128)
    alpha = mask.point(lambda value: 0 if value == 128 else 255)
    area = width * height
    removed = alpha.histogram()[0]
    if not area * 0.02 <= removed <= area * 0.98:
        raise ValueError(f'无法可靠分离此主图的背景，请先人工核对印花：{source.name}')
    image.putalpha(alpha)
    return image


def print_art(source, destination, *, extract=False, rotation=0, canvas_size=None):
    with Image.open(source) as raw:
        if not extract and raw.format != "PNG":
            raise ValueError(f"印花需使用 PNG：{source.name}")
        profile = raw.info.get("icc_profile")
        if profile:
            from PIL import ImageCms
            if ImageCms is None:
                raise ValueError(f"当前 Pillow 未启用色彩管理，无法转换已标色彩配置的图：{source.name}")
            try:
                input_profile = ImageCms.getOpenProfile(io.BytesIO(profile))
                output_profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
                raw = ImageCms.profileToProfile(raw, input_profile, output_profile, outputMode="RGBA")
                profile = output_profile.tobytes()
            except ImageCms.PyCMSError as error:
                raise ValueError(f"无法将印花转换到 sRGB：{source.name}") from error
        image = ImageOps.exif_transpose(raw).convert("RGBA")
        if canvas_size:
            if image.getchannel("A").getextrema() != (255, 255):
                raise ValueError(f"帆布画需满版，不能有透明边缘：{source.name}")
            ratio_w, ratio_h = canvas_size
            multiple = min(image.width // ratio_w, image.height // ratio_h)
            width, height = ratio_w * multiple, ratio_h * multiple
            if width < image.width * 0.98 or height < image.height * 0.98:
                raise ValueError(f"帆布画比例不符，应为 {ratio_w}:{ratio_h}：{source.name}")
            if height < 1200:
                raise ValueError(f"帆布画原图高度至少 1200 像素：{source.name}")
            left, top = (image.width - width) // 2, (image.height - height) // 2
            image.crop((left, top, left + width, top + height)).save(
                destination, format="PNG", icc_profile=profile)
            return
        if image.getchannel("A").getextrema()[0] != 0:
            if not extract:
                raise ValueError(f"印花不含透明背景：{source.name}")
            image = extract_flat_background(image, source)
        if rotation:
            image = image.rotate(rotation, resample=Image.Resampling.BICUBIC, expand=True)
        bounds = image.getchannel("A").getbbox()
        if not bounds:
            raise ValueError(f"印花没有可见像素：{source.name}")
        if image.size == (1000, 1000) and not rotation:
            image.save(destination, format="PNG", icc_profile=profile)
            return
        image = ImageOps.contain(image.crop(bounds), (998, 998), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (1000, 1000))
        canvas.paste(image, ((1000 - image.width) // 2, (1000 - image.height) // 2))
        canvas.save(destination, format="PNG", icc_profile=profile)


def previous_art(previous, state):
    if not previous:
        return {}
    return {
        tuple(record["key"]): (within(previous, record["path"]), record)
        for record in state["units"]
    }


SHISHI_PRINT_PPI = 100


def save_shishi_jpeg(image, destination, *, icc_profile=None):
    rgba = image.convert("RGBA")
    rgb = Image.new("RGB", rgba.size, "white")
    rgb.paste(rgba, mask=rgba.getchannel("A"))
    rgb.save(destination, format="JPEG", quality=95, subsampling=0, optimize=True,
             dpi=(SHISHI_PRINT_PPI, SHISHI_PRINT_PPI), icc_profile=icc_profile)


def wrap_shishi_1624(face):
    ppi = SHISHI_PRINT_PPI
    width, height = (round(cm * ppi / 2.54) for cm in (16, 24))
    edge = round(3.2 * ppi / 2.54)
    face = face.convert("RGB").resize((width, height), Image.Resampling.LANCZOS)
    horizontal = Image.new("RGB", (width + 2 * edge, height))
    horizontal.paste(face, (edge, 0))
    horizontal.paste(ImageOps.mirror(face.crop((0, 0, edge, height))), (0, 0))
    horizontal.paste(ImageOps.mirror(face.crop((width - edge, 0, width, height))), (width + edge, 0))
    expanded = Image.new("RGB", (horizontal.width, height + 2 * edge))
    expanded.paste(horizontal, (0, edge))
    expanded.paste(ImageOps.flip(horizontal.crop((0, 0, horizontal.width, edge))), (0, 0))
    expanded.paste(ImageOps.flip(horizontal.crop((0, height - edge, horizontal.width, height))), (0, height + edge))
    return expanded


def distribute_art(stage, previous, state, lines, artwork, gaps, library, needs_restoration, dispatch):
    prior = previous_art(previous, state)
    printed = []
    counters = defaultdict(int)
    used = defaultdict(set)
    print_store = stage / "_local" / "单张印花"
    print_store.mkdir(parents=True)
    for index, line in enumerate(lines, 1):
        if line.factory not in FACTORIES or not line.process:
            continue
        key = line.key()
        _, record = prior.get(key, (None, {}))
        if record and record["craft"] != line.process:
            raise ValueError(f"首批 {line.sku} 的工艺已变更，请重新核对首批")
        if record and line.sku in needs_restoration:
            raise ValueError(f"请先重建首批 {line.sku}，再接续补充批")
        triptych = is_triptych_3040(line)
        print_skus = panel_skus(line) if triptych else (line.sku,)
        ratio = canvas_ratio(line)
        if line.process == "帆布画" and ratio is None:
            gaps.append((line, "帆布画缺少尺寸，无法确定出图比例"))
            continue
        render_rule = IMAGEGEN_RULE if ratio is None else f"{IMAGEGEN_RULE}-{ratio[0]}x{ratio[1]}"
        if record and [item["sku"] for item in record["prints"]] != list(print_skus):
            raise ValueError(f"首批 {line.sku} 的印花结构已变更，请重建首批")
        source_hash = file_hash(line.product_image) if line.product_image else None
        files = []
        namespace = "水晶标" if line.process == "水晶标" else "普通印花"
        for panel, sku in enumerate(print_skus, 1):
            names = []
            counter = (namespace, sku.casefold())
            for _ in range(line.units):
                while True:
                    counters[counter] += 1
                    count = counters[counter]
                    name = sku + (f"-{count}" if count > 1 else "") + ".png"
                    if name.casefold() not in used[namespace]:
                        break
                names.append(name)
                used[namespace].add(name.casefold())
            normalized = print_store / f"{index:08d}-{panel}.png"
            origin = "imagegen"
            print_source_hash = source_hash
            try:
                if record:
                    saved = record["prints"][panel - 1]
                    saved_path = within(previous, saved["path"])
                    print_source_hash = saved["sourceSha256"]
                    source_changed = source_hash is not None and print_source_hash not in (None, source_hash)
                    if (saved["renderRule"] != render_rule or source_changed
                        or file_hash(saved_path) != saved["pngSha256"]):
                        raise ValueError(f"首批 {sku} 的印花规则或文件已变更，请重建首批")
                    if saved["names"] != names:
                        raise ValueError(f"首批 {sku} 的订单顺序或件数已变更")
                    shutil.copyfile(saved_path, normalized)
                    origin = saved["origin"]
                else:
                    imagegen = find_art(sku, artwork)
                    if imagegen is not None:
                        print_art(imagegen, normalized, canvas_size=ratio)
                    elif line.sku not in needs_restoration and library.locate(
                        line.process, sku, source_hash, normalized, render_rule=render_rule
                    ):
                        origin = "library"
                    else:
                        raise ValueError(f"{sku} 缺少 imagegen PNG")
            except (OSError, ValueError) as error:
                if record:
                    raise
                gaps.append((line, str(error)))
                continue
            files.append({
                "sku": sku, "path": normalized.relative_to(stage).as_posix(), "names": names,
                "origin": origin, "approved": True, "renderRule": render_rule,
                "sourceSha256": print_source_hash, "pngSha256": file_hash(normalized),
            })
        if len(files) != len(print_skus):
            continue
        paths = tuple(within(stage, item["path"]) for item in files)
        factory_batch = dispatch.get(line.transfer_id, line.batch)
        factory_image = paths[0]
        if line.factory == "石狮工厂":
            factory_image = print_store / f"{index:08d}-shishi.jpg"
            try:
                with Image.open(paths[0]) as source:
                    image = wrap_shishi_1624(source) if ratio == (2, 3) else source
                    save_shishi_jpeg(image, factory_image, icc_profile=source.info.get("icc_profile"))
            except (OSError, ValueError) as error:
                gaps.append((line, str(error)))
                continue
            if not line.eight and line.process not in {"烫画", "水晶标"}:
                group = factory_batch if isinstance(factory_batch, str) else DAILY
                files[0]["factoryPrint"] = {"directory": f"{line.factory}/{group}/印花单张",
                                            "extension": ".jpg", "sha256": file_hash(factory_image)}
        line.work_image = factory_image
        if triptych:
            line.panel_art = paths
        for item, path in zip(files, paths):
            for name in item["names"]:
                if line.process == "水晶标":
                    if line.factory == "王总工厂":
                        send_art(stage, line.factory, factory_batch, path, name, "水晶标印花")
                    else:
                        send_art(stage, "水晶标", line.batch, path, name)
                elif line.process == "烫画":
                    send_art(stage, "烫画", line.batch, path, name, "烫画单张")
                if line.eight:
                    send_art(stage, "8点半", line.batch, path, name, "八点半印花")
                if line.process not in {"烫画", "水晶标"} and not line.eight:
                    if item.get("factoryPrint"):
                        send_art(stage, line.factory, factory_batch, factory_image, Path(name).with_suffix(".jpg").name, "印花单张")
                    else:
                        send_art(stage, line.factory, factory_batch, path, name, "印花单张")
        printed.append({
            "key": list(key), "path": files[0]["path"], "names": [name for item in files for name in item["names"]],
            "craft": line.process, "factory": line.factory, "art": files[0], "prints": files,
        })
    return printed


def send_art(stage, factory, batch, source, name, subdirectory=None):
    groups = (batch,) if isinstance(batch, str) else (batch_name(batch), DAILY)
    for group in groups:
        folder = stage / "交付" / factory / group
        if subdirectory:
            folder /= subdirectory
        folder.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, folder / name)


def printed_fnsku(page):
    for text in page.get_text().splitlines():
        if match := PRINTED_FNSKU.fullmatch(text.strip().upper()):
            return match[1]
    return None


def label_pages(lines):
    by_document = defaultdict(list)
    for line in lines:
        if line.label_path:
            by_document[line.label_path].append(line)
    pages_by_key = {}
    issues = {}
    for path, rows in by_document.items():
        with pdf.open(path) as document:
            references = [(line, line.label_pages) for line in rows if line.label_pages is not None]
            if references:
                if len(references) != len(rows):
                    raise ValueError(f"标签同文件的索引记录不全：{path.name}")
                indexed = [page for _, pages in references for page in pages]
                if len(indexed) != len(set(indexed)) or max(indexed) >= len(document):
                    raise ValueError(f"ERP 标签页索引重复或超出页数：{path.name}")
            elif len(document) == sum(line.units for line in rows):
                offset = 0
                for line in rows:
                    references.append((line, tuple(range(offset, offset + line.units))))
                    offset += line.units
            else:
                for line in rows:
                    issues[line.key()] = "FNSKU 标签总页数与件数不一致，无法确认归属"
            for line, pages in references:
                if len(pages) != line.units:
                    issues[line.key()] = "FNSKU 标签页数与备货件数不一致"
                    continue
                for page in pages:
                    code = printed_fnsku(document[page])
                    if code and code != line.fnsku.upper():
                        issues[line.key()] = f"标签第 {page + 1} 页为 {code}，与备货单 FNSKU 不一致"
                        break
                else:
                    pages_by_key[line.key()] = pages
    return pages_by_key, issues


def merged_labels(destination, lines, indexed, stack):
    available = [line for line in lines if line.key() in indexed]
    if not available:
        return
    documents = {}
    with pdf.open() as output:
        for line in available:
            if line.label_path not in documents:
                documents[line.label_path] = stack.enter_context(pdf.open(line.label_path))
            source = documents[line.label_path]
            for page in indexed[line.key()]:
                output.insert_pdf(source, from_page=page, to_page=page)
        output.save(destination, garbage=4, deflate=True)


def get_template(roots, explicit, factory):
    if factory in explicit:
        return explicit[factory]
    for root in reversed(roots):
        directory = root / factory
        if directory.is_dir():
            files = sorted(file for file in directory.glob("*.xlsx") if not file.name.startswith("~$"))
            if len(files) > 1:
                raise ValueError(f"{factory} 有多个 Excel，请用 --template 指定原始模板")
            if files:
                return files[0]
    return None


def write_order_issues(path, issues, heading):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        writer.writerow(("批次", "Transshipment ID", "SKU", "FNSKU", "件数", "工厂", "工艺", heading))
        for line, reason in issues:
            values = (line.batch, line.transfer_id, line.sku, line.fnsku, line.units,
                      line.factory, line.process, reason)
            writer.writerow("'" + value if isinstance(value, str) and value.startswith(("=", "+", "-", "@")) else value
                            for value in values)


def create_deliveries(stage, flex_date, preparation_date, batches, lines, roots, explicit, gaps, review_ids, stack,
                      dispatch):
    indexed, label_issues = label_pages(lines)
    for line in lines:
        if line.factory not in FACTORIES:
            continue
        if line.product_image is None:
            gaps.append((line, "缺 ERP 主图"))
        if not line.process:
            gaps.append((line, "缺少工艺规则"))
        if line.key() not in indexed:
            gaps.append((line, label_issues.get(line.key(), "缺少可核对归属的 FNSKU 标签页")))
    if gaps:
        write_order_issues(stage / "_local" / "素材缺项.csv", gaps, "原因")
    no_label_ids = {line.transfer_id for line in lines if line.key() not in indexed}
    no_art_ids = {line.transfer_id for line in lines if line.work_image is None}
    reject_pack = review_ids | no_label_ids | no_art_ids
    short_flex_date = flex_date[2:].replace("-", "")
    short_preparation_date = preparation_date[2:].replace("-", "")
    print_totals = []
    delivery = stage / "交付"
    batch_folders = {batch_name(number) for number in batches}
    workbooks_to_check = {}

    def write_factory(factory, group, selected):
        template = get_template(roots, explicit, factory)
        if template is None:
            raise ValueError(f"缺少 {factory} 的原始备货单模板，请在 --template 传入")
        destination = delivery / factory / group
        destination.mkdir(parents=True, exist_ok=True)
        workbook = destination / f"{short_preparation_date}{factory} JIT 备货单.xlsx"
        blank_images = []
        label_order = workbooks.factory_order(template, workbook, factory, preparation_date, selected,
                                             blank_images=blank_images)
        if group not in batch_folders:
            labels = [line.fnsku for line in label_order for _ in indexed.get(line.key(), ())]
            workbooks_to_check[workbook.relative_to(delivery).as_posix()] = {
                "blankImages": blank_images, "labels": labels,
            }
        merged_labels(destination / f"{short_flex_date}{factory}条码标.pdf", label_order, indexed, stack)
        pack_ids = dict.fromkeys(line.transfer_id for line in selected if line.transfer_id not in reject_pack)
        (destination / f"{short_flex_date}{factory}Pack.txt").write_text(
            "".join(tid + "\n" for tid in pack_ids), encoding="utf-8", newline="\n")

    for number in (*batches, 0):
        name = batch_name(number) if number else DAILY
        subset = [line for line in lines if not number or line.batch == number]
        by_craft = defaultdict(lambda: [0, 0])
        for line in subset:
            count = line.units * (3 if is_triptych_3040(line) else 1)
            totals = by_craft[line.process or "未匹配工艺"]
            totals[0] += count
            if line.work_image is not None:
                totals[1] += count
        print_totals.extend((name, craft, expected, ready, expected - ready)
                            for craft, (expected, ready) in sorted(by_craft.items()))
        for folder in DELIVERY:
            (stage / "交付" / folder / name).mkdir(parents=True, exist_ok=True)
        for factory in FACTORIES:
            selected = [line for line in subset if line.factory == factory and line.transfer_id not in dispatch]
            if selected:
                write_factory(factory, name, selected)
        eight = [line for line in subset if line.eight and line.work_image is not None]
        if eight:
            template = get_template(roots, explicit, "8点半")
            if template is None:
                raise ValueError("缺少八点半原始订单模板，请在 --template 传入")
            destination = stage / "交付" / "8点半" / name / f"{short_preparation_date}八点半.xlsx"
            workbooks.eight_order(template, destination, preparation_date, eight)
        pending = [(line, "SKU 未匹配工厂") for line in subset if line.factory not in FACTORIES]
        if pending:
            write_order_issues(delivery / "待核对" / name / "待核对.csv", pending, "待核对")

    with (stage / "_local" / "印花数量.csv").open("w", newline="", encoding="utf-8-sig") as stream:
        writer = csv.writer(stream)
        writer.writerow(("批次", "工艺", "应出张数", "已出张数", "待补张数"))
        writer.writerows(print_totals)

    separate = defaultdict(list)
    for line in lines:
        if line.transfer_id in dispatch:
            separate[line.factory, dispatch[line.transfer_id]].append(line)
    for (factory, folder), selected in separate.items():
        write_factory(factory, folder, selected)
    return workbooks_to_check


def create_jobs(stage, destination, previous, numbers, worker):
    jobs = []
    for number in numbers:
        name = batch_name(number)
        raw = stage / "交付" / "烫画" / name / "烫画单张"
        files = sorted(raw.glob("*.png"), key=lambda file: file.name.lower())
        if not files:
            continue
        prior = previous / "_local" / "排版" / name if previous else None
        folder = stage / "_local" / "排版" / name
        folder.mkdir(parents=True)
        result_folder = folder / "成品"
        result_folder.mkdir()
        result = folder / "result.json"
        prior_inputs = ({path.name: path for path in
                         (previous / "交付" / "烫画" / name / "烫画单张").glob("*.png")}
                        if prior else {})
        unchanged = len(prior_inputs) == len(files) and all(
            file.name in prior_inputs and file_hash(file) == file_hash(prior_inputs[file.name]) for file in files
        )
        if unchanged and (prior / "result.json").is_file() and read_json(prior / "result.json").get("success"):
            copy_verified_layout(prior, result_folder, len(files))
            write_json(result, {"success": True, "reused": True, "completed": list(range(len(files)))})
        else:
            if worker is None:
                raise ValueError("有烫画印花，请用 --worker 指定用户提供的 worker.jsx")
            absolute = lambda path: (destination / path.relative_to(stage)).as_posix()
            payload = {
                "files": [{"path": absolute(file), "name": file.name} for file in files],
                "outputFolder": absolute(result_folder), "resultFile": absolute(result),
                "maxRows": 5, "savePsd": False,
            }
            code = "#target photoshop\nvar POD_JOB = " + json.dumps(payload, ensure_ascii=True) + ";\n"
            code += "$.evalFile(new File(" + json.dumps(worker.as_posix(), ensure_ascii=True) + "));\n"
            (folder / "job.jsx").write_text(code, encoding="ascii")
        jobs.append({"batch": number, "count": len(files)})
    return jobs


def copy_verified_layout(job, destination, count):
    report = job / "result.json"
    if not report.is_file():
        raise ValueError(f"请先在 Photoshop 执行 {job / 'job.jsx'}")
    result = read_json(report)
    if result.get("success") is not True or result.get("completed") != list(range(count)):
        raise ValueError(f"{job.parent.name}/{job.name} 的 Photoshop 排版完成数不符")
    source = job / "成品"
    pngs = sorted(source.glob("*.png"))
    if len(pngs) != (count + 9) // 10:
        raise ValueError(f"{job.name} 的排版 PNG 页数不符")
    for index, png in enumerate(pngs):
        expected = min(10, count - 10 * index)
        rows = (expected + 1) // 2
        size = (6732, rows * 3307 + (rows - 1) * 118)
        with Image.open(png) as preview:
            if preview.format != "PNG" or preview.size != size:
                raise ValueError(f"{job.name} 的 {png.name} 排版格式或尺寸不符")
            if preview.mode not in {"RGBA", "LA"}:
                raise ValueError(f"{png.name} 缺少透明背景")
            min_alpha, max_alpha = preview.getextrema()[-1]
            if min_alpha != 0 or max_alpha == 0:
                raise ValueError(f"{png.name} 需要可见印花和透明背景")
    return [Path(shutil.copyfile(png, destination / png.name)) for png in pngs]


def stage(args):
    destination = args.run.resolve()
    if destination.exists():
        raise ValueError("本次运行目录已存在，请使用新目录，或对现有目录执行 finalize")
    previous = args.previous_run.resolve() if args.previous_run else None
    state = read_json(previous / "_local" / "run.json") if previous else {}
    custom_library = getattr(args, "library_root", None)
    library_root = custom_library.absolute() if custom_library else configured_library(state)
    library = PrintLibrary(library_root)
    package_paths = list(dict.fromkeys(
        [Path(path) for path in state.get("packages", [])] + [complete_package(path.resolve()) for path in args.package]
    ))
    bundled_worker = Path(__file__).resolve().parents[1] / 'assets' / 'worker.jsx'
    worker = args.worker.resolve() if args.worker else bundled_worker if bundled_worker.is_file() else None
    if worker and not worker.is_file():
        raise ValueError(f"找不到 Photoshop worker：{worker}")
    explicit = {factory: Path(path) for factory, path in state.get("templates", {}).items()}
    for item in args.template:
        factory, separator, path = item.partition("=")
        if not separator or factory not in (*FACTORIES, "8点半") or not Path(path).is_file():
            raise ValueError("使用 --template '业务目录=模板.xlsx' 指定存在的模板")
        explicit[factory] = Path(path).resolve()
    prior_overrides = state.get("overrides", [])
    new_overrides = read_json(args.factory_overrides) if args.factory_overrides else []
    overrides = {
        tuple(item[key] for key in ("transferId", "sku", "fnsku")): item
        for item in (*prior_overrides, *new_overrides)
    }
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ExitStack() as stack:
        roots = [stack.enter_context(package_root(path)) for path in package_paths]
        lines = {}
        dates = set()
        numbers = set()
        shipping_manifest = None
        for root in roots:
            manifest = read_json(root / "批次说明.json")
            if "dispatch" in manifest:
                shipping_manifest = manifest["dispatch"]
                if len(roots) != 1 or previous:
                    raise ValueError("新的发货工作包独立处理，请只提供本次 ERP 工作包")
                if (shipping_manifest.get("mode") != "flat"
                    or not re.fullmatch(r"[a-f0-9-]{36}", shipping_manifest.get("exportId", ""))):
                    raise ValueError("ERP 发货工作包缺少有效的导出标识")
            business_date, batches, rows = read_work_package(root)
            dates.add(business_date)
            numbers.update(batches)
            for row in rows:
                if row.key() in lines and (lines[row.key()].batch, lines[row.key()].units) != (row.batch, row.units):
                    raise ValueError("两个 ERP 工作包对同一订单明细的批次或件数不一致")
                lines[row.key()] = row
        if len(dates) != 1 or not numbers:
            raise ValueError("每次处理一张业务日期，且 ERP 工作包须至少声明一批")
        flex_date = dates.pop()
        if state and flex_date != state["date"]:
            raise ValueError("上一份运行记录的业务日期与本批不同")
        legacy_factory_date = (shipping_manifest.get("factoryOrderDate")
                               if shipping_manifest and shipping_manifest.get("dateSource") != "flex" else None)
        if legacy_factory_date and (
            legacy_factory_date != shipping_manifest.get("preparedDate")
            or date.fromisoformat(legacy_factory_date).weekday() < 5
        ):
            raise ValueError("旧工作包的周末工厂下单日必须与备货日期一致")
        preparation_date = (getattr(args, "preparation_date", None) or legacy_factory_date
                            or state.get("preparationDate"))
        if preparation_date:
            preparation_date = date.fromisoformat(preparation_date).isoformat()
        else:
            preparation_date = datetime.now(timezone(timedelta(hours=8))).date().isoformat()
        if numbers != set(range(1, max(numbers) + 1)):
            raise ValueError("缺少更早批次 ERP 工作包，请找到第一批资料后接续")
        if max(numbers) > 1 and not previous:
            raise ValueError("补充批需使用第一批的运行目录接续首批图片和已完成排版")
        selected = sorted(lines.values(), key=lambda line: line.batch)
        needs_restoration = set(getattr(args, "needs_restoration", ()))
        unknown = needs_restoration - {line.sku for line in selected if line.process}
        if unknown:
            raise ValueError(f"需要调整的 SKU 不在本次印花明细内：{', '.join(sorted(unknown))}")
        if state and state.get("imagegenVersion") != IMAGEGEN_RULE:
            raise ValueError("首批使用旧印花流程，请用原始工作包重建首批后再接续")
        review_ids = apply_overrides(selected, overrides.values())
        dispatch_path = getattr(args, "separate_dispatch", None)
        configuration = read_json(dispatch_path) if dispatch_path else state.get("separateDispatch", [])
        separate_skus = getattr(args, "separate_sku", None)
        if separate_skus:
            configuration = [{"skus": separate_skus}]
        dispatch = dispatch_folders(selected, configuration)
        directory = Path(stack.enter_context(TemporaryDirectory(prefix=".sellerflex-", dir=destination.parent)))
        tree = directory / "run"
        tree.mkdir()
        gaps = []
        units = distribute_art(tree, previous, state, selected, args.artwork, gaps, library,
                               needs_restoration, dispatch)
        workbooks_to_check = create_deliveries(tree, flex_date, preparation_date, sorted(numbers), selected,
                                              roots, explicit, gaps, review_ids, stack, dispatch)
        jobs = create_jobs(tree, destination, previous, sorted(numbers), worker)
        write_json(tree / "_local" / "run.json", {
            "date": flex_date, "preparationDate": preparation_date, "packages": [str(path) for path in package_paths],
            "batches": sorted(numbers), "units": units, "jobs": jobs,
            "workbooksToCheck": workbooks_to_check,
            "overrides": list(overrides.values()),
            "separateDispatch": configuration,
            "shippingManifest": shipping_manifest,
            "templates": {factory: str(path) for factory, path in explicit.items()},
            "printNamingVersion": 2, "imagegenVersion": IMAGEGEN_RULE,
            "libraryRoot": str(library_root) if library_root is not None else None,
        })
        tree.rename(destination)
        return destination


def configured_library(state):
    return Path(state["libraryRoot"]) if state.get("libraryRoot") else None


def archive_path(run, state):
    if dispatch := state.get("shippingManifest"):
        created = datetime.fromisoformat(dispatch["createdAt"]).astimezone(timezone(timedelta(hours=8)))
        prepared = state["preparationDate"]
        if dispatch.get("factoryOrderDate"):
            label = f"工厂下单{prepared}"
        else:
            label = f"{prepared}补发" if prepared > state["date"] else "发货"
        return run / f"{state['date']}-{label}-{created:%H%M%S}-{dispatch['exportId'][:8]}-C组备货.zip"
    return run / f"{state['date'][2:].replace('-', '')}C组备货.zip"


def seed_art(root, craft, sku, png, source=None, fingerprint=None):
    if craft not in PROCESSES:
        raise ValueError(f"不支持的印花工艺：{craft}")
    file_part(sku)
    if source is not None and fingerprint is not None:
        raise ValueError("请只输入原图路径或 SHA-256 中的一项")
    library = PrintLibrary(root)
    return library.store(craft, sku, png, file_hash(source) if source is not None else fingerprint)


def archive_reviewed_run(run, state, library, approve_art, *, strict=False):
    entries = {}
    legacy_crafts = {}
    if strict and approve_art and any(not unit.get("craft") for unit in state["units"]):
        with ExitStack() as stack:
            for package in state["packages"]:
                root = stack.enter_context(package_root(Path(package)))
                _, _, lines = read_work_package(root)
                legacy_crafts.update((line.key(), line.process) for line in lines)
    for unit in state["units"]:
        key = tuple(unit["key"])
        craft = unit.get("craft", legacy_crafts.get(key))
        if not craft:
            continue
        if craft not in PROCESSES:
            raise ValueError(f"不支持的印花工艺：{craft}")
        legacy = unit.get("art", {})
        for item in unit.get("prints", [legacy]):
            if not (approve_art or item.get("approved")):
                continue
            sku = item.get("sku", key[1])
            file_part(sku)
            path = within(run, item.get("path", unit["path"]))
            expected = item.get("pngSha256")
            try:
                if expected and file_hash(path) != expected:
                    raise ValueError("待归档文件内容已变更")
            except (OSError, ValueError) as error:
                if strict:
                    raise
                print(f"印花库：{craft}/{sku}.png 无法归档：{error}", file=sys.stderr)
                continue
            if approve_art and item:
                item["approved"] = True
            entries[craft, sku, item.get("sourceSha256"), item.get("renderRule")] = path
    saved = 0
    for (craft, sku, fingerprint, render_rule), path in entries.items():
        try:
            library.store(craft, sku, path, fingerprint, render_rule=render_rule)
            saved += 1
        except ValueError as error:
            if strict:
                raise
            print(f"印花库：{craft}/{sku}.png 无法归档：{error}", file=sys.stderr)
        except OSError:
            if strict:
                raise
            library.warn("写入失败，本地交付 ZIP 已保留。")
            break
    return saved


def seed_run(run, library_root, approve_art):
    state = read_json(run / "_local" / "run.json")
    archive = archive_path(run, state)
    if not archive.is_file():
        raise ValueError("请提供已完成最终打包的运行目录")
    with ZipFile(archive) as source:
        if source.testzip() is not None:
            raise ValueError("此运行目录的原交付 ZIP 校验失败")
    return archive_reviewed_run(run, state, PrintLibrary(library_root or configured_library(state)), approve_art, strict=True)


def factory_label_units(row, factory):
    if factory == "高璐工厂" and row[14] is not None:
        return positive_int(row[14])
    columns = row[4:10] if factory == "石狮工厂" else row[8:9]
    return sum(int(qty) for qty in columns if type(qty) in (int, float) and qty > 0)


def verify_factory_images(path, factory, blank_images=()):
    from xml.etree import ElementTree

    with ZipFile(path) as archive:
        files = set(archive.namelist())
        available = set()
        if workbooks.IMAGE_PART in files:
            images = ElementTree.fromstring(archive.read(workbooks.IMAGE_PART))
            relations = ElementTree.fromstring(archive.read(workbooks.IMAGE_RELS))
            targets = {relation.get("Id"): relation.get("Target") for relation in relations}
            for item in images:
                props = item.find(f".//{workbooks.q(workbooks.XDR, 'cNvPr')}")
                blip = item.find(f".//{workbooks.q(workbooks.A, 'blip')}")
                if props is not None and blip is not None:
                    linked = targets.get(blip.get(workbooks.q(workbooks.R, "embed")))
                    if linked and workbooks.related_path(workbooks.IMAGE_PART, linked) in files:
                        available.add(props.get("name"))
    shishi = factory == "石狮工厂"
    book = load_workbook(path, read_only=True)
    expected_labels = []
    try:
        first_row = 10 if shishi else 5
        rows = book["画芯订单" if shishi else "订单明细"].iter_rows(
            min_row=first_row, max_col=10 if shishi else 15, values_only=True)
        for row_no, row in enumerate(rows, first_row):
            sku, fnsku = row[2:4] if shishi else row[6:8]
            if not isinstance(sku, str) or not isinstance(fnsku, str):
                continue
            quantities = row[4:10] if shishi else row[8:9]
            if not any(type(qty) in (int, float) and qty > 0 for qty in quantities):
                continue
            cells = (("B", row[1]),) if shishi else (("E", row[4]), ("F", row[5]))
            for column, cell in cells:
                if cell is None and f"{column}{row_no}" in blank_images:
                    continue
                match = re.search(r'DISPIMG\("([^"]+)"', str(cell))
                if match is None or match[1] not in available:
                    raise ValueError(f"备货单缺少可读取的嵌图：{path.name} {sku}")
            if shishi or "与第 1 幅同套，共用标签" not in str(row[13]):
                expected_labels.extend([fnsku] * factory_label_units(row, factory))
    finally:
        book.close()
    return expected_labels


def require_ready(run):
    delivery = run / "交付"
    state = read_json(run / "_local" / "run.json")
    batches = {batch_name(number) for number in state["batches"]}
    production = defaultdict(list)
    for picture in delivery.rglob("*.png"):
        relative = picture.relative_to(delivery)
        if len(relative.parts) > 1 and relative.parts[1] not in batches:
            production[picture.name].append(picture)
    for unit in state["units"]:
        for item in unit["prints"]:
            for name in item["names"]:
                factory_print = item.get("factoryPrint")
                if factory_print:
                    name = Path(name).with_suffix(factory_print.get("extension", ".png")).name
                    path = within(delivery, f"{factory_print['directory']}/{name}")
                    candidates = (path,) if path.is_file() else ()
                    digest = factory_print.get("sha256") or factory_print["pngSha256"]
                else:
                    candidates, digest = production[name], item["pngSha256"]
                if not any(file_hash(path) == digest for path in candidates):
                    raise ValueError(f"交付目录缺少或变更了生产印花：{name}")
    workbooks_to_check = state.get("workbooksToCheck")
    if workbooks_to_check is not None:
        for relative, expected in workbooks_to_check.items():
            path = within(delivery, relative)
            if not path.is_file():
                raise ValueError(f"交付目录缺少备货单：{path.name}")
            factory = PurePosixPath(relative).parts[0]
            all_labels = verify_factory_images(path, factory, set(expected["blankImages"]))
            labels = expected["labels"]
            if len(labels) == len(all_labels) and labels != all_labels:
                raise ValueError(f"备货单 FNSKU 顺序与暂存记录不一致：{path.name}")
            verify_factory_labels(path, state["date"], factory, labels)
        return
    expected_factories = {unit.get("factory") for unit in state["units"]}
    for factory in FACTORIES:
        directory = delivery / factory
        books = [path for path in directory.rglob("*.xlsx")
                 if path.relative_to(directory).parts[0] not in batches]
        if factory in expected_factories and not books:
            raise ValueError(f"交付目录缺少备货单：{factory}")
        for path in books:
            verify_factory_labels(path, state["date"], factory, verify_factory_images(path, factory))


def verify_factory_labels(workbook, flex_date, factory, expected):
    if not expected:
        return
    label_path = workbook.parent / (flex_date[2:].replace("-", "") + factory + "条码标.pdf")
    if not label_path.is_file():
        raise ValueError(f"交付目录缺少官方标签：{label_path.name}")
    with pdf.open(label_path) as labels:
        if len(labels) != len(expected) or any(
            code and code != fnsku.upper() for page, fnsku in zip(labels, expected)
            if (code := printed_fnsku(page)) is not None
        ):
            raise ValueError(f"官方标签的页数或 FNSKU 页序与备货单不一致：{label_path.name}")


def finalize(run, *, library_root=None, approve_art=False):
    run = run.resolve()
    state = read_json(run / "_local" / "run.json")
    delivery = run / "交付"
    for job in state["jobs"]:
        name = batch_name(job["batch"])
        source = run / "_local" / "排版" / name
        target = delivery / "烫画" / name / "烫画排版"
        target.mkdir(parents=True, exist_ok=True)
        layouts = copy_verified_layout(source, target, job["count"])
        daily = delivery / "烫画" / DAILY / "烫画排版"
        daily.mkdir(parents=True, exist_ok=True)
        for file in layouts:
            filename = file.name if state.get("shippingManifest") else f"{name}_{file.name}"
            shutil.copyfile(file, daily / filename)
    archive = archive_path(run, state)
    with TemporaryDirectory(prefix=".sellerflex-zip-", dir=run) as temporary:
        pending = Path(temporary) / archive.name
        with ZipFile(pending, "w", compression=ZIP_DEFLATED) as output:
            if state.get("shippingManifest"):
                dispatch = state["shippingManifest"]
                export_date = dispatch.get("exportDate") or datetime.fromisoformat(dispatch["createdAt"]).astimezone(
                    timezone(timedelta(hours=8))).date().isoformat()
                prepared = state["preparationDate"]
                output.writestr("发货说明.json", json.dumps({
                    **dispatch, "orderDate": state["date"], "exportDate": export_date,
                    "preparationDate": prepared, "preparedDate": prepared, "factoryOrderDate": prepared,
                    "supplement": not dispatch.get("factoryOrderDate") and prepared > state["date"],
                }, ensure_ascii=False, indent=2) + "\n")
            raw_batches = {batch_name(batch) for batch in state["batches"]}
            for path in sorted(delivery.rglob("*")):
                relative = path.relative_to(delivery)
                if relative.parts[0] == "烫画" and path.is_file() and path.suffix.lower() != ".png":
                    continue
                if state.get("shippingManifest") and len(relative.parts) > 1:
                    factory, group, *rest = relative.parts
                    if group in raw_batches:
                        continue
                    if group == DAILY:
                        if not rest:
                            continue
                        relative = Path(factory, *rest)
                output.write(path, relative)
        with ZipFile(pending) as output:
            if output.testzip() is not None:
                raise ValueError("交付 ZIP 自检失败")
        pending.replace(archive)
    library = PrintLibrary(library_root or configured_library(state))
    archive_reviewed_run(run, state, library, approve_art)
    if approve_art:
        write_json(run / "_local" / "run.json", state)
    return archive


def inspect_packages(packages):
    with ExitStack() as stack:
        for path in packages:
            root = stack.enter_context(package_root(path))
            business_date, batches, lines = read_work_package(root)
            for batch in sorted(batches):
                print(business_date, batch_name(batch))
                for line in lines:
                    if line.batch == batch:
                        print("\t".join((line.sku, line.fnsku, str(line.units), line.factory, line.process, line.review)))


def main():
    parser = ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    inspect = commands.add_parser("inspect")
    inspect.add_argument("package", type=Path, nargs="+")
    plan = commands.add_parser("preflight")
    plan.add_argument("package", type=Path)
    plan.add_argument("--library-root", type=Path, required=True)
    verify = commands.add_parser("require-ready")
    verify.add_argument("--run", type=Path, required=True)
    prepare = commands.add_parser("stage")
    prepare.add_argument("--package", type=Path, action="append", required=True)
    prepare.add_argument("--run", type=Path, required=True)
    prepare.add_argument("--previous-run", type=Path)
    prepare.add_argument("--preparation-date", metavar="YYYY-MM-DD",
                         help="指定工厂下单日，新工作包默认用运行时的香港当天")
    prepare.add_argument("--artwork", type=Path, action="append", default=[],
                         help="按完整 SKU 命名的 imagegen PNG 目录")
    prepare.add_argument("--needs-restoration", action="append", default=[], metavar="SKU",
                         help="指定必须重建印花的 SKU，跳过印花库中的旧图")
    prepare.add_argument("--worker", type=Path)
    prepare.add_argument("--factory-overrides", type=Path)
    dispatch_args = prepare.add_mutually_exclusive_group()
    dispatch_args.add_argument("--separate-sku", action="append", metavar="SKU",
                               help="将该完整 SKU 对应的订单单独发货，可重复指定")
    dispatch_args.add_argument("--separate-dispatch", type=Path,
                               help="指定自定义单独发货目录和 SKU 的 JSON")
    prepare.add_argument("--template", action="append", default=[])
    prepare.add_argument("--library-root", type=Path)
    archive = commands.add_parser("finalize")
    archive.add_argument("--run", type=Path, required=True)
    archive.add_argument("--library-root", type=Path)
    archive.add_argument("--approve-art", action="store_true")
    archive.add_argument("--allow-pending", action="store_true", help="兼容旧运行目录")
    seed = commands.add_parser("seed")
    seed.add_argument("--library-root", type=Path)
    seed.add_argument("--run", type=Path)
    seed.add_argument("--approve-art", action="store_true")
    seed.add_argument("--craft", choices=PROCESSES)
    seed.add_argument("--sku")
    seed.add_argument("--png", type=Path)
    origin = seed.add_mutually_exclusive_group()
    origin.add_argument("--source", type=Path)
    origin.add_argument("--source-sha256")
    args = parser.parse_args()
    try:
        if args.command == "inspect":
            inspect_packages(args.package)
        elif args.command == "preflight":
            print(json.dumps(preflight(args.package, args.library_root), ensure_ascii=False, indent=2))
        elif args.command == "require-ready":
            require_ready(args.run)
            print("出单状态检查通过")
        elif args.command == "stage":
            print(stage(args))
        elif args.command == "finalize":
            if not args.allow_pending:
                require_ready(args.run)
            print(finalize(args.run, library_root=args.library_root, approve_art=args.approve_art))
            gaps = args.run / "_local" / "素材缺项.csv"
            if gaps.is_file():
                print(f"本次存在素材缺项，已出包，详见 {gaps.resolve()}", file=sys.stderr)
        elif args.run is not None:
            if any((args.craft, args.sku, args.png, args.source, args.source_sha256)):
                raise ValueError("历史运行目录与单张印花入库参数请分开使用")
            print(f"已归档 {seed_run(args.run, args.library_root, args.approve_art)} 个印花版本")
        else:
            if not all((args.craft, args.sku, args.png)) or args.approve_art:
                raise ValueError("单张入库需要 --craft、--sku 和 --png")
            print(seed_art(args.library_root, args.craft, args.sku, args.png, args.source, args.source_sha256))
    except (ValueError, KeyError, OSError) as error:
        print(error, file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
