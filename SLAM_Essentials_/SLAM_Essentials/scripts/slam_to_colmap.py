#!/usr/bin/env python3
"""
把 ORB-SLAM3 的 KeyFrameTrajectory.txt (TUM 格式) 转成 COLMAP 稀疏模型。
只输出位姿和相机内参，点云由后续 colmap point_triangulator 三角化生成。

用法: python3 /root/slam_to_colmap.py
"""
import os
import shutil
import bisect
import sqlite3
import numpy as np

# ========== 路径配置 ==========
TRAJ    = '/root/ORB_SLAM3/KeyFrameTrajectory.txt'
RGB     = '/root/slam_tum/rgb.txt'
IMG_DIR = '/root/slam_tum'
OUT     = '/root/slam_colmap'
DB      = '/root/slam_colmap/database.db'

# 相机内参 (来自 /root/phone.yaml)
FX, FY = 950.0, 950.0
CX, CY = 540.0, 960.0
W, H   = 1080, 1920


def quat_conj(qx, qy, qz, qw):
    """四元数共轭 = 逆旋转"""
    return -qx, -qy, -qz, qw


def quat_to_rot(qx, qy, qz, qw):
    """(qx,qy,qz,qw) -> 3x3 旋转矩阵"""
    n = np.sqrt(qx*qx + qy*qy + qz*qz + qw*qw)
    qx, qy, qz, qw = qx/n, qy/n, qz/n, qw/n
    return np.array([
        [1-2*(qy*qy+qz*qz), 2*(qx*qy-qz*qw),   2*(qx*qz+qy*qw)],
        [2*(qx*qy+qz*qw),   1-2*(qx*qx+qz*qz), 2*(qy*qz-qx*qw)],
        [2*(qx*qz-qy*qw),   2*(qy*qz+qx*qw),   1-2*(qx*qx+qy*qy)]
    ])


def detect_quat_convention():
    """自动检测 SLAM 输出四元数是 Rcw(世界->相机) 还是 Rwc(相机->世界)"""
    try:
        with open('/root/ORB_SLAM3/src/System.cc') as f:
            src = f.read()
        i = src.find('SaveKeyFrameTrajectoryTUM')
        seg = src[i:i+3000]
        # 新版 ORB-SLAM3 用 GetPoseInverse() 得到 Twc(相机->世界)
        if 'GetPoseInverse' in seg or 'Twc' in seg:
            return 'Rwc'
        # 旧版用 GetRotation().t(), 得到的也是 Rwc
        if 'GetRotation().t()' in seg:
            return 'Rwc'
        return 'Rcw'
    except Exception:
        return 'Rwc'       # 默认按标准 TUM 处理


def read_db_name_to_id():
    """从 COLMAP database 读取 图片名 -> 真实 IMAGE_ID 的映射。
    这样位姿文件用 database 的真实 ID, 避免编号错位导致 point_triangulator 崩溃。"""
    mapping = {}
    if not os.path.exists(DB):
        return mapping
    conn = sqlite3.connect(DB)
    try:
        for image_id, name in conn.execute('SELECT image_id, name FROM images'):
            mapping[name] = image_id
    finally:
        conn.close()
    return mapping


def main():
    conv = detect_quat_convention()
    print('四元数约定: %s' % conv)

    name_to_id = read_db_name_to_id()
    if name_to_id:
        print('读到 database 图片映射: %d 张' % len(name_to_id))
    else:
        print('警告: database 为空或不存在, 将用自己的顺序编号 (可能与 COLMAP 冲突)')

    # 读 rgb.txt: 时间戳 -> 图片名
    rgb_map = {}
    with open(RGB) as f:
        for line in f:
            p = line.strip().split()
            if len(p) >= 2:
                try:
                    rgb_map[float(p[0])] = p[1]
                except ValueError:
                    pass
    times = sorted(rgb_map)
    print('rgb.txt 共 %d 帧' % len(times))

    # 读关键帧轨迹
    kfs = []
    with open(TRAJ) as f:
        for line in f:
            p = line.strip().split()
            if len(p) == 8:
                kfs.append([float(v) for v in p])
    print('关键帧共 %d 个' % len(kfs))

    img_out = os.path.join(OUT, 'images')
    sparse_out = os.path.join(OUT, 'sparse', '0')
    os.makedirs(img_out, exist_ok=True)
    os.makedirs(sparse_out, exist_ok=True)

    recs = []
    for i, kf in enumerate(kfs):
        ts, x, y, z, qx, qy, qz, qw = kf

        # 用时间戳找最近的原始帧
        j = bisect.bisect_left(times, ts)
        cands = [t for t in (times[j-1] if j > 0 else None,
                             times[j]   if j < len(times) else None) if t is not None]
        best = min(cands, key=lambda t: abs(t - ts))
        src = os.path.join(IMG_DIR, rgb_map[best])

        # 统一命名为 000000.jpg ... 方便与 database 里的图片名对应
        name = '%06d.jpg' % i
        dst = os.path.join(img_out, name)
        if os.path.exists(src) and not os.path.exists(dst):
            shutil.copy2(src, dst)

        # 用 database 里的真实 IMAGE_ID, 而不是自己的顺序号
        fid = name_to_id.get(name, i + 1)

        # 位姿转换: COLMAP 需要 Rcw, 平移 t = -Rcw * C
        if conv == 'Rwc':
            q_cw = quat_conj(qx, qy, qz, qw)   # Rwc -> Rcw
        else:
            q_cw = (qx, qy, qz, qw)
        Rcw = quat_to_rot(*q_cw)
        t = -Rcw @ np.array([x, y, z])

        # COLMAP 四元数顺序是 qw qx qy qz
        qw2, qx2, qy2, qz2 = q_cw[3], q_cw[0], q_cw[1], q_cw[2]
        recs.append((fid, qw2, qx2, qy2, qz2, t[0], t[1], t[2], name))

    # cameras.txt: CAMERA_ID MODEL WIDTH HEIGHT FX FY CX CY
    with open(os.path.join(sparse_out, 'cameras.txt'), 'w') as f:
        f.write('# CAMERA_ID, MODEL, WIDTH, HEIGHT, PARAMS[]\n')
        f.write('1 PINHOLE %d %d %.6f %.6f %.6f %.6f\n' % (W, H, FX, FY, CX, CY))

    # images.txt: 每张图两行(第二行为空表示无 2D 点)
    with open(os.path.join(sparse_out, 'images.txt'), 'w') as f:
        f.write('# IMAGE_ID, QW, QX, QY, QZ, TX, TY, TZ, CAMERA_ID, NAME\n')
        for fid, qw_, qx_, qy_, qz_, tx, ty, tz, name in recs:
            f.write('%d %.9f %.9f %.9f %.9f %.9f %.9f %.9f 1 %s\n\n'
                    % (fid, qw_, qx_, qy_, qz_, tx, ty, tz, name))

    # 空的 points3D.txt, 等 point_triangulator 填充
    with open(os.path.join(sparse_out, 'points3D.txt'), 'w') as f:
        f.write('# POINT3D_ID, X, Y, Z, R, G, B, ERROR, TRACK[]\n')

    print('完成: %d 张关键帧图片 -> %s' % (len(recs), img_out))
    print('稀疏模型 -> %s' % sparse_out)


if __name__ == '__main__':
    main()
