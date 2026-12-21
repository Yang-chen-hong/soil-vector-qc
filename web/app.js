/* 建设用地土壤环境质量数据质量评估系统 —— 前端逻辑 */
(function () {
  "use strict";

  var state = { meta: null, result: null, root: "", token: "", tab: 0,
    reportStatus: "all", reportQuery: "", reportToken: "",
    map: { k: 1, x: 0, y: 0, hover: -1, sel: -1, drag: null, _proj: null } };
  var STATUS_TEXT = { pass: "通过", fail: "不通过", warn: "警告", skip: "未执行" };
  var STATUS_COLOR = { pass: "#4BAE76", fail: "#D06D66", warn: "#D2A84A", skip: "#A7C0D6" };

  function $(sel) { return document.querySelector(sel); }
  function $all(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function fmtSize(n) {
    if (n == null) return "—";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(1) + " MB";
  }
  function shortPath(p, limit) {
    limit = limit || 44;
    if (!p) return "";
    return p.length <= limit ? p : "…" + p.slice(-(limit - 1));
  }
  function api(path, body) {
    var opt = { method: body === undefined ? "GET" : "POST", headers: {} };
    if (body !== undefined) {
      opt.headers["Content-Type"] = "application/json";
      opt.body = JSON.stringify(body);
    }
    return fetch(path, opt).then(function (r) { return r.json(); });
  }
  function nowTime() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
  }
  function nowDate() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function setStatus(msg, mid) {
    $("#statusLeft").textContent = nowTime() + "｜" + msg;
    if (mid !== undefined) $("#statusMid").textContent = "数据源：" + mid;
    $("#statusRight").textContent = nowDate();
  }
  function showProgress(percent) {
    var box = $("#uploadProgress"), bar = $("#uploadBar");
    if (!box || !bar) return;
    box.classList.add("show");
    bar.style.width = Math.max(0, Math.min(100, percent)) + "%";
  }
  function hideProgress() {
    var box = $("#uploadProgress"), bar = $("#uploadBar");
    if (box) box.classList.remove("show");
    if (bar) bar.style.width = "0%";
  }
  function xhrUpload(url, file, headers, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("POST", url);
      Object.keys(headers || {}).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
      xhr.upload.onprogress = function (e) {
        if (onProgress && e.lengthComputable) onProgress(e.loaded / e.total);
      };
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText); }
        catch (e) { data = { error: "服务返回异常（HTTP " + xhr.status + "）" }; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error((data && data.error) || ("上传失败（HTTP " + xhr.status + "）")));
      };
      xhr.onerror = function () { reject(new Error("网络错误，上传中断")); };
      xhr.onabort = function () { reject(new Error("上传已取消")); };
      xhr.send(file);
    });
  }

  // ------------------------------------------------------------ 页签
  function setTab(i) {
    state.tab = i;
    $all(".tab").forEach(function (b, idx) { b.classList.toggle("active", idx === i); });
    $all(".page").forEach(function (p, idx) { p.classList.toggle("active", idx === i); });
    if (i === 2) drawMap();
  }

  // ------------------------------------------------------------ 登录
  function bindLogin() {
    $("#loginBtn").addEventListener("click", function () {
      var u = $("#loginUser").value.trim();
      var p = $("#loginPwd").value;
      if (u === "admin" && p === "soil2025") {
        $("#login").classList.add("hide");
        setStatus("等待选择报送目录");
      } else {
        $("#loginMsg").textContent = "用户名或密码不正确。";
      }
    });
    $("#loginPwd").addEventListener("keydown", function (e) {
      if (e.key === "Enter") $("#loginBtn").click();
    });
  }

  // ------------------------------------------------------------ 数据载入
  function loadRoot(root, label) {
    if (!root) return;
    setStatus("正在检查报送目录…");
    api("/api/check", { root: root }).then(function (r) {
      if (r.error) { setStatus(r.error); return; }
      state.result = r;
      state.root = r.root || root;
      state.token = r.token || "";
      renderAll();
      var s = r.summary || {};
      setStatus("评估完成：" + s.verdict + "（" + s.score + " 分）", label || r.root.split(/[\\/]/).pop());
    }).catch(function (e) {
      setStatus("检查失败：" + e);
    });
  }

  function loadSample(key) {
    return api("/api/load-sample", { key: key }).then(function (r) {
      if (r.error) { setStatus(r.error); return; }
      state.result = r;
      state.root = r.root;
      state.token = r.token || "";
      renderAll();
      var s = r.summary || {};
      setStatus("评估完成：" + s.verdict + "（" + s.score + " 分）", r.root.split(/[\\/]/).pop());
    });
  }

  function clearResult() {
    var last = state.root;
    state.token = "";
    state.result = null;
    var empty = { root: last, files: [], paths: {}, checks: [] };
    state.result = empty;
    renderAll();
    state.result = null;
    setStatus("已清空评估结果", "未载入");
  }

  function updateBoundaryUi(r) {
    var btn = $("#btnBoundary"), line = $("#boundaryLine");
    var hasResult = !!(r && r.checks && r.checks.length);
    if (btn) btn.disabled = !hasResult;
    if (!line) return;
    var b = r && r.boundary;
    if (b && b.error) {
      line.textContent = "行政区界线无法使用：" + b.error;
    } else if (b) {
      line.textContent = "已提供界线：" + (b.layer || "面图层") + "（" + (b.features || 0) +
        " 个面要素，EPSG:" + (b.epsg || "?") + "）";
    } else {
      line.textContent = hasResult ? "未提供界线时，2201 显示“未执行”" : "载入报送数据后可补充行政区界线（2201）";
    }
  }

  // ------------------------------------------------------------ 渲染
  function renderAll() {
    var r = state.result;
    if (!r) return;
    renderIntake(r);
    renderStructure(r);
    renderSpatial(r);
    renderReport(r);
    if (state.tab === 2) drawMap();
  }

  function rows(tbody, list, placeholder) {
    if (!tbody) return;
    if ((!list || !list.length) && placeholder) {
      var table = tbody.parentNode;
      var cols = table && table.querySelectorAll ? table.querySelectorAll("thead th").length : 1;
      tbody.innerHTML = '<tr class="tbl-empty-row"><td colspan="' + (cols || 1) + '">' +
        esc(placeholder) + "</td></tr>";
      return;
    }
    tbody.innerHTML = (list || []).map(function (cells) {
      return "<tr>" + cells.map(function (c) {
        var html = "", title = "";
        if (c && typeof c === "object") {
          title = c.text == null ? "" : String(c.text);
          if (c.tag) {
            html = '<span class="tag ' + c.tag + '">' + esc(c.text) + "</span>";
          } else if (c.color) {
            html = '<span style="color:' + esc(c.color) + '">' + esc(c.text) + "</span>";
          } else {
            html = esc(c.text);
          }
        } else {
          title = c == null ? "" : String(c);
          html = esc(c);
        }
        return "<td" + (title ? ' title="' + esc(title) + '"' : "") + ">" + html + "</td>";
      }).join("") + "</tr>";
    }).join("");
  }

  // ------------------------------------------------------------ 表筛选与定位
  function applyReportFilter() {
    var rows = $all("#reportTable tbody tr");
    var q = (state.reportQuery || "").trim().toLowerCase();
    var total = 0, shown = 0;
    rows.forEach(function (tr) {
      if (tr.classList.contains("tbl-empty-row")) return;
      total++;
      var statusTxt = tr.cells[3] ? tr.cells[3].textContent.trim() : "";
      var statusOk = state.reportStatus === "all" ||
        statusTxt === STATUS_TEXT[state.reportStatus];
      var queryOk = !q || tr.textContent.toLowerCase().indexOf(q) >= 0;
      var ok = statusOk && queryOk;
      tr.style.display = ok ? "" : "none";
      if (ok) shown++;
    });
    var empty = $("#reportFilterEmpty");
    if (empty) empty.classList.toggle("show", total > 0 && shown === 0);
  }
  function setReportFilter(status, query) {
    state.reportStatus = status || "all";
    if (query !== undefined) state.reportQuery = query;
    $all("#reportFilter .chip").forEach(function (c) {
      var on = c.getAttribute("data-status") === state.reportStatus;
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", on ? "true" : "false");
    });
    applyReportFilter();
  }
  function clearReportFilter() {
    state.reportStatus = "all";
    state.reportQuery = "";
    var inp = $("#reportSearch");
    if (inp) inp.value = "";
    $all("#reportFilter .chip").forEach(function (c) {
      var on = c.getAttribute("data-status") === "all";
      c.classList.toggle("active", on);
      c.setAttribute("aria-pressed", on ? "true" : "false");
    });
    applyReportFilter();
  }
  function locateCheck(code) {
    setTab(3);
    clearReportFilter();
    var target = null;
    $all("#reportTable tbody tr").forEach(function (tr) {
      if (tr.cells[0] && tr.cells[0].textContent.trim() === code) target = tr;
    });
    if (!target) { setStatus("未找到检查项 " + code); return; }
    $all("#reportTable tbody tr").forEach(function (tr) { tr.classList.remove("sel", "flash"); });
    target.classList.add("sel");
    void target.offsetWidth;
    target.classList.add("flash");
    target.scrollIntoView({ block: "center" });
    setStatus("已定位到检查项 " + code);
  }
  function bindRowSelect(tableId) {
    var tb = $("#" + tableId + " tbody");
    if (!tb || tb.dataset.bound) return;
    tb.dataset.bound = "1";
    tb.addEventListener("click", function (e) {
      var tr = e.target.closest("tr");
      if (!tr || tr.classList.contains("tbl-empty-row")) return;
      $all("#" + tableId + " tbody tr").forEach(function (x) { x.classList.remove("sel"); });
      tr.classList.add("sel");
    });
  }

  // ------------------------------------------------------------ 01 数据接入
  function renderIntake(r) {
    var shown = r.display_root || r.root || "";
    $("#pathInput").value = shortPath(shown, 44);
    $("#pathInput").title = shown;
    var paths = r.paths || {};
    var seen = {};
    var list = [];
    (r.files || []).forEach(function (f) {
      var kind = f.kind, stateTxt = "—";
      if (kind === "dir") stateTxt = "矢量";
      else if (paths.vector && f.name === paths.vector.split(/[\\/]/).pop()) stateTxt = "矢量";
      else if (paths.table && f.name === paths.table.split(/[\\/]/).pop()) stateTxt = "数据表";
      else if (paths.pdf && f.name === paths.pdf.split(/[\\/]/).pop()) stateTxt = "说明";
      var kindTxt = { dir: "目录", gdb: "GDB 目录", xls: "Excel 表", xlsx: "Excel 表", pdf: "PDF", txt: "文本" }[kind] || (kind || "").toUpperCase();
      list.push([f.name, kindTxt, fmtSize(f.size),
                 stateTxt === "—" ? "—" : { text: stateTxt, tag: "info" }]);
    });
    rows($("#fileTable tbody"), list);
    bindRowSelect("fileTable");
    var fileScroll = $("#fileScroll");
    if (fileScroll) fileScroll.classList.toggle("empty", !list.length);

    var v = r.vector, s = r.summary || {};
    $("#stLayer").textContent = v ? "1" : "0";
    $("#stFeature").textContent = v ? v.features : 0;
    $("#stField").textContent = v ? v.field_count : 0;
    $("#stArea").textContent = v && v.total_area_m2 ? (v.total_area_m2 / 10000).toFixed(2) : "0.00";

    var checked = !!(r.checks && r.checks.length);
    var vd = $("#verdictPill");
    if (!checked) {
      vd.className = "pill skip"; vd.textContent = "待检查";
      $("#scoreText").textContent = "—";
    } else {
      var st = s.fail ? "fail" : (s.warn ? "warn" : "pass");
      vd.className = "pill " + st; vd.textContent = s.verdict;
      $("#scoreText").textContent = (s.score || 0).toFixed(1) + " 分";
    }
    $("#cTotal").textContent = s.total || 0;
    $("#cPass").textContent = s.pass || 0;
    $("#cWarn").textContent = s.warn || 0;
    $("#cFail").textContent = s.fail || 0;

    var issueRows = [];
    if (checked) {
      var issues = (r.checks || []).filter(function (c) { return c.status === "fail"; });
      if (!issues.length) issues = (r.checks || []).filter(function (c) { return c.status === "warn"; });
      issueRows = issues.slice(0, 6).map(function (c) {
        return [{ text: c.code, tag: c.status === "warn" ? "warn" : "fail" }, { text: c.content }];
      });
      if (!issueRows.length) issueRows = [["—", "未发现不通过或警告项"]];
    }
    rows($("#issueTable tbody"), issueRows, "完成检查后显示主要问题");
    $all("#issueTable tbody tr").forEach(function (tr) {
      if (tr.classList.contains("tbl-empty-row")) return;
      var code = tr.cells[0] ? tr.cells[0].textContent.trim() : "";
      if (!code || code === "—") return;
      tr.setAttribute("data-code", code);
      tr.title = "在评估报告中定位检查项 " + code;
      tr.addEventListener("click", function () { locateCheck(code); });
    });
    updateBoundaryUi(r);
  }

  // ------------------------------------------------------------ 02 结构
  function renderStructure(r) {
    var list = (r.fields_compare || []).map(function (c) {
      var actual = c.ogr_type || "—";
      var ok = c.ok;
      var stateTxt = ok ? "符合" : (c.present ? "不符" : "缺失");
      return [c.code, c.name, c.ptype, shortType(actual), c.length || "—",
              { text: stateTxt, tag: ok ? "pass" : (c.present ? "warn" : "fail") }];
    });
    if (!list.length) {
      list = (state.meta.spec.fields || []).map(function (f) {
        return [f.code, f.name, f.type, "—", f.length || "—", { text: "未加载", tag: "skip" }];
      });
    }
    rows($("#fieldTable tbody"), list);
    bindRowSelect("fieldTable");
    var fieldScroll = $("#fieldScroll");
    if (fieldScroll) fieldScroll.classList.toggle("empty", !(r.checks && r.checks.length));

    var cats = {};
    (r.checks || []).forEach(function (c) {
      if (c.code[0] === "3") {
        cats[c.cat] = cats[c.cat] || [0, 0];
        cats[c.cat][0]++; if (c.status === "pass") cats[c.cat][1]++;
      }
    });
    var short = { "空间属性数据标准性检查": "标准性", "空间数据基本检查": "空间基础",
                  "图属一致性检查": "图属一致", "数据完整性检查": "完整性" };
    var bars = Object.keys(cats).map(function (k) {
      var tot = cats[k][0], ok = cats[k][1];
      return { label: short[k] || k.slice(0, 6), pct: tot ? ok / tot * 100 : 0,
               color: ok === tot ? "#4BAE76" : (ok ? "#D2A84A" : "#D06D66"),
               text: ok + "/" + tot };
    });
    $("#barChart").innerHTML = bars.length ? bars.map(function (b) {
      return '<div class="bar-row"><span class="bar-label">' + esc(b.label) + "</span>" +
        '<div class="bar-track"><div class="bar-fill" style="width:' + b.pct.toFixed(1) +
        "%;background:" + b.color + '"></div></div>' +
        '<span class="bar-val">' + esc(b.text) + "</span></div>";
    }).join("") : '<div class="ph" style="margin:auto">载入数据后显示分类通过率</div>';

    var checkRows = (r.checks || []).filter(function (c) { return c.code[0] === "3"; })
      .map(function (c) {
        return [c.code, c.content,
                { text: STATUS_TEXT[c.status], tag: c.status }];
      });
    rows($("#structTable tbody"), checkRows, "载入数据后显示结构检查结果");
    bindRowSelect("structTable");
  }
  function shortType(t) {
    return { OFTString: "字符", OFTWideString: "字符", OFTReal: "浮点", OFTInteger: "整型",
             OFTInteger64: "整型", OFTDate: "日期", OFTDateTime: "日期", OFTTime: "时间" }[t] || (t || "—");
  }

  // ------------------------------------------------------------ 03 空间
  function renderSpatial(r) {
    var v = r.vector;
    $("#spCrs").textContent = v ? "EPSG:" + (v.epsg || "?") : "未载入";
    var byCode = {};
    (r.checks || []).forEach(function (c) { byCode[c.code] = c; });
    function numFrom(code) {
      var c = byCode[code]; if (!c) return "—";
      var m = /([\d.]+)\s*m²/.exec(c.detail || "");
      return m ? m[1] : "0";
    }
    $("#spOverlap").textContent = numFrom("4101");
    $("#spGap").textContent = numFrom("4102");
    $("#spSliver").textContent = (byCode["4201"] || {}).count || 0;
    var checkRows = (r.checks || []).filter(function (c) { return "24".indexOf(c.code[0]) >= 0; })
      .map(function (c) {
        return [c.code, c.content,
                { text: STATUS_TEXT[c.status], tag: c.status }];
      });
    rows($("#spaceTable tbody"), checkRows, "载入数据后显示空间检查结果");
    bindRowSelect("spaceTable");
    $("#spaceExtra").textContent = v
      ? "坐标系 " + (v.crs || "—") + "；要素 " + v.features + " 个；椭球面积合计 " +
        ((v.total_area_m2 || 0) / 10000).toFixed(2) + " 万 m²"
      : "";
    var preview = r.preview || [];
    $("#mapHint").textContent = preview.length ? (preview.length + " 个地块") : "";
    var mapWrap = $("#mapCanvas").parentElement;
    if (mapWrap) mapWrap.classList.toggle("has-data", preview.length > 0);

    // 问题地块清单
    var issuePolys = [];
    preview.forEach(function (p, idx) { if ((p.status || "ok") !== "ok") issuePolys.push(idx); });
    var issueRows;
    if (!preview.length) {
      issueRows = [];
      $("#parcelIssueHint").textContent = "";
    } else if (!issuePolys.length) {
      issueRows = [["—", "未发现异常地块", "—"]];
      $("#parcelIssueHint").textContent = "无异常";
    } else {
      $("#parcelIssueHint").textContent = "异常 " + issuePolys.length + " 个";
      issueRows = issuePolys.map(function (idx) {
        var p = preview[idx];
        return [String(p.i + 1).padStart(2, "0"), p.name || "—",
                { text: (p.issues || []).join("、") || "异常",
                  tag: p.status === "fail" ? "fail" : "warn" }];
      });
    }
    rows($("#parcelIssueTable tbody"), issueRows, "载入数据后显示异常地块");
    var trs = $all("#parcelIssueTable tbody tr");
    trs.forEach(function (tr, i) {
      if (issuePolys.length && i < issuePolys.length) {
        tr.style.cursor = "pointer";
        tr.addEventListener("click", function () { selectParcel(issuePolys[i]); });
      }
    });

    // 重置地图视图与选中
    var m = state.map;
    m.k = 1; m.x = 0; m.y = 0; m.hover = -1; m.sel = -1; m.drag = null; m._proj = null;
    $("#mapTip").style.display = "none";
    updateParcelDetail(-1);
    drawMap();
  }

  function mapPolys() { return ((state.result || {}).preview) || []; }

  function drawMap() {
    var canvas = $("#mapCanvas");
    var wrap = canvas.parentElement;
    var rect = wrap.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var W = rect.width, H = rect.height;
    ctx.clearRect(0, 0, W, H);
    var polys = mapPolys();
    var m = state.map;
    // 底纹网格（空态也保留，作为示意图的底图）
    ctx.strokeStyle = "rgba(130,170,210,0.09)"; ctx.lineWidth = 1;
    for (var gi = 1; gi < 6; gi++) {
      ctx.beginPath(); ctx.moveTo(W * gi / 6, 0); ctx.lineTo(W * gi / 6, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, H * gi / 6); ctx.lineTo(W, H * gi / 6); ctx.stroke();
    }
    if (!polys.length) {
      m._proj = null;
      return;
    }
    var minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    polys.forEach(function (p) {
      (p.outer || []).forEach(function (pt) {
        if (pt[0] < minx) minx = pt[0]; if (pt[0] > maxx) maxx = pt[0];
        if (pt[1] < miny) miny = pt[1]; if (pt[1] > maxy) maxy = pt[1];
      });
    });
    var pad = 26, dx = Math.max(maxx - minx, 1e-9), dy = Math.max(maxy - miny, 1e-9);
    var base = Math.min((W - 2 * pad) / dx, (H - 2 * pad) / dy);
    var scale = base * m.k;
    var cLon = (minx + maxx) / 2, cLat = (miny + maxy) / 2;
    var tx = W / 2 + m.x, ty = H / 2 + m.y;
    function txPt(x, y) { return [tx + (x - cLon) * scale, ty - (y - cLat) * scale]; }
    m._proj = { W: W, H: H, tx: tx, ty: ty, scale: scale, cLon: cLon, cLat: cLat };

    // 地块
    polys.forEach(function (p, idx) {
      ctx.beginPath();
      (p.outer || []).forEach(function (pt, k) {
        var q = txPt(pt[0], pt[1]);
        if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      });
      ctx.closePath();
      (p.holes || []).forEach(function (hole) {
        hole.forEach(function (pt, k) {
          var q = txPt(pt[0], pt[1]);
          if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
        });
        ctx.closePath();
      });
      var st = p.status || "ok";
      var style = { ok: ["rgba(53,166,209,0.20)", "#35A6D1"],
                    fail: ["rgba(208,109,102,0.27)", "#D06D66"],
                    warn: ["rgba(210,168,74,0.25)", "#D2A84A"] }[st] ||
                  ["rgba(53,166,209,0.20)", "#35A6D1"];
      var sel = idx === m.sel;
      var hov = idx === m.hover;
      ctx.fillStyle = sel ? (st === "ok" ? "rgba(53,166,209,0.36)" :
                            (st === "fail" ? "rgba(208,109,102,0.40)" : "rgba(210,168,74,0.38)")) : style[0];
      ctx.fill("evenodd");
      ctx.strokeStyle = style[1];
      ctx.lineWidth = sel ? 2.4 : (hov ? 1.8 : 1.1);
      if (sel) ctx.setLineDash([5, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      // 地块编号
      if (polys.length <= 120) {
        var cx = 0, cy = 0, n = 0;
        (p.outer || []).forEach(function (pt) { cx += pt[0]; cy += pt[1]; n++; });
        if (n) {
          var q = txPt(cx / n, cy / n);
          ctx.fillStyle = "rgba(210,228,246,0.86)";
          ctx.font = "11px Consolas, monospace";
          ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(String((p.i || 0) + 1).padStart(2, "0"), q[0], q[1]);
        }
      }
    });

    // 比例尺
    var degPerM = 1 / (111320 * 0.8815);
    var candidates = [20, 50, 100, 200, 500, 1000, 2000];
    var barPx = 100 * degPerM * scale, barText = "100 m";
    for (var ci = 0; ci < candidates.length; ci++) {
      var px = candidates[ci] * degPerM * scale;
      if (px >= 40 && px <= 130) { barPx = px; barText = candidates[ci] + " m"; break; }
    }
    ctx.strokeStyle = "#93A9BE"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(W - 20 - barPx, H - 14); ctx.lineTo(W - 20, H - 14); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(W - 20 - barPx, H - 18); ctx.lineTo(W - 20 - barPx, H - 10); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(W - 20, H - 18); ctx.lineTo(W - 20, H - 10); ctx.stroke();
    ctx.fillStyle = "#93A9BE"; ctx.font = "12px 'Microsoft YaHei UI'";
    ctx.textAlign = "right"; ctx.fillText(barText, W - 20, H - 22);
  }

  function pointInRing(x, y, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }
  function pointInPoly(x, y, p) {
    if (!pointInRing(x, y, p.outer || [])) return false;
    var holes = p.holes || [];
    for (var i = 0; i < holes.length; i++) if (pointInRing(x, y, holes[i])) return false;
    return true;
  }
  function hitPoly(lon, lat) {
    var polys = mapPolys();
    for (var i = polys.length - 1; i >= 0; i--) if (pointInPoly(lon, lat, polys[i])) return i;
    return -1;
  }
  function codeLabel(table, code) {
    if (!code) return "—";
    var spec = (state.meta && state.meta.spec) || {};
    var list = (spec.code_tables || {})[table] || [];
    for (var i = 0; i < list.length; i++) if (list[i].code === code) return list[i].name;
    return code;
  }
  function updateParcelDetail(idx) {
    var el = $("#parcelDetail"), hint = $("#parcelSelHint");
    var polys = mapPolys();
    var p = idx >= 0 ? polys[idx] : null;
    if (!p) {
      hint.textContent = "未选择";
      el.innerHTML = '<div class="hint-line">未选择地块。</div>';
      return;
    }
    var stMap = { ok: ["正常", "pass"], fail: ["不合格", "fail"], warn: ["警告", "warn"] };
    var st = stMap[p.status || "ok"] || stMap.ok;
    hint.textContent = "编号 " + String((p.i || 0) + 1).padStart(2, "0");
    var a = p.attrs || {};
    var rows2 = [
      ["地块名称", p.name || "—"],
      ["标识码", p.bsm || "—"],
      ["地块代码", p.dkdm || "—"],
      ["行政区", a.xzqmc || "—"],
      ["图形面积", (p.area != null ? Number(p.area).toFixed(2) : "—") + " m²"],
      ["地块面积", a.ydmj ? (a.ydmj + " m²") : "—"],
      ["修复阶段", codeLabel("DKTRWRFXGKHXFJD", a.stage)],
      ["土壤环境质量", codeLabel("TRHJZL", a.soil)],
      ["地下水质量", codeLabel("DXSZL", a.gw)],
      ["状态", st[0], st[1]]
    ];
    var html = rows2.map(function (rw) {
      if (rw.length === 3) {
        return '<div class="kv"><span class="k">' + rw[0] + '</span><span class="v"><span class="tag ' +
          rw[2] + '">' + esc(rw[1]) + "</span></span></div>";
      }
      return '<div class="kv"><span class="k">' + rw[0] + '</span><span class="v" title="' +
        esc(rw[1]) + '">' + esc(rw[1]) + "</span></div>";
    }).join("");
    if (p.issues && p.issues.length) {
      html += '<div class="kv"><span class="k">问题</span><span class="v">' +
        p.issues.map(function (it) {
          return '<span class="tag ' + (p.status === "fail" ? "fail" : "warn") + '">' + esc(it) + "</span>";
        }).join(" ") + "</span></div>";
    }
    el.innerHTML = html;
  }
  function selectParcel(idx) {
    var m = state.map;
    m.sel = idx;
    var trs = $all("#parcelIssueTable tbody tr");
    trs.forEach(function (tr) { tr.classList.remove("sel"); });
    if (idx >= 0) {
      var p = mapPolys()[idx];
      var label = String((p.i || 0) + 1).padStart(2, "0");
      trs.forEach(function (tr) {
        if (tr.cells[0] && tr.cells[0].textContent.trim() === label) tr.classList.add("sel");
      });
    }
    updateParcelDetail(idx);
    drawMap();
  }
  function onMapMove(e) {
    var m = state.map, canvas = e.currentTarget;
    var rect = canvas.getBoundingClientRect();
    var mx = e.clientX - rect.left, my = e.clientY - rect.top;
    if (m.drag) {
      m.x = m.drag.mx + (e.clientX - m.drag.sx);
      m.y = m.drag.my + (e.clientY - m.drag.sy);
      if (Math.abs(e.clientX - m.drag.sx) + Math.abs(e.clientY - m.drag.sy) > 3) m.drag.moved = true;
      drawMap();
      return;
    }
    var proj = m._proj;
    if (!proj) return;
    var lon = proj.cLon + (mx - proj.tx) / proj.scale;
    var lat = proj.cLat - (my - proj.ty) / proj.scale;
    var idx = hitPoly(lon, lat);
    if (idx !== m.hover) { m.hover = idx; drawMap(); }
    var tip = $("#mapTip");
    if (idx >= 0) {
      var p = mapPolys()[idx];
      var stMap = { ok: "正常", fail: "不合格", warn: "警告" };
      tip.innerHTML = '<div class="tip-name">' + esc(p.name || "未命名地块") + "</div>" +
        '<div class="tip-row">标识码：' + esc(p.bsm || "—") + "</div>" +
        '<div class="tip-row">面积：' + (p.area != null ? Number(p.area).toFixed(2) : "—") + " m²</div>" +
        '<div class="tip-row">状态：' + (stMap[p.status || "ok"] || "正常") +
        ((p.issues && p.issues.length) ? "（" + esc(p.issues.join("、")) + "）" : "") + "</div>";
      tip.style.display = "block";
      var left = mx + 14, top = my + 14;
      if (left + 230 > rect.width) left = mx - 220;
      if (top + 90 > rect.height) top = my - 78;
      tip.style.left = Math.max(4, left) + "px";
      tip.style.top = Math.max(4, top) + "px";
      canvas.style.cursor = "pointer";
    } else {
      tip.style.display = "none";
      canvas.style.cursor = "default";
    }
  }
  function onMapDown(e) {
    var m = state.map;
    if (e.button !== 0) return;
    m.drag = { sx: e.clientX, sy: e.clientY, mx: m.x, my: m.y, moved: false };
  }
  function onMapUp(e) {
    var m = state.map;
    if (!m.drag) return;
    var wasClick = !m.drag.moved;
    m.drag = null;
    if (wasClick) selectParcel(m.hover);
  }


  // ------------------------------------------------------------ 04 报告
  function renderReport(r) {
    var s = r.summary || {};
    var verdict = s.verdict || "—";
    var color = { "符合要求": "#4BAE76", "基本符合，需完善": "#D2A84A" }[verdict] || "#D06D66";
    var score = s.score || 0;
    var C = 515.2;
    var fg = $("#ringFg");
    if (r.checks && r.checks.length) {
      fg.style.strokeDashoffset = (C * (1 - score / 100)).toFixed(1);
      fg.style.stroke = color;
      $("#ringScore").textContent = score.toFixed(1);
      $("#ringVerdict").textContent = verdict;
      var st = s.fail ? "fail" : (s.warn ? "warn" : "pass");
      var p2 = $("#verdictPill2");
      p2.className = "pill " + st; p2.textContent = verdict;
    } else {
      fg.style.strokeDashoffset = C;
      fg.style.stroke = "#3D5871";
      $("#ringScore").textContent = "—";
      $("#ringVerdict").textContent = "待检查";
      var p3 = $("#verdictPill2");
      p3.className = "pill skip"; p3.textContent = "待检查";
    }
    $("#rPass").textContent = s.pass || 0;
    $("#rWarn").textContent = s.warn || 0;
    $("#rFail").textContent = s.fail || 0;
    $("#rSkip").textContent = s.skip || 0;

    var list = (r.checks || []).map(function (c) {
      return [c.code, c.cat.replace("检查", ""), c.content,
              { text: STATUS_TEXT[c.status], tag: c.status },
              c.detail || ""];
    });
    var hasChecks = !!(r.checks && r.checks.length);
    rows($("#reportTable tbody"), list, "完成检查后显示评估结果");
    bindRowSelect("reportTable");
    var reportScroll = $("#reportScroll");
    if (reportScroll) reportScroll.classList.toggle("empty", !hasChecks);
    var filter = $("#reportFilter");
    if (filter) filter.classList.toggle("show", hasChecks);
    $("#fnAll").textContent = hasChecks ? (r.checks || []).length : 0;
    $("#fnPass").textContent = hasChecks ? (s.pass || 0) : 0;
    $("#fnWarn").textContent = hasChecks ? (s.warn || 0) : 0;
    $("#fnFail").textContent = hasChecks ? (s.fail || 0) : 0;
    $("#fnSkip").textContent = hasChecks ? (s.skip || 0) : 0;
    var reportCount = $("#reportCount");
    if (reportCount) reportCount.textContent = hasChecks ? ("共 " + (r.checks || []).length + " 项") : "全 35 项";
    if (state.reportToken !== (r.token || "")) {
      state.reportToken = r.token || "";
      clearReportFilter();
    } else {
      applyReportFilter();
    }
    if (!hasChecks) {
      var filterEmpty = $("#reportFilterEmpty");
      if (filterEmpty) filterEmpty.classList.remove("show");
    }
  }

  // ------------------------------------------------------------ 导出
  function download(format) {
    if (!state.token) { setStatus("请先载入报送目录并完成评估"); return; }
    fetch("/api/export", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: state.token, format: format })
    }).then(function (resp) {
      var ct = resp.headers.get("Content-Type") || "";
      if (ct.indexOf("application/json") >= 0) {
        return resp.json().then(function (d) {
          throw new Error((d && d.error) || "导出失败");
        });
      }
      var name = "评估记录." + format;
      var cd = resp.headers.get("Content-Disposition") || "";
      var m = /filename\*=UTF-8''([^;]+)/.exec(cd);
      if (m) { try { name = decodeURIComponent(m[1]); } catch (e) { /* 忽略 */ } }
      return resp.blob().then(function (blob) { return { blob: blob, name: name }; });
    }).then(function (data) {
      var a = document.createElement("a");
      a.href = URL.createObjectURL(data.blob);
      a.download = data.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
      setStatus("已导出：" + data.name);
    }).catch(function (e) { setStatus("导出失败：" + e.message); });
  }

  function copySummary() {
    if (!state.result || !state.result.checks) { setStatus("请先载入报送目录并完成评估"); return; }
    var s = state.result.summary || {};
    var text = "建设用地土壤环境质量数据质量评估系统\n报送目录：" + (state.result.display_root || state.root) +
      "\n评估结论：" + s.verdict + "\n质量得分：" + s.score +
      "\n检查项 " + s.total + " 项：通过 " + s.pass + " / 警告 " + s.warn +
      " / 不通过 " + s.fail + " / 未执行 " + s.skip;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(function () { setStatus("结论摘要已复制到剪贴板"); });
    } else {
      setStatus("当前浏览器不支持剪贴板接口");
    }
  }

  // ------------------------------------------------------------ 元数据
  function loadMeta() {
    return api("/api/meta").then(function (m) {
      state.meta = m;
      $("#verTag").textContent = m.app.version;
      rows($("#elementTable tbody"), (m.spec.element_codes || []).map(function (e) { return [e[0], e[1]]; }));
      if (m.public) {
        var pick = $("#btnPick");
        if (pick) { pick.style.display = "none"; }
        $("#modeTag").textContent = "在线运行";
        $("#loginVer").textContent = "V1.0";
        var srcHint = $("#srcHint");
        if (srcHint) { srcHint.textContent = "上传"; }
        $("#uploadHint").textContent = "把报送目录（含 .gdb 文件夹、.xls、.pdf）打成 .zip 后上传，单包上限 " + m.max_upload_mb + " MB";
      } else {
        var srcHint2 = $("#srcHint");
        if (srcHint2) { srcHint2.textContent = "上传 / 样例"; }
        if (!$("#btnGood") && $("#btnClear")) {
          var panel = $("#btnClear").parentNode;
          var good = document.createElement("button");
          good.className = "btn navy"; good.id = "btnGood";
          good.innerHTML = '<svg class="bi"><use href="#ic-filecheck"/></svg>载入测试数据（合格）';
          var bad = document.createElement("button");
          bad.className = "btn orange"; bad.id = "btnBad";
          bad.innerHTML = '<svg class="bi"><use href="#ic-filewarn"/></svg>载入测试数据（问题）';
          var clear = $("#btnClear");
          panel.insertBefore(bad, clear);
          panel.insertBefore(good, bad);
          good.addEventListener("click", function () { loadSample("good"); });
          bad.addEventListener("click", function () { loadSample("bad"); });
        }
      }
    });
  }

  function uploadZip(file) {
    if (!file) return;
    var meta = state.meta || {};
    if (meta.max_upload_mb && file.size > meta.max_upload_mb * 1048576) {
      setStatus("压缩包超过 " + meta.max_upload_mb + " MB 上限");
      return;
    }
    setStatus("正在上传：" + file.name + "（0%）");
    showProgress(0);
    xhrUpload("/api/upload", file, {
      "Content-Type": "application/zip",
      "X-File-Name": encodeURIComponent(file.name)
    }, function (ratio) {
      var pct = Math.round(ratio * 100);
      showProgress(pct);
      if (pct >= 100) setStatus("上传完成，正在检查：" + file.name + "…");
      else setStatus("正在上传：" + file.name + "（" + pct + "%）");
    }).then(function (r) {
      hideProgress();
      if (!r || r.error) { setStatus((r && r.error) || "上传失败"); return; }
      state.result = r;
      state.root = r.root || "";
      state.token = r.token || "";
      renderAll();
      var s = r.summary || {};
      setStatus("评估完成：" + s.verdict + "（" + s.score + " 分）", r.display_root || file.name);
    }).catch(function (e) {
      hideProgress();
      setStatus("上传失败：" + e.message);
    });
  }

  function uploadBoundary(file) {
    if (!file) return;
    if (!state.token) { setStatus("请先载入报送数据，再上传行政区界线"); return; }
    var isZip = /\.zip$/i.test(file.name);
    var isJson = /\.json$/i.test(file.name);
    var ctype = isZip ? "application/zip" : (isJson ? "application/json" : "application/geo+json");
    setStatus("正在上传行政区界线：" + file.name + "（0%）");
    showProgress(0);
    xhrUpload("/api/boundary", file, {
      "Content-Type": ctype,
      "X-File-Name": encodeURIComponent(file.name),
      "X-Job-Token": state.token
    }, function (ratio) {
      var pct = Math.round(ratio * 100);
      showProgress(pct);
      if (pct >= 100) setStatus("界线上传完成，正在比对…");
      else setStatus("正在上传行政区界线：" + file.name + "（" + pct + "%）");
    }).then(function (r) {
      hideProgress();
      if (!r || r.error) { setStatus((r && r.error) || "行政区界线上传失败"); return; }
      state.result = r;
      state.root = r.root || state.root;
      state.token = r.token || state.token;
      renderAll();
      var c = (r.checks || []).filter(function (x) { return x.code === "2201"; })[0] || {};
      var label = r.display_root || state.root.split(/[\\/]/).pop();
      if (c.status === "pass") setStatus("行政区界线已载入，2201 检查通过", label);
      else if (c.status === "fail") setStatus("行政区界线已载入，" + (c.detail || "存在越界要素"), label);
      else setStatus("行政区界线已载入，" + (c.detail || "2201 未执行"), label);
    }).catch(function (e) {
      hideProgress();
      setStatus("行政区界线上传失败：" + e.message);
    });
  }

  // ------------------------------------------------------------ 场景（截图用）
  function selectRow(tableId, predicate) {
    var trs = $all("#" + tableId + " tbody tr");
    for (var i = 0; i < trs.length; i++) {
      if (predicate(trs[i], i)) {
        trs.forEach(function (x) { x.classList.remove("sel"); });
        trs[i].classList.add("sel");
        return trs[i];
      }
    }
    return null;
  }

  function scene(n) {
    return new Promise(function (resolve) {
      if (n === "01") { resolve(); return; }
      $("#login").classList.add("hide");
      if (n === "02") { setTab(0); setStatus("等待选择报送目录"); resolve(); return; }
      var num = parseInt(n, 10);
      setTab(num < 9 ? 0 : (num < 18 ? 1 : (num < 25 ? 2 : 3)));
      var badSet = ["06", "07", "11", "13", "14", "15", "16", "17", "20", "21",
                    "22", "24", "27", "28", "30"];
      var goodSet = ["03", "04", "05", "08", "10", "12", "19", "23", "26", "29", "31"];
      var p;
      if (badSet.indexOf(n) >= 0) p = loadSample("bad");
      else if (goodSet.indexOf(n) >= 0) p = loadSample("good");
      else p = Promise.resolve();
      p.then(function () {
        setTimeout(function () {
          if (n === "08") { clearResult(); }
          if (n === "04") selectRow("fileTable", function (tr) { return tr.cells[3].textContent === "矢量"; });
          if (n === "05") selectRow("fileTable", function (tr, i) { return i === 2; });
          if (n === "07") selectRow("issueTable", function (tr, i) { return i === 0; });
          if (n === "10") selectRow("fieldTable", function (tr, i) { return i === 6; });
          if (n === "12") {
            var tr = selectRow("fieldTable", function (tr, i) { return i === 14; });
            if (tr) tr.scrollIntoView({ block: "nearest" });
          }
          if (n === "11") selectRow("structTable", function (tr) { return tr.cells[0].textContent === "3201"; });
          if (n === "13") selectRow("structTable", function (tr) { return tr.cells[0].textContent === "3301"; });
          if (n === "14") selectRow("structTable", function (tr) { return tr.cells[0].textContent === "3401"; });
          if (n === "15") selectRow("structTable", function (tr) { return tr.cells[0].textContent === "3501"; });
          if (n === "16") selectRow("structTable", function (tr) { return tr.cells[0].textContent === "3601"; });
          if (n === "17") selectRow("structTable", function (tr) { return tr.cells[0].textContent === "3701"; });
          if (n === "19") selectRow("spaceTable", function (tr) { return tr.cells[0].textContent === "2101"; });
          if (n === "20") selectRow("spaceTable", function (tr) { return tr.cells[0].textContent === "4101"; });
          if (n === "21") selectRow("spaceTable", function (tr) { return tr.cells[0].textContent === "4102"; });
          if (n === "22") selectRow("spaceTable", function (tr) { return tr.cells[0].textContent === "4201"; });
          if (n === "20" && state.result) {
            var pv = state.result.preview || [];
            for (var pi = 0; pi < pv.length; pi++) {
              if (pv[pi].status && pv[pi].status !== "ok") { selectParcel(pi); break; }
            }
          }
          if (n === "23" && state.result && (state.result.preview || []).length) { selectParcel(0); }
          if (n === "27") selectRow("reportTable", function (tr) { return tr.cells[3].textContent === "不通过"; });
          if (n === "31") selectRow("reportTable", function (tr, i) { return i === 24; });
          if (n === "29") $("#btnXlsx").classList.add("focus");
          if (n === "30") $("#btnTxt").classList.add("focus");
          if (num >= 18 && num <= 24) drawMap();
          resolve();
        }, 150);
      });
    });
  }

  // ------------------------------------------------------------ 初始化
  function init() {
    bindLogin();
    ["fileTable", "issueTable", "fieldTable", "structTable", "spaceTable", "reportTable"]
      .forEach(bindRowSelect);

    $("#btnUpload").addEventListener("click", function () { $("#zipInput").click(); });
    $("#zipInput").addEventListener("change", function () {
      var f = this.files && this.files[0];
      this.value = "";
      uploadZip(f);
    });
    $("#btnBoundary").addEventListener("click", function () { $("#boundaryInput").click(); });
    $("#boundaryInput").addEventListener("change", function () {
      var f = this.files && this.files[0];
      this.value = "";
      uploadBoundary(f);
    });
    $("#btnPick").addEventListener("click", function () {
      setStatus("正在选择报送目录…");
      api("/api/pick-dir", {}).then(function (r) {
        if (r.path) loadRoot(r.path);
        else setStatus(r.error || "已取消选择");
      });
    });
    $("#btnClear").addEventListener("click", clearResult);
    $("#btnXlsx").addEventListener("click", function () { download("xlsx"); });
    $("#btnTxt").addEventListener("click", function () { download("txt"); });
    $("#btnCopy").addEventListener("click", copySummary);
    $all(".tab").forEach(function (b, i) {
      b.addEventListener("click", function () { setTab(i); });
    });
    $all("[data-goto]").forEach(function (b) {
      b.addEventListener("click", function () {
        var idx = parseInt(b.getAttribute("data-goto"), 10);
        setTab(isNaN(idx) ? 0 : idx);
      });
    });
    var reportFilter = $("#reportFilter");
    if (reportFilter) {
      reportFilter.addEventListener("click", function (e) {
        var chip = e.target.closest(".chip");
        if (!chip) return;
        setReportFilter(chip.getAttribute("data-status") || "all", state.reportQuery);
      });
    }
    var reportSearch = $("#reportSearch");
    if (reportSearch) {
      reportSearch.addEventListener("input", function () {
        setReportFilter(state.reportStatus, reportSearch.value);
      });
    }
    var mapCanvas = $("#mapCanvas");
    mapCanvas.addEventListener("mousemove", onMapMove);
    mapCanvas.addEventListener("mousedown", onMapDown);
    window.addEventListener("mouseup", onMapUp);
    mapCanvas.addEventListener("mouseleave", function () {
      var m = state.map;
      if (m.hover !== -1) { m.hover = -1; drawMap(); }
      var tip = $("#mapTip"); if (tip) tip.style.display = "none";
      this.style.cursor = "default";
    });
    mapCanvas.addEventListener("wheel", function (e) {
      e.preventDefault();
      var m = state.map, proj = m._proj;
      if (!proj) return;
      var rect = this.getBoundingClientRect();
      var mx = e.clientX - rect.left, my = e.clientY - rect.top;
      var factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      var k2 = Math.max(0.5, Math.min(10, m.k * factor));
      if (k2 === m.k) return;
      var f = k2 / m.k;
      m.x = mx - proj.W / 2 - (mx - proj.W / 2 - m.x) * f;
      m.y = my - proj.H / 2 - (my - proj.H / 2 - m.y) * f;
      m.k = k2;
      drawMap();
    }, { passive: false });
    $("#mapZoomIn").addEventListener("click", function () {
      state.map.k = Math.min(10, state.map.k * 1.25); drawMap();
    });
    $("#mapZoomOut").addEventListener("click", function () {
      state.map.k = Math.max(0.5, state.map.k / 1.25); drawMap();
    });
    $("#mapReset").addEventListener("click", function () {
      state.map.k = 1; state.map.x = 0; state.map.y = 0; drawMap();
    });
    window.addEventListener("resize", function () { if (state.tab === 2) drawMap(); });

    var m = /[#&]?scene=(\d+)/.exec(location.hash || "");
    if (m) { document.body.classList.add("shot"); }
    if (m && m[1] !== "01") {
      // 截图场景：立即隐藏登录层，避免载入尚未完成时截到登录页
      $("#login").classList.add("hide");
    }
    loadMeta().then(function () {
      setStatus("等待选择报送目录");
      if (m) scene(m[1]); else { /* 默认显示登录页 */ }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
