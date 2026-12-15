# -*- coding: utf-8 -*-
"""soilqc.spec —— 数据规范常量层

依据：《建设用地土壤环境质量数据叠加至国土空间规划"一张图"技术要求（试行）》
（湖南省生态环境厅办公室，2025 年 3 月 25 日）
  - 表 2  建设用地土壤环境质量数据表属性结构描述表
  - 表 3  要素图层
  - 表 4  建设用地土壤环境质量属性结构描述表（属性表名 JSYDTRHJZL）
  - 表 5  数据质量检查内容表
  - 附表   属性值代码表（表 1 ~ 表 5）
本模块只存放"规范本身"，不含任何检查逻辑。
"""

APP_NAME = "建设用地土壤环境质量数据质检核验软件"
APP_VERSION = "V1.0"
APP_SUBTITLE = "国土空间规划“一张图”数据合规核验工作台"

# ---------------------------------------------------------------- 数学基础
CRS_REQUIRED = "2000国家大地坐标系(CGCS2000)"
CRS_EPSG_PRIMARY = 4490          # CGCS2000 地理坐标系（经纬度）
CRS_EPSG_FAMILY = list(range(4490, 4555))   # CGCS2000 系列（含高斯-克吕格投影）
DATUM_REQUIRED = "1985国家高程基准"

# ---------------------------------------------------------------- 要素代码
YSDM_POLYGON = "2080050600"      # 建设用地土壤环境质量（面）
YSDM_TABLE = "2080070209"        # 建设用地土壤环境质量数据表
ELEMENT_CODES = [
    ("2080000000", "分析评价信息要素"),
    ("2080050000", "双评价空间要素"),
    ("2080050600", "建设用地土壤环境质量"),
    ("2080070000", "双评价表格要素"),
    ("2080070209", "建设用地土壤环境质量数据表"),
]

# ---------------------------------------------------------------- 图层
LAYER_NAME_CN = "建设用地土壤环境质量"
LAYER_TABLE = "JSYDTRHJZL"
LAYER_GEOMETRY = "面"
LAYER_GEOMETRY_OGR = ("Polygon", "MultiPolygon")

# ---------------------------------------------------------------- 字段结构（表 2 / 表 4）
class Field(object):
    """一个属性字段的规范定义。"""

    __slots__ = ("no", "code", "name", "ptype", "length", "decimals",
                 "required", "domain_key", "note")

    def __init__(self, no, code, name, ptype, length, decimals,
                 required=True, domain_key=None, note=""):
        self.no = no
        self.code = code
        self.name = name
        self.ptype = ptype          # Char / Float / Time / Date / Text
        self.length = length        # int 或 None
        self.decimals = decimals    # int 或 None
        self.required = required
        self.domain_key = domain_key
        self.note = note

    @property
    def ogr_types(self):
        """该逻辑类型允许的 OGR 字段类型。"""
        if self.ptype == "Float":
            return ("OFTReal", "OFTInteger", "OFTInteger64")
        if self.ptype in ("Time", "Date"):
            return ("OFTString", "OFTDate", "OFTDateTime", "OFTTime", "OFTInteger", "OFTInteger64")
        return ("OFTString", "OFTWideString")

    def __repr__(self):
        return "<Field %s %s>" % (self.code, self.ptype)


FIELDS = [
    Field(1, "BSM", "标识码", "Char", 18, 0, True, None,
          "6 位行政区代码 + 4 位扩展码（固定 0000）+ 8 位顺序码"),
    Field(2, "YSDM", "要素代码", "Char", 10, 0, True, "fixed_ysdm"),
    Field(3, "XZQDM", "行政区代码", "Char", 12, 0, True, "xzqdm",
          "按 6 位码填写到县，跨市县地块需分割图斑"),
    Field(4, "XZQMC", "行政区名称", "Char", 100, 0, True, "xzqmc"),
    Field(5, "DKMC", "地块名称", "Char", 100, 0, True, None,
          "全国建设用地土壤环境管理系统中的名称"),
    Field(6, "DKDM", "地块代码", "Char", 18, 0, True, None,
          "全国建设用地土壤环境管理系统中的代码"),
    Field(7, "YDMJ", "地块面积", "Float", 32, 2, True, "positive",
          "椭球面积，单位平方米，与三调口径一致"),
    Field(8, "DKTRWRFXGKHXFJD", "地块土壤污染风险管控和修复阶段", "Char", 2, 0, True,
          "DKTRWRFXGKHXFJD"),
    Field(9, "TRWRFXGKHXFJDWCSJ", "土壤污染风险管控和修复阶段完成时间", "Time", None, None,
          True, "date_or_slash", "YYYYMMDD，不涉及或未完成填 /"),
    Field(10, "TRHJZL", "土壤环境质量", "Char", 2, 0, True, "TRHJZL"),
    Field(11, "DXSZL", "地下水质量", "Char", 2, 0, True, "DXSZL"),
    Field(12, "TRWRFXPGQK", "土壤污染风险评估情况", "Char", 2, 0, True, "TRWRFXPGQK"),
    Field(13, "TRWRFXGKHXFMLGLQK", "土壤污染风险管控和修复名录管理情况", "Char", 2, 0,
          True, "TRWRFXGKHXFMLGLQK"),
    Field(14, "HQGLYQ", "后期管理要求", "Text", None, None, False, None),
    Field(15, "DKSJZXGXSJ", "地块数据最新更新时间", "Date", None, None, True, "date_8",
          "精准到日"),
    Field(16, "BZ", "备注", "Char", 255, 0, False, None),
]

FIELD_BY_CODE = dict((f.code, f) for f in FIELDS)
FIELD_CODES = [f.code for f in FIELDS]
REQUIRED_CODES = [f.code for f in FIELDS if f.required]

# ---------------------------------------------------------------- 数据表（附件 2）
TABLE_TITLE = "建设用地土壤环境质量数据表"
TABLE_COLUMNS = (
    ["序号", "市州", "区县"] + [f.name for f in FIELDS]
)
TABLE_COLUMN_COUNT = len(TABLE_COLUMNS)     # 19

# ---------------------------------------------------------------- 附表：属性值代码表
CODE_TABLES = {
    "DKTRWRFXGKHXFJD": [
        ("01", "未调查"), ("02", "调查"), ("03", "风险评估"), ("04", "风险管控"),
        ("05", "修复"), ("06", "管控及修复"), ("07", "风险管控效果评估"),
        ("08", "修复效果评估"), ("09", "管控及修复效果评估"),
    ],
    "TRHJZL": [
        ("01", "未完成调查"), ("02", "不超标"),
        ("03", "超建设用地第一类用地筛选值"), ("04", "超建设用地第二类用地筛选值"),
        ("05", "超建设用地第一类用地管制值"), ("06", "超建设用地第二类用地管制值"),
    ],
    "DXSZL": [
        ("01", "不涉及调查"), ("02", "未完成调查"), ("03", "不超标"), ("04", "超标"),
    ],
    "TRWRFXPGQK": [
        ("01", "无需风险评估"), ("02", "未完成风险评估"),
        ("03", "风险可接受"), ("04", "风险不可接受"),
    ],
    "TRWRFXGKHXFMLGLQK": [
        ("01", "未纳入名录"), ("02", "在名录中"), ("03", "已移出名录"),
    ],
}

CODE_TABLE_TITLES = {
    "DKTRWRFXGKHXFJD": "地块土壤污染风险管控和修复阶段代码表",
    "TRHJZL": "土壤环境质量代码表",
    "DXSZL": "地下水环境质量代码表",
    "TRWRFXPGQK": "土壤污染风险评估情况代码表",
    "TRWRFXGKHXFMLGLQK": "土壤污染风险管控和修复名录管理情况代码表",
}

# ---------------------------------------------------------------- 检查项（表 5）
class Check(object):
    __slots__ = ("code", "cat", "item", "content", "target", "extra")

    def __init__(self, code, cat, item, content, target, extra=False):
        self.code = code
        self.cat = cat
        self.item = item
        self.content = content
        self.target = target
        self.extra = extra

    @property
    def group(self):
        return self.code[0]


CAT_COMPLETE = "数据完整性检查"
CAT_BASE = "空间数据基本检查"
CAT_STANDARD = "空间属性数据标准性检查"
CAT_TABLE = "表格数据检查"
CAT_CROSS = "图属一致性检查"

CHECKS = [
    Check("1101", CAT_COMPLETE, "目录及文件规范性",
          "是否符合《技术要求》对电子成果数据内容的要求，是否存在缺失", "所有电子数据"),
    Check("1102", CAT_COMPLETE, "目录及文件规范性",
          "是否符合《技术要求》对目录结构和文件命名的要求", "所有电子数据"),
    Check("1201", CAT_COMPLETE, "数据格式正确性",
          "是否符合《技术要求》规定的文件格式", "所有电子数据"),
    Check("2101", CAT_BASE, "数据基础",
          "坐标系统是否采用“2000国家大地坐标系”", "所有图层"),
    Check("2102", CAT_BASE, "数据基础",
          "高程系统是否采用“1985国家高程基准”", "所有图层"),
    Check("2201", CAT_BASE, "行政区范围",
          "除行政区划以外的图层要素是否超出行政区划范围", "所有图层"),
    Check("3101", CAT_STANDARD, "图层完整性",
          "必选图层是否齐备，是否符合《技术要求》", "所有图层"),
    Check("3102", CAT_STANDARD, "图层完整性",
          "图层名称是否符合《技术要求》", "所有图层"),
    Check("3103", CAT_STANDARD, "图层完整性",
          "图层类型是否符合《技术要求》", "所有图层"),
    Check("3201", CAT_STANDARD, "属性数据结构一致性",
          "图层属性字段的数量是否符合《技术要求》", "所有图层"),
    Check("3202", CAT_STANDARD, "属性数据结构一致性",
          "图层属性字段的字段名称是否符合《技术要求》", "所有图层"),
    Check("3203", CAT_STANDARD, "属性数据结构一致性",
          "图层属性字段的字段类型是否符合《技术要求》", "所有图层"),
    Check("3204", CAT_STANDARD, "属性数据结构一致性",
          "图层属性字段的字段长度是否符合《技术要求》", "所有图层"),
    Check("3205", CAT_STANDARD, "属性数据结构一致性",
          "图层属性字段的字段小数位数是否符合《技术要求》", "所有图层"),
    Check("3301", CAT_STANDARD, "代码一致性",
          "字段值是代码的，字段取值是否符合《技术要求》", "字段取值是代码的图层"),
    Check("3401", CAT_STANDARD, "数值范围符合性",
          "字段取值是否符合《技术要求》规定的值域范围", "字段取值是数值的图层"),
    Check("3501", CAT_STANDARD, "编号唯一性",
          "编号字段取值是否唯一", "包含编号字段的图层"),
    Check("3601", CAT_STANDARD, "字段必填性",
          "必填字段是否不为空", "所有图层"),
    Check("3701", CAT_STANDARD, "图层内属性一致性",
          "行政区代码字段值与行政区名称字段值是否匹配", "所有图层"),
    Check("4101", CAT_STANDARD, "面层内拓扑关系",
          "层内要素是否重叠", "所有面图层"),
    Check("4102", CAT_STANDARD, "面层内拓扑关系",
          "层内要素是否有缝隙", "所有面图层"),
    Check("4201", CAT_STANDARD, "碎面检查",
          "面层是否存在实地小于 200 平方米的碎面", "所有面图层"),
    Check("5101", CAT_TABLE, "表格完整性",
          "必选表格是否齐备，是否符合《技术要求》", "必选表格"),
    Check("5102", CAT_TABLE, "表格完整性",
          "表格名称是否符合《技术要求》", "所有表格"),
    Check("5201", CAT_TABLE, "表格数据结构一致性",
          "表格字段的数量是否符合《技术要求》", "所有表格"),
    Check("5202", CAT_TABLE, "表格数据结构一致性",
          "表格字段的字段名称是否符合《技术要求》", "所有表格"),
    Check("5203", CAT_TABLE, "表格数据结构一致性",
          "表格字段的字段类型是否符合《技术要求》", "所有表格"),
    Check("5204", CAT_TABLE, "表格数据结构一致性",
          "表格字段的字段长度是否符合《技术要求》", "所有表格"),
    Check("5205", CAT_TABLE, "表格数据结构一致性",
          "表格字段的字段小数位数是否符合《技术要求》", "所有表格"),
    Check("5301", CAT_TABLE, "表格数据代码一致性",
          "字段值是代码的字段取值是否符合《技术要求》", "字段取值是代码的表格"),
    Check("5501", CAT_TABLE, "表格字段编号唯一性",
          "编号字段取值是否唯一", "包含编号字段的表格"),
    Check("5601", CAT_TABLE, "表格字段必填性",
          "必填字段是否不为空", "所有表格"),
    Check("3801", CAT_CROSS, "数量一致性",
          "数据表记录数与矢量要素数是否一致", "数据表与矢量图层", extra=True),
    Check("3802", CAT_CROSS, "标识码一致性",
          "数据表与矢量的标识码集合是否一致", "数据表与矢量图层", extra=True),
    Check("3803", CAT_CROSS, "面积一致性",
          "地块面积字段与矢量图形面积偏差是否超过 5%", "数据表与矢量图层", extra=True),
]

CHECK_BY_CODE = dict((c.code, c) for c in CHECKS)
CHECK_COUNT = len(CHECKS)

# 结论阈值
VERDICT_PASS = "符合要求"
VERDICT_WARN = "基本符合，需完善"
VERDICT_FAIL = "不符合要求"

# 碎面阈值（平方米）
SLIVER_AREA = 200.0
# 面积偏差阈值
AREA_TOLERANCE = 0.05
# 重叠面积容差（平方米）
OVERLAP_TOLERANCE = 0.5
# 缝隙面积容差（平方米）
GAP_TOLERANCE = 1.0
