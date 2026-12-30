# SLAM 对照实验：脚本、轨迹与模型

本目录归档「视觉 SLAM 供料 3DGS」对照实验的核心产物：转换脚本、ORB-SLAM3 关键帧轨迹与训练出的 PLY 模型。

## 文件清单

| 类别 | 文件 | 说明 |
|---|---|---|
| 脚本 | `scripts/slam_to_colmap.py` | SLAM 轨迹 → COLMAP 位姿（核心脚本） |
| 脚本 | `scripts/slam_to_colmap_reflective.py` | 同上，反光近景素材路径版 |
| 脚本 | `scripts/video_to_tum_reflective.py` | 视频 → TUM 格式（图片 + `rgb.txt`） |
| 轨迹 | `trajectory/KeyFrameTrajectory.txt` | ORB-SLAM3 输出的 122 个关键帧位姿 |
| 模型 | `models/SLAM_Feed_Model.ply` | SLAM 供料训练：17,893 高斯，PSNR 30.7 dB |
| 模型 | `models/COLMAP_Compare_Model.ply` | 同批 122 张图 COLMAP 对照：14,352 高斯，PSNR 32.9 dB |
| 模型 | `models/Reflective_Densify_Fail.ply` | 反光近景反面对照：49,444 高斯，PSNR 23.6 dB |

## 实验结论

同一段 `20s.mp4`、同一批 122 张关键帧、同一套 3DGS base 训练参数，仅改变位姿与初始点云来源：

| 供料方式 | 高斯数 | PSNR |
|---|---|---|
| ORB-SLAM3 → COLMAP → 3DGS | 17,893 | 30.7 dB |
| 原生 COLMAP → 3DGS | 14,352 | 32.9 dB |

ORB-SLAM3 轨迹连续、鲁棒性好，但逐帧累计误差使画质略低；在反光近景素材上 SLAM 直接跟丢，对应 densify 模型退化至 23.6 dB。因此项目主线选定 COLMAP，SLAM 保留为对照实验。

## 目录结构

```
SLAM_Essentials/
├── README.md
├── scripts/
│   ├── slam_to_colmap.py
│   ├── slam_to_colmap_reflective.py
│   └── video_to_tum_reflective.py
├── trajectory/
│   └── KeyFrameTrajectory.txt
└── models/
    ├── SLAM_Feed_Model.ply
    ├── COLMAP_Compare_Model.ply
    └── Reflective_Densify_Fail.ply
```
