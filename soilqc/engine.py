# -*- coding: utf-8 -*-
"""soilqc.engine —— 检查引擎

把一次"报送目录"检查拆成 35 个检查项（表 5 的 32 项 + 3 项图属一致性扩展），
每项产出 pass / fail / warn / skip 四态与证据行。
"""
import csv
import os
import re

from . import deps

deps.ensure_path()

from . import spec, geo_io, table_io, paths

# ---------------------------------------------------------------- 基础工具
SYSTEM_FIELDS = {"OBJECTID", "FID", "SHAPE", "SHAPE_LENG", "SHAPE_LENGTH",
                 "SHAPE_AREA", "OID", "GEOMETRY"}


def _s(v):
    if v is None:
        return ""
    if isinstance(v, float):
        if v != v:
            return ""
        if abs(v - round(v)) < 1e-9:
            return str(int(round(v)))
        return ("%.10f" % v).rstrip("0").rstrip(".")
    return str(v).strip()


def _is_blank(v):
    return _s(v) == ""


def _num(v):
    try:
        if v is None or _s(v) == "":
            return None
        return float(v)
    except Exception:
        try:
            return float(_s(v))
        except Exception:
            return None


def _user_fields(fields):
    return [f for f in fields if f.upper() not in SYSTEM_FIELDS]


def load_admin_codes():
    table = {}
    if not os.path.isfile(paths.ADMIN_CODES):
        return table
    try:
        with open(paths.ADMIN_CODES, "r", encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                code = _s(row.get("代码") or row.get("行政区代码"))
                name = _s(row.get("名称") or row.get("行政区名称"))
                if code and name:
                    table[code] = name
    except Exception:
        return table
    return table


# ---------------------------------------------------------------- 结果容器
def _new_results():
    out = {}
    for c in spec.CHECKS:
        out[c.code] = {
            "code": c.code,
            "cat": c.cat,
            "item": c.item,
            "content": c.content,
            "target": c.target,
            "extra": c.extra,
            "status": "skip",
            "detail": "未执行",
            "count": 0,
            "rows": [],
        }
    return out


def _set(res, code, status, detail, rows=None, count=None):
    r = res[code]
    r["status"] = status
    r["detail"] = detail
    r["rows"] = (rows or [])[:120]
    r["count"] = int(count if count is not None else len(rows or []))


def _status_from_rows(rows, fail_when=True):
    return ("fail" if rows else "pass") if fail_when else ("warn" if rows else "pass")


# ---------------------------------------------------------------- 目录扫描
TABLE_RE = re.compile(r"^(?P<code>\d{6})(?P<name>[^/\\]*)建设用地土壤环境质量数据表\.(xls|xlsx)$")
VECTOR_RE = re.compile(r"^(?P<code>\d{6})(?P<name>[^/\\]*)建设用地土壤环境质量矢量数据\.gdb$")
PDF_RE = re.compile(r"^(?P<code>\d{6})(?P<name>[^/\\]*)(?P<rest>[^/\\]*)\.pdf$")
DIR_SUFFIX = "建设用地土壤环境质量电子数据"


def scan_directory(root):
    info = {"root": root, "table": None, "vector": None, "pdf": [],
            "others": [], "all": []}
    if not root or not os.path.isdir(root):
        return info
    for entry in sorted(os.listdir(root)):
        p = os.path.join(root, entry)
        if os.path.isdir(p):
            if entry.lower().endswith(".gdb"):
                info["vector"] = info["vector"] or p
            info["all"].append({"name": entry, "kind": "dir", "size": None})
        else:
            ext = os.path.splitext(entry)[1].lower()
            if ext in table_io.EXCEL_EXTS:
                if info["table"] is None:
                    info["table"] = p
            elif ext == ".pdf":
                info["pdf"].append(p)
            else:
                info["others"].append(p)
            info["all"].append({"name": entry, "kind": ext.lstrip("."),
                                "size": os.path.getsize(p)})
    return info


# ---------------------------------------------------------------- 主流程
def evaluate(ctx):
    """ctx: {root, vector, table, pdf, boundary}"""
    res = _new_results()
    root = ctx.get("root") or ""
    info = scan_directory(root)

    vector_path = ctx.get("vector") or info["vector"]
    table_path = ctx.get("table") or info["table"]
    pdf_path = ctx.get("pdf") or (info["pdf"][0] if info["pdf"] else None)
    boundary_path = ctx.get("boundary")

    state = {
        "root": root, "info": info,
        "vector_path": vector_path, "table_path": table_path, "pdf_path": pdf_path,
        "boundary_path": boundary_path, "boundary_geoms": None,
        "boundary_info": None, "boundary_error": None,
        "layer": None, "table": None, "admin": load_admin_codes(),
        "errors": [],
    }

    _check_files(res, state)
    _load_vector(res, state)
    _load_boundary(state)
    if state["layer"] is not None:
        _check_vector(res, state)
    _load_table(res, state)
    if state["table"] is not None:
        _check_table(res, state)
    _check_cross(res, state)

    summary = _summarize(res)
    preview, preview_status = _build_preview(state)
    return {
        "root": root,
        "files": info["all"],
        "paths": {"vector": vector_path, "table": table_path, "pdf": pdf_path,
                  "boundary": boundary_path},
        "boundary": state.get("boundary_info") or (
            {"error": state["boundary_error"]} if state.get("boundary_error") else None),
        "vector": _vector_brief(state),
        "table": _table_brief(state),
        "checks": [res[c.code] for c in spec.CHECKS],
        "summary": summary,
        "spec": _spec_brief(),
        "errors": state["errors"],
        "preview": preview,
        "preview_status": preview_status,
        "fields_compare": state.get("fields_compare") or [],
        "table_compare": state.get("table_compare") or [],
        "layers": state.get("layers") or [],
    }


def _build_preview(st, max_features=400):
    """把地块轮廓转成界面绘制所需的数据，并按拓扑结果标注状态与问题。"""
    layer = st.get("layer")
    if layer is None:
        return [], []
    overlap = st.get("overlap_idx") or set()
    sliver = st.get("sliver_idx") or set()
    outside = st.get("outside_idx") or set()
    outside_ratio = st.get("outside_ratio") or {}
    polys, status = [], []
    for i, g in enumerate(layer.geoms):
        if g is None:
            continue
        try:
            parts = [g] if g.geom_type == "Polygon" else list(g.geoms)
        except Exception:
            continue
        for part in parts:
            if part.geom_type != "Polygon":
                continue
            rec = layer.records[i] if i < len(layer.records) else {}
            issues = []
            if i in overlap:
                issues.append("重叠")
            if i in sliver:
                issues.append("碎面")
            if i in outside:
                issues.append("越界")
            if "重叠" in issues or "碎面" in issues:
                stv = "fail"
            elif "越界" in issues:
                stv = "warn"
            else:
                stv = "ok"
            polys.append({
                "outer": geo_io._ring_coords(part.exterior),
                "holes": [geo_io._ring_coords(r) for r in part.interiors],
                "i": i,
                "name": _s(rec.get("DKMC")),
                "bsm": _s(rec.get("BSM")),
                "dkdm": _s(rec.get("DKDM")),
                "area": round(geo_io.area_m2(g, layer.epsg), 2),
                "outside_ratio": round(float(outside_ratio.get(i, 0)), 6) if i in outside else None,
                "status": stv,
                "issues": issues,
                "attrs": {
                    "xzqmc": _s(rec.get("XZQMC")),
                    "ydmj": _s(rec.get("YDMJ")),
                    "stage": _s(rec.get("DKTRWRFXGKHXFJD")),
                    "soil": _s(rec.get("TRHJZL")),
                    "gw": _s(rec.get("DXSZL")),
                    "risk": _s(rec.get("TRWRFXPGQK")),
                    "list": _s(rec.get("TRWRFXGKHXFMLGLQK")),
                },
            })
            status.append(stv)
            if len(polys) >= max_features:
                return polys, status
    return polys, status


# ---------------------------------------------------------------- 文件级检查
def _check_files(res, st):
    info = st["info"]
    root = st["root"]
    miss = []
    if not info["table"]:
        miss.append("建设用地土壤环境质量数据表（.xls）")
    if not info["vector"]:
        miss.append("建设用地土壤环境质量矢量数据（.gdb）")
    if not info["pdf"]:
        miss.append("其他说明文件（.pdf）")
    if not os.path.isdir(root):
        _set(res, "1101", "fail", "报送目录不存在或不可读")
        _set(res, "1102", "skip", "报送目录不存在")
        _set(res, "1201", "skip", "报送目录不存在")
        return
    rows = [{"项目": m, "说明": "未找到"} for m in miss]
    if miss:
        _set(res, "1101", "fail", "缺少 %d 项材料：%s" % (len(miss), "、".join(miss)), rows)
    else:
        _set(res, "1101", "pass", "数据表、矢量数据、其他说明三类材料齐备")

    # 1102 命名
    rows = []
    base = os.path.basename(os.path.normpath(root))
    if base.endswith(DIR_SUFFIX):
        ok_dir = True
    else:
        ok_dir = False
        rows.append({"项目": "目录名称", "说明": "应以“行政区名称+%s”命名，实际为“%s”" % (DIR_SUFFIX, base)})
    if info["table"]:
        nm = os.path.basename(info["table"])
        if not TABLE_RE.match(nm):
            rows.append({"项目": "数据表文件", "说明": "应命名为“行政区代码+行政区名称+建设用地土壤环境质量数据表.xls”，实际为“%s”" % nm})
    if info["vector"]:
        nm = os.path.basename(info["vector"])
        if not VECTOR_RE.match(nm):
            rows.append({"项目": "矢量文件", "说明": "应命名为“行政区代码+行政区名称+建设用地土壤环境质量矢量数据.gdb”，实际为“%s”" % nm})
    for p in info["pdf"]:
        nm = os.path.basename(p)
        if not re.match(r"^\d{6}.+\.pdf$", nm):
            rows.append({"项目": "其他说明文件", "说明": "应命名为“行政区代码+行政区名称+说明名称.pdf”，实际为“%s”" % nm})
    if rows:
        _set(res, "1102", "warn" if not ok_dir or True else "fail",
             "命名与规范不一致 %d 处" % len(rows), rows)
    else:
        _set(res, "1102", "pass", "目录名与三类文件命名均符合规范")

    # 1201 格式
    rows = []
    hard_fail = False
    if info["table"]:
        ext = os.path.splitext(info["table"])[1].lower()
        if ext == ".xls":
            pass
        elif ext in (".xlsx", ".xlsm"):
            rows.append({"项目": "数据表", "说明": "%s 为兼容格式，规范要求 .xls（Excel 97-2003）" % ext})
        else:
            rows.append({"项目": "数据表", "说明": "非 Excel 文件"})
            hard_fail = True
    if info["vector"]:
        if not info["vector"].lower().endswith(".gdb"):
            rows.append({"项目": "矢量数据", "说明": "规范要求 File Geodatabase（.gdb）"})
            hard_fail = True
    for p in info["pdf"]:
        if not p.lower().endswith(".pdf"):
            rows.append({"项目": "其他说明", "说明": "规范要求 PDF"})
            hard_fail = True
    if hard_fail:
        _set(res, "1201", "fail", "存在格式不符合要求的材料", rows)
    elif rows:
        _set(res, "1201", "warn", "格式基本可用，%d 处与规范有差异" % len(rows), rows)
    else:
        _set(res, "1201", "pass", "三类材料格式均符合要求")


# ---------------------------------------------------------------- 矢量加载
def _load_vector(res, st):
    path = st["vector_path"]
    if not path:
        for code in ("2101", "2102", "2201", "3101", "3102", "3103", "3201", "3202",
                     "3203", "3204", "3205", "3301", "3401", "3501", "3601", "3701",
                     "4101", "4102", "4201"):
            _set(res, code, "skip", "未提供矢量数据，无法检查")
        return
    try:
        kind, driver = geo_io.detect_format(path)
        layer_name = geo_io.pick_layer(path, spec.LAYER_TABLE)
        if not layer_name:
            raise RuntimeError("矢量文件中没有可用图层")
        layer = geo_io.read_layer(path, layer_name)
        st["layer"] = layer
        st["layers"] = geo_io.list_layers(path)
        st["vector_kind"] = kind
    except Exception as exc:
        st["errors"].append("矢量读取失败：%s" % exc)
        for code in ("2101", "2102", "2201", "3101", "3102", "3103", "3201", "3202",
                     "3203", "3204", "3205", "3301", "3401", "3501", "3601", "3701",
                     "4101", "4102", "4201"):
            _set(res, code, "fail", "矢量数据无法解析：%s" % exc)


def _load_boundary(st):
    """读取可选的行政区界线图层，结果供 2201 行政区范围检查使用。"""
    path = st.get("boundary_path")
    if not path:
        return
    if not os.path.exists(path):
        st["boundary_error"] = "行政区界线文件不存在"
        return
    try:
        kind, driver = geo_io.detect_format(path)
        if kind == "unknown":
            raise RuntimeError("行政区界线格式不支持（需 .gdb、.shp 或 .geojson）")
        layer_name = geo_io.pick_boundary_layer(path)
        if not layer_name:
            raise RuntimeError("行政区界线文件中没有面图层")
        layer = geo_io.read_layer(path, layer_name)
        geoms = [g for g in layer.geoms if g is not None and not g.is_empty
                 and g.geom_type in ("Polygon", "MultiPolygon")]
        if not geoms:
            raise RuntimeError("行政区界线图层中没有有效的面要素")
        st["boundary_geoms"] = geoms
        st["boundary_info"] = {
            "layer": layer.name,
            "features": len(geoms),
            "epsg": layer.epsg,
            "crs": layer.crs or "",
            "path": path,
        }
    except Exception as exc:
        st["boundary_error"] = str(exc)


def _check_vector(res, st):
    layer = st["layer"]
    admin = st["admin"]

    # 2101 坐标系
    epsg = layer.epsg
    if epsg is None:
        _set(res, "2101", "fail", "图层未定义坐标系（当前为 Unknown）",
             [{"项目": "坐标系", "说明": "未定义"}])
    elif epsg == spec.CRS_EPSG_PRIMARY:
        _set(res, "2101", "pass", "坐标系为 EPSG:%d（CGCS2000 地理坐标系）" % epsg)
    elif epsg in spec.CRS_EPSG_FAMILY:
        _set(res, "2101", "warn", "坐标系为 EPSG:%d，属 CGCS2000 系列投影坐标系，建议采用 EPSG:4490" % epsg,
             [{"项目": "坐标系", "说明": "EPSG:%d 为 CGCS2000 投影坐标系" % epsg}])
    else:
        _set(res, "2101", "fail", "坐标系为 EPSG:%d，不是 2000国家大地坐标系" % epsg,
             [{"项目": "坐标系", "说明": "EPSG:%d" % epsg}])

    # 2102 高程基准
    has_z = False
    try:
        for g in layer.geoms[:200]:
            if g is not None and g.has_z:
                has_z = True
                break
    except Exception:
        has_z = False
    if has_z:
        _set(res, "2102", "warn", "数据含高程值，需人工确认是否采用 1985 国家高程基准",
             [{"项目": "高程基准", "说明": "含 Z 值，需人工确认"}])
    else:
        _set(res, "2102", "pass", "平面数据，不含高程值，不涉及高程基准")

    # 3101 / 3102 / 3103
    names = [l["name"] for l in st.get("layers") or []]
    if spec.LAYER_TABLE in names or spec.LAYER_NAME_CN in names:
        _set(res, "3101", "pass", "必选图层齐备（共 %d 个图层）" % len(names))
    else:
        _set(res, "3101", "fail", "缺少必选图层 %s" % spec.LAYER_TABLE,
             [{"项目": "图层", "说明": "实际图层：%s" % ("、".join(names) or "无")}])

    if layer.name.upper() == spec.LAYER_TABLE:
        _set(res, "3102", "pass", "图层名称 / 属性表名为 %s" % layer.name)
    elif layer.name == spec.LAYER_NAME_CN:
        _set(res, "3102", "warn", "图层使用中文名“%s”，建议属性表名使用 %s" % (layer.name, spec.LAYER_TABLE),
             [{"项目": "图层名称", "说明": layer.name}])
    else:
        _set(res, "3102", "fail", "图层名称为“%s”，不符合规范" % layer.name,
             [{"项目": "图层名称", "说明": layer.name}])

    gt = (layer.geom_type or "")
    if gt in spec.LAYER_GEOMETRY_OGR:
        _set(res, "3103", "pass", "几何类型为 %s（面要素）" % gt)
    else:
        _set(res, "3103", "fail", "几何类型为 %s，规范要求面要素" % gt,
             [{"项目": "几何类型", "说明": gt}])

    # 字段结构
    actual = _user_fields(layer.fields)
    missing = [c for c in spec.FIELD_CODES if c not in actual]
    extra = [c for c in actual if c not in spec.FIELD_CODES]
    ordered = actual == spec.FIELD_CODES

    if len(actual) == len(spec.FIELD_CODES):
        _set(res, "3201", "pass", "字段数量 %d，与规范一致" % len(actual))
    else:
        rows = [{"项目": "字段数量", "说明": "规范 %d，实际 %d" % (len(spec.FIELD_CODES), len(actual))}]
        if missing:
            rows.append({"项目": "缺少字段", "说明": "、".join(missing)})
        if extra:
            rows.append({"项目": "多余字段", "说明": "、".join(extra)})
        _set(res, "3201", "fail", "字段数量 %d，规范要求 %d" % (len(actual), len(spec.FIELD_CODES)), rows)

    if not missing and not extra and ordered:
        _set(res, "3202", "pass", "16 个字段名称与顺序均符合规范")
    else:
        rows = []
        if missing:
            rows.append({"项目": "缺失字段", "说明": "、".join(missing)})
        if extra:
            rows.append({"项目": "多余字段", "说明": "、".join(extra)})
        if not ordered and not missing and not extra:
            rows.append({"项目": "字段顺序", "说明": "与规范顺序不一致"})
        status = "fail" if missing else "warn"
        _set(res, "3202", status, "字段名称与规范不一致 %d 处" % len(rows), rows)

    # 3203 类型
    rows = []
    compare = []
    idx_actual = dict((f.upper(), i) for i, f in enumerate(layer.fields))
    for f in spec.FIELDS:
        pos = idx_actual.get(f.code.upper())
        ogr = layer.ogr_types[pos] if pos is not None and pos < len(layer.ogr_types) else None
        ok = (ogr in f.ogr_types) if ogr else None
        if pos is not None and not ok:
            rows.append({"项目": f.code, "说明": "规范 %s，实际 %s" % (f.ptype, ogr)})
        compare.append({"code": f.code, "name": f.name, "ptype": f.ptype,
                        "length": f.length, "decimals": f.decimals,
                        "required": f.required, "present": pos is not None,
                        "ogr_type": ogr, "ok": ok})
    st["fields_compare"] = compare
    if rows:
        _set(res, "3203", "fail", "字段类型不符合规范 %d 处" % len(rows), rows)
    elif missing:
        _set(res, "3203", "skip", "缺失字段无法判定类型", [])
    else:
        _set(res, "3203", "pass", "16 个字段类型均符合规范")

    # 3204 长度（按取值长度核验，驱动不一定暴露列宽）
    rows = []
    maxlen = {}
    for f in spec.FIELDS:
        if f.length is None or f.code not in actual:
            continue
        col = layer.column(f.code)
        mx = 0
        for v in col:
            mx = max(mx, len(_s(v)))
        maxlen[f.code] = mx
        if mx > f.length:
            rows.append({"项目": f.code, "说明": "规范长度 %d，实测最长 %d" % (f.length, mx)})
        elif f.code in ("BSM", "YSDM", "DKDM", "XZQDM") and mx and mx != f.length:
            rows.append({"项目": f.code, "说明": "定长字段应 %d 位，实测最长 %d 位" % (f.length, mx)})
    st["field_maxlen"] = maxlen
    if rows:
        _set(res, "3204", "warn", "字段取值长度与规范存在 %d 处差异" % len(rows), rows)
    else:
        _set(res, "3204", "pass", "字段取值长度均在规范范围内")

    # 3205 小数位数
    rows = []
    f7 = spec.FIELD_BY_CODE["YDMJ"]
    if "YDMJ" in actual:
        bad = 0
        for v in layer.column("YDMJ")[:5000]:
            n = _num(v)
            if n is None:
                continue
            txt = ("%.6f" % n).rstrip("0")
            dec = len(txt.split(".")[1]) if "." in txt else 0
            if dec > (f7.decimals or 0):
                bad += 1
        if bad:
            rows.append({"项目": "YDMJ", "说明": "%d 条记录小数位超过 %d 位" % (bad, f7.decimals)})
    if rows:
        _set(res, "3205", "warn", "小数位数与规范不一致", rows)
    else:
        _set(res, "3205", "pass", "数值字段小数位数符合规范（YDMJ 保留 2 位）")

    # 3301 代码一致性
    rows = []
    for f in spec.FIELDS:
        if f.code not in actual:
            continue
        key = f.domain_key
        if key == "fixed_ysdm":
            bad = [i for i, v in enumerate(layer.column(f.code)) if _s(v) not in ("", spec.YSDM_POLYGON)]
            if bad:
                rows.append({"项目": f.code, "说明": "%d 条记录不是 %s（示例：%s）" % (
                    len(bad), spec.YSDM_POLYGON, _s(layer.column(f.code)[bad[0]]))})
        elif key in spec.CODE_TABLES:
            allowed = set(k for k, _ in spec.CODE_TABLES[key])
            bad = [i for i, v in enumerate(layer.column(f.code)) if not _is_blank(v) and _s(v) not in allowed]
            if bad:
                rows.append({"项目": f.code, "说明": "%d 条记录取值不在代码表内（示例：%s）" % (
                    len(bad), _s(layer.column(f.code)[bad[0]]))})
    if rows:
        _set(res, "3301", "fail", "代码字段取值不符合代码表 %d 处" % len(rows), rows)
    else:
        _set(res, "3301", "pass", "要素代码与 5 张代码表取值均正确")

    # 3401 数值范围
    rows = []
    if "YDMJ" in actual:
        col = layer.column("YDMJ")
        bad = [i for i, v in enumerate(col) if _num(v) is not None and _num(v) <= 0]
        blank = [i for i, v in enumerate(col) if _is_blank(v)]
        if bad:
            rows.append({"项目": "YDMJ", "说明": "%d 条记录面积不大于 0" % len(bad)})
        if blank:
            rows.append({"项目": "YDMJ", "说明": "%d 条记录面积为空" % len(blank)})
    if rows:
        _set(res, "3401", "fail", "地块面积取值超出值域（>0）", rows)
    else:
        _set(res, "3401", "pass", "地块面积均大于 0")

    # 3501 唯一性
    rows = []
    for code in ("BSM", "DKDM"):
        if code not in actual:
            continue
        seen = {}
        dup = 0
        for v in layer.column(code):
            s = _s(v)
            if not s:
                continue
            seen[s] = seen.get(s, 0) + 1
        for k, n in seen.items():
            if n > 1:
                dup += 1
                if len(rows) < 20:
                    rows.append({"项目": code, "说明": "取值 %s 重复 %d 次" % (k, n)})
        if len(rows) > 20:
            break
    if rows:
        _set(res, "3501", "fail", "标识码/地块代码存在重复", rows)
    else:
        _set(res, "3501", "pass", "标识码与地块代码均唯一")

    # 3601 必填
    rows = []
    blank_count = 0
    for f in spec.FIELDS:
        if not f.required or f.code not in actual:
            continue
        b = [i for i, v in enumerate(layer.column(f.code)) if _is_blank(v)]
        if b:
            blank_count += len(b)
            rows.append({"项目": f.code, "说明": "%d 条记录为空（首条：第 %d 行）" % (len(b), b[0] + 1)})
    if rows:
        _set(res, "3601", "fail", "必填字段存在空值，合计 %d 个单元格" % blank_count, rows)
    else:
        _set(res, "3601", "pass", "14 个必填字段均有值")

    # 3701 行政区一致性
    _check_admin_match(res, st, layer, "3701")

    # 空间拓扑
    _check_topology(res, st, layer)


def _check_admin_match(res, st, layer, code):
    admin = st["admin"]
    if "XZQDM" not in layer.fields or "XZQMC" not in layer.fields:
        _set(res, code, "skip", "缺少行政区代码或名称字段")
        return
    rows = []
    unknown = set()
    for i, (d, n) in enumerate(zip(layer.column("XZQDM"), layer.column("XZQMC"))):
        ds, ns = _s(d), _s(n)
        if not ds or not ns:
            continue
        if len(ds) != 12:
            rows.append({"项目": "XZQDM", "说明": "第 %d 行长度 %d 位，规范 12 位" % (i + 2, len(ds))})
            continue
        pre6 = ds[:6]
        if pre6 in admin:
            expect = admin[pre6]
            if expect not in ns and ns not in expect:
                rows.append({"项目": "行政区名称", "说明": "第 %d 行 %s 与代码 %s 不匹配（应为 %s）" % (i + 2, ns, ds, expect)})
        else:
            unknown.add(pre6)
        if len(rows) >= 30:
            break
    detail = "行政区代码与名称匹配"
    if unknown:
        detail = "行政区代码与名称匹配（%d 个县级代码未收录，需人工确认）" % len(unknown)
    if rows:
        _set(res, code, "fail", "行政区代码与名称不匹配 %d 处" % len(rows), rows)
    elif unknown:
        _set(res, code, "warn", detail, [{"项目": "未收录代码", "说明": "、".join(sorted(unknown)[:20])}])
    else:
        _set(res, code, "pass", detail)


def _check_topology(res, st, layer):
    epsg = layer.epsg
    geoms = layer.geoms
    valid = [g for g in geoms if g is not None]
    if not valid:
        for code in ("4101", "4102", "4201", "2201"):
            _set(res, code, "skip", "图层无可用于拓扑检查的面要素")
        return

    # 2201 行政区范围
    boundary = st.get("boundary_geoms")
    boundary_info = st.get("boundary_info") or {}
    if st.get("boundary_error"):
        _set(res, "2201", "skip", "行政区界线无法使用：%s" % st["boundary_error"])
        st["outside_idx"] = set()
        st["outside_ratio"] = {}
    elif not boundary:
        _set(res, "2201", "skip", "未提供行政区界线图层，可在数据接入页上传界线后重新检查")
        st["outside_idx"] = set()
        st["outside_ratio"] = {}
    else:
        bnd_epsg = boundary_info.get("epsg")
        crs_ok = (epsg is not None and bnd_epsg is not None and
                  (epsg == bnd_epsg or (epsg == spec.CRS_EPSG_PRIMARY and bnd_epsg == 4326)))
        if not crs_ok:
            if epsg is None:
                why = "矢量图层未定义坐标系"
            elif bnd_epsg is None:
                why = "行政区界线未定义坐标系"
            else:
                why = "行政区界线 EPSG:%s 与矢量图层 EPSG:%s 不一致" % (bnd_epsg, epsg)
            _set(res, "2201", "skip", "%s，无法进行行政区范围比对" % why)
            st["outside_idx"] = set()
            st["outside_ratio"] = {}
        else:
            out = geo_io.outside_bounds(geoms, boundary, epsg)
            st["outside_idx"] = set(i for i, _ in out)
            st["outside_ratio"] = {i: ratio for i, ratio in out}
            if out:
                rows = [{"项目": "越界要素", "说明": "标识码 %s 越界面积占比 %.1f%%" % (
                    _s(layer.records[i].get("BSM")), r * 100)} for i, r in out[:30]]
                _set(res, "2201", "fail", "%d 个要素超出行政区范围" % len(out), rows)
            else:
                _set(res, "2201", "pass", "全部要素均落在行政区界线内")

    # 4101 重叠
    total, involved, pairs = geo_io.overlap_stats(geoms, epsg)
    st["overlap_area"] = total
    st["overlap_features"] = len(involved)
    st["overlap_idx"] = set(involved)
    if total > spec.OVERLAP_TOLERANCE:
        rows = [{"项目": "重叠", "说明": "层内重叠面积合计 %.2f m²，涉及 %d 个要素、%d 对" % (total, len(involved), pairs)}]
        _set(res, "4101", "fail", "层内要素存在重叠，重叠面积 %.2f m²" % total, rows, len(involved))
    else:
        _set(res, "4101", "pass", "层内要素无重叠")

    # 4102 缝隙
    gap, holes = geo_io.gap_stats(geoms, epsg)
    st["gap_area"] = gap
    st["gap_holes"] = holes
    if gap > spec.GAP_TOLERANCE:
        _set(res, "4102", "warn", "层内存在缝隙，空洞 %d 处、面积合计 %.2f m²" % (holes, gap),
             [{"项目": "缝隙", "说明": "空洞 %d 处，面积 %.2f m²" % (holes, gap)}], holes)
    else:
        _set(res, "4102", "pass", "层内要素无缝隙")

    # 4201 碎面
    slivers = geo_io.sliver_stats(geoms, epsg, spec.SLIVER_AREA)
    st["slivers"] = slivers
    st["sliver_idx"] = set(i for i, _ in slivers)
    if slivers:
        rows = [{"项目": "碎面", "说明": "标识码 %s 面积 %.2f m²" % (
            _s(layer.records[i].get("BSM")), a)} for i, a in slivers[:30]]
        _set(res, "4201", "fail", "存在 %d 个小于 200 m² 的碎面" % len(slivers), rows, len(slivers))
    else:
        _set(res, "4201", "pass", "未发现小于 200 m² 的碎面")


# ---------------------------------------------------------------- 数据表
def _load_table(res, st):
    path = st["table_path"]
    if not path:
        for code in ("5101", "5102", "5201", "5202", "5203", "5204", "5205",
                     "5301", "5501", "5601"):
            _set(res, code, "skip", "未提供数据表，无法检查")
        return
    try:
        tb = table_io.read_table(path)
        st["table"] = tb
    except Exception as exc:
        st["errors"].append("数据表读取失败：%s" % exc)
        for code in ("5101", "5102", "5201", "5202", "5203", "5204", "5205",
                     "5301", "5501", "5601"):
            _set(res, code, "fail", "数据表无法解析：%s" % exc)


def _check_table(res, st):
    tb = st["table"]
    admin = st["admin"]
    rows_n = tb["n"]
    _set(res, "5101", "pass", "数据表已提供，共 %d 条记录" % rows_n)

    nm = os.path.basename(tb["path"])
    if TABLE_RE.match(nm):
        _set(res, "5102", "pass", "表格名称为 %s" % nm)
    else:
        _set(res, "5102", "warn", "表格命名与规范不一致", [{"项目": "文件名", "说明": nm}])

    headers = tb["headers"]
    # 5201 数量
    if len(headers) == spec.TABLE_COLUMN_COUNT:
        _set(res, "5201", "pass", "表格字段数量 %d，与规范一致" % len(headers))
    else:
        _set(res, "5201", "fail", "表格字段数量 %d，规范要求 %d" % (len(headers), spec.TABLE_COLUMN_COUNT),
             [{"项目": "列数", "说明": "规范 %d，实际 %d" % (spec.TABLE_COLUMN_COUNT, len(headers))}])

    # 5202 名称
    miss = [c for c in spec.TABLE_COLUMNS if c not in headers]
    extra = [c for c in headers if c not in spec.TABLE_COLUMNS]
    order_ok = headers[:len(spec.TABLE_COLUMNS)] == spec.TABLE_COLUMNS
    if not miss and not extra and order_ok:
        _set(res, "5202", "pass", "19 个表头名称与顺序均符合规范")
    else:
        rows = []
        if miss:
            rows.append({"项目": "缺失表头", "说明": "、".join(miss)})
        if extra:
            rows.append({"项目": "多余表头", "说明": "、".join(extra)})
        if not miss and not extra and not order_ok:
            rows.append({"项目": "表头顺序", "说明": "与规范顺序不一致"})
        _set(res, "5202", "fail" if miss else "warn", "表头与规范不一致 %d 处" % len(rows), rows)

    # 5203 类型 / 5204 长度 / 5205 小数
    idx = dict((h, i) for i, h in enumerate(headers))
    type_rows, len_rows, dec_rows = [], [], []
    compare = []
    for f in spec.FIELDS:
        i = idx.get(f.name)
        vals = [r[i] for r in tb["rows"]] if i is not None else []
        nonblank = [v for v in vals if not _is_blank(v)]
        ok_type = None
        if i is not None:
            if f.ptype == "Float":
                bad = [v for v in nonblank if _num(v) is None]
                ok_type = not bad
                if bad:
                    type_rows.append({"项目": f.name, "说明": "%d 个单元格不是数值（示例：%s）" % (len(bad), _s(bad[0]))})
            elif f.ptype in ("Time", "Date"):
                ok_type = True
            else:
                ok_type = True
            if f.length:
                over = [v for v in nonblank if len(_s(v)) > f.length]
                if over:
                    len_rows.append({"项目": f.name, "说明": "%d 个单元格超过 %d 位（示例：%s）" % (len(over), f.length, _s(over[0])[:30])})
            if f.code == "YDMJ":
                bad = 0
                for v in nonblank:
                    n = _num(v)
                    if n is None:
                        continue
                    txt = ("%.6f" % n).rstrip("0")
                    if "." in txt and len(txt.split(".")[1]) > (f.decimals or 0):
                        bad += 1
                if bad:
                    dec_rows.append({"项目": f.name, "说明": "%d 个单元格小数位超过 %d 位" % (bad, f.decimals)})
        compare.append({"name": f.name, "code": f.code, "present": i is not None,
                        "ok": ok_type, "maxlen": max([len(_s(v)) for v in nonblank]) if nonblank else 0})
    st["table_compare"] = compare

    if type_rows:
        _set(res, "5203", "fail", "表格字段类型不符合规范 %d 处" % len(type_rows), type_rows)
    elif miss:
        _set(res, "5203", "skip", "缺失表头无法判定类型")
    else:
        _set(res, "5203", "pass", "表格数值字段类型正确")

    if len_rows:
        _set(res, "5204", "warn", "单元格长度超过规范 %d 处" % len(len_rows), len_rows)
    else:
        _set(res, "5204", "pass", "单元格长度均在规范范围内")

    if dec_rows:
        _set(res, "5205", "warn", "小数位数不符合规范", dec_rows)
    else:
        _set(res, "5205", "pass", "地块面积保留 2 位小数")

    # 5301 代码一致性
    rows = []
    for f in spec.FIELDS:
        if not f.domain_key:
            continue
        i = idx.get(f.name)
        if i is None:
            continue
        key = f.domain_key
        if key in spec.CODE_TABLES:
            allowed = set(k for k, _ in spec.CODE_TABLES[key])
            bad = [r[i] for r in tb["rows"] if not _is_blank(r[i]) and _s(r[i]) not in allowed]
            if bad:
                rows.append({"项目": f.name, "说明": "%d 行取值不在代码表内（示例：%s）" % (len(bad), _s(bad[0]))})
        elif key == "fixed_ysdm":
            bad = [r[i] for r in tb["rows"] if not _is_blank(r[i]) and _s(r[i]) != spec.YSDM_TABLE]
            if bad:
                rows.append({"项目": f.name, "说明": "%d 行不是 %s" % (len(bad), spec.YSDM_TABLE)})
    if rows:
        _set(res, "5301", "fail", "表格代码字段取值不符合代码表 %d 处" % len(rows), rows)
    else:
        _set(res, "5301", "pass", "表格代码字段取值符合代码表")

    # 5501 唯一性
    bsm_i = idx.get("标识码")
    rows = []
    if bsm_i is not None:
        seen = {}
        for r in tb["rows"]:
            s = _s(r[bsm_i])
            if s:
                seen[s] = seen.get(s, 0) + 1
        for k, n in seen.items():
            if n > 1:
                rows.append({"项目": "标识码", "说明": "%s 重复 %d 次" % (k, n)})
    if rows:
        _set(res, "5501", "fail", "数据表标识码存在重复", rows)
    else:
        _set(res, "5501", "pass", "数据表标识码唯一")

    # 5601 必填
    rows = []
    total = 0
    for f in spec.FIELDS:
        if not f.required:
            continue
        i = idx.get(f.name)
        if i is None:
            continue
        b = [k for k, r in enumerate(tb["rows"]) if _is_blank(r[i])]
        if b:
            total += len(b)
            rows.append({"项目": f.name, "说明": "%d 行为空（首行：第 %d 行）" % (len(b), b[0] + 2)})
    if rows:
        _set(res, "5601", "fail", "必填列为空，合计 %d 个单元格" % total, rows)
    else:
        _set(res, "5601", "pass", "14 个必填列均已填写")


# ---------------------------------------------------------------- 图属一致
def _check_cross(res, st):
    layer, tb = st.get("layer"), st.get("table")
    if layer is None or tb is None:
        for code in ("3801", "3802", "3803"):
            _set(res, code, "skip", "缺少矢量或数据表，无法比对")
        return
    idx = dict((h, i) for i, h in enumerate(tb["headers"]))
    if "标识码" not in idx:
        for code in ("3801", "3802", "3803"):
            _set(res, code, "skip", "数据表缺少标识码列")
        return

    if layer.n == tb["n"]:
        _set(res, "3801", "pass", "数据表 %d 条与矢量 %d 个要素一致" % (tb["n"], layer.n))
    else:
        _set(res, "3801", "fail", "数据表 %d 条、矢量 %d 个要素，数量不一致" % (tb["n"], layer.n),
             [{"项目": "数量", "说明": "数据表 %d / 矢量 %d" % (tb["n"], layer.n)}])

    vec_ids = set(_s(v) for v in layer.column("BSM") if _s(v))
    tab_ids = set(_s(r[idx["标识码"]]) for r in tb["rows"] if _s(r[idx["标识码"]]))
    only_vec = sorted(vec_ids - tab_ids)
    only_tab = sorted(tab_ids - vec_ids)
    if not only_vec and not only_tab:
        _set(res, "3802", "pass", "标识码集合完全一致（%d 个）" % len(vec_ids))
    else:
        rows = []
        if only_vec:
            rows.append({"项目": "仅矢量存在", "说明": "、".join(only_vec[:10])})
        if only_tab:
            rows.append({"项目": "仅数据表存在", "说明": "、".join(only_tab[:10])})
        _set(res, "3802", "fail", "标识码集合不一致：仅矢量 %d 个、仅数据表 %d 个" % (len(only_vec), len(only_tab)), rows)

    # 3803 面积一致性
    mj_i = idx.get("地块面积")
    rows = []
    if mj_i is not None:
        area_by_id = {}
        for i, rec in enumerate(layer.records):
            bsm = _s(rec.get("BSM"))
            if bsm:
                area_by_id[bsm] = geo_io.area_m2(layer.geoms[i], layer.epsg)
        for r in tb["rows"]:
            bsm = _s(r[idx["标识码"]])
            v = _num(r[mj_i])
            if not bsm or v is None or v <= 0:
                continue
            garea = area_by_id.get(bsm)
            if garea is None or garea <= 0:
                continue
            dev = abs(v - garea) / garea
            if dev > spec.AREA_TOLERANCE and len(rows) < 30:
                rows.append({"项目": "面积偏差", "说明": "%s 属性 %.2f m² / 图形 %.2f m²（偏差 %.1f%%）" % (
                    bsm, v, garea, dev * 100)})
    if rows:
        _set(res, "3803", "warn", "%d 个地块面积与图形面积偏差超过 5%%" % len(rows), rows)
    else:
        _set(res, "3803", "pass", "地块面积与图形面积偏差均在 5% 以内")


# ---------------------------------------------------------------- 汇总
def _summarize(res):
    checks = [res[c.code] for c in spec.CHECKS]
    n = len(checks)
    p = sum(1 for c in checks if c["status"] == "pass")
    f = sum(1 for c in checks if c["status"] == "fail")
    w = sum(1 for c in checks if c["status"] == "warn")
    s = sum(1 for c in checks if c["status"] == "skip")
    score = round((p + 0.5 * w) / n * 100, 1) if n else 0.0
    if f:
        verdict = spec.VERDICT_FAIL
    elif w:
        verdict = spec.VERDICT_WARN
    else:
        verdict = spec.VERDICT_PASS
    return {"total": n, "pass": p, "fail": f, "warn": w, "skip": s,
            "score": score, "verdict": verdict,
            "executed": n - s}


def _vector_brief(st):
    layer = st.get("layer")
    if layer is None:
        return None
    from collections import Counter
    geom_counter = Counter()
    total_area = 0.0
    for g in layer.geoms:
        a = geo_io.area_m2(g, layer.epsg)
        total_area += a
        if g is None:
            geom_counter["空几何"] += 1
        else:
            geom_counter[g.geom_type] += 1
    return {
        "name": layer.name,
        "crs": str(layer.crs or ""),
        "epsg": layer.epsg,
        "geom_type": layer.geom_type,
        "features": layer.n,
        "fields": _user_fields(layer.fields),
        "field_count": len(_user_fields(layer.fields)),
        "total_area_m2": round(total_area, 2),
        "drivers": layer.driver,
        "geom_types": dict(geom_counter),
        "layers": st.get("layers") or [],
    }


def _table_brief(st):
    tb = st.get("table")
    if tb is None:
        return None
    return {
        "path": tb["path"], "sheet": tb["sheet"], "kind": tb["kind"],
        "headers": tb["headers"], "n": tb["n"],
        "preview": tb["rows"][:8],
    }


def _spec_brief():
    return {
        "fields": [{"no": f.no, "code": f.code, "name": f.name, "type": f.ptype,
                    "length": f.length, "decimals": f.decimals,
                    "required": f.required} for f in spec.FIELDS],
        "code_tables": dict((k, [{"code": c, "name": n} for c, n in v])
                            for k, v in spec.CODE_TABLES.items()),
        "code_titles": spec.CODE_TABLE_TITLES,
        "table_columns": spec.TABLE_COLUMNS,
        "element_codes": spec.ELEMENT_CODES,
        "crs": spec.CRS_REQUIRED,
        "datum": spec.DATUM_REQUIRED,
    }
