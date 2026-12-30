# -*- coding: utf-8 -*-
"""通用视频均匀抽帧脚本，用于 3DGS / COLMAP 训练。

用法 A（推荐，自动扫描文件夹里所有视频，每段抽 N 张）：
  & "D:\3dgs-env3\Scripts\python.exe" "D:\3dgs-test\extract_frames.py" -s "F:\宿舍素材" -n 450
  & "D:\3dgs-env3\Scripts\python.exe" "D:\3dgs-test\extract_frames.py" -s "F:\宿舍素材" -n 450 -o "D:\3dgs-test\my_run"

用法 B（兼容旧版，单个视频）：
  & "D:\3dgs-env3\Scripts\python.exe" "D:\3dgs-test\extract_frames.py" "D:\video.mp4" "D:\out\images" 200

输出（用法 A）：
  <输出目录>\images\       全部抽出的图（v1_0000.jpg, v2_0000.jpg ... 全局唯一）
  <输出目录>\v1\images\    第一段（硬链接，不占额外空间）
  <输出目录>\v2\images\    第二段 ...
"""
import argparse
import glob
import os
import shutil
import sys
import time

import cv2
import numpy as np

DEFAULT_SRC = r"F:\宿舍素材"
DEFAULT_PER = 450
DEFAULT_OUT = r"D:\3dgs-test\extracted"
EXTS = (".mp4", ".mov", ".avi", ".mkv", ".m4v")


def extract_one(vp, tag, img_dir, seg_dir, per):
    os.makedirs(seg_dir, exist_ok=True)
    cap = cv2.VideoCapture(vp)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    picks = set(round(i * (n - 1) / (per - 1)) for i in range(per))

    vals = []
    got = 0
    for idx in range(n):
        ok, frame = cap.read()
        if not ok:
            break
        if idx in picks:
            name = "%s_%04d.jpg" % (tag, got)
            ok2, buf = cv2.imencode(".jpg", frame,
                                    [cv2.IMWRITE_JPEG_QUALITY, 95])
            if ok2:
                target = os.path.join(img_dir, name)
                buf.tofile(target)
                link = os.path.join(seg_dir, name)
                if os.path.exists(link):
                    os.remove(link)
                try:
                    os.link(target, link)
                except OSError:
                    shutil.copy2(target, link)
                g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
                vals.append(cv2.Laplacian(g, cv2.CV_64F).var())
                got += 1
    cap.release()
    step = (n - 1) / max(got - 1, 1) if got > 1 else 0
    print("%s: %s | %d 帧 %.1fs %dx%d | 抽 %d/%d 张 (步长 %.1f 帧 ≈ %.2fs) | 清晰度中位 %.0f" %
          (tag, os.path.basename(vp), n, n / fps, w, h,
           got, per, step, step / fps, float(np.median(vals)) if vals else 0))
    return got


def main():
    # 兼容旧版位置参数调用
    if len(sys.argv) >= 3 and not sys.argv[1].startswith("-"):
        video, out, per = sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 200
        os.makedirs(out, exist_ok=True)
        cap = cv2.VideoCapture(video)
        n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        cap.release()
        picks = set(round(i * (n - 1) / (per - 1)) for i in range(per))
        cap = cv2.VideoCapture(video)
        got = 0
        for idx in range(n):
            ok, frame = cap.read()
            if not ok:
                break
            if idx in picks:
                ok2, buf = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 95])
                if ok2:
                    buf.tofile(os.path.join(out, "frame_%04d.jpg" % got))
                    got += 1
        cap.release()
        print("完成: 抽出 %d 张 -> %s" % (got, out))
        return

    ap = argparse.ArgumentParser(description="通用视频均匀抽帧")
    ap.add_argument("-s", "--src", default=DEFAULT_SRC, help="视频所在文件夹")
    ap.add_argument("-n", "--per", type=int, default=DEFAULT_PER, help="每段抽多少张")
    ap.add_argument("-o", "--out", default=DEFAULT_OUT, help="输出根目录")
    args = ap.parse_args()

    src = args.src
    if not os.path.isdir(src):
        raise SystemExit("找不到视频文件夹: " + src)
    vids = sorted(p for p in glob.glob(os.path.join(src, "*"))
                  if os.path.splitext(p)[1].lower() in EXTS)
    if not vids:
        raise SystemExit("文件夹里没找到视频: " + src)
    if args.per < 2:
        raise SystemExit("-n 至少填 2")

    out = args.out
    if os.path.isdir(out) and os.listdir(out):
        out = out + "_" + time.strftime("%Y%m%d_%H%M%S")
    img_dir = os.path.join(out, "images")
    os.makedirs(img_dir, exist_ok=True)

    print("源目录:", src, "| 视频数:", len(vids), "| 每段抽:", args.per)
    print("输出:", img_dir)

    total = 0
    for vi, vp in enumerate(vids, 1):
        tag = "v%d" % vi
        total += extract_one(vp, tag, img_dir, os.path.join(out, tag, "images"), args.per)
    print("总计:", total, "张 ->", img_dir)


if __name__ == "__main__":
    main()
