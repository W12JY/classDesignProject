import cv2, numpy as np, time, json

SRC = r"F:\三维重建素材\video_20261224_143707.mp4"
WORK = r"C:\Users\27775\WorkBuddy\2026-12-02-10-50-56"
OUT = WORK + r"\_long_fast.json"
THUMB = WORK + r"\_long_grid.jpg"

cap = cv2.VideoCapture(SRC)
fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
dur = n / fps
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
print(f"video: {w}x{h} fps={fps} frames={n} dur={dur:.1f}s ({dur/60:.1f}min)", flush=True)

STEP = 2  # one sample every 2 seconds
sample_frames = int(round(fps * STEP))
orb = cv2.ORB_create(800)
bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)

rows, descs = [], []
t0 = time.time()
K = int(dur // STEP)
for j in range(K):
    idx = min(int(j * sample_frames), n - 1)
    cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
    ok, frame = cap.read()
    if not ok:
        rows.append([float(j * STEP), 0, 0, 0, -1]); descs.append(None); continue
    small = cv2.resize(frame, None, fx=0.5, fy=0.5)
    g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    lap = float(cv2.Laplacian(g, cv2.CV_64F).var())
    bright = float(g.mean())
    kp, des = orb.detectAndCompute(g, None)
    good = -1
    if descs and descs[-1] is not None and des is not None and len(descs[-1]) >= 10 and len(des) >= 10:
        m = bf.match(descs[-1], des)
        good = int(sum(1 for mm in m if mm.distance < 64))
    rows.append([float(j * STEP), lap, bright, len(kp) if kp else 0, good])
    descs.append(des)
    if j % 200 == 0:
        print(f"progress {j}/{K} elapsed {time.time()-t0:.0f}s", flush=True)
cap.release()
print(f"decode done {K} samples in {time.time()-t0:.1f}s", flush=True)

def match_gap(a, b):
    if a is None or b is None or len(a) < 10 or len(b) < 10: return 0
    m = bf.match(a, b)
    return int(sum(1 for mm in m if mm.distance < 64))

print("\n=== candidate sampling intervals (for ~300 frames) ===", flush=True)
gaps = {}
for sec in [4, 6, 8, 10, 12, 15, 20, 30]:
    k = sec // STEP
    vals = [match_gap(descs[j-k], descs[j]) for j in range(k, K, k)]
    if not vals: continue
    s = sorted(vals)
    weak = sum(1 for v in vals if v < 15) / len(vals)
    gaps[sec] = {"n": len(vals), "p10": s[int(.1*(len(vals)-1))], "med": s[len(vals)//2],
                 "min": s[0], "weak_ratio": round(weak, 3)}
    print(f"gap={sec:2d}s  frames~{len(vals):3d}  min={s[0]:3d} p10={s[int(.1*(len(vals)-1))]:3d} "
          f"med={s[len(vals)//2]:3d}  weak(<15)={weak*100:.1f}%", flush=True)

print("\n=== per-minute (lap / brightness / orb_pts / match_2s) ===", flush=True)
per_min = []
for m in range(0, K, 30):  # 30 samples = 60s
    c = rows[m:m+30]
    if not c: continue
    gds = [x[4] for x in c if x[4] >= 0]
    row = {"min": m // 30,
           "lap": round(sum(x[1] for x in c)/len(c), 1),
           "bright": round(sum(x[2] for x in c)/len(c), 1),
           "orb": round(sum(x[3] for x in c)/len(c), 0),
           "m2s": round(sum(gds)/len(gds), 0) if gds else None}
    per_min.append(row)
    print(row, flush=True)

json.dump({"dur": dur, "n": n, "fps": fps, "w": w, "h": h, "step": STEP,
           "gaps": gaps, "per_min": per_min, "rows": rows}, open(OUT, "w"))
print("saved", OUT, flush=True)

# dense 40-frame contact sheet
cap2 = cv2.VideoCapture(SRC)
K2, cols = 40, 8
rows_n = (K2 + cols - 1) // cols
TW = 240
TH = int(TW * h / w)
canvas = np.zeros((rows_n * TH, cols * TW, 3), dtype=np.uint8)
for i in range(K2):
    idx = int((i + 0.5) * n / K2)
    cap2.set(cv2.CAP_PROP_POS_FRAMES, idx)
    ok, img = cap2.read()
    if not ok: continue
    th = cv2.resize(img, (TW, TH))
    t = idx / fps
    cv2.putText(th, f"{int(t//60):02d}:{int(t%60):02d}", (5, 18),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 1, cv2.LINE_AA)
    r, c = i // cols, i % cols
    canvas[r*TH:(r+1)*TH, c*TW:(c+1)*TW] = th
cap2.release()
cv2.imwrite(THUMB, canvas, [cv2.IMWRITE_JPEG_QUALITY, 88])
print("saved", THUMB, flush=True)
