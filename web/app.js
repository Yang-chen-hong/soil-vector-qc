/* 建设用地土壤环境质量数据质量评估系统 —— 前端逻辑 */
(function () {
  "use strict";

  var state = { meta: null, result: null, root: "", token: "", tab: 0 };
  var STATUS_TEXT = { pass: "通过", fail: "不通过", warn: "警告", skip: "未执行" };
  var STATUS_COLOR = { pass: "#3BA269", fail: "#C2544F", warn: "#C69B3C", skip: "#8FAFC9" };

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
        setStatus("登录成功，等待选择报送目录");
      } else {
        $("#loginMsg").textContent = "用户名或密码不正确，请使用登录页提供的演示账号。";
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
    setStatus("已清空评估结果，报送目录路径与样例文件均保留", "未载入");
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

  function rows(tbody, list) {
    tbody.innerHTML = list.map(function (cells) {
      return "<tr>" + cells.map(function (c) {
        if (c && typeof c === "object") {
          if (c.tag) {
            return '<td><span class="tag ' + c.tag + '">' + esc(c.text) + "</span></td>";
          }
          return '<td style="color:' + (c.color || "") + '">' + esc(c.text) + "</td>";
        }
        return "<td>" + esc(c) + "</td>";
      }).join("") + "</tr>";
    }).join("");
  }
  function bindRowSelect(tableId) {
    var tb = $("#" + tableId + " tbody");
    if (!tb || tb.dataset.bound) return;
    tb.dataset.bound = "1";
    tb.addEventListener("click", function (e) {
      var tr = e.target.closest("tr");
      if (!tr) return;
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

    var issues = (r.checks || []).filter(function (c) { return c.status === "fail"; });
    if (!issues.length) issues = (r.checks || []).filter(function (c) { return c.status === "warn"; });
    var issueRows = issues.slice(0, 6).map(function (c) {
      return [{ text: c.code, tag: "fail" }, { text: c.content.slice(0, 22) }];
    });
    if (!issueRows.length && checked) issueRows = [["—", "未发现不通过或警告项"]];
    rows($("#issueTable tbody"), issueRows);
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
               color: ok === tot ? "#3BA269" : (ok ? "#C69B3C" : "#C2544F"),
               text: ok + "/" + tot };
    });
    $("#barChart").innerHTML = bars.length ? bars.map(function (b) {
      return '<div class="bar-row"><span class="bar-label">' + esc(b.label) + "</span>" +
        '<div class="bar-track"><div class="bar-fill" style="width:' + b.pct.toFixed(1) +
        "%;background:" + b.color + '"></div></div>' +
        '<span class="bar-val">' + esc(b.text) + "</span></div>";
    }).join("") : '<div class="ph" style="margin:auto">暂无数据</div>';

    var checkRows = (r.checks || []).filter(function (c) { return c.code[0] === "3"; })
      .map(function (c) {
        return [c.code, c.content.slice(0, 26),
                { text: STATUS_TEXT[c.status], tag: c.status }];
      });
    rows($("#structTable tbody"), checkRows);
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
        return [c.code, c.content.slice(0, 26),
                { text: STATUS_TEXT[c.status], tag: c.status }];
      });
    rows($("#spaceTable tbody"), checkRows);
    bindRowSelect("spaceTable");
    $("#spaceExtra").textContent = v
      ? "坐标系 " + (v.crs || "—") + "；要素 " + v.features + " 个；椭球面积合计 " +
        ((v.total_area_m2 || 0) / 10000).toFixed(2) + " 万 m²"
      : "";
    $("#mapHint").textContent = (r.preview || []).length ? (r.preview.length + " 个地块") : "";
    if (state.tab === 2) drawMap();
  }

  function drawMap() {
    var r = state.result || {};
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
    var polys = r.preview || [];
    if (!polys.length) {
      ctx.fillStyle = "#6E8499"; ctx.font = "13px 'Microsoft YaHei UI'";
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("尚未载入矢量数据", W / 2, H / 2);
      return;
    }
    var minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
    polys.forEach(function (p) {
      p.outer.forEach(function (pt) {
        if (pt[0] < minx) minx = pt[0]; if (pt[0] > maxx) maxx = pt[0];
        if (pt[1] < miny) miny = pt[1]; if (pt[1] > maxy) maxy = pt[1];
      });
    });
    var pad = 14, dx = Math.max(maxx - minx, 1e-9), dy = Math.max(maxy - miny, 1e-9);
    var scale = Math.min((W - 2 * pad) / dx, (H - 2 * pad) / dy);
    var ox = (W - dx * scale) / 2, oy = (H - dy * scale) / 2;
    function tx(x, y) { return [ox + (x - minx) * scale, H - (oy + (y - miny) * scale)]; }
    ctx.strokeStyle = "rgba(120,160,200,0.08)"; ctx.lineWidth = 1;
    for (var i = 1; i < 6; i++) {
      ctx.beginPath(); ctx.moveTo(W * i / 6, 0); ctx.lineTo(W * i / 6, H); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, H * i / 6); ctx.lineTo(W, H * i / 6); ctx.stroke();
    }
    var status = r.preview_status || [];
    polys.forEach(function (p, idx) {
      ctx.beginPath();
      p.outer.forEach(function (pt, k) {
        var q = tx(pt[0], pt[1]);
        if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      });
      ctx.closePath();
      (p.holes || []).forEach(function (hole) {
        hole.forEach(function (pt, k) {
          var q = tx(pt[0], pt[1]);
          if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
        });
        ctx.closePath();
      });
      var st = status[idx] || "ok";
      var style = { ok: ["rgba(46,155,198,0.18)", "#2E9BC6"],
                    fail: ["rgba(194,84,79,0.22)", "#C2544F"],
                    warn: ["rgba(198,155,60,0.20)", "#C69B3C"] }[st] || ["rgba(46,155,198,0.18)", "#2E9BC6"];
      ctx.fillStyle = style[0]; ctx.fill("evenodd");
      ctx.strokeStyle = style[1]; ctx.lineWidth = 1.2; ctx.stroke();
    });
    // 比例尺
    var pxPerDeg = scale;
    var barPx = 100 / (111320 * 0.8815) * pxPerDeg;
    ctx.strokeStyle = "#6E8499"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(W - 20 - barPx, H - 12); ctx.lineTo(W - 20, H - 12); ctx.stroke();
    ctx.fillStyle = "#6E8499"; ctx.font = "11px 'Microsoft YaHei UI'";
    ctx.textAlign = "right"; ctx.fillText("100 m", W - 20, H - 18);
  }

  // ------------------------------------------------------------ 04 报告
  function renderReport(r) {
    var s = r.summary || {};
    var verdict = s.verdict || "—";
    var color = { "符合要求": "#3BA269", "基本符合，需完善": "#C69B3C" }[verdict] || "#C2544F";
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
      fg.style.stroke = "#36506A";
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
      return [c.code, c.cat.replace("检查", ""), c.content.slice(0, 28),
              { text: STATUS_TEXT[c.status], tag: c.status },
              (c.detail || "").slice(0, 30)];
    });
    rows($("#reportTable tbody"), list);
    bindRowSelect("reportTable");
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
        $("#modeTag").textContent = "在线校验 · 上传文件用于本次检查，定时清理";
        $("#loginVer").textContent = "V1.0 · 在线评估服务";
        $("#uploadHint").textContent = "把报送目录（含 .gdb 文件夹、.xls、.pdf）打成 .zip 后上传，单包上限 " + m.max_upload_mb + " MB";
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
    setStatus("正在上传并检查：" + file.name + " …");
    fetch("/api/upload", {
      method: "POST",
      headers: { "Content-Type": "application/zip", "X-File-Name": encodeURIComponent(file.name) },
      body: file
    }).then(function (resp) {
      return resp.json().then(function (r) { return r; });
    }).then(function (r) {
      if (!r || r.error) { setStatus((r && r.error) || "上传失败"); return; }
      state.result = r;
      state.root = r.root || "";
      state.token = r.token || "";
      renderAll();
      var s = r.summary || {};
      setStatus("评估完成：" + s.verdict + "（" + s.score + " 分）", r.display_root || file.name);
    }).catch(function (e) {
      setStatus("上传失败：" + e);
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
      if (n === "02") { setTab(0); setStatus("系统就绪，等待选择报送目录"); resolve(); return; }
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
    $("#btnPick").addEventListener("click", function () {
      setStatus("正在选择报送目录…");
      api("/api/pick-dir", {}).then(function (r) {
        if (r.path) loadRoot(r.path);
        else setStatus(r.error || "已取消选择");
      });
    });
    $("#btnGood").addEventListener("click", function () { loadSample("good"); });
    $("#btnBad").addEventListener("click", function () { loadSample("bad"); });
    $("#btnClear").addEventListener("click", clearResult);
    $("#btnXlsx").addEventListener("click", function () { download("xlsx"); });
    $("#btnTxt").addEventListener("click", function () { download("txt"); });
    $("#btnCopy").addEventListener("click", copySummary);
    $all(".tab").forEach(function (b, i) {
      b.addEventListener("click", function () { setTab(i); });
    });
    window.addEventListener("resize", function () { if (state.tab === 2) drawMap(); });

    var m = /[#&]?scene=(\d+)/.exec(location.hash || "");
    if (m) { document.body.classList.add("shot"); }
    if (m && m[1] !== "01") {
      // 截图场景：立即隐藏登录层，避免载入尚未完成时截到登录页
      $("#login").classList.add("hide");
    }
    loadMeta().then(function () {
      setStatus("系统就绪，等待选择报送目录");
      if (m) scene(m[1]); else { /* 默认显示登录页 */ }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
