# Media Assessment Kit

视频与图片素材的拍摄质量评估工具包，用于 3DGS / COLMAP 重建前的素材筛选与抽帧规划。全部脚本基于 OpenCV + NumPy，无硬编码路径，适用于任意视频或图片目录。

## 目录结构

```
Media_Assessment_Kit/
├── README.md
├── assess_media.py          # 主工具：质量曲线 + 间隔模拟 + 缩略图网格 + 建议抽帧间隔
├── probe_budget.py          # 显存预算与单次可训练帧数测算
├── analyze_db_inliers.py    # COLMAP database.db 匹配内点数分布诊断
└── legacy/                  # 项目过程中实际使用的历史脚本（保留可追溯性）
```

## 依赖与安装

```bash
pip install opencv-python numpy
```

## 评估方法（四个维度）

之前对每段素材的判断不是凭感觉，而是「脚本量化体检 + 缩略图网格目视复核」两步走，四个维度分别对应如下：

| 维度 | 具体做法 | 对应脚本 | 判读目的 |
|---|---|---|---|
| 1. 元数据与显存预算 | 读分辨率、fps、帧数、时长、文件体积；按单帧像素 × 计划抽帧数估算总像素与显存需求 | `probe_budget.py` | 1080×1920 ≈ 207 万像素/张，24 GB 显卡单次 400～450 张为安全区间，提前排除必然 OOM 的方案 |
| 2. 逐段质量曲线 | 每 1s（长视频 2s）跳帧采样，缩至 0.5 倍灰度，算 Laplacian 方差、均值亮度、ORB 关键点数、相邻帧 ORB 好匹配数（汉明距离 <64） | `assess_media.py` | lap 低 = 失焦/糊；亮度波动 = 曝光跳变；ORB 顶格 800 = 纹理充足；定位需剔除的时间段 |
| 3. 抽帧间隔模拟 | 复用已算出的 ORB 描述子，离线模拟不同抽样间隔的匹配中位数 / p10 / 最小值 / 弱匹配率（<15 对） | `assess_media.py` | 弱匹配率接近 0 说明重叠够；匹配数随间隔几乎不掉说明镜头移动太慢、视差不足 |
| 4. 内容覆盖目视 | 生成 40 帧带 `mm:ss` 时间戳的 8 列缩略图拼图 | `assess_media.py` 的 `_grid.jpg` | 检查有无全景骨架、是否有天花板/朝下拍的无效段、反光与走位跳切 |

脚本体检只是前置筛选，最终是否可用仍以 COLMAP 注册率、平均重投影误差与 3DGS 的 PSNR/loss 验证为准。

### 典型判读实例

- **37 分钟长视频**：4s→150、30s→118，匹配数几乎不降 → 重叠充足但贴得太近、缺全局骨架，建议截掉末段 4 分钟。
- **`long.mp4`（9.2 分）**：1s=298、2s=210、5s=154，weak=0% → 视差合适，定每 2 秒抽 256 张。
- **`short.mp4`（4 分）**：lap 71.8～117.5、亮度 121～126、ORB 677～800、weak=0% → 判为三支新视频里最值得先跑的一支。

## 用法

### 1. 素材质量评估（视频文件 / 视频目录 / 图片目录）

```bash
# 评估单个视频
python assess_media.py "D:\素材\DormCapture_Seg01.mp4"

# 批量评估一个目录里的所有视频，指定输出目录与采样步长
python assess_media.py "D:\素材" --out "D:\素材\assessment" --step 2 --intervals 2,4,6,8,10,15,20

# 评估图片目录（intervals 表示间隔张数）
python assess_media.py "D:\素材\高清照片" --intervals 1,2,4,8
```

常用参数：

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--out` | 素材同级 `assessment_output/` | 报告输出目录 |
| `--step` | 视频 >10 分钟取 2s，否则 1s | 采样步长（秒） |
| `--intervals` | `1,2,3,5,8,10,15,20` | 间隔模拟列表；视频为秒，图片为张数 |
| `--grid` | `40` | 缩略图网格帧数 |
| `--max-samples` | `1200` | 最大采样数，长视频加速 |
| `--resize` | `0.5` | 视频特征计算缩放系数（图片固定 480 长边） |
| `--orb` / `--dist` / `--weak` | `800` / `64` / `15` | ORB 特征数、好匹配汉明距离阈值、弱匹配对数阈值 |

输出：每个素材生成 `<名称>.json`（元数据、分段统计、间隔模拟、逐采样行）、`<名称>_grid.jpg`（带时间戳或帧号的缩略图网格），以及汇总表 `summary.csv`。中文路径读写均使用 `imdecode` / `imencode(...).tofile()`，避免 `cv2.imwrite` 静默失败。

### 2. 显存预算测算

```bash
python probe_budget.py --width 1080 --height 1920
python probe_budget.py --source "D:\素材\DormCapture_Seg01.mp4" --vram 24 --frames 200,300,400,450,800,900
```

按实测口径折算：1080×1920（2.07 MP/张）在 RTX 4090 24 GB 上 400～450 张稳定（450 张约 14 GB），800～900 张触发 CUDA OOM；默认 15 B/像素并留 20% 安全余量。

### 3. COLMAP 匹配质量诊断（重建后）

```bash
python analyze_db_inliers.py "D:\重建目录\database.db"
```

输出 `two_view_geometries` 的内点数分布与 ≥8/15/20/30/50/100 内点的配对比例，以及相机内参表。

## 评估指标与判读口径

| 指标 | 计算方式 | 判读 |
|---|---|---|
| Laplacian 方差 `lap` | 灰度图拉普拉斯方差 | 清晰度；低于 50 判为失焦/糊段 |
| 平均亮度 `bright` | 灰度均值 | 曝光稳定性；相对中位数偏差超过 35 判为曝光跳变 |
| ORB 特征数 `orb` | `cv2.ORB_create(800)` 关键点数 | 纹理丰富度；低于 600 判为弱纹理段 |
| 相邻采样匹配 `match_prev` | BFMatcher crossCheck，距离 <64 | 相邻画面重叠情况 |
| 间隔模拟 `gaps` | 离线重算不同间隔的 ORB 匹配中位数、p10、最小值与弱匹配率（<15 对） | 弱匹配率 ≤5% 的最大间隔作为建议抽帧步长 |

`verdict.assessment` 为 `pass` 需同时满足：无失焦段、无曝光跳变段、存在合格抽帧间隔；否则标记 `review`，需结合缩略图网格目视复核内容覆盖、反光与镜头跳切。

间隔模拟还有一个重要用途：如果匹配数随间隔增大几乎不下降（例如 4s→150、30s→118），说明镜头移动过慢、视差不足，虽然重叠够但三角化精度差；反之下降明显说明视差充足。

## 工作流建议

1. `assess_media.py` 筛素材、确定抽帧间隔；看 `_grid.jpg` 排除天花板、朝下拍与反光段
2. `probe_budget.py` 按目标分辨率和显存确定单次训练张数（本项目 24 GB 上限为 400～450 张原图）
3. 均匀抽帧 → 一次全局 COLMAP（PINHOLE）→ `analyze_db_inliers.py` 核验匹配质量
4. 以 COLMAP 注册率、平均重投影误差与 3DGS PSNR/loss 做最终验收

## legacy/ 说明

`legacy/` 保存项目期间实际跑过的历史脚本（`analyze_video.py`、`analyze_long.py`、`analyze_long_fast.py`、`probe_photos.py`、`probe_videos.py`、`probe_long.py`、`check_video.py`、`diag_matches.py`）。这些脚本含当时的素材绝对路径，仅作实验复现留痕；日常使用请以根目录的通用脚本为准。
