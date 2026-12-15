# -*- coding: utf-8 -*-
"""soilqc.deps —— 运行期依赖定位

软件优先使用工程目录下的 libs/（随包分发的 wheel 解包目录），
其次使用当前 Python 环境已安装的同名包。
"""
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.dirname(_HERE)


def _candidate_dirs():
    cands = []
    env = os.environ.get("SOILQC_LIBS")
    if env:
        cands.append(env)
    cands.append(os.path.join(_ROOT, "libs"))
    cands.append(os.path.join(os.path.dirname(_ROOT), "_libs"))
    return cands


def ensure_path():
    for d in _candidate_dirs():
        if d and os.path.isdir(d) and d not in sys.path:
            sys.path.insert(0, d)


def probe():
    """返回依赖探测结果，供界面"运行环境"面板展示。"""
    ensure_path()
    info = {"pyogrio": None, "shapely": None, "openpyxl": None, "xlrd": None, "xlwt": None}
    for key, mod in (("pyogrio", "pyogrio"), ("shapely", "shapely"),
                     ("openpyxl", "openpyxl"), ("xlrd", "xlrd"), ("xlwt", "xlwt")):
        try:
            m = __import__(mod)
            info[key] = getattr(m, "__version__", "已安装")
        except Exception:
            info[key] = None
    return info
