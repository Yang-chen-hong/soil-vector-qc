# -*- coding: utf-8 -*-
"""soilqc.server —— 本地 / 公网 Web 服务

默认监听 127.0.0.1（本地版）；部署到 Render 等平台时监听 0.0.0.0 并设置
SOILQC_PUBLIC=1，此时关闭"选择服务器本机目录"能力，只允许浏览器上传压缩包。

接口：
  GET  /                       前端页面
  GET  /static/<file>          静态资源
  GET  /api/meta               规范/检查项/样例/运行环境
  GET  /api/health             健康检查
  POST /api/pick-dir           本机目录选择（仅本地模式）
  POST /api/check              检查指定路径（仅本地模式）
  POST /api/load-sample        检查自带样例
  POST /api/upload             上传 .zip 后检查
  POST /api/boundary           为当前结果补充行政区界线并重新检查
  POST /api/result             按任务令牌恢复缓存的检查结果
  POST /api/export             导出评估记录 / 报告
"""
import json
import mimetypes
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid
import webbrowser
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import deps, engine, paths, report, spec

# ---------------------------------------------------------------- 配置
UPLOAD_ROOT = os.path.join(paths.ROOT, "uploads")
MAX_UPLOAD = int(os.environ.get("SOILQC_MAX_UPLOAD_MB", "150")) * 1024 * 1024
MAX_UNZIPPED = int(os.environ.get("SOILQC_MAX_UNZIPPED_MB", "400")) * 1024 * 1024
MAX_FILES = 5000
JOB_TTL = int(os.environ.get("SOILQC_JOB_TTL_HOURS", "6")) * 3600
CHUNK = 64 * 1024

CACHE = {}          # token -> {root, result, ts, work_dir, boundary}
CACHE_LOCK = threading.Lock()


def is_public():
    return os.environ.get("SOILQC_PUBLIC", "") == "1"


# ---------------------------------------------------------------- 工具
def _jsonable(obj):
    if isinstance(obj, dict):
        return dict((str(k), _jsonable(v)) for k, v in obj.items())
    if isinstance(obj, (list, tuple)):
        return [_jsonable(v) for v in obj]
    if isinstance(obj, (str, int, float, bool)) or obj is None:
        return obj
    try:
        if hasattr(obj, "item"):
            return obj.item()
    except Exception:
        pass
    return str(obj)


def pick_directory():
    """仅本地模式：弹出原生目录选择框。"""
    if is_public():
        return {"path": "", "error": "公网部署不支持选择服务器本机目录，请使用上传压缩包"}
    code = (
        "import tkinter as tk\n"
        "from tkinter import filedialog\n"
        "r = tk.Tk()\n"
        "r.withdraw()\n"
        "try:\n"
        "    r.attributes('-topmost', True)\n"
        "except Exception:\n"
        "    pass\n"
        "p = filedialog.askdirectory(title='选择报送目录')\n"
        "r.destroy()\n"
        "print(p or '', end='')\n"
    )
    try:
        proc = subprocess.run([sys.executable, "-c", code], capture_output=True,
                              text=True, timeout=600)
        return {"path": (proc.stdout or "").strip()}
    except Exception as exc:
        return {"path": "", "error": str(exc)}


def list_samples():
    out = []
    for key, label, root in (
        ("good", "合规范例", paths.SAMPLE_GOOD),
        ("bad", "问题范例", paths.SAMPLE_BAD),
    ):
        out.append({"key": key, "label": label, "root": root,
                    "available": os.path.isdir(root)})
    return out


# ---------------------------------------------------------------- 任务缓存
def remember(result, root, token=None, work_dir=None, boundary=None):
    token = token or ("job:" + uuid.uuid4().hex[:12])
    with CACHE_LOCK:
        CACHE[token] = {"root": root, "result": result, "ts": time.time(),
                        "work_dir": work_dir, "boundary": boundary}
    result["token"] = token
    return token


def cleanup_jobs():
    """删除过期的上传目录与缓存。"""
    now = time.time()
    expired = []
    with CACHE_LOCK:
        for token, item in list(CACHE.items()):
            if now - item["ts"] > JOB_TTL:
                expired.append(token)
        for token in expired:
            CACHE.pop(token, None)
        live_roots = set()
        for v in CACHE.values():
            if v.get("root"):
                live_roots.add(os.path.abspath(v["root"]))
            if v.get("work_dir"):
                live_roots.add(os.path.abspath(v["work_dir"]))
    if os.path.isdir(UPLOAD_ROOT):
        for name in os.listdir(UPLOAD_ROOT):
            d = os.path.join(UPLOAD_ROOT, name)
            if not os.path.isdir(d):
                continue
            if os.path.abspath(d) in live_roots:
                continue
            try:
                if now - os.path.getmtime(d) > JOB_TTL:
                    shutil.rmtree(d, ignore_errors=True)
            except OSError:
                pass


# ---------------------------------------------------------------- 上传解析
def _safe_name(name):
    name = (name or "").strip().replace("\\", "/")
    name = name.split("/")[-1]
    name = re.sub(r"[^\w\u4e00-\u9fff.\-（）()\[\]甲乙丙丁 ]", "_", name)
    return name[:120] or "report"


def fix_zip_name(info):
    """Windows 自带压缩的中文文件名按 GBK 编码、无 UTF-8 标志，这里修正。"""
    name = info.filename
    if getattr(info, "flag_bits", 0) & 0x800:
        return name
    try:
        raw = name.encode("cp437")
        for enc in ("gbk", "utf-8"):
            try:
                return raw.decode(enc)
            except Exception:
                continue
    except Exception:
        pass
    return name


def find_report_root(base):
    """在解压目录中找到同时含 .gdb、.xls/.xlsx、.pdf 的报送目录。"""
    best = None
    for dirpath, dirnames, filenames in os.walk(base):
        has_gdb = any(d.lower().endswith(".gdb") for d in dirnames)
        has_xls = any(f.lower().endswith((".xls", ".xlsx")) for f in filenames)
        has_pdf = any(f.lower().endswith(".pdf") for f in filenames)
        if has_gdb and has_xls and has_pdf:
            depth = os.path.relpath(dirpath, base).count(os.sep)
            if best is None or depth < best[0]:
                best = (depth, dirpath)
    return best[1] if best else None


def find_boundary_path(base):
    """在解压目录中查找行政区界线 Dataset：.gdb 优先，其次 .shp、.geojson、.json。"""
    cands = []
    for dirpath, dirnames, filenames in os.walk(base):
        for d in dirnames:
            if d.lower().endswith(".gdb"):
                cands.append((0, os.path.join(dirpath, d)))
        for f in filenames:
            low = f.lower()
            if low.endswith(".shp"):
                cands.append((1, os.path.join(dirpath, f)))
            elif low.endswith(".geojson"):
                cands.append((2, os.path.join(dirpath, f)))
            elif low.endswith(".json"):
                cands.append((3, os.path.join(dirpath, f)))
    if not cands:
        return None
    cands.sort(key=lambda item: item[0])
    return cands[0][1]


def extract_zip(zip_path, dest):
    """安全解压：拒绝越界路径，限制文件数与总大小。"""
    with zipfile.ZipFile(zip_path) as zf:
        infos = zf.infolist()
        if len(infos) > MAX_FILES:
            raise ValueError("压缩包内文件过多（超过 %d 个）" % MAX_FILES)
        total = sum(i.file_size for i in infos)
        if total > MAX_UNZIPPED:
            raise ValueError("压缩包解压后过大（超过 %d MB）" % (MAX_UNZIPPED // 1048576))
        base = os.path.abspath(dest)
        count = 0
        for info in infos:
            name = fix_zip_name(info)
            if name.endswith("/"):
                continue
            parts = [p for p in name.replace("\\", "/").split("/") if p not in ("", ".")]
            if not parts or any(p == ".." for p in parts) or ":" in parts[0]:
                raise ValueError("压缩包内包含非法路径：%s" % name)
            target = os.path.abspath(os.path.join(base, *parts))
            if not (target == base or target.startswith(base + os.sep)):
                raise ValueError("压缩包内包含非法路径：%s" % name)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst, CHUNK)
            count += 1
        return count


# ---------------------------------------------------------------- 路由
class Handler(BaseHTTPRequestHandler):
    server_version = "soilqc/1.0"

    def log_message(self, fmt, *args):
        if getattr(self.server, "quiet", False):
            return
        sys.stderr.write("[http] %s\n" % (fmt % args))

    # ---------------- 基础
    def _send(self, status, body, ctype="application/json; charset=utf-8",
              headers=None):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except BrokenPipeError:
            pass

    def _json(self, obj, status=200):
        self._send(status, json.dumps(_jsonable(obj), ensure_ascii=False))

    def _read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > 2 * 1024 * 1024:
            raise ValueError("请求体过大")
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            form = urllib.parse.parse_qs(raw.decode("utf-8", "ignore"))
            return dict((k, v[0] if v else "") for k, v in form.items())

    def _static(self, rel):
        rel = rel.lstrip("/")
        base = paths.WEBUI
        target = os.path.normpath(os.path.join(base, rel))
        if not target.startswith(os.path.normpath(base)):
            return self._send(403, "forbidden", "text/plain; charset=utf-8")
        if not os.path.isfile(target):
            return self._send(404, "not found", "text/plain; charset=utf-8")
        ctype = mimetypes.guess_type(target)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript",):
            ctype += "; charset=utf-8"
        with open(target, "rb") as fh:
            self._send(200, fh.read(), ctype)

    # ---------------- GET
    def do_GET(self):
        route = urllib.parse.urlparse(self.path).path
        if route in ("/", "/index.html"):
            return self._static("index.html")
        if route.startswith("/static/"):
            return self._static(route[len("/static/"):])
        if route == "/api/meta":
            env = deps.probe()
            return self._json({
                "app": {"name": spec.APP_NAME, "version": spec.APP_VERSION,
                        "subtitle": spec.APP_SUBTITLE},
                "spec": engine._spec_brief(),
                "checks": [{"code": c.code, "cat": c.cat, "item": c.item,
                            "content": c.content, "target": c.target,
                            "extra": c.extra} for c in spec.CHECKS],
                "samples": list_samples(),
                "env": env,
                "public": is_public(),
                "max_upload_mb": MAX_UPLOAD // 1048576,
                "layer": {"name": spec.LAYER_NAME_CN, "table": spec.LAYER_TABLE,
                          "geom": spec.LAYER_GEOMETRY, "ysdm": spec.YSDM_POLYGON},
            })
        if route == "/api/health":
            return self._json({"ok": True})
        return self._send(404, "not found", "text/plain; charset=utf-8")

    # ---------------- POST
    def do_POST(self):
        route = urllib.parse.urlparse(self.path).path
        if route == "/api/upload":
            return self.handle_upload()
        if route == "/api/boundary":
            return self.handle_boundary()
        try:
            data = self._read_body()
        except ValueError as exc:
            return self._json({"error": str(exc)})

        if route == "/api/pick-dir":
            return self._json(pick_directory())

        if route == "/api/check":
            if is_public():
                return self._json({"error": "公网部署不允许检查服务器本机路径，请使用上传"})
            root = (data.get("root") or "").strip()
            try:
                result = engine.evaluate({"root": root})
                token = remember(result, root)
                result["display_root"] = os.path.basename(os.path.normpath(root))
                return self._json(result)
            except Exception as exc:
                return self._json({"error": "检查失败：%s" % exc})

        if route == "/api/load-sample":
            key = data.get("key")
            root = paths.SAMPLE_GOOD if key == "good" else paths.SAMPLE_BAD
            try:
                result = engine.evaluate({"root": root})
                token = remember(result, root, "sample:" + str(key))
                result["display_root"] = os.path.basename(os.path.normpath(root))
                return self._json(result)
            except Exception as exc:
                return self._json({"error": "检查失败：%s" % exc})

        if route == "/api/export":
            return self.handle_export(data)

        if route == "/api/result":
            token = (data.get("token") or "").strip()
            with CACHE_LOCK:
                item = CACHE.get(token)
                if item:
                    item["ts"] = time.time()
                    return self._json(item["result"])
            return self._json({"error": "任务已过期或不存在，请重新检查"})

        return self._send(404, "not found", "text/plain; charset=utf-8")

    # ---------------- 上传
    def handle_upload(self):
        cleanup_jobs()
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return self._json({"error": "未收到上传内容"})
        if length > MAX_UPLOAD:
            return self._send(413, json.dumps(
                {"error": "压缩包过大，上限 %d MB" % (MAX_UPLOAD // 1048576)},
                ensure_ascii=False).encode("utf-8"),
                "application/json; charset=utf-8")

        raw_name = ""
        try:
            raw_name = urllib.parse.unquote(self.headers.get("X-File-Name") or "")
        except Exception:
            pass
        base_name = _safe_name(raw_name or "report.zip")
        if base_name.lower().endswith(".zip"):
            base_name = base_name[:-4]
        base_name = base_name or "report"

        jid = uuid.uuid4().hex[:12]
        job_dir = os.path.join(UPLOAD_ROOT, jid)
        data_dir = os.path.join(job_dir, base_name)
        tmp_zip = os.path.join(job_dir, "upload.zip")
        try:
            os.makedirs(data_dir, exist_ok=True)
            remain = length
            with open(tmp_zip, "wb") as fh:
                while remain > 0:
                    chunk = self.rfile.read(min(CHUNK, remain))
                    if not chunk:
                        break
                    fh.write(chunk)
                    remain -= len(chunk)
            if remain > 0:
                raise ValueError("上传中断，收到 %d / %d 字节" % (length - remain, length))
            extract_zip(tmp_zip, data_dir)
            try:
                os.remove(tmp_zip)
            except OSError:
                pass
            root = find_report_root(data_dir)
            if not root:
                raise ValueError("压缩包中未找到报送目录（需同时含 .gdb、.xls/.xlsx、.pdf）")
            result = engine.evaluate({"root": root})
            token = remember(result, root, "job:" + jid, work_dir=job_dir)
            result["display_root"] = os.path.basename(root)
            result["uploaded"] = base_name + ".zip"
            return self._json(result)
        except Exception as exc:
            shutil.rmtree(job_dir, ignore_errors=True)
            return self._json({"error": "上传检查失败：%s" % exc})

    # ---------------- 行政区界线（可选，用于 2201）
    def handle_boundary(self):
        cleanup_jobs()
        token = self.headers.get("X-Job-Token") or ""
        with CACHE_LOCK:
            item = CACHE.get(token)
        if not item:
            return self._json({"error": "任务已过期或不存在，请先载入报送数据"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return self._json({"error": "未收到行政区界线文件"})
        if length > MAX_UPLOAD:
            return self._json({"error": "行政区界线文件过大，上限 %d MB" % (MAX_UPLOAD // 1048576)})

        raw_name = ""
        try:
            raw_name = urllib.parse.unquote(self.headers.get("X-File-Name") or "")
        except Exception:
            pass
        base_name = _safe_name(raw_name or "boundary.geojson")
        ext = os.path.splitext(base_name)[1].lower()
        if ext not in (".zip", ".geojson", ".json"):
            return self._json({"error": "行政区界线支持 .zip（内含 .gdb、.shp 或 .geojson）或 .geojson 文件"})

        work_dir = item.get("work_dir")
        if not work_dir or not os.path.isdir(work_dir):
            work_dir = os.path.join(UPLOAD_ROOT, "session_" + uuid.uuid4().hex[:12])
            try:
                os.makedirs(work_dir, exist_ok=True)
            except Exception as exc:
                return self._json({"error": "无法创建界线临时目录：%s" % exc})
            with CACHE_LOCK:
                cur = CACHE.get(token)
                if not cur:
                    return self._json({"error": "任务已过期或不存在，请先载入报送数据"})
                cur["work_dir"] = work_dir
                item = cur

        boundary_dir = os.path.join(work_dir, "bnd_" + uuid.uuid4().hex[:10])
        os.makedirs(boundary_dir, exist_ok=True)
        target = os.path.join(boundary_dir, base_name)
        try:
            remain = length
            with open(target, "wb") as fh:
                while remain > 0:
                    chunk = self.rfile.read(min(CHUNK, remain))
                    if not chunk:
                        break
                    fh.write(chunk)
                    remain -= len(chunk)
            if remain > 0:
                raise ValueError("上传中断，收到 %d / %d 字节" % (length - remain, length))
            if ext == ".zip":
                data_dir = os.path.join(boundary_dir, "data")
                os.makedirs(data_dir, exist_ok=True)
                extract_zip(target, data_dir)
                try:
                    os.remove(target)
                except OSError:
                    pass
                boundary_path = find_boundary_path(data_dir)
                if not boundary_path:
                    raise ValueError("压缩包中未找到 .gdb、.shp 或 .geojson 界线数据")
            else:
                boundary_path = target

            root = item["root"]
            old_result = item.get("result") or {}
            result = engine.evaluate({"root": root, "boundary": boundary_path})
            if result.get("boundary") and result["boundary"].get("error"):
                raise ValueError("行政区界线无法读取：%s" % result["boundary"]["error"])
            for key in ("display_root", "uploaded"):
                if key in old_result:
                    result[key] = old_result[key]
            with CACHE_LOCK:
                cur = CACHE.get(token)
                if cur:
                    cur.update({"root": root, "result": result, "ts": time.time(),
                                "work_dir": work_dir, "boundary": boundary_path})
            result["token"] = token
            result["boundary_uploaded"] = base_name
            # 新界线已经生效，删除该任务之前上传的界线目录
            try:
                for nm in os.listdir(work_dir):
                    if nm.startswith("bnd_") and nm != os.path.basename(boundary_dir):
                        shutil.rmtree(os.path.join(work_dir, nm), ignore_errors=True)
            except OSError:
                pass
            return self._json(result)
        except Exception as exc:
            shutil.rmtree(boundary_dir, ignore_errors=True)
            return self._json({"error": "界线检查失败：%s" % exc})

    # ---------------- 导出
    def handle_export(self, data):
        token = data.get("token") or ""
        fmt = data.get("format") or "xlsx"
        with CACHE_LOCK:
            item = CACHE.get(token)
        if not item:
            return self._json({"error": "任务已过期或不存在，请重新检查"})
        result = item["result"]
        try:
            out_dir = os.path.join(paths.ROOT, "报表输出")
            os.makedirs(out_dir, exist_ok=True)
            name = report.default_name(result, "xlsx" if fmt == "xlsx" else "txt")
            out = os.path.join(out_dir, name)
            if fmt == "xlsx":
                report.write_workbook(result, out)
                ctype = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            else:
                report.write_text(result, out)
                ctype = "text/plain; charset=utf-8"
            with open(out, "rb") as fh:
                body = fh.read()
            quoted = urllib.parse.quote(name)
            return self._send(200, body, ctype, {
                "Content-Disposition": "attachment; filename*=UTF-8''%s" % quoted,
            })
        except Exception as exc:
            return self._json({"error": "导出失败：%s" % exc})


# ---------------------------------------------------------------- 启动
def free_port(preferred=0):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", preferred))
    port = s.getsockname()[1]
    s.close()
    return port


def create_server(port=0, quiet=False, host="127.0.0.1"):
    port = port or free_port(0)
    httpd = ThreadingHTTPServer((host, port), Handler)
    httpd.quiet = quiet
    return httpd, port


def serve(port=0, open_browser=True, quiet=False, host="127.0.0.1"):
    httpd, port = create_server(port, quiet, host)
    local = "http://127.0.0.1:%d/" % port
    print("=" * 52)
    print("%s %s 已启动" % (spec.APP_NAME, spec.APP_VERSION))
    print("监听地址：%s:%d" % (host, port))
    print("请在浏览器打开：%s" % local)
    print("按 Ctrl+C 停止服务")
    print("=" * 52)
    if open_browser and host in ("127.0.0.1", "localhost"):
        threading.Timer(0.8, lambda: webbrowser.open(local)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n服务已停止")
    finally:
        httpd.server_close()
