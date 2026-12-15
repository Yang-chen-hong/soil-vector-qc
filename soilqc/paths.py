# -*- coding: utf-8 -*-
"""soilqc.paths —— 工程内固定路径"""
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
WEBUI = os.path.join(ROOT, "web")
ADMIN_CODES = os.path.join(DATA, "行政区代码表.csv")
SAMPLES = os.path.join(DATA, "样例")

SAMPLE_GOOD = os.path.join(SAMPLES, "合规范例", "430102长沙市建设用地土壤环境质量电子数据")
SAMPLE_BAD = os.path.join(SAMPLES, "问题范例", "430102长沙市建设用地土壤环境质量电子数据")
OUTPUT = os.path.join(ROOT, "报表输出")
