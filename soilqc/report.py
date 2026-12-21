# -*- coding: utf-8 -*-
"""soilqc.report —— 评估记录与评估报告导出"""
import datetime
import os

from . import spec


def _now():
    return datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _stat_line(s):
    return ("检查项 %d 项：通过 %d / 警告 %d / 不通过 %d / 未执行 %d"
            % (s["total"], s["pass"], s["warn"], s["fail"], s["skip"]))


def build_text(result):
    s = result.get("summary") or {}
    paths = result.get("paths") or {}
    v = result.get("vector") or {}
    t = result.get("table") or {}
    lines = []
    lines.append("建设用地土壤环境质量数据质量评估报告")
    lines.append("=" * 46)
    lines.append("报送目录：%s" % (result.get("root") or "（未选择）"))
    lines.append("检查时间：%s" % _now())
    lines.append("数据表　：%s" % (paths.get("table") or "未提供"))
    lines.append("矢量数据：%s" % (paths.get("vector") or "未提供"))
    lines.append("说明文件：%s" % (paths.get("pdf") or "未提供"))
    b = result.get("boundary") or {}
    if b and b.get("error"):
        lines.append("行政区界线：无法使用（%s）" % b["error"])
    elif b:
        lines.append("行政区界线：%s（图层 %s，%d 个面要素，EPSG:%s）" % (
            paths.get("boundary") or "未提供", b.get("layer") or "—",
            b.get("features") or 0, b.get("epsg") or "未定义"))
    else:
        lines.append("行政区界线：未提供")
    lines.append("-" * 46)
    if v:
        lines.append("图层：%s / %s / 要素 %d 个 / 字段 %d 个"
                     % (v.get("name"), v.get("geom_type"), v.get("features", 0),
                        v.get("field_count", 0)))
        lines.append("坐标系：2000国家大地坐标系（%s）" % (v.get("crs") or "未定义"))
        lines.append("地块面积合计：%.2f 平方米" % (v.get("total_area_m2") or 0))
    if t:
        lines.append("数据表：工作表“%s”，%d 条记录，%d 列" % (t.get("sheet"), t.get("n", 0),
                                                       len(t.get("headers") or [])))
    lines.append("-" * 46)
    lines.append("评估结论：%s" % s.get("verdict", "未检查"))
    lines.append("质量得分：%.1f 分（满分 100）" % s.get("score", 0))
    lines.append(_stat_line(s) if s else "—")
    lines.append("")

    for label, status in (("不通过项", "fail"), ("警告项", "warn")):
        group = [c for c in result.get("checks") or [] if c["status"] == status]
        lines.append("【%s】%d 项" % (label, len(group)))
        if not group:
            lines.append("  无")
        for c in group:
            lines.append("  %s　%s：%s" % (c["code"], c["item"], c.get("detail") or ""))
        lines.append("")

    lines.append("【检查项明细】")
    lines.append("编码　检查分类　　　　　检查内容　　　　　　　　　　　　　　　　　　　结果")
    for c in result.get("checks") or []:
        lines.append("%s　%s　%s　%s" % (c["code"], c["cat"][:8].ljust(8),
                                        c["content"][:24].ljust(24),
                                        spec_zh(c["status"])))
    lines.append("")
    lines.append("本报告由%s %s 生成。" % (spec.APP_NAME, spec.APP_VERSION))
    return "\n".join(lines)


def spec_zh(status):
    return {"pass": "通过", "fail": "不通过", "warn": "警告", "skip": "未执行"}.get(status, status)


def write_text(result, path):
    d = os.path.dirname(os.path.abspath(path))
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(build_text(result))
    return path


def write_workbook(result, path):
    d = os.path.dirname(os.path.abspath(path))
    if d and not os.path.isdir(d):
        os.makedirs(d, exist_ok=True)
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    head_fill = PatternFill("solid", fgColor="13324A")
    head_font = Font(name="微软雅黑", bold=True, color="FFFFFF", size=10)
    body_font = Font(name="微软雅黑", size=9)
    thin = Side(style="thin", color="DCE5EC")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)
    center = Alignment(horizontal="center", vertical="center")
    left = Alignment(horizontal="left", vertical="center", wrap_text=True)
    color_map = {"通过": "16855A", "不通过": "BE2C2C", "警告": "B7791F", "未执行": "5F6E7B"}

    wb = Workbook()
    ws = wb.active
    ws.title = "评估记录"
    headers = ["检查编码", "检查分类", "检查项目", "检查内容", "检查对象", "检查结果", "问题数", "说明"]
    ws.append(headers)
    for c in result.get("checks") or []:
        ws.append([c["code"], c["cat"], c["item"], c["content"], c["target"],
                   spec_zh(c["status"]), c.get("count", 0), c.get("detail") or ""])
    widths = [10, 22, 20, 46, 18, 10, 8, 46]
    for i, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for cell in ws[1]:
        cell.fill = head_fill
        cell.font = head_font
        cell.alignment = center
        cell.border = border
    for row in ws.iter_rows(min_row=2, max_row=ws.max_row):
        for cell in row:
            cell.font = body_font
            cell.border = border
            cell.alignment = left if cell.column in (2, 4, 8) else center
        st = row[5].value
        if st in color_map:
            row[5].font = Font(name="微软雅黑", size=9, bold=True, color=color_map[st])
    ws.freeze_panes = "A2"
    ws.row_dimensions[1].height = 22

    ws2 = wb.create_sheet("问题清单")
    ws2.append(["检查编码", "序号", "项目", "说明"])
    for c in result.get("checks") or []:
        for i, r in enumerate(c.get("rows") or [], start=1):
            ws2.append([c["code"], i, r.get("项目") or r.get("指标") or "", r.get("说明") or ""])
    for i, w in enumerate([10, 6, 26, 60], start=1):
        ws2.column_dimensions[get_column_letter(i)].width = w
    for cell in ws2[1]:
        cell.fill = head_fill
        cell.font = head_font
        cell.alignment = center
        cell.border = border
    for row in ws2.iter_rows(min_row=2, max_row=ws2.max_row):
        for cell in row:
            cell.font = body_font
            cell.border = border
            cell.alignment = left
    ws2.freeze_panes = "A2"

    ws3 = wb.create_sheet("数据概览")
    s = result.get("summary") or {}
    v = result.get("vector") or {}
    t = result.get("table") or {}
    rows = [
        ("报送目录", result.get("root") or ""),
        ("检查时间", _now()),
        ("评估结论", s.get("verdict", "")),
        ("质量得分", s.get("score", 0)),
        ("检查项总数", s.get("total", 0)),
        ("通过", s.get("pass", 0)),
        ("警告", s.get("warn", 0)),
        ("不通过", s.get("fail", 0)),
        ("未执行", s.get("skip", 0)),
        ("图层名称", v.get("name", "")),
        ("几何类型", v.get("geom_type", "")),
        ("要素数量", v.get("features", 0)),
        ("属性字段数", v.get("field_count", 0)),
        ("坐标系", v.get("crs", "")),
        ("地块面积合计(m²)", v.get("total_area_m2", 0)),
        ("数据表记录数", t.get("n", 0)),
        ("行政区界线", (result.get("paths") or {}).get("boundary") or "未提供"),
        ("界线图层", (result.get("boundary") or {}).get("layer", "")),
        ("界线要素数", (result.get("boundary") or {}).get("features", "")),
    ]
    ws3.append(["项目", "内容"])
    for k, val in rows:
        ws3.append([k, val])
    ws3.column_dimensions["A"].width = 22
    ws3.column_dimensions["B"].width = 78
    for cell in ws3[1]:
        cell.fill = head_fill
        cell.font = head_font
        cell.alignment = center
    for row in ws3.iter_rows(min_row=2, max_row=ws3.max_row):
        row[0].font = Font(name="微软雅黑", size=9, bold=True)
        row[1].font = body_font
        row[1].alignment = left

    wb.save(path)
    return path


def default_name(result, ext):
    root = result.get("root") or ""
    base = os.path.basename(os.path.normpath(root)) if root else "建设用地土壤环境质量"
    base = base.replace("电子数据", "")
    stamp = datetime.datetime.now().strftime("%Y%m%d")
    return "%s数据质量评估记录_%s.%s" % (base[:20], stamp, ext)
