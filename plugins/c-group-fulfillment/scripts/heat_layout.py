"""Layout and preflight for Gao Lu T-shirt transfers."""

from collections import defaultdict
from itertools import groupby
import math
import re
import warnings

from PIL import Image, ImageDraw, ImageFont, ImageOps


PPI = 300
ROLL = 580
LENGTH = 2000
GAP = 20
TODAY_AREA = {"widthMm": 280, "heightMm": 280}
SHIRT = re.compile(r"^(HUC\.?(?:NVTX|TX)|HUBTX)-([A-Z]+)-", re.I)
SIZE = re.compile(r"-(XS|S|M|L|XL|X{2,8}L|[2-8]XL)$", re.I)
COLORS = {"BLACK": "黑色", "BIACK": "黑色", "HEI": "黑色", "WHITE": "白色", "BAI": "白色"}


def heat_order(line):
    shirt = SHIRT.match(line.sku)
    size_match = SIZE.search(line.sku)
    if shirt is None or size_match is None:
        raise ValueError("无法按 SKU 确认烫画 T 恤的男段、女段或尺码")
    prefix, color_code = shirt.groups()
    women = prefix.upper().endswith("NVTX")
    size = size_match[1].upper()
    if size[0].isdigit():
        size = "X" * int(size[0]) + "L"
    size_rank = {"XS": 0, "S": 1, "M": 2, "L": 3}.get(size, 3 + size.count("X"))
    color = COLORS.get(color_code.upper(), color_code.upper())
    title = "女士T恤" if women else "短T恤"
    name = f"{'女段' if women else '男段'} {size} {title}（{color}）"
    return women, size_rank, name


def px(mm):
    return round(mm * PPI / 25.4)


def print_area(line):
    area = line.heat_print_area if line.heat_print_area is not None else TODAY_AREA
    if not isinstance(area, dict):
        raise ValueError("ERP 烫画印花区域必须有宽和高")
    width, height = (area.get(key) for key in ("widthMm", "heightMm"))
    if any(type(n) not in (int, float) or not math.isfinite(n) or n <= 0 for n in (width, height)):
        raise ValueError("ERP 烫画印花区域必须有有效的毫米宽高")
    if width > ROLL or height > LENGTH:
        raise ValueError("烫画印花区域超过 58 cm × 200 cm")
    return max(1, px(width)), max(1, px(height))


def ordered_pieces(entries, start):
    groups = defaultdict(list)
    ordered = sorted(entries, key=lambda entry: (*entry[2], entry[0].fnsku))
    for line, unit, sort in ordered:
        groups[(sort, line.sku, line.fnsku, line.price)].append((line, unit, sort))
    for rows in groups.values():
        for line, unit, sort in rows:
            w, h = print_area(line)
            for name in unit["names"]:
                yield {"id": f"{start:03d}", "key": list(line.key()), "group": sort[2],
                       "segment": list(sort[:2]), "name": name, "width": w, "height": h}
                start += 1


def heat_rows(pieces):
    sheet_width, gap = px(ROLL), px(GAP)
    for _, group in groupby(pieces, key=lambda piece: piece["segment"]):
        row = []
        for piece in group:
            if row and (len(row) == 2 or row[0]["width"] + gap + piece["width"] > sheet_width):
                yield row
                row = []
            row.append(piece)
        if row:
            yield row


def heat_pages(pieces):
    sheet_width, limit, gap = px(ROLL), px(LENGTH), px(GAP)
    pages = [{"width": sheet_width, "height": 0, "pieces": []}]
    row_number = 0
    for row in heat_rows(pieces):
        page = pages[-1]
        height = max(piece["height"] for piece in row)
        y = page["height"] + (gap if page["pieces"] else 0)
        if y + height > limit:
            page = {"width": sheet_width, "height": 0, "pieces": []}
            pages.append(page)
            row_number = y = 0
        row_number += 1
        x = 0
        for col, piece in enumerate(row):
            page["pieces"].append({**piece, "board": len(pages), "row": row_number, "col": col, "x": x, "y": y})
            x += piece["width"] + gap
        page["height"] = y + height
    return pages


def save_print_single(source, target, width, height):
    with Image.open(source) as raw:
        image = raw.convert("RGBA")
        profile = raw.info.get("icc_profile")
    bounds = image.getchannel("A").getbbox()
    if bounds is None:
        raise ValueError(f"烫画单张无可见图案：{source.name}")
    artwork = ImageOps.contain(image.crop(bounds), (max(1, width - 4), max(1, height - 4)),
                               Image.Resampling.LANCZOS)
    output = Image.new("RGBA", (width, height))
    output.paste(artwork, ((width - artwork.width) // 2, (height - artwork.height) // 2))
    output.save(target, format="PNG", dpi=(PPI, PPI), icc_profile=profile)


def proof(image, layout, output, page):
    width = 950
    scale = width / layout["width"]
    height = round(layout["height"] * scale)
    rows = [list(row) for _, row in groupby(layout["pieces"], key=lambda piece: piece["row"])]
    band = 44
    canvas = Image.new("RGB", (width + 40, height + len(rows) * band + 65), "white")
    artwork = image.resize((width, height), Image.Resampling.LANCZOS)
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 15)
    draw.text((20, 13), f"高璐烫画 P{page}  ·  58 cm 宽  ·  拣货校稿", fill="#202938", font=font)
    starts = [round(row[0]["y"] * scale) for row in rows] + [height]
    for i, row in enumerate(rows):
        top = 49 + starts[i] + i * band
        section = artwork.crop((0, starts[i], width, starts[i + 1]))
        canvas.paste(section, (20, top + band), section.getchannel("A"))
        for piece in row:
            x = 20 + round(piece["x"] * scale)
            right, bottom = x + round(piece["width"] * scale) - 1, top + band + round(piece["height"] * scale) - 1
            draw.rectangle((x, top, right, top + band - 1), fill="#f0f5fc")
            draw.rectangle((x, top + band, right, bottom), outline="#92a4b6")
            draw.text((x + 5, top + 2), f'{piece["id"]}  {piece["group"]}', fill="#0b3c70", font=font)
            draw.text((x + 5, top + 22), piece["key"][1], fill="#0b3c70", font=font)
    output.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(output, quality=92)


def check_heat_board(file, layout, placements, proof_path, page, *, top_aligned=False):
    expected = layout["pieces"]
    if [(p["id"], p["name"]) for p in placements] != [(p["id"], p["name"]) for p in expected]:
        raise ValueError(f"烫画 P{page} 的拣货编号或图片顺序不符")
    with warnings.catch_warnings():
        # A planned 58 cm roll at 300 ppi can exceed Pillow's warning threshold.
        warnings.filterwarnings("ignore", category=Image.DecompressionBombWarning)
        image = Image.open(file)
    with image as png:
        if png.format != "PNG" or png.mode != "RGBA" or png.size != (layout["width"], layout["height"]):
            raise ValueError(f"烫画 P{page} 的透明 PNG 尺寸不符")
        density = png.info.get("dpi", ())
        if len(density) != 2 or any(abs(value - PPI) > 0.1 for value in density):
            raise ValueError(f"烫画 P{page} 的分辨率应为 300 ppi")
        alpha = png.getchannel("A")
        if alpha.getextrema()[0] != 0:
            raise ValueError(f"烫画 P{page} 缺少透明背景")
        for piece, placement in zip(expected, placements, strict=True):
            left, top, right, bottom = placement["bounds"]
            x, y, w, h = (piece[k] for k in ("x", "y", "width", "height"))
            if not (x <= left < right <= x + w and y <= top < bottom <= y + h):
                raise ValueError(f'烫画 P{page} 拣货编号 {piece["id"]} 超出印花区域')
            if top_aligned and top != y:
                raise ValueError(f'烫画 P{page} 拣货编号 {piece["id"]} 未对齐顶边')
            bounds = alpha.crop((x, y, x + w, y + h)).getbbox()
            if bounds != (left - x, top - y, right - x, bottom - y):
                raise ValueError(f'烫画 P{page} 拣货编号 {piece["id"]} 的实际印花位置与 Photoshop 记录不符')
            alpha.paste(0, (left, top, right, bottom))
        if alpha.getbbox() is not None:
            raise ValueError(f"烫画 P{page} 的留缝或空白格出现了印花")
        if proof_path is not None:
            proof(png, layout, proof_path, page)
