# -*- coding: utf-8 -*-
"""soilqc.table_io —— 建设用地土壤环境质量数据表（Excel）读写"""
import os

from . import deps

deps.ensure_path()

EXCEL_EXTS = (".xls", ".xlsx", ".xlsm")


def detect_excel(path):
    if not path or not os.path.isfile(path):
        return None
    low = path.lower()
    for e in EXCEL_EXTS:
        if low.endswith(e):
            return e
    return None


def read_table(path):
    """读取工作簿首个可见工作表，返回 {sheet, headers, rows, n, kind, path}"""
    ext = detect_excel(path)
    if not ext:
        raise ValueError("不是 Excel 文件：%s" % path)
    if ext == ".xls":
        return _read_xls(path, ext)
    return _read_xlsx(path, ext)


def _clean(v):
    if v is None:
        return ""
    if isinstance(v, str):
        return v.strip()
    if isinstance(v, float):
        if v != v:          # NaN
            return ""
        if abs(v - round(v)) < 1e-12:
            return int(round(v))
        return v
    return v


def _read_xls(path, ext):
    import xlrd
    book = xlrd.open_workbook(path)
    sheet = book.sheet_by_index(0)
    grid = []
    for r in range(sheet.nrows):
        row = []
        for c in range(sheet.ncols):
            cell = sheet.cell(r, c)
            v = cell.value
            if cell.ctype == xlrd.XL_CELL_DATE:
                try:
                    v = xlrd.xldate_as_datetime(v, book.datemode).strftime("%Y%m%d")
                except Exception:
                    pass
            row.append(_clean(v))
        grid.append(row)
    return _pack(grid, sheet.name, "xls", path)


def _read_xlsx(path, ext):
    from openpyxl import load_workbook
    wb = load_workbook(path, read_only=True, data_only=True)
    sheet = wb.worksheets[0]
    grid = []
    for row in sheet.iter_rows(values_only=True):
        grid.append([_clean(v) for v in row])
    try:
        wb.close()
    except Exception:
        pass
    return _pack(grid, sheet.title, "xlsx", path)


def _pack(grid, sheet_name, kind, path):
    # 去掉全空行
    rows = [r for r in grid if any(str(c).strip() != "" for c in r)]
    if not rows:
        return {"sheet": sheet_name, "headers": [], "rows": [], "n": 0,
                "kind": kind, "path": path}
    headers = [str(c).strip() for c in rows[0]]
    body = []
    for r in rows[1:]:
        cells = list(r) + [""] * (len(headers) - len(r))
        body.append(cells[:len(headers)])
    return {"sheet": sheet_name, "headers": headers, "rows": body,
            "n": len(body), "kind": kind, "path": path}


def write_xls(path, headers, rows):
    """生成 .xls（BIFF8）文件，用于生成配套数据文件。"""
    import xlwt
    book = xlwt.Workbook(encoding="utf-8")
    sheet = book.add_sheet("建设用地土壤环境质量数据表")
    head_style = xlwt.easyxf(
        "font: bold on, height 220; align: horiz center, vert center;")
    for c, h in enumerate(headers):
        sheet.write(0, c, h, head_style)
    for r, row in enumerate(rows, start=1):
        for c, v in enumerate(row):
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                sheet.write(r, c, float(v))
            else:
                sheet.write(r, c, "" if v is None else str(v))
        if c >= 0:
            pass
    widths = [5, 12, 10, 20, 12, 14, 16, 22, 20, 12, 30, 30, 16, 14, 18, 30, 30, 20, 20]
    for i, w in enumerate(widths[:len(headers)]):
        sheet.col(i).width = 256 * w
    book.save(path)
    return path
