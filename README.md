# 建设用地土壤环境质量数据质量评估系统

按《建设用地土壤环境质量数据叠加至国土空间规划“一张图”技术要求（试行）》（湖南省生态环境厅办公室 2025-03-25 附件 1）实现的报送前自检工具。系统在浏览器中运行，可上传报送目录、执行 35 项检查，并导出评估记录与评估报告。

## 功能

- 四个页签：数据接入 / 结构校验 / 空间校验 / 评估报告
- 35 项检查：表 5 的 32 项，加 3 项图属一致性扩展（3801 记录数一致、3802 标识码集合一致、3803 面积偏差）
- 判定四态：通过 / 不通过 / 警告 / 未执行；质量得分 =（通过 + 0.5 × 警告）/ 总项数 × 100
- 读取 File Geodatabase（优先，OpenFileGDB）、Shapefile、GeoJSON；数据表读 `.xls` / `.xlsx`
- 空间检查：坐标系（CGCS2000）、层内重叠、层内缝隙、小于 200 m² 碎面（4101 / 4102 / 4201），并绘制地块示意图
- 导出 Excel 评估记录（评估记录 / 问题清单 / 数据概览三个工作表）与 TXT 评估报告
- 上传 `.zip`（报送目录打包），服务端临时解压、检查、定时清理
- 服务器部署时只显示上传入口；本地运行时可选择本机目录，并显示载入测试数据的按钮

## 本地运行

```bash
pip install -r requirements.txt
python main.py                      # 启动服务并自动打开浏览器
python main.py --port 8791          # 指定端口
python main.py --no-browser         # 只启服务
```

默认监听 `127.0.0.1`，只有本机能访问。登录页已预填初始账号 `admin` 和初始密码 `soil2025`，直接点击“登录”即可。

## 部署到 Render

仓库自带 `render.yaml`，可在 Render 中通过 Blueprint 创建，也可手动新建 Web Service：

| 配置项 | 值 |
|---|---|
| Runtime | Python 3.12 |
| Build Command | `pip install -r requirements.txt` |
| Start Command | `python main.py --host 0.0.0.0 --no-browser --quiet` |
| Plan | Free |
| 环境变量 | `SOILQC_PUBLIC=1` |

其他环境变量：`SOILQC_MAX_UPLOAD_MB`（默认 150）、`SOILQC_JOB_TTL_HOURS`（默认 6）、`SOILQC_HOST`、`PORT`。

Render 实例闲置约 15 分钟后休眠，之后第一次访问需要等待约一分钟冷启动；上传文件存放在实例临时磁盘，定时清理，实例重启后不保留。

## 目录结构

```
main.py              入口：解析参数、启动服务
soilqc/
  spec.py            规范常量：16 个字段、5 张代码表、35 项检查
  geo_io.py          GDAL/pyogrio 读取矢量，Shapely 做面积与拓扑
  table_io.py        xls/xlsx 读写
  engine.py          检查引擎
  report.py          Excel/TXT 报告
  server.py          HTTP 服务与接口
web/
  index.html / app.css / app.js   浏览器界面
data/
  样例/合规范例、样例/问题范例     测试数据
  行政区代码表.csv                 湖南省 14 个市州 + 长沙市 9 个区县
```

## 说明

- 上传数据会经过部署平台的服务器（Render 位于美国）。公网部署时请使用脱敏数据；正式数据请部署在单位内网或专网。
- 登录为页面内校验（`admin` / `soil2025`），不构成权限控制。
- 2201 行政区范围需要另附行政区界线图层才能自动判定，未提供时标“未执行”。

依据文件：《关于规范建设用地土壤环境质量数据相关工作的通知》（2025-03-25）及附件 1《建设用地土壤环境质量数据叠加至国土空间规划“一张图”技术要求（试行）》。
