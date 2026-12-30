import cv2, numpy as np, time, json

SRC = r"F:\三维重建素材\video_20261224_143707.mp4"
OUT = r"C:\Users\27775\WorkBuddy\2026-12-02-10-50-56\_long_analysis.json"

cap = cv2.VideoCapture(SRC)
fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
step = int(round(fps))  # 1 sample per second
orb = cv2.ORB_create(1000)
bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)

samples = []          # per second: (t, lap, bright, nkp, good_vs_prev1s)
descs = []            # list of descriptors per sample
prev = None
i = 0
t0 = time.time()
total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

while True:
    ok, frame = cap.read()
    if not ok:
        break
    if i % step == 0:
        g = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        lap = float(cv2.Laplacian(g, cv2.CV_64F).var())
        bright = float(g.mean())
        kp, des = orb.detectAndCompute(g, None)
        good = -1
        if prev is not None and des is not None and len(des) >= 10 and len(prev) >= 10:
            m = bf.match(prev, des)
            good = int(sum(1 for mm in m if mm.distance < 64))
        prev = des
        descs.append(des if des is not None else np.zeros((0, 32), dtype=np.uint8))
        samples.append([float(i) / fps, lap, bright, len(kp) if kp else 0, good])
    i += 1
    if i % 3000 == 0:
        print(f"progress {i}/{total} ({i/total*100:.1f}%) elapsed {time.time()-t0:.0f}s", flush=True)

cap.release()
print("decode done", i, "frames in", round(time.time()-t0, 1), "s", flush=True)

def match_gap(des_a, des_b):
    if des_a is None or des_b is None or len(des_a) < 10 or len(des_b) < 10:
        return 0
    m = bf.match(des_a, des_b)
    return int(sum(1 for mm in m if mm.distance < 64))

# emulate candidate sampling intervals for 300 frames
dur = samples[-1][0] if samples else 0
N = len(samples)

def interval_stats(k):
    """match counts between samples k seconds apart"""
    vals = []
    for j in range(k, N, k):
        vals.append(match_gap(descs[j - k], descs[j]))
    if not vals:
        return {}
    vals = sorted(vals)
    return {"n": len(vals), "p10": vals[int(.1*(len(vals)-1))], "median": vals[len(vals)//2], "p90": vals[int(.9*(len(vals)-1))], "min": vals[0], "zero_ratio": sum(1 for v in vals if v < 15)/len(vals)}

for k in [3, 5, 8, 10, 15, 20]:
    s = interval_stats(k)
    print(f"gap={k}s  n={s.get('n')}  min={s.get('min')} p10={s.get('p10')} med={s.get('median')} p90={s.get('p90')}  weak(<15)={s.get('zero_ratio',0)*100:.1f}%", flush=True)

# per-minute summary
print("\n=== per-minute summary (lap mean, bright, orb_pts, match_1s mean) ===", flush=True)
per_min = []
for m in range(0, N, 60):
    chunk = samples[m:m+60]
    laps = [c[1] for c in chunk]; brs = [c[2] for c in chunk]
    pts = [c[3] for c in chunk]; gds = [c[4] for c in chunk if c[4] >= 0]
    row = {"min": m // 60, "lap": round(sum(laps)/len(laps), 1), "bright": round(sum(brs)/len(brs), 1),
           "orb": round(sum(pts)/len(pts), 0), "m1s": round(sum(gds)/len(gds), 0) if gds else None}
    per_min.append(row)
    print(row, flush=True)

json.dump({"dur": dur, "n_samples": N, "per_min": per_min, "samples": samples}, open(OUT, "w"))
print("saved", OUT, flush=True)
