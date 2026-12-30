#!/usr/bin/env python3
"""
显存预算与抽帧规模测算工具。

依据本项目的实测口径：1080×1920（2.07 MP/张）在 RTX 4090 24 GB 上
单次训练 400～450 张稳定（450 张约 14 GB），800～900 张触发 CUDA OOM。
按约 15 B/像素折算总需求，留 20% 安全余量。

用法：
  python probe_budget.py --width 1080 --height 1920
  python probe_budget.py --source <视频或图片> --vram 24 --frames 200,300,400,450,800,900
"""

import argparse
import glob
import os

import cv2
import numpy as np

VIDEO_EXT = (".mp4", ".mov", ".avi", ".mkv", ".m4v", ".webm")
IMAGE_EXT = (".jpg", ".jpeg", ".png", ".bmp")


def detect_size(source):
    if os.path.isfile(source):
        if source.lower().endswith(VIDEO_EXT):
            cap = cv2.VideoCapture(source)
            w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
            h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
            cap.release()
            return w, h
        img = cv2.imdecode(np.fromfile(source, dtype=np.uint8), cv2.IMREAD_COLOR)
        return (img.shape[1], img.shape[0]) if img is not None else (0, 0)
    for ext in IMAGE_EXT:
        fs = glob.glob(os.path.join(source, "*" + ext))
        if fs:
            img = cv2.imdecode(np.fromfile(fs[0], dtype=np.uint8), cv2.IMREAD_COLOR)
            if img is not None:
                return img.shape[1], img.shape[0]
    return 0, 0


def main():
    ap = argparse.ArgumentParser(description="显存预算与抽帧规模测算")
    ap.add_argument("--source", default=None, help="自动读取视频或图片目录的分辨率")
    ap.add_argument("--width", type=int, default=0)
    ap.add_argument("--height", type=int, default=0)
    ap.add_argument("--vram", type=float, default=24.0, help="单卡显存 GB（默认 24）")
    ap.add_argument("--bytes-per-pixel", type=float, default=15.0,
                    help="每像素估算显存字节数（默认 15，由 450 张@2.07MP≈14GB 反推）")
    ap.add_argument("--safety", type=float, default=0.8,
                    help="可用显存比例（默认 0.8，留 20%% 余量）")
    ap.add_argument("--frames", default="200,300,400,450,600,800,900",
                    help="待测张数列表，逗号分隔")
    args = ap.parse_args()

    w, h = args.width, args.height
    if (not w or not h) and args.source:
        w, h = detect_size(args.source)
    if not w or not h:
        ap.error("请提供 --width/--height 或可读取分辨率的 --source")

    mp = w * h / 1e6
    budget_gb = args.vram * args.safety
    max_frames = int(budget_gb * 1024 ** 3 / (w * h * args.bytes_per_pixel))
    print("resolution: %d x %d  (%.2f MP/frame)" % (w, h, mp))
    print("VRAM: %.1f GB  | usable (%.0f%%): %.1f GB  | %.1f B/px"
          % (args.vram, args.safety * 100, budget_gb, args.bytes_per_pixel))
    print("estimated max frames: %d" % max_frames)
    print("\n{:>6} {:>12} {:>12} {:>10}".format("frames", "total_MP", "est_GB", "status"))
    for f in [int(x) for x in args.frames.split(",") if x.strip()]:
        total_mp = mp * f / 100.0  # 亿像素
        est_gb = w * h * f * args.bytes_per_pixel / 1024 ** 3
        status = "OK" if est_gb <= budget_gb else "OOM_RISK"
        print("{:>6} {:>11.2f}亿 {:>11.1f} {:>10}".format(f, total_mp, est_gb, status))


if __name__ == "__main__":
    main()
