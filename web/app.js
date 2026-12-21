/* 建设用地土壤环境质量数据质量评估系统 —— 前端逻辑 */
(function () {
  "use strict";

  var HISTORY_KEY = "soilqc.history.v1";
  var state = { meta: null, result: null, root: "", token: "", tab: 0,
    loadedAt: "", sourceKind: "", history: [],
    reportStatus: "all", reportQuery: "", reportToken: "",
    map: { k: 1, x: 0, y: 0, hover: -1, sel: -1, drag: null, _proj: null,
      layers: { ok: true, warn: true, fail: true }, mode: "all", issues: [] } };
  var STATUS_TEXT = { pass: "通过", fail: "不通过", warn: "警告", skip: "未执行" };
  var STATUS_COLOR = { pass: "#4BAE76", fail: "#D06D66", warn: "#D2A84A", skip: "#A7C0D6" };
  var ISSUE_CODE = { "重叠": "4101", "碎面": "4201", "越界": "2201" };
  var ISSUE_TITLE = { "重叠": "空间重叠", "碎面": "碎面（面积小于 200 m²）", "越界": "超出行政区范围" };
  var ISSUE_ADVICE = {
    "重叠": "核对外包范围与坐标，修正重叠地块边界或调整相邻宗地范围后重新报送。",
    "碎面": "检查是否为误拆分或拓扑碎面；按实际权属和地块范围合并或删除。",
    "越界": "核对行政区界线版本与地块坐标，排除坐标偏移后修正边界。"
  };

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
  function baseName(p) {
    if (!p) return "";
    var s = String(p).replace(/[\\/]+$/, "");
    return s.split(/[\\/]/).pop() || s;
  }
  function downloadBlob(blob, filename) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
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
      state.loadedAt = nowDate();
      state.sourceKind = "本机目录";
      renderAll();
      recordHistory(r, state.sourceKind);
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
      state.loadedAt = nowDate();
      state.sourceKind = "测试样例";
      renderAll();
      recordHistory(r, state.sourceKind);
      var s = r.summary || {};
      setStatus("评估完成：" + s.verdict + "（" + s.score + " 分）", r.root.split(/[\\/]/).pop());
    });
  }

  function clearResult(ask) {
    if (ask !== false && !window.confirm("确定清空当前质检结果吗？历史记录会保留，可稍后恢复。")) return;
    state.token = "";
    state.root = "";
    state.loadedAt = "";
    state.sourceKind = "";
    state.reportToken = "";
    state.result = null;
    var empty = { root: "", files: [], paths: {}, checks: [] };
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

  // ------------------------------------------------------------ 任务工作台
  function issueRecordCount(r) {
    var n = 0;
    (r && r.checks || []).forEach(function (c) {
      if (c.status === "fail" || c.status === "warn") n += (Number(c.count) || 0) || 1;
    });
    return n;
  }
  function taskTitle(r) {
    if (!r) return "";
    return r.display_root || (r.root ? baseName(r.root) : "") || r.uploaded || "未命名任务";
  }
  function updateTaskUi(r) {
    var has = !!(r && r.checks && r.checks.length);
    var s = (r && r.summary) || {};
    var name = has ? taskTitle(r) : "";
    var issues = has ? issueRecordCount(r) : 0;
    var headName = $("#headTaskName"), headState = $("#headTaskState");
    if (headName) { headName.textContent = has ? name : "未开始"; headName.title = name; }
    if (headState) {
      headState.textContent = has ? ("已检查 · " + (s.score || 0).toFixed(1) + " 分") : "等待载入";
      headState.style.color = has ? "#8FD1A9" : "#7D93A9";
    }
    var taskName = $("#taskName");
    if (taskName) { taskName.textContent = has ? name : "未创建质检任务"; taskName.title = name; }
    var taskSub = $("#taskSub");
    if (taskSub) {
      taskSub.textContent = has
        ? ("已完成 " + (s.total || (r.checks || []).length) + " 项检查" + (issues ? "，发现问题 " + issues + " 条" : ""))
        : "上传报送目录，系统将自动执行 35 项检查。";
    }
    var taskPill = $("#taskPill");
    if (taskPill) {
      taskPill.className = "pill " + (has ? "info" : "skip");
      taskPill.textContent = has ? "已检查" : "未开始";
    }
    var taskSource = $("#taskSource");
    if (taskSource) taskSource.textContent = state.sourceKind || "—";
    var taskTime = $("#taskTime");
    if (taskTime) taskTime.textContent = state.loadedAt || "—";
    var taskFiles = $("#taskFiles");
    if (taskFiles) taskFiles.textContent = has && r.files ? r.files.length : "—";
    var taskHint = $("#taskPanelHint");
    if (taskHint) taskHint.textContent = has ? "任务信息" : "数据接入";
  }

  function loadHistory() {
    try {
      var arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
      return Array.isArray(arr) ? arr.filter(function (x) { return x && x.token && x.name; }) : [];
    } catch (e) {
      return [];
    }
  }
  function saveHistory() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history.slice(0, 8))); } catch (e) { /* 忽略 */ }
  }
  function verdictClass(verdict) {
    if (verdict === "符合要求") return "pass";
    if (verdict && verdict.indexOf("基本符合") === 0) return "warn";
    return "fail";
  }
  function renderHistory() {
    var has = state.history.length > 0;
    ["#btnResumeTask", "#btnHistoryReport"].forEach(function (sel) {
      var b = $(sel);
      if (b) b.disabled = !has;
    });
    var box = $("#recentList");
    if (!box) return;
    if (!has) {
      box.innerHTML = '<div class="recent-empty">还没有质检记录<br>完成一次任务后会保留任务摘要</div>';
      return;
    }
    box.innerHTML = state.history.map(function (h, i) {
      var vc = verdictClass(h.verdict);
      var time = String(h.time || "").replace(/^\d{4}-/, "");
      return '<button type="button" class="recent-item" data-history="' + i + '" title="' + esc(h.name) + '">' +
        '<span class="recent-top"><span class="recent-name">' + esc(h.name) + '</span>' +
        '<span class="recent-score">' + (Number(h.score) || 0).toFixed(1) + ' 分</span></span>' +
        '<span class="recent-meta"><span>' + esc(time) + '</span>' +
        '<span class="' + vc + '">' + esc(h.verdict || "") + '</span></span></button>';
    }).join("");
    $all("#recentList .recent-item").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var idx = parseInt(btn.getAttribute("data-history"), 10);
        openHistory(state.history[idx], false);
      });
    });
  }
  function recordHistory(r, sourceKind) {
    if (!r || !r.checks || !r.checks.length || !r.token) return;
    var s = r.summary || {};
    var entry = {
      token: r.token,
      name: taskTitle(r),
      time: state.loadedAt || nowDate(),
      sourceKind: sourceKind || state.sourceKind || "",
      files: (r.files || []).length,
      features: r.vector ? (r.vector.features || 0) : 0,
      score: s.score || 0,
      verdict: s.verdict || "",
      pass: s.pass || 0, warn: s.warn || 0, fail: s.fail || 0, skip: s.skip || 0,
      total: s.total || (r.checks || []).length
    };
    state.history = state.history.filter(function (x) { return x.token !== entry.token; });
    state.history.unshift(entry);
    state.history = state.history.slice(0, 8);
    saveHistory();
    renderHistory();
  }
  function openHistory(entry, toReport) {
    if (!entry || !entry.token) { setStatus("暂无可恢复的历史任务"); return; }
    setStatus("正在恢复历史任务：" + entry.name + "…");
    api("/api/result", { token: entry.token }).then(function (r) {
      if (!r || r.error) { setStatus((r && r.error) || "历史任务已过期，请重新检查"); return; }
      state.result = r;
      state.root = r.root || "";
      state.token = r.token || entry.token;
      state.loadedAt = entry.time || nowDate();
      state.sourceKind = "历史任务";
      renderAll();
      setStatus("已恢复历史任务：" + (entry.name || ""), entry.name);
      if (toReport) setTab(3);
    }).catch(function (e) {
      setStatus("恢复历史任务失败：" + e.message);
    });
  }
  function resumeLastHistory(toReport) {
    if (!state.history.length) { setStatus("还没有可恢复的历史任务"); return; }
    openHistory(state.history[0], toReport);
  }
  function downloadSpec() {
    var m = state.meta || {};
    if (!m.checks || !m.checks.length) { setStatus("检查项说明尚未加载，请稍后再试"); return; }
    var lines = [
      "建设用地土壤环境质量数据质量评估系统",
      "检查项说明（" + ((m.app && m.app.version) || "V1.1") + "）",
      "共 " + m.checks.length + " 项检查规则，依据 2025-03-25 通知附件 1 表 5 及图属一致性扩展。",
      "",
      "编码\t分类\t检查项目\t检查内容"
    ];
    m.checks.forEach(function (c) {
      lines.push(c.code + "\t" + c.cat + "\t" + c.item + "\t" + c.content);
    });
    lines.push("", "结果状态：通过 / 不通过 / 警告 / 未执行。");
    lines.push("质量得分 =（通过项数 + 0.5 × 警告项数）÷ 检查项总数 × 100。");
    lines.push("没有不通过项也没有警告项为“符合要求”；没有不通过项但有警告项为“基本符合，需完善”；存在不通过项为“不符合要求”。");
    downloadBlob(new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/plain;charset=utf-8" }),
      "建设用地土壤环境质量数据检查项说明.txt");
    setStatus("已导出检查项说明");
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
    var checked = !!(r.checks && r.checks.length);
    $("#stLayer").textContent = v ? "1" : "—";
    $("#stFeature").textContent = v && v.features != null ? v.features : "—";
    $("#stField").textContent = v && v.field_count != null ? v.field_count : "—";
    $("#stArea").textContent = v && v.total_area_m2 != null ? (v.total_area_m2 / 10000).toFixed(2) : "—";
    $("#stChecks").textContent = (state.meta && state.meta.checks && state.meta.checks.length) ||
      (checked ? (s.total || (r.checks || []).length) : 35);
    $("#stIssues").textContent = checked ? issueRecordCount(r) : "—";
    $("#stScore").textContent = checked ? (s.score || 0).toFixed(1) : "—";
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
    updateTaskUi(r);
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
    var issueRows, failCount = 0, warnCount = 0;
    issuePolys.forEach(function (idx) {
      if ((preview[idx].status || "ok") === "fail") failCount++; else warnCount++;
    });
    if (!preview.length) {
      issueRows = [];
      $("#parcelIssueHint").textContent = "";
      $("#parcelIssueHint").title = "";
    } else if (!issuePolys.length) {
      issueRows = [["—", "未发现异常地块", "—"]];
      $("#parcelIssueHint").textContent = "无异常";
      $("#parcelIssueHint").title = "";
    } else {
      $("#parcelIssueHint").textContent = "异常 " + issuePolys.length + (failCount ? " · 严重 " + failCount : "");
      $("#parcelIssueHint").title = "不通过 " + failCount + " 个，警告 " + warnCount + " 个";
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
        tr.setAttribute("data-issue", String(issuePolys[i]));
        tr.addEventListener("click", function () { focusParcel(issuePolys[i]); });
      }
    });
    $all(".issue-step").forEach(function (b) { b.disabled = !issuePolys.length; });

    // 重置地图视图与选中
    var m = state.map;
    m.k = 1; m.x = 0; m.y = 0; m.hover = -1; m.sel = -1; m.drag = null; m._proj = null;
    m.issues = issuePolys.slice();
    m.layers = { ok: true, warn: true, fail: true };
    m.mode = "all";
    $("#mapTip").style.display = "none";
    var coord = $("#mapCoords");
    if (coord) coord.textContent = "—";
    updateParcelDetail(-1);
    syncMapControls();
    updateMapLayerHint();
    drawMap();
  }

  function mapPolys() { return ((state.result || {}).preview) || []; }
  function isGeographicEpsg(epsg) { return epsg === 4490 || epsg === 4326; }
  function currentVectorEpsg() {
    var v = (state.result && state.result.vector) || {};
    return v.epsg != null ? v.epsg : null;
  }
  function parcelIsVisible(p, idx) {
    var m = state.map;
    var st = p.status || "ok";
    if (m.mode === "selected" && idx !== m.sel) return false;
    if (m.mode === "issues" && st === "ok") return false;
    if (m.layers && m.layers[st] === false) return false;
    return true;
  }
  function layerInputId(status) {
    return status === "ok" ? "#lyrOk" : (status === "warn" ? "#lyrWarn" : "#lyrFail");
  }
  function syncMapControls() {
    var m = state.map;
    var has = mapPolys().length > 0;
    ["ok", "warn", "fail"].forEach(function (st) {
      var el = $(layerInputId(st));
      if (el) { el.checked = m.layers[st] !== false; el.disabled = !has; }
    });
    var mode = $("#mapMode");
    if (mode) { mode.value = m.mode || "all"; mode.disabled = !has; }
  }
  function updateMapLayerHint() {
    var hint = $("#mapLayerHint");
    if (!hint) return;
    var polys = mapPolys();
    if (!polys.length) { hint.textContent = ""; return; }
    var visible = 0;
    polys.forEach(function (p, idx) { if (parcelIsVisible(p, idx)) visible++; });
    hint.textContent = "显示 " + visible + " / " + polys.length;
  }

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
    var cLon = (minx + maxx) / 2, cLat = (miny + maxy) / 2;
    var epsg = currentVectorEpsg();
    var geo = isGeographicEpsg(epsg);
    var xF = geo ? Math.cos(cLat * Math.PI / 180) : 1;
    var base = Math.min((W - 2 * pad) / (dx * xF), (H - 2 * pad) / dy);
    var scale = base * m.k;
    var tx = W / 2 + m.x, ty = H / 2 + m.y;
    function txPt(x, y) { return [tx + (x - cLon) * xF * scale, ty - (y - cLat) * scale]; }
    m._proj = { W: W, H: H, tx: tx, ty: ty, scale: scale, cLon: cLon, cLat: cLat,
                xF: xF, geo: geo, epsg: epsg };

    // 地块
    polys.forEach(function (p, idx) {
      if (!parcelIsVisible(p, idx)) return;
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

    // 比例尺：经纬度数据按图中纬度换算，投影数据直接按米换算
    var pxPerMeter = geo ? scale / 111320 : scale;
    var candidates = [20, 50, 100, 200, 500, 1000, 2000, 5000];
    var barPx = 100 * pxPerMeter, barText = "100 m";
    for (var ci = 0; ci < candidates.length; ci++) {
      var px = candidates[ci] * pxPerMeter;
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
    for (var i = polys.length - 1; i >= 0; i--) {
      if (parcelIsVisible(polys[i], i) && pointInPoly(lon, lat, polys[i])) return i;
    }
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
      el.innerHTML = '<div class="hint-line">在问题列表中选择地块，地图会自动定位到对应位置。</div>';
      return;
    }
    var stMap = { ok: ["正常", "pass"], fail: ["不通过", "fail"], warn: ["警告", "warn"] };
    var st = stMap[p.status || "ok"] || stMap.ok;
    var issues = p.issues || [];
    hint.textContent = "编号 " + String((p.i || 0) + 1).padStart(2, "0") +
      (issues.length ? " · 问题 " + issues.length : "");
    var a = p.attrs || {};
    var html = "";
    if (issues.length) {
      issues.forEach(function (it) {
        var code = ISSUE_CODE[it] || "";
        var chk = code ? ((state.result.checks || []).filter(function (c) { return c.code === code; })[0] || {}) : {};
        var cls = chk.status === "warn" ? "warn" : (chk.status === "fail" ? "fail" :
          (p.status === "warn" ? "warn" : "fail"));
        var desc = "";
        if (it === "碎面") {
          desc = "该地块面积 " + (p.area != null ? Number(p.area).toFixed(2) : "—") + " m²，小于 200 m²。";
        } else if (it === "越界") {
          desc = "该地块未完全落在行政区界线内" +
            (p.outside_ratio != null ? "，越界面积占比 " + (Number(p.outside_ratio) * 100).toFixed(1) + "%" : "") + "。";
        } else {
          desc = chk.detail || "该地块参与层内重叠，需进一步核对边界与相邻宗地。";
        }
        var obj = (p.name || "—") + (p.bsm ? "（" + p.bsm + "）" : "");
        html += '<div class="issue-card ' + cls + '">' +
          '<div class="issue-head"><span>' + esc(ISSUE_TITLE[it] || it) + '</span>' +
          (code ? '<span class="issue-code">' + esc(code) + '</span>' : '') + '</div>' +
          '<div class="issue-desc"><b>涉及对象：</b>' + esc(obj) + '。' + esc(desc) + '</div>' +
          '<div class="issue-fix"><b>整改建议：</b>' + esc(ISSUE_ADVICE[it] || "核对地块属性、边界和空间关系后重新检查。") + '</div>' +
          '</div>';
      });
    } else {
      html += '<div class="issue-card ok"><div class="issue-head"><span>未发现空间问题</span></div>' +
        '<div class="issue-desc">该地块未参与层内重叠、越界或碎面。</div></div>';
    }
    html += '<div class="detail-section-title">地块属性</div>';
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
    html += rows2.map(function (rw) {
      if (rw.length === 3) {
        return '<div class="kv"><span class="k">' + rw[0] + '</span><span class="v"><span class="tag ' +
          rw[2] + '">' + esc(rw[1]) + "</span></span></div>";
      }
      return '<div class="kv"><span class="k">' + rw[0] + '</span><span class="v" title="' +
        esc(rw[1]) + '">' + esc(rw[1]) + "</span></div>";
    }).join("");
    el.innerHTML = html;
  }
  function selectParcel(idx) {
    var m = state.map;
    m.sel = idx;
    var trs = $all("#parcelIssueTable tbody tr");
    trs.forEach(function (tr) { tr.classList.remove("sel"); });
    if (idx >= 0) {
      trs.forEach(function (tr) {
        if (tr.getAttribute("data-issue") === String(idx)) tr.classList.add("sel");
      });
    }
    updateParcelDetail(idx);
    drawMap();
    updateMapLayerHint();
  }
  function focusParcel(idx) {
    var polys = mapPolys();
    var p = polys[idx];
    if (!p) return;
    var m = state.map;
    if (m.layers[p.status || "ok"] === false) m.layers[p.status || "ok"] = true;
    if (m.mode === "issues" && (p.status || "ok") === "ok") m.mode = "all";
    syncMapControls();
    var wrap = $("#mapCanvas").parentElement;
    var rect = wrap.getBoundingClientRect();
    if (rect.width > 10 && rect.height > 10 && p.outer && p.outer.length) {
      var minx = 1e9, maxx = -1e9, miny = 1e9, maxy = -1e9;
      polys.forEach(function (item) {
        (item.outer || []).forEach(function (pt) {
          if (pt[0] < minx) minx = pt[0]; if (pt[0] > maxx) maxx = pt[0];
          if (pt[1] < miny) miny = pt[1]; if (pt[1] > maxy) maxy = pt[1];
        });
      });
      var cLon = (minx + maxx) / 2, cLat = (miny + maxy) / 2;
      var geo = isGeographicEpsg(currentVectorEpsg());
      var xF = geo ? Math.cos(cLat * Math.PI / 180) : 1;
      var dx = Math.max(maxx - minx, 1e-9), dy = Math.max(maxy - miny, 1e-9);
      var pad = 26;
      var base = Math.min((rect.width - 2 * pad) / (dx * xF), (rect.height - 2 * pad) / dy);
      var x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      p.outer.forEach(function (pt) {
        if (pt[0] < x0) x0 = pt[0]; if (pt[0] > x1) x1 = pt[0];
        if (pt[1] < y0) y0 = pt[1]; if (pt[1] > y1) y1 = pt[1];
      });
      var pcx = (x0 + x1) / 2, pcy = (y0 + y1) / 2;
      var wpx = Math.max((x1 - x0) * xF * base, 1e-9), hpx = Math.max((y1 - y0) * base, 1e-9);
      var k = Math.min(rect.width * 0.45 / wpx, rect.height * 0.45 / hpx);
      k = Math.max(1, Math.min(8, k));
      m.k = k;
      m.x = -(pcx - cLon) * xF * base * k;
      m.y = (pcy - cLat) * base * k;
    }
    selectParcel(idx);
  }
  function focusIssueStep(step) {
    var list = state.map.issues || [];
    if (!list.length) return;
    var pos = list.indexOf(state.map.sel);
    var next;
    if (pos < 0) next = step > 0 ? list[0] : list[list.length - 1];
    else next = list[(pos + step + list.length) % list.length];
    focusParcel(next);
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
    var lon = proj.cLon + (mx - proj.tx) / (proj.scale * (proj.xF || 1));
    var lat = proj.cLat - (my - proj.ty) / proj.scale;
    var coord = $("#mapCoords");
    if (coord) {
      if (proj.geo) coord.textContent = "经度 " + lon.toFixed(6) + "　纬度 " + lat.toFixed(6);
      else coord.textContent = "X " + lon.toFixed(2) + "　Y " + lat.toFixed(2);
    }
    var idx = hitPoly(lon, lat);
    if (idx !== m.hover) { m.hover = idx; drawMap(); }
    var tip = $("#mapTip");
    if (idx >= 0) {
      var p = mapPolys()[idx];
      var stMap = { ok: "正常", fail: "不通过", warn: "警告" };
      var issueTxt = (p.issues && p.issues.length) ? p.issues.join("、") : "未发现空间问题";
      tip.innerHTML = '<div class="tip-name">' + String((p.i || 0) + 1).padStart(2, "0") + '　' + esc(p.name || "未命名地块") + "</div>" +
        '<div class="tip-row">状态：' + (stMap[p.status || "ok"] || "正常") + "</div>" +
        '<div class="tip-row">标识码：' + esc(p.bsm || "—") + "</div>" +
        '<div class="tip-row">面积：' + (p.area != null ? Number(p.area).toFixed(2) : "—") + " m²</div>" +
        '<div class="tip-row">问题：' + esc(issueTxt) + "</div>";
      tip.style.display = "block";
      var tw = tip.offsetWidth, th = tip.offsetHeight;
      var left = mx + 14, top = my + 14;
      if (left + tw + 8 > rect.width) left = mx - tw - 10;
      if (top + th + 8 > rect.height) top = my - th - 10;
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
  function categoryStats(checks) {
    var order = [], map = {};
    (checks || []).forEach(function (c) {
      var key = c.cat || "其他";
      if (!map[key]) {
        map[key] = { cat: key, total: 0, pass: 0, warn: 0, fail: 0, skip: 0 };
        order.push(key);
      }
      map[key].total++;
      if (map[key][c.status] !== undefined) map[key][c.status]++;
    });
    return order.map(function (k) { return map[k]; });
  }
  function shortCategory(cat) {
    return {
      "数据完整性检查": "数据完整性",
      "空间数据基本检查": "空间基础",
      "空间属性数据标准性检查": "属性标准性",
      "表格数据检查": "表格数据",
      "图属一致性检查": "图属一致"
    }[cat] || (cat || "").replace("检查", "");
  }
  function renderReportAnalysis(r) {
    var bars = $("#reportBars"), rank = $("#reportRank");
    if (!bars || !rank) return;
    var checks = r.checks || [];
    if (!checks.length) {
      bars.innerHTML = '<div class="ph" style="margin:auto">载入数据后显示分类通过率</div>';
      rank.innerHTML = '<div class="rank-empty">载入数据后显示问题分布</div>';
      return;
    }
    var stats = categoryStats(checks);
    bars.innerHTML = stats.map(function (x) {
      var pct = x.total ? x.pass / x.total * 100 : 0;
      var color = x.fail ? "#D06D66" : ((x.warn || x.skip) ? "#D2A84A" : "#4BAE76");
      return '<div class="bar-row"><span class="bar-label">' + esc(shortCategory(x.cat)) + '</span>' +
        '<div class="bar-track"><div class="bar-fill" style="width:' + pct.toFixed(1) +
        '%;background:' + color + '"></div></div>' +
        '<span class="bar-val">' + x.pass + "/" + x.total + "</span></div>";
    }).join("");
    var probs = stats.filter(function (x) { return (x.fail + x.warn) > 0; })
      .sort(function (a, b) { return (b.fail + b.warn) - (a.fail + a.warn); });
    if (!probs.length) {
      rank.innerHTML = '<div class="rank-empty">未发现不通过或警告项</div>';
      return;
    }
    var max = Math.max.apply(null, probs.map(function (x) { return x.fail + x.warn; })) || 1;
    rank.innerHTML = probs.map(function (x) {
      var n = x.fail + x.warn;
      var color = x.fail ? "#D06D66" : "#D2A84A";
      return '<div class="rank-row"><span class="rank-label">' + esc(shortCategory(x.cat)) + '</span>' +
        '<span class="rank-bar"><i style="width:' + (n / max * 100).toFixed(1) +
        '%;background:' + color + '"></i></span>' +
        '<span class="rank-num">' + n + "</span></div>";
    }).join("");
  }
  function updateReportMeta(r) {
    var has = !!(r && r.checks && r.checks.length);
    var v = (r && r.vector) || {};
    var set = function (id, val) { var el = $(id); if (el) el.textContent = val; };
    set("#reportFeatures", has && v.features != null ? v.features : "—");
    set("#reportFiles", has && r.files ? r.files.length : "—");
    set("#reportTime", state.loadedAt || "—");
  }
  function adviceForCheck(code) {
    var c = String(code || "");
    if (c.indexOf("11") === 0 || c.indexOf("12") === 0 || c.indexOf("51") === 0) {
      return "核对报送目录结构和材料完整性，确保数据表、矢量数据和其他说明文件齐全、命名规范且格式正确。";
    }
    if (c === "2101") return "将矢量数据统一转换为 2000 国家大地坐标系（EPSG:4490）。";
    if (c === "2102") return "明确高程基准并补充相应说明；如不带高程值请在说明文件中注明。";
    if (c === "2201") return "补充或更新行政区界线图层，核对界线坐标系与地块边界，修正越界地块后重新检查。";
    if (c.indexOf("31") === 0) return "核对图层名称、几何类型和必选图层设置。";
    if (c.indexOf("32") === 0) return "按技术要求表 4 核对字段名称、字段类型、长度、小数位和字段顺序。";
    if (c === "3301") return "按属性值代码表核对字段取值，修正不符合代码表的记录。";
    if (c === "3401") return "核对地块面积等数值字段，修正超出值域或取值为 0 的记录。";
    if (c === "3501") return "处理标识码和地块代码重复的记录，确保编号唯一。";
    if (c === "3601") return "补全必填字段的空值，并确认空单元格对应的地块。";
    if (c === "3701") return "核对行政区代码与行政区名称，统一两者对应关系。";
    if (c.indexOf("38") === 0) return "核对数据表与矢量图层之间的记录数、标识码集合和面积一致性。";
    if (c === "4101") return "核对地块边界和相邻宗地范围，消除层内重叠。";
    if (c === "4102") return "检查地块之间的空隙，补齐漏划范围或调整边界，消除层内缝隙。";
    if (c === "4201") return "检查面积小于 200 平方米的碎面，按实际权属合并或删除。";
    if (c.indexOf("52") === 0) return "核对数据表表头、字段类型、长度和小数位设置。";
    if (c === "5301") return "按代码表核对数据表代码字段取值。";
    if (c === "5501") return "处理数据表中的重复标识码。";
    if (c === "5601") return "补全数据表必填字段。";
    return "按技术要求和检查说明修正相关问题后重新报送。";
  }
  function formalStatus(status) {
    return '<span class="fr-status-' + status + '">' + esc(STATUS_TEXT[status] || status) + "</span>";
  }
  function buildFormalReportHtml(r) {
    var s = r.summary || {};
    var checks = r.checks || [];
    var v = r.vector || {};
    var t = r.table || {};
    var b = r.boundary;
    var name = taskTitle(r);
    var checkTime = state.loadedAt || nowDate();
    var stats = categoryStats(checks);
    var issues = checks.filter(function (c) { return c.status === "fail" || c.status === "warn"; });
    var html = "";

    html += '<div class="fr-cover">' +
      '<div class="fr-cover-kicker">建设用地土壤环境质量数据质量评估</div>' +
      '<div class="fr-cover-title">数据质量评估报告</div>' +
      '<div class="fr-cover-rule"></div>' +
      '<div class="fr-cover-org">' + esc(name) + '</div>' +
      '<div class="fr-cover-meta">评估结论：' + esc(s.verdict || "未检查") +
      '<br>质量得分：' + (Number(s.score) || 0).toFixed(1) + ' 分' +
      '<br>报告日期：' + esc(checkTime) +
      '<br>依据：《建设用地土壤环境质量数据叠加至国土空间规划“一张图”技术要求（试行）》</div></div>';

    html += '<div class="fr-title">目录</div><div class="fr-toc">' +
      '<p>一、评估概况</p><p>二、检查结果</p><p>三、问题明细</p>' +
      '<p>四、整改建议</p><p>五、附件与说明</p></div><div class="fr-page-break"></div>';

    html += '<div class="fr-title">一、评估概况</div>';
    html += '<div class="fr-summary-grid">' +
      '<div class="fr-summary-box"><div class="k">通过</div><div class="v">' + (s.pass || 0) + '</div></div>' +
      '<div class="fr-summary-box"><div class="k">警告</div><div class="v">' + (s.warn || 0) + '</div></div>' +
      '<div class="fr-summary-box"><div class="k">不通过</div><div class="v">' + (s.fail || 0) + '</div></div>' +
      '<div class="fr-summary-box"><div class="k">未执行</div><div class="v">' + (s.skip || 0) + '</div></div>' +
      '</div>';
    html += '<table class="fr-table"><tbody>' +
      '<tr><th style="width:22%">任务名称</th><td>' + esc(name) + '</td></tr>' +
      '<tr><th>检查时间</th><td>' + esc(checkTime) + '</td></tr>' +
      '<tr><th>报送目录</th><td>' + esc(r.root || "—") + '</td></tr>' +
      '<tr><th>数据文件</th><td>' + ((r.files || []).length + " 个文件") + '</td></tr>' +
      '<tr><th>空间要素</th><td>' + (v.features != null ? v.features + " 个" : "—") + '</td></tr>' +
      '<tr><th>数据表记录</th><td>' + (t.n != null ? t.n + " 条" : "—") + '</td></tr>' +
      '<tr><th>坐标系</th><td>' + esc(v.crs || "—") + '</td></tr>' +
      '<tr><th>行政区界线</th><td>' + (b && !b.error ? esc((b.layer || "面图层") + "，EPSG:" + (b.epsg || "未定义")) : (b && b.error ? esc(b.error) : "未提供")) + '</td></tr>' +
      '<tr><th>评估结论</th><td>' + esc(s.verdict || "未检查") + '</td></tr>' +
      '<tr><th>质量得分</th><td>' + (Number(s.score) || 0).toFixed(1) + ' 分</td></tr>' +
      '</tbody></table>';

    html += '<div class="fr-subtitle">分类统计</div><table class="fr-table"><thead><tr>' +
      '<th>检查分类</th><th>检查项</th><th>通过</th><th>警告</th><th>不通过</th><th>未执行</th><th>通过率</th></tr></thead><tbody>' +
      stats.map(function (x) {
        var rate = x.total ? (x.pass / x.total * 100).toFixed(1) + "%" : "—";
        return '<tr><td>' + esc(x.cat) + '</td><td class="fr-center">' + x.total +
          '</td><td class="fr-center">' + x.pass + '</td><td class="fr-center">' + x.warn +
          '</td><td class="fr-center">' + x.fail + '</td><td class="fr-center">' + x.skip +
          '</td><td class="fr-center">' + rate + '</td></tr>';
      }).join("") + '</tbody></table>';

    html += '<div class="fr-page-break"></div><div class="fr-title">二、检查结果</div>' +
      '<table class="fr-table"><thead><tr><th style="width:8%">编码</th><th style="width:19%">分类</th><th>检查内容</th><th style="width:10%">结果</th><th style="width:34%">说明</th></tr></thead><tbody>' +
      checks.map(function (c) {
        return '<tr><td>' + esc(c.code) + '</td><td>' + esc(c.cat || "") + '</td><td>' + esc(c.content || "") +
          '</td><td class="fr-center">' + formalStatus(c.status) + '</td><td>' + esc(c.detail || "") + '</td></tr>';
      }).join("") + '</tbody></table>';

    html += '<div class="fr-page-break"></div><div class="fr-title">三、问题明细</div>';
    if (!issues.length) {
      html += '<p class="fr-empty">本次检查未发现不通过或警告项。</p>';
    } else {
      issues.forEach(function (c) {
        html += '<div class="fr-issue' + (c.status === "warn" ? " warn" : "") + '">' +
          '<div class="fr-issue-title">' + esc(c.code + "　" + c.item) + '　' + formalStatus(c.status) + '</div>' +
          '<div class="fr-issue-detail">' + esc(c.detail || "") + '</div>';
        var rows = c.rows || [];
        if (rows.length) {
          html += '<table class="fr-table"><thead><tr><th style="width:24%">项目</th><th>说明</th></tr></thead><tbody>' +
            rows.map(function (row) {
              return '<tr><td>' + esc(row["项目"] || row["指标"] || "") + '</td><td>' + esc(row["说明"] || "") + '</td></tr>';
            }).join("") + '</tbody></table>';
        }
        html += '</div>';
      });
    }

    html += '<div class="fr-title">四、整改建议</div>';
    if (!issues.length) {
      html += '<p class="fr-empty">本次检查未发现需要整改的问题。</p>';
    } else {
      html += '<table class="fr-table"><thead><tr><th style="width:10%">编码</th><th style="width:26%">检查项目</th><th>整改建议</th></tr></thead><tbody>' +
        issues.map(function (c) {
          return '<tr><td>' + esc(c.code) + '</td><td>' + esc(c.item) + '</td><td>' + esc(adviceForCheck(c.code)) + '</td></tr>';
        }).join("") + '</tbody></table>';
    }

    html += '<div class="fr-title">五、附件与说明</div>' +
      '<p class="fr-muted">1. 评估记录与问题清单可通过系统导出为 Excel。</p>' +
      '<p class="fr-muted">2. 问题地块空间定位数据可导出为 GeoJSON。</p>' +
      '<p class="fr-muted">3. 本报告由系统根据本次报送数据的检查结果自动生成。</p>';
    return html;
  }
  function openFormalReport() {
    if (!state.result || !state.result.checks || !state.result.checks.length) {
      setStatus("请先完成一次质检");
      return;
    }
    $("#formalReport").innerHTML = buildFormalReportHtml(state.result);
    $("#formalReport").scrollTop = 0;
    $("#reportModal").classList.remove("hide");
  }
  function closeFormalReport() {
    $("#reportModal").classList.add("hide");
  }
  function printFormalReport() {
    if ($("#reportModal").classList.contains("hide")) return;
    document.body.classList.add("printing-report");
    window.print();
    setTimeout(function () { document.body.classList.remove("printing-report"); }, 300);
  }
  function closeRing(ring) {
    var out = (ring || []).slice();
    if (out.length && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) {
      out.push(out[0].slice());
    }
    return out;
  }
  function exportProblemGeojson() {
    if (!state.result || !state.result.checks || !state.result.checks.length) {
      setStatus("请先完成一次质检");
      return;
    }
    var preview = state.result.preview || [];
    var groups = {}, info = {}, order = [];
    preview.forEach(function (p) {
      if ((p.status || "ok") === "ok") return;
      var key = p.i;
      if (!groups[key]) { groups[key] = []; info[key] = p; order.push(key); }
      groups[key].push(p);
    });
    if (!order.length) { setStatus("未发现需要空间定位的问题地块"); return; }
    var epsg = (state.result.vector || {}).epsg;
    var features = order.map(function (key) {
      var parts = groups[key], first = info[key];
      var coords = parts.map(function (p) {
        var rings = [];
        if (p.outer && p.outer.length) rings.push(closeRing(p.outer));
        (p.holes || []).forEach(function (h) { if (h && h.length) rings.push(closeRing(h)); });
        return rings;
      }).filter(function (rings) { return rings.length; });
      if (!coords.length) return null;
      var geometry = coords.length > 1
        ? { type: "MultiPolygon", coordinates: coords }
        : { type: "Polygon", coordinates: coords[0] };
      var codes = (first.issues || []).map(function (it) { return ISSUE_CODE[it] || ""; })
        .filter(Boolean);
      return {
        type: "Feature",
        properties: {
          name: first.name || "", bsm: first.bsm || "", dkdm: first.dkdm || "",
          xzqmc: (first.attrs || {}).xzqmc || "", status: first.status || "",
          issues: (first.issues || []).join("、"), check_codes: codes.join(","),
          area_m2: first.area != null ? Number(first.area) : null
        },
        geometry: geometry
      };
    }).filter(Boolean);
    var fc = { type: "FeatureCollection", name: taskTitle(state.result) + "问题地块", features: features };
    if (epsg != null) fc.crs = { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::" + epsg } };
    var stamp = nowDate().slice(0, 10).replace(/-/g, "");
    var filename = (taskTitle(state.result) || "质检任务").replace(/[\\/:*?"<>|]/g, "_") +
      "_问题地块_" + stamp + ".geojson";
    downloadBlob(new Blob([JSON.stringify(fc, null, 2)], { type: "application/geo+json" }), filename);
    setStatus("已导出问题地块 GeoJSON（" + features.length + " 个）");
  }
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
    renderReportAnalysis(r);
    updateReportMeta(r);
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
        $("#loginVer").textContent = m.app.version;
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
      state.loadedAt = nowDate();
      state.sourceKind = "上传压缩包";
      renderAll();
      recordHistory(r, state.sourceKind);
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
      if (!state.loadedAt) state.loadedAt = nowDate();
      if (!state.sourceKind) state.sourceKind = "本机数据";
      renderAll();
      recordHistory(r, state.sourceKind);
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
          if (n === "08") { clearResult(false); }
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
    state.history = loadHistory();
    renderHistory();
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
    $("#btnNewTask").addEventListener("click", function () { $("#zipInput").click(); });
    $("#btnResumeTask").addEventListener("click", function () { resumeLastHistory(false); });
    $("#btnHistoryReport").addEventListener("click", function () { resumeLastHistory(true); });
    $("#btnSpec").addEventListener("click", downloadSpec);
    $("#btnXlsx").addEventListener("click", function () { download("xlsx"); });
    $("#btnTxt").addEventListener("click", function () { download("txt"); });
    $("#btnCopy").addEventListener("click", copySummary);
    $("#btnFormal").addEventListener("click", openFormalReport);
    $("#btnGeojson").addEventListener("click", exportProblemGeojson);
    $("#btnPrintReport").addEventListener("click", printFormalReport);
    $("#btnCloseReport").addEventListener("click", closeFormalReport);
    $("#reportModal").addEventListener("click", function (e) {
      if (e.target === this) closeFormalReport();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeFormalReport();
    });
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
      var coord = $("#mapCoords"); if (coord) coord.textContent = "—";
      this.style.cursor = "default";
    });
    $all("#mapLayerToggles input").forEach(function (cb) {
      cb.addEventListener("change", function () {
        state.map.layers[cb.id.slice(3).toLowerCase()] = cb.checked;
        updateMapLayerHint();
        drawMap();
      });
    });
    var mapMode = $("#mapMode");
    if (mapMode) {
      mapMode.addEventListener("change", function () {
        state.map.mode = mapMode.value;
        updateMapLayerHint();
        drawMap();
      });
    }
    $all(".issue-step").forEach(function (b) {
      b.addEventListener("click", function () {
        focusIssueStep(parseInt(b.getAttribute("data-step"), 10));
      });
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
