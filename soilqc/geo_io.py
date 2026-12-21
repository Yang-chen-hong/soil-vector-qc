# -*- coding: utf-8 -*-
"""soilqc.geo_io —— 矢量数据读取与几何工具

支持格式：
  * File Geodatabase（*.gdb 目录，OpenFileGDB 驱动）
  * Shapefile（*.shp）
  * GeoJSON（*.json / *.geojson）

面积口径：经纬度数据采用以图幅中心为原点的等积圆柱（正弦）投影近似到米，
在市级尺度上与椭球面积偏差小于千分之一；投影坐标系数据直接取平面面积。
"""
import math
import os

from . import deps

deps.ensure_path()

import numpy as np  # noqa: E402
import pyogrio      # noqa: E402
import shapely      # noqa: E402
from shapely.geometry import shape  # noqa: E402
from shapely.ops import unary_union  # noqa: E402

WGS84_A = 6378137.0


# ------------------------------------------------------------------ 格式识别
def detect_format(path):
    """返回 (kind, driver)。kind ∈ gdb / shp / geojson / unknown"""
    if not path:
        return "unknown", None
    low = path.lower()
    if os.path.isdir(path) and low.endswith(".gdb"):
        return "gdb", "OpenFileGDB"
    if os.path.isfile(path):
        if low.endswith(".shp"):
            return "shp", "ESRI Shapefile"
        if low.endswith(".geojson") or low.endswith(".json"):
            return "geojson", "GeoJSON"
    if os.path.isdir(path):
        # 目录里只有一个 .gdb 时也接受
        subs = [d for d in os.listdir(path) if d.lower().endswith(".gdb")]
        if len(subs) == 1:
            return "gdb", "OpenFileGDB"
    return "unknown", None


def list_layers(path):
    """列出图层：[{name, geometry_type, features}]"""
    try:
        raw = pyogrio.list_layers(path)
    except Exception:
        return []
    out = []
    for item in raw:
        try:
            name, gtype = item[0], item[1]
        except Exception:
            continue
        try:
            n = int(pyogrio.read_info(path, layer=name).get("features") or 0)
        except Exception:
            n = 0
        out.append({"name": str(name), "geometry_type": str(gtype), "features": n})
    return out


def crs_to_epsg(crs_text):
    if not crs_text:
        return None
    import re
    m = re.search(r"EPSG:(\d{4,5})", str(crs_text), re.I)
    if m:
        return int(m.group(1))
    return None


def crs_is_geographic(epsg):
    return epsg == 4490


# ------------------------------------------------------------------ 读取
class LayerData(object):
    def __init__(self, name, crs, geom_type, fields, ogr_types, dtypes,
                 records, geoms, driver, path):
        self.name = name
        self.crs = crs
        self.epsg = crs_to_epsg(crs)
        self.geom_type = geom_type
        self.fields = fields
        self.ogr_types = ogr_types
        self.dtypes = dtypes
        self.records = records          # list[dict]
        self.geoms = geoms              # list[shapely geometry]（可能含 None）
        self.driver = driver
        self.path = path

    @property
    def n(self):
        return len(self.records)

    def column(self, code):
        return [r.get(code) for r in self.records]


def read_layer(path, layer=None):
    out = pyogrio.raw.read(path, layer=layer)
    if len(out) == 4:                       # pyogrio >= 0.10: (meta, index, geom, fields)
        meta, _index, geometry, field_data = out
    else:                                   # 兼容 3 元组返回
        meta, geometry, field_data = out
    raw_fields = meta.get("fields")
    fields = [str(f) for f in list(raw_fields)] if raw_fields is not None else []
    raw_ogr = meta.get("ogr_types")
    ogr_types = [str(t) for t in list(raw_ogr)] if raw_ogr is not None else []
    raw_dt = meta.get("dtypes")
    dtypes = [str(t) for t in list(raw_dt)] if raw_dt is not None else []
    n = len(geometry) if geometry is not None else 0
    records = []
    for i in range(n):
        rec = {}
        for j, f in enumerate(fields):
            try:
                v = field_data[j][i]
            except Exception:
                v = None
            rec[f] = v
        records.append(rec)
    geoms = []
    for i in range(n):
        g = None
        try:
            if geometry is not None and geometry[i] is not None:
                g = shapely.from_wkb(geometry[i])
                if g is not None and g.is_empty:
                    g = None
        except Exception:
            g = None
        geoms.append(g)
    return LayerData(
        name=str(meta.get("layer_name") or layer or ""),
        crs=meta.get("crs"),
        geom_type=str(meta.get("geometry_type") or ""),
        fields=fields, ogr_types=ogr_types, dtypes=dtypes,
        records=records, geoms=geoms,
        driver=str(meta.get("driver") or ""), path=path,
    )


def pick_layer(path, preferred=None):
    """按属性表名/中文名优先选取图层，否则取第一个面图层。"""
    layers = list_layers(path)
    if not layers:
        return None
    names = [l["name"] for l in layers]
    for cand in ([preferred] if preferred else []):
        if cand and cand in names:
            return cand
    for l in layers:
        if l["name"].upper() == "JSYDTRHJZL":
            return l["name"]
    for l in layers:
        if l["name"] == "建设用地土壤环境质量":
            return l["name"]
    for l in layers:
        if "polygon" in l["geometry_type"].lower():
            return l["name"]
    return names[0]


def pick_boundary_layer(path):
    """选取行政区界线面图层；优先图层名含“界线/行政区/boundary”，否则取面要素最多的面图层。"""
    layers = list_layers(path)
    if not layers:
        return None
    polys = [l for l in layers if "polygon" in (l.get("geometry_type") or "").lower()]
    if not polys:
        return None
    keys = ("界线", "行政区", "区划", "boundary", "xzq", "admin")
    for l in polys:
        name = (l.get("name") or "").lower()
        if any(k in name for k in keys):
            return l["name"]
    polys.sort(key=lambda l: int(l.get("features") or 0), reverse=True)
    return polys[0]["name"]


# ------------------------------------------------------------------ 几何口径
def _sine_projection(geom, lon0=None, lat0=None):
    """以 (lon0, lat0) 为原点的等积正弦投影，返回米制几何。"""
    if geom is None or geom.is_empty:
        return None
    minx, miny, maxx, maxy = geom.bounds
    if lon0 is None:
        lon0 = (minx + maxx) / 2.0
    if lat0 is None:
        lat0 = (miny + maxy) / 2.0
    k = math.radians(1.0) * WGS84_A * math.cos(math.radians(lat0))

    def _tx(x, y, z=None):
        return ((x - lon0) * k, (y - lat0) * math.radians(1.0) * WGS84_A)

    return shapely.ops.transform(_tx, geom)


def metric_geometry(geom, epsg):
    """按坐标系口径把几何换算成米制，用于面积/拓扑长度计算。"""
    if geom is None or geom.is_empty:
        return None
    if epsg is not None and epsg != 4490:
        return geom        # 已是投影坐标系，单位米
    return _sine_projection(geom)


def metric_geometries(geoms, epsg, extra=None):
    """把一组几何投影到同一原点，保证要素之间的相对位置不变。

    返回 [(原始下标, 米制几何)]，None 几何被跳过。
    """
    valid = [(i, g) for i, g in enumerate(geoms) if g is not None and not g.is_empty]
    if not valid:
        return []
    if epsg is not None and epsg != 4490:
        return valid
    boxes = [g.bounds for _, g in valid]
    for g in (extra or []):
        if g is not None and not g.is_empty:
            boxes.append(g.bounds)
    minx = min(b[0] for b in boxes)
    miny = min(b[1] for b in boxes)
    maxx = max(b[2] for b in boxes)
    maxy = max(b[3] for b in boxes)
    lon0 = (minx + maxx) / 2.0
    lat0 = (miny + maxy) / 2.0
    return [(i, _sine_projection(g, lon0, lat0)) for i, g in valid]


def area_m2(geom, epsg):
    g = metric_geometry(geom, epsg)
    if g is None:
        return 0.0
    try:
        return float(g.area)
    except Exception:
        return 0.0


# ------------------------------------------------------------------ 拓扑检查
def overlap_stats(geoms, epsg):
    """层内重叠：返回 (重叠面积合计, 参与重叠的要素下标集合, 重叠对数)"""
    valid = metric_geometries(geoms, epsg)
    pairs = 0
    involved = set()
    # 先用包络框粗筛，避免 O(n²) 全量相交
    n = len(valid)
    for a in range(n):
        ia, ga = valid[a]
        ba = ga.bounds
        for b in range(a + 1, n):
            ib, gb = valid[b]
            bb = gb.bounds
            if ba[2] < bb[0] or bb[2] < ba[0] or ba[3] < bb[1] or bb[3] < ba[1]:
                continue
            try:
                if not ga.intersects(gb):
                    continue
                inter = ga.intersection(gb)
                if inter.is_empty or inter.area <= 0.01:
                    continue
                pairs += 1
                involved.add(ia)
                involved.add(ib)
            except Exception:
                continue
    total = 0.0
    if valid:
        try:
            u = unary_union([g for _, g in valid])
            total = sum(g.area for _, g in valid) - u.area
        except Exception:
            total = 0.0
    return max(0.0, total), involved, pairs


def gap_stats(geoms, epsg):
    """层内缝隙：合并后内部空洞（内环）面积合计。返回 (缝隙面积, 空洞数)"""
    gs = [g for _, g in metric_geometries(geoms, epsg)]
    if not gs:
        return 0.0, 0
    try:
        u = unary_union(gs)
    except Exception:
        return 0.0, 0
    total = 0.0
    holes = 0
    polys = []
    if u.geom_type == "Polygon":
        polys = [u]
    elif u.geom_type == "MultiPolygon":
        polys = list(u.geoms)
    elif u.geom_type == "GeometryCollection":
        polys = [g for g in u.geoms if g.geom_type in ("Polygon", "MultiPolygon")]
    for p in polys:
        if p.geom_type == "MultiPolygon":
            inner = list(p.geoms)
        else:
            inner = [p]
        for pp in inner:
            for ring in pp.interiors:
                try:
                    from shapely.geometry import Polygon
                    holes += 1
                    total += abs(Polygon(ring).area)
                except Exception:
                    continue
    return float(total), holes


def sliver_stats(geoms, epsg, threshold):
    """碎面：面积小于阈值的要素。返回 [(下标, 面积)]"""
    out = []
    for i, g in metric_geometries(geoms, epsg):
        if g.area < threshold:
            out.append((i, float(g.area)))
    return out


def outside_bounds(geoms, boundary_geoms, epsg):
    """越界要素：不完全落在行政区界线内的要素。返回 [(下标, 越界比例)]"""
    if not boundary_geoms:
        return []
    from shapely.geometry import Polygon  # noqa: F401
    if epsg is not None and epsg != 4490:
        pairs = [(i, g) for i, g in enumerate(geoms) if g is not None and not g.is_empty]
        bnd_parts = [g for g in boundary_geoms if g is not None and not g.is_empty]
    else:
        # 经纬度数据：要素与界线必须使用同一投影原点和比例。
        # 这里按原始经纬度计算原点，再与 metric_geometries 的投影保持一致。
        pairs = metric_geometries(geoms, epsg, extra=boundary_geoms)
        raw_geoms = [g for g in geoms if g is not None and not g.is_empty]
        boxes = [g.bounds for g in raw_geoms] + [g.bounds for g in boundary_geoms if g is not None and not g.is_empty]
        minx = min(b[0] for b in boxes); miny = min(b[1] for b in boxes)
        maxx = max(b[2] for b in boxes); maxy = max(b[3] for b in boxes)
        lon0 = (minx + maxx) / 2.0
        lat0 = (miny + maxy) / 2.0
        bnd_parts = [_sine_projection(g, lon0, lat0) for g in boundary_geoms
                     if g is not None and not g.is_empty]
    bnd = unary_union(bnd_parts)
    out = []
    for i, g in pairs:
        try:
            if bnd.covers(g):
                continue
            inter = g.intersection(bnd)
            a = g.area or 1.0
            out.append((i, max(0.0, 1.0 - (inter.area / a))))
        except Exception:
            continue
    return out


# ------------------------------------------------------------------ 界面预览
def _ring_coords(ring, limit=240):
    xs = list(ring.coords)
    if len(xs) > limit:
        step = max(1, len(xs) // limit)
        xs = xs[::step]
        if xs[-1] != list(ring.coords)[-1]:
            xs.append(list(ring.coords)[-1])
    return [[round(float(x), 7), round(float(y), 7)] for x, y in xs]


def preview_polygons(geoms, max_features=300):
    """把几何转成界面可直接绘制的多边形列表。"""
    out = []
    for g in geoms:
        if g is None:
            continue
        if len(out) >= max_features:
            break
        try:
            polys = [g] if g.geom_type == "Polygon" else list(g.geoms)
        except Exception:
            continue
        for p in polys:
            if p.geom_type != "Polygon":
                continue
            out.append({
                "outer": _ring_coords(p.exterior),
                "holes": [_ring_coords(r) for r in p.interiors],
            })
    return out
