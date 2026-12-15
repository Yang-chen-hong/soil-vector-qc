# -*- coding: utf-8 -*-
"""main —— 软件入口（本地 Web 服务 + 浏览器界面）

本地使用：
    python main.py                启动服务并自动打开浏览器
    python main.py --port 8791    指定端口
    python main.py --no-browser   只启动服务，不自动打开浏览器

公网部署（如 Render）：
    python main.py --host 0.0.0.0 --no-browser --quiet
    同时设置环境变量 SOILQC_PUBLIC=1（关闭“选择服务器本机目录”，只允许上传）
"""
import argparse
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

from soilqc import deps  # noqa: E402

deps.ensure_path()

from soilqc import server, spec  # noqa: E402


def check_dependencies():
    """启动前检查矢量读写与几何计算依赖，缺失时给出明确提示。"""
    info = deps.probe()
    missing = []
    for key in ("pyogrio", "shapely"):
        if not info.get(key):
            missing.append(key)
    return missing


def main(argv=None):
    parser = argparse.ArgumentParser(description=spec.APP_NAME)
    parser.add_argument("--host", default=os.environ.get("SOILQC_HOST", "127.0.0.1"),
                        help="监听地址，公网部署用 0.0.0.0")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "0")),
                        help="监听端口，默认自动分配（Render 等平台会注入 PORT）")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    parser.add_argument("--quiet", action="store_true", help="不打印访问日志")
    args = parser.parse_args(argv)

    missing = check_dependencies()
    if missing:
        print("缺少必要的运行依赖：%s" % "、".join(missing))
        print("请先执行：pip install -r requirements.txt")
        return 2

    server.serve(port=args.port, open_browser=not args.no_browser,
                 quiet=args.quiet, host=args.host)
    return 0


if __name__ == "__main__":
    sys.exit(main())
