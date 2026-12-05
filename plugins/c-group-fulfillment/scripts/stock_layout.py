"""Compact the Gao Lu stock sheet while retaining the template's workbook structure."""

import re

from openpyxl.utils.cell import range_boundaries


def has_content(row, namespace):
    tags = {f"{{{namespace}}}{name}" for name in ("v", "is", "f")}
    return any(child.tag in tags for cell in row for child in cell)


def compact_gaolu(book, path, sheet, detail_end, header, total):
    from workbooks import S, R, XDR, move_refs, q, related_path, relationships_path, renumber, row_num

    data = sheet.find(q(S, "sheetData"))
    by_row = {row_num(row): row for row in data}
    blank = [number for number in range(detail_end + 1, header)
             if number not in by_row or not has_content(by_row[number], S)]
    shift_by = len(blank)

    def shift(number):
        return number - sum(deleted < number for deleted in blank)

    if shift_by:
        deleted = set(blank)
        merges = sheet.find(q(S, "mergeCells"))
        if merges is not None:
            for merge in list(merges):
                _, start, _, end = range_boundaries(merge.get("ref"))
                if all(index in deleted for index in range(start, end + 1)):
                    merges.remove(merge)
            merges.set("count", str(len(merges)))
        for node in sheet.iter():
            for attr in ("ref", "sqref"):
                if attr in node.attrib:
                    node.set(attr, move_refs(node.get(attr), shift))
            if node.tag == q(S, "f") and node.text and "DISPIMG" not in node.text:
                node.text = move_refs(node.text, shift)
        rel_path = relationships_path(path)
        if rel_path in book.parts:
            from workbooks import render

            for relation in book.part(rel_path):
                if relation.get("Type") != f"{R}/drawing":
                    continue
                drawing_path = related_path(path, relation.get("Target"))
                drawing = book.part(drawing_path)
                for anchor_row in drawing.iter(q(XDR, "row")):
                    anchor_row.text = str(shift(int(anchor_row.text) + 1) - 1)
                book.parts[drawing_path] = render(drawing)
        for row in list(data):
            number = row_num(row)
            if number in deleted:
                data.remove(row)
            elif number > detail_end:
                renumber(row, shift(number))

    last = max(shift(total), max((row_num(row) for row in data if has_content(row, S)), default=0))
    for row in list(data):
        if row_num(row) > last:
            data.remove(row)
    dimension = sheet.find(q(S, "dimension"))
    if dimension is not None:
        dimension.set("ref", re.sub(r"\d+$", str(last), dimension.get("ref")))
    index = next(i for i, info in enumerate(book.sheets) if info.get("name") == "订单明细")
    for area in book.book.iter(q(S, "definedName")):
        if area.get("localSheetId") != str(index) or not area.text:
            continue
        if area.get("name") == "_xlnm.Print_Area":
            area.text = move_refs(area.text, shift)
            if "," not in area.text:
                area.text = re.sub(r"\d+$", str(last), area.text)
        elif area.get("name") == "_xlnm.Print_Titles" and shift_by:
            area.text = re.sub(r"(\$)(\d+)", lambda match: "$" + str(shift(int(match[2]))), area.text)
