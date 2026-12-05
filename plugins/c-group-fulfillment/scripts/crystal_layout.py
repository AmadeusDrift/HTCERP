"""Pack physical-size crystal transfers and verify Illustrator production boards."""

from collections import defaultdict
from itertools import combinations
import json
import math
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFont
import pymupdf

from print_library import file_hash
from crystal_picking import order_entries, pick_range


WIDTH, HEIGHT, GAP, MARGIN = 270, 390, 4, 4
POINTS_PER_MM = 72 / 25.4
SKU_FONT_PT = 7.5
HEADER_FONT_PT = 11
HEADER_HEIGHT = 9
FONT_ROOT = Path('C:/Windows/Fonts')
SCRIPT = Path(__file__).with_suffix('.jsx')


def fit(alpha, limits):
    def positive(key):
        val = limits.get(key)
        if type(val) not in (int, float) or not math.isfinite(val) or val <= 0:
            raise ValueError(f'水晶标规格缺少有效的 {key}')
        return val

    width, height = alpha.size
    mode = limits.get('mode') if isinstance(limits, dict) else None
    if mode == 'box':
        scale = min(positive('widthMm') / width, positive('heightMm') / height)
    elif mode == 'height':
        scale = positive('mm') / height
    elif mode == 'longest':
        scale = positive('mm') / max(width, height)
    elif mode == 'circle':
        radius = 0
        for y in range(height):
            bounds = alpha.crop((0, y, width, y + 1)).getbbox()
            if bounds:
                dx = max(abs(bounds[0] - width / 2), abs(bounds[2] - width / 2))
                dy = max(abs(y - height / 2), abs(y + 1 - height / 2))
                radius = max(radius, math.hypot(dx, dy))
        scale = (positive('mm') / 2) / radius
    else:
        raise ValueError('水晶标缺少正式印花尺寸或定尺方式')
    return width * scale, height * scale


def distance(a, b):
    return math.hypot(max(0, a[0] - b[2], b[0] - a[2]), max(0, a[1] - b[3], b[1] - a[3]))


def horizontal_rows(pieces):
    sku_font = ImageFont.truetype(str(FONT_ROOT / 'consola.ttf'), round(10 * SKU_FONT_PT))
    heading_font = ImageFont.truetype(str(FONT_ROOT / 'msyhbd.ttc'), round(10 * HEADER_FONT_PT))
    segments = []
    for piece in pieces:
        sku_label = f"{piece['id']}  {piece['sku']}"
        span = max(piece['w'], sku_font.getlength(sku_label) / (10 * POINTS_PER_MM) + 1.2)
        piece = {**piece, 'label': sku_label}
        while True:
            last = segments[-1] if segments else None
            same = last is not None and last['group'] == piece['group']
            slots = [*last['slots'], (piece, span)] if same else [(piece, span)]
            start = last['x'] if same else last['x'] + last['width'] + GAP if last else MARGIN
            heading = f"{piece['group']}    {pick_range([item for item, _ in slots])}"
            occupied = sum(width for _, width in slots) + (len(slots) - 1) * GAP
            width = max(occupied, heading_font.getlength(heading) / (10 * POINTS_PER_MM) + 1.5)
            if start + width <= WIDTH - MARGIN:
                segment = {'x': start, 'width': width, 'label': heading, 'group': piece['group'],
                           'slots': slots, 'occupied': occupied}
                if same:
                    segments[-1] = segment
                else:
                    segments.append(segment)
                break
            if not segments:
                raise ValueError(f"单件或分组标题超过印刷版面：{piece['sku']}")
            yield segments
            segments = []
    if segments:
        yield segments


def row_pieces(segments):
    return [piece for segment in segments for piece, _ in segment['slots']]


def balanced_rows(pieces):
    rows = list(horizontal_rows(pieces))
    for index, row in enumerate(rows):
        alone = row_pieces(row)
        if len(alone) != 1:
            continue
        for neighbor in (index - 1, index + 1):
            if not 0 <= neighbor < len(rows):
                continue
            adjacent = row_pieces(rows[neighbor])
            if len(adjacent) < 3:
                continue
            if neighbor < index:
                borrowed, kept = adjacent[-1], adjacent[:-1]
                combined = [borrowed, *alone]
            else:
                borrowed, kept = adjacent[0], adjacent[1:]
                combined = [*alone, borrowed]
            if borrowed['h'] > alone[0]['h']:
                continue
            recut = list(horizontal_rows(combined))
            remaining = list(horizontal_rows(kept))
            if len(recut) == len(remaining) == 1:
                rows[index], rows[neighbor] = recut[0], remaining[0]
                break
    return rows


def pack(pieces):
    pages = [[]]
    y = MARGIN
    for segments in balanced_rows(pieces):
        height = HEADER_HEIGHT + max(piece['h'] for piece in row_pieces(segments)) + GAP + 3
        if height > HEIGHT - 2 * MARGIN:
            raise ValueError(f"单件超过印刷版面：{segments[0]['slots'][0][0]['sku']}")
        if y + height > HEIGHT - MARGIN:
            pages.append([])
            y = MARGIN
        row = {'headers': [], 'y': y, 'pieces': []}
        for segment in segments:
            row['headers'].append({key: segment[key] for key in ('x', 'width', 'label')})
            x = segment['x'] + (segment['width'] - segment['occupied']) / 2
            for piece, span in segment['slots']:
                row['pieces'].append({**piece, 'x': x + (span - piece['w']) / 2, 'y': y + HEADER_HEIGHT,
                                      'board': len(pages), 'row': len(pages[-1]) + 1})
                x += span + GAP
        pages[-1].append(row)
        y += height + GAP
    return pages


def verify(page, rows, audit, proof):
    slots = [piece for row in rows for piece in row['pieces']]
    result = [entry for row in audit for entry in row['pieces']]
    if [(entry['id'], entry['name']) for entry in result] != [(piece['id'], piece['name']) for piece in slots]:
        raise ValueError('Illustrator 板件数或顺序与任务不符')
    if [len(row['headers']) for row in audit] != [len(row['headers']) for row in rows]:
        raise ValueError('水晶标产品和颜色标题数量不符')
    headers = []
    for row, verified in zip(rows, audit, strict=True):
        for start, bounds in zip(row['headers'], verified['headers'], strict=True):
            if (abs(bounds[0] - start['x']) > .04 or abs(bounds[1] - row['y']) > .04
                    or bounds[2] > start['x'] + start['width'] + .04):
                raise ValueError('水晶标产品和颜色标题超出对应印花分段')
            headers.append(bounds)
    printed = headers + [entry[key] for entry in result for key in ('art', 'sku')]
    if any(a < MARGIN - .03 or b < MARGIN - .03 or c > WIDTH - MARGIN + .03 or d > HEIGHT - MARGIN + .03
           for a, b, c, d in printed):
        raise ValueError('水晶标图案或 SKU 超出印刷范围')
    if any(distance(a, b) < GAP - .01 for a, b in combinations(printed, 2)):
        raise ValueError('水晶标印刷净距不足 4 mm')
    if abs(page.rect.width / POINTS_PER_MM - WIDTH) > .02 or abs(page.rect.height / POINTS_PER_MM - HEIGHT) > .02:
        raise ValueError('水晶标 AI 画板尺寸不符')
    actual = [tuple(n / POINTS_PER_MM for n in info['bbox']) for info in page.get_image_info()]
    ink_paths = page.get_drawings()
    if len(actual) != len(slots) or not ink_paths or any(path['fill'] != (0., 0., 0.) for path in ink_paths):
        raise ValueError('水晶标 AI 的印花、SKU 或打印图层内容不完整')
    for bounds in [*headers, *(entry['sku'] for entry in result)]:
        label = pymupdf.Rect(*(n * POINTS_PER_MM for n in bounds))
        if not any(path['rect'].intersects(label) for path in ink_paths):
            raise ValueError('印刷文件缺少产品分组标题或拣货编号与 SKU')
    for piece, entry in zip(slots, result, strict=True):
        expected = (piece['x'], piece['y'], piece['x'] + piece['w'], piece['y'] + piece['h'])
        delta = lambda box: max(abs(a - b) for a, b in zip(box, expected))
        best = min(actual, key=delta)
        if delta(best) >= .04 or delta(entry['art']) >= .04:
            raise ValueError(f"印花出图尺寸与排版不符：{piece['sku']}")
        actual.remove(best)
        if abs(entry['sku'][1] - best[3] - GAP) >= .04:
            raise ValueError(f"SKU 裁切带与排版不符：{piece['sku']}")
    proof_image(page, slots, proof)


def proof_image(page, slots, output):
    zoom = 1.5
    raster = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), alpha=False)
    image = Image.new('RGB', (raster.width + 435, max(raster.height, 90 + 26 * len(slots)) + 50), 'white')
    image.paste(Image.frombytes('RGB', (raster.width, raster.height), raster.samples), (12, 30))
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(str(FONT_ROOT / 'msyh.ttc'), 15)
    draw.text((raster.width + 35, 35), '水晶标印花实际尺寸（宽 × 高，mm）', fill='#333333', font=font)
    px = zoom * POINTS_PER_MM
    for index, piece in enumerate(slots, 1):
        x, y = 12 + piece['x'] * px, 30 + piece['y'] * px
        right, bottom = x + piece['w'] * px, y + piece['h'] * px
        draw.line((x, y, right, y), fill='#CC1633', width=2)
        draw.line((x, y, x, bottom), fill='#CC1633', width=2)
        tag = piece['id']
        draw.rectangle((x, y, x + font.getlength(tag) + 2, y + 17), fill='white', outline='#CC1633')
        draw.text((x + 1, y - 1), tag, fill='#CC1633', font=font)
        draw.text((raster.width + 35, 58 + index * 24),
                  f"{tag}. {piece['sku']}  {piece['w']:.1f} × {piece['h']:.1f}", fill='#CC1633', font=font)
    image.save(output)


def render_group(job_dir, pages):
    for name in ('crystal_layout.jsx', 'run-crystal-layout.ps1'):
        shutil.copyfile(SCRIPT.with_name(name), job_dir / name)
    (job_dir / 'job.json').write_text(json.dumps({'pages': pages, 'width': WIDTH, 'height': HEIGHT, 'gap': GAP,
        'fontPt': SKU_FONT_PT, 'headerFontPt': HEADER_FONT_PT}, ensure_ascii=True), encoding='ascii')
    try:
        subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
                        str(job_dir / 'run-crystal-layout.ps1')], check=True, timeout=600)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError('水晶标 Illustrator 自动排版失败，请检查本机 Illustrator 后重试') from exc
    audit = json.loads((job_dir / 'result.json').read_text(encoding='utf-8-sig'))
    if len(audit) != len(pages):
        raise ValueError('Illustrator 输出的水晶标版数不符')
    ai = job_dir / '水晶标.ai'
    files = [ai]
    with pymupdf.open(ai) as document:
        if len(document) != len(pages):
            raise ValueError('水晶标 AI 画板数不符')
        for number, (page, rows, result) in enumerate(zip(document, pages, audit, strict=True), 1):
            proof = job_dir / f'水晶标-第{number:02d}版.png'
            verify(page, rows, result, proof)
            files.append(proof)
    return files


def boards(run, entries, previous=None, prior=None):
    grouped = defaultdict(list)
    for entry in entries:
        grouped[entry['folder']].append(entry)
    saved = {}
    next_id = 1
    for folder, group in grouped.items():
        ordered = list(order_entries(group))
        signature = [{key: item[key] for key in ('key', 'sku', 'group', 'names', 'limits')} |
                     {'sha256': file_hash(item['path'])} for item in ordered]
        start = next_id
        next_id += sum(len(item['names']) for item in ordered)
        destination = run / '交付' / folder
        destination.mkdir(parents=True, exist_ok=True)
        old = (prior or {}).get(folder)
        if old:
            if old.get('pickingVersion') not in (1, 2) or old['signature'] != signature or old['start'] != start:
                raise ValueError(f'水晶标旧版与本次拣货顺序不符：{folder}。请用原始工作包重建，并在印制前核对旧版。')
            source = previous / '交付' / folder
            for filename, checksum in old['files'].items():
                if file_hash(source / filename) != checksum:
                    raise ValueError(f'上一批水晶标 AI 或校稿文件校验失败：{filename}')
                shutil.copyfile(source / filename, destination / filename)
            saved[folder] = old
            continue
        with TemporaryDirectory(prefix='crystal-layout-', dir=run) as temporary:
            scratch = Path(temporary)
            pieces = []
            serial = start
            for index, item in enumerate(ordered):
                with Image.open(item['path']) as raw:
                    rgba = raw.convert('RGBA')
                    bounds = rgba.getchannel('A').getbbox()
                    if bounds is None:
                        raise ValueError(f"水晶标印花完全透明：{item['sku']}")
                    cropped = rgba.crop(bounds)
                    w, h = fit(cropped.getchannel('A'), item['limits'])
                    asset = scratch / f'{index:05d}.png'
                    cropped.save(asset, icc_profile=raw.info.get('icc_profile'))
                for name in item['names']:
                    pieces.append({'id': f'{serial:03d}', 'key': item['key'], 'group': item['group'],
                                   'sku': item['sku'], 'name': Path(name).stem, 'path': str(asset), 'w': w, 'h': h})
                    serial += 1
            pages = pack(pieces)
            files = {}
            for file in render_group(scratch, pages):
                target = destination / file.name
                shutil.copyfile(file, target)
                files[file.name] = file_hash(target)
            picks = [{key: piece[key] for key in ('key', 'id', 'group', 'board', 'row')}
                     for page in pages for row in page for piece in row['pieces']]
            saved[folder] = {'pickingVersion': 2, 'start': start, 'signature': signature, 'files': files, 'picks': picks}
    return saved
