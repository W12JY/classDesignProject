#!/usr/bin/env python3
"""
通用拍摄素材评估工具（视频 / 图片目录通用）。

功能：
  1. 元数据与显存预算（分辨率、帧率、时长、单帧像素、总像素）
  2. 逐段质量曲线：Laplacian 清晰度、平均亮度、ORB 特征数、相邻采样匹配数
  3. 抽帧间隔模拟：不同间隔的 ORB 好匹配中位数 / p10 / 最小值 / 弱匹配率
  4. 缩略图网格（带时间戳或帧号），用于目视检查内容覆盖与反光
  5. 自动给出建议抽帧间隔与低质量时间段

用法：
  python assess_media.py <视频文件 | 视频目录 | 图片目录>
  python assess_media.py <path> --out <输出目录> --step 2 --intervals 4,6,8,10,15,20
  python assess_media.py <图片目录> --intervals 1,2,4,8

依赖：opencv-python, numpy
输出：<输出目录>/<素材名>.json、<素材名>_grid.jpg、summary.csv
"""

import argparse
import csv
import glob
import json
import os
import sys
import time

import cv2
import numpy as np

VIDEO_EXT = (".mp4", ".mov", ".avi", ".mkv", ".m4v", ".webm")
IMAGE_EXT = (".jpg", ".jpeg", ".png", ".bmp", ".tif", ".tiff")


def imread_unicode(path):
    """中文路径安全读图。"""
    raw = np.fromfile(path, dtype=np.uint8)
    if raw.size == 0:
        return None
    return cv2.imdecode(raw, cv2.IMREAD_COLOR)


def imwrite_unicode(path, img, quality=88):
    """中文路径安全写图。"""
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if ok:
        buf.tofile(path)
    return ok


def collect_targets(path):
    """返回 [(kind, label, source)]，kind in {'video','images'}。"""
    if os.path.isfile(path):
        ext = os.path.splitext(path)[1].lower()
        if ext in VIDEO_EXT:
            return [("video", os.path.splitext(os.path.basename(path))[0], path)]
        if ext in IMAGE_EXT:
            return [("images", os.path.basename(os.path.dirname(path)), os.path.dirname(path))]
        raise ValueError("Unsupported file type: %s" % path)
    if not os.path.isdir(path):
        raise FileNotFoundError(path)

    videos = sorted(
        p for p in glob.glob(os.path.join(path, "*"))
        if os.path.isfile(p) and os.path.splitext(p)[1].lower() in VIDEO_EXT
    )
    if videos:
        return [("video", os.path.splitext(os.path.basename(p))[0], p) for p in videos]

    images = sorted(
        p for p in glob.glob(os.path.join(path, "*"))
        if os.path.isfile(p) and os.path.splitext(p)[1].lower() in IMAGE_EXT
    )
    if not images:
        raise ValueError("No videos or images found in: %s" % path)
    return [("images", os.path.basename(os.path.abspath(path)), path)] + [
        ("images", os.path.basename(os.path.abspath(path)) + "/" + os.path.basename(d),
         os.path.join(path, d))
        for d in sorted(os.listdir(path))
        if os.path.isdir(os.path.join(path, d))
        and any(os.path.splitext(f)[1].lower() in IMAGE_EXT
                for f in os.listdir(os.path.join(path, d)))
    ]


def make_grid(frames, labels, cols, out_path, tw=240):
    """生成带标注的缩略图网格。"""
    if not frames:
        return
    rows_n = (len(frames) + cols - 1) // cols
    h0, w0 = frames[0].shape[:2]
    th = max(1, int(tw * h0 / w0))
    canvas = np.full((rows_n * th, cols * tw, 3), 235, dtype=np.uint8)
    for i, (img, label) in enumerate(zip(frames, labels)):
        th_img = cv2.resize(img, (tw, th))
        cv2.putText(th_img, label, (4, 16), cv2.FONT_HERSHEY_SIMPLEX,
                    0.45, (0, 255, 255), 1, cv2.LINE_AA)
        r, c = i // cols, i % cols
        canvas[r * th:(r + 1) * th, c * tw:(c + 1) * tw] = th_img
    imwrite_unicode(out_path, canvas)


def analyze_video(source, args):
    cap = cv2.VideoCapture(source)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    dur = n / fps
    step = args.step if args.step > 0 else (2.0 if dur > 600 else 1.0)
    K = int(dur // step)
    if args.max_samples and K > args.max_samples:
        step = dur / args.max_samples
        K = args.max_samples
    orb = cv2.ORB_create(args.orb)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)

    rows, descs = [], []
    t0 = time.time()
    for j in range(K):
        idx = min(int(round(j * step * fps)), n - 1)
        cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
        ok, frame = cap.read()
        if not ok:
            rows.append([round(j * step, 2), 0.0, 0.0, 0, -1])
            descs.append(None)
            continue
        small = cv2.resize(frame, None, fx=args.resize, fy=args.resize)
        g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        lap = float(cv2.Laplacian(g, cv2.CV_64F).var())
        bright = float(g.mean())
        kp, des = orb.detectAndCompute(g, None)
        good = -1
        if descs and descs[-1] is not None and des is not None:
            m = bf.match(descs[-1], des)
            good = int(sum(1 for mm in m if mm.distance < args.dist))
        rows.append([round(j * step, 2), round(lap, 1), round(bright, 1),
                     len(kp) if kp else 0, good])
        descs.append(des)
    cap.release()
    print("  sampled %d frames in %.1fs (step=%.2fs)" % (K, time.time() - t0, step), flush=True)

    def match_gap(a, b):
        if a is None or b is None or len(a) < 10 or len(b) < 10:
            return 0
        m = bf.match(a, b)
        return int(sum(1 for mm in m if mm.distance < args.dist))

    intervals = [int(x) for x in args.intervals.split(",") if x.strip()]
    gaps = simulate_gaps(descs, intervals, step, match_gap, args.weak)

    # 每 30 秒分段统计
    chunk_n = max(1, int(round(30 / step)))
    chunks = []
    for m in range(0, K, chunk_n):
        c = rows[m:m + chunk_n]
        if not c:
            continue
        gds = [x[4] for x in c if x[4] >= 0]
        chunks.append({
            "sec": round(m * step, 1),
            "lap": round(sum(x[1] for x in c) / len(c), 1),
            "bright": round(sum(x[2] for x in c) / len(c), 1),
            "orb": round(sum(x[3] for x in c) / len(c), 0),
            "match_prev": round(sum(gds) / len(gds), 0) if gds else None,
        })

    meta = {
        "kind": "video", "source": source, "width": w, "height": h,
        "fps": round(fps, 3), "frames": n, "duration_sec": round(dur, 1),
        "size_mb": round(os.path.getsize(source) / 1e6, 1),
        "mp_per_frame": round(w * h / 1e6, 2), "sample_step_sec": round(step, 2),
    }
    labels, frames = [], []
    cap2 = cv2.VideoCapture(source)
    for i in range(args.grid):
        idx = int((i + 0.5) * n / args.grid)
        cap2.set(cv2.CAP_PROP_POS_FRAMES, idx)
        ok, img = cap2.read()
        if ok:
            frames.append(img)
            labels.append("%02d:%02d" % (idx / fps // 60, idx / fps % 60))
    cap2.release()
    return meta, chunks, gaps, rows, frames, labels


def analyze_images(source, args):
    files = sorted(
        p for p in glob.glob(os.path.join(source, "*"))
        if os.path.isfile(p) and os.path.splitext(p)[1].lower() in IMAGE_EXT
    )
    orb = cv2.ORB_create(args.orb)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    stride = max(1, int(round(len(files) / args.max_samples))) if args.max_samples else 1
    sel = files[::stride]

    rows, descs = [], []
    t0 = time.time()
    for i, p in enumerate(sel):
        img = imread_unicode(p)
        if img is None:
            rows.append([i, 0.0, 0.0, 0, -1])
            descs.append(None)
            continue
        h, w = img.shape[:2]
        s = 480.0 / max(h, w)  # 与历史照片口径一致：固定 480 长边
        small = cv2.resize(img, (max(1, int(w * s)), max(1, int(h * s))))
        g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        lap = float(cv2.Laplacian(g, cv2.CV_64F).var())
        bright = float(g.mean())
        kp, des = orb.detectAndCompute(g, None)
        good = -1
        if descs and descs[-1] is not None and des is not None:
            m = bf.match(descs[-1], des)
            good = int(sum(1 for mm in m if mm.distance < args.dist))
        rows.append([i, round(lap, 1), round(bright, 1), len(kp) if kp else 0, good])
        descs.append(des)
    print("  sampled %d/%d images in %.1fs" % (len(sel), len(files), time.time() - t0), flush=True)

    def match_gap(a, b):
        if a is None or b is None or len(a) < 10 or len(b) < 10:
            return 0
        m = bf.match(a, b)
        return int(sum(1 for mm in m if mm.distance < args.dist))

    # 图片模式：intervals 表示间隔张数
    intervals = [int(x) for x in args.intervals.split(",") if x.strip()]
    gaps = simulate_gaps(descs, intervals, 1.0, match_gap, args.weak, unit="frames")

    chunk_n = max(1, len(rows) // 12)
    chunks = []
    for m in range(0, len(rows), chunk_n):
        c = rows[m:m + chunk_n]
        gds = [x[4] for x in c if x[4] >= 0]
        chunks.append({
            "index": m,
            "lap": round(sum(x[1] for x in c) / len(c), 1),
            "bright": round(sum(x[2] for x in c) / len(c), 1),
            "orb": round(sum(x[3] for x in c) / len(c), 0),
            "match_prev": round(sum(gds) / len(gds), 0) if gds else None,
        })

    first = imread_unicode(files[0])
    h, w = first.shape[:2] if first is not None else (0, 0)
    meta = {
        "kind": "images", "source": source, "width": w, "height": h,
        "image_count": len(files), "size_mb": round(sum(os.path.getsize(p) for p in files) / 1e6, 1),
        "mp_per_frame": round(w * h / 1e6, 2), "sample_stride": stride,
    }
    frames, labels = [], []
    for k in np.linspace(0, len(files) - 1, min(args.grid, len(files))).astype(int):
        img = imread_unicode(files[k])
        if img is not None:
            frames.append(img)
            labels.append("%04d" % k)
    return meta, chunks, gaps, rows, frames, labels


def simulate_gaps(descs, intervals, step, match_fn, weak_th, unit="sec"):
    gaps = {}
    for raw in intervals:
        k = max(1, int(round(raw / step))) if unit == "sec" else max(1, int(raw))
        if k >= len(descs):
            continue
        vals = [match_fn(descs[j - k], descs[j]) for j in range(k, len(descs), k)]
        if not vals:
            continue
        s = sorted(vals)
        weak = sum(1 for v in vals if v < weak_th) / len(vals)
        gaps[str(raw)] = {
            "unit": unit, "pairs": len(vals), "min": s[0],
            "p10": s[int(0.1 * (len(vals) - 1))], "med": s[len(vals) // 2],
            "weak_ratio": round(weak, 3),
        }
    return gaps


def verdict(chunks, gaps, weak_th):
    laps = [c["lap"] for c in chunks]
    orbs = [c["orb"] for c in chunks]
    brights = [c["bright"] for c in chunks]
    bmed = float(np.median(brights)) if brights else 0.0
    weak_lap = [c for c in chunks if c["lap"] < 50]
    weak_orb = [c for c in chunks if c["orb"] < 600]
    weak_bright = [c for c in chunks if abs(c["bright"] - bmed) > 35]
    ok_gaps = [float(k) for k, v in gaps.items() if v["weak_ratio"] <= 0.05]
    recommend = max(ok_gaps) if ok_gaps else None
    return {
        "lap_med": round(float(np.median(laps)), 1) if laps else 0,
        "orb_med": round(float(np.median(orbs)), 0) if orbs else 0,
        "bright_med": round(bmed, 1),
        "weak_focus_segments": len(weak_lap),
        "weak_texture_segments": len(weak_orb),
        "exposure_jump_segments": len(weak_bright),
        "recommended_max_interval": recommend,
        "assessment": ("pass" if not weak_lap and not weak_bright and recommend is not None
                       else "review"),
    }


def main():
    ap = argparse.ArgumentParser(description="通用拍摄素材评估工具（视频 / 图片目录）")
    ap.add_argument("path", help="视频文件、视频目录或图片目录")
    ap.add_argument("--out", default=None, help="输出目录（默认 <path>/assessment_output 或同级）")
    ap.add_argument("--step", type=float, default=0,
                    help="视频采样步长/秒（默认：>10分钟取2s，其余1s）")
    ap.add_argument("--intervals", default="1,2,3,5,8,10,15,20",
                    help="间隔模拟列表，逗号分隔；视频为秒，图片为张数")
    ap.add_argument("--grid", type=int, default=40, help="缩略图网格帧数（默认 40）")
    ap.add_argument("--max-samples", type=int, default=1200, help="最大采样数（加速长片）")
    ap.add_argument("--resize", type=float, default=0.5, help="特征计算缩放系数（默认 0.5）")
    ap.add_argument("--orb", type=int, default=800, help="ORB 最大特征数（默认 800）")
    ap.add_argument("--dist", type=int, default=64, help="ORB 好匹配汉明距离阈值（默认 64）")
    ap.add_argument("--weak", type=int, default=15, help="弱匹配对数阈值（默认 15）")
    args = ap.parse_args()

    if os.path.isfile(args.path):
        base = os.path.dirname(os.path.abspath(args.path))
    else:
        base = os.path.abspath(args.path)
    out_dir = args.out or os.path.join(base, "assessment_output")
    os.makedirs(out_dir, exist_ok=True)
    intervals = [int(x) for x in args.intervals.split(",") if x.strip()]

    targets = collect_targets(args.path)
    summary = []
    for kind, label, source in targets:
        print("\n=== %s (%s) ===" % (label, kind), flush=True)
        if kind == "video":
            meta, chunks, gaps, rows, frames, labels = analyze_video(source, args)
        else:
            meta, chunks, gaps, rows, frames, labels = analyze_images(source, args)
        v = verdict(chunks, gaps, args.weak)
        meta.update(v)
        safe = label.replace("/", "_").replace("\\", "_")
        meta["report_json"] = os.path.join(out_dir, safe + ".json")
        meta["grid_jpg"] = os.path.join(out_dir, safe + "_grid.jpg")
        make_grid(frames, labels, 8, meta["grid_jpg"])
        with open(meta["report_json"], "w", encoding="utf-8") as f:
            json.dump({"meta": meta, "chunks": chunks, "gaps": gaps, "rows": rows},
                      f, ensure_ascii=False, indent=1)
        print("  lap_med=%s orb_med=%s bright_med=%s | recommend_interval=%s | %s"
              % (v["lap_med"], v["orb_med"], v["bright_med"],
                 v["recommended_max_interval"], v["assessment"]), flush=True)
        print("  saved %s, %s" % (meta["report_json"], meta["grid_jpg"]), flush=True)
        summary.append(meta)

    csv_path = os.path.join(out_dir, "summary.csv")
    keys = ["label", "kind", "width", "height", "fps", "duration_sec", "image_count",
            "mp_per_frame", "lap_med", "orb_med", "bright_med",
            "weak_focus_segments", "weak_texture_segments", "exposure_jump_segments",
            "recommended_max_interval", "assessment", "source"]
    with open(csv_path, "w", newline="", encoding="utf-8-sig") as f:
        w = csv.DictWriter(f, fieldnames=keys, extrasaction="ignore")
        w.writeheader()
        for i, m in enumerate(summary):
            row = dict(m)
            row["label"] = targets[i][1]
            w.writerow(row)
    print("\nsummary -> %s" % csv_path)


if __name__ == "__main__":
    main()
