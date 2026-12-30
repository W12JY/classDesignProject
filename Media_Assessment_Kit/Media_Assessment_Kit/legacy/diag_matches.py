import sqlite3, struct

c = sqlite3.connect('/root/dorm_all/database.db')

# 看 two_view_geometries 表结构
cols = [r[1] for r in c.execute("PRAGMA table_info(two_view_geometries)").fetchall()]
print("columns:", cols)

# data blob 前 8 字节 = uint64 内点数
inliers = []
for (blob,) in c.execute("SELECT data FROM two_view_geometries").fetchall():
    if blob and len(blob) >= 8:
        n = struct.unpack('<Q', blob[:8])[0]
        inliers.append(n)

inliers.sort()
N = len(inliers)
def pct(p):
    return inliers[min(int(N*p), N-1)] if N else 0
print("pairs:", N)
print("min / p10 / p25 / median / p75 / p90 / max:",
      inliers[0], pct(.10), pct(.25), pct(.50), pct(.75), pct(.90), inliers[-1])

# 有多少对的内点数 >= 常见阈值
for th in [8, 15, 20, 30, 50, 100]:
    cnt = sum(1 for x in inliers if x >= th)
    print(f"inliers >= {th:3d}: {cnt:6d} pairs ({cnt/N*100:.1f}%)")

# 相机内参表
print("--- cameras ---")
for row in c.execute("SELECT * FROM cameras").fetchall():
    print(row)
