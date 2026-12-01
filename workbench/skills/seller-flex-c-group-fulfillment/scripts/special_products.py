from dataclasses import replace
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re


FRAME_RULE = "with-frame-v1"
IMAGEGEN_RULE = "imagegen-print-v1"


def canvas_ratio(line):
    if line.process != "帆布画":
        return None
    for field in (line.product_name, line.spec, line.sku):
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
