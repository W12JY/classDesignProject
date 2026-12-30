"""把 COLMAP 结果（OPENCV 等带畸变相机）去畸变并规范成 3DGS 可读的 PINHOLE 目录。

原理：调用 COLMAP image_undistorter 重采样图片 + 重算相机内参，
      再把输出模型规范到 sparse/0，并用 3DGS 的读取函数验证。

用法：
  python undistort_colmap.py --src "D:\\3dgs-test\\segzip\\dorm_seg1" --out "D:\\3dgs-test\\segzip\\dorm_seg1_ud"
"""

import argparse
import os
import shutil
import subprocess
import sys

DEFAULT_COLMAP = r"E:\my-software\colmap\colmap-x64-windows-cuda\COLMAP.bat"
GS_PKG = r"D:\3dgs-env3\Lib\site-packages"
BINS = ("cameras.bin", "images.bin", "points3D.bin")


def find_model_dir(sparse_root):
    """找含 cameras.bin 的目录，优先 sparse/0。"""
    for rel in ("0", "1"):
        p = os.path.join(sparse_root, rel)
        if os.path.exists(os.path.join(p, "cameras.bin")):
            return p
    for root, dirs, files in os.walk(sparse_root):
        if "cameras.bin" in files:
            return root
    raise FileNotFoundError("找不到 cameras.bin: " + sparse_root)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", required=True, help="原始 COLMAP 目录（含 images 和 sparse/0）")
    ap.add_argument("--out", required=True, help="去畸变输出目录")
    ap.add_argument("--colmap", default=DEFAULT_COLMAP, help="COLMAP.bat 路径")
    args = ap.parse_args()

    src = os.path.abspath(args.src)
    out = os.path.abspath(args.out)
    in_model = find_model_dir(os.path.join(src, "sparse"))
    os.makedirs(out, exist_ok=True)

    cmd = [
        args.colmap, "image_undistorter",
        "--image_path", os.path.join(src, "images"),
        "--input_path", in_model,
        "--output_path", out,
        "--output_type", "COLMAP",
    ]
    print("执行:", " ".join(cmd))
    subprocess.run(cmd, check=True)

    # 规范模型目录到 sparse/0（COLMAP 3.11 把 bin 直接写在 sparse 下）
    sparse = os.path.join(out, "sparse")
    found = find_model_dir(sparse)
    dst = os.path.join(sparse, "0")
    os.makedirs(dst, exist_ok=True)
    for fn in BINS:
        s, d = os.path.join(found, fn), os.path.join(dst, fn)
        if os.path.abspath(s) != os.path.abspath(d):
            shutil.copy2(s, d)
    # 删掉顶层重复的 bin，避免后续混淆
    for fn in BINS:
        p = os.path.join(sparse, fn)
        if os.path.abspath(p) != os.path.abspath(os.path.join(dst, fn)) and os.path.exists(p):
            os.remove(p)

    # 用 3DGS 读取函数验证相机可被解析
    sys.path.insert(0, GS_PKG)
    from gaussian_splatting.dataset.colmap.read_write_model import read_cameras_binary
    from gaussian_splatting.dataset.colmap.dataset import read_colmap_cameras
    cams = read_cameras_binary(os.path.join(dst, "cameras.bin"))
    print("相机型号:", set(c.model for c in cams.values()))
    print("分辨率:", set((c.width, c.height) for c in cams.values()))
    print("3DGS 解析相机数:", len(read_colmap_cameras(out)))
    print("完成 ->", out)


if __name__ == "__main__":
    main()
