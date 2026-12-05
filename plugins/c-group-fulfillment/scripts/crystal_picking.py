"""The pick order shared by Gao Lu artwork, stock workbooks and official labels."""

from collections import defaultdict
from itertools import groupby
import re


# Compatibility names for ERP rows that still carry marketplace titles or older wording.
PRODUCT_NAMES = {
    "FXJP": "方形军牌", "YXJP": "圆形军牌", "DFLYH": "多分离药盒", "MNZDJ": "迷你折叠镜",
}
NAME_ALIASES = {"多分类药盒": "多分离药盒"}
COLORS = {
    "HEI": "黑色", "BLACK": "黑色", "YIN": "银色", "SILVER": "银色",
    "BAI": "白色", "WHITE": "白色", "LV": "绿色", "GREEN": "绿色", "LAN": "蓝色",
    "BLUE": "蓝色", "BL": "蓝色", "FEN": "粉色", "PINK": "粉色", "RG": "玫瑰金", "GD": "金色",
}
COLOR_NAMES = {color.removesuffix("色"): color for color in COLORS.values()} | {color: color for color in COLORS.values()}
FIRST_GROUPS = ("方形军牌（银色）", "方形军牌（黑色）", "圆形军牌（银色）", "圆形军牌（黑色）")


def group_name(line):
    code, *variants = line.sku.upper().replace(".", "").split("-")
    title = str(line.product_name or "").strip()
    color = None
    match = re.search(r"\s*[（(]([^）)]+)[）)]$", title)
    if match:
        color = COLOR_NAMES.get(match[1].strip())
        if color or re.fullmatch(r"[\u3400-\u9fff]{1,6}色", match[1].strip()):
            color = color or match[1].strip()
            title = title[:match.start()].strip()
    for part in variants:
        if part.isdecimal():
            break
        if part in COLORS:
            color = COLORS[part]
            break
    if not re.search(r"[\u3400-\u9fff]", title):
        title = PRODUCT_NAMES.get(code.removeprefix("HUC"), title or code)
    title = NAME_ALIASES.get(title, title)
    title = " ".join(title.split())
    return f"{title}（{color}）" if color else title


def order_entries(entries):
    groups = defaultdict(list)
    # FNSKU is the original Gao Lu stock-sheet order within each product/color.
    for entry in sorted(entries, key=lambda item: item["key"][2]):
        groups[entry["group"]].append(entry)
    titles = list(dict.fromkeys((*FIRST_GROUPS, *groups)))
    for title in titles:
        # Keep every contribution to the same stock row adjacent, even when several
        # transfers share its SKU and FNSKU.
        details = defaultdict(list)
        for entry in groups.get(title, ()):
            details[entry["detail"]].append(entry)
        for rows in details.values():
            yield from rows


def pick_range(pieces):
    first, last = pieces[0]["id"], pieces[-1]["id"]
    return first if first == last else f"{first}-{last}"


def location(pieces):
    locations = [list(group) for _, group in groupby(pieces, key=lambda p: p["position"])]
    if len(locations) == 1:
        return locations[0][0]["position"]
    return "\n".join(f'{items[0]["position"]}（{pick_range(items)}）' for items in locations)
