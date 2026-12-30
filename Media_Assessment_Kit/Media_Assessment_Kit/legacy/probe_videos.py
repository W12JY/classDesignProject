import cv2, os

BASE = r"F:\三维重建素材"
FILES = [
    "1wangjingyue.mp4",
    "2wangxinzhi.mp4",
    "3lixiaoyu.mp4",
    "4xujian.mp4",
    "5wanzheng.mp4",
]

total = 0
for name in FILES:
    path = os.path.join(BASE, name)
    if not os.path.exists(path):
        print(name, "MISSING")
        continue
    cap = cv2.VideoCapture(path)
    fps = cap.get(cv2.CAP_PROP_FPS)
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    dur = n / fps if fps else 0
    size_mb = os.path.getsize(path) / 1e6
    print(f"{name:22s} {w}x{h}  fps={fps:.1f}  frames={n:5d}  dur={dur:6.1f}s  {size_mb:6.1f}MB")
    cap.release()
    total += n
print("total frames (all 5):", total)
