"""Edit the original XLSX parts directly to retain WPS cell images and template layout."""

from collections import defaultdict
from copy import copy, deepcopy
from decimal import Decimal
from io import BytesIO
import posixpath
import re
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree as xml
from special_products import is_triptych_3040, panel_orders, panel_skus, shishi_reference_prices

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


def group_lines(lines, price_sensitive=True):
    groups = {}
    for line in lines:
        key = group_key(line, price_sensitive)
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


def update_factory_footer(book, path, sheet, detail_end, factory):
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
        if prefix:
            members = by_board[prefix]
            item = sku, None
        else:
            label = name or sku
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


def ordinary_order(book, factory, date, lines):
    path, sheet = book.sheet("订单明细")
    capacity = detail_capacity(sheet, "G", 14 if factory == "高璐工厂" else 10)
    production = []
    for line in lines:
        panels = list(panel_orders(line)) if is_triptych_3040(line) else []
        production.extend(panels or [line])
    groups = group_lines(production)
    if factory == "高璐工厂":
        groups.sort(key=lambda item: item[0].fnsku)
    rows, end = book.expand_rows(path, sheet, 5, capacity, len(groups))
    procurement = defaultdict(int)
    for line in production:
        units = line.procurement_units if factory == "高璐工厂" else None
        procurement[group_key(line)] += units if units is not None else line.units
    production_units = sum(procurement.values())
    if factory == "高璐工厂" and any(procurement[group_key(line)] != units for line, units in groups):
        set_value(get_cell(rows[4], "O"), "ERP 贴标件数")
        dimension = sheet.find(q(S, "dimension"))
        if dimension is not None:
            dimension.set("ref", re.sub(r":[A-N](\d+)$", r":O\1", dimension.get("ref")))
    ordered_units = sum(line.units for line in lines)
    quantity_title = "印制" if factory == "高璐工厂" and production_units != ordered_units else "共"
    title = f"{factory} {date} {quantity_title}{production_units}件-备货单"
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
    amounts = []
    for number, (line, label_units) in enumerate(groups, 5):
        row = rows[number]
        units = procurement[group_key(line)]
        if factory == "高璐工厂" and units != label_units:
            set_value(get_cell(row, "O"), label_units)
        for column, value in {
            "A": number - 4, "B": line.product_name, "C": line.spec, "D": line.material,
            "G": line.sku, "H": line.fnsku, "I": units, "J": line.price,
            "K": line.packaging, "M": line.accessories, "N": line.note,
        }.items():
            set_value(get_cell(row, column), value)
        amount = MISSING_PRICE if line.price is None else units * Decimal(str(line.price))
        amounts.append(amount)
        formula = f'IF(ISNUMBER(J{number}),I{number}*J{number},"{MISSING_PRICE}")'
        set_value(get_cell(row, "L"), formula, formula=True, cached=amount)
        book.set_image(get_cell(row, "E"), line.product_image)
        book.set_image(get_cell(row, "F"), line.work_image)
    set_amount_total(get_cell(rows[3], "L"), f"L5:L{detail_end}", amounts)
    update_factory_footer(book, path, sheet, detail_end, factory)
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


def shishi_order(book, date, lines):
    path, sheet = book.sheet("画芯订单")
    groups = group_lines(lines)
    rows, end = book.expand_rows(path, sheet, 10, detail_capacity(sheet, "C", 130), len(groups))
    detail_end = max(10, 9 + len(groups))
    set_value(get_cell(rows[1], "A"), f"{date[2:].replace('-', '')} 共{sum(line.units for line in lines)}件-石狮帆布画芯货单")
    for number in range(10, end + 1):
        for cell in rows[number].findall(q(S, "c")):
            set_value(cell, None)
    prices = defaultdict(list)
    for number, (line, units) in enumerate(groups, 10):
        row = rows[number]
        lane = line.quantity_column or "J"
        if lane not in "EFGHIJ" or len(lane) != 1:
            raise ValueError(f"石狮备货单无此数量栏：{lane}")
        prices[lane].append((number, line.price, units))
        for col, value in {"A": number - 9, "C": line.sku, "D": line.fnsku, lane: units}.items():
            set_value(get_cell(row, col), value)
        book.set_image(get_cell(row, "B"), line.work_image)
    if groups:
        book.wrap_cells(get_cell(rows[number], "C") for number in range(10, 10 + len(groups)))
    reference_prices = shishi_reference_prices()
    amounts = []
    sheets = 0
    for col in "EFGHIJ":
        lane_rows = prices[col]
        units = sum(units for _, _, units in lane_rows)
        set_value(get_cell(rows[9], col), f"SUM({col}10:{col}{detail_end})", formula=True, cached=units)
        multiplier = get_cell(rows[7], col)
        multiplier_value = multiplier.findtext(q(S, "v")) if multiplier.get("t") in (None, "n") else None
        if not multiplier_value:
            multiplier_value = 4 if col == "I" else 1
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
    set_amount_total(get_cell(rows[3], "C"), "E5:J5", amounts)
    set_value(get_cell(rows[3], "E"), "SUM(E6:J6)", formula=True, cached=sheets)
    book.set_sheet(path, sheet)
    return groups


def factory_order(source, dest, factory, date, lines, *, blank_images=None):
    book = Book(source)
    if factory == "石狮工厂":
        groups = shishi_order(book, date, lines)
    else:
        groups = ordinary_order(book, factory, date, lines)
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
    label_rows = defaultdict(list)
    for line in lines:
        first_panel = panel_skus(line)[0] if factory != "石狮工厂" and is_triptych_3040(line) else None
        label_rows[group_key(line, sku=first_panel)].append(line)
    return [line for detail, _ in groups for line in label_rows.pop(group_key(detail), ())]


def eight_order(source, dest, date, lines):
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
    groups = group_lines([line for line in lines if not is_triptych_3040(line)], price_sensitive=False)
    groups.extend((panel, panel.units) for line in lines if is_triptych_3040(line) for panel in panel_orders(line))
    for number, (line, units) in enumerate(groups, 2):
        row = deepcopy(sample)
        renumber(row, number)
        for cell in row.findall(q(S, "c")):
            if not re.match(r"[I-R]\d+$", cell.get("r")):
                set_value(cell, None)
        order = date.replace("-", "") + "HUC"
        if getattr(line, "panel_order", None):
            order += "-" + line.panel_order
        for col, value in {"A": order, "C": line.sku, "D": units, "E": line.product_name}.items():
            set_value(get_cell(row, col), value)
        data.append(row)
    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        dimension.set("ref", f"A1:Z{max(1, len(groups) + 1)}")
    book.set_sheet(path, sheet)
    book.save(dest)
