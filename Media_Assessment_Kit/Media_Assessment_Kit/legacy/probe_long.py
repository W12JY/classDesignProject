import cv2, os, sys

src = r"F:\三维重建素材\video_20261224_143707.mp4"
out = r"C:\Users\27775\WorkBuddy\2026-12-02-10-50-56\_probe_long.jpg"

cap = cv2.VideoCapture(src)
fps = cap.get(cv2.CAP_PROP_FPS)
n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
fourcc = int(cap.get(cv2.CAP_PROP_FOURCC))
codec = "".join(chr((fourcc >> (8 * i)) & 0xFF) for i in range(4))
dur = n / fps if fps else 0
print(f"size={w}x{h} fps={fps} frames={n} duration={dur:.1f}s ({dur/60:.1f} min) codec={codec}")
print(f"file={os.path.getsize(src)/1e9:.2f} GB  pixels_total={n*w*h/1e12:.2f} T")

# sample 20 thumbnails evenly
K = 20
cols, rows = 5, 4
TH_W = 270
TH_H = int(TH_W * h / w)
canvas = None
import numpy as np
canvas = np.zeros((rows * TH_H, cols * TH_W, 3), dtype=np.uint8)
for i in range(K):
    idx = int((i + 0.5) * n / K)
    cap.set(cv2.CAP_PROP_POS_FRAMES, idx)
    ok, img = cap.read()
    if not ok:
        print("fail read", idx); continue
    th = cv2.resize(img, (TH_W, TH_H))
    # sharpness proxy: variance of Laplacian (on gray)
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    lap = cv2.Laplacian(g, cv2.CV_64F).var()
    t = idx / fps
    cv2.putText(th, f"{int(t//60):02d}:{int(t%60):02d} lap={lap:.0f}", (5, 20),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 1, cv2.LINE_AA)
    r, c = i // cols, i % cols
    canvas[r*TH_H:(r+1)*TH_H, c*TH_W:(c+1)*TH_W] = th
    print(f"t={t:6.1f}s idx={idx} lap_var={lap:.0f}")
cap.release()
cv2.imwrite(out, canvas, [cv2.IMWRITE_JPEG_QUALITY, 88])
print("saved", out)
