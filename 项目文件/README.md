# 宿舍三维重建（COLMAP + 3D Gaussian Splatting）

基于手机视频的室内三维重建项目。本仓库包含 3D Gaussian Splatting（3DGS）成品模型、网页可视化组件、可复现的处理脚本，以及 COLMAP / 3DGS / ORB-SLAM3 运行环境包。

- **重建流程**：视频抽帧 → 全局 COLMAP 稀疏重建（统一坐标系）→ 按显存上限切分同源子集 → 串行 `base` 模式训练 → 同坐标系合并与去重
- **最终产物**：`训练/b1完整拼接版/dorm_all.ply`（342057 个高斯，80.9 MB，原始分辨率）
- **验证环境**：Windows 11 + COLMAP 3.11.1 (CUDA)；Ubuntu + NVIDIA RTX 4090 24 GB + `gs311` (Python 3.11 / PyTorch / CUDA)

---

## 目录结构

```
项目文件/
├── README.md
├── 云游宿舍/                                  # 网页可视化
│   ├── index.html, server.js, 启动云游宿舍.bat
│   ├── 使用说明.md, 技术知识点总结.md, 新增功能设计说明.md
│   └── css/, js/, vendor/
├── 环境配置/
│   ├── COLMAP-Windows-CUDA-portable.zip       # Windows 免安装 COLMAP 3.11.1 (CUDA)
│   ├── gs311_env.tar.gz                       # Linux 3DGS 训练 conda 环境 (2.9 GB)
│   └── slam_backup.tar.gz                     # Linux ORB-SLAM3 对照实验环境 (905 MB)
├── 脚本工具/
│   ├── 分帧处理脚本/extract_frames.py         # 视频均匀抽帧
│   └── 去畸变脚本/undistort_colmap.py         # OPENCV 相机模型去畸变
└── 训练/
    ├── a1半屋/    dorm_1.mp4, dorm_1/images/ (450 张), dorm_1.ply
    ├── a2半屋/    dorm_2.mp4, dorm_2/images/ (450 张), dorm_2.ply
    └── b1完整拼接版/
        ├── dorm_1.mp4, dorm_2.mp4
        ├── dorm_all.ply                       # 最终完整模型
        └── dorm_all/
            ├── images/                        # 900 张照片（两段各 450）
            ├── database.db                    # COLMAP 特征与匹配数据库 (641 MB)
            ├── mapper.log
            ├── sparse/0/                      # COLMAP 稀疏模型（训练输入）
            └── sparse_txt/0/                  # 同上，TXT 格式备份
```

### 模型文件说明

| 文件 | 说明 |
|---|---|
| `训练/b1完整拼接版/dorm_all.ply` | 最终完整模型；两段各 400 张在同一坐标系下训练后合并，去重后 342057 个高斯 |
| `训练/a1半屋/dorm_1.ply` | 第一段视频单独训练结果，用于对照 |
| `训练/a2半屋/dorm_2.ply` | 第二段视频单独训练结果，用于对照 |

### `sparse/0/` 内容

COLMAP 稀疏重建输出，为 3DGS 训练的必要输入（仅提供图像无法训练）。包含：

- `cameras.bin`：相机内参（焦距、主点、相机模型）
- `images.bin`：每张图像的位姿（旋转矩阵与平移向量）
- `points3D.bin`：稀疏三维点的坐标与颜色，用于高斯初始化

训练器固定读取 `sparse/0`；若 COLMAP 主模型输出至 `sparse/1`，需将其移动或重命名为 `sparse/0`。

---

## 模型预览

### SuperSplat

在 [SuperSplat](https://superspl.at/editor) 中导入 `训练/b1完整拼接版/dorm_all.ply`，即可在浏览器中进行交互式查看，无需配置运行环境。

### 本地网页浏览

双击 `云游宿舍/启动云游宿舍.bat`，服务启动后访问 <http://127.0.0.1:8899/index.html>，在页面中导入 `dorm_all.ply`。运行需要 Python 3 或 Node.js，服务进程需保持运行。详细功能见 `云游宿舍/使用说明.md`。

---

## 环境配置

### Windows：COLMAP

解压 `环境配置/COLMAP-Windows-CUDA-portable.zip` 至任意目录（下称 `<COLMAP_DIR>`）。图形界面与命令行均通过 `<COLMAP_DIR>/COLMAP.bat` 调用，无需安装或配置环境变量。

- CPU 模式：兼容 64 位 Windows 10/11
- GPU 模式：需 NVIDIA 显卡及支持 CUDA 12 的驱动；压缩包已内置 CUDA 运行库，无需单独安装 Toolkit

### Linux：3DGS 训练环境

前提：服务器已安装 miniconda（`/usr/local/miniconda3`）并具备 NVIDIA GPU 与对应驱动。

```powershell
# 本地 PowerShell 上传环境包，<SERVER_USER>@<SERVER_HOST> 替换为实际服务器地址
scp -P 26064 "环境配置/gs311_env.tar.gz" <SERVER_USER>@<SERVER_HOST>:/root/
```

```bash
# 服务器 SSH
mkdir -p /usr/local/miniconda3/envs
cd /usr/local/miniconda3/envs && tar -xzf /root/gs311_env.tar.gz
conda activate gs311
python -c "import torch; print(torch.__version__, torch.cuda.is_available())"
```

输出 PyTorch 版本且 `torch.cuda.is_available()` 为 `True` 即配置成功。`slam_backup.tar.gz` 仅用于 ORB-SLAM3 对照实验，3DGS 训练不依赖该环境。

---

## 复现流程

下述命令中的占位符含义：`<PYTHON_EXE>` 为已安装 `opencv-python`、`numpy`、`Pillow` 的 Python 解释器路径；`<COLMAP_DIR>` 为 COLMAP 解压目录；`<DATA_DIR>` 为数据目录；`<SERVER_USER>@<SERVER_HOST>` 为训练服务器地址。

### 1. 视频抽帧

```powershell
& "<PYTHON_EXE>" "脚本工具/分帧处理脚本/extract_frames.py" -s "<VIDEO_DIR>" -n 450
```

脚本递归扫描 `-s` 指定目录下的 `mp4` / `mov` / `avi` / `mkv` / `m4v` 文件，按 `-n` 均匀抽帧。输出为全局 `images/`（文件名带 `v1_`、`v2_` 前缀以避免跨视频重名）以及各视频对应的子目录。本项目原始参数为每段 450 帧、共 900 帧。

### 2. 全局 COLMAP 重建（统一坐标系）

**必须将所有图像置于同一个 `images/` 目录，执行单次重建得到单一模型。** 各段独立重建后再拼接会导致坐标系不一致，产生错位与重影。

```powershell
$E = "<COLMAP_DIR>\COLMAP.bat"
$D = "<DATA_DIR>"
New-Item -ItemType Directory -Force "$D\sparse" | Out-Null
& $E feature_extractor --database_path "$D\database.db" --image_path "$D\images" --ImageReader.camera_model PINHOLE --ImageReader.single_camera 1 --SiftExtraction.use_gpu 1
& $E exhaustive_matcher --database_path "$D\database.db" --SiftMatching.use_gpu 1
& $E mapper --database_path "$D\database.db" --image_path "$D\images" --output_path "$D\sparse"
& $E model_analyzer --path "$D\sparse\0"
```

`feature_extractor` 中 `--ImageReader.camera_model PINHOLE` 为必选项，可直接生成 PINHOLE 无畸变相机模型，与 3DGS 训练器兼容，并省去后续去畸变步骤。

验收指标：注册图像数接近图像总数、仅生成单一 `sparse/0` 模型、平均重投影误差约 1 px。本项目 900 张图像的实测结果为 899/900 注册、171080 个三维点、0.917 px。

### 3. 切分同源子集（显存约束）

该版本 `gaussian_splatting` 在训练启动时将单次训练涉及的全部图像一次性以 `float32` 常驻显存，故单次训练的图像数量与分辨率直接决定显存占用。RTX 4090 24 GB 实测上限如下：

| 单次训练规模 | 24 GB 显存实测结果 |
|---|---|
| 400 张 × 1080×1920 | 通过 |
| 450 张 × 1080×1920 | 通过（约 14 GB） |
| 800 张 / 900 张 × 1080×1920 | CUDA out of memory |

因此需从**同一份全局 COLMAP 模型**切出多份不超过 450 张的子集：每份仅保留对应图像，但共享全局相机位姿与初始化点云。各子集坐标系天然一致，合并时无需计算旋转与平移变换。`dorm_all.ply` 即由两份各 400 张的子集训练后合并得到。

### 4. 串行训练

```powershell
# 上传子集目录（无需预先在服务器创建目标目录）
scp -P 26064 -r "<SUBSET_1_DIR>" <SERVER_USER>@<SERVER_HOST>:/root/
scp -P 26064 -r "<SUBSET_2_DIR>" <SERVER_USER>@<SERVER_HOST>:/root/
```

```bash
# 服务器：多份任务串行执行，不可并行（显存争用）
source /usr/local/miniconda3/etc/profile.d/conda.sh && conda activate gs311
nohup bash -c 'python -m gaussian_splatting.train -s /root/<subset1> -d /root/<out1> -i 10000 --save_iterations 10000 > /root/train1.log 2>&1; python -m gaussian_splatting.train -s /root/<subset2> -d /root/<out2> -i 10000 --save_iterations 10000 > /root/train2.log 2>&1' > /dev/null 2>&1 &
tail -n 15 /root/train1.log
```

日志出现 `iter ... Loss ... PSNR ...` 表示训练正常进行。训练固定使用默认 `base` 模式（不传 `--mode`）：本项目实测 `densify` 自适应加密会放大稀疏初始化误差，产生漂浮高斯，导致画质下降（`base` PSNR 24.4 vs `densify` PSNR 22.8），故不启用。

训练完成后拉取模型：

```powershell
scp -P 26064 <SERVER_USER>@<SERVER_HOST>:/root/out1/point_cloud/iteration_10000/point_cloud.ply "<LOCAL_OUTPUT>.ply"
```

### 5. 合并与去重

各子集源自同一全局位姿，可直接在同一坐标系下合并，无需刚体变换配准。建议清理距场景中心 20 m 以外的离群高斯，并在重叠区域保留质量较高的一份以完成去重。

### 6. 可选：相机去畸变

仅当 `cameras.bin` 中的相机模型为 `OPENCV`（含 `k1`/`k2` 畸变系数，通常因外部 COLMAP 未指定 `PINHOLE` 参数导致）时，在 **COLMAP 重建之后、3DGS 训练之前**执行：

```powershell
& "<PYTHON_EXE>" "脚本工具/去畸变脚本/undistort_colmap.py" --src "<RAW_COLMAP_DIR>" --out "<UNDISTORTED_DIR>"
```

脚本顶部 `DEFAULT_COLMAP` 常量指向本机路径，在其他机器上需通过 `--colmap` 参数指定解压后的 `COLMAP.bat`。脚本会重采样图像并生成 PINHOLE 内参，后续训练 `-s` 需指向输出目录 `_ud`。**本仓库所有数据已为 PINHOLE 模型，无需执行该步骤。**

---

## 故障排查

| 现象 / 报错 | 原因 | 处理方式 |
|---|---|---|
| `mapper` 立即退出，`model_analyzer` 报文件不存在 | 未预先创建 `sparse` 目录 | 执行 `New-Item -ItemType Directory -Force "$D\sparse"` |
| `Colmap camera model not handled` | 相机为带畸变的 `OPENCV` 模型 | 在 `feature_extractor` 中指定 `PINHOLE`，或运行去畸变脚本 |
| `CUDA out of memory` | 单次训练图像数量或分辨率过高 | 切分为 ≤450 张子集，或降低分辨率并按比例缩放相机内参 |
| PowerShell 报 `Invalid variable reference with scope` | 使用了 `$Host` 作为变量名 | `$Host` 为 PowerShell 只读内置变量，直接使用服务器地址字符串 |
| `mapper` 输出大量红色文本 | PowerShell 将 stderr 渲染为红色，非异常 | 检查是否持续输出 `Registering image #...` 进度 |
| 重建结果出现重复门 / 家具叠加 | 分段独立重建后强行拼接 | 执行单次全局 COLMAP 重建，再切分同源子集训练 |
| 门框、窗帘等低纹理区域模糊 | 近距离多角度视差覆盖不足 | 绕拍目标区域（正面及左右斜 30°–45°），以门框与墙面作为共同参照，并入同一次全局 COLMAP 重建 |

---

## 实验结果

| 项目 | 参数 / 结果 |
|---|---|
| 原始素材 | 两段手机竖屏视频（1080×1920，30 fps），各抽 450 帧 |
| 全局 COLMAP | 899/900 注册，单一 `sparse/0`，171080 个三维点，重投影误差 0.917 px |
| 训练配置 | 同一全局模型切分两份各 400 张子集，RTX 4090 24 GB 串行，`base` 模式，10000 iterations |
| 最终模型 | `dorm_all.ply`，342057 个高斯，80.9 MB，原始分辨率，同坐标系合并 |
| 结论 | 统一坐标系显著优于分段硬拼；单次训练规模受显存上限约束；`base` 模式优于 `densify` |

---

## 大文件分发说明

GitHub 单文件硬性上限为 100 MB（推荐上限 50 MB）。本目录中以下二进制文件超出该限制，无法直接提交至常规仓库：

- `环境配置/gs311_env.tar.gz`（2.9 GB）
- `环境配置/slam_backup.tar.gz`（905 MB）
- `训练/b1完整拼接版/dorm_all/database.db`（641 MB）

建议通过 GitHub Releases 附件或 Git LFS 分发上述文件；若使用 LFS，需确认账户配额与带宽限制。源码、脚本、文档及 `.ply` 成品模型（80.9 MB）可直接提交。上传前可参考以下 `.gitignore`：

```gitignore
*.tar.gz
环境配置/*.zip
训练/**/database.db
训练/**/mapper.log
```
