#!/usr/bin/env python3
"""
COLMAP database.db 特征匹配质量诊断。

统计 two_view_geometries 表中每对图像的几何内点数分布，
用于判断匹配数据是足够干净、以及是否需要改用 exhaustive_matcher。

用法：
  python analyze_db_inliers.py <database.db>
"""

import argparse
import sqlite3
import struct


def main():
    ap = argparse.ArgumentParser(description="COLMAP database 内点数分布诊断")
    ap.add_argument("database", help="COLMAP database.db 路径")
    args = ap.parse_args()

    conn = sqlite3.connect(args.database)
    inliers = []
    fmt = None
    for (blob,) in conn.execute("SELECT data FROM two_view_geometries").fetchall():
        if not blob or len(blob) < 8:
            continue
        head = struct.unpack_from("<Q", blob, 0)[0]
        if head <= 1000000 and len(blob) - 8 == head * 16:
            # 旧格式：uint64 内点数 + 每内点 16 字节坐标对
            inliers.append(head)
            fmt = fmt or "legacy_u64_count"
        elif len(blob) % 8 == 0:
            # COLMAP 3.11 格式：每内点一对 uint32 特征点索引（8 字节）
            inliers.append(len(blob) // 8)
            fmt = fmt or "u32_pair_list"
    n_images = conn.execute("SELECT COUNT(*) FROM images").fetchone()[0]
    cameras = conn.execute("SELECT * FROM cameras").fetchall()
    conn.close()

    inliers.sort()
    N = len(inliers)

    def pct(p):
        return inliers[min(int(N * p), N - 1)] if N else 0

    print("format: %s | images: %d | matched pairs: %d" % (fmt, n_images, N))
    if N:
        print("inliers min / p10 / p25 / median / p75 / p90 / max: %d / %d / %d / %d / %d / %d / %d"
              % (inliers[0], pct(.10), pct(.25), pct(.50), pct(.75), pct(.90), inliers[-1]))
        for th in [8, 15, 20, 30, 50, 100]:
            cnt = sum(1 for x in inliers if x >= th)
            print("inliers >= %3d : %6d pairs (%.1f%%)" % (th, cnt, cnt / N * 100))
    print("--- cameras ---")
    for row in cameras:
        print(row)


if __name__ == "__main__":
    main()
