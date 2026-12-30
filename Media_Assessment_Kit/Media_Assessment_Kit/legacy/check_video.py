# -*- coding: utf-8 -*-
"""视频素材体检：元数据 + 均匀抽帧 + ORB相邻帧匹配数 + 代表帧保存"""
import sys, os, cv2, numpy as np

video = sys.argv[1]
out_dir = sys.argv[2]
os.makedirs(out_dir, exist_ok=True)

cap = cv2.VideoCapture(video)
fps = cap.get(cv2.CAP_PROP_FPS)
nframes = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
dur = nframes / fps if fps else 0
px = w * h
print("=== 元数据 ===")
print("分辨率: %dx%d" % (w, h))
print("帧率: %.2f fps" % fps)
print("总帧数: %d" % nframes)
print("时长: %.1f 秒" % dur)
print("单帧像素: %.2f 百万" % (px / 1e6))
print("像素预算(300张): %.2f 亿" % (px * 300 / 1e8))

# 均匀抽帧，跳过头尾各5%
N = 300
start = int(nframes * 0.05)
end = int(nframes * 0.95)
idx = np.linspace(start, end, N).astype(int)

frames = []
for i in idx:
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(i))
    ok, fr = cap.read()
    if ok:
        frames.append(fr)
cap.release()
print("\n实际抽到: %d 张" % len(frames))

# 保存代表帧（首/1/4/中/3/4/尾）
for label, pos in [("00_start",0),("01_q1",len(frames)//4),("02_mid",len(frames)//2),
                   ("03_q3",3*len(frames)//4),("04_end",len(frames)-1)]:
    cv2.imwrite(os.path.join(out_dir, label + ".jpg"), frames[pos])

# ORB 相邻帧匹配数
orb = cv2.ORB_create(nfeatures=2000)
bf = cv2.BFMatcher(cv2.NORM_HAMMING)
des_prev = None
cnts = []
for fr in frames:
    g = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
    kp, des = orb.detectAndCompute(g, None)
    if des_prev is not None and des is not None:
        matches = bf.knnMatch(des_prev, des, k=2)
        good = [m for m, n in matches if m.distance < 0.75 * n.distance]
        cnts.append(len(good))
    des_prev = des

print("\n=== ORB 相邻帧匹配数（%d 对）===" % len(cnts))
if cnts:
    print("最小: %d" % min(cnts))
    print("最大: %d" % max(cnts))
    print("平均: %.0f" % np.mean(cnts))
    print("中位: %.0f" % np.median(cnts))
    print("前10: %s" % cnts[:10])
    low = sum(1 for c in cnts if c < 100)
    print("低于100的对数: %d / %d (%.0f%%)" % (low, len(cnts), 100.0*low/len(cnts)))
