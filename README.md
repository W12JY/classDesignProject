# 云游宿舍 · 宿舍三维重建与网页漫游

基于手机视频的室内三维重建项目：视频抽帧 → 全局 COLMAP 稀疏重建（统一坐标系）→ 按 24 GB 显存上限切分同源子集 → 串行 3D Gaussian Splatting（`base` 模式，10000 轮）训练 → 同坐标系合并去重，最终得到可在浏览器实时漫游的整屋模型。

- **重建流程**：视频抽帧 → 全局 COLMAP 稀疏重建（统一坐标系）→ 按显存上限切分同源子集 → 串行 `base` 模式训练 → 同坐标系合并与去重
- **最终模型**：`models/dorm_all.ply`（342,057 个高斯，约 81 MB，原始分辨率）
- **验证环境**：Windows 11 + COLMAP 3.11.1 (CUDA)；Ubuntu + NVIDIA RTX 4090 24 GB + `gs311`（Python 3.11 / PyTorch / CUDA）

---

## 目录结构

```
.
├── README.md
├── DOC/                                  # 技术报告（v1.0 / v2.0 / v3.0 最终版）
├── models/                               # 3DGS 模型（ply）
│   ├── dorm_all.ply                      # 最终整屋模型（342,057 高斯）
│   ├── dorm_a1.ply                       # 第一段视频单独训练（对照）
│   ├── dorm_a2.ply                       # 第二段视频单独训练（对照）
│   └── hd2600_final.ply                  # 高分辨率照片版（164 张 2304×4096）
├── pictures/                             # 报告插图与数据图
├── SLAM_Essentials_/                     # ORB-SLAM3 对照实验：脚本、轨迹与 ply
├── Media_Assessment_Kit/                 # 素材质量评估工具包（清晰度 / 关键点 / 匹配 / 预算）
├── videos/                               # 原始采集视频（不随仓库提交）
└── 项目文件/
    ├── README.md                         # 详细技术文档（复现步骤、故障排查、实验数据）
    ├── 云游宿舍/                         # 网页漫游端（index.html、server.js、css/js/vendor）
    ├── 脚本工具/                         # 抽帧脚本、去畸变脚本
    ├── 环境配置/                         # 环境包（不随仓库提交）
    └── 训练test/                         # 训练数据与过程产物（不随仓库提交）
```

### 模型文件说明

| 文件 | 说明 |
|---|---|
| `models/dorm_all.ply` | 最终整屋模型；两段各 400 张在同一全局坐标系下训练后合并去重，342,057 个高斯 |
| `models/dorm_a1.ply` | 第一段视频单独训练结果，用于对照 |
| `models/dorm_a2.ply` | 第二段视频单独训练结果，用于对照 |
| `models/hd2600_final.ply` | 164 张 2304×4096 高清照片训练结果，用于分辨率对照 |

### COLMAP 稀疏模型（`sparse/0`）

3DGS 训练的必要输入，包含 `cameras.bin`（相机内参）、`images.bin`（每张图像位姿）、`points3D.bin`（稀疏三维点与颜色，用于高斯初始化）。训练器固定读取 `sparse/0`；若 COLMAP 主模型输出到 `sparse/1`，需重命名为 `sparse/0`。

---

## 快速开始

### 在线预览（无需环境）

在 [SuperSplat](https://superspl.at/editor) 中导入 `models/dorm_all.ply`，即可在浏览器交互式查看。

### 本地网页漫游

双击 `项目文件/云游宿舍/启动云游宿舍.bat`，服务启动后访问 <http://127.0.0.1:8899/index.html>，在页面中导入 `models/dorm_all.ply`。运行需要 Python 3 或 Node.js，详细功能见 `项目文件/云游宿舍/使用说明.md`。

---

## 复现流程（摘要）

完整命令、术语说明与故障排查见 [`项目文件/README.md`](项目文件/README.md)。

1. **视频抽帧**：`extract_frames.py -s <VIDEO_DIR> -n 450`，每段均匀抽 450 帧。
2. **全局 COLMAP**：所有图像放入同一个 `images/`，执行单次 `feature_extractor`（`--ImageReader.camera_model PINHOLE --ImageReader.single_camera 1`）→ `exhaustive_matcher` → `mapper` → `model_analyzer`，得到单一 `sparse/0`。
3. **切分同源子集**：从同一份全局模型切出 ≤450 张的子集（本版本 3DGS 训练启动时将全部图像一次性常驻显存；RTX 4090 24 GB 实测 450 张通过，800/900 张 OOM）。
4. **串行训练**：`python -m gaussian_splatting.train -s <子集目录> -d <输出目录> -i 10000 --save_iterations 10000`（默认 `base` 模式；实测 `densify` 会放大初始化误差导致画质下降）。
5. **合并去重**：各子集坐标系一致，直接合并并清理离群高斯。

---

## 实验结果摘要

| 项目 | 结果 |
|---|---|
| 原始素材 | 两段手机竖屏视频（1080×1920，30 fps），各抽 450 帧 |
| 全局 COLMAP | 899/900 注册，171,080 个三维点，平均重投影误差 0.917 px |
| 训练配置 | 同一全局模型切两份各 400 张子集，RTX 4090 24 GB 串行，`base`，10,000 轮 |
| 最终模型 | `dorm_all.ply`，342,057 个高斯，约 81 MB |
| 主要结论 | 统一坐标系显著优于分段硬拼；单次训练规模受显存约束；`base` 优于 `densify`；网页端优化后 PSNR 32.3 dB |

---

## 大文件说明

为满足 GitHub 仓库体积限制，以下大体积文件**未随仓库提交**，请通过网盘获取（百度网盘：https://pan.baidu.com/s/1-bqDFSrfOsGeyHIh5cd3DA?pwd=fkna 提取码：fkna（内含 `环境配置/` 与 `训练test/` 两个目录，约 6.8 GB））：

- `项目文件/环境配置/`：`gs311_env.tar.gz`（3.07 GB）、`slam_backup.tar.gz`（949 MB）、`COLMAP-Windows-CUDA-portable.zip`（141 MB）
- `项目文件/训练test/`：训练数据（900 张图像、`database.db`、`sparse`）、原始视频与半屋模型
- `videos/`：原始采集视频

模型文件（`.ply`，单个均 < 100 MB）、脚本、文档、网页端与评估工具均已随仓库提交。
