"""Canonical sourcing and validation of Gao Lu product names."""

import re
from openpyxl import load_workbook


def sku_key(sku):
    return str(sku).strip().upper().replace(".", "")


def read_product_names(path):
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = workbook["C组商品核对"] if "C组商品核对" in workbook.sheetnames else workbook.active
        rows = iter(sheet.values)
        for row in rows:
            fields = {re.split(r"[(（]", str(value), maxsplit=1)[0].strip(): index for index, value in enumerate(row) if value}
            code_col = next((fields[name] for name in ("商品代码", "产品代码", "产品类别", "代码") if name in fields), None)
            name_col = next((fields[name] for name in ("商品名称", "产品名称", "品名", "名称") if name in fields), None)
            if code_col is not None and name_col is not None:
                break
        else:
            raise ValueError("商品主表找不到商品代码和商品名称列")
        names = {}
        for row in rows:
            code, name = row[code_col], row[name_col]
            if not code or not name:
                continue
            key = sku_key(code)
            label = str(name).strip()
            if key in names and names[key] != label:
                raise ValueError(f"商品主表同一代码有不同品名：{code}")
            names[key] = label
        if not names:
            raise ValueError("商品主表没有有效品名")
        return names
    finally:
        workbook.close()


def lookup_name(names, sku):
    key = sku_key(sku)
    while key:
        if key in names:
            return names[key]
        prefix, sep, _ = key.rpartition("-")
        key = prefix if sep else ""
    return None


def apply_product_names(lines, names):
    unresolved = set()
    applied = {}
    for line in lines:
        if line.factory != "高璐工厂":
            continue
        name = getattr(line, "erp_name", None) or lookup_name(names, line.sku)
        if not name:
            unresolved.add(line.sku)
            continue
        line.canonical_name = line.product_name = name
        applied[line.sku] = name
    return {"matched": applied, "unresolved": sorted(unresolved)}


def report_names(lines, names):
    result = []
    for line in lines:
        if line.factory != "高璐工厂":
            continue
        catalogue = lookup_name(names, line.sku)
        canonical = getattr(line, "erp_name", None) or catalogue
        result.append({"sku": line.sku, "erp": line.product_name, "canonical": canonical, "catalogue": catalogue})
    return list({row["sku"]: row for row in result}.values())
