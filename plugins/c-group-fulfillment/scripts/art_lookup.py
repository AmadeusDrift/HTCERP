"""Batch filename search and independent print verification for the shared artwork archive."""

from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile, gettempdir
from time import monotonic, perf_counter, time

from PIL import Image

from print_library import RECORD, artwork_hash


IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".psd", ".psb"}
CACHE_SECONDS = 3600
TSHIRT_SIZE_SKU = re.compile(r"(HUC\.(?:TX|NVTX)-(?:WHITE|BLACK|BIACK)-JIT-\d+)-(?:X{0,2}S|M|X{0,6}L|\d{1,2}XL)")
PRINT_TRIPTYCH_SKU = re.compile(r"(HUC\.SLFBHHX-(3030|3040)-JIT-(\d+))(?:-([123]))?")
FRAMED_TRIPTYCH_SKU = re.compile(r"(HUC\.(?:SLNKH|SLNKFBH)-1624-JIT-\d+)-([ABC])")
# These ERP designs were checked against the original left, center and right artwork.
TRIPTYCH_3040_ARCHIVE = {
    "01533": ("01532", "temu__034_A"),
    "01748": ("01747", "temu__195_B"),
    "01785": ("01784", "temu__216_A"),
    "01786": ("01785", "temu__216_B"),
    "01847": ("01846", "已出单裂变__15_读书女子右"),
    "01848": ("01847", "已出单裂变__16_读书女子中"),
}


@dataclass
class Index:
    items: dict
    directories: int
    files: int
    issues: list
    duration: float
    created_at: float


@dataclass(frozen=True)
class LookupAlias:
    stem: str
    method: str
    panel: str | None = None
    whole_triptych: bool = False
    old_sku: str | None = None
    parent_parts: tuple = ()


_indexes = {}


def key(value):
    return value.strip().casefold()


def scan_branch(root):
    matches = defaultdict(list)
    issues = []
    directories = 0
    files = 0
    for directory, _, filenames in os.walk(root, onerror=lambda exc: issues.append(str(exc))):
        directories += 1
        for filename in filenames:
            stem, suffix = os.path.splitext(filename)
            if suffix.lower() in IMAGE_SUFFIXES:
                matches[key(stem)].append(Path(directory) / filename)
                files += 1
    return matches, directories, files, issues


def cache_path(root):
    identity = sha256(str(root).casefold().encode("utf-8")).hexdigest()
    return Path(gettempdir()) / "htc-cgroup-print-index-v1" / f"{identity}.json.gz"


def read_index_cache(root, clock):
    try:
        with gzip.open(cache_path(root), "rt", encoding="utf-8") as stream:
            record = json.load(stream)
        age = time() - record["created"]
        if age < 0 or age > CACHE_SECONDS:
            return None
        items = {}
        for sku, files in record["items"].items():
            paths = [Path(file) for file in files]
            if any(path.anchor or ".." in path.parts for path in paths):
                return None
            items[sku] = [root / file for file in paths]
        return Index(items, record["directories"], record["files"], [], record["duration"], clock - age)
    except (OSError, EOFError, KeyError, TypeError, ValueError):
        return None


def write_index_cache(root, index):
    target = cache_path(root)
    staged = None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=target.parent, suffix=".tmp", delete=False) as stream:
            staged = Path(stream.name)
        record = {"created": time(), "directories": index.directories, "files": index.files,
                  "duration": index.duration, "items": {
                      sku: [path.relative_to(root).as_posix() for path in files]
                      for sku, files in index.items.items()
                  }}
        with gzip.open(staged, "wt", encoding="utf-8", compresslevel=3) as stream:
            json.dump(record, stream, ensure_ascii=False, separators=(",", ":"))
        os.replace(staged, target)
    except OSError:
        pass
    finally:
        if staged:
            try:
                staged.unlink(missing_ok=True)
            except OSError:
                pass


def load_index(root, refresh):
    root = root.resolve()
    now = monotonic()
    index = _indexes.get(root)
    if not refresh and index is not None and now - index.created_at <= CACHE_SECONDS:
        return index, True
    if not refresh:
        if index := read_index_cache(root, now):
            return index, True

    started = perf_counter()
    items = defaultdict(list)
    with os.scandir(root) as it:
        branches = []
        files = 0
        for entry in it:
            if entry.is_dir(follow_symlinks=False):
                branches.append(Path(entry.path))
            elif entry.is_file(follow_symlinks=False):
                stem, suffix = os.path.splitext(entry.name)
                if suffix.lower() in IMAGE_SUFFIXES:
                    items[key(stem)].append(Path(entry.path))
                    files += 1
    directories, issues = 1, []
    with ThreadPoolExecutor(max_workers=6) as pool:
        for branch, count_dirs, count_files, errors in pool.map(scan_branch, branches):
            for sku, paths in branch.items():
                items[sku].extend(paths)
            directories += count_dirs
            files += count_files
            issues.extend(errors)
    index = Index(items, directories, files, issues, perf_counter() - started, monotonic())
    if len(_indexes) >= 4 and root not in _indexes:
        _indexes.pop(next(iter(_indexes)))
    _indexes[root] = index
    if not index.issues and root.drive.startswith("\\\\"):
        write_index_cache(root, index)
    return index, False


def candidate_rank(path, root):
    relative = path.relative_to(root).as_posix()
    subfolders = relative.rsplit("/", 1)[0] if "/" in relative else ""
    listed_work = any(word in subfolders for word in ("出单", "订单印花", "印花单张", "打印稿"))
    return (not listed_work, path.suffix.casefold() != ".png", len(path.parts), relative.casefold())


def lookup_aliases(request):
    sku = request["sku"].upper()
    craft = request.get("craft")
    if craft in (None, "烫画") and (shirt := TSHIRT_SIZE_SKU.fullmatch(sku)):
        yield LookupAlias(shirt[1], "T恤父SKU")
        if shirt[1].startswith(("HUC.NVTX-BIACK-", "HUC.NVTX-BLACK-")):
            other_color = "BLACK" if "-BIACK-" in shirt[1] else "BIACK"
            style, _, tail = shirt[1].split("-", 2)
            yield LookupAlias(f"{style}-{other_color}-{tail}", "T恤父SKU")
        return
    if craft not in (None, "帆布画"):
        return
    if print_sku := PRINT_TRIPTYCH_SKU.fullmatch(sku):
        parent, size, number, position = print_sku.groups()
        panel_index = int(position) - 1 if position else None
        panel = "左中右"[panel_index] if panel_index is not None else None
        if panel is not None:
            yield LookupAlias(f"{parent}-{'ABC'[panel_index]}", "三联分幅编号", panel)
            yield LookupAlias(parent, "三联整套图", panel, whole_triptych=True)
        if size == "3040" and (archive := TRIPTYCH_3040_ARCHIVE.get(number)):
            old_number, original_name = archive
            old_sku = f"HUC.SLNKH-1624-川IT-{old_number}"
            yield LookupAlias(original_name, "三联旧编号原稿", panel, whole_triptych=True,
                              old_sku=old_sku, parent_parts=("三联画", "三联成品"))
            yield LookupAlias(old_sku, "三联旧编号", panel, whole_triptych=True, old_sku=old_sku)
    elif framed_sku := FRAMED_TRIPTYCH_SKU.fullmatch(sku):
        parent, position = framed_sku.groups()
        yield LookupAlias(parent, "三联整套图", "左中右"["ABC".index(position)], whole_triptych=True)


def workflow_candidates(root, sku):
    code = sku.upper()
    if match := re.fullmatch(r"HUC\.DKH-JIT-2020-(\d+)", code):
        base = root / "多画框2030/多框画20和30-SKU命名图片" / f"HUC.DKH-JIT-{match[1]}"
    elif match := re.fullmatch(r"HUC\.FXJP-JIT-(?:GD|RG)-(\d+)", code):
        base = (root / "军牌类目图/彩色军牌_HTC父子体结果_20261126_v1/03_SKU命名图片"
                / f"HUC.FXJP-JIT-{match[1]}")
    elif re.fullmatch(r"HUC\.WKH-JIT-\d+", code):
        base = root / "WKH.新/input/03_SKU命名图片"
    else:
        return []
    file = base / f"{code}.png"
    return [file] if file.is_file() else []


def file_spec(image, request):
    craft = request.get("craft")
    ratio = request.get("ratio")
    low, high = image.getchannel("A").getextrema()
    if high == 0:
        return False, "没有可见印花"
    if craft == "帆布画" and ratio:
        w, h = ratio
        scale = min(image.width // w, image.height // h)
        ok = low == 255 and scale * h >= 1200 and scale * w >= image.width * .98 and scale * h >= image.height * .98
        return ok, None if ok else f"需满足帆布画 {w}:{h}、长边至少 1200 像素及满版要求"
    if request.get("full_bleed"):
        ok = low == 255 and min(image.size) / max(image.size) >= .98
        return ok, None if ok else "需为方形满版印花"
    if craft in {"UV", "烫画", "水晶标"}:
        ok = low == 0 or request["sku"].upper().startswith("HUC.BGMP-JIT-")
        return ok, None if ok else "缺少透明背景"
    return None, None


def inspect_file(path, request, *, deduplicate=False):
    item = {"路径": str(path), "格式": path.suffix.lower().lstrip(".")}
    if item["格式"] in {"psd", "psb"}:
        return {**item, "状态": "需另核使用场景", "说明": "分层工程文件"}
    try:
        with Image.open(path) as raw:
            item["像素"] = list(raw.size)
            dpi = raw.info.get("dpi")
            if isinstance(dpi, tuple) and all(isinstance(value, (int, float)) for value in dpi):
                item["PPI"] = [round(value, 2) for value in dpi]
            if raw.format != "PNG":
                return {**item, "状态": "需另核使用场景", "说明": "非 PNG，可能是展示图或旧印花"}
            image = raw.convert("RGBA")
            record = raw.info.get(RECORD)
            digest = artwork_hash(image, raw.info.get("icc_profile")) if deduplicate or record else None
            if deduplicate:
                item["_image_digest"] = digest
            ok, explanation = file_spec(image, request)
            if ok is False:
                return {**item, "状态": "规格不符", "说明": explanation}
            if record and ok and request.get("source_sha256"):
                try:
                    meta = json.loads(record)
                    expected = dict(version=1, sku=request["sku"], craft=request["craft"],
                                    sourceSha256=request["source_sha256"], renderRule=request["render_rule"],
                                    artSha256=digest)
                    if meta == expected:
                        return {**item, "状态": "源图和规则已验证"}
                except (TypeError, ValueError):
                    pass
            return {**item, "状态": "规格符合，待核画面" if ok else "待核画面与规格"}
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        return {**item, "状态": "文件无法读取", "说明": str(exc)}


def find_prints(root, requests, *, refresh=False, filenames_only=False, subdirectories=(), direct=False):
    started = perf_counter()
    root = root.resolve()
    scopes = []
    scope_errors = []
    for relative in subdirectories:
        part = Path(relative)
        if part.anchor or ".." in part.parts:
            raise ValueError(f"定向目录应位于查找根目录下：{relative}")
        try:
            scope = (root / part).resolve()
        except OSError as exc:
            scope_errors.append(f"{root / part}：{exc}")
            continue
        if root not in scope.parents:
            raise ValueError(f"定向目录应位于查找根目录下：{relative}")
        scopes.append(scope)
    unique_scopes = set(scopes if subdirectories else [root])
    scopes = sorted(scope for scope in unique_scopes if unique_scopes.isdisjoint(scope.parents))
    data = []
    for scope in scopes:
        try:
            data.append(load_index(scope, refresh))
        except OSError as exc:
            scope_errors.append(str(exc))
    if not data:
        raise ValueError("没有可读取的查找目录：" + "、".join(scope_errors))
    issues = scope_errors + [issue for index, _ in data for issue in index.issues]
    results = []
    hits = 0
    exact_hits = 0
    alias_hits = 0
    verified = 0
    qualified = 0
    exact_candidates = 0
    for request in requests:
        sku = request["sku"]
        matches = {path for index, _ in data for path in index.items.get(key(sku), ())}
        if direct:
            matches.update(workflow_candidates(root, sku))
        paths = dict.fromkeys(sorted(matches, key=lambda path: candidate_rank(path, root)))
        for alias in lookup_aliases(request):
            alternatives = {path for index, _ in data for path in index.items.get(key(alias.stem), ())}
            for path in sorted(alternatives, key=lambda path: candidate_rank(path, root)):
                if alias.parent_parts and path.parent.parts[-len(alias.parent_parts):] != alias.parent_parts:
                    continue
                paths.setdefault(path, alias)

        candidates = []
        exact_states = set()
        image_groups = {}
        for path, alias in paths.items():
            if filenames_only:
                candidate = {"路径": str(path), "状态": "同 SKU 文件名"}
            else:
                spec_request = {} if alias and alias.whole_triptych else request
                candidate = inspect_file(path, spec_request, deduplicate=len(paths) > 1)
            if digest := candidate.pop("_image_digest", None):
                candidate["画面组"] = image_groups.setdefault(digest, len(image_groups) + 1)
            if alias:
                candidate.update({"匹配方式": alias.method, "匹配编号": path.stem})
                if alias.panel:
                    candidate["分幅"] = alias.panel
                if alias.old_sku:
                    candidate["旧编号"] = alias.old_sku
                if filenames_only:
                    candidate["状态"] = "别名文件名候选"
                elif candidate["状态"] != "文件无法读取":
                    candidate["状态"] = "别名候选，待核画面与规格"
            else:
                candidate["匹配方式"] = "完整SKU"
                exact_states.add(candidate["状态"])
            candidates.append(candidate)
        hits += bool(paths)
        exact_hits += bool(matches)
        alias_hits += len(paths) > len(matches)
        exact_candidates += len(matches)
        source_verified = "源图和规则已验证" in exact_states
        verified += source_verified
        qualified += bool(exact_states & {"源图和规则已验证", "规格符合，待核画面"})
        if source_verified:
            artwork_status = "源图和规则已验证"
        elif candidates:
            artwork_status = "待核对候选"
        else:
            artwork_status = "归档未查全" if issues else "未找到候选"
        result = {"SKU": sku, "候选": candidates, "素材状态": artwork_status}
        if image_groups:
            result["不同PNG画面数"] = len(image_groups)
        if request.get("craft"):
            result.update({"工艺": request["craft"], "ERP源图": request.get("source_path")})
        if ratio := request.get("ratio"):
            result["生产比例"] = f"{ratio[0]}:{ratio[1]}"
        results.append(result)
    return {"目录": str(root), "查找范围": [str(scope) for scope in scopes], "按品类目录规则直查": direct,
            "索引图片数": sum(index.files for index, _ in data),
            "索引目录数": sum(index.directories for index, _ in data),
            "扫描秒数": round(sum(index.duration for index, reused in data if not reused), 3),
            "本次秒数": round(perf_counter() - started, 3),
            "索引年龄秒": round(max(monotonic() - index.created_at for index, _ in data), 3),
            "复用索引": all(reused for _, reused in data),
            "查找完整": not issues, "目录读取错误": issues[:10], "目录读取错误数": len(issues),
            "查询SKU": len(requests), "命中印花SKU": hits, "完整SKU命中": exact_hits,
            "别名命中SKU": alias_hits, "同名候选文件": exact_candidates,
            "规格符合SKU": None if filenames_only else qualified,
            "源图验证SKU": None if filenames_only else verified, "结果": results}
