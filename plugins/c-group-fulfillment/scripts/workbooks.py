"""Edit the original XLSX parts directly to retain WPS cell images and template layout."""

from collections import defaultdict
from copy import copy, deepcopy
from decimal import Decimal, ROUND_HALF_UP
from io import BytesIO
import posixpath
import re
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree as xml
from crystal_picking import location, pick_range
from stock_layout import compact_gaolu
from special_products import is_triptych_3040, panel_orders, panel_skus, shishi_3030_panel, shishi_reference_prices

S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PR = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"
ETC = "http://www.wps.cn/officeDocument/2017/etCustomData"
XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
CELL_RE = re.compile(r"(?<![A-Za-z0-9_])([$]?[A-Z]{1,3}[$]?)([1-9][0-9]*)(?![\w(])")
IMAGE_PART = "xl/cellimages.xml"
IMAGE_RELS = "xl/_rels/cellimages.xml.rels"
IMAGE_CONTENT_TYPE = "application/vnd.wps-officedocument.cellimage+xml"
IMAGE_REL_TYPE = "http://www.wps.cn/officeDocument/2020/cellImage"

PREVIEW_MAX_EDGE = 420


def workbook_preview(source):
    from PIL import Image
    preview = source.convert("RGBA")
    preview.thumbnail((PREVIEW_MAX_EDGE, PREVIEW_MAX_EDGE), Image.Resampling.LANCZOS)
    return preview


def q(namespace, name):
    return f"{{{namespace}}}{name}"


def add(parent, namespace, name, attrs=None):
    return xml.SubElement(parent, q(namespace, name), attrs or {})


def render(node):
    return xml.tostring(node, encoding="UTF-8", xml_declaration=True, standalone=True)


def related_path(part, target):
    if target.startswith("/"):
        return target.lstrip("/")
    return posixpath.normpath(posixpath.join(posixpath.dirname(part), target))


def relationships_path(part):
    parent, name = posixpath.split(part)
    return f"{parent}/_rels/{name}.rels"


def set_value(cell, value, formula=False, *, cached=None):
    for child in list(cell):
        if child.tag in {q(S, "v"), q(S, "is"), q(S, "f")}:
            cell.remove(child)
    for attr in ("t", "cm", "vm"):
        cell.attrib.pop(attr, None)
    if formula:
        add(cell, S, "f").text = value
        if value.startswith("_xlfn.DISPIMG"):
            cached = "=" + value.replace("_xlfn.", "")
        if cached is not None:
            if isinstance(cached, str):
                cell.set("t", "str")
            add(cell, S, "v").text = str(cached)
    elif value is None or value == "":
        return
    elif isinstance(value, (float, int)):
        add(cell, S, "v").text = str(value)
    else:
        cell.set("t", "inlineStr")
        text = add(add(cell, S, "is"), S, "t")
        text.set(q("http://www.w3.org/XML/1998/namespace", "space"), "preserve")
        text.text = str(value)


def row_num(row):
    return int(row.get("r"))


def col_num(cell):
    result = 0
    for letter in re.match(r"[A-Z]+", cell.get("r")).group():
        result = result * 26 + ord(letter) - 64
    return result


def get_cell(row, column):
    ref = f"{column}{row_num(row)}"
    for cell in row.findall(q(S, "c")):
        if cell.get("r") == ref:
            return cell
    cell = xml.Element(q(S, "c"), r=ref)
    for sibling in row.findall(q(S, "c")):
        if col_num(sibling) > col_num(cell):
            sibling.addprevious(cell)
            return cell
    row.append(cell)
    return cell


def move_refs(text, transform):
    return CELL_RE.sub(lambda match: f"{match[1]}{transform(int(match[2]))}", text)


def renumber(row, number):
    row.set("r", str(number))
    for cell in row.findall(q(S, "c")):
        cell.set("r", re.sub(r"\d+$", str(number), cell.get("r")))


class Book:
    def __init__(self, source):
        if isinstance(source, bytes):
            source = BytesIO(source)
        with ZipFile(source) as workbook:
            self.parts = {name: workbook.read(name) for name in workbook.namelist()}
        self.book = self.part("xl/workbook.xml")
        self.book_rels = self.part("xl/_rels/workbook.xml.rels")
        self.types = self.part("[Content_Types].xml")
        self.sheets = self.book.find(q(S, "sheets"))
        self.images = self.part(IMAGE_PART, ETC, "cellImages", {"etc": ETC, "xdr": XDR, "r": R, "a": A})
        self.image_rels = self.part(IMAGE_RELS, PR, "Relationships", {None: PR})
        self.image_ids = set()

    def part(self, path, ns=None, name=None, nsmap=None):
        if path in self.parts:
            return xml.fromstring(self.parts[path], parser=xml.XMLParser(resolve_entities=False, no_network=True))
        return xml.Element(q(ns, name), nsmap=nsmap)

    def sheet(self, name):
        info = next((sheet for sheet in self.sheets if sheet.get("name") == name), None)
        if info is None:
            raise ValueError(f"模板缺少工作表 {name}")
        relation = next(rel for rel in self.book_rels if rel.get("Id") == info.get(q(R, "id")))
        path = related_path("xl/workbook.xml", relation.get("Target"))
        return path, self.part(path)

    def set_sheet(self, path, sheet):
        self.parts[path] = render(sheet)

    def wrap_cells(self, cells):
        path = "xl/styles.xml"
        styles = self.part(path)
        formats = styles.find(q(S, "cellXfs"))
        wrapped = {}
        for cell in cells:
            index = int(cell.get("s", "0"))
            if index not in wrapped:
                original = formats[index]
                alignment = original.find(q(S, "alignment"))
                if (alignment is not None and alignment.get("wrapText") in ("1", "true")
                        and alignment.get("shrinkToFit") not in ("1", "true")
                        and original.get("applyAlignment") not in ("0", "false")):
                    wrapped[index] = index
                else:
                    style = deepcopy(original)
                    alignment = style.find(q(S, "alignment"))
                    if alignment is None:
                        alignment = xml.Element(q(S, "alignment"))
                        style.insert(0, alignment)
                    alignment.set("wrapText", "1")
                    alignment.attrib.pop("shrinkToFit", None)
                    style.set("applyAlignment", "1")
                    wrapped[index] = len(formats)
                    formats.append(style)
            cell.set("s", str(wrapped[index]))
        formats.set("count", str(len(formats)))
        self.parts[path] = render(styles)

    def set_image(self, cell, image, width_px=170):
        if image is None:
            set_value(cell, None)
            return
        from PIL import Image
        image_id = f"ID_{uuid4().hex.upper()}"
        relation_id = f"rId_{uuid4().hex}"
        media = f"media/fulfillment_{uuid4().hex}.png"
        with Image.open(image) as source:
            preview = workbook_preview(source)
            width, height = preview.size
            stream = BytesIO()
            preview.save(stream, format="PNG", optimize=True)
            self.parts[f"xl/{media}"] = stream.getvalue()
        self.image_ids.add(image_id)
        add(self.image_rels, PR, "Relationship", {"Id": relation_id, "Type": f"{R}/image", "Target": media})
        picture = add(add(self.images, ETC, "cellImage"), XDR, "pic")
        props = add(picture, XDR, "nvPicPr")
        add(props, XDR, "cNvPr", {"id": str(1 + max(
            (int(n.get("id")) for n in self.images.iter(q(XDR, "cNvPr"))), default=0
        )), "name": image_id})
        add(add(props, XDR, "cNvPicPr"), A, "picLocks", {"noChangeAspect": "1"})
        blip = add(picture, XDR, "blipFill")
        add(blip, A, "blip", {q(R, "embed"): relation_id})
        add(add(blip, A, "stretch"), A, "fillRect")
        shape = add(picture, XDR, "spPr")
        transform = add(shape, A, "xfrm")
        add(transform, A, "off", {"x": "0", "y": "0"})
        scale = width_px * 9525 / max(width, height)
        add(transform, A, "ext", {"cx": str(int(width * scale)), "cy": str(int(height * scale))})
        add(add(shape, A, "prstGeom", {"prst": "rect"}), A, "avLst")
        add(shape, A, "noFill")
        add(add(shape, A, "ln"), A, "noFill")
        set_value(cell, f'_xlfn.DISPIMG("{image_id}",1)', formula=True)

    def expand_rows(self, path, sheet, first, last, count):
        data = sheet.find(q(S, "sheetData"))
        rows = {row_num(row): row for row in data.findall(q(S, "row"))}
        style_sample = next((rows[n] for n in range(last, first - 1, -1) if n in rows), None)
        growth = max(0, first + count - 1 - last)
        if growth:
            shift = lambda n: n + growth if n > last else n
            for number, row in sorted(rows.items(), reverse=True):
                if number > last:
                    renumber(row, shift(number))
            for node in sheet.iter():
                for attr in ("ref", "sqref"):
                    if attr in node.attrib:
                        node.set(attr, move_refs(node.get(attr), shift))
                if node.tag == q(S, "f") and node.text and "DISPIMG" not in node.text:
                    node.text = move_refs(node.text, shift)
                    node.text = re.sub(rf"(:\$?[A-Z]{{1,3}}\$?){last}\b", r"\g<1>" + str(last + growth), node.text)
            sheet_index = next(index for index, info in enumerate(self.sheets)
                               if related_path("xl/workbook.xml", next(rel.get("Target") for rel in self.book_rels if rel.get("Id") == info.get(q(R, "id")))) == path)
            for node in self.book.iter(q(S, "definedName")):
                if node.get("localSheetId") == str(sheet_index) and node.text:
                    if node.get("name") == "_xlnm.Print_Area":
                        node.text = move_refs(node.text, shift)
                        node.text = re.sub(rf"(:\$?[A-Z]{{1,3}}\$?){last}\b", r"\g<1>" + str(last + growth), node.text)
                    elif node.get("name") == "_xlnm.Print_Titles":
                        node.text = re.sub(r"(\$)([1-9][0-9]*)", lambda match: "$" + str(shift(int(match[2]))), node.text)
            rels = relationships_path(path)
            if rels in self.parts:
                for rel in self.part(rels):
                    if rel.get("Type") != f"{R}/drawing":
                        continue
                    drawing_path = related_path(path, rel.get("Target"))
                    drawing = self.part(drawing_path)
                    for anchor_row in drawing.iter(q(XDR, "row")):
                        if anchor_row.text and int(anchor_row.text) >= last:
                            anchor_row.text = str(int(anchor_row.text) + growth)
                    self.parts[drawing_path] = render(drawing)
        rows = {row_num(row): row for row in data.findall(q(S, "row"))}
        for number in range(first, last + growth + 1):
            if number not in rows:
                row = deepcopy(style_sample) if style_sample is not None else xml.Element(q(S, "row"))
                renumber(row, number)
                for cell in row.findall(q(S, "c")):
                    set_value(cell, None)
                follower = next((child for child in data.findall(q(S, "row")) if row_num(child) > number), None)
                if follower is not None:
                    follower.addprevious(row)
                else:
                    data.append(row)
                rows[number] = row
        return rows, last + growth

    def save(self, dest):
        if IMAGE_PART in self.parts or self.image_ids:
            self.remove_unused_cell_images()
            if IMAGE_PART not in self.parts:
                add(self.book_rels, PR, "Relationship", {
                    "Id": f"rId_{uuid4().hex}", "Type": IMAGE_REL_TYPE, "Target": "cellimages.xml"
                })
                add(self.types, CT, "Override", {"PartName": f"/{IMAGE_PART}", "ContentType": IMAGE_CONTENT_TYPE})
            if not any(node.get("Extension", "").lower() == "png" for node in self.types):
                add(self.types, CT, "Default", {"Extension": "png", "ContentType": "image/png"})
            self.parts[IMAGE_PART] = render(self.images)
            self.parts[IMAGE_RELS] = render(self.image_rels)
        calc_chain = next((rel for rel in self.book_rels if rel.get("Type") == f"{R}/calcChain"), None)
        if calc_chain is not None:
            calc_path = related_path("xl/workbook.xml", calc_chain.get("Target"))
            self.parts.pop(calc_path, None)
            self.book_rels.remove(calc_chain)
            for node in list(self.types):
                if node.get("PartName") == "/" + calc_path:
                    self.types.remove(node)
        self.parts["xl/workbook.xml"] = render(self.book)
        self.parts["xl/_rels/workbook.xml.rels"] = render(self.book_rels)
        self.parts["[Content_Types].xml"] = render(self.types)
        with ZipFile(dest, "w", compression=ZIP_DEFLATED) as output:
            for path, data in self.parts.items():
                output.writestr(path, data)

    def remove_unused_cell_images(self):
        used_ids = set()
        for path, data in self.parts.items():
            if path.startswith("xl/worksheets/") and path.endswith(".xml") and "/_rels/" not in path:
                used_ids.update(re.findall(rb'ID_[A-Za-z0-9_-]+', data))
        for asset in list(self.images):
            properties = next(asset.iter(q(XDR, "cNvPr")), None)
            if properties is not None and properties.get("name", "").encode() not in used_ids:
                self.images.remove(asset)
        used_relations = {node.get(q(R, "embed")) for node in self.images.iter(q(A, "blip"))}
        obsolete_media = set()
        for rel in list(self.image_rels):
            if rel.get("Type") == f"{R}/image" and rel.get("Id") not in used_relations:
                obsolete_media.add(related_path(IMAGE_PART, rel.get("Target")))
                self.image_rels.remove(rel)
        retained_media = {related_path(IMAGE_PART, rel.get("Target")) for rel in self.image_rels}
        for path in self.parts:
            if path == IMAGE_RELS or not path.endswith(".rels") or "/_rels/" not in path:
                continue
            target_base = path.replace("/_rels/", "/").removesuffix(".rels")
            for rel in self.part(path):
                if rel.get("Type") == f"{R}/image" and rel.get("Target"):
                    retained_media.add(related_path(target_base, rel.get("Target")))
        for path in obsolete_media - retained_media:
            self.parts.pop(path, None)


def group_key(line, price_sensitive=True, *, sku=None):
    return (line.sku if sku is None else sku, line.fnsku, line.price if price_sensitive else None)


def group_lines(lines, price_sensitive=True, *, key_for=None):
    groups = {}
    for line in lines:
        key = key_for(line) if key_for is not None else group_key(line, price_sensitive)
        detail, units = groups.get(key, (line, 0))
        if (detail.product_image is None and line.product_image is not None
            or detail.work_image is None and line.work_image is not None):
            detail = copy(detail)
            detail.product_image = detail.product_image or line.product_image
            detail.work_image = detail.work_image or line.work_image
        groups[key] = (detail, units + line.units)
    return list(groups.values())


MISSING_PRICE = "待补单价"


def set_amount_total(cell, amounts_range, amounts):
    cached = MISSING_PRICE if MISSING_PRICE in amounts else sum(amounts)
    condition = f'COUNTIF({amounts_range},"{MISSING_PRICE}")>0'
    formula = f'IF({condition},"{MISSING_PRICE}",SUM({amounts_range}))'
    set_value(cell, formula, formula=True, cached=cached)


def detail_capacity(sheet, sku_column, minimum):
    return max(
        (row_num(row) for row in sheet.find(q(S, "sheetData"))
         if row_num(row) > minimum
         and any(cell.get("r") == f"{sku_column}{row_num(row)}"
                 and (cell.find(q(S, "v")) is not None or cell.find(q(S, "is")) is not None)
                 for cell in row.findall(q(S, "c")))),
        default=minimum,
    )


GAOLU_SUMMARY_NAMES = {
    "HUCFXJP-JIT-RG": "方形军牌（玫瑰金）",
    "HUCFXJP-JIT-GD": "方形军牌（金色）",
    "HUCNVTX-BIACK": "女士T恤（黑色）",
    "HUCWKH": "伪框画",
}


def update_factory_footer(book, path, sheet, detail_end, factory, canonical_names):
    data = sheet.find(q(S, "sheetData"))
    rows = {row_num(row): row for row in data.findall(q(S, "row"))}
    strings = []
    if "xl/sharedStrings.xml" in book.parts:
        strings = ["".join(item.itertext()) for item in book.part("xl/sharedStrings.xml")]

    def value(row, column):
        cell = row.find(f"{q(S, 'c')}[@r='{column}{row_num(row)}']")
        if cell is None:
            return None
        raw = cell.findtext(q(S, "v"))
        if cell.get("t") == "s" and raw is not None:
            return strings[int(raw)]
        if cell.get("t") == "inlineStr":
            return "".join(cell.find(q(S, "is")).itertext())
        return raw if raw is not None else cell.findtext(q(S, "f"))

    header = next((n for n, row in rows.items() if n > detail_end and
                   tuple(value(row, c) for c in "BC") == ("产品名称", "总数量/片")), None)
    if header is None:
        return
    total = next((n for n, row in rows.items() if n > header and value(row, "B") == "合计总数量"), None)
    if total is None:
        return
    boards = {}
    for n in range(header + 1, total):
        if n in rows:
            label, code = value(rows[n], "B"), value(rows[n], "D")
            if label and code:
                boards[code.replace(".", "").upper()] = (label, code)
    if factory == "高璐工厂":
        boards.setdefault("HUCTX", ("T恤", "HUCTX"))
        for prefix, label in GAOLU_SUMMARY_NAMES.items():
            boards.setdefault(prefix, (label, None))

    by_board = defaultdict(dict)
    uncoded = {}
    prefixes = sorted(boards, key=len, reverse=True)
    for n, row in rows.items():
        if not 5 <= n <= detail_end:
            continue
        sku, quantity = value(row, "G"), value(row, "I")
        if not sku or not quantity:
            continue
        name = value(row, "B") or ""
        normalized = sku.replace(".", "").upper()
        prefix = next((prefix for prefix in prefixes if normalized.startswith(prefix + "-")), None)
        if sku in canonical_names:
            members = uncoded.setdefault(canonical_names[sku], {})
            item = sku, None
        elif prefix:
            members = by_board[prefix]
            item = sku, None
        else:
            label = name or sku
            if factory == "高璐工厂" and not re.search(r"[\u3400-\u9fff]", label):
                label = f"品名待核对（{sku}）"
            members = uncoded.setdefault(label, {})
            item = sku, name
        members[item] = members.get(item, 0) + int(quantity)

    groups = [(label, code, by_board[prefix]) for prefix, (label, code) in boards.items()
              if by_board[prefix]] + [(label, None, members) for label, members in uncoded.items()]

    old_total = total
    total = header + len(groups) + 1
    category_style = {col: get_cell(rows.get(header + 1, rows[old_total]), col).get("s") for col in "BCD"}
    total_style = {col: get_cell(rows[old_total], col).get("s") for col in "BCD"}
    if any(n in rows and any(value(rows[n], col) is not None for col in "BCD") for n in range(old_total + 1, total + 1)):
        rows, _ = book.expand_rows(path, sheet, header, old_total, total - header + 1)
    for n in range(header + 1, max(old_total, total) + 1):
        if n not in rows:
            node = xml.Element(q(S, "row"), r=str(n))
            follower = next((row for row in data if row_num(row) > n), None)
            if follower is None:
                data.append(node)
            else:
                follower.addprevious(node)
            rows[n] = node
        style = total_style if n == total else category_style
        for col in "BCD":
            cell = get_cell(rows[n], col)
            if style[col] is None:
                cell.attrib.pop("s", None)
            else:
                cell.set("s", style[col])
            set_value(cell, None)

    names, quantities = f"$B$5:$B${detail_end}", f"$I$5:$I${detail_end}"
    skus = f"$G$5:$G${detail_end}"

    def criterion(value):
        return value.replace("~", "~~").replace("*", "~*").replace("?", "~?").replace('"', '""')

    for n, (label, code, members) in enumerate(groups, header + 1):
        terms = []
        for sku, name in members:
            filter_sku = f'{skus},"={criterion(sku)}"'
            if name is None:
                terms.append(f'SUMIF({filter_sku},{quantities})')
            else:
                terms.append(f'SUMIFS({quantities},{filter_sku},{names},"={criterion(name)}")')
        row = rows[n]
        set_value(get_cell(row, "B"), label)
        set_value(get_cell(row, "D"), code)
        cell = get_cell(row, "C")
        set_value(cell, "+".join(terms), formula=True, cached=sum(members.values()))
    set_value(get_cell(rows[total], "B"), "合计总数量")
    cell = get_cell(rows[total], "C")
    formula = f"SUM(C{header + 1}:C{total - 1})" if groups else "0"
    set_value(cell, formula, formula=True, cached=sum(sum(members.values()) for _, _, members in groups))

    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        dimension.set("ref", re.sub(r"\d+$", lambda m: str(max(total, int(m[0]))), dimension.get("ref")))
    index = next(i for i, info in enumerate(book.sheets) if info.get("name") == "订单明细")
    for area in book.book.iter(q(S, "definedName")):
        if area.get("name") == "_xlnm.Print_Area" and area.get("localSheetId") == str(index) and area.text and "," not in area.text:
            area.text = re.sub(r"\d+$", lambda m: str(max(total, int(m[0]))), area.text)
    compact_gaolu(book, path, sheet, detail_end, header, total)


def crystal_columns(book, sheet, rows):
    for column, name in (("A", "拣货编号"), ("O", "版号／排号"), ("P", "标签 PDF 页码")):
        cell = get_cell(rows[4], column)
        if style := get_cell(rows[4], "A").get("s"):
            cell.set("s", style)
        set_value(cell, name)
    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        dimension.set("ref", re.sub(r":[A-O](\d+)$", r":P\1", dimension.get("ref")))
    cols = sheet.find(q(S, "cols"))
    if cols is None:
        cols = xml.Element(q(S, "cols"))
        sheet.find(q(S, "sheetData")).addprevious(cols)
    for column, width in ((15, 37), (16, 19)):
        style = {}
        for prior in list(cols):
            start, end = int(prior.get("min")), int(prior.get("max"))
            if start <= column <= end:
                style.update(prior.attrib)
                if start < column:
                    left = deepcopy(prior)
                    left.set("max", str(column - 1))
                    prior.addprevious(left)
                if end > column:
                    right = deepcopy(prior)
                    right.set("min", str(column + 1))
                    prior.addnext(right)
                cols.remove(prior)
        style.update(min=str(column), max=str(column), width=str(width), customWidth="1")
        current = xml.Element(q(S, "col"), style)
        following = next((item for item in cols if int(item.get("min")) > column), None)
        if following is None:
            cols.append(current)
        else:
            following.addprevious(current)
    index = next(i for i, info in enumerate(book.sheets) if info.get("name") == "订单明细")
    for area in book.book.iter(q(S, "definedName")):
        if area.get("name") == "_xlnm.Print_Area" and area.get("localSheetId") == str(index) and area.text and "," not in area.text:
            area.text = re.sub(r":\$?[A-O](?=\$?\d+$)", ":$P", area.text)

def ordinary_order(book, factory, date, lines, *, crystal_picks=None):
    path, sheet = book.sheet("订单明细")
    capacity = detail_capacity(sheet, "G", 14 if factory == "高璐工厂" else 10)
    production = []
    for line in lines:
        panels = list(panel_orders(line)) if is_triptych_3040(line) else []
        production.extend(panels or [line])
    def stock_key(line):
        key = group_key(line)
        if crystal_picks is not None:
            pick = crystal_picks[line.key()][0]
            return pick["scope"], pick["group"], key
        return key

    groups = group_lines(production, key_for=stock_key)
    if factory == "高璐工厂" and crystal_picks is None:
        groups.sort(key=lambda item: item[0].fnsku)
    rows, end = book.expand_rows(path, sheet, 5, capacity, len(groups))
    procurement = defaultdict(int)
    picks_by_row = defaultdict(list)
    for line in production:
        units = getattr(line, "procurement_units", None) if factory == "高璐工厂" else None
        procurement[stock_key(line)] += units if units is not None else line.units
        if crystal_picks is not None:
            picks_by_row[stock_key(line)].extend(crystal_picks[line.key()])
    production_units = sum(procurement.values())
    if crystal_picks is not None:
        crystal_columns(book, sheet, rows)
    elif factory == "高璐工厂" and any(procurement[stock_key(line)] != units for line, units in groups):
        set_value(get_cell(rows[4], "O"), "ERP 贴标件数")
        dimension = sheet.find(q(S, "dimension"))
        if dimension is not None:
            dimension.set("ref", re.sub(r":[A-N](\d+)$", r":O\1", dimension.get("ref")))
    ordered_units = sum(line.units for line in lines)
    quantity_title = "印制" if factory == "高璐工厂" and production_units != ordered_units else "共"
    title = f"{factory} {date} {quantity_title}{production_units}件-JIT备货单"
    set_value(get_cell(rows[1], "A"), title)
    if factory == "高璐工厂" and production_units != ordered_units:
        set_value(get_cell(rows[3], "B"), "ERP 贴标件数")
        set_value(get_cell(rows[3], "C"), ordered_units)
    else:
        caption = get_cell(rows[3], "B")
        shared = caption.findtext(q(S, "v"))
        caption_text = "".join(caption.itertext())
        if caption.get("t") == "s" and shared is not None:
            caption_text = "".join(book.part("xl/sharedStrings.xml")[int(shared)].itertext())
        if caption_text == "ERP 贴标件数":
            set_value(caption, None)
            set_value(get_cell(rows[3], "C"), None)
    detail_end = max(5, 4 + len(groups))
    set_value(get_cell(rows[3], "I"), f"SUM(I5:I{detail_end})", formula=True, cached=production_units)
    for number in range(5, end + 1):
        row = rows[number]
        for cell in row.findall(q(S, "c")):
            set_value(cell, None)
    canonical_names = {}
    amounts = []
    wrapped = []
    pdf_page = 1
    for number, (line, label_units) in enumerate(groups, 5):
        row = rows[number]
        units = procurement[stock_key(line)]
        canonical = getattr(line, "canonical_name", None)
        if canonical:
            canonical_names[line.sku] = canonical
        if factory == "高璐工厂" and units != label_units:
            set_value(get_cell(row, "O"), label_units)
        for column, value in {
            "A": number - 4, "B": canonical or line.product_name, "C": line.spec, "D": line.material,
            "G": line.sku, "H": line.fnsku, "I": units, "J": line.price,
            "K": line.packaging, "M": line.accessories, "N": line.note,
        }.items():
            set_value(get_cell(row, column), value)
        if crystal_picks is not None:
            picks = picks_by_row[stock_key(line)]
            if len(picks) != label_units or int(picks[-1]["id"]) - int(picks[0]["id"]) + 1 != label_units:
                raise ValueError(f"备货单拣货编号与件数不一致：{line.sku}")
            set_value(get_cell(row, "A"), pick_range(picks))
            set_value(get_cell(row, "B"), canonical or picks[0]["group"])
            positions = location(picks)
            cell = get_cell(row, "O")
            if style := get_cell(row, "A").get("s"):
                cell.set("s", style)
            set_value(cell, positions)
            wrapped.append(cell)
            height = 16 * (positions.count("\n") + 1)
            if height > float(row.get("ht", 0)):
                row.set("ht", str(height))
                row.set("customHeight", "1")
            last = pdf_page + label_units - 1
            set_value(get_cell(row, "P"), str(pdf_page) if last == pdf_page else f"{pdf_page}-{last}")
            pdf_page = last + 1
        amount = MISSING_PRICE if line.price is None else units * Decimal(str(line.price))
        amounts.append(amount)
        formula = f'IF(ISNUMBER(J{number}),I{number}*J{number},"{MISSING_PRICE}")'
        set_value(get_cell(row, "L"), formula, formula=True, cached=amount)
        book.set_image(get_cell(row, "E"), line.product_image)
        book.set_image(get_cell(row, "F"), line.work_image)
    if wrapped:
        book.wrap_cells(wrapped)
    set_amount_total(get_cell(rows[3], "L"), f"L5:L{detail_end}", amounts)
    update_factory_footer(book, path, sheet, detail_end, factory, canonical_names)
    book.set_sheet(path, sheet)
    if any(info.get("name") == "原始订单" for info in book.sheets):
        raw_order(book, lines)
    return groups


def raw_order(book, lines):
    path, sheet = book.sheet("原始订单")
    rows, end = book.expand_rows(path, sheet, 2, 2, len(lines))
    data = sheet.find(q(S, "sheetData"))
    for row in data.findall(q(S, "row")):
        if row_num(row) >= 2 and row_num(row) > end:
            data.remove(row)
    for number, line in enumerate(lines, 2):
        for col, value in zip("ABCDE", (line.product_name, line.sku, line.fnsku, line.transfer_id, line.units)):
            set_value(get_cell(rows[number], col), value)
    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        dimension.set("ref", f"A1:E{max(1, len(lines) + 1)}")
    book.set_sheet(path, sheet)


def shishi_quantity_lanes(headers):
    return {col: re.sub(r"[\s×xX*厘米]", "", str(value)).lower()
            for col, value in headers.items()
            if any(term in str(value) for term in ("画芯", "内绷", "内框"))}


def shishi_quantities(headers, row):
    lanes = shishi_quantity_lanes(dict(zip("ABCDEFGHIJKLMNOPQRSTUVWXYZ", headers)))
    return (row[ord(col) - ord("A")] for col in (lanes or "EFGHIJ"))


SHISHI_SIZES = {"2030": "E", "3030": "F", "3045": "G", "3040": "H", "3090": "I", "2020": "J", "1624": "K"}
SHISHI_SIZE_PATTERN = re.compile(
    r"(?<![\d.])(\d{2,3})\s*[×x*]\s*(\d{2,3})\s*(mm|cm|毫米|厘米)?(?![\d.])"
    r"|(?<![\d.])(2030|3030|3045|3040|3090|2020|1624)(?![\d.])", re.IGNORECASE)


def shishi_template_lane(line):
    for field in (line.sku, getattr(line, "spec", ""), getattr(line, "product_name", "")):
        family = re.split(r"-JIT(?:-|$)", str(field or ""), maxsplit=1, flags=re.IGNORECASE)[0]
        matched = set()
        for width, height, unit, compact in SHISHI_SIZE_PATTERN.findall(family):
            divisor = 10 if unit.lower() in ("mm", "毫米") else 1
            size = compact or f"{int(width) / divisor:g}{int(height) / divisor:g}"
            if size in SHISHI_SIZES:
                matched.add(SHISHI_SIZES[size])
        if len(matched) == 1:
            return matched.pop()
        if len(matched) > 1:
            raise ValueError(f"石狮母版无法确定 {line.sku} 的规格栏，请核对产品规格。")
    declared = getattr(line, "shishi_size", "")
    if declared in SHISHI_SIZES:
        return SHISHI_SIZES[declared]
    raise ValueError(f"石狮母版无法确定 {line.sku} 的规格栏，请核对产品规格。")


def shishi_order(book, date, lines):
    path, sheet = book.sheet("画芯订单")
    data = sheet.find(q(S, "sheetData"))
    header_rows = {row_num(row): row for row in data}
    for number in (1, 3, 4, 5, 6, 7, 8, 9):
        if number not in header_rows:
            row = xml.Element(q(S, "row"), r=str(number))
            index = next((i for i, other in enumerate(data) if row_num(other) > number), len(data))
            data.insert(index, row)
            header_rows[number] = row
    shared = []
    if "xl/sharedStrings.xml" in book.parts:
        shared = ["".join(node.itertext()) for node in book.part("xl/sharedStrings.xml")]
    headers = {}
    for cell in header_rows[8]:
        col = cell.get("r")[:-1]
        value = cell.findtext(q(S, "v"))
        if cell.get("t") == "s":
            value = shared[int(value)]
        elif cell.get("t") == "inlineStr":
            value = "".join(cell.find(q(S, "is")).itertext())
        headers[col] = value
    lanes = shishi_quantity_lanes(headers)
    fixed = all(size in lanes.get(col, "") for size, col in SHISHI_SIZES.items())
    columns = list(dict.fromkeys(["E", "F", "G", "H", "I", "J", *lanes]))
    columns.sort()
    single_3030 = next((col for col, header in lanes.items()
                        if "3030" in header and not any(word in header for word in ("三联", "套", "组"))), None)
    if single_3030 is None and any(shishi_3030_panel(line.sku) for line in lines):
        legacy_set = next((col for col, header in lanes.items() if "3030" in header), None)
        single_3030 = legacy_set or next(col for col in "KLMNOPQRSTUVWXYZ" if not headers.get(col))
        columns = sorted(set(columns) | {single_3030})
        set_value(get_cell(header_rows[8], single_3030), "画芯3030cm")
        set_value(get_cell(header_rows[7], single_3030), 1)
        set_value(get_cell(header_rows[4], single_3030), 3.2)
    framed_1624 = next((col for col, header in lanes.items() if "1624" in header), None)
    groups = []
    for line, units in group_lines(lines):
        match = shishi_3030_panel(line.sku)
        if match is None or match[2]:
            groups.append((line, units))
            continue
        for index, image in enumerate(getattr(line, "panel_art", (None, None, None)), 1):
            panel = copy(line)
            panel.sku = f"{line.sku}-{index}"
            panel.work_image = image
            groups.append((panel, units))
    rows, end = book.expand_rows(path, sheet, 10, detail_capacity(sheet, "C", 130), len(groups))
    detail_end = max(10, 9 + len(groups))
    for number in range(10, end + 1):
        for cell in rows[number].findall(q(S, "c")):
            set_value(cell, None)
    prices = defaultdict(list)
    for number, (line, units) in enumerate(groups, 10):
        row = rows[number]
        lane = line.quantity_column or "J"
        price = line.price
        if fixed:
            lane = shishi_template_lane(line)
            price = None  # The supplier charges the price printed above this size column.
        elif shishi_3030_panel(line.sku):
            lane = single_3030
            if price is not None:
                price = float(Decimal(str(price)) / 3)
        elif re.search(r"-1624-JIT-", line.sku, re.IGNORECASE):
            lane = framed_1624 or lane
        if lane not in columns:
            raise ValueError(f"石狮备货单无此数量栏：{lane}")
        prices[lane].append((number, price, units))
        for col, value in {"A": number - 9, "C": line.sku, "D": line.fnsku, lane: units}.items():
            set_value(get_cell(row, col), value)
        book.set_image(get_cell(row, "B"), line.work_image)
    if groups:
        book.wrap_cells(get_cell(rows[number], "C") for number in range(10, 10 + len(groups)))
    reference_prices = {} if fixed else shishi_reference_prices()
    amounts = []
    sheets = 0
    for col in columns:
        lane_rows = prices[col]
        units = sum(units for _, _, units in lane_rows)
        set_value(get_cell(rows[9], col), f"SUM({col}10:{col}{detail_end})", formula=True, cached=units)
        multiplier = get_cell(rows[7], col)
        multiplier_value = multiplier.findtext(q(S, "v")) if multiplier.get("t") in (None, "n") else None
        if not multiplier_value:
            multiplier_value = 4 if "四联" in lanes.get(col, "") else 1
            set_value(multiplier, multiplier_value)
        lane_sheets = Decimal(str(multiplier_value)) * units
        sheets += lane_sheets
        set_value(get_cell(rows[6], col), f"{col}7*{col}9", formula=True, cached=lane_sheets)
        distinct = {price for _, price, _ in lane_rows}
        price_cell = get_cell(rows[4], col)
        existing = price_cell.findtext(q(S, "v")) if price_cell.get("t") in (None, "n") else None
        fallback = float(existing) if existing else reference_prices.get(col)
        if not lane_rows:
            formula = f'IF({col}9=0,0,IF(ISNUMBER({col}4),{col}4*{col}9,"{MISSING_PRICE}"))'
            amount = 0
        elif len(distinct) == 1:
            price = distinct.pop()
            price = fallback if price is None else price
            set_value(price_cell, price)
            formula = f'IF(ISNUMBER({col}4),{col}4*{col}9,"{MISSING_PRICE}")'
            amount = MISSING_PRICE if price is None else Decimal(str(price)) * units
        else:
            set_value(price_cell, fallback if None in distinct else None)
            known_prices = defaultdict(list)
            for row, price, _ in lane_rows:
                if price is not None:
                    known_prices[price].append(f"{col}{row}")
            known = "+".join(f"SUM({','.join(cells)})*{price}" for price, cells in known_prices.items())
            amount = sum(Decimal(str(price)) * units for _, price, units in lane_rows if price is not None)
            formula = known
            if None in distinct:
                missing_rows = ",".join(f"{col}{row}" for row, price, _ in lane_rows if price is None)
                formula = f'IF(ISNUMBER({col}4),{known}+SUM({missing_rows})*{col}4,"{MISSING_PRICE}")'
                missing_units = sum(units for _, price, units in lane_rows if price is None)
                amount = MISSING_PRICE if fallback is None else amount + Decimal(str(fallback)) * missing_units
        set_value(get_cell(rows[5], col), formula, formula=True, cached=amount)
        amounts.append(amount)
    set_amount_total(get_cell(rows[3], "C"), f"E5:{columns[-1]}5", amounts)
    prefix = date[2:].replace("-", "")
    suffix = "件-JIT-石狮帆布画芯货单"
    units = sum(line.units for line in lines)
    displayed_amount = MISSING_PRICE if MISSING_PRICE in amounts else str(
        sum(amounts, Decimal("0")).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    )
    prefix += " U2HUC组" if fixed else " "
    currency = "元" if fixed else ""
    title_formula = f'"{prefix}【"&IF(ISNUMBER(C3),TEXT(C3,"0.00"),C3)&"{currency}】共"&{units}&"{suffix}"'
    set_value(get_cell(rows[1], "A"), title_formula, formula=True,
              cached=f"{prefix}【{displayed_amount}{currency}】共{units}{suffix}")
    set_value(get_cell(rows[3], "E"), f"SUM(E6:{columns[-1]}6)", formula=True, cached=sheets)
    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        from openpyxl.utils.cell import column_index_from_string, get_column_letter, range_boundaries
        _, _, last_col, last_row = range_boundaries(dimension.get("ref"))
        widest = get_column_letter(max(last_col, column_index_from_string(columns[-1])))
        dimension.set("ref", f"A1:{widest}{max(last_row, end)}")
    book.set_sheet(path, sheet)
    return groups


def factory_order(source, dest, factory, date, lines, *, blank_images=None, crystal_picks=None):
    book = Book(source)
    if factory == "石狮工厂":
        groups = shishi_order(book, date, lines)
    else:
        if crystal_picks is not None:
            lines = sorted(lines, key=lambda line: int(crystal_picks[line.key()][0]["id"]))
        groups = ordinary_order(book, factory, date, lines, crystal_picks=crystal_picks)
    calculation = book.book.find(q(S, "calcPr"))
    if calculation is not None:
        calculation.set("calcMode", "auto")
        calculation.set("fullCalcOnLoad", "1")
    book.save(dest)
    if blank_images is not None:
        shishi = factory == "石狮工厂"
        for row, (detail, _) in enumerate(groups, 10 if shishi else 5):
            images = (("B", detail.work_image),) if shishi else (
                ("E", detail.product_image), ("F", detail.work_image),
            )
            blank_images.extend(f"{column}{row}" for column, image in images if image is None)
    if crystal_picks is not None:
        return lines
    label_rows = defaultdict(list)
    for line in lines:
        match = shishi_3030_panel(line.sku) if factory == "石狮工厂" else None
        triptych = (match is not None and match[2] is None) or (factory != "石狮工厂" and is_triptych_3040(line))
        first_panel = panel_skus(line)[0] if triptych else None
        label_rows[group_key(line, sku=first_panel)].append(line)
    return [line for detail, _ in groups for line in label_rows.pop(group_key(detail), ())]


def eight_identifier(date, order_id=None):
    if order_id is None:
        return date.replace("-", "") + "HUC"
    if not isinstance(order_id, str) or not order_id or order_id.strip() != order_id or not order_id.isprintable():
        raise ValueError("请输入完整的八点半补单订单号")
    return order_id


def eight_order(source, dest, date, lines, *, order_id=None):
    book = Book(source)
    path, sheet = book.sheet("订单")
    data = sheet.find(q(S, "sheetData"))
    rows = {row_num(row): row for row in data.findall(q(S, "row"))}
    if 1 not in rows or 2 not in rows:
        raise ValueError("八点半订单模板缺少第 2 行固定收货信息")
    sample = deepcopy(rows[2])
    for row in data.findall(q(S, "row")):
        if row_num(row) >= 2:
            data.remove(row)
    production = [line for line in lines if not is_triptych_3040(line)]
    production.extend(panel for line in lines if is_triptych_3040(line) for panel in panel_orders(line))
    groups = {}
    for line in production:
        detail, units = groups.get(line.sku, (line, 0))
        groups[line.sku] = (detail, units + line.units)
    order = eight_identifier(date, order_id)
    for number, (line, units) in enumerate(groups.values(), 2):
        row = deepcopy(sample)
        renumber(row, number)
        for cell in row.findall(q(S, "c")):
            if not re.match(r"[I-R]\d+$", cell.get("r")):
                set_value(cell, None)
        for col, value in {"A": order, "C": line.sku, "D": units, "E": line.product_name}.items():
            set_value(get_cell(row, col), value)
        data.append(row)
    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        dimension.set("ref", f"A1:Z{max(1, len(groups) + 1)}")
    book.set_sheet(path, sheet)
    book.save(dest)
