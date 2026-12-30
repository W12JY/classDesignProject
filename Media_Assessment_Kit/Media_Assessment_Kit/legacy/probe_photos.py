import cv2, os, glob, json, numpy as np

D = r'F:\三维重建素材\高清照片整屋'
OUT = r'C:\Users\27775\WorkBuddy\2026-12-02-10-50-56'
fs = sorted(glob.glob(os.path.join(D, '*.jpg')))
N = len(fs)

def load(p):
    raw = open(p, 'rb').read()
    return cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)

# ---- 全片质量指标（缩到 480 长边再算，快且与历史口径一致）----
orb = cv2.ORB_create(nfeatures=2000)
stats = []
for i, p in enumerate(fs):
    im = load(p)
    h, w = im.shape[:2]
    s = 480.0 / max(h, w)
    small = cv2.resize(im, (int(w*s), int(h*s)))
    g = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    lap = cv2.Laplacian(g, cv2.CV_64F).var()
    kp = orb.detect(g, None)
    stats.append({'i': i, 'name': os.path.basename(p), 'w': w, 'h': h,
                  'lap': round(float(lap), 1), 'orb': len(kp),
                  'bright': round(float(g.mean()), 1)})

laps = [s['lap'] for s in stats]; orbs = [s['orb'] for s in stats]
print('lap  min/med/max:', min(laps), round(float(np.median(laps)),1), max(laps))
print('orb  min/med/max:', min(orbs), round(float(np.median(orbs)),1), max(orbs))
print('bright range:', min(s['bright'] for s in stats), max(s['bright'] for s in stats))
print('weak lap<50:', sum(1 for x in laps if x < 50), ' weak orb<600:', sum(1 for x in orbs if x < 600))

# ---- 相邻帧匹配（按 1/2/4 张间隔，模拟视差节奏）----
for step in [1, 2, 4, 8]:
    pairs = 0; good = 0; vals = []
    for i in range(0, N-step, max(1, step)):
        a = load(fs[i]); b = load(fs[i+step])
        sa, sb = 480.0/max(a.shape[:2]), 480.0/max(b.shape[:2])
        ga = cv2.cvtColor(cv2.resize(a, (int(a.shape[1]*sa), int(a.shape[0]*sa))), cv2.COLOR_BGR2GRAY)
        gb = cv2.cvtColor(cv2.resize(b, (int(b.shape[1]*sb), int(b.shape[0]*sb))), cv2.COLOR_BGR2GRAY)
        k1, d1 = orb.detectAndCompute(ga, None); k2, d2 = orb.detectAndCompute(gb, None)
        if d1 is None or d2 is None: continue
        m = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(d1, d2, k=2)
        good_m = [x for x, y in m if x.distance < 0.75*y.distance]
        pairs += 1; vals.append(len(good_m))
        if len(good_m) < 15: good += 1
    print(f'step={step}: pairs={pairs} med_good={int(np.median(vals)) if vals else 0} weak={good} ({good/max(pairs,1)*100:.1f}%)')

# ---- 缩略图网格 6x4 ----
idxs = [int(round(x)) for x in np.linspace(0, N-1, 24)]
TW, TH = 260, 150
grid = np.full((4*TH, 6*TW, 3), 235, dtype=np.uint8)
for k, i in enumerate(idxs):
    im = load(fs[i]); h, w = im.shape[:2]
    s = min(TW/w, TH/h)
    r = cv2.resize(im, (int(w*s), int(h*s)))
    y0, x0 = (k//6)*TH, (k%6)*TW
    yy, xx = (TH-r.shape[0])//2, (TW-r.shape[1])//2
    grid[y0+yy:y0+yy+r.shape[0], x0+xx:x0+xx+r.shape[1]] = r
    cv2.putText(grid, f'{i:03d}', (x0+5, y0+18), cv2.FONT_HERSHEY_SIMPLEX, .5, (0,0,220), 1, cv2.LINE_AA)
cv2.imwrite(os.path.join(OUT, '_photos_grid.jpg'), grid, [cv2.IMWRITE_JPEG_QUALITY, 88])
json.dump(stats, open(os.path.join(OUT, '_photos_stats.json'), 'w'), ensure_ascii=False)
print('grid saved')
