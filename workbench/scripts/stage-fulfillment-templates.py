"""Stage the supplied fulfillment masters for private ERP storage.

Use: python scripts/stage-fulfillment-templates.py <samples directory> <output directory>
"""
import argparse
import io
import posixpath
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from lxml import etree as ET

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "etc": "http://www.wps.cn/officeDocument/2017/etCustomData",
      "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
      "xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"}
RL = "{" + NS["r"] + "}"


def blank(cell):
    cell.attrib.pop("t", None)
    cell.attrib.pop("vm", None)
    cell.attrib.pop("cm", None)
    for node in list(cell):
        cell.remove(node)


def archived(folder, name, prefix):
    with ZipFile(folder / name) as archive:
        match = [file for file in archive.namelist()
                 if file.rsplit("/", 1)[-1].startswith(prefix) and file.endswith(".xlsx")]
        if len(match) != 1:
            raise ValueError("Unexpected workbook matches: " + prefix)
        return archive.read(match[0])


def stage(data, destination, factory):
    with ZipFile(io.BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist() if not name.endswith("/")}
    def parse(name):
        return ET.fromstring(entries[name])
    def write(name, root):
        entries[name] = ET.tostring(root, encoding="UTF-8", xml_declaration=True, standalone=True)
    sheet_paths = [name for name in entries if re.fullmatch(r"xl/worksheets/sheet\d+.xml", name)]
    shared = set()
    images = set()
    for name in sheet_paths:
        sheet = parse(name)
        for row in sheet.findall(".//m:row", NS):
            index = int(row.get("r"))
            for cell in row.findall("m:c", NS):
                column = re.match("[A-Z]+", cell.get("r")).group()
                if name.endswith("/sheet1.xml"):
                    if factory == "pod":
                        clear = index >= 2 and column not in ("I", "J", "K", "L", "M", "N", "O", "P", "Q", "R")
                    elif factory == "shishi":
                        clear = (index >= 10 and column in "ABCDEFGHIJ") or (
                            index in (4, 5, 6, 9) and column in "EFGHIJ") or cell.get("r") in ("A1", "C3", "E3")
                    else:
                        end = 14 if factory == "gaolu" else 10
                        clear = (5 <= index <= end and column in "ABCDEFGHIJKLMN") or cell.get("r") in ("A1", "I3", "L3")
                    if clear:
                        blank(cell)
                elif name.endswith("/sheet3.xml"):
                    # Gao's source rows and Shishi's administrative demonstration entries.
                    first = 2 if factory == "gaolu" else 8 if factory == "shishi" else 10**9
                    if index >= first:
                        blank(cell)
                if cell.get("t") == "s" and cell.findtext("m:v", namespaces=NS) is not None:
                    shared.add(int(cell.findtext("m:v", namespaces=NS)))
                for text in (cell.findtext("m:f", namespaces=NS), cell.findtext("m:v", namespaces=NS)):
                    images.update(re.findall(r'DISPIMG\("(ID_[A-F0-9]+)"', text or ""))
        write(name, sheet)
    strings = "xl/sharedStrings.xml"
    if strings in entries:
        root = parse(strings)
        for index, item in enumerate(root):
            if index not in shared:
                for child in list(item):
                    item.remove(child)
                ET.SubElement(item, "{" + NS["m"] + "}t")
        write(strings, root)

    cellimage = "xl/cellimages.xml"
    cellimage_rels = "xl/_rels/cellimages.xml.rels"
    if cellimage in entries and cellimage_rels in entries:
        image_doc, rel_doc = parse(cellimage), parse(cellimage_rels)
        used_rels = set()
        for entry in list(image_doc):
            props = entry.find(".//xdr:cNvPr", NS)
            blip = entry.find(".//a:blip", NS)
            if props is None or blip is None or props.get("name") not in images:
                image_doc.remove(entry)
            else:
                used_rels.add(blip.get(RL + "embed"))
        for rel in list(rel_doc):
            if rel.get("Id") not in used_rels:
                rel_doc.remove(rel)
        write(cellimage, image_doc)
        write(cellimage_rels, rel_doc)
    used_media = set()
    for name in entries:
        if not name.endswith(".rels"):
            continue
        for item in parse(name):
            target = item.get("Target", "")
            if item.get("Type", "").endswith("/image") and item.get("TargetMode") != "External":
                base = posixpath.dirname(posixpath.dirname(name))
                used_media.add(target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(base, target)))
    for name in list(entries):
        if name.startswith("xl/media/") and name not in used_media:
            del entries[name]
    with ZipFile(destination, "w", ZIP_DEFLATED) as output:
        for name, body in entries.items():
            output.writestr(name, body)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("samples", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    sources = {
        "gaolu": archived(args.samples, "JIT-HUC-GL-261126(1).zip", "HUC-GL-261127-"),
        "wang": archived(args.samples, "261118.zip", "JIT 2601111 U2"),
        "shishi": next(args.samples.glob("2601127*石狮帆布画芯货单.xlsx")).read_bytes(),
        "pod": (args.samples / "20261127八点半.xlsx").read_bytes(),
    }
    for name, data in sources.items():
        stage(data, args.output / (name + ".xlsx"), name)


if __name__ == "__main__":
    main()
