#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
================================================================================
第二步（独立脚本）：图片序列 -> COLMAP 稀疏重建 -> 稀疏点云 PLY
(step2_sparse_reconstruction.py)
================================================================================
作用：
  读取第一步抽出的图片目录，在本地调用 COLMAP 依次执行：
    1) feature_extractor (OPENCV 相机模型 + single_camera=1 解算镜头畸变)
    2) exhaustive_matcher / sequential_matcher (特征匹配)
    3) mapper (稀疏三维重建 + 自动挑选主模型 + 重投影误差与畸变系数诊断)
    4) model_converter (导出稀疏点云 PLY，可直接用 MeshLab/CloudCompare 查看)

最终输出：
  <工作目录>/sparse.ply                              稀疏点云 PLY（可直接打开看）
  <工作目录>/sparse/0/{cameras,images,points3D}.bin  稀疏重建结果（COLMAP GUI 可直开）
  <工作目录>/database.db                             COLMAP 特征数据库

日志文件默认位置（总日志 + 每一步 COLMAP 原生日志，哪一步出问题一目了然）：
  <工作目录>/logs/step2_sparse_reconstruction.log
  <工作目录>/logs/colmap_1_feature_extractor.log
  <工作目录>/logs/colmap_2_matcher.log
  <工作目录>/logs/colmap_3_mapper.log
  <工作目录>/logs/colmap_4_model_converter.log

自己动手运行方式（PowerShell 或 CMD）：
  D:\python\python.exe "D:\AIdownloads\3dgs_local_prep\step2_sparse_reconstruction.py" -i "D:\AIdownloads\dorm_hd\raw_images"

（也可以直接在下方【默认配置区】填入路径后直接运行 python step2_sparse_reconstruction.py）
================================================================================
"""

import argparse
import logging
import os
import shutil
import struct
import subprocess
import sys
import time
import traceback
import cv2
import numpy as np

# ===================== 【可选：默认配置区（可直接改这里）】 =====================
DEFAULT_RAW_IMAGES_DIR = r"D:\Users\23083\Desktop\图片\图片\dorm_new450_h2\images"      # 第一步输出的 raw_images 目录
DEFAULT_WORK_DIR = r"D:\Users\23083\Desktop\cloud"                       # 工作主目录（留空则自动取 raw_images 的上一级目录）
DEFAULT_COLMAP_PATH = r"D:\HIT-CLass\colmap\colmap-x64-windows-cuda\COLMAP.bat"         # 留空则自动检测本机 D:\colmap\...\COLMAP.bat
DEFAULT_MATCHER = "exhaustive"    # "exhaustive"（全局两两匹配最稳）或 "sequential"（单条连续视频更快）
DEFAULT_MAX_FEATURES = 12000      # 单图最大 SIFT 特征点数
# ==============================================================================

COMMON_COLMAP_PATHS = [
    r"D:\colmap\colmap-x64-windows-cuda\COLMAP.bat",
    r"D:\colmap\colmap-x64-windows-nocuda\COLMAP.bat",
    r"D:\colmap\COLMAP.bat",
    r"C:\colmap\COLMAP.bat",
]

CAMERA_MODEL_NAMES = {
    0: "SIMPLE_PINHOLE",
    1: "PINHOLE",
    2: "SIMPLE_RADIAL",
    3: "RADIAL",
    4: "OPENCV",
}
CAMERA_MODEL_NUM_PARAMS = {0: 3, 1: 4, 2: 4, 3: 5, 4: 8}


def setup_logger(log_path: str) -> logging.Logger:
    os.makedirs(os.path.dirname(os.path.abspath(log_path)), exist_ok=True)
    logger = logging.getLogger("step2_sparse")
    logger.setLevel(logging.DEBUG)
    logger.handlers.clear()

    fmt = logging.Formatter("[%(asctime)s] [%(levelname)-5s] %(message)s", datefmt="%Y-%m-%d %H:%M:%S")

    fh = logging.FileHandler(log_path, mode="w", encoding="utf-8")
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(fmt)

    ch = logging.StreamHandler(sys.stdout)
    ch.setLevel(logging.INFO)
    ch.setFormatter(fmt)

    logger.addHandler(fh)
    logger.addHandler(ch)
    return logger


def find_colmap(user_colmap: str = None) -> str:
    if user_colmap:
        p = os.path.abspath(user_colmap.strip('"').strip("'"))
        if os.path.isfile(p):
            return p
        raise FileNotFoundError(f"指定的 COLMAP 路径不存在: {p}")

    which_p = shutil.which("colmap") or shutil.which("COLMAP.bat")
    if which_p:
        return which_p

    for p in COMMON_COLMAP_PATHS:
        if os.path.isfile(p):
            return p

    if os.path.isdir(r"D:\colmap"):
        for root, _, files in os.walk(r"D:\colmap"):
            for f in files:
                if f.lower() == "colmap.bat":
                    return os.path.join(root, f)

    raise FileNotFoundError(
        "未在本机找到 COLMAP！\n"
        "  [排查建议] 请确认 D:\\colmap 下存在 COLMAP.bat，或用 --colmap \"路径\\COLMAP.bat\" 手动指定。"
    )


def probe_colmap(colmap_bin: str) -> dict:
    r_ver = subprocess.run([colmap_bin, "-h"], capture_output=True, text=True, errors="replace")
    banner = (r_ver.stdout or "") + "\n" + (r_ver.stderr or "")
    has_gpu = ("without gpu support" not in banner.lower()) and ("nocuda" not in colmap_bin.lower())

    r_fe = subprocess.run([colmap_bin, "feature_extractor", "-h"], capture_output=True, text=True, errors="replace")
    fe_help = (r_fe.stdout or "") + "\n" + (r_fe.stderr or "")
    fe_gpu_flag = "--FeatureExtraction.use_gpu" if "--FeatureExtraction.use_gpu" in fe_help else "--SiftExtraction.use_gpu"
    fe_thr_flag = "--FeatureExtraction.num_threads" if "--FeatureExtraction.num_threads" in fe_help else "--SiftExtraction.num_threads"

    r_em = subprocess.run([colmap_bin, "exhaustive_matcher", "-h"], capture_output=True, text=True, errors="replace")
    em_help = (r_em.stdout or "") + "\n" + (r_em.stderr or "")
    em_gpu_flag = "--FeatureMatching.use_gpu" if "--FeatureMatching.use_gpu" in em_help else "--SiftMatching.use_gpu"

    first_line = next((ln.strip() for ln in banner.splitlines() if "COLMAP" in ln), "COLMAP")
    return {
        "banner": first_line,
        "has_gpu": has_gpu,
        "fe_gpu_flag": fe_gpu_flag,
        "fe_thr_flag": fe_thr_flag,
        "em_gpu_flag": em_gpu_flag,
    }


def run_colmap_logged(
    colmap_bin: str,
    stage_tag: str,
    args: list,
    sub_log_path: str,
    logger: logging.Logger,
    fail_hint: str,
) -> float:
    """实时流式运行 COLMAP 子命令，把原生日志落盘到独立子日志，并把关键进度/错误同步到主日志"""
    cmd = [colmap_bin] + args
    cmd_str = " ".join(f'"{c}"' if " " in c else c for c in cmd)
    logger.info(f"  执行命令   : {cmd_str}")
    logger.info(f"  步骤子日志 : {sub_log_path}")

    t0 = time.time()
    tail_lines = []
    line_count = 0

    with open(sub_log_path, "w", encoding="utf-8", errors="replace") as sub_f:
        sub_f.write(f"# Command: {cmd_str}\n\n")
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = raw_line.rstrip("\r\n")
            sub_f.write(line + "\n")
            sub_f.flush()
            line_count += 1
            tail_lines.append(line)
            if len(tail_lines) > 35:
                tail_lines.pop(0)

            # 将关键进度、警告与致命错误实时转发到主终端与主日志
            low = line.lower()
            if any(k in low for k in ["error", "fatal", "check failed", "exception"]):
                logger.error(f"  [COLMAP] {line}")
            elif "warning" in low or line.startswith("W20"):
                logger.debug(f"  [COLMAP-WARN] {line}")
            elif any(
                k in line
                for k in [
                    "Processed file [",
                    "Matching block [",
                    "Registering image #",
                    "Elapsed time:",
                ]
            ):
                # 节流打印，避免刷屏同时保证肉眼能看到实时推进
                if ("Processed file [" in line) and not (
                    "/1]" in line or "0/" in line or "[1/" in line or "5/" in line
                ):
                    logger.debug(f"  {line}")
                else:
                    logger.info(f"  {line}")

        ret = proc.wait()

    dt = time.time() - t0
    if ret != 0:
        logger.error(f"  [{stage_tag} 失败] COLMAP 进程返回非零退出码: {ret} (耗时 {dt:.1f} 秒)")
        logger.error(f"  --- 子日志 {os.path.basename(sub_log_path)} 最后 {len(tail_lines)} 行输出 ---")
        for tl in tail_lines:
            logger.error(f"    {tl}")
        raise RuntimeError(f"{stage_tag} 失败 (退出码 {ret})。\n  [排查建议] {fail_hint}\n  [详细日志] {sub_log_path}")

    logger.info(f"  [{stage_tag} 完成] 耗时 {dt:.1f} 秒 (共记录 {line_count} 行原生输出)")
    return dt


def inspect_cameras_bin(cam_bin_path: str) -> list:
    cams = []
    with open(cam_bin_path, "rb") as f:
        num_cams = struct.unpack("<Q", f.read(8))[0]
        for _ in range(num_cams):
            cam_id, model_id, w, h = struct.unpack("<iiQQ", f.read(24))
            n_params = CAMERA_MODEL_NUM_PARAMS.get(model_id, 4)
            params = struct.unpack(f"<{n_params}d", f.read(8 * n_params))
            cams.append({
                "id": cam_id,
                "model_id": model_id,
                "model_name": CAMERA_MODEL_NAMES.get(model_id, f"ID_{model_id}"),
                "width": w,
                "height": h,
                "params": params,
            })
    return cams


def inspect_images_bin(img_bin_path: str) -> list:
    names = []
    with open(img_bin_path, "rb") as f:
        num_imgs = struct.unpack("<Q", f.read(8))[0]
        for _ in range(num_imgs):
            f.read(4 + 32 + 24 + 4)  # image_id, qvec(4d), tvec(3d), camera_id
            nb = bytearray()
            while True:
                ch = f.read(1)
                if not ch or ch == b"\x00":
                    break
                nb.extend(ch)
            names.append(nb.decode("utf-8", errors="replace"))
            num_pts2d = struct.unpack("<Q", f.read(8))[0]
            f.read(num_pts2d * 24)  # x(d), y(d), point3D_id(Q)
    return names


def inspect_points3d_bin(pts_bin_path: str) -> tuple:
    """返回 (三维点数, 平均重投影误差px, 中位轨迹长度)"""
    with open(pts_bin_path, "rb") as f:
        num_pts = struct.unpack("<Q", f.read(8))[0]
        if num_pts == 0:
            return 0, 0.0, 0
        errs = np.empty(num_pts, dtype=np.float64)
        tracks = np.empty(num_pts, dtype=np.int32)
        for i in range(num_pts):
            f.read(8 + 24 + 3)  # point3D_id(Q), xyz(3d), rgb(3B)
            err = struct.unpack("<d", f.read(8))[0]
            t_len = struct.unpack("<Q", f.read(8))[0]
            f.read(t_len * 8)  # image_id(i), point2D_idx(i)
            errs[i] = err
            tracks[i] = t_len
        return int(num_pts), float(errs.mean()), int(np.median(tracks))


def read_image_size_unicode(img_path: str):
    data = np.fromfile(img_path, dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        return None
    return img.shape[1], img.shape[0]


def read_ply_vertex_count(ply_path: str) -> int:
    """快速读取 PLY 头里 'element vertex N' 的 N（用于最终点数校验）"""
    try:
        with open(ply_path, "rb") as f:
            for _ in range(200):
                line = f.readline()
                if not line:
                    break
                if line.startswith(b"element vertex"):
                    return int(line.split()[-1])
    except Exception:
        pass
    return -1


def run_step2(
    raw_images_dir: str,
    work_dir: str,
    colmap_arg: str,
    matcher: str,
    max_features: int,
    force_cpu: bool,
    log_path: str,
) -> int:
    logger = setup_logger(log_path)
    logs_dir = os.path.dirname(log_path)
    t_all = time.time()

    logger.info("=" * 74)
    logger.info("启动 [第二步]：图片序列 -> COLMAP 稀疏重建 -> 稀疏点云 PLY")
    logger.info(f"主诊断日志文件 : {log_path}")
    logger.info("=" * 74)

    try:
        # -------------------- STAGE 0/4: 输入图片与 COLMAP 环境体检 --------------------
        logger.info("[STAGE 0/4] 正在检查输入图片目录与本机 COLMAP 环境...")
        if not os.path.isdir(raw_images_dir):
            raise FileNotFoundError(
                f"找不到输入图片目录: {raw_images_dir}\n"
                "  [排查建议] 请确认已先运行第一步脚本，且 -i 参数指向 raw_images 目录。"
            )

        imgs = sorted([f for f in os.listdir(raw_images_dir) if f.lower().endswith((".jpg", ".jpeg", ".png"))])
        if len(imgs) < 5:
            raise RuntimeError(
                f"输入图片目录中仅有 {len(imgs)} 张图片 ({raw_images_dir})，无法进行稀疏重建（建议至少 50~260 张）。"
            )

        # 抽样检查图片尺寸一致性（single_camera=1 要求所有帧分辨率一致）
        sample_indices = sorted(set([0, len(imgs) // 2, len(imgs) - 1]))
        sizes = set()
        for si in sample_indices:
            sz = read_image_size_unicode(os.path.join(raw_images_dir, imgs[si]))
            if sz is None:
                raise RuntimeError(f"图片损坏无法解码: {os.path.join(raw_images_dir, imgs[si])}")
            sizes.add(sz)
        if len(sizes) > 1:
            logger.warning(
                f"  [尺寸不一致预警] 检测到目录内混有不同分辨率的图片 {sizes}！"
                "开启 single_camera=1 要求同一相机相同分辨率，混装照片可能导致标定失败。"
            )
        else:
            w0, h0 = next(iter(sizes))
            logger.info(f"  输入照片校验 : 共 {len(imgs)} 张, 分辨率一致为 {w0} x {h0}")

        colmap_exe = find_colmap(colmap_arg)
        caps = probe_colmap(colmap_exe)
        use_gpu_val = "1" if (caps["has_gpu"] and not force_cpu) else "0"

        logger.info(f"  COLMAP 路径  : {colmap_exe}")
        logger.info(f"  COLMAP 版本  : {caps['banner']}")
        logger.info(f"  计算设备模式 : {'CUDA GPU 加速' if use_gpu_val == '1' else 'CPU 多核模式 (use_gpu=0)'}")
        logger.info(f"  自动适配参数 : {caps['fe_gpu_flag']}={use_gpu_val}, {caps['em_gpu_flag']}={use_gpu_val}")

        db_path = os.path.join(work_dir, "database.db")
        raw_sparse_dir = os.path.join(work_dir, "raw_sparse")
        sparse_dir = os.path.join(work_dir, "sparse")
        ply_path = os.path.join(work_dir, "sparse.ply")

        for old_p in [db_path, raw_sparse_dir, sparse_dir, ply_path]:
            if os.path.isdir(old_p):
                logger.info(f"  清理旧目录   : {old_p}")
                shutil.rmtree(old_p)
            elif os.path.isfile(old_p):
                logger.info(f"  清理旧文件   : {old_p}")
                os.remove(old_p)
        os.makedirs(raw_sparse_dir, exist_ok=True)

        # -------------------- STAGE 1/4: OPENCV 特征提取 --------------------
        logger.info("[STAGE 1/4] 开始提取 SIFT 特征 (相机模型=OPENCV, single_camera=1)...")
        fe_args = [
            "feature_extractor",
            "--database_path", db_path,
            "--image_path", raw_images_dir,
            "--ImageReader.camera_model", "OPENCV",
            "--ImageReader.single_camera", "1",
            "--SiftExtraction.max_num_features", str(max_features),
            caps["fe_gpu_flag"], use_gpu_val,
        ]
        if use_gpu_val == "0":
            safe_threads = min(8, os.cpu_count() or 4)
            fe_args += [caps["fe_thr_flag"], str(safe_threads)]

        run_colmap_logged(
            colmap_exe,
            "STAGE 1/4 特征提取",
            fe_args,
            os.path.join(logs_dir, "colmap_1_feature_extractor.log"),
            logger,
            "请检查图片是否可读、内存是否充足；若报 GPU OpenGL 错误可加 --cpu 参数强制走 CPU。",
        )

        # -------------------- STAGE 2/4: 特征匹配 --------------------
        logger.info(f"[STAGE 2/4] 开始特征匹配 (模式={matcher})...")
        if matcher == "sequential":
            match_args = [
                "sequential_matcher",
                "--database_path", db_path,
                "--SequentialMatching.overlap", "30",
                "--SequentialMatching.quadratic_overlap", "1",
                caps["em_gpu_flag"], use_gpu_val,
            ]
        else:
            if use_gpu_val == "0":
                pairs = len(imgs) * (len(imgs) - 1) // 2
                logger.info(f"  [耗时提示] CPU 全局匹配共需计算 {pairs} 对图像（260 张约需 8~15 分钟），详情可实时查看 colmap_2_matcher.log")
            match_args = [
                "exhaustive_matcher",
                "--database_path", db_path,
                caps["em_gpu_flag"], use_gpu_val,
            ]

        run_colmap_logged(
            colmap_exe,
            "STAGE 2/4 特征匹配",
            match_args,
            os.path.join(logs_dir, "colmap_2_matcher.log"),
            logger,
            "若耗时过长可尝试 --matcher sequential；若匹配失败请检查相邻图片是否有 70% 以上画面重叠。",
        )

        # -------------------- STAGE 3/4: 稀疏重建与三维质量诊断 --------------------
        logger.info("[STAGE 3/4] 开始稀疏三维重建 (mapper) 与位姿解算...")
        run_colmap_logged(
            colmap_exe,
            "STAGE 3/4 稀疏重建 mapper",
            [
                "mapper",
                "--database_path", db_path,
                "--image_path", raw_images_dir,
                "--output_path", raw_sparse_dir,
            ],
            os.path.join(logs_dir, "colmap_3_mapper.log"),
            logger,
            "mapper 失败通常是因为画面太糊、纯白墙缺乏纹理或转身过快导致轨迹断裂。",
        )

        submodels = []
        for d in sorted(os.listdir(raw_sparse_dir)):
            sub_p = os.path.join(raw_sparse_dir, d)
            ib = os.path.join(sub_p, "images.bin")
            pb = os.path.join(sub_p, "points3D.bin")
            cb = os.path.join(sub_p, "cameras.bin")
            if os.path.isdir(sub_p) and os.path.isfile(ib) and os.path.isfile(pb) and os.path.isfile(cb):
                reg_names = inspect_images_bin(ib)
                n_pts, mean_err, med_track = inspect_points3d_bin(pb)
                submodels.append((d, len(reg_names), n_pts, mean_err, med_track, reg_names))
                logger.info(
                    f"  检测到子模型 raw_sparse/{d}: 注册照片={len(reg_names)}/{len(imgs)} 张 | "
                    f"稀疏点={n_pts} 个 | 平均重投影误差={mean_err:.3f} px | 中位观测帧数={med_track}"
                )

        if not submodels:
            raise RuntimeError(
                "mapper 运行结束但 raw_sparse 中没有任何有效模型！\n"
                "  [排查建议] 说明图片间没有足够特征匹配对：请确认不是纯白墙特写、视频转身不要过猛。"
            )

        if len(submodels) > 1:
            logger.warning(
                f"  [断轨提示] COLMAP 分裂出了 {len(submodels)} 个互不连通的子模型（通常是因为拍摄中途猛转身 180° 或被衣柜贴脸挡死）！"
                "脚本已自动为你选取包含照片最多的主模型。"
            )

        submodels.sort(key=lambda x: x[1], reverse=True)
        best_sub, reg_cnt, pts_cnt, reproj_err, med_trk, _ = submodels[0]
        reg_ratio = reg_cnt * 100.0 / len(imgs)
        logger.info(f"  -> 已选定主模型 raw_sparse/{best_sub} (照片注册率: {reg_cnt}/{len(imgs)} = {reg_ratio:.1f}%)")

        if reg_ratio < 75.0:
            logger.warning(
                f"  [注册率偏低预警] 仅有 {reg_ratio:.1f}% 的照片成功进入三维模型（丢了 {len(imgs) - reg_cnt} 张），"
                "未被注册的区域在点云中会缺失！建议查看哪些角度过暗或转动过快。"
            )

        if reproj_err > 1.2:
            logger.warning(
                f"  [位姿误差预警] 平均重投影误差 {reproj_err:.3f} px (>1.2 px)，"
                "说明视频可能开了手机电子防抖裁切或存在果冻效应，下次录制请关闭“超级防抖”。"
            )
        else:
            logger.info(f"  [位姿精度体检通过] 平均重投影误差仅 {reproj_err:.3f} px (<1.2 px)，相机位姿非常扎实！")

        # 打印解算出的 OPENCV 相机焦距与畸变参数
        raw_cams = inspect_cameras_bin(os.path.join(raw_sparse_dir, best_sub, "cameras.bin"))
        for rc in raw_cams:
            p = rc["params"]
            if rc["model_id"] == 4 and len(p) == 8:
                logger.info(
                    f"  解算相机内参 ({rc['model_name']} {rc['width']}x{rc['height']}): "
                    f"fx={p[0]:.1f}, fy={p[1]:.1f}, cx={p[2]:.1f}, cy={p[3]:.1f} | "
                    f"镜头畸变 k1={p[4]:+.4f}, k2={p[5]:+.4f}, p1={p[6]:+.4f}, p2={p[7]:+.4f}"
                )
                if abs(p[4]) > 0.45 or abs(p[5]) > 0.45:
                    logger.warning("  [畸变异常预警] 解算出的径向畸变系数 |k1/k2| > 0.45，说明畸变较大，但稀疏点云仍可使用。")

        # -------------------- STAGE 4/4: 整理稀疏模型 + 导出 PLY 稀疏点云 --------------------
        logger.info("[STAGE 4/4] 正在整理稀疏模型并导出 PLY 稀疏点云...")

        # 1) 复制主模型三个 bin 到标准 sparse/0 目录（COLMAP GUI 可直开）
        sparse_zero = os.path.join(sparse_dir, "0")
        os.makedirs(sparse_zero, exist_ok=True)
        for bf in ["cameras.bin", "images.bin", "points3D.bin"]:
            src_b = os.path.join(raw_sparse_dir, best_sub, bf)
            dst_b = os.path.join(sparse_zero, bf)
            shutil.copy2(src_b, dst_b)
        logger.info(f"  稀疏模型已整理 : {sparse_zero} (cameras.bin / images.bin / points3D.bin)")

        # 2) 用 model_converter 导出 PLY 稀疏点云（失败不致命）
        ply_ok = True
        try:
            run_colmap_logged(
                colmap_exe,
                "STAGE 4/4 导出稀疏点云 PLY",
                [
                    "model_converter",
                    "--input_path", os.path.join(raw_sparse_dir, best_sub),
                    "--output_path", ply_path,
                    "--output_type", "PLY",
                ],
                os.path.join(logs_dir, "colmap_4_model_converter.log"),
                logger,
                "PLY 导出失败不影响 sparse/0 使用，可直接用 COLMAP GUI 打开 sparse/0 目录查看。",
            )
        except RuntimeError as exc:
            logger.warning(f"  [PLY 导出警告] {exc}")
            ply_ok = False

        if ply_ok and os.path.isfile(ply_path):
            mb = os.path.getsize(ply_path) / (1024.0 * 1024.0)
            ply_v = read_ply_vertex_count(ply_path)
            v_str = f", PLY 内点={ply_v}" if ply_v >= 0 else ""
            logger.info(f"  稀疏点云 PLY : {ply_path} ({mb:.2f} MB, 统计点数={pts_cnt}{v_str})")
        else:
            logger.warning(f"  未生成 {ply_path}，但稀疏模型已在 {sparse_zero}（可用 COLMAP GUI 打开）。")

        # -------------------- 完成并给出查看指引 --------------------
        total_min = (time.time() - t_all) / 60.0
        logger.info("=" * 74)
        logger.info(f"[第二步成功完成] 稀疏点云重建总耗时 {total_min:.2f} 分钟")
        if ply_ok and os.path.isfile(ply_path):
            logger.info(f"  稀疏点云 PLY      : {ply_path}")
        logger.info(f"  COLMAP 稀疏模型   : {sparse_zero}\\  (cameras.bin / images.bin / points3D.bin)")
        logger.info(f"  COLMAP 数据库     : {db_path}")
        if len(submodels) > 1:
            logger.info(f"  其他子模型        : {raw_sparse_dir}\\  (共 {len(submodels)} 个子模型，已被自动丢弃的非主模型也保留在这里)")
        logger.info(f"  主诊断日志文件    : {log_path}")
        logger.info("-" * 74)
        logger.info("查看稀疏点云的方法:")
        logger.info("  1) 直接用 MeshLab / CloudCompare / Blender 打开 sparse.ply")
        logger.info("  2) 或用 COLMAP GUI：File -> Import model -> 选择 sparse\\0 目录")
        logger.info("  3) 若想用 PLY 转换为其它格式（如 OBJ/PLY 精简），可在 CloudCompare 里导出")
        logger.info("=" * 74)
        return 0

    except Exception as exc:
        logger.error("!" * 74)
        logger.error(f"[第二步执行失败] 异常信息: {exc}")
        logger.error("完整错误堆栈如下（已同步保存至日志文件）：")
        logger.error(traceback.format_exc())
        logger.error(f"请查看主日志与子日志目录定位问题: {logs_dir}")
        logger.error("!" * 74)
        return 1


def main():
    parser = argparse.ArgumentParser(description="第二步：图片序列 -> COLMAP 稀疏重建 -> 稀疏点云 PLY（带完整分步诊断日志）")
    parser.add_argument("-i", "--images", default=DEFAULT_RAW_IMAGES_DIR, help="第一步输出的原始图片目录 (raw_images)")
    parser.add_argument("-w", "--workdir", default=DEFAULT_WORK_DIR, help="工作输出主目录（默认: raw_images 的上一级目录）")
    parser.add_argument("--colmap", default=DEFAULT_COLMAP_PATH, help="手动指定 COLMAP.bat 路径（默认自动检测）")
    parser.add_argument(
        "--matcher",
        choices=["exhaustive", "sequential"],
        default=DEFAULT_MATCHER,
        help="匹配方式: exhaustive(默认，全局匹配最稳) 或 sequential(单条连续视频快速匹配)",
    )
    parser.add_argument("--max-features", type=int, default=DEFAULT_MAX_FEATURES, help="单图最大 SIFT 特征点数（默认 12000）")
    parser.add_argument("--cpu", action="store_true", help="强制使用 CPU 运行特征提取与匹配")
    parser.add_argument("--log", default="", help="自定义主日志文件路径（默认保存在工作目录 logs/step2_sparse_reconstruction.log）")
    args = parser.parse_args()

    raw_img = (args.images or "").strip().strip('"').strip("'")
    if not raw_img:
        print("用法提示: 请通过 -i 指定第一步生成的 raw_images 目录，或在脚本顶部 DEFAULT_RAW_IMAGES_DIR 填入路径。")
        print(f'示例: "{sys.executable}" "{os.path.abspath(__file__)}" -i "D:\\AIdownloads\\dorm_hd\\raw_images"')
        sys.exit(1)

    raw_img = os.path.abspath(raw_img)
    work_dir = os.path.abspath(args.workdir.strip().strip('"').strip("'")) if args.workdir else os.path.dirname(raw_img)
    log_path = os.path.abspath(args.log) if args.log else os.path.join(work_dir, "logs", "step2_sparse_reconstruction.log")

    sys.exit(
        run_step2(
            raw_images_dir=raw_img,
            work_dir=work_dir,
            colmap_arg=args.colmap,
            matcher=args.matcher,
            max_features=args.max_features,
            force_cpu=args.cpu,
            log_path=log_path,
        )
    )


if __name__ == "__main__":
    main()