#!/usr/bin/env python3
"""把 ban.mp4 转成 ORB-SLAM3 需要的 TUM 格式（图片 + rgb.txt）。
用法: python /root/video_to_tum_ban.py [step]
step=1 表示逐帧(30fps)，step=2 表示隔一帧(15fps，默认)。"""
import cv2
import os
import sys

video = '/root/ban.mp4'
out = '/root/ban_tum'
step = int(sys.argv[1]) if len(sys.argv) > 1 else 2
os.makedirs(out, exist_ok=True)

cap = cv2.VideoCapture(video)
fps = cap.get(cv2.CAP_PROP_FPS)
print('fps = %.3f, step = %d' % (fps, step))

i = 0
saved = 0
with open(out + '/rgb.txt', 'w') as fout:
    while True:
        ok, frame = cap.read()
        if not ok:
            break
        if i % step == 0:
            name = '%06d.jpg' % saved
            cv2.imwrite(out + '/' + name, frame)
            fout.write('%.6f %s\n' % (i / fps, name))
            saved += 1
        i += 1
cap.release()
print('完成: 读取 %d 帧，输出 %d 张 -> %s' % (i, saved, out))
