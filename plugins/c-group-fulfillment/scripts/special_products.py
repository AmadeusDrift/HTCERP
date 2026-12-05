from dataclasses import replace
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re


FRAME_RULE = "with-frame-v1"
IMAGEGEN_RULE = "imagegen-print-v1"
FULL_BLEED_UV_RULE = "imagegen-print-v1-uv-square-full-bleed"


def full_bleed_uv(craft, sku):
    return craft == "UV" and re.match(r"HUC\.?(?:WKH-JIT-|DKH-JIT-2020-)", sku, re.IGNORECASE) is not None


def print_rule(line, ratio):
    if full_bleed_uv(line.process, line.sku):
        return FULL_BLEED_UV_RULE
    return IMAGEGEN_RULE if ratio is None else f"{IMAGEGEN_RULE}-{ratio[0]}x{ratio[1]}"


def shishi_3030_panel(sku):
    return re.fullmatch(r"(HUC\.SLFBHHX-3030-JIT-[^-]+)(?:-([123]))?", sku, re.IGNORECASE)


def is_shishi_triptych_3030(line):
    match = shishi_3030_panel(line.sku)
    return (line.factory == "石狮工厂" and line.process == "帆布画"
            and match is not None and match[2] is None)


def is_print_triptych(line):
    return is_shishi_triptych_3030(line) or is_triptych_3040(line)


def canvas_ratio(line):
    if is_shishi_triptych_3030(line):
        return (1, 1)
    if line.process != "帆布画":
        return None
    fields = (line.product_name, line.spec, line.sku)
    if line.factory == "石狮工厂":
        # Prefer the ERP specification and ignore the artwork sequence after -JIT-.
        sku_size = re.split(r"-JIT(?:-|$)", line.sku, maxsplit=1, flags=re.IGNORECASE)[0]
        fields = (line.spec, line.product_name, sku_size)
    for field in fields:
        for size, ratio in ((r"30[\s×xX*＊✕-]*40", (3, 4)), (r"16[\s×xX*＊✕-]*24", (2, 3))):
            if field is not None and re.search(rf"(?<!\d){size}(?!\d)", str(field)):
                return ratio
    return None


def shishi_reference_prices():
    path = os.environ.get("SELLER_FLEX_SHISHI_PRICES")
    if not path:
        return {}
    prices = json.loads(Path(path).read_text(encoding="utf-8-sig"))
    if not isinstance(prices, dict) or any(
        key not in set("EFGHIJ") or type(value) not in (int, float) or not math.isfinite(value) or value < 0
        for key, value in prices.items()
    ):
        raise ValueError("石狮参考单价 JSON 须以 E–J 列号为键，填有效非负数值")
    return prices


def is_triptych_3040(line):
    name = re.sub(r"[\s×xX*]", "", line.product_name or "")
    return line.eight and line.process == "帆布画" and (
        "SLFBHHX-3040-" in line.sku.upper() or ("三联" in name and "3040" in name)
    )


def needs_frame(line):
    name = line.product_name or ""
    return line.process in {"UV", "帆布画"} and any(word in name for word in ("伪框", "伪画框", "多框画", "多框"))


def panel_skus(line):
    return tuple(f"{line.sku}-{position}" for position in (1, 2, 3))


def panel_orders(line):
    identity = "\0".join(line.key()).encode("utf-8")
    token = sha256(identity).hexdigest()[:10].upper()
    for position, (sku, image) in enumerate(zip(panel_skus(line), line.panel_art), 1):
        label_note = "本套在此行核对标签" if position == 1 else "与第 1 幅同套，共用标签"
        note = " ".join(filter(None, (line.note, f"3040 三联同包 {line.sku}，第 {position} 幅；{label_note}")))
        yield replace(line, sku=sku, work_image=image, note=note, price=line.price if position == 1 else 0,
                      panel_order=f"{token}-{position}")
