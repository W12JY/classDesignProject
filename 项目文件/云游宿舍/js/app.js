/* ===================================================
   云游宿舍 · Dorm Tour
   高斯泼溅 + 3D 标注 + 本地存储
   =================================================== */
(function () {
  "use strict";

  const THREE = window.THREE;
  const OrbitControls = window.OrbitControls;
  const Spark = window.Spark;

  /* ---------------- 基础工具 ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.prototype.slice.call(r.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  // 角度绕回 -180～180，键盘一下一下拧不会越拧越大
  const wrapDeg = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
  const uid = () => Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3);
  const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
  const COLORS = ["#4fd1c5", "#f5c56b", "#f08a7c", "#a78bfa", "#7dd3a0", "#7fb8f0"];
  // 用户输入（报修描述、留言等）拼进 HTML 前先转义，避免把标签当结构渲染
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let toastTimer = null;
  function toast(msg, kind, dur) {
    const el = $("#toast");
    const cls = kind === "err" ? " err" : kind === "warn" ? " warn" : "";
    el.textContent = msg;
    el.className = "toast show" + cls;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = "toast" + cls; }, dur || 2600);
  }

  const loadingEl = $("#loading"), loadingText = $("#loadingText"), loadingBar = $("#loadingBar");
  function showLoading(text) {
    loadingText.textContent = text || "正在加载…";
    loadingBar.style.width = "0%";
    loadingEl.classList.remove("hidden");
  }
  function setLoadingProgress(p) { loadingBar.style.width = Math.round(clamp(p, 0, 1) * 100) + "%"; }
  function hideLoading() { loadingEl.classList.add("hidden"); }

  /* ---------------- PLY 分析：包围盒 + 水平校正 ---------------- */
  // 扫描导出的 .ply 常夹着几十个飞到很远的噪点，会把包围盒撑大十几倍：
  // 房间被缩成一个点、镜头飞到屋外、视高和碰撞范围全部算错。
  // 这里直接读二进制头，按 1%～99% 分位数取「真正有内容的那块」。

  // 3×3 对称矩阵的最小特征向量（Jacobi 旋转，无依赖，几十行就够）
  function smallestEigenvector(m) {
    const a = [[m[0], m[1], m[2]], [m[1], m[3], m[4]], [m[2], m[4], m[5]]];
    const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    for (let sweep = 0; sweep < 32; sweep++) {
      const off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
      if (off < 1e-13) break;
      for (let p = 0; p < 3; p++) {
        for (let q = p + 1; q < 3; q++) {
          if (Math.abs(a[p][q]) < 1e-16) continue;
          const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
          const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1), s = t * c;
          for (let i = 0; i < 3; i++) {
            const aip = a[i][p], aiq = a[i][q];
            a[i][p] = c * aip - s * aiq;
            a[i][q] = s * aip + c * aiq;
          }
          for (let i = 0; i < 3; i++) {
            const api = a[p][i], aqi = a[q][i];
            a[p][i] = c * api - s * aqi;
            a[q][i] = s * api + c * aqi;
          }
          for (let i = 0; i < 3; i++) {
            const vip = v[i][p], viq = v[i][q];
            v[i][p] = c * vip - s * viq;
            v[i][q] = s * vip + c * viq;
          }
        }
      }
    }
    let best = 0;
    for (let i = 1; i < 3; i++) if (a[i][i] < a[best][best]) best = i;
    return [v[0][best], v[1][best], v[2][best]];
  }

  function plyRobustBox(bytes) {
    try {
      const limit = Math.min(bytes.length, 262144);
      const lines = [];
      let p = 0, bodyStart = -1;
      while (p < limit) {
        let q = p;
        while (q < limit && bytes[q] !== 0x0a) q++;
        if (q >= limit) break;
        let line = "";
        for (let i = p; i < q; i++) line += String.fromCharCode(bytes[i]);
        line = line.replace(/\r/g, "").trim();
        lines.push(line);
        p = q + 1;
        if (line === "end_header") { bodyStart = p; break; }
      }
      if (bodyStart < 0) return null;

      let format = "", count = 0, inVertex = false;
      const props = [];
      for (const line of lines) {
        const t = line.split(/\s+/);
        if (t[0] === "format") format = t[1];
        else if (t[0] === "element") {
          inVertex = t[1] === "vertex";
          if (inVertex) count = parseInt(t[2], 10) || 0;
        } else if (t[0] === "property" && inVertex) {
          if (t[1] === "list") return null;
          props.push([t[1], t[2]]);
        }
      }
      if (!count || !props.length) return null;

      const propNames = {};
      for (let pi = 0; pi < props.length; pi++) propNames[props[pi][1]] = pi;
      if (propNames.x === undefined || propNames.y === undefined || propNames.z === undefined) return null;

      let shRestCount = 0;
      for (let pi = 0; pi < props.length; pi++) {
        if (/^f_rest_\d+$/.test(props[pi][1])) shRestCount++;
      }
      const shDegree = shRestCount >= 45 ? 3 : shRestCount >= 24 ? 2 : shRestCount >= 9 ? 1 : 0;
      const is3DGS = propNames.f_dc_0 !== undefined || propNames.opacity !== undefined || propNames.scale_0 !== undefined;

      let xs, ys, zs, radii = null, k = 0, hdrColors = 0, sampledTotal = 0;
      const fmin = [Infinity, Infinity, Infinity], fmax = [-Infinity, -Infinity, -Infinity];
      const SH_C0 = 0.28209479177387814;

      if (format === "ascii") {
        const textBody = new TextDecoder("utf-8").decode(bytes.subarray(bodyStart));
        const rawLines = textBody.split(/\r?\n/);
        const total = Math.min(count, rawLines.length);
        const step = Math.max(1, Math.floor(total / 240000));
        const m = Math.ceil(total / step);
        xs = new Float32Array(m); ys = new Float32Array(m); zs = new Float32Array(m);
        if (propNames.scale_0 !== undefined) radii = new Float32Array(m);
        const ix = propNames.x, iy = propNames.y, iz = propNames.z, is0 = propNames.scale_0;
        const idc0 = propNames.f_dc_0, idc1 = propNames.f_dc_1, idc2 = propNames.f_dc_2;
        for (let i = 0, row = 0; i < rawLines.length && row < count; i++) {
          const ln = rawLines[i].trim();
          if (!ln) continue;
          if (row % step === 0) {
            const cols = ln.split(/\s+/);
            const x = parseFloat(cols[ix]), y = parseFloat(cols[iy]), z = parseFloat(cols[iz]);
            if (isFinite(x) && isFinite(y) && isFinite(z) && k < m) {
              xs[k] = x; ys[k] = y; zs[k] = z;
              if (radii && is0 !== undefined) radii[k] = Math.exp(parseFloat(cols[is0]) || 0);
              if (idc0 !== undefined && idc1 !== undefined && idc2 !== undefined) {
                const r0 = 0.5 + SH_C0 * parseFloat(cols[idc0]);
                const g0 = 0.5 + SH_C0 * parseFloat(cols[idc1]);
                const b0 = 0.5 + SH_C0 * parseFloat(cols[idc2]);
                if (r0 < 0 || r0 > 1 || g0 < 0 || g0 > 1 || b0 < 0 || b0 > 1) hdrColors++;
              }
              sampledTotal++;
              k++;
              fmin[0] = Math.min(fmin[0], x); fmax[0] = Math.max(fmax[0], x);
              fmin[1] = Math.min(fmin[1], y); fmax[1] = Math.max(fmax[1], y);
              fmin[2] = Math.min(fmin[2], z); fmax[2] = Math.max(fmax[2], z);
            }
          }
          row++;
        }
      } else {
        const le = format !== "binary_big_endian";
        const SZ = {
          char: 1, int8: 1, uchar: 1, uint8: 1,
          short: 2, int16: 2, ushort: 2, uint16: 2,
          int: 4, int32: 4, uint: 4, uint32: 4,
          float: 4, float32: 4, double: 8, float64: 8
        };
        const off = {}, typ = {};
        let stride = 0;
        for (const [ty, nm] of props) {
          const s = SZ[ty];
          if (!s) return null;
          off[nm] = stride; typ[nm] = ty; stride += s;
        }
        const dv = new DataView(bytes.buffer, bytes.byteOffset + bodyStart, bytes.length - bodyStart);
        if (stride <= 0 || dv.byteLength < stride) return null;
        const readProp = (base, nm) => {
          const o = base + off[nm], ty = typ[nm];
          if (ty === "float" || ty === "float32") return dv.getFloat32(o, le);
          if (ty === "double" || ty === "float64") return dv.getFloat64(o, le);
          if (ty === "uchar" || ty === "uint8") return dv.getUint8(o);
          if (ty === "char" || ty === "int8") return dv.getInt8(o);
          if (ty === "ushort" || ty === "uint16") return dv.getUint16(o, le);
          if (ty === "short" || ty === "int16") return dv.getInt16(o, le);
          if (ty === "uint" || ty === "uint32") return dv.getUint32(o, le);
          return dv.getInt32(o, le);
        };
        const total = Math.min(count, Math.floor(dv.byteLength / stride));
        const step = Math.max(1, Math.floor(total / 240000));
        const m = Math.ceil(total / step);
        xs = new Float32Array(m); ys = new Float32Array(m); zs = new Float32Array(m);
        if (off.scale_0 !== undefined) radii = new Float32Array(m);
        const hasDc = off.f_dc_0 !== undefined && off.f_dc_1 !== undefined && off.f_dc_2 !== undefined;
        for (let i = 0; i < total; i += step) {
          const base = i * stride;
          const x = readProp(base, "x");
          const y = readProp(base, "y");
          const z = readProp(base, "z");
          if (!isFinite(x) || !isFinite(y) || !isFinite(z)) continue;
          xs[k] = x; ys[k] = y; zs[k] = z;
          if (radii) radii[k] = Math.exp(readProp(base, "scale_0"));
          if (hasDc) {
            const r0 = 0.5 + SH_C0 * readProp(base, "f_dc_0");
            const g0 = 0.5 + SH_C0 * readProp(base, "f_dc_1");
            const b0 = 0.5 + SH_C0 * readProp(base, "f_dc_2");
            if (r0 < 0 || r0 > 1 || g0 < 0 || g0 > 1 || b0 < 0 || b0 > 1) hdrColors++;
          }
          sampledTotal++;
          k++;
          fmin[0] = Math.min(fmin[0], x); fmax[0] = Math.max(fmax[0], x);
          fmin[1] = Math.min(fmin[1], y); fmax[1] = Math.max(fmax[1], y);
          fmin[2] = Math.min(fmin[2], z); fmax[2] = Math.max(fmax[2], z);
        }
      }
      if (k < 8) return null;
      const meta = {
        format, vertexCount: count, shDegree, is3DGS,
        hdrRatio: sampledTotal > 0 ? hdrColors / sampledTotal : 0
      };

      // 分位数（复制出来排序，避免打乱原数组）
      function pct(a, n, q) {
        const c = new Float32Array(n);
        c.set(a.subarray(0, n));
        c.sort();
        return c[clampI(Math.round(q * (n - 1)), 0, n - 1)];
      }
      const lo = [pct(xs, k, 0.01), pct(ys, k, 0.01), pct(zs, k, 0.01)];
      const hi = [pct(xs, k, 0.99), pct(ys, k, 0.99), pct(zs, k, 0.99)];

      const full = new THREE.Box3(new THREE.Vector3().fromArray(fmin), new THREE.Vector3().fromArray(fmax));
      const core = new THREE.Box3(new THREE.Vector3().fromArray(lo), new THREE.Vector3().fromArray(hi));
      if (core.isEmpty()) return null;
      // 分位数盒子万一退化（例如整场只有一个平面），退回完整盒子
      const cs0 = core.getSize(new THREE.Vector3());
      if (Math.max(cs0.x, cs0.y, cs0.z) < 1e-6) return null;

      // —— 自动水平校正 ——
      // 扫描时手机拿歪了十几度，整间屋子在画面里就是斜的。
      // 房间的本质是一摞「水平面」：地板、床板、桌面、天花板——
      // 所以竖直方向 = 点数最集中的那个平面的法线。
      // 这里征集三个候选方向，再按「转完之后水平面有多锋利、房间是不是扁的」打分选优：
      //   ① RANSAC 找出的最大平面（多数情况下就是地板）
      //   ② 点云方差最小的主轴（老办法，兜底）
      //   ③ 模型自己的 +Y（完全不转）
      // 只用一种方法都不稳：房间不是严格的立方体，床和柜子会把主轴带偏。
      const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
      const kept = [];
      for (let i = 0; i < k; i++) {
        if (xs[i] >= lo[0] && xs[i] <= hi[0] && ys[i] >= lo[1] && ys[i] <= hi[1] && zs[i] >= lo[2] && zs[i] <= hi[2]) kept.push(i);
      }
      if (kept.length < 64) return null;

      const sampStep = Math.max(1, Math.floor(kept.length / 8000));
      const samp = [];
      for (let i = 0; i < kept.length; i += sampStep) samp.push(kept[i]);
      const sn = samp.length;
      const v3 = new THREE.Vector3();

      // ① RANSAC：找出「最平」的那片大面积平面 —— 一间屋的地板
      // 屋里有一堆互相平行的面（地板、床板、桌面、天花板），
      // 所以不能只比「内点多」，要比「卡得很紧时还剩多少内点」：
      // 真地板是平的，阈值收紧几乎不掉点；把地板和床板混在一起的假平面会被筛掉。
      let planeUp = null;
      {
        const thr = diag * 0.008;
        const tight = thr * 0.5;
        // 固定种子的伪随机：同一个文件每次算出来的角度必须一样，
        // 不然今天平、明天歪，用户会以为程序坏了
        let seed = 20261214;
        const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
        const found = [];
        for (let it = 0; it < 900; it++) {
          const ia = samp[(rnd() * sn) | 0];
          const ib = samp[(rnd() * sn) | 0];
          const ic = samp[(rnd() * sn) | 0];
          if (ia === ib || ib === ic || ia === ic) continue;
          const ux = xs[ib] - xs[ia], uy = ys[ib] - ys[ia], uz = zs[ib] - zs[ia];
          const wx = xs[ic] - xs[ia], wy = ys[ic] - ys[ia], wz = zs[ic] - zs[ia];
          let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
          const L = Math.hypot(nx, ny, nz);
          if (L < 1e-9) continue;
          nx /= L; ny /= L; nz /= L;
          const d0 = -(nx * xs[ia] + ny * ys[ia] + nz * zs[ia]);
          let cnt = 0;
          for (let i = 0; i < sn; i++) {
            const j = samp[i];
            if (Math.abs(nx * xs[j] + ny * ys[j] + nz * zs[j] + d0) < thr) cnt++;
          }
          found.push({ cnt, n: [nx, ny, nz], d: d0 });
        }
        found.sort((a, b) => b.cnt - a.cnt);

        // 先粗去重，挑出十来片互不相同的平面
        const cand = [];
        for (const f of found) {
          if (f.cnt < sn * 0.03) break;
          let dup = false;
          for (const c of cand) {
            const dot = f.n[0] * c.n[0] + f.n[1] * c.n[1] + f.n[2] * c.n[2];
            if (Math.abs(dot) > 0.995 && Math.abs(Math.abs(f.d) - Math.abs(c.d)) < thr * 3) { dup = true; break; }
          }
          if (!dup) cand.push(f);
          if (cand.length >= 10) break;
        }

        // 每片反复用内点做最小二乘，法线才收敛到真值
        let best = null;
        for (const f of cand) {
          let nv = f.n, d = f.d;
          for (let pass = 0; pass < 3; pass++) {
            let mx = 0, my = 0, mz = 0, cnt = 0;
            for (let i = 0; i < sn; i++) {
              const j = samp[i];
              if (Math.abs(nv[0] * xs[j] + nv[1] * ys[j] + nv[2] * zs[j] + d) < thr) {
                mx += xs[j]; my += ys[j]; mz += zs[j]; cnt++;
              }
            }
            if (cnt < 64) break;
            mx /= cnt; my /= cnt; mz /= cnt;
            let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
            for (let i = 0; i < sn; i++) {
              const j = samp[i];
              if (Math.abs(nv[0] * xs[j] + nv[1] * ys[j] + nv[2] * zs[j] + d) >= thr) continue;
              const dx = xs[j] - mx, dy = ys[j] - my, dz = zs[j] - mz;
              cxx += dx * dx; cxy += dx * dy; cxz += dx * dz;
              cyy += dy * dy; cyz += dy * dz; czz += dz * dz;
            }
            nv = smallestEigenvector([cxx, cxy, cxz, cyy, cyz, czz]);
            d = -(nv[0] * mx + nv[1] * my + nv[2] * mz);
          }
          let tightCnt = 0;
          for (let i = 0; i < sn; i++) {
            const j = samp[i];
            if (Math.abs(nv[0] * xs[j] + nv[1] * ys[j] + nv[2] * zs[j] + d) < tight) tightCnt++;
          }
          const tiltDeg = Math.acos(clamp(Math.abs(nv[1]), 0, 1)) * 180 / Math.PI;
          if (tiltDeg > 55) continue;      // 转过 55° 基本是「把墙当地板」，不认
          if (!best || tightCnt > best.tight) best = { n: nv, d, tight: tightCnt, tilt: tiltDeg };
        }

        if (best && best.tight > sn * 0.04) {
          // 地板应该在「下面」：法线朝向点数多的那一侧
          let above = 0;
          for (let i = 0; i < sn; i++) {
            const j = samp[i];
            if (best.n[0] * xs[j] + best.n[1] * ys[j] + best.n[2] * zs[j] + best.d > 0) above++;
          }
          planeUp = above >= sn * 0.5 ? best.n : [-best.n[0], -best.n[1], -best.n[2]];
        }
      }

      // ② 兜底：点云方差最小的主轴
      let pcaUp = null;
      {
        let mx = 0, my = 0, mz = 0;
        for (let i = 0; i < sn; i++) { const j = samp[i]; mx += xs[j]; my += ys[j]; mz += zs[j]; }
        mx /= sn; my /= sn; mz /= sn;
        let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
        for (let i = 0; i < sn; i++) {
          const j = samp[i];
          const dx = xs[j] - mx, dy = ys[j] - my, dz = zs[j] - mz;
          cxx += dx * dx; cxy += dx * dy; cxz += dx * dz;
          cyy += dy * dy; cyz += dy * dz; czz += dz * dz;
        }
        pcaUp = smallestEigenvector([cxx, cxy, cxz, cyy, cyz, czz]);
      }

      const upSrc = planeUp || pcaUp || [0, 1, 0];
      let ux = upSrc[0], uy = upSrc[1], uz = upSrc[2];
      {
        const L = Math.hypot(ux, uy, uz) || 1;
        ux /= L; uy /= L; uz /= L;
        // 只消除倾斜、不翻上下：和模型自身 +Y 同侧，
        // 「是不是上下颠倒」仍然交给「上下翻转」那个开关
        if (uy < 0) { ux = -ux; uy = -uy; uz = -uz; }
      }
      const tilt = Math.acos(clamp(uy, -1, 1)) * 180 / Math.PI;
      let levelQ = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(ux, uy, uz), new THREE.Vector3(0, 1, 0)
      );
      let yawApplied = false;


      // ③ 水平旋转对齐：让四面墙跟 X / Z 轴平行（最小面积包围矩形）
      {
        let area0 = Infinity, bestA = Infinity, bestDeg = 0;
        for (let deg = 0; deg < 90; deg += 1.5) {
          const a = THREE.MathUtils.degToRad(deg);
          const ca = Math.cos(a), sa = Math.sin(a);
          let u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity;
          for (let i = 0; i < sn; i++) {
            const j = samp[i];
            v3.set(xs[j], ys[j], zs[j]).applyQuaternion(levelQ);
            const uu = v3.x * ca + v3.z * sa;
            const ww = -v3.x * sa + v3.z * ca;
            if (uu < u0) u0 = uu; if (uu > u1) u1 = uu;
            if (ww < w0) w0 = ww; if (ww > w1) w1 = ww;
          }
          const area = (u1 - u0) * (w1 - w0);
          if (deg === 0) area0 = area;
          if (area < bestA) { bestA = area; bestDeg = deg; }
        }
        if (bestA < area0 * 0.97) {
          const qy = new THREE.Quaternion().setFromAxisAngle(
            new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(bestDeg)
          );
          levelQ = qy.multiply(levelQ);
          yawApplied = true;
        }
      }

      // 完全没动过就存 null，省得白算一遍矩阵
      const level = tilt > 0.8 || yawApplied ? levelQ.toArray() : null;
      if (!level) levelQ = new THREE.Quaternion();

      // 水平校正后的包围盒（不然旋转 35° 会让竖直范围凭空变大，视高就飘了）
      let box = core;
      {
        const v = new THREE.Vector3();
        const lx = new Float32Array(k), ly = new Float32Array(k), lz = new Float32Array(k);
        for (let i = 0; i < k; i++) {
          v.set(xs[i], ys[i], zs[i]).applyQuaternion(levelQ);
          lx[i] = v.x; ly[i] = v.y; lz[i] = v.z;
        }
        box = new THREE.Box3(
          new THREE.Vector3(pct(lx, k, 0.01), pct(ly, k, 0.01), pct(lz, k, 0.01)),
          new THREE.Vector3(pct(lx, k, 0.99), pct(ly, k, 0.99), pct(lz, k, 0.99))
        );
      }
      const cs = box.getSize(new THREE.Vector3());
      if (Math.max(cs.x, cs.y, cs.z) < 1e-6) return null;

      // 探针点（模型原始坐标，最多 12000 个）：之后调缩放/旋转/翻转时，
      // 直接把这批点变换一遍求包围盒，比「包围盒角点乘矩阵」准得多；
      // 点数也给「智能排床位」用（点太少就看不出床板在哪）。
      const probe = [];
      const pool = kept.length >= 64 ? kept : null;
      const pn = pool ? pool.length : k;
      const pstep = Math.max(1, Math.floor(pn / 12000));
      for (let i = 0; i < pn; i += pstep) {
        const j = pool ? pool[i] : i;
        probe.push(xs[j], ys[j], zs[j]);
      }

      // 泼溅点的典型半径（本地单位），用来决定「离墙多近才不会糊成一片」
      let radius = 0;
      if (radii) {
        const rp = new Float32Array(k);
        rp.set(radii.subarray(0, k));
        rp.sort();
        radius = rp[clampI(Math.round(0.5 * (k - 1)), 0, k - 1)] || 0;
      }
      return {
        box, full, radius, level, tilt, meta,
        samples: new Float32Array(probe),
        trimmed: full.getSize(new THREE.Vector3()).length() > cs.length() * 1.6
      };
    } catch (e) {
      return null;
    }
  }
  const clampI = (v, a, b) => (v < a ? a : v > b ? b : v);

  /* ---------------- 存储 ---------------- */
  const LS_KEY = "dormtour.v1";
  let store = { scenes: [], currentId: "demo" };

  function loadStore() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const obj = JSON.parse(raw);
      if (obj && Array.isArray(obj.scenes)) store = obj;
    } catch (e) { /* 忽略损坏的存档 */ }
  }
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(LS_KEY, JSON.stringify(store)); }
      catch (e) { toast("本地存储空间不足，建议少放照片或导出备份", "err"); }
    }, 240);
  }

  let dbPromise = null;
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((res, rej) => {
        const req = indexedDB.open("dormtour-files", 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains("files")) d.createObjectStore("files");
        };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
      });
    }
    return dbPromise;
  }
  function idb(mode, fn) {
    return db().then((d) => new Promise((res, rej) => {
      const tx = d.transaction("files", mode);
      const out = fn(tx.objectStore("files"));
      tx.oncomplete = () => res(out && out.result);
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    }));
  }
  const idbPut = (k, v) => idb("readwrite", (s) => s.put(v, k)).catch(() => {});
  const idbGet = (k) => idb("readonly", (s) => s.get(k)).catch(() => null);
  const idbDel = (k) => idb("readwrite", (s) => s.delete(k)).catch(() => {});

  /* ---------------- 三维场景 ---------------- */
  const canvas = $("#view");
  const markerLayer = $("#markerLayer");

  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: false, alpha: false, powerPreference: "high-performance"
  });
  let viewCssW = Math.max(1, window.innerWidth);
  let viewCssH = Math.max(1, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3));
  renderer.setSize(viewCssW, viewCssH, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070a0d);

  const camera = new THREE.PerspectiveCamera(64, viewCssW / viewCssH, 0.02, 600);
  camera.position.set(0, 1.6, 2.2);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.62;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.7;
  controls.screenSpacePanning = true;
  controls.minDistance = 0.08;
  controls.maxDistance = 60;
  controls.maxPolarAngle = Math.PI * 0.97;
  controls.autoRotateSpeed = 0.75;

  // 高保真 3DGS 渲染器：
  // 1) accumExtSplats: true 开启全精度扩展浮点管线（32 位坐标 + 16 位无截断浮点色彩/透明度/尺度 + 32 位四元数），
  //    彻底根除默认 PackedSplats 16 字节整数压缩造成的色彩截断失真、7-bit 低透明细节丢失与坐标抖动；
  // 2) preBlurAmount: 0.10 还原 3DGS 训练时的亚像素 EWA 协方差核（不衰减细小点透明度，同时消除极薄高斯侧面退化闪烁）；
  // 3) maxStdDev: √8 平滑融合大尺度顶面环境高斯，避免硬切椭圆边界。
  const BASE_PRE_BLUR = 0.02;
  const sparkRenderer = new Spark.SparkRenderer({
    renderer,
    accumExtSplats: true,
    preBlurAmount: BASE_PRE_BLUR,
    blurAmount: 0,
    maxStdDev: Math.sqrt(8),
    sortRadial: true
  });
  scene.add(sparkRenderer);

  /* ---------------- WebGL2 16 位浮点混合 + FidelityFX CAS 自适应锐化管线 ---------------- */
  // 3DGS 单像素常由几十~上百层半透明高斯 α 混合叠加：
  // - 先渲染到 RGBA16F（半精度浮点）离屏帧缓冲，消除默认 8-bit 画布逐层混合的舍入灰雾与高光硬截断；
  // - 再以单三角形全屏通道执行 AMD FidelityFX CAS（对比度自适应锐化）+ 亮部软肩高光保护：
  //   在木纹/织物/书本等低对比半透明叠加区恢复锐利纹理，在高对比边缘与白墙亮部自动抑制过冲，零白边、零过曝；
  // - 关闭清晰增强（uSharpness = 0）时严格按 1:1 原始色彩输出源 .ply 画面。
  const postPipeline = (function initPostPipeline() {
    try {
      const gl = renderer.getContext();
      if (!gl || typeof WebGL2RenderingContext === "undefined" || !(gl instanceof WebGL2RenderingContext)) return null;
      const canFloat = !!gl.getExtension("EXT_color_buffer_float");
      const maxTex = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096);
      const dbSize = renderer.getDrawingBufferSize(new THREE.Vector2());
      const initW = clamp(Math.round(dbSize.x) || viewCssW, 1, maxTex);
      const initH = clamp(Math.round(dbSize.y) || viewCssH, 1, maxTex);
      const rtOpts = {
        format: THREE.RGBAFormat,
        type: canFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        colorSpace: THREE.SRGBColorSpace,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false
      };
      if (!canFloat) rtOpts.internalFormat = "RGBA8";
      const target = new THREE.WebGLRenderTarget(initW, initH, rtOpts);
      // 保持与屏幕直出完全一致的原生 sRGB 混合语义（兼容 SparkRenderer 与示例房间材质）
      target.isXRRenderTarget = true;

      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
      const mat = new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        depthTest: false,
        depthWrite: false,
        uniforms: {
          tDiffuse: { value: target.texture },
          uSharpness: { value: 0.65 },
          uFloatHdr: { value: canFloat ? 1.0 : 0.0 }
        },
        vertexShader: [
          "precision highp float;",
          "in vec3 position;",
          "void main() {",
          "  gl_Position = vec4(position.xy, 0.0, 1.0);",
          "}"
        ].join("\n"),
        fragmentShader: [
          "precision highp float;",
          "uniform sampler2D tDiffuse;",
          "uniform float uSharpness;",
          "uniform float uFloatHdr;",
          "out vec4 fragColor;",
          "",
          "vec3 softShoulder(vec3 c) {",
          "  c = max(c, vec3(0.0));",
          "  if (uFloatHdr < 0.5) return min(c, vec3(1.0));",
          "  const float knee = 0.92;",
          "  const float head = 1.0 - knee;",
          "  vec3 over = max(c - vec3(knee), vec3(0.0));",
          "  return min(c, vec3(knee)) + (head * over) / (vec3(head) + over);",
          "}",
          "",
          "float recLuma(vec3 c) {",
          "  return dot(c, vec3(0.2126, 0.7152, 0.0722));",
          "}",
          "",
          "void main() {",
          "  ivec2 sz = textureSize(tDiffuse, 0);",
          "  ivec2 maxPx = max(sz - ivec2(1), ivec2(0));",
          "  ivec2 px = clamp(ivec2(gl_FragCoord.xy), ivec2(0), maxPx);",
          "  vec3 rawE = texelFetch(tDiffuse, px, 0).rgb;",
          "  if (uSharpness <= 0.001) {",
          "    fragColor = vec4(clamp(rawE, 0.0, 1.0), 1.0);",
          "    return;",
          "  }",
          "  vec3 a = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2(-1, -1), ivec2(0), maxPx), 0).rgb);",
          "  vec3 b = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 0, -1), ivec2(0), maxPx), 0).rgb);",
          "  vec3 c = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 1, -1), ivec2(0), maxPx), 0).rgb);",
          "  vec3 d = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2(-1,  0), ivec2(0), maxPx), 0).rgb);",
          "  vec3 e = softShoulder(rawE);",
          "  vec3 f = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 1,  0), ivec2(0), maxPx), 0).rgb);",
          "  vec3 g = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2(-1,  1), ivec2(0), maxPx), 0).rgb);",
          "  vec3 h = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 0,  1), ivec2(0), maxPx), 0).rgb);",
          "  vec3 i = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 1,  1), ivec2(0), maxPx), 0).rgb);",
          "",
          "  float la = recLuma(a), lb = recLuma(b), lc = recLuma(c);",
          "  float ld = recLuma(d), le = recLuma(e), lf = recLuma(f);",
          "  float lg = recLuma(g), lh = recLuma(h), li = recLuma(i);",
          "",
          "  // 1) 标准 AMD FidelityFX CAS 9 邻域对比度自适应高频恢复",
          "  float mnL = min(min(min(ld, le), min(lf, lb)), lh);",
          "  float mnL2 = min(mnL, min(min(la, lc), min(lg, li)));",
          "  mnL += mnL2;",
          "  float mxL = max(max(max(ld, le), max(lf, lb)), lh);",
          "  float mxL2 = max(mxL, max(max(la, lc), max(lg, li)));",
          "  mxL += mxL2;",
          "",
          "  float amp = clamp(min(mnL, 2.0 - mxL) / max(mxL, 1e-4), 0.0, 1.0);",
          "  float casAmp = sqrt(amp);",
          "  float s = clamp(uSharpness, 0.0, 1.0);",
          "  float peak = -1.0 / mix(8.0, 4.2, s);",
          "  float w = casAmp * peak;",
          "  vec3 cas = clamp((b * w + d * w + f * w + h * w + e) / max(1.0 + 4.0 * w, 0.12), 0.0, 1.0);",
          "",
          "  // 2) 针对 3DGS 高斯椭球 2px 软滚降的微结构反卷积（仅在低对比纹理区激活，高对比边缘 amp^2->0 零光晕）",
          "  vec3 b2 = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 0, -2), ivec2(0), maxPx), 0).rgb);",
          "  vec3 d2 = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2(-2,  0), ivec2(0), maxPx), 0).rgb);",
          "  vec3 f2 = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 2,  0), ivec2(0), maxPx), 0).rgb);",
          "  vec3 h2 = softShoulder(texelFetch(tDiffuse, clamp(px + ivec2( 0,  2), ivec2(0), maxPx), 0).rgb);",
          "  vec3 midAvg = 0.25 * (b2 + d2 + f2 + h2);",
          "  float deconvW = 0.28 * s * amp * casAmp;",
          "  cas = clamp(cas + (e - midAvg) * deconvW, 0.0, 1.0);",
          "",
          "  // 3) 轻度高光保护型去雾微对比（锚定 0 与 1，消除半透明泼溅灰雾感）",
          "  float dehaze = 0.10 * s;",
          "  vec3 curve = cas * cas * (3.0 - 2.0 * cas);",
          "  cas = mix(cas, curve, dehaze);",
          "  float lumaOut = recLuma(cas);",
          "  cas = clamp(mix(vec3(lumaOut), cas, 1.0 + 0.08 * s), 0.0, 1.0);",
          "",
          "  fragColor = vec4(cas, 1.0);",
          "}"
        ].join("\n")
      });
      const quadScene = new THREE.Scene();
      const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const quad = new THREE.Mesh(geo, mat);
      quad.frustumCulled = false;
      quadScene.add(quad);

      return {
        target, mat, quadScene, quadCam, canFloat, maxTex,
        syncSize() {
          const sz = renderer.getDrawingBufferSize(new THREE.Vector2());
          const w = clamp(Math.round(sz.x) || 1, 1, maxTex);
          const h = clamp(Math.round(sz.y) || 1, 1, maxTex);
          if (target.width !== w || target.height !== h) target.setSize(w, h);
        },
        render(scn, cam) {
          this.syncSize();
          renderer.setRenderTarget(target);
          renderer.render(scn, cam);
          renderer.setRenderTarget(null);
          renderer.render(quadScene, quadCam);
        }
      };
    } catch (e) {
      console.warn("Post pipeline fallback:", e);
      return null;
    }
  })();

  let sceneRoot = null;                                   // 当前场景根节点
  let rawBox = new THREE.Box3(new THREE.Vector3(-3, 0, -2.5), new THREE.Vector3(3, 2.6, 2.5));
  let currentBounds = rawBox.clone();
  let homeView = null;
  let activeScene = null;
  let demoAnchors = [];
  let demoHome = null;
  const markerEls = new Map();
  let camAnim = null;

  /* ---------------- 性能与画质：物理原生对齐 / 智能自适应超采样 ---------------- */
  const PERF_KEY = "dorm.perf.v2";
  const perf = {
    auto: true, scale: 1, autoScale: 1, hud: true, hd: true, sharpness: 0.65,
    fps: 0, ms: 0, frames: 0, acc: 0, last: 0, slow: 0, up: 0, calmUntil: 0, hist: []
  };
  try {
    const raw = localStorage.getItem(PERF_KEY);
    if (raw) {
      const p = JSON.parse(raw) || {};
      perf.auto = p.auto !== false;
      perf.scale = typeof p.scale === "number" ? p.scale : 1;
      perf.hud = p.hud !== false;
      perf.hd = p.hd !== false;
      if (typeof p.sharpness === "number") perf.sharpness = clamp(p.sharpness, 0, 1);
    }
  } catch (e) { /* 隐私模式下忽略 */ }

  function savePerf() {
    try {
      localStorage.setItem(PERF_KEY, JSON.stringify({
        auto: perf.auto, scale: perf.scale, hud: perf.hud, hd: perf.hd, sharpness: perf.sharpness
      }));
    } catch (e) {}
  }
  const dprCap = () => clamp(window.devicePixelRatio || 1, 1, 3);
  function maxSafePixelRatio() {
    const maxEdge = (postPipeline && postPipeline.maxTex) ? Math.min(postPipeline.maxTex, 4480) : 4096;
    const byEdge = Math.min(maxEdge / Math.max(1, viewCssW), maxEdge / Math.max(1, viewCssH));
    const byArea = Math.sqrt(9216000 / Math.max(1, viewCssW * viewCssH));
    return Math.max(1, Math.min(3.25, byEdge, byArea));
  }
  function effScale() { return perf.auto ? perf.autoScale : perf.scale; }

  // 清晰增强：优先走 WebGL2 GPU CAS 自适应锐化；若无后处理管线才退回轻量 CSS 兜底
  function applyHd() {
    const effSharp = perf.hd ? clamp(perf.sharpness, 0, 1) : 0;
    if (postPipeline) {
      postPipeline.mat.uniforms.uSharpness.value = effSharp;
      document.body.classList.remove("hd-css-fallback");
    } else {
      document.body.classList.toggle("hd-css-fallback", effSharp > 0.01);
    }
    document.body.classList.toggle("hd", effSharp > 0.01);
    const row = $("#hdStrengthRow");
    if (row) row.classList.toggle("dim", !perf.hd);
  }

  function applyPixelRatio() {
    const dpr = dprCap();
    const maxPr = maxSafePixelRatio();
    const r = clamp(dpr * effScale(), 0.5, maxPr);
    // 超采样时同步按像素密度微调 EWA 亚像素抗退化核，兼顾平滑边缘与单像素锐度
    const relScale = r / Math.max(1, dpr);
    sparkRenderer.preBlurAmount = BASE_PRE_BLUR * clamp(relScale, 0.85, 1.5);
    if (Math.abs(renderer.getPixelRatio() - r) > 1e-3) {
      renderer.setPixelRatio(r);
      renderer.setSize(viewCssW, viewCssH, false);
      if (postPipeline) postPipeline.syncSize();
      perf.calmUntil = performance.now() + 1600;
    } else if (postPipeline) {
      postPipeline.syncSize();
    }
    updatePerfHud();
  }

  // 「自动」硬下限：**严格锁定 1.0× 屏幕物理原生像素（100%）**，任何高分屏都不降到物理像素以下导致拉伸模糊；
  // 当模型点数适中且显卡帧率充裕（≥54 FPS）时，自动平滑上探至 125% 超采样进一步提升细节锐度。
  function autoFloor() { return 1; }
  function autoCeiling() {
    const n = splatCount();
    if (!n || n > 420000) return 1;
    return maxSafePixelRatio() >= dprCap() * 1.2 ? 1.25 : 1;
  }

  function splatCount() {
    if (!sceneRoot) return 0;
    const p = sceneRoot.extSplats || sceneRoot.packedSplats;
    return p ? (p.numSplats || p.numSplatsOriginal || 0) : (sceneRoot.numSplats || 0);
  }
  function fmtNum(n) {
    if (!n) return "—";
    return n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + " 万" : String(n);
  }
  const toneOf = (v) => (!v ? "" : v >= 50 ? "good" : v >= 28 ? "mid" : "bad");

  function updatePerfHud() {
    const n = splatCount();

    const ps = $("#perfSplats");
    if (ps) {
      ps.textContent = fmtNum(n);
      ps.className = n > 900000 ? "bad" : n > 550000 ? "mid" : "";
    }
    const pp = $("#perfPrecision");
    if (pp) {
      if (activeScene && activeScene.kind === "file") {
        const isExt = !!(sceneRoot && sceneRoot.extSplats);
        const shDeg = activeScene.plyMeta && typeof activeScene.plyMeta.shDegree === "number"
          ? activeScene.plyMeta.shDegree
          : (sceneRoot && sceneRoot.extSplats ? sceneRoot.extSplats.getNumSh() : 0);
        pp.textContent = (isExt ? "FP32/16 无损" : "标准") + (shDeg > 0 ? " · SH" + shDeg : "");
        pp.className = isExt ? "good" : "";
      } else {
        pp.textContent = postPipeline && postPipeline.canFloat ? "16F 浮点混合" : "原生直出";
        pp.className = "good";
      }
    }
    const tip = $("#perfTip");
    if (tip) {
      tip.textContent = n > 900000
        ? fmtNum(n) + " 点已超核显舒适区，拖动若发顿可在上方切「均衡 80%」或「流畅 65%」，或按帮助精简到 50 万点。"
        : n > 550000
          ? fmtNum(n) + " 点（全精度无损解析），核显约 25～40 帧；想更丝滑可切「原生 100%」或「均衡 80%」。"
          : "已启用源 .ply 全精度浮点解析（32 位坐标 + 16 位无截断色彩/透明度 + 三阶球谐光照）与 GPU CAS 自适应锐化；自动档保底 100% 物理原生像素，帧率充裕时自动 125% 超采样。";
    }

    if (!perf.hud) return;
    const t = toneOf(perf.fps);
    const f = $("#perfFps");
    f.textContent = perf.fps ? String(perf.fps) : "--";
    f.className = t;
    const ms = $("#perfMs");
    ms.textContent = perf.ms ? perf.ms.toFixed(1) : "--";
    ms.className = t;
    $("#perfRes").textContent = Math.round((renderer.getPixelRatio() / dprCap()) * 100) + "%";
    const hp = $("#perfPts");
    hp.textContent = fmtNum(n);
    hp.className = n > 900000 ? "bad" : n > 550000 ? "mid" : "";
    drawFpsGraph();
  }

  function drawFpsGraph() {
    const cv = $("#perfGraph");
    const ctx = cv && cv.getContext && cv.getContext("2d");
    if (!ctx) return;
    const w = cv.width, h = cv.height, base = h - 2, max = 72;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(255,255,255,.13)";
    ctx.fillRect(0, Math.round(base - (60 / max) * (base - 1)), w, 1);  // 60 帧基准线
    const hist = perf.hist, bw = 3, gap = 1;
    for (let i = 0; i < hist.length; i++) {
      const v = Math.min(hist[i], max);
      const bh = Math.max(1.5, (v / max) * (base - 1));
      const x = w - (hist.length - i) * (bw + gap);
      if (x < -bw) continue;
      ctx.fillStyle = v >= 50 ? "#4fd1c5" : v >= 28 ? "#f5c56b" : "#ef7d7d";
      ctx.fillRect(x, base - bh, bw, bh);
    }
  }

  // 每帧调用，按 0.48 秒一段统计真实帧率
  function tickPerf(now) {
    if (!perf.last) { perf.last = now; return; }
    const dt = now - perf.last;
    perf.last = now;
    if (dt > 3000) { perf.frames = 0; perf.acc = 0; return; }   // 从后台切回来，丢掉这段
    perf.frames++; perf.acc += dt;
    if (perf.acc < 480) return;
    const fps = (perf.frames * 1000) / perf.acc;
    perf.ms = perf.acc / perf.frames;
    perf.fps = Math.round(fps);
    perf.hist.push(fps);
    if (perf.hist.length > 32) perf.hist.shift();
    perf.frames = 0; perf.acc = 0;
    autoAdjust(fps);
    updatePerfHud();
  }

  // 智能超清自适应：
  // - 绝不低于 1.0× 屏幕物理原生分辨率（autoFloor = 1），杜绝自动降分辨率导致的模糊；
  // - 当帧率稳定 ≥54 FPS 时，自动平滑升至 1.25× 超采样（SSAA）进一步消除边缘锯齿；
  // - 若漫游高负载时帧率低于 34 FPS，则从超采样平滑回退至 1.0× 物理原生像素，保障漫游流畅度。
  function autoAdjust(fps) {
    if (!perf.auto) return;
    if (!activeScene || activeScene.kind !== "file") {
      perf.slow = 0; perf.up = 0;
      if (perf.autoScale !== 1) { perf.autoScale = 1; applyPixelRatio(); }
      return;
    }
    if (performance.now() < perf.calmUntil) { perf.slow = 0; return; }
    const floor = autoFloor();
    const ceil = autoCeiling();
    if (fps >= 34) {
      perf.slow = 0;
      if (fps >= 54 && perf.autoScale < ceil - 1e-6) {
        if (++perf.up >= 3) {
          perf.up = 0;
          perf.autoScale = Math.min(ceil, Math.round((perf.autoScale + 0.125) * 1000) / 1000);
          applyPixelRatio();
        }
      } else perf.up = 0;
      return;
    }
    perf.up = 0;
    if (++perf.slow >= 3 && perf.autoScale > floor + 1e-6) {
      perf.slow = 0;
      perf.autoScale = Math.max(floor, Math.round((perf.autoScale - 0.125) * 1000) / 1000);
      applyPixelRatio();
    }
  }

  function bindPerf() {
    const chk = $("#chkPerf"), hud = $("#perfHud"), sel = $("#selQuality"), chkHd = $("#chkHd");
    const rngSharp = $("#rngSharpness"), valSharp = $("#valSharpness");

    function setHud(on) {
      perf.hud = on;
      hud.hidden = !on;
      chk.checked = on;
      savePerf();
      if (on) { perf.last = 0; updatePerfHud(); }
    }
    function setQuality(v) {
      if (v === "auto") { perf.auto = true; perf.autoScale = 1; perf.slow = 0; perf.up = 0; }
      else { perf.auto = false; perf.scale = parseFloat(v) || 1; }
      perf.calmUntil = performance.now() + 2200;
      applyPixelRatio();
      savePerf();
    }

    chk.checked = perf.hud;
    hud.hidden = !perf.hud;
    sel.value = perf.auto ? "auto" : String(perf.scale);
    if (!sel.value) { perf.auto = true; sel.value = "auto"; }
    if (rngSharp && valSharp) {
      const pct = Math.round(clamp(perf.sharpness, 0, 1) * 100);
      rngSharp.value = String(pct);
      valSharp.textContent = pct + "%";
      rngSharp.addEventListener("input", (e) => {
        const v = clamp((parseFloat(e.target.value) || 0) / 100, 0, 1);
        perf.sharpness = v;
        valSharp.textContent = Math.round(v * 100) + "%";
        if (v > 0 && !perf.hd) {
          perf.hd = true;
          if (chkHd) chkHd.checked = true;
        }
        applyHd();
        savePerf();
      });
    }
    if (chkHd) {
      chkHd.checked = !!perf.hd;
      chkHd.addEventListener("change", (e) => {
        perf.hd = e.target.checked;
        if (perf.hd && perf.sharpness <= 0.01) {
          perf.sharpness = 0.65;
          if (rngSharp) rngSharp.value = "65";
          if (valSharp) valSharp.textContent = "65%";
        }
        applyHd(); savePerf();
        toast(perf.hd
          ? "CAS 自适应锐化已开启（强度 " + Math.round(perf.sharpness * 100) + "%）：增强细节且不伤亮部高光"
          : "已切换至源 .ply 1:1 原始直出（无锐化滤镜）", null, 2600);
      });
    }
    applyHd();

    chk.addEventListener("change", (e) => setHud(e.target.checked));
    sel.addEventListener("change", (e) => setQuality(e.target.value));
    $("#btnPerf").addEventListener("click", () => setHud(!perf.hud));
    perf.toggleHud = () => setHud(!perf.hud);

    applyPixelRatio();
  }

  /* ---------------- 场景记录 ---------------- */
  function newTransform() {
    return {
      baseScale: 1, mul: 1, rotY: 0, yOff: 0, flip: true,
      level: null,    // 自动水平校正的四元数（模型空间，把「歪」转到竖直）
      levelOn: true,  // 是否启用自动校正
      tiltX: 0, tiltZ: 0 // 手动微调（度）
    };
  }
  function curScene() {
    return store.scenes.find((s) => s.id === store.currentId) || store.scenes[0];
  }

  // 两个四元数是不是同一个姿态（容许一点点数值误差）
  function sameQuat(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    for (let i = 0; i < 4; i++) if (Math.abs((a[i] || 0) - (b[i] || 0)) > 1e-3) return false;
    return true;
  }

  /* ---------------- 变换 ---------------- */
  // 采样点（模型原始坐标），用来精确算「变换后」的包围盒。
  // 不用包围盒角点乘矩阵，是因为旋转/水平校正后 AABB 会被放大，视高会算错。
  let probePts = null;

  function boxFromProbe() {
    if (probePts && probePts.length >= 9 && sceneRoot) {
      const m = sceneRoot.matrixWorld;
      const v = new THREE.Vector3();
      const b = new THREE.Box3();
      for (let i = 0; i < probePts.length; i += 3) {
        v.set(probePts[i], probePts[i + 1], probePts[i + 2]).applyMatrix4(m);
        b.expandByPoint(v);
      }
      return b;
    }
    return null;
  }

  function applySplatTransform() {
    const root = sceneRoot;
    const rec = activeScene;
    if (!root || !rec || rec.kind !== "file") {
      currentBounds = rawBox.clone();
      return;
    }
    const t = rec.transform;

    // 旋转顺序：水平校正 → 上下翻转 → 手动俯仰/侧倾 → 水平旋转
    const q = new THREE.Quaternion();
    if (t.levelOn !== false && t.level) {
      q.multiply(new THREE.Quaternion().fromArray(t.level));
    }
    if (t.flip !== false) {
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI));
    }
    if (t.tiltX) {
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(t.tiltX)));
    }
    if (t.tiltZ) {
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(t.tiltZ)));
    }
    if (t.rotY) {
      q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(t.rotY)));
    }

    root.scale.setScalar(Math.max(1e-4, t.baseScale * t.mul));
    root.quaternion.copy(q);
    root.position.set(0, 0, 0);
    root.updateMatrixWorld(true);

    let b = boxFromProbe() || rawBox.clone().applyMatrix4(root.matrixWorld);
    root.position.set(-(b.min.x + b.max.x) / 2, -b.min.y + (t.yOff || 0), -(b.min.z + b.max.z) / 2);
    root.updateMatrixWorld(true);

    b = boxFromProbe() || rawBox.clone().applyMatrix4(root.matrixWorld);
    currentBounds = b;
  }

  function worldOf(pos) {
    return new THREE.Vector3(pos[0], pos[1], pos[2]).applyMatrix4(sceneRoot.matrixWorld);
  }
  function toLocal(v) {
    const inv = new THREE.Matrix4().copy(sceneRoot.matrixWorld).invert();
    const out = v.clone().applyMatrix4(inv);
    return [out.x, out.y, out.z];
  }

  /* ---------------- 相机 ---------------- */
  const easeInOut = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

  function flyTo(pos, target, dur) {
    camAnim = {
      p0: camera.position.clone(), t0: controls.target.clone(),
      p1: pos.clone(), t1: (target || controls.target).clone(),
      start: performance.now(), dur: dur || 720
    };
    controls.enabled = false;
  }
  function stepAnim(now) {
    if (!camAnim) return false;
    const k = clamp((now - camAnim.start) / camAnim.dur, 0, 1);
    const e = easeInOut(k);
    camera.position.lerpVectors(camAnim.p0, camAnim.p1, e);
    controls.target.lerpVectors(camAnim.t0, camAnim.t1, e);
    camera.lookAt(controls.target);
    if (k >= 1) { camAnim = null; controls.enabled = true; controls.update(); }
    return true;
  }

  /* ---------------- 探针点取景：站在哪、朝哪看，才能看清整间屋子 ---------------- */
  // 为什么不再用「包围盒角落 + 固定比例」当全景机位：真实扫描里那个位置常常正好在衣柜、
  // 上铺或墙里，镜头一进去就是几团糊。改成用导入时抽的「探针点」现场算：
  // 把探针点当房间内容的代表，数一数从候选机位看出去，有多少点落在画面视锥里（看得全不全），
  // 贴着镜头挡视线的点扣分；站位还必须落在「空地网格」上（离家具够远，不是站在床架/桌子里）。

  // 探针点（局部坐标）→ 世界坐标，均匀抽样到约 maxN 个
  function probeWorld(maxN) {
    if (!probePts || probePts.length < 60 || !sceneRoot) return null;
    const m = sceneRoot.matrixWorld, v = new THREE.Vector3();
    const n = probePts.length / 3, step = Math.max(1, Math.floor(n / (maxN || 2400)));
    const arr = [];
    for (let i = 0; i < n; i += step) {
      v.set(probePts[i * 3], probePts[i * 3 + 1], probePts[i * 3 + 2]).applyMatrix4(m);
      arr.push([v.x, v.y, v.z]);
    }
    return arr.length >= 24 ? arr : null;
  }

  // 空地网格：每格中心离最近家具点多远（只算人会撞到的 12%–80% 高度带）
  function clearGrid(b, s, W) {
    const G = 26, cw = s.x / G, ch = s.z / G;
    const clear = new Float32Array(G * G).fill(9);
    const lo = b.min.y + s.y * 0.12, hi = b.min.y + s.y * 0.80;
    for (let gx = 0; gx < G; gx++) {
      for (let gz = 0; gz < G; gz++) {
        const px = b.min.x + (gx + 0.5) * cw, pz = b.min.z + (gz + 0.5) * ch;
        let dm = 9;
        for (let k = 0; k < W.length; k++) {
          const p = W[k];
          if (p[1] < lo || p[1] > hi) continue;
          const dx = px - p[0], dz = pz - p[2], dd = dx * dx + dz * dz;
          if (dd < dm * dm) dm = Math.sqrt(dd);
        }
        clear[gz * G + gx] = dm;
      }
    }
    return { G, cw, ch, clear };
  }

  // 视锥覆盖打分：探针点里有多少落在画面里（越全越好）；离镜头太近（r0 以内）不算数，
  // 侧面贴身挡视线的点（rNear 内且在前方）每点扣 5 分。lowW 时更偏重看低处的床铺 / 地面。
  function coverageScore(W, cx, cy, cz, fx, fy, fz, vfovDeg, aspect, lowW, b, s, diag) {
    const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    let rx = -fz, rz = fx; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
    // up2 = right × fwd（right.y = 0，所以 ux / uy / uz 都只用 rx、rz）
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;
    const tv = Math.tan(vfovDeg * Math.PI / 360), th = tv * aspect;
    const r0 = 0.12 * diag, r1 = 0.34 * diag, rNear = 0.17 * diag;
    let vis = 0, near = 0;
    for (let k = 0; k < W.length; k++) {
      const p = W[k], dx = p[0] - cx, dy = p[1] - cy, dz = p[2] - cz;
      const along = dx * fx + dy * fy + dz * fz;
      if (along <= 0.06 * diag) continue;
      if (Math.abs(dx * rx + dz * rz) > along * th) continue;
      if (Math.abs(dx * ux + dy * uy + dz * uz) > along * tv) continue;
      const dist = Math.hypot(dx, dy, dz);
      let w = (dist - r0) / (r1 - r0); w = w < 0 ? 0 : w > 1 ? 1 : w;
      if (lowW) { const h = (p[1] - b.min.y) / Math.max(s.y, 1e-3); w *= 0.45 + 1.1 * (1 - h); }
      vis += w;
      if (dist < rNear && along > 0.55 * dist) near++;
    }
    return vis - 5 * near;
  }

  // 整屋机位：在空地上找「画面里装得下最多屋子」的站位，横向尽量靠中轴（latPen 越大越居中）
  //  - 全景：站高 0.62 房高、看向 0.46 房高（略高于人眼，扫一眼全屋）
  //  - 俯视：站高 0.84 房高、看向 0.30 房高，并偏向低处的床铺 / 地面（lowW）
  function overviewPose(hCam, hTgt, latPen, lowW) {
    if (!activeScene || activeScene.kind !== "file") return null;
    const b = currentBounds, s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
    const W = probeWorld(2200);
    if (!W) return null;
    const { G, cw, ch, clear } = clearGrid(b, s, W);
    const diag = Math.hypot(s.x, s.y, s.z), aspect = camera.aspect || 1.6, vfov = 64;
    const cy = b.min.y + s.y * hCam;
    let best = null;
    for (let gx = 1; gx < G - 1; gx++) {
      for (let gz = 1; gz < G - 1; gz++) {
        const own = clear[gz * G + gx];
        if (own < 0.12) continue;
        const px = b.min.x + (gx + 0.5) * cw, pz = b.min.z + (gz + 0.5) * ch;
        const lat = Math.abs((px - c.x) / Math.max(s.x / 2, 1e-3));
        const off = Math.hypot(lat, (pz - c.z) / Math.max(s.z / 2, 1e-3));
        if (off > 0.90) continue;
        const sc = coverageScore(W, px, cy, pz, c.x - px, b.min.y + s.y * hTgt - cy, c.z - pz, vfov, aspect, lowW, b, s, diag);
        const adj = sc * (1 - latPen * lat) + own * 60;
        if (!best || adj > best.adj) best = { adj, p: new THREE.Vector3(px, cy, pz), t: new THREE.Vector3(c.x, b.min.y + s.y * hTgt, c.z) };
      }
    }
    return best ? { p: best.p, t: best.t } : null;
  }

  function computeHome() {
    if (activeScene && activeScene.kind === "demo" && demoHome) {
      return { p: new THREE.Vector3().fromArray(demoHome.p), t: new THREE.Vector3().fromArray(demoHome.t) };
    }
    const ov = overviewPose(0.62, 0.46, 0.15, false);
    if (ov) return ov;
    const b = currentBounds;
    const c = b.getCenter(new THREE.Vector3());
    const s = b.getSize(new THREE.Vector3());
    const pos = new THREE.Vector3(
      c.x + s.x * 0.36,
      c.y + s.y * 0.22,
      c.z + s.z * 0.34
    );
    return { p: pos, t: c };
  }

  function viewPose(name) {
    const b = currentBounds;
    const c = b.getCenter(new THREE.Vector3());
    const s = b.getSize(new THREE.Vector3());
    const r = Math.max(s.length() / 2, 0.6);
    const file = activeScene && activeScene.kind === "file";
    if (name === "reset") return homeView || computeHome();
    if (file && (name === "iso" || name === "reset")) return homeView || computeHome();
    if (name === "top") {
      // 自己扫的屋子：用探针点算「高位俯瞰」——站在空地、贴近天花板下面一点往屋里看，
      // 不会越过屋顶被墙顶 / 天花板的点糊住，也不会钻进衣柜里
      if (file) { const ov = overviewPose(0.84, 0.30, 0.25, true); if (ov) return ov; }
      // 示例宿舍 / 没有探针点时：掀顶式俯视，越过墙顶往下看，接近房屋示意沙盘的视角
      const k = state.viewMode === "inside" ? 0.62 : 1.9;
      return {
        p: new THREE.Vector3(c.x, c.y + s.y * k, c.z + Math.max(s.z * 0.62, r * 0.5)),
        t: new THREE.Vector3(c.x, c.y - s.y * 0.18, c.z - s.z * 0.22)
      };
    }
    if (state.viewMode === "inside") {
      const eyeY = c.y + s.y * 0.04;
      // [机位偏移, 视线落点偏移]，单位是半边尺寸的比例
      const cfg = {
        front: [[0, 0.30], [0, -0.42]],
        back: [[0, -0.30], [0, 0.42]],
        left: [[0.20, 0], [-0.42, 0]],
        right: [[-0.20, 0], [0.42, 0]],
        iso: [[0.24, 0.24], [-0.12, -0.20]]
      }[name] || [[0, 0.30], [0, -0.42]];
      return {
        p: new THREE.Vector3(c.x + s.x * cfg[0][0], eyeY, c.z + s.z * cfg[0][1]),
        t: new THREE.Vector3(c.x + s.x * cfg[1][0], c.y, c.z + s.z * cfg[1][1])
      };
    }
    const d = r * 2.15;
    const dir = { front: [0, 0, 1], back: [0, 0, -1], left: [-1, 0, 0], right: [1, 0, 0], iso: [0.72, 0, 0.72] }[name] || [0, 0, 1];
    return {
      p: new THREE.Vector3(c.x + dir[0] * d, c.y + r * 0.42, c.z + dir[2] * d),
      t: c
    };
  }

  function goView(name) {
    if (walk.on) {
      if (name === "reset") { enterWalk({}); toast("回到进屋的位置"); return; }
      exitWalk();
    }
    const pose = viewPose(name);
    flyTo(pose.p, pose.t, name === "reset" ? 620 : 760);
    $$(".vb").forEach((b) => b.classList.toggle("on", b.dataset.view === name));
    // 和导览条联动：俯视 / 斜视 / 复位 也会点亮对应机位，切到床位或进门就熄灭
    clearBedSel();
    tour.cam = name === "top" ? "top" : (name === "iso" || name === "reset") ? "iso" : null;
    syncTourUI();
  }

  /* ---------------- 第一人称漫游 ---------------- */
  // 进屋之后相机就是一个「人」：站在眼睛的高度、水平走动、左右转头，
  // 不再绕着房子转圈。上下键走路，鼠标拖动看四周。
  const walk = { on: false, yaw: 0, pitch: 0, saved: null, last: null };
  // 视高升降：站着只能看到桌面，想看清上铺就得把眼睛抬上去。
  // 按住 E / Space 升高，按住 Q 降低（Shift 快 2.6 倍），松手就停在那个高度。
  const lift = { up: 0, down: 0 };
  let eyeLift = 0;      // 相对「标准站姿」抬升了多少（世界单位，可为负＝蹲下）
  let shiftHeld = false;

  function walkSize() { return currentBounds.getSize(new THREE.Vector3()); }

  // 标准站姿：真人站在屋里，眼睛大约在房高的 0.55，同时不超过水平跨度的 0.32。
  // 以前只按「房高 × 0.62」算，天花板一旦被扫丢，人就被抬到 1.8 米以上，
  // 画面里就成了「飘在空中往下看」，所以这里取两者较小值，脚下才有地。
  function eyeBase() {
    const s = walkSize();
    const span = Math.max(s.x, s.z);
    const h = Math.min(s.y * 0.55, span * 0.32);
    const floor = Math.min(s.y * 0.30, span * 0.20);
    return Math.max(h, floor * 0.6, 0.12);
  }

  // 眼睛能到的高度区间：上限卡在天花板下面一点（再高就穿顶看到外面，
  // 又会变回「飘在空中」），下限压到膝盖附近，蹲下去能看床底、桌底。
  function eyeRange() {
    const s = walkSize();
    const lo = Math.max(s.y * 0.12, 0.1);
    const hi = Math.max(s.y * 0.86, lo + 0.12);
    return { lo, hi };
  }

  function eyeY() {
    const r = eyeRange();
    return currentBounds.min.y + clamp(eyeBase() + eyeLift, r.lo, r.hi);
  }

  // 视高占房高的百分比，给底部 HUD 显示
  function eyePct() {
    const s = walkSize();
    return clamp((eyeY() - currentBounds.min.y) / Math.max(s.y, 1e-3), 0, 1) * 100;
  }

  // 每秒升/降多少：房间越高升得越快（5 米左右的屋子约 1.3 单位/秒）
  function liftSpeed() {
    const s = walkSize();
    return clamp(Math.max(s.y * 0.24, 0.2), 0.2, 1.6) * (shiftHeld ? 2.6 : 1);
  }

  // 改视高：夹在上下限之间，然后立刻把相机放到新高度上
  function setEyeLift(v, quiet) {
    const r = eyeRange(), base = eyeBase();
    eyeLift = clamp(v, r.lo - base, r.hi - base);
    if (walk.on) {
      clampWalkPos(camera.position);
      applyWalkCamera();
    }
    if (!quiet) updateWalkHud();
  }

  let hudPct = -1;
  function updateWalkHud() {
    const el = $("#walkHud"), val = $("#walkHudVal");
    if (!el) return;
    el.classList.toggle("show", walk.on);
    const pct = Math.round(eyePct());
    if (val && pct !== hudPct) { hudPct = pct; val.textContent = "视高 " + pct + "%"; }
  }

  // 相机不要贴到墙上：泼溅点有体积，贴太近会糊成一片。
  // 留出的距离按「点的大小」算，模型越糊就退得越远。
  function walkInset() {
    const s = walkSize();
    // 点的半径换算到世界尺寸（会跟着缩放滑块变）
    const r = activeScene && activeScene.radiusLocal && sceneRoot ? activeScene.radiusLocal * sceneRoot.scale.x : 0;
    const m = Math.min(s.x, s.z);
    const pad = clamp(Math.max(m * 0.15, r * 1.5), 0.1, m * 0.3);
    return { x: pad, z: pad };
  }

  function clampWalkPos(v) {
    const b = currentBounds, ins = walkInset();
    v.x = clamp(v.x, b.min.x + ins.x, b.max.x - ins.x);
    v.z = clamp(v.z, b.min.z + ins.z, b.max.z - ins.z);
    v.y = eyeY();
    return v;
  }

  // 视场角按窗口宽高比换算，保持「横向视野」大致一致：
  // 横屏 16:9 大约 68° 竖直，竖屏手机自动放大到 84°，不然像被放大镜怼在墙上
  function walkFov() {
    const a = Math.max(camera.aspect || 1.6, 0.3);
    const want = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(46)) / a) * 180 / Math.PI;
    return clamp(want, 64, 84);
  }

  function applyWalkCamera() {
    camera.quaternion.setFromEuler(new THREE.Euler(walk.pitch, walk.yaw, 0, "YXZ"));
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    controls.target.copy(camera.position).addScaledVector(fwd, 2);
  }

  // 进屋第一眼的俯仰：微微往下压一点（约 10°），既能看清地面 / 床铺，也不会把镜头抬到天花板
  const SPAWN_PITCH = -0.18;

  // 找一个「站得下、看得全」的站位：房间中心往往正好在床架 / 桌子里面，站进去就是一团糊；
  // 只按「往前能走多远」挑朝向也不够——门口那块空地往往正对着门板，第一眼就是一面墙 / 一扇门。
  // 试过对每个空格再搜 16 个朝向、按视锥覆盖挑「看得最多」的朝向，结果模型里衣服 / 衣柜那种
  // 探针点密的地方会把镜头吸到贴身去拍柜门（老模型实测又被吸到橙色衣柜上）。
  // 最终做法：直接复用整屋机位 overviewPose（空地上看得最全、尽量靠中轴）的站位，
  // 眼睛放到站姿高度、水平朝向屋子中心（再微微下压 SPAWN_PITCH）——
  // 「进屋第一眼」就是全景机位那套取景逻辑，只是换成真人站着的眼睛高度，
  // 新老模型第一眼都是整间屋子（两侧床铺 + 书桌 + 门窗 + 地板），不会怼上衣柜 / 门板 / 墙。
  function findSpawn(b, s) {
    const ov = overviewPose(0.62, 0.46, 0.15, false);
    if (!ov) return null;
    return {
      x: ov.p.x,
      z: ov.p.z,
      yaw: Math.atan2(-(ov.t.x - ov.p.x), -(ov.t.z - ov.p.z)),
      score: 0
    };
  }

  function enterWalk(opts) {
    if (!activeScene) return;
    opts = opts || {};
    if (!walk.on) walk.saved = { p: camera.position.clone(), t: controls.target.clone() };
    walk.on = true;
    camAnim = null;
    clearBedSel();
    syncTourUI();
    controls.enabled = false;
    controls.autoRotate = false;
    state.autoRotate = false;
    const ab = $("#btnAuto"); if (ab) ab.classList.remove("on");

    const b = currentBounds, s = walkSize();
    if (opts.pose && opts.pose.p) {
      camera.position.copy(opts.pose.p);
      walk.yaw = opts.pose.yaw || 0;
      walk.pitch = clamp(opts.pose.pitch || 0, -1.15, 1.15);
      eyeLift = 0;
    } else if (!opts.keepPose) {
      // 再进来时站在上次离开的地方；换场景则回到屋子正中
      // 每次进屋都从「站着」的高度开始；上次看高处看爽了，也不会一进门就飘在天花板
      if (walk.last && activeScene && walk.last.id === activeScene.id) {
        camera.position.fromArray(walk.last.p);
        walk.yaw = walk.last.yaw;
        walk.pitch = walk.last.pitch;
        eyeLift = 0;
      } else {
        // 站在「最空」的那块地上，面朝「看得最全」的方向（通常是房间纵深），
        // 视线微微往下压一点——和素材网站 / 举着手机在屋里看一圈的观感一致
        const sp = findSpawn(b, s);
        const px = sp ? sp.x : b.min.x + s.x * 0.5;
        const pz = sp ? sp.z : b.min.z + s.z * 0.5;
        if (sp) walk.yaw = sp.yaw;
        else walk.yaw = s.x > s.z ? -Math.PI / 2 : 0;
        eyeLift = 0;
        camera.position.set(px, eyeY(), pz);
        walk.pitch = SPAWN_PITCH;
      }
    }
    clampWalkPos(camera.position);
    camera.fov = walkFov();
    camera.updateProjectionMatrix();
    applyWalkCamera();
    syncWalkUI();
    saveCamera();
  }

  function exitWalk() {
    if (!walk.on) { controls.enabled = true; syncWalkUI(); return; }
    walk.last = {
      id: activeScene ? activeScene.id : null,
      p: camera.position.toArray(), yaw: walk.yaw, pitch: walk.pitch
    };
    walk.on = false;
    lift.up = lift.down = 0;
    controls.enabled = true;
    camera.fov = 64;
    camera.updateProjectionMatrix();
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    controls.target.copy(camera.position).addScaledVector(fwd, 2);
    controls.update();
    syncWalkUI();
    saveCamera();
  }

  function toggleWalk() {
    if (walk.on) { exitWalk(); toast("已切到环绕视角"); }
    else { enterWalk({}); toast("进屋了：↑↓←→ 慢慢走，E/Q 升降视角看上下铺，按住左键拖动看四周", null, 5200); }
  }

  function syncWalkUI() {
    const b = $("#btnWalk");
    if (!b) return;
    b.classList.toggle("on", walk.on);
    b.textContent = walk.on ? "退出参观" : "进屋参观";
    b.title = walk.on ? "退出第一人称，回到环绕视角（V）" : "站进屋里，用第一人称参观（V）";
    document.body.classList.toggle("walking", walk.on);
    updateWalkHud();
  }

  /* ---------------- 手动校正模式（G） ---------------- */
  // 自动校正再聪明也可能猜错：扫歪的屋子、不是方形的房间、只扫了半间…
  // 所以再给一套「自己拧」的开关：方向键直接改倾斜，Q/E 转方向，
  // W/S 抬高压低，+/- 缩放，H 重新自动找水平，0 全部归零。
  const tune = { on: false };

  function canTune() {
    return !!(activeScene && activeScene.kind === "file" && sceneRoot);
  }

  function syncTuneHud() {
    const el = $("#tuneHud");
    if (!el) return;
    if (!tune.on || !canTune()) { el.classList.add("hidden"); return; }
    const t = activeScene.transform;
    el.classList.remove("hidden");
    const v = $("#tuneVals");
    if (v) {
      v.textContent =
        "俯仰 " + (t.tiltX || 0).toFixed(1) + "°　" +
        "侧倾 " + (t.tiltZ || 0).toFixed(1) + "°　" +
        "转向 " + Math.round(t.rotY || 0) + "°\n" +
        "高度 " + (t.yOff || 0).toFixed(2) + "　　缩放 " + (t.mul || 1).toFixed(2) + "×";
    }
    const s = $("#tuneState");
    if (s) s.textContent = t.level
      ? "自动校正 " + (t.levelOn === false ? "已关" : "已开（原始倾斜 " + Math.round(t.levelTilt || 0) + "°）")
      : "这个格式读不到几何，只能手动拧";
  }

  function setTune(on) {
    if (on && !canTune()) { toast("先导入自己的 .ply 模型，才有东西可以校正", "warn"); return; }
    tune.on = !!on;
    document.body.classList.toggle("tuning", tune.on);
    const b = $("#btnTune");
    if (b) {
      b.classList.toggle("on", tune.on);
      b.textContent = tune.on ? "完成校正" : "校正";
      b.title = tune.on ? "退出校正模式（G）" : "场景歪了？自己拧（G）";
    }
    const b2 = $("#btnTune2");
    if (b2) {
      b2.classList.toggle("on", tune.on);
      b2.textContent = tune.on ? "完成校正（G）" : "手动校正（键盘 G）";
    }
    if (tune.on) {
      held.front = held.back = held.left = held.right = 0;
      syncTuneHud();
      toast("校正模式：方向键拧倾斜，Q/E 转向，W/S 抬高，+/- 缩放，G 完成", null, 5200);
    } else {
      const el = $("#tuneHud");
      if (el) el.classList.add("hidden");
      save();
      toast("校正结果已保存");
    }
  }

  /* ---------------- 走动（方向键 / 底部方向按钮） ---------------- */
  const MOVE_KEYS = {
    arrowup: "front", arrowdown: "back", arrowleft: "left", arrowright: "right",
    w: "front", s: "back", a: "left", d: "right"
  };
  const held = { front: 0, back: 0, left: 0, right: 0 };

  // 以「当前朝向」为基准的水平方向：转动视角后再走，就是往你看的方向走
  function walkDir(name) {
    const fwd = camera.getWorldDirection(new THREE.Vector3());
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, -1);
    fwd.normalize();
    if (name === "front") return fwd;
    if (name === "back") return fwd.clone().negate();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    return name === "right" ? right : right.negate();
  }

  // 走路速度（世界单位/秒）：房间最长边按 6 个单位算，约等于 0.5 米/秒的参观步速
  function walkSpeed() {
    const s = walkSize();
    return clamp(Math.max(s.x, s.z) * 0.09, 0.14, 0.62);
  }

  function clampInside(v) {
    if (state.viewMode !== "inside") return v;
    const b = currentBounds, pad = 0.1;
    v.x = clamp(v.x, b.min.x + pad, b.max.x - pad);
    v.z = clamp(v.z, b.min.z + pad, b.max.z - pad);
    v.y = clamp(v.y, b.min.y + 0.4, b.max.y - 0.1);
    return v;
  }

  function moveBoth(delta) {
    if (!delta || delta.lengthSq() < 1e-12) return;
    const np = clampInside(camera.position.clone().add(delta));
    const real = np.clone().sub(camera.position);
    camera.position.copy(np);
    controls.target.add(real);
  }

  function stepWalk(dt) {
    // 先处理升降：和走路分开算，人站在原地就能把眼睛抬到上铺的高度
    if (walk.on && (lift.up || lift.down)) {
      const d = (lift.up ? 1 : 0) - (lift.down ? 1 : 0);
      if (d) setEyeLift(eyeLift + d * liftSpeed() * dt);
    }
    const v = new THREE.Vector3();
    let any = false;
    for (const k in held) {
      if (held[k]) { v.add(walkDir(k)); any = true; }
    }
    if (!any || v.lengthSq() < 1e-8) return;
    v.normalize().multiplyScalar(walkSpeed() * dt);
    if (walk.on) walkMove(v);
    else moveBoth(v);
  }

  /* ---------------- 遮挡检测：不要整个人走进床里 ---------------- */
  // 泼溅模型没有实体网格，靠一根短射线看前方有没有东西。
  // 点数太多时射线会很慢，这种情况下直接放弃检测（保证帧率）。
  const _rc = new THREE.Raycaster();
  const _ro = new THREE.Vector3();
  const _rd = new THREE.Vector3();
  const probe = { dir: new THREE.Vector3(), blocked: false, until: 0 };
  const COLLIDE_MAX = 320000;

  function blockedAhead(dir, maxDist) {
    const n = splatCount();
    if (!sceneRoot || !n || n > COLLIDE_MAX) return false;
    const now = performance.now();
    if (now < probe.until && probe.dir.dot(dir) > 0.85) return probe.blocked;

    _rd.set(dir.x, 0, dir.z);
    if (_rd.lengthSq() < 1e-8) return false;
    _rd.normalize();
    // 只探「眼睛这一层」：低处那根射线总打到床板和桌面，一迈步就被判成撞墙，
    // 明明走道是空的却推不动。家具靠包围盒内缩和分轴滑动挡就够了。
    const heights = [0];
    let blocked = false;
    for (let i = 0; i < heights.length && !blocked; i++) {
      _ro.copy(camera.position);
      _ro.y += heights[i];
      _rc.set(_ro, _rd);
      _rc.near = 0.02;
      _rc.far = maxDist;
      try {
        const hits = _rc.intersectObject(sceneRoot, false);
        // 已经贴在面上（<0.22）就不拦，否则会卡死出不来
        if (hits && hits.length && hits[0].distance < maxDist && hits[0].distance > 0.22) blocked = true;
      } catch (e) { return false; }
    }
    probe.dir.copy(dir);
    probe.blocked = blocked;
    probe.until = now + 150;
    return blocked;
  }

  // 走到墙 / 家具前就停住，允许沿边缘滑动（分轴尝试）
  function walkMove(delta) {
    const len = delta.length();
    if (!len) return;
    const dir = delta.clone().normalize();
    if (!blockedAhead(dir, Math.min(0.5, len + 0.32))) {
      camera.position.add(delta);
      clampWalkPos(camera.position);
      applyWalkCamera();
      return;
    }
    const onlyX = new THREE.Vector3(delta.x, 0, 0);
    const onlyZ = new THREE.Vector3(0, 0, delta.z);
    if (onlyX.lengthSq() > 1e-10 && !blockedAhead(onlyX.clone().normalize(), Math.min(0.5, onlyX.length() + 0.32))) {
      camera.position.add(onlyX);
    } else if (onlyZ.lengthSq() > 1e-10 && !blockedAhead(onlyZ.clone().normalize(), Math.min(0.5, onlyZ.length() + 0.32))) {
      camera.position.add(onlyZ);
    }
    clampWalkPos(camera.position);
    applyWalkCamera();
  }

  function walkOnce(name) {
    const d = walkDir(name).multiplyScalar(walkSpeed() * 0.5);
    $$(".vb").forEach((b) => b.classList.remove("on"));
    if (walk.on) { walkMove(d); return; }
    const np = clampInside(camera.position.clone().add(d));
    flyTo(np, controls.target.clone().add(np.clone().sub(camera.position)), 320);
  }

  function releaseKeys() {
    held.front = held.back = held.left = held.right = 0;
    lift.up = lift.down = 0;
    shiftHeld = false;
  }

  function saveCamera() {
    if (!activeScene) return;
    if (walk.on) {
      activeScene.camera = { p: camera.position.toArray(), yaw: walk.yaw, pitch: walk.pitch, mode: "walk" };
    } else {
      activeScene.camera = { p: camera.position.toArray(), t: controls.target.toArray(), mode: "orbit" };
    }
    save();
  }

  function applyCameraDefaults() {
    const r = Math.max(currentBounds.getSize(new THREE.Vector3()).length() / 2, 0.6);
    camera.near = Math.max(r / 400, 0.008);
    camera.far = Math.max(r * 60, 100);
    camera.updateProjectionMatrix();
    controls.minDistance = Math.max(r * 0.03, 0.02);
    controls.maxDistance = r * 7;
  }

  function restoreCamera(rec) {
    if (rec.camera && rec.camera.p && rec.camera.t) {
      camera.position.fromArray(rec.camera.p);
      controls.target.fromArray(rec.camera.t);
      controls.update();
      return true;
    }
    return false;
  }

  /* ---------------- 场景装载 ---------------- */
  function disposeCurrent() {
    markerEls.clear();
    markerLayer.innerHTML = "";
    probePts = null;
    if (sceneRoot) {
      scene.remove(sceneRoot);
      sceneRoot.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const ms = Array.isArray(o.material) ? o.material : [o.material];
          ms.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
        }
      });
      if (sceneRoot.dispose) { try { sceneRoot.dispose(); } catch (e) {} }
      sceneRoot = null;
    }
  }

  function loadDemoScene(rec) {
    const built = window.buildDemoRoom(THREE);
    sceneRoot = built.group;
    scene.add(sceneRoot);
    probePts = null;
    rawBox = built.bounds.clone();
    currentBounds = rawBox.clone();
    demoAnchors = built.anchors;
    demoHome = built.home || null;

    if (!rec.seeded) {
      rec.seeded = true;
      rec.annotations = built.anchors.map((a, i) => ({
        id: uid(), name: a.name, tag: a.tag,
        desc: "双击这枚标注，就能改成室友的名字、写上想说的话。",
        color: COLORS[i % COLORS.length], photo: "", pos: a.pos.slice(), visible: true,
        createdAt: Date.now()
      }));
      save();
    }
    return built;
  }

  async function loadFileScene(rec, bytes) {
    // 新模型：自动分辨率从 100% 物理原生重新评估，加载期间缓冲不抖动
    perf.autoScale = 1; perf.slow = 0; perf.up = 0;
    perf.calmUntil = performance.now() + 3000;
    const ext = (rec.fileName.split(".").pop() || "").toLowerCase();

    // 先做稳健几何与头部精度特征解析（零拷贝读取 DataView）
    let rb = null;
    rec.plyMeta = null;
    if (ext === "ply") {
      rb = plyRobustBox(bytes);
      if (rb && rb.meta) rec.plyMeta = rb.meta;
    }

    const opts = {
      fileBytes: bytes,
      // 启用 ExtSplats 全精度无损浮点解码（32-bit 坐标 + 16-bit 浮点 RGBA/尺度 + 32-bit 旋转 + 共享指数浮点 SH1~SH3）
      extSplats: true,
      maxSh: 3,
      raycastable: true,
      onProgress: (e) => { if (e && e.total) setLoadingProgress(e.loaded / e.total); }
    };
    if (ext === "splat" || ext === "ksplat" || ext === "spz" || ext === "ply" || ext === "sog" || ext === "rad") {
      opts.fileType = ext === "sog" ? "pcsogszip" : ext;
    }

    const mesh = new Spark.SplatMesh(opts);
    await mesh.initialized;
    mesh.maxSh = 3;
    if (mesh.extSplats && mesh.extSplats.setMaxSh) mesh.extSplats.setMaxSh(3);
    await new Promise((r) => setTimeout(r, 40));

    sceneRoot = mesh;
    scene.add(mesh);

    let box = null;
    try { box = mesh.getBoundingBox(true); } catch (e) { box = null; }
    if (!box || !isFinite(box.min.x) || !isFinite(box.max.x) || box.isEmpty()) {
      box = new THREE.Box3(new THREE.Vector3(-4, 0, -4), new THREE.Vector3(4, 3, 4));
    }
    rawBox = box.clone();
    rec.trimmed = false;

    // .ply 优先用「剔除噪点」后的盒子，否则离群点会把整间房缩小几十倍
    if (ext === "ply" && rb) {
      rawBox = rb.box.clone();
      rec.fullBox = { min: rb.full.min.toArray(), max: rb.full.max.toArray() };
      rec.trimmed = rb.trimmed;
      probePts = rb.samples || null;
    } else {
      probePts = null;
    }

    const t = rec.transform;
    if (t.level === undefined) t.level = null;
    if (t.levelOn === undefined) t.levelOn = true;
    if (t.tiltX === undefined) t.tiltX = 0;
    if (t.tiltZ === undefined) t.tiltZ = 0;
    if (rb) {
      // 每次导入都重新估一次：旧存档里那套「歪 21°」的校正结果直接作废
      const changed = !sameQuat(t.level, rb.level);
      t.level = rb.level || null;
      t.levelTilt = Math.round((rb.tilt || 0) * 10) / 10;
      // 校正角度变了，说明之前用滑块手动补的倾斜也不再适用，一并归零
      if (changed) { t.tiltX = 0; t.tiltZ = 0; }
    }

    const size = rawBox.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1e-4);
    // 把最长边归一到 6 个世界单位，相当于「认为这是一间房」
    t.baseScale = 6 / maxDim;
    rec.radiusLocal = rb && rb.radius ? rb.radius : 0;
    applySplatTransform();

    const n = splatCount();
    applyPixelRatio();
    updatePerfHud();
    if (n > 700000) {
      setTimeout(() => {
        toast(
          "这个场景 " + fmtNum(n) + " 点，" + (n > 1500000 ? "核显笔记本会明显掉帧" : "笔记本核显可能只有 25 帧左右") +
          "。建议按「帮助 → 卡 / 掉帧怎么办」精简到 50 万点",
          "warn", 6500
        );
      }, 600);
    }
    return mesh;
  }

  async function switchScene(id, opts) {
    opts = opts || {};
    const rec = store.scenes.find((s) => s.id === id);
    if (!rec) return;
    if (activeScene) saveCamera();
    save();

    disposeCurrent();
    perf.autoScale = 1; perf.slow = 0; perf.fps = 0; perf.ms = 0; perf.last = 0;
    perf.hist.length = 0;
    activeScene = rec;
    store.currentId = rec.id;
    $("#sceneName").textContent = rec.name;

    try {
      if (rec.kind === "demo") {
        loadDemoScene(rec);
      } else {
        showLoading("正在读取模型…");
        let bytes = opts.bytes;
        if (!bytes) {
          const blob = await idbGet(rec.id);
          if (!blob) throw new Error("模型文件已丢失");
          bytes = new Uint8Array(await readBytes(blob, (p) => setLoadingProgress(p)));
        }
        showLoading("正在解析泼溅数据…");
        setLoadingProgress(1);
        await new Promise((r) => setTimeout(r, 30));
        await loadFileScene(rec, bytes);
      }
      hideLoading();
    } catch (err) {
      hideLoading();
      console.error(err);
      toast("这个场景打不开了：" + (err && err.message ? err.message : "未知错误"), "err");
      const demo = store.scenes.find((s) => s.kind === "demo");
      if (demo && demo.id !== rec.id && !opts.fallback) {
        await switchScene(demo.id, { fallback: true });
        return;
      }
    }

    applyCameraDefaults();
    if (!canTune() && tune.on) setTune(false);
    homeView = computeHome();
    const saved = opts.keepCamera ? null : rec.camera;
    if (saved && saved.mode === "walk" && saved.p) {
      // 上次是站在屋里看的，回到同一个位置和朝向
      enterWalk({ pose: { p: new THREE.Vector3().fromArray(saved.p), yaw: saved.yaw || 0, pitch: saved.pitch || 0 } });
    } else if (rec.kind === "file") {
      // 自己的扫描直接进屋：哪怕上次退到俯视，也先让人站进去
      enterWalk({});
    } else if (saved && restoreCamera(rec)) {
      exitWalk();
    } else {
      exitWalk();
      camera.position.copy(homeView.p);
      controls.target.copy(homeView.t);
      controls.update();
    }
    state.selectedId = null;

    syncTweakUI();
    renderSceneList();
    renderMarkers();
    renderAnnoList();
    closeDetail();
    updateAnnoEmpty();
    $$(".vb").forEach((b) => b.classList.remove("on"));
    // 换场景后上一张床的下标就没意义了，导览条回到「未选床」
    tour.idx = -1;
    tour.cam = null;
    closeBedMenu();
    cancelBedPick(true);
    syncTourUI();
    perf.calmUntil = performance.now() + 2200;   // 换完场景先别急着自动降档
    applyPixelRatio();
  }

  function readBytes(blob, onProgress) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      fr.onload = () => res(fr.result);
      fr.onerror = () => rej(fr.error || new Error("读取失败"));
      fr.readAsArrayBuffer(blob);
    });
  }

  /* ---------------- 导入 ---------------- */
  async function importModel(file) {
    if (!/\.(ply|splat|ksplat|spz|sog|rad)$/i.test(file.name)) {
      toast("目前支持 .ply / .splat / .ksplat / .spz 格式", "err");
      return;
    }
    if (file.size > 900 * 1024 * 1024) {
      toast("文件超过 900MB，浏览器可能吃不消", "err");
      return;
    }
    showLoading("正在读取文件…");
    let bytes;
    try {
      bytes = new Uint8Array(await readBytes(file, (p) => setLoadingProgress(p)));
    } catch (e) {
      hideLoading(); toast("文件读取失败", "err"); return;
    }
    setLoadingProgress(1);

    const rec = {
      id: uid(), kind: "file",
      name: file.name.replace(/\.[^.]+$/, ""),
      fileName: file.name, size: file.size, addedAt: Date.now(),
      transform: newTransform(), camera: null, annotations: [], seeded: true
    };
    store.scenes.push(rec);
    await idbPut(rec.id, file);

    showLoading("正在解析泼溅数据…");
    activeScene = null;
    try {
      disposeCurrent();
      activeScene = rec;
      store.currentId = rec.id;
      $("#sceneName").textContent = rec.name;
      await loadFileScene(rec, bytes);
      hideLoading();
      applyCameraDefaults();
      homeView = computeHome();
      enterWalk({});                        // 导入完直接站进屋
      syncTweakUI(); renderSceneList(); renderMarkers(); renderAnnoList();
      closeDetail(); updateAnnoEmpty();
      toast((rec.trimmed
        ? "导入成功，已经进屋。文件里有飞得很远的噪点，已按主体范围自动取景"
        : "导入成功，已经进屋。方向键慢慢走，拖鼠标看四周")
        + (rec.transform.level && rec.transform.levelOn !== false
          ? "；原来歪了 " + Math.round(rec.transform.levelTilt || 0) + "°，已校正到水平" : ""),
        null, 5600);
      if (rec.trimmed) save();
    } catch (e) {
      console.error(e);
      hideLoading();
      store.scenes = store.scenes.filter((s) => s.id !== rec.id);
      toast("解析失败：" + (e && e.message ? e.message : "该文件可能不是有效的高斯泼溅模型"), "err");
      const demo = store.scenes.find((s) => s.kind === "demo");
      if (demo) await switchScene(demo.id, { keepCamera: true });
    }
    save();
  }

  /* ---------------- 标注渲染 ---------------- */
  function elFor(a) {
    let el = markerEls.get(a.id);
    if (el) return el;
    el = document.createElement("div");
    el.className = "marker";
    el.dataset.id = a.id;
    el.style.setProperty("--c", a.color);
    const anchor = document.createElement("div");
    anchor.className = "mk-anchor";
    const label = document.createElement("div");
    label.className = "mk-label";
    const b = document.createElement("b");
    const i = document.createElement("i");
    label.appendChild(b); label.appendChild(i);
    el.appendChild(anchor); el.appendChild(label);
    el.addEventListener("pointerdown", (e) => onMarkerDown(e, a.id));
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    markerLayer.appendChild(el);
    markerEls.set(a.id, el);
    return el;
  }

  function paintMarker(a) {
    const el = elFor(a);
    el.style.setProperty("--c", a.color || COLORS[0]);
    el.querySelector("b").textContent = a.name || "未命名";
    el.querySelector("i").textContent = a.tag ? a.tag : "";
    el.classList.toggle("sel", a.id === state.selectedId);
    el.classList.toggle("off", a.visible === false);
  }

  function renderMarkers() {
    markerLayer.innerHTML = "";
    markerEls.clear();
    if (!activeScene) return;
    activeScene.annotations.forEach((a) => paintMarker(a));
    refreshAnnoCount();
  }

  const _v = new THREE.Vector3();
  const _w = new THREE.Vector3();
  const _c = new THREE.Vector3();
  function updateMarkerDOM() {
    if (!activeScene || !sceneRoot) return;
    const annos = activeScene.annotations;
    if (!annos || !annos.length) return;
    const w = viewCssW;
    const h = viewCssH;
    for (let i = 0; i < annos.length; i++) {
      const a = annos[i];
      const el = markerEls.get(a.id);
      if (!el) continue;
      _w.fromArray(a.pos).applyMatrix4(sceneRoot.matrixWorld);
      _c.copy(_w).applyMatrix4(camera.matrixWorldInverse);
      if (_c.z > -0.02 || a.visible === false) { el.style.display = "none"; continue; }
      const dist = camera.position.distanceTo(_w);
      _v.copy(_w).project(camera);
      const x = (_v.x * 0.5 + 0.5) * w;
      const y = (-_v.y * 0.5 + 0.5) * h;
      if (x < -160 || x > w + 160 || y < -80 || y > h + 80) { el.style.display = "none"; continue; }
      el.style.display = "";
      el.style.transform = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0)";
      el.style.zIndex = String(2000 - Math.round(dist * 8));
      el.classList.toggle("dim", dist > 24);
      el.classList.toggle("nolabel", !state.showLabels);
    }
  }

  /* ---------------- 标注交互 ---------------- */
  let drag = null;
  let lastTap = { id: null, time: 0 };

  function onMarkerDown(e, id) {
    if (e.button !== undefined && e.button !== 0) return;
    const a = activeScene.annotations.find((x) => x.id === id);
    if (!a) return;
    e.stopPropagation();
    e.preventDefault();
    const el = markerEls.get(id);
    if (el && el.setPointerCapture) { try { el.setPointerCapture(e.pointerId); } catch (err) {} }
    // 按住的是标签，锚点通常在指尖下方十几像素：记下这段偏移，
    // 拖动吸附时按「锚点该在的屏幕位置」去打射线，圆点才不会一跳
    const rect = renderer.domElement.getBoundingClientRect();
    const sp = worldOf(a.pos).project(camera);
    drag = {
      id, sx: e.clientX, sy: e.clientY, moved: false,
      startWorld: worldOf(a.pos), startPos: a.pos.slice(),
      offX: clamp(e.clientX - ((sp.x * 0.5 + 0.5) * rect.width + rect.left), -46, 46),
      offY: clamp(e.clientY - ((-sp.y * 0.5 + 0.5) * rect.height + rect.top), -46, 46),
      snap: null, lastSnap: 0
    };
    selectAnnotation(id, false);
  }

  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx;
    const dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    const el = markerEls.get(drag.id);
    if (el) el.classList.add("dragging");

    const a = activeScene.annotations.find((x) => x.id === drag.id);
    if (!a) return;
    // 先试「贴到指针下面的真实表面」：牢靠地按在床板 / 桌面上，前后深度不会乱飘
    const now = performance.now();
    if (now - drag.lastSnap > 33) {
      drag.lastSnap = now;
      drag.snap = castSplat(e.clientX - drag.offX, e.clientY - drag.offY, 450000);
    }
    if (drag.snap) { a.pos = toLocal(drag.snap); return; }
    // 没打到表面（比如拖到空中）：退回「平行于屏幕的平面」里挪
    const dist = camera.position.distanceTo(drag.startWorld);
    const vh = renderer.domElement.clientHeight || 1;
    const worldPerPx = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist) / vh;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    const p = drag.startWorld.clone()
      .addScaledVector(right, dx * worldPerPx)
      .addScaledVector(up, -dy * worldPerPx);
    a.pos = toLocal(p);
  });

  window.addEventListener("pointerup", (e) => {
    if (!drag) return;
    const el = markerEls.get(drag.id);
    if (el) el.classList.remove("dragging");
    const moved = drag.moved;
    const id = drag.id;
    drag = null;

    if (moved) {
      save();
      if (state.selectedId !== id) selectAnnotation(id, false);
      return;
    }
    const now = performance.now();
    if (lastTap.id === id && now - lastTap.time < 340) {
      lastTap = { id: null, time: 0 };
      openEditor(id);
    } else {
      lastTap = { id, time: now };
      selectAnnotation(id, true);
    }
  });

  function selectAnnotation(id, showCard) {
    state.selectedId = id;
    markerEls.forEach((el, k) => el.classList.toggle("sel", k === id));
    $$("#annoList .anno-item").forEach((it) => it.classList.toggle("on", it.dataset.id === id));
    if (showCard) showDetail(id); else closeDetail();
  }

  function closeDetail() { $("#detailCard").classList.add("hidden"); }

  function showDetail(id) {
    const a = activeScene.annotations.find((x) => x.id === id);
    if (!a) return;
    const card = $("#detailCard");
    $("#detailColor").style.background = a.color || COLORS[0];
    $("#detailName").textContent = a.name || "未命名";
    const tagEl = $("#detailTag");
    tagEl.textContent = a.tag || "未设置标签";
    tagEl.style.display = a.tag ? "" : "none";
    const desc = $("#detailDesc");
    desc.textContent = a.desc || "双击这枚标注可以补充详细信息。";
    desc.style.color = a.desc ? "#c3d2da" : "rgba(147,163,174,.6)";
    const wrap = $("#detailPhotoWrap");
    if (a.photo) { $("#detailPhoto").src = a.photo; wrap.hidden = false; } else { wrap.hidden = true; }
    $("#detailMeta").textContent = "场景坐标  X " + a.pos[0].toFixed(2) + "   Y " + a.pos[1].toFixed(2) + "   Z " + a.pos[2].toFixed(2);
    card.classList.remove("hidden");
    card.dataset.id = id;
  }

  /* ---------------- 编辑器 ---------------- */
  let editing = { id: null, isNew: false, color: COLORS[0], photo: "" };

  function buildSwatches() {
    const box = $("#edColors");
    box.innerHTML = "";
    COLORS.forEach((c) => {
      const b = document.createElement("button");
      b.className = "sw";
      b.style.background = c;
      b.dataset.color = c;
      b.type = "button";
      b.addEventListener("click", () => {
        editing.color = c;
        $$("#edColors .sw").forEach((x) => x.classList.toggle("on", x.dataset.color === c));
      });
      box.appendChild(b);
    });
  }

  function openEditor(id) {
    const a = activeScene.annotations.find((x) => x.id === id);
    if (!a) return;
    editing = { id, isNew: false, color: a.color || COLORS[0], photo: a.photo || "" };
    $("#editorTitle").textContent = "编辑标注";
    $("#edName").value = a.name || "";
    $("#edTag").value = a.tag || "";
    $("#edDesc").value = a.desc || "";
    $("#edX").value = a.pos[0].toFixed(2);
    $("#edY").value = a.pos[1].toFixed(2);
    $("#edZ").value = a.pos[2].toFixed(2);
    $$("#edColors .sw").forEach((x) => x.classList.toggle("on", x.dataset.color === editing.color));
    const prev = $("#edPhotoPreview");
    if (a.photo) { prev.src = a.photo; prev.hidden = false; } else { prev.hidden = true; }
    $("#editor").classList.remove("hidden");
    setTimeout(() => $("#edName").focus(), 60);
    closeDetail();
  }

  function saveEditor() {
    const a = activeScene.annotations.find((x) => x.id === editing.id);
    if (!a) return;
    a.name = ($("#edName").value || "").trim() || "未命名";
    a.tag = ($("#edTag").value || "").trim();
    a.desc = $("#edDesc").value || "";
    a.color = editing.color;
    a.photo = editing.photo;
    a.pos = [
      parseFloat($("#edX").value) || 0,
      parseFloat($("#edY").value) || 0,
      parseFloat($("#edZ").value) || 0
    ];
    paintMarker(a);
    renderAnnoList();
    save();
    $("#editor").classList.add("hidden");
    toast("已保存");
  }

  /* ---------------- 标注数据操作 ---------------- */
  function addAnnotation(worldPoint, opts) {
    opts = opts || {};
    const a = {
      id: uid(),
      name: opts.name || "新的标注",
      tag: opts.tag || "",
      desc: opts.desc || "",
      color: opts.color || COLORS[(activeScene.annotations.length) % COLORS.length],
      photo: "",
      pos: toLocal(worldPoint),
      visible: true,
      createdAt: Date.now()
    };
    activeScene.annotations.push(a);
    paintMarker(a);
    renderAnnoList();
    updateAnnoEmpty();
    refreshAnnoCount();
    save();
    return a;
  }

  function deleteAnnotation(id) {
    const i = activeScene.annotations.findIndex((x) => x.id === id);
    if (i < 0) return;
    activeScene.annotations.splice(i, 1);
    const el = markerEls.get(id);
    if (el) el.remove();
    markerEls.delete(id);
    if (state.selectedId === id) { state.selectedId = null; closeDetail(); }
    renderAnnoList();
    updateAnnoEmpty();
    refreshAnnoCount();
    save();
  }

  function refreshAnnoCount() {
    $("#annoCount").textContent = activeScene ? activeScene.annotations.length : 0;
  }
  function updateAnnoEmpty() {
    const n = activeScene ? activeScene.annotations.length : 0;
    $("#annoEmpty").style.display = n ? "none" : "";
  }

  function renderAnnoList() {
    const list = $("#annoList");
    list.innerHTML = "";
    if (!activeScene) return;
    activeScene.annotations.forEach((a) => {
      const it = document.createElement("button");
      it.className = "anno-item" + (a.id === state.selectedId ? " on" : "") + (a.visible === false ? " off" : "");
      it.dataset.id = a.id;
      it.innerHTML = '<span class="ai-dot"></span><span class="ai-main"><span class="ai-name"></span><span class="ai-sub"></span></span><span class="ai-eye">◉</span><span class="ai-del">✕</span>';
      it.querySelector(".ai-dot").style.color = a.color || COLORS[0];
      it.querySelector(".ai-dot").style.background = a.color || COLORS[0];
      it.querySelector(".ai-name").textContent = a.name || "未命名";
      it.querySelector(".ai-sub").textContent = a.tag || (a.desc ? a.desc.slice(0, 18) : "双击画面中的标注可编辑");
      it.addEventListener("click", (e) => {
        if (e.target.classList.contains("ai-del")) { deleteAnnotation(a.id); return; }
        if (e.target.classList.contains("ai-eye")) {
          a.visible = a.visible === false;
          paintMarker(a); renderAnnoList(); save();
          return;
        }
        // 床位列表里的床：走「看整张床」的导览机位，而不是怼近景
        const bi = bedList().indexOf(a);
        if (bi >= 0) { goBed(bi, { card: true }); }
        else { selectAnnotation(a.id, true); focusAnnotation(a); }
      });
      list.appendChild(it);
    });
    refreshAnnoCount();
    updateAnnoEmpty();
    syncTourUI();
  }

  function focusAnnotation(a) {
    const w = worldOf(a.pos);
    const dir = camera.position.clone().sub(controls.target).normalize();
    const dist = clamp(camera.position.distanceTo(controls.target), 1.2, 4);
    flyTo(w.clone().add(dir.multiplyScalar(dist)), w, 620);
  }

  /* ---------------- 拾取 ---------------- */
  const raycaster = new THREE.Raycaster();
  const _ndc = new THREE.Vector2();
  const _pickSz = new THREE.Vector3();
  let raycastBroken = false;

  function aimRay(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    _ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(_ndc, camera);
  }

  // 一次射线拾取：只要落在屋子范围里、又不是贴脸的噪点，才算有效落点。
  // 泼溅模型里常有大团半透明「雾点」飘在镜头前，不加这一步的话标注会被它吸到半空。
  function castSplat(clientX, clientY, maxN) {
    if (!sceneRoot || !activeScene || activeScene.kind !== "file" || raycastBroken) return null;
    const n = splatCount();
    if (!(n > 0 && n < (maxN || 900000))) return null;
    aimRay(clientX, clientY);
    let hits;
    try { hits = raycaster.intersectObject(sceneRoot, false); }
    catch (e) { raycastBroken = true; return null; }
    if (!hits || !hits.length) return null;
    const b = currentBounds, s = b.getSize(_pickSz), span = Math.max(Math.min(s.x, s.z), 0.1);
    const mx = span * 0.06, my = span * 0.12, near = span * 0.015;
    for (let i = 0; i < hits.length; i++) {
      const p = hits[i] && hits[i].point;
      if (!p) continue;
      if (p.x < b.min.x - mx || p.x > b.max.x + mx) continue;
      if (p.z < b.min.z - mx || p.z > b.max.z + mx) continue;
      if (p.y < b.min.y - my || p.y > b.max.y + my) continue;
      if (camera.position.distanceTo(p) < near) continue;
      return p.clone();
    }
    return null;
  }

  // 点一下落在哪：正中 + 四周 4 个采样各打一条射线，取「深度居中」的那条 ——
  // 即使有一两条被前景雾点或标注缝里的空洞挡到，落点仍贴着主体表面。
  function pickPoint(clientX, clientY) {
    const pts = [];
    const p0 = castSplat(clientX, clientY);
    if (p0) pts.push(p0);
    const offs = [[-6, -5], [6, -5], [-6, 5], [6, 5]];
    for (const [ox, oy] of offs) { const p = castSplat(clientX + ox, clientY + oy); if (p) pts.push(p); }
    if (pts.length >= 3) {
      pts.sort((a, b) => camera.position.distanceTo(a) - camera.position.distanceTo(b));
      return { point: pts[pts.length >> 1], hit: true };
    }
    if (pts.length) return { point: pts[0], hit: true };
    // 没有几何命中（模型太大或不是泼溅场景）：退化为「视线前方固定距离」
    aimRay(clientX, clientY);
    const d = clamp(camera.position.distanceTo(controls.target), 1.0, 3.6);
    return { point: camera.position.clone().add(raycaster.ray.direction.clone().multiplyScalar(d)), hit: false };
  }

  /* ---------------- 画布交互 ---------------- */
  let canvasDown = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    canvasDown = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!canvasDown) return;
    const moved = Math.hypot(e.clientX - canvasDown.x, e.clientY - canvasDown.y);
    canvasDown = null;
    if (moved > 6) return;

    if (bedPick) {
      const p = pickPoint(e.clientX, e.clientY);
      placeBedAt(p.point, p.hit);
    } else if (state.annotate) {
      const p = pickPoint(e.clientX, e.clientY);
      const a = addAnnotation(p.point, { name: "新的标注" });
      setAnnotate(false);
      selectAnnotation(a.id, true);
      openEditor(a.id);
      if (!p.hit) toast("已放在视线前方，可在编辑面板里微调位置");
    } else {
      state.selectedId = null;
      markerEls.forEach((el) => el.classList.remove("sel"));
      $$("#annoList .anno-item").forEach((it) => it.classList.remove("on"));
      closeDetail();
    }
  });

  // 标注模式的准星跟着指针（触屏也适用；按下拖动转视角时准星跟着走也不碍事）
  canvas.addEventListener("pointermove", (e) => {
    if (state.annotate || bedPick) moveGhost(e.clientX, e.clientY);
  });
  canvas.addEventListener("pointerleave", () => { if (state.annotate || bedPick) hideGhost(); });

  /* ---------------- 第一人称：拖动转头 / 滚轮迈步 ---------------- */
  let lookDrag = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (!walk.on || e.button !== 0) return;
    lookDrag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    canvas.style.cursor = "grabbing";
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!walk.on) return;
    if (!lookDrag || e.pointerId !== lookDrag.id) return;
    const dx = e.clientX - lookDrag.x;
    const dy = e.clientY - lookDrag.y;
    lookDrag.x = e.clientX; lookDrag.y = e.clientY;
    if (!dx && !dy) return;
    walk.yaw -= dx * 0.0030;
    walk.pitch = clamp(walk.pitch - dy * 0.0026, -1.15, 1.15);
    applyWalkCamera();
  });
  function endLook(e) {
    if (!lookDrag) return;
    if (e && e.pointerId !== undefined && e.pointerId !== lookDrag.id) return;
    lookDrag = null;
    canvas.style.cursor = "";
  }
  canvas.addEventListener("pointerup", endLook);
  canvas.addEventListener("pointercancel", endLook);
  canvas.addEventListener("pointerleave", endLook);

  canvas.addEventListener("wheel", (e) => {
    if (!walk.on) return;
    e.preventDefault();
    const dir = camera.getWorldDirection(new THREE.Vector3());
    dir.y = 0;
    if (dir.lengthSq() < 1e-8) return;
    dir.normalize();
    const step = (e.deltaY > 0 ? -1 : 1) * walkSpeed() * 0.28;
    walkMove(dir.clone().multiplyScalar(step));
  }, { passive: false });

  function setAnnotate(on) {
    if (on && bedPick) cancelBedPick(true);   // 逐张点床和普通标注模式互斥
    state.annotate = !!on;
    $("#btnAnno").classList.toggle("on", state.annotate);
    canvas.style.cursor = state.annotate ? "crosshair" : "";
    $("#annoTip").textContent = state.annotate
      ? "准星对准哪里就标在哪里：在画面里点一下即可落点。"
      : "点「添加标注」后，在画面里点一下就能落点；拖动圆点可以贴着床板 / 桌面挪。";
    if (!state.annotate) hideGhost();
  }

  // 标注模式下的准星：跟着鼠标走，提前告诉你会标在哪
  const ghostEl = document.getElementById("annoGhost");
  function moveGhost(x, y) {
    if (!ghostEl) return;
    ghostEl.hidden = false;
    ghostEl.style.transform = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0)";
  }
  function hideGhost() { if (ghostEl) ghostEl.hidden = true; }

  /* ---------------- 场景列表 UI ---------------- */
  function renderSceneList() {
    const box = $("#sceneList");
    box.innerHTML = "";
    const files = store.scenes.filter((s) => s.kind === "file").sort((a, b) => b.addedAt - a.addedAt);
    if (!files.length) {
      const p = document.createElement("p");
      p.className = "tip";
      p.textContent = "还没有导入过模型。";
      box.appendChild(p);
      return;
    }
    files.forEach((s) => {
      const b = document.createElement("button");
      b.className = "scene-item" + (s.id === store.currentId ? " on" : "");
      b.innerHTML = '<span class="si-ico">◈</span><span class="si-main"><span class="si-name"></span><span class="si-sub"></span></span><span class="si-del">✕</span>';
      b.querySelector(".si-name").textContent = s.name;
      b.querySelector(".si-sub").textContent = fmtSize(s.size || 0) + " · " + new Date(s.addedAt).toLocaleDateString();
      b.addEventListener("click", (e) => {
        if (e.target.classList.contains("si-del")) {
          if (!confirm("从列表里移除「" + s.name + "」？模型文件和该场景的标注都会删掉。")) return;
          idbDel(s.id);
          store.scenes = store.scenes.filter((x) => x.id !== s.id);
          if (store.currentId === s.id) { const d = store.scenes.find((x) => x.kind === "demo"); if (d) switchScene(d.id); }
          save(); renderSceneList();
          return;
        }
        if (s.id !== store.currentId) switchScene(s.id);
      });
      box.appendChild(b);
    });
  }

  /* ---------------- 微调 UI ---------------- */
  // 姿态一改动，包围盒、视高、边界、碰撞范围都跟着变：统一走这里刷新
  let poseSaveTimer = null;
  function applyPoseNow(quick) {
    applySplatTransform();
    homeView = computeHome();
    if (walk.on) { clampWalkPos(camera.position); applyWalkCamera(); }
    clearTimeout(poseSaveTimer);
    if (quick) poseSaveTimer = setTimeout(save, 400);
    else save();
  }

  // 重新按扫描数据找一次水平（清掉手动微调）
  function relevelScene() {
    const t = activeScene && activeScene.transform;
    if (!t || !t.level) return false;
    t.levelOn = true; t.tiltX = 0; t.tiltZ = 0;
    applyPoseNow();
    syncTweakUI();
    syncTuneHud();
    return true;
  }

  // 全部归零，但保留自动水平那一步（不然会歪回原始姿态）
  function resetPose() {
    const old = activeScene.transform;
    activeScene.transform = Object.assign(newTransform(), {
      baseScale: old.baseScale || 1,
      level: old.level || null,
      levelTilt: old.levelTilt || 0,
      levelOn: old.levelOn !== false
    });
    applyPoseNow();
    syncTweakUI();
    syncTuneHud();
  }

  function syncTweakUI() {
    const isFile = activeScene && activeScene.kind === "file";
    $("#tweakBlock").hidden = !isFile;
    if (!isFile) return;
    const t = activeScene.transform;
    $("#twScale").value = Math.log10(t.mul || 1);
    $("#twScaleVal").textContent = (t.mul || 1).toFixed(2) + "×";
    $("#twRot").value = t.rotY || 0;
    $("#twRotVal").textContent = Math.round(t.rotY || 0) + "°";
    $("#twY").value = t.yOff || 0;
    $("#twYVal").textContent = (t.yOff || 0).toFixed(2);
    $("#twFlip").checked = t.flip !== false;
    $("#chkLevel").checked = t.levelOn !== false && !!t.level;
    $("#chkLevel").disabled = !t.level;
    $("#twPitch").value = t.tiltX || 0;
    $("#twPitchVal").textContent = (t.tiltX || 0).toFixed(1) + "°";
    $("#twRoll").value = t.tiltZ || 0;
    $("#twRollVal").textContent = (t.tiltZ || 0).toFixed(1) + "°";
    $("#btnRelevel").disabled = !t.level;
    $("#levelState").textContent = t.level
      ? (t.levelOn === false ? "已关闭，当前显示原始姿态" : "已校正 " + (t.levelTilt || 0).toFixed(0) + "°")
      : "这个格式读不到几何，无法自动校正";
    syncTuneHud();
  }

  function bindTweak() {
    // 改完姿态，视高和边界都会变，站在屋里时要重新贴地
    function refresh() { applyPoseNow(); }
    $("#twScale").addEventListener("input", (e) => {
      const t = activeScene.transform;
      t.mul = Math.pow(10, parseFloat(e.target.value));
      $("#twScaleVal").textContent = t.mul.toFixed(2) + "×";
      refresh();
    });
    $("#twRot").addEventListener("input", (e) => {
      const t = activeScene.transform;
      t.rotY = parseFloat(e.target.value);
      $("#twRotVal").textContent = Math.round(t.rotY) + "°";
      refresh();
    });
    $("#twY").addEventListener("input", (e) => {
      const t = activeScene.transform;
      t.yOff = parseFloat(e.target.value);
      $("#twYVal").textContent = (t.yOff || 0).toFixed(2);
      refresh();
    });
    $("#twFlip").addEventListener("change", (e) => {
      activeScene.transform.flip = e.target.checked;
      refresh();
    });
    $("#chkLevel").addEventListener("change", (e) => {
      activeScene.transform.levelOn = e.target.checked;
      refresh();
      syncTweakUI();
      toast(e.target.checked ? "已按扫描数据把屋子摆平" : "已关闭自动校正，显示模型原始姿态", null, 2600);
    });
    $("#twPitch").addEventListener("input", (e) => {
      activeScene.transform.tiltX = parseFloat(e.target.value);
      $("#twPitchVal").textContent = activeScene.transform.tiltX.toFixed(1) + "°";
      refresh();
    });
    $("#twRoll").addEventListener("input", (e) => {
      activeScene.transform.tiltZ = parseFloat(e.target.value);
      $("#twRollVal").textContent = activeScene.transform.tiltZ.toFixed(1) + "°";
      refresh();
    });
    $("#btnRelevel").addEventListener("click", () => {
      if (!relevelScene()) { toast("这个文件里没有可用的几何数据，只能用下面两个滑块手动调", "warn"); return; }
      toast("已按扫描数据重新摆平（原始倾斜 " + (activeScene.transform.levelTilt || 0).toFixed(0) + "°）");
    });
    $("#btnResetTweak").addEventListener("click", () => {
      resetPose();
      toast("已恢复默认姿态（保留水平校正）");
    });
    $$("[data-tune]").forEach((b) => {
      b.addEventListener("click", () => setTune(!tune.on));
    });
  }

  /* ---------------- 多视角 · 床位切换 ---------------- */
  // 看房动线：先看固定机位（进门 / 全景 / 俯视），再逐张床切换「下铺 / 上铺」。
  // 坐标不写死：床位取标注位置，机位按包围盒和「空地网格」现场算，
  // 换模型、换宿舍、挪标注之后仍然对得上。
  const BED_RE = /铺|床|bunk|bed/i;
  const tour = { idx: -1, level: "lower", cam: null };

  function bedList() {
    if (!activeScene) return [];
    const annos = activeScene.annotations || [];
    const beds = annos.filter((a) => BED_RE.test((a.name || "") + " " + (a.tag || "")));
    return beds.length ? beds : annos.slice();
  }

  // 这张床标注自己更像上铺还是下铺：先看标签/名字，再看标注在房间里的高度
  function bedOwnLevel(a) {
    const t = (a.tag || "") + " " + (a.name || "");
    if (/上铺|上床|upper/i.test(t)) return "upper";
    if (/下铺|下床|lower/i.test(t)) return "lower";
    if (!sceneRoot) return "lower";
    const w = worldOf(a.pos), b = currentBounds, s = b.getSize(new THREE.Vector3());
    return (w.y - b.min.y) / Math.max(s.y, 1e-3) > 0.56 ? "upper" : "lower";
  }

  // 房间自身坐标系：俯视平面上对探针点做主成分（长边 = 第一主轴），
  // 再用 1%–99% 分位定出真实的长/宽与中心。
  // 模型在画面里可能是斜着摆的（自动校正只管竖直），找床位、给机位都按屋子自己的长边来算。
  function roomFrame() {
    const b = currentBounds, s = b.getSize(new THREE.Vector3()), bc = b.getCenter(new THREE.Vector3());
    const out = { ax: bc.x, az: bc.z, ux: 1, uz: 0, vx: 0, vz: 1, cu: 0, cv: 0, hu: s.x / 2, hv: s.z / 2 };
    if (s.z > s.x) { out.ux = 0; out.uz = 1; out.vx = -1; out.vz = 0; out.hu = s.z / 2; out.hv = s.x / 2; }
    if (!probePts || probePts.length < 90 || !sceneRoot) return out;
    const m = sceneRoot.matrixWorld, v = new THREE.Vector3();
    const n = probePts.length / 3, step = Math.max(1, Math.floor(n / 3500));
    const xs = [], zs = [];
    for (let i = 0; i < n; i += step) {
      v.set(probePts[i * 3], probePts[i * 3 + 1], probePts[i * 3 + 2]).applyMatrix4(m);
      xs.push(v.x); zs.push(v.z);
    }
    const k = xs.length;
    if (k < 40) return out;
    let mx = 0, mz = 0;
    for (let i = 0; i < k; i++) { mx += xs[i]; mz += zs[i]; }
    mx /= k; mz /= k;
    let cxx = 0, cxz = 0, czz = 0;
    for (let i = 0; i < k; i++) { const dx = xs[i] - mx, dz = zs[i] - mz; cxx += dx * dx; cxz += dx * dz; czz += dz * dz; }
    const ang = 0.5 * Math.atan2(2 * cxz, cxx - czz);
    let ux = Math.cos(ang), uz = Math.sin(ang), vx = -uz, vz = ux;
    let us = new Float32Array(k), vs = new Float32Array(k);
    for (let i = 0; i < k; i++) { const dx = xs[i] - mx, dz = zs[i] - mz; us[i] = dx * ux + dz * uz; vs[i] = dx * vx + dz * vz; }
    us.sort(); vs.sort();
    const q = (arr, r) => arr[clamp(Math.round(r * (k - 1)), 0, k - 1)];
    let wu = (q(us, 0.99) - q(us, 0.01)) / 2, wv = (q(vs, 0.99) - q(vs, 0.01)) / 2;
    if (wu < wv) {
      // 换成「长边作 u」：新 u = 旧 v，新 v = -旧 u
      const t1 = ux, t2 = uz; ux = vx; uz = vz; vx = -t1; vz = -t2;
      const nu = new Float32Array(k), nv = new Float32Array(k);
      for (let i = 0; i < k; i++) { const dx = xs[i] - mx, dz = zs[i] - mz; nu[i] = dx * ux + dz * uz; nv[i] = dx * vx + dz * vz; }
      nu.sort(); nv.sort(); us = nu; vs = nv;
      const tw = wu; wu = wv; wv = tw;
    }
    const u0 = q(us, 0.01), u1 = q(us, 0.99), v0 = q(vs, 0.01), v1 = q(vs, 0.99);
    return {
      ax: mx, az: mz, ux, uz, vx, vz,
      cu: (u0 + u1) / 2, cv: (v0 + v1) / 2,
      hu: Math.max((u1 - u0) / 2, 0.1), hv: Math.max((v1 - v0) / 2, 0.1)
    };
  }
  function frameXZ(F, u, v) { return { x: F.ax + u * F.ux + v * F.vx, z: F.az + u * F.uz + v * F.vz }; }
  function toFrame(F, x, z) { const dx = x - F.ax, dz = z - F.az; return { u: dx * F.ux + dz * F.uz, v: dx * F.vx + dz * F.vz }; }

  // 某个机位附近「空不空」：看探针点里离这个水平位置最近的点有多远（只算相机高度附近那一层）。
  function probeClear(px, py, pz, s) {
    if (!probePts || probePts.length < 90 || !sceneRoot) return 9;
    const m = sceneRoot.matrixWorld, v = new THREE.Vector3();
    const lo = py - s.y * 0.2, hi = py + s.y * 0.2;
    const n = probePts.length / 3, step = Math.max(1, Math.floor(n / 3000));
    let best = 9;
    for (let i = 0; i < n; i += step) {
      v.set(probePts[i * 3], probePts[i * 3 + 1], probePts[i * 3 + 2]).applyMatrix4(m);
      if (v.y < lo || v.y > hi) continue;
      const d = Math.hypot(v.x - px, v.z - pz);
      if (d < best) best = d;
    }
    return best;
  }

  // 从机位到床位的「视线走廊」通不通：沿线段取几个点，看附近有没有家具/床帘挡着
  function sightClear(p, t, s) {
    if (!probePts || probePts.length < 90 || !sceneRoot) return 9;
    const m = sceneRoot.matrixWorld, v = new THREE.Vector3();
    const n = probePts.length / 3, step = Math.max(1, Math.floor(n / 3000));
    const dx = t.x - p.x, dy = t.y - p.y, dz = t.z - p.z;
    const L2 = dx * dx + dy * dy + dz * dz || 1;
    let best = 9;
    for (let i = 0; i < n; i += step) {
      v.set(probePts[i * 3], probePts[i * 3 + 1], probePts[i * 3 + 2]).applyMatrix4(m);
      const k2 = ((v.x - p.x) * dx + (v.y - p.y) * dy + (v.z - p.z) * dz) / L2;
      if (k2 < 0.08 || k2 > 0.9) continue;     // 只查相机和床之间那一段
      const qx = p.x + dx * k2, qy = p.y + dy * k2, qz = p.z + dz * k2;
      const d = Math.hypot(v.x - qx, v.y - qy, v.z - qz);
      if (d < best) best = d;
    }
    return best;
  }

  // 床位机位（看「大体」不看特写）：
  // 顺着屋子长边，把相机摆在过道里（中轴带）离这张床最远、又不被家具挡住的空位，
  // 斜着看向床位所在的整列（下桌 + 上铺）：既有整张床，也能看出它在屋子里的位置。
  function bedPose(level) {
    const beds = bedList();
    const a = beds[tour.idx];
    if (!a || !sceneRoot) return null;
    const b = currentBounds, s = b.getSize(new THREE.Vector3());
    const F = roomFrame();
    const w = worldOf(a.pos);
    const lv = level || tour.level;
    const span = Math.max(Math.min(F.hu, F.hv) * 2, 0.1);
    // 目标：整列床的中间高度（上铺看上半截，下铺看桌面到床板）
    const t = new THREE.Vector3(w.x, b.min.y + s.y * (lv === "upper" ? 0.56 : 0.42), w.z);
    const fp = toFrame(F, w.x, w.z);
    const camY0 = b.min.y + s.y * (lv === "upper" ? 0.60 : 0.48);
    const camY = clamp(camY0, b.min.y + s.y * 0.2, b.max.y - s.y * 0.08);
    const pad = Math.max(span * 0.07, 0.12);
    const want = span * 0.88, nearD = span * 0.40, farD = span * 1.0;
    const needC = span * 0.085, needS = span * 0.065;

    // 候选机位：过道中轴附近（v≈房间中线）× 沿长边前后多个位置 × 略偏床对面一侧
    const cands = [];
    for (const dv of [0, -0.12, 0.12]) {
      const v = F.cv + dv * F.hv;
      for (let i = 0; i <= 8; i++) {
        const u = F.cu - F.hu + pad + (F.hu * 2 - pad * 2) * (i / 8);
        const p2 = frameXZ(F, u, v);
        const dist = Math.hypot(p2.x - w.x, p2.z - w.z);
        if (dist < nearD || dist > farD) continue;
        const p = new THREE.Vector3(p2.x, camY, p2.z);
        const clr = probeClear(p.x, camY, p.z, s);
        const sight = sightClear(p, t, s);
        const ok = clr >= needC && sight >= needS;
        // 越「够得着想要的大体距离」越好；同距离下优先贴近过道中线
        const score = (ok ? 100 : 0) + Math.min(dist, want) - Math.abs(dv) * span * 0.25;
        cands.push({ p, dist, ok, score });
      }
    }
    cands.sort((x, y) => y.score - x.score);
    let pick = cands[0];
    if (!pick) {
      let ddx, ddz;
      // 极端尺寸（极小房间等）：沿「床 → 房间中心」方向退到 0.7 跨度处
      const c2 = frameXZ(F, F.cu, F.cv);
      ddx = c2.x - w.x; ddz = c2.z - w.z;
      const dl = Math.hypot(ddx, ddz) || 1;
      const d = Math.min(Math.max(dl, span * 0.45), span * 0.8);
      return { p: new THREE.Vector3(w.x + ddx / dl * d, camY, w.z + ddz / dl * d), t };
    }
    return { p: pick.p, t };
  }

  function goBed(idx, opts) {
    opts = opts || {};
    const beds = bedList();
    if (!beds.length) { toast("还没有床位标注：点床位名 →「生成四个床位标注」", null, 3000); return; }
    const n = beds.length;
    tour.idx = ((idx % n) + n) % n;
    const a = beds[tour.idx];
    if (!opts.keepLevel) tour.level = bedOwnLevel(a);
    if (walk.on) exitWalk();
    const pose = bedPose();
    if (!pose) return;
    tour.cam = null;
    flyTo(pose.p, pose.t, 720);
    syncTourUI();
    // 高亮这枚标注，但不弹详情卡（免得挡住床）
    selectAnnotation(a.id, opts.card === true);
    closeBedMenu();
  }

  // 「机位」和「床位」是互斥的高亮：切到机位时把床位选中清掉，避免两处同时亮
  function clearBedSel() {
    tour.idx = -1;
    tour.cam = null;
    if (state.selectedId && activeScene) {
      const beds = bedList();
      const sel = activeScene.annotations.find((x) => x.id === state.selectedId);
      if (sel && beds.indexOf(sel) >= 0) selectAnnotation(null, false);
    }
  }

  // 固定机位：进门 = 进屋参观的站位；全景 = 默认斜视；俯视 = 掀顶俯视
  function goCam(name) {
    if (!activeScene) return;
    if (walk.on) exitWalk();
    clearBedSel();
    const b = currentBounds, s = b.getSize(new THREE.Vector3());
    const c = b.getCenter(new THREE.Vector3());
    let pose;
    if (name === "door") {
      const sp = findSpawn(b, s);
      const px = sp ? sp.x : c.x, pz = sp ? sp.z : c.z;
      pose = {
        p: new THREE.Vector3(px, b.min.y + eyeBase(), pz),
        t: new THREE.Vector3(c.x, b.min.y + s.y * 0.42, c.z)
      };
      // 站位和房间中心重合时，朝全景方向退半步，保证能看见整个屋子
      if (Math.hypot(pose.p.x - c.x, pose.p.z - c.z) < Math.min(s.x, s.z) * 0.08) {
        const hp = (homeView || computeHome()).p;
        pose.p.x = c.x + (hp.x - c.x) * 0.55;
        pose.p.z = c.z + (hp.z - c.z) * 0.55;
      }
    } else if (name === "top") {
      pose = viewPose("top");
    } else {
      name = "iso";
      pose = homeView || computeHome();
    }
    closeBedMenu();
    tour.cam = name;
    flyTo(pose.p, pose.t, 760);
    syncTourUI();
  }

  function closeBedMenu() {
    const m = $("#bedMenu");
    if (m) m.classList.add("hidden");
  }

  function renderBedMenu() {
    const menu = $("#bedMenu");
    if (!menu) return;
    const beds = bedList();
    menu.innerHTML = "";
    if (!beds.length) {
      const tip = document.createElement("div");
      tip.className = "bm-empty";
      tip.style.cssText = "padding:8px 9px;font-size:11px;line-height:1.6;color:var(--muted)";
      tip.textContent = activeScene && activeScene.annotations.length
        ? "场景里还没有床位标注：可以逐张点床（最准），也可以按家具先估 4 个位置再拖。"
        : "还没有床位标注。逐张点床最准：依次点 4 张床就标好了。";
      menu.appendChild(tip);
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "bm-item bm-pick";
      pick.innerHTML = '<span class="bm-dot" style="background:var(--accent)"></span>◎ 逐张点床（依次点 4 张，最准）';
      pick.addEventListener("click", () => { closeBedMenu(); startBedPick(); });
      menu.appendChild(pick);
      const add = document.createElement("button");
      add.type = "button";
      add.className = "bm-item bm-add";
      add.textContent = "＋ 按家具估算 4 个床位（再拖微调）";
      add.addEventListener("click", () => {
        closeBedMenu();
        bedPreset();
        tour.idx = 0;
        goBed(0);
      });
      menu.appendChild(add);
    } else {
      beds.forEach((a, i) => {
        const lv = bedOwnLevel(a);
        const b = document.createElement("button");
        b.type = "button";
        b.className = "bm-item" + (i === tour.idx ? " on" : "");
        const dot = document.createElement("span");
        dot.className = "bm-dot";
        dot.style.background = a.color || COLORS[0];
        const nm = document.createElement("span");
        nm.className = "bm-name";
        nm.textContent = a.name || "未命名";
        const lvEl = document.createElement("i");
        lvEl.textContent = lv === "upper" ? "上铺" : "下铺";
        b.appendChild(dot); b.appendChild(nm); b.appendChild(lvEl);
        b.addEventListener("click", () => goBed(i));
        menu.appendChild(b);
      });
      const add = document.createElement("button");
      add.type = "button";
      add.className = "bm-item bm-add";
      add.textContent = "＋ 再加一组床铺标注";
      add.addEventListener("click", () => { closeBedMenu(); bedPreset(); });
      menu.appendChild(add);
    }
    // 贴着「床位」按钮弹出，并保证不跑出屏幕
    const anchor = $("#bedNow");
    const r = anchor.getBoundingClientRect();
    menu.classList.remove("hidden");
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let left = Math.min(r.left, window.innerWidth - mw - 10);
    left = Math.max(10, left);
    let top = r.bottom + 7;
    if (top + mh > window.innerHeight - 10) top = Math.max(10, r.top - mh - 7);
    menu.style.left = left + "px";
    menu.style.top = top + "px";
  }

  function toggleBedMenu() {
    const m = $("#bedMenu");
    if (!m) return;
    if (!m.classList.contains("hidden")) { closeBedMenu(); return; }
    renderBedMenu();
  }

  // 导览条状态：机位高亮、床位名、上/下铺开关；没有标注时给出引导
  function syncTourUI() {
    const bar = $("#tourbar");
    if (!bar) return;
    if (activeScene && tour.idx >= bedList().length) tour.idx = bedList().length ? 0 : -1;
    const beds = bedList();
    const a = tour.idx >= 0 ? beds[tour.idx] : null;
    const nameEl = $("#bedName"), tagEl = $("#bedTag"), dotEl = $("#bedDot");
    if (nameEl) nameEl.textContent = a ? (a.name || "未命名") : (beds.length ? "选择床位" : "未设置床位");
    if (tagEl) tagEl.textContent = a ? (tour.level === "upper" ? "上铺" : "下铺") : "";
    if (dotEl) {
      dotEl.style.background = a ? (a.color || COLORS[0]) : "";
      dotEl.classList.toggle("off", !a);
    }
    const prev = $("#bedPrev"), next = $("#bedNext");
    if (prev) prev.disabled = beds.length < 2;
    if (next) next.disabled = beds.length < 2;
    $$("#tourbar .tb-chip").forEach((b) => b.classList.toggle("on", b.dataset.cam === tour.cam));
    $$("#bedLevel button").forEach((b) => b.classList.toggle("on", b.dataset.level === tour.level));
  }

  function bindTour() {
    $$("#tourbar .tb-chip").forEach((b) => {
      b.addEventListener("click", () => goCam(b.dataset.cam));
    });
    $("#bedPrev").addEventListener("click", () => {
      const beds = bedList();
      if (!beds.length) { goBed(0); return; }
      goBed(tour.idx < 0 ? 0 : tour.idx - 1);
    });
    $("#bedNext").addEventListener("click", () => goBed(tour.idx < 0 ? 0 : tour.idx + 1));
    $("#bedNow").addEventListener("click", (e) => { e.stopPropagation(); toggleBedMenu(); });
    $$("#bedLevel button").forEach((b) => {
      b.addEventListener("click", () => {
        tour.level = b.dataset.level;
        if (tour.idx < 0) {
          if (bedList().length) goBed(0, { keepLevel: true });
          else syncTourUI();
          return;
        }
        goBed(tour.idx, { keepLevel: true });
      });
    });
    // 点别处收起床位菜单
    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest("#bedMenu") && !e.target.closest("#bedNow")) closeBedMenu();
    });
    window.addEventListener("resize", closeBedMenu);
  }

  /* ---------------- 四张床铺 ---------------- */
  const BED_NAMES = ["室友A的小铺", "室友B的小铺", "室友C的小铺", "室友D的小铺"];
  let bedPick = null;   // 逐张点床：{ i }，i = 下一张要点第几张

  // 逐张点床：准星点到哪张床，标注就落在哪张床上（鼠标 / 手指都行），4 下点完
  function startBedPick() {
    if (!activeScene) return;
    if (activeScene.kind === "demo") { bedPreset(); return; }
    setAnnotate(false);
    hideGhost();
    bedPick = { i: 0 };
    $("#btnAnno").classList.add("on");
    canvas.style.cursor = "crosshair";
    syncBedPickUI();
    toast("逐张点床：依次在画面里点 4 张床，点到哪标到哪；Esc 取消", null, 4200);
  }
  function syncBedPickUI() {
    if (!bedPick) return;
    const i = Math.min(bedPick.i, BED_NAMES.length - 1);
    const gb = ghostEl && ghostEl.querySelector("b");
    if (gb) gb.textContent = "第 " + (i + 1) + " 张床 · " + BED_NAMES[i];
    $("#annoTip").textContent = "正在逐张点床：请点第 " + (i + 1) + " 张（" + BED_NAMES[i] + "），Esc 取消。";
    if (!$("#editor").classList.contains("hidden")) $("#editor").classList.add("hidden");
  }
  function resetBedPickUI() {
    $("#btnAnno").classList.remove("on");
    canvas.style.cursor = "";
    hideGhost();
    const gb = ghostEl && ghostEl.querySelector("b");
    if (gb) gb.textContent = "点这里落点";
    $("#annoTip").textContent = "点「添加标注」后，在画面里点一下就能落点；拖动圆点可以贴着床板 / 桌面挪。";
  }
  function cancelBedPick(quiet) {
    if (!bedPick) return;
    bedPick = null;
    resetBedPickUI();
    if (!quiet) toast("已取消逐张点床");
  }
  function placeBedAt(worldPoint, hit) {
    if (!bedPick || !worldPoint) return;
    const b = currentBounds, s = b.getSize(new THREE.Vector3());
    const i = bedPick.i;
    const rel = (worldPoint.y - b.min.y) / Math.max(s.y, 1e-3);
    const p = worldPoint.clone();
    p.y += s.y * 0.02;                      // 稍微浮在表面上方，标注圆点不被床板埋住
    const a = addAnnotation(p, {
      name: BED_NAMES[i], tag: rel > 0.46 ? "上铺" : "下铺", color: COLORS[i % COLORS.length],
      desc: "位置不准就拖着圆点贴着床边挪；双击可改名、写详情。"
    });
    bedPick.i++;
    if (bedPick.i >= BED_NAMES.length) {
      bedPick = null;
      resetBedPickUI();
      selectAnnotation(a.id, false);
      toast("4 张床都标好了：点导览条的「床位」逐张看，位置不准就拖圆点贴着床边挪", null, 5200);
    } else {
      syncBedPickUI();
      if (!hit) toast("这一下没打到表面，先按视线前方放了（可在编辑面板里改坐标）", "warn", 2800);
    }
  }

  // 泼溅场景里找 4 个「像床位」的落点：顺着屋子长边排两排（±0.44 半长），
  // 靠两侧墙（±0.62 半宽），每个点再吸附到附近「床铺高度带」里离它最近的真实表面点上——
  // 一生成就大致落在四张床的位置，不再凭空排在镜头前。
  function bedSlots() {
    const b = currentBounds, s = b.getSize(new THREE.Vector3());
    const F = roomFrame();
    // 探针点（世界坐标，抽样到 ~9000 个）
    let pts = null;
    if (probePts && probePts.length >= 90 && sceneRoot) {
      const m = sceneRoot.matrixWorld, v = new THREE.Vector3();
      const n = probePts.length / 3, step = Math.max(1, Math.floor(n / 9000));
      const arr = [];
      for (let i = 0; i < n; i += step) {
        v.set(probePts[i * 3], probePts[i * 3 + 1], probePts[i * 3 + 2]).applyMatrix4(m);
        arr.push(v.x, v.y, v.z);
      }
      pts = arr;
    }
    const ylo = b.min.y + s.y * 0.30, yhi = b.min.y + s.y * 0.78;
    const y0 = b.min.y + s.y * 0.55;
    const slots = [];
    for (const wv of [-0.62, 0.62]) {
      for (const wu of [-0.44, 0.44]) {
        const c = frameXZ(F, F.cu + wu * F.hu, F.cv + wv * F.hv);
        let best = -1, bd = Infinity;
        if (pts) {
          for (let i = 0; i < pts.length; i += 3) {
            const py = pts[i + 1];
            if (py < ylo || py > yhi) continue;
            const dx = pts[i] - c.x, dz = pts[i + 2] - c.z;
            const ldu = dx * F.ux + dz * F.uz, ldv = dx * F.vx + dz * F.vz;
            if (Math.abs(ldu) > F.hu * 0.26 || Math.abs(ldv) > F.hv * 0.34) continue;
            const d = ldu * ldu + ldv * ldv + Math.pow((py - y0) * 0.5, 2);
            if (d < bd) { bd = d; best = i; }
          }
        }
        if (best >= 0) slots.push(new THREE.Vector3(pts[best], pts[best + 1] + s.y * 0.015, pts[best + 2]));
        else slots.push(new THREE.Vector3(c.x, y0, c.z));
      }
    }
    return slots;
  }

  function bedPreset() {
    if (activeScene.kind === "demo") {
      const names = ["室友A的小铺", "室友B的小铺", "室友C的小铺", "室友D的小铺"];
      (demoAnchors || []).forEach((an, i) => {
        addAnnotation(worldOf(an.pos), {
          name: names[i], tag: an.tag, color: COLORS[i % COLORS.length],
          desc: "双击这枚标注，就能改成室友的名字、写上想说的话。"
        });
      });
      selectAnnotation(activeScene.annotations[activeScene.annotations.length - 1].id, false);
      toast("4 张床铺标注已生成");
      return;
    }
    // 泼溅场景：按屋里家具自动找 4 处床位落点
    const b = currentBounds, s = b.getSize(new THREE.Vector3());
    const names = ["室友A的小铺", "室友B的小铺", "室友C的小铺", "室友D的小铺"];
    const slots = bedSlots();
    slots.forEach((p, i) => {
      const rel = (p.y - b.min.y) / Math.max(s.y, 1e-3);
      addAnnotation(p, {
        name: names[i], tag: rel > 0.48 ? "上铺" : "下铺", color: COLORS[i % COLORS.length],
        desc: "位置不准就拖圆点贴着床边挪；双击可改名、写详情。"
      });
    });
    toast("4 个床位已按屋里家具自动定位，哪张不准就拖圆点贴到床边", null, 3800);
  }

  /* ---------------- 导出 / 导入标注 ---------------- */
  function download(filename, text) {
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportJson() {
    const data = {
      app: "云游宿舍",
      version: 1,
      exportedAt: new Date().toISOString(),
      scene: {
        name: activeScene.name,
        kind: activeScene.kind,
        fileName: activeScene.fileName || "",
        transform: activeScene.transform || null
      },
      annotations: activeScene.annotations
    };
    download((activeScene.name || "dorm") + "-标注.json", JSON.stringify(data, null, 2));
    toast("已导出 " + activeScene.annotations.length + " 个标注");
  }

  async function importJson(file) {
    try {
      const text = await file.text();
      const obj = JSON.parse(text);
      const arr = Array.isArray(obj) ? obj : obj.annotations;
      if (!Array.isArray(arr)) throw new Error("格式不对");
      const cleaned = arr.filter((a) => a && Array.isArray(a.pos) && a.pos.length === 3).map((a) => ({
        id: uid(),
        name: String(a.name || "未命名").slice(0, 24),
        tag: String(a.tag || "").slice(0, 12),
        desc: String(a.desc || "").slice(0, 800),
        color: COLORS.includes(a.color) ? a.color : COLORS[Math.floor(Math.random() * COLORS.length)],
        photo: typeof a.photo === "string" ? a.photo : "",
        pos: [Number(a.pos[0]) || 0, Number(a.pos[1]) || 0, Number(a.pos[2]) || 0],
        visible: true,
        createdAt: Date.now()
      }));
      if (!cleaned.length) throw new Error("没有可用的标注");

      let replace = false;
      if (activeScene.annotations.length) {
        replace = confirm("当前场景已有 " + activeScene.annotations.length + " 个标注。\n点「确定」替换它们，点「取消」则追加导入。");
      }
      if (replace) activeScene.annotations = [];
      activeScene.annotations = activeScene.annotations.concat(cleaned);
      activeScene.seeded = true;
      renderMarkers(); renderAnnoList(); save();
      toast("已导入 " + cleaned.length + " 个标注");
    } catch (e) {
      toast("导入失败：" + (e.message || "文件无法解析"), "err");
    }
  }

  /* ---------------- 图片压缩 ---------------- */
  function compressImage(file, max, quality) {
    return new Promise((res, rej) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let w = img.width, h = img.height;
          const scale = Math.min(1, max / Math.max(w, h));
          w = Math.round(w * scale); h = Math.round(h * scale);
          const cv = document.createElement("canvas");
          cv.width = w; cv.height = h;
          cv.getContext("2d").drawImage(img, 0, 0, w, h);
          res(cv.toDataURL("image/jpeg", quality || 0.78));
        };
        img.onerror = () => rej(new Error("图片无法读取"));
        img.src = reader.result;
      };
      reader.onerror = () => rej(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /* ---------------- 宿舍服务：在线报修 / 工单流转 / 安全提示 ---------------- */
  // 纯前端原型：工单存 localStorage("dormtour.tickets.v1")，照片压缩后一起存本机，
  // 不上传任何服务器；「模拟维修端」按钮只用于演示工单流转，真实场景由宿管 / 维修端操作。
  const TK_KEY = "dormtour.tickets.v1";
  const SVC_KEY = "dormtour.service.v1";
  const URG = {
    normal:   { label: "一般", sla: 24 * 3600e3, tip: "24 小时内响应" },
    urgent:   { label: "较急", sla: 4 * 3600e3,  tip: "4 小时内响应" },
    critical: { label: "紧急", sla: 30 * 60e3,   tip: "30 分钟内响应" }
  };
  const STATUS = {
    pending:   { label: "待受理", cls: "wait",   closed: false },
    accepted:  { label: "已受理", cls: "info",   closed: false },
    repairing: { label: "维修中", cls: "work",   closed: false },
    done:      { label: "已完工", cls: "ok",     closed: false },
    rated:     { label: "已评价", cls: "closed", closed: true },
    cancelled: { label: "已撤销", cls: "off",    closed: true }
  };
  // 工单流转：学生端只能催办 / 补充 / 撤销 / 完工确认；推进状态是维修端的事
  const REPAIR_NEXT = {
    pending:   { status: "accepted",  by: "宿管（演示）",     label: "受理工单", text: "宿管已受理，正在安排维修师傅" },
    accepted:  { status: "repairing", by: "维修师傅（演示）", label: "开始维修", text: "维修师傅已接单，正在处理" },
    repairing: { status: "done",      by: "维修师傅（演示）", label: "标记完工", text: "维修师傅已完成维修，请学生确认" }
  };
  const CATS = ["水电", "家具", "门窗锁", "网络", "电器", "其他"];
  const QUICK = [
    { label: "灯不亮 / 没电", cat: "水电", desc: "宿舍灯不亮，或插座没电，已确认不是自己电器的问题。" },
    { label: "插座松动 / 打火", cat: "水电", urg: "critical", desc: "插座松动，插头插上会打火 / 发烫，已经停用，请尽快检修。" },
    { label: "水龙头 / 水管漏水", cat: "水电", desc: "水龙头关不紧 / 水管接口漏水，一直在滴水。" },
    { label: "下水慢 / 地漏堵", cat: "水电", desc: "洗手池或地漏下水很慢，有积水。" },
    { label: "门锁 / 把手卡住", cat: "门窗锁", desc: "门锁或门把手卡住，钥匙不好拧。" },
    { label: "柜门 / 合页松动", cat: "家具", desc: "衣柜或书桌柜门合页松动，关不严。" },
    { label: "桌椅 / 床架晃动", cat: "家具", desc: "椅子或床架晃动，螺丝好像松了。" },
    { label: "网口 / WiFi 不通", cat: "网络", desc: "墙上网口插上没反应（或 WiFi 连不上），已经换网线试过。" }
  ];
  const SELF_CHECK = [
    "<b>停电 / 灯不亮</b>：先看看楼道或隔壁有没有电，可能只是楼层配电箱跳闸，联系宿管合闸；不要自己拆插座、换灯管。",
    "<b>网口 / WiFi 不通</b>：换一根网线、重启一下路由器，确认插的是墙上的网口，再报修。",
    "<b>下水慢 / 有异味</b>：先清理地漏表面的头发和杂物，还不行再报修。",
    "<b>门锁 / 柜门卡</b>：先确认钥匙有没有插到底、合页螺丝是否松动；不要硬拧硬拽，容易把钥匙拧断。"
  ];
  const TIPS = [
    { ico: "电", cat: "用电安全", items: [
      "不使用热得快、电炉、电饭锅、大功率吹风机等违规电器，先看清本楼限电功率。",
      "插排不串联、不放在床上或被褥上；充电器不用时拔掉，人走断电。",
      "插座发烫、冒火花、有焦味：立刻停止使用并报修，不要自己拆面板。"
    ], repair: { cat: "水电", urg: "critical", desc: "插座松动，插头插上会打火 / 发烫，已经停用，请尽快检修。" } },
    { ico: "火", cat: "消防与逃生", items: [
      "不在楼道、楼梯口堆放纸箱和行李箱，保证疏散通道畅通。",
      "入住第一周走一遍：最近的安全出口、楼梯间、灭火器在哪。",
      "不卧床吸烟、不点蜡烛和蚊香；台灯、充电宝远离被褥。"
    ] },
    { ico: "床", cat: "床铺与梯子", items: [
      "上铺护栏要卡到位，睡觉时头朝护栏一侧；不在床沿坐卧打闹。",
      "上下床扶稳梯子，不踩床沿、不拽床帘；梯子踏板松动、打滑要尽快报修。",
      "床架上不挂重物、不私拉乱接插排，床下杂物不挡过道。"
    ], repair: { cat: "家具", desc: "床架 / 上铺梯子晃动，螺丝好像松了。" } },
    { ico: "台", cat: "阳台与窗户", items: [
      "不攀爬窗台、护栏和晾衣杆，不探身擦外窗；不向楼下抛物。",
      "晾衣杆不集中挂太重、太湿的衣物；大风天关好门窗。",
      "窗框、护栏松动，或玻璃有裂纹，第一时间报修并远离。"
    ], repair: { cat: "门窗锁", desc: "窗框 / 护栏松动，或玻璃有裂纹，请尽快处理。" } },
    { ico: "浴", cat: "卫浴与热水", items: [
      "地面有水先冲洗再进人，穿防滑拖鞋；下水慢及时清理。",
      "电热水器洗澡前先断电；闻到燃气味立即开窗、关阀、离开并报警。",
      "水龙头、软管接口滴水会越漏越大，不要拖，尽早报修。"
    ], repair: { cat: "水电", desc: "水龙头关不紧 / 水管接口漏水，一直在滴水。" } },
    { ico: "门", cat: "门禁与财物", items: [
      "离开宿舍随手锁门，钥匙不借外人；贵重物品放进柜子。",
      "不留宿外人，不把门禁卡转借他人；门禁、查寝时间以本楼通知为准。",
      "门锁不好拧、钥匙拔不出来时别硬拽，直接报修。"
    ], repair: { cat: "门窗锁", desc: "门锁或门把手卡住，钥匙不好拧。" } }
  ];

  const svc = {
    tab: "repair",
    detailId: null,
    lastId: "",
    stars: 5,
    contacts: { house: "", repair: "", other: "" },
    form: { room: "", contact: "", loc: "", locNote: "", cat: "水电", urg: "normal", desc: "", photos: [] }
  };
  let tickets = [];
  let svcSaveTimer = null;

  function loadTickets() {
    try {
      const arr = JSON.parse(localStorage.getItem(TK_KEY) || "[]");
      tickets = Array.isArray(arr) ? arr.filter((t) => t && t.id && t.no) : [];
    } catch (e) { tickets = []; }
  }
  // 存不下时先把旧工单的照片清掉再试——照片是最占地方的部分
  function persistTickets() {
    const write = () => localStorage.setItem(TK_KEY, JSON.stringify(tickets.slice(0, 60)));
    try { write(); return true; }
    catch (e) {
      let stripped = false;
      for (let i = tickets.length - 1; i >= 0; i--) {
        if (tickets[i].photos && tickets[i].photos.length) { tickets[i].photos = []; stripped = true; }
      }
      try { write(); if (stripped) toast("本机存储空间不足，已移除历史工单的照片", "warn", 3200); return true; }
      catch (e2) { toast("本机存储空间不足，工单没能保存", "err", 3200); return false; }
    }
  }
  function loadSvc() {
    try {
      const o = JSON.parse(localStorage.getItem(SVC_KEY) || "{}");
      if (o && o.contacts) svc.contacts = Object.assign({ house: "", repair: "", other: "" }, o.contacts);
      if (o && o.form) { svc.form.room = o.form.room || ""; svc.form.contact = o.form.contact || ""; }
    } catch (e) {}
  }
  function saveSvc() {
    clearTimeout(svcSaveTimer);
    svcSaveTimer = setTimeout(() => {
      try {
        localStorage.setItem(SVC_KEY, JSON.stringify({
          contacts: svc.contacts,
          form: { room: svc.form.room, contact: svc.form.contact }
        }));
      } catch (e) {}
    }, 220);
  }

  /* ---- 时间格式 ---- */
  const pad2 = (n) => String(n).padStart(2, "0");
  function ymd(d) { return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()); }
  function fmtFull(ts) {
    const d = new Date(ts);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function fmtTime(ts) {
    const d = new Date(ts), now = new Date();
    const hm = pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 86400000);
    if (diff === 0) return "今天 " + hm;
    if (diff === 1) return "昨天 " + hm;
    if (diff === 2) return "前天 " + hm;
    const y = d.getFullYear() !== now.getFullYear() ? d.getFullYear() + "年" : "";
    return y + (d.getMonth() + 1) + "月" + d.getDate() + "日 " + hm;
  }
  function fmtLeft(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return "不到 1 分钟";
    if (m < 60) return m + " 分钟";
    const h = Math.floor(m / 60), mm = m % 60;
    if (h < 24) return h + " 小时" + (mm ? " " + mm + " 分" : "");
    const dd = Math.floor(h / 24), hh = h % 24;
    return dd + " 天" + (hh ? " " + hh + " 小时" : "");
  }
  function shortText(s, n) {
    s = String(s || "").replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  }

  /* ---- 工单数据操作 ---- */
  const isClosed = (t) => !!(STATUS[t.status] && STATUS[t.status].closed);

  function nextTicketNo(now) {
    const day = ymd(new Date(now));
    let max = 0;
    tickets.forEach((t) => {
      const m = /^BX-(\d{8})-(\d+)$/.exec(t.no || "");
      if (m && m[1] === day) max = Math.max(max, +m[2]);
    });
    return "BX-" + day + "-" + String(max + 1).padStart(3, "0");
  }

  function createTicket(input) {
    const now = Date.now();
    const urg = URG[input.urg] ? input.urg : "normal";
    const t = {
      id: uid(), no: nextTicketNo(now),
      scene: activeScene ? activeScene.name : "",
      room: String(input.room || "").slice(0, 24),
      contact: String(input.contact || "").slice(0, 30),
      loc: String(input.loc || "公共区域").slice(0, 30),
      locNote: String(input.locNote || "").slice(0, 40),
      cat: String(input.cat || "其他").slice(0, 8),
      urg,
      desc: String(input.desc || "").slice(0, 300),
      photos: (input.photos || []).slice(0, 2),
      status: "pending",
      createdAt: now, updatedAt: now,
      dueAt: now + URG[urg].sla,
      timeline: [{ t: now, status: "pending", by: "学生端", text: "已提交报修单" }],
      rating: null, ratingNote: "",
      demo: !!input.demo
    };
    tickets.unshift(t);
    persistTickets();
    return t;
  }

  function addEvent(t, status, by, text) {
    t.status = status;
    t.updatedAt = Date.now();
    t.timeline.push({ t: t.updatedAt, status, by, text });
    persistTickets();
  }

  function updateSvcBadge() {
    const n = tickets.filter((t) => !isClosed(t)).length;
    [["#svcBadge", n], ["#svcTabBadge", n]].forEach(([sel, v]) => {
      const el = $(sel);
      if (!el) return;
      el.textContent = v > 99 ? "99+" : String(v);
      el.hidden = v === 0;
    });
  }

  /* ---- 报修表单 ---- */
  function renderRepairPhotos() {
    const box = $("#rpPhotos");
    if (!box) return;
    box.innerHTML = "";
    svc.form.photos.forEach((src, i) => {
      const d = document.createElement("div");
      d.className = "rp-photo";
      const img = document.createElement("img");
      img.src = src; img.alt = "现场照片";
      const x = document.createElement("button");
      x.type = "button"; x.className = "rp-photo-del"; x.textContent = "✕"; x.title = "移除";
      x.addEventListener("click", () => { svc.form.photos.splice(i, 1); renderRepairPhotos(); });
      d.appendChild(img); d.appendChild(x); box.appendChild(d);
    });
    if (svc.form.photos.length < 2) {
      const add = document.createElement("button");
      add.type = "button"; add.className = "rp-photo-add";
      add.innerHTML = "＋<span>照片</span>";
      add.addEventListener("click", () => $("#fileRepairPhoto").click());
      box.appendChild(add);
    }
  }

  function syncRepairUI() {
    const f = svc.form;
    $$("#rpQuick .chip-btn").forEach((b, i) => b.classList.toggle("on", f.cat === QUICK[i].cat && f.desc === QUICK[i].desc));
    $$("#rpLoc .chip-btn").forEach((b) => b.classList.toggle("on", b.textContent === f.loc));
    $$("#rpCat .chip-btn").forEach((b) => b.classList.toggle("on", b.textContent === f.cat));
    $$("#rpUrg button").forEach((b) => b.classList.toggle("on", b.dataset.urg === f.urg));
    // 只在值不一致时写回，避免打断正在输入的光标
    [["#rpRoom", f.room], ["#rpContact", f.contact], ["#rpLocNote", f.locNote], ["#rpDesc", f.desc]].forEach(([sel, v]) => {
      const el = $(sel);
      if (el && el.value !== (v || "")) el.value = v || "";
    });
    const c = $("#rpCount");
    if (c) c.textContent = (f.desc || "").length + " / 300";
    renderRepairPhotos();
  }

  function renderRepairForm() {
    const f = svc.form;
    // 常见故障快捷项
    const q = $("#rpQuick");
    if (q) {
      q.innerHTML = "";
      QUICK.forEach((it) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "chip-btn"; b.textContent = it.label;
        b.addEventListener("click", () => {
          f.cat = it.cat; f.desc = it.desc;
          if (it.urg) f.urg = it.urg;
          syncRepairUI();
        });
        q.appendChild(b);
      });
    }
    // 位置：公共区域 + 场景里的床位 + 几个常见位置
    const locBox = $("#rpLoc");
    if (locBox) {
      locBox.innerHTML = "";
      const beds = bedList().map((a) => a.name || "未命名");
      const locs = ["公共区域"].concat(beds, ["书桌", "阳台", "卫浴"]);
      if (f.loc && locs.indexOf(f.loc) < 0) locs.push(f.loc);
      if (!f.loc) f.loc = locs[0];
      locs.forEach((name) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "chip-btn"; b.textContent = name;
        b.addEventListener("click", () => { f.loc = name; syncRepairUI(); });
        locBox.appendChild(b);
      });
    }
    // 故障类型
    const catBox = $("#rpCat");
    if (catBox) {
      catBox.innerHTML = "";
      CATS.forEach((c) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "chip-btn"; b.textContent = c;
        b.addEventListener("click", () => { f.cat = c; syncRepairUI(); });
        catBox.appendChild(b);
      });
    }
    syncRepairUI();
  }

  function submitRepair() {
    const f = svc.form;
    const room = (f.room || "").trim();
    const desc = (f.desc || "").trim();
    if (!room) { toast("先填宿舍楼 / 房间号", "warn"); const el = $("#rpRoom"); if (el) el.focus(); return; }
    if (desc.length < 4) { toast("问题描述至少写 4 个字，方便师傅判断", "warn"); const el = $("#rpDesc"); if (el) el.focus(); return; }
    if (!f.loc) f.loc = "公共区域";
    const t = createTicket({
      room, contact: (f.contact || "").trim(), loc: f.loc, locNote: (f.locNote || "").trim(),
      cat: f.cat, urg: f.urg, desc, photos: f.photos
    });
    // 房间号、联系方式留着下次用；描述和照片清掉
    f.desc = ""; f.photos = []; f.locNote = "";
    saveSvc();
    updateSvcBadge();
    showDone(t);
  }

  function showDone(t) {
    const u = URG[t.urg] || URG.normal;
    const no = $("#doneNo"), card = $("#doneCard");
    if (no) no.textContent = t.no;
    if (card) {
      card.innerHTML =
        "<div><span>报修位置</span><b>" + esc(t.loc + (t.locNote ? "（" + t.locNote + "）" : "")) + "</b></div>" +
        "<div><span>宿舍</span><b>" + esc(t.room) + "</b></div>" +
        "<div><span>故障类型</span><b>" + esc(t.cat + " · " + u.label + "（" + u.tip + "）") + "</b></div>" +
        "<div><span>问题描述</span><b>" + esc(t.desc) + "</b></div>" +
        "<div><span>当前状态</span><b>" + (STATUS[t.status] || {}).label + "</b></div>";
    }
    svc.lastId = t.id;
    setSvcTab("done");
  }

  /* ---- 工单列表 / 详情 ---- */
  function ticketItemHTML(t) {
    const st = STATUS[t.status] || STATUS.pending;
    const now = Date.now();
    let sla = "", slaCls = "";
    if (!isClosed(t)) {
      if (t.status === "done") { sla = "维修端已完工，等你确认"; slaCls = " warn"; }
      else if (now <= t.dueAt) { sla = "还剩 " + fmtLeft(t.dueAt - now); }
      else { sla = "已超时 " + fmtLeft(now - t.dueAt); slaCls = " over"; }
    } else if (t.status === "rated" && t.rating) {
      sla = "已评价 " + "★".repeat(t.rating);
    }
    return '<button class="tk-item" type="button" data-id="' + t.id + '">' +
      '<div class="tk-top"><span class="tk-no">' + esc(t.no) + (t.demo ? '<span class="tk-demo-tag">示例</span>' : "") + "</span>" +
      '<span class="tk-st st-' + st.cls + '">' + st.label + "</span></div>" +
      '<div class="tk-title">' + esc(t.cat + " · " + t.desc) + "</div>" +
      '<div class="tk-sub">' + esc(t.loc + (t.locNote ? "（" + t.locNote + "）" : "") + " · " + t.room) + "</div>" +
      '<div class="tk-foot"><span>' + fmtTime(t.createdAt) + " 提交</span>" +
      (sla ? '<span class="tk-sla' + slaCls + '">' + sla + "</span>" : "") + "</div></button>";
  }

  function renderTicketList() {
    const box = $("#tkBox");
    if (!box) return;
    svc.detailId = null;
    if (!tickets.length) {
      box.innerHTML = '<div class="tk-empty"><div class="tk-empty-ico">🧾</div>' +
        "<p>还没有报修工单。<br>宿舍里什么坏了，点下面按钮提单，进度会一直留在这里。</p>" +
        '<div class="tk-empty-actions"><button class="btn primary small" type="button" data-act="new">＋ 我要报修</button>' +
        '<button class="btn ghost small" type="button" data-act="demo">生成示例工单（体验流转）</button></div></div>';
      return;
    }
    const active = tickets.filter((t) => !isClosed(t));
    const closed = tickets.filter((t) => isClosed(t));
    let html = "";
    if (active.length) {
      html += '<div class="tk-sec">进行中 · ' + active.length + "</div>" + '<div class="tk-list">' + active.map(ticketItemHTML).join("") + "</div>";
    }
    if (closed.length) {
      html += '<div class="tk-sec">已结束 · ' + closed.length + "</div>" + '<div class="tk-list">' + closed.map(ticketItemHTML).join("") + "</div>";
    }
    html += '<div class="tk-tools"><button class="btn ghost small" type="button" data-act="new">＋ 再报一单</button>' +
      '<button class="btn ghost small" type="button" data-act="export">导出工单 JSON</button>' +
      (closed.length ? '<button class="btn ghost small" type="button" data-act="clearClosed">清除已结束</button>' : "") + "</div>";
    box.innerHTML = html;
  }

  function ticketDetailHTML(t) {
    const st = STATUS[t.status] || STATUS.pending;
    const u = URG[t.urg] || URG.normal;
    const now = Date.now();
    const closed = isClosed(t);
    const steps = ["pending", "accepted", "repairing", "done"];
    const stepLabels = { pending: "已提交", accepted: "已受理", repairing: "维修中", done: "已完工" };
    const at = {};
    t.timeline.forEach((e) => { if (e.status && e.status !== "cancelled" && !(e.status in at)) at[e.status] = e.t; });
    const curIdx = t.status === "rated" ? 3 : steps.indexOf(t.status);

    // 进度条（已撤销就不画进度，换成一句说明）
    let stepper = "";
    if (t.status === "cancelled") {
      stepper = '<div class="tk-sla off">工单已撤销，未进入维修流程。需要的话可以重新提交一单。</div>';
    } else {
      stepper = '<div class="tk-stepper">' + steps.map((s, i) => {
        const on = curIdx >= i, cur = curIdx === i;
        const label = s === "done" && t.status === "rated" ? "已评价" : stepLabels[s];
        return (i ? '<i class="tk-line' + (curIdx >= i ? " on" : "") + '"></i>' : "") +
          '<div class="tk-step' + (on ? " on" : "") + (cur ? " cur" : "") + '">' +
          '<i class="tk-dot">' + (on ? "✓" : i + 1) + "</i><b>" + label + "</b><span>" + (at[s] ? fmtTime(at[s]) : "—") + "</span></div>";
      }).join("") + "</div>";
    }

    // 响应时限 / 超时提醒
    let sla = "";
    if (t.status === "rated") {
      const fin = at.done || t.updatedAt;
      sla = '<div class="tk-sla ok">从提交到完工用时 ' + fmtLeft(Math.max(fin - t.createdAt, 0)) + "，感谢你的反馈。</div>";
    } else if (t.status === "done") {
      const fin = at.done || t.updatedAt;
      sla = '<div class="tk-sla ok">维修端已标记完工（用时 ' + fmtLeft(Math.max(fin - t.createdAt, 0)) + "）。请确认：没问题点「确认完工并评价」，没修好点「退回返修」。</div>";
    } else if (!closed) {
      sla = now <= t.dueAt
        ? '<div class="tk-sla ok">响应时限：' + u.tip + " · 预计 " + fmtTime(t.dueAt) + " 前响应，还剩 " + fmtLeft(t.dueAt - now) + "</div>"
        : '<div class="tk-sla over">已超过响应时限（' + u.label + " · " + u.tip + "）：超时 " + fmtLeft(now - t.dueAt) + "，建议点「催办」或直接联系宿管</div>";
    }

    const infoRows = [
      ["宿舍", t.room],
      ["位置", t.loc + (t.locNote ? "（" + t.locNote + "）" : "")],
      ["类型", t.cat + " · " + u.label + "（" + u.tip + "）"],
      ["问题", t.desc],
      ["联系方式", t.contact || "未填写"],
      ["提交时间", fmtFull(t.createdAt)]
    ].map(([k, v]) => "<div><span>" + k + "</span><b>" + esc(v) + "</b></div>").join("");

    const photos = (t.photos && t.photos.length)
      ? '<div class="tk-photos">' + t.photos.map((src) => '<img src="' + esc(src) + '" alt="现场照片">').join("") + "</div>"
      : "";

    const tl = t.timeline.slice().reverse().map((e) => {
      const s = STATUS[e.status] || { cls: "info", label: "" };
      return '<li class="tl-item tl-' + s.cls + '"><i></i><div><div class="tl-top"><b>' + esc(e.text) + "</b><span>" + fmtTime(e.t) + "</span></div>" +
        '<div class="tl-sub">' + esc(e.by || "") + " · " + (s.label || "") + "</div></div></li>";
    }).join("");

    // 学生端能做的事：按状态给不同按钮
    let actions = "";
    if (t.status === "pending") {
      actions = '<button class="btn ghost small" type="button" data-act="urge">催办</button><button class="btn danger small" type="button" data-act="cancel">撤销工单</button>';
    } else if (t.status === "accepted" || t.status === "repairing") {
      actions = '<button class="btn ghost small" type="button" data-act="urge">催办</button>';
    } else if (t.status === "done") {
      actions = '<button class="btn primary small" type="button" data-act="rate">确认完工并评价</button><button class="btn ghost small" type="button" data-act="reopen">没修好，退回返修</button>';
    }

    let extra = "";
    if (t.status === "done") {
      extra += '<div class="tk-rate"><div class="tk-stars" id="tkStars">' +
        [1, 2, 3, 4, 5].map((n) => '<button type="button" data-star="' + n + '" class="' + (n <= svc.stars ? "on" : "") + '">★</button>').join("") +
        '</div><input type="text" id="tkRateNote" maxlength="60" placeholder="评价（选填）：师傅来得快、态度好……" autocomplete="off"></div>';
    }
    if (t.status === "rated" && t.rating) {
      extra += '<div class="tk-rated">我的评价：<span>' + "★".repeat(t.rating) + "☆".repeat(5 - t.rating) + "</span>" + (t.ratingNote ? " · " + esc(t.ratingNote) : "") + "</div>";
    }
    if (!closed) {
      extra += '<div class="tk-note"><input type="text" id="tkNoteInput" maxlength="100" placeholder="追加说明 / 留言，例如：周末下午宿舍有人" autocomplete="off">' +
        '<button class="btn ghost small" type="button" data-act="note">发送</button></div>';
    }

    const nx = REPAIR_NEXT[t.status];
    const demo = nx
      ? '<div class="tk-demo"><div class="tk-demo-t"><b>演示模式 · 模拟维修端</b><span>离线原型没有宿管后台，用这个按钮体验工单往下流转；真实使用时由宿管 / 维修端操作。</span></div>' +
        '<button class="btn ghost small wide" type="button" data-act="advance">模拟维修端：' + nx.label + "</button></div>"
      : "";

    return '<button class="tk-back" type="button" data-act="back">‹ 全部工单</button>' +
      '<div class="tk-detail-head"><div><span class="tk-no">' + esc(t.no) + (t.demo ? '<span class="tk-demo-tag">示例工单</span>' : "") + "</span>" +
      '<div class="tk-title">' + esc(t.cat + " · " + shortText(t.desc, 26)) + "</div></div>" +
      '<span class="tk-st st-' + st.cls + '">' + st.label + "</span></div>" +
      stepper + sla + '<div class="tk-info">' + infoRows + "</div>" + photos +
      '<div class="tk-tl-h">处理记录</div><ol class="tk-tl">' + tl + "</ol>" +
      (actions ? '<div class="tk-actions">' + actions + "</div>" : "") +
      extra + demo +
      '<button class="btn ghost small wide" type="button" data-act="copy">复制工单文本（发给宿管 / 群）</button>';
  }

  function openTicket(id) {
    const t = tickets.find((x) => x.id === id);
    if (!t) { renderTicketList(); return; }
    svc.detailId = id;
    svc.stars = t.rating || 5;
    const box = $("#tkBox");
    if (!box) return;
    box.innerHTML = ticketDetailHTML(t);
    const body = $("#svcBody");
    if (body) body.scrollTop = 0;
  }

  function ticketText(t) {
    const u = URG[t.urg] || URG.normal;
    const st = STATUS[t.status] || {};
    const lines = [
      "【云游宿舍 · 报修工单】" + t.no + (t.demo ? "（示例）" : ""),
      "状态：" + (st.label || ""),
      "宿舍：" + t.room,
      "位置：" + t.loc + (t.locNote ? "（" + t.locNote + "）" : ""),
      "类型：" + t.cat + " · " + u.label + "（" + u.tip + "）",
      "问题：" + t.desc,
      "联系方式：" + (t.contact || "未填写"),
      "提交时间：" + fmtFull(t.createdAt),
      "处理记录："
    ];
    t.timeline.slice().reverse().forEach((e) => {
      lines.push("  · " + fmtFull(e.t) + " 【" + ((STATUS[e.status] || {}).label || "") + "】" + e.text);
    });
    if (t.rating) lines.push("评价：" + "★".repeat(t.rating) + (t.ratingNote ? " " + t.ratingNote : ""));
    return lines.join("\n");
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        toast(okMsg || "已复制");
        return true;
      }
    } catch (e) { /* 无权限或非安全上下文，走下面的兜底 */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      toast(ok ? (okMsg || "已复制") : "复制失败，请手动长按选择文本", ok ? null : "warn");
      return ok;
    } catch (e) { toast("复制失败，请手动选择文本", "warn"); return false; }
  }

  function exportTickets() {
    if (!tickets.length) { toast("还没有工单可以导出"); return; }
    const data = { app: "云游宿舍", kind: "repair-tickets", version: 1, exportedAt: new Date().toISOString(), tickets };
    download("云游宿舍-报修工单-" + ymd(new Date()) + ".json", JSON.stringify(data, null, 2));
    toast("已导出 " + tickets.length + " 条工单");
  }

  function afterTicketChange(t) {
    updateSvcBadge();
    openTicket(t.id);
  }

  function ticketAct(act) {
    const t = tickets.find((x) => x.id === svc.detailId);
    if (act === "new") { setSvcTab("repair"); return; }
    if (act === "demo") {
      const d = createTicket({
        room: "示例 6舍 412", contact: "", loc: "示例 · 2号床", locNote: "梯子第二级",
        cat: "家具", urg: "normal",
        desc: "上床梯子第二级踏板松动、踩上去会晃（示例工单，用来体验流转，可随时撤销或清除）。",
        photos: [], demo: true
      });
      updateSvcBadge();
      openTicket(d.id);
      return;
    }
    if (act === "export") { exportTickets(); return; }
    if (act === "clearClosed") {
      const n = tickets.filter(isClosed).length;
      if (!n) { toast("没有已结束的工单"); return; }
      if (!confirm("清除 " + n + " 条已结束（已评价 / 已撤销）的工单？")) return;
      tickets = tickets.filter((x) => !isClosed(x));
      persistTickets(); updateSvcBadge(); renderTicketList();
      toast("已清除");
      return;
    }
    if (!t) return;
    if (act === "back") { renderTicketList(); return; }
    if (act === "copy") { copyText(ticketText(t), "工单文本已复制，去粘贴给宿管吧"); return; }
    if (act === "urge") {
      if (isClosed(t)) return;
      addEvent(t, t.status, "学生端", "学生催办：麻烦尽快安排处理");
      afterTicketChange(t);
      toast("已催办");
      return;
    }
    if (act === "cancel") {
      if (t.status !== "pending") { toast("已经受理的工单不能直接撤销，可以留言说明", "warn"); return; }
      if (!confirm("撤销这张报修工单？撤销后可以在工单里查看记录，但不能恢复。")) return;
      addEvent(t, "cancelled", "学生端", "学生撤销了工单");
      afterTicketChange(t);
      toast("工单已撤销");
      return;
    }
    if (act === "note") {
      const inp = $("#tkNoteInput");
      const v = ((inp && inp.value) || "").trim();
      if (!v) { toast("先写点要补充的内容", "warn"); if (inp) inp.focus(); return; }
      addEvent(t, t.status, "学生端", "学生补充：" + v.slice(0, 100));
      afterTicketChange(t);
      toast("已记录");
      return;
    }
    if (act === "reopen") {
      if (t.status !== "done") return;
      if (!confirm("确认问题没修好、退回返修？工单会回到「维修中」，维修端需要重新处理。")) return;
      addEvent(t, "repairing", "学生端", "学生反馈没修好，退回返修");
      afterTicketChange(t);
      toast("已退回返修");
      return;
    }
    if (act === "rate") {
      if (t.status !== "done") return;
      const noteEl = $("#tkRateNote");
      t.rating = clamp(svc.stars, 1, 5);
      t.ratingNote = ((noteEl && noteEl.value) || "").trim().slice(0, 60);
      addEvent(t, "rated", "学生端", "学生确认完工，评价 " + "★".repeat(t.rating) + (t.ratingNote ? "：" + t.ratingNote : ""));
      afterTicketChange(t);
      toast("已确认完工，感谢评价");
      return;
    }
    if (act === "advance") {
      const nx = REPAIR_NEXT[t.status];
      if (!nx) return;
      addEvent(t, nx.status, nx.by, nx.text);
      afterTicketChange(t);
      toast("已模拟：" + (STATUS[nx.status] || {}).label);
      return;
    }
  }

  /* ---- 安全提示 ---- */
  function renderTips() {
    [["#ctHouse", "house"], ["#ctRepair", "repair"], ["#ctOther", "other"]].forEach(([sel, key]) => {
      const el = $(sel);
      if (el && el.value !== (svc.contacts[key] || "")) el.value = svc.contacts[key] || "";
    });
    const list = $("#tipList");
    if (!list || list.dataset.ready === "1") return;   // 静态内容只渲染一次
    list.dataset.ready = "1";
    list.innerHTML = "";
    const self = document.createElement("div");
    self.className = "tip-card tip-self";
    self.innerHTML = '<div class="tipc-head"><span class="tipc-ico">查</span><b>报修前先自查（30 秒）</b></div><ul>' +
      SELF_CHECK.map((x) => "<li>" + x + "</li>").join("") + "</ul>";
    list.appendChild(self);
    TIPS.forEach((g, gi) => {
      const card = document.createElement("div");
      card.className = "tip-card";
      card.innerHTML = '<div class="tipc-head"><span class="tipc-ico">' + esc(g.ico) + "</span><b>" + esc(g.cat) + "</b></div><ul>" +
        g.items.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" +
        (g.repair ? '<button class="btn ghost small tipc-repair" type="button" data-tip-repair="' + gi + '">遇到这类问题 → 去报修</button>' : "");
      list.appendChild(card);
    });
    $$("#tipList [data-tip-repair]").forEach((b) => b.addEventListener("click", () => {
      const g = TIPS[+b.dataset.tipRepair];
      const r = (g && g.repair) || {};
      if (r.cat) svc.form.cat = r.cat;
      if (r.desc) svc.form.desc = r.desc;
      if (r.urg) svc.form.urg = r.urg;
      setSvcTab("repair");
      toast("已把描述填进报修单，确认位置后就能提交", null, 2600);
    }));
  }

  /* ---- 弹窗与标签页 ---- */
  function setSvcTab(name) {
    svc.tab = name;
    const tabKey = name === "done" ? "repair" : name;
    $$("#svcTabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tabKey));
    const show = { repair: "paneRepair", done: "paneDone", tickets: "paneTickets", tips: "paneTips" }[name] || "paneRepair";
    ["paneRepair", "paneDone", "paneTickets", "paneTips"].forEach((id) => {
      const el = $("#" + id);
      if (el) el.classList.toggle("hidden", id !== show);
    });
    if (name === "repair") renderRepairForm();
    else if (name === "tickets") renderTicketList();
    else if (name === "tips") renderTips();
    const body = $("#svcBody");
    if (body) body.scrollTop = 0;
  }

  function openService(tab, opts) {
    opts = opts || {};
    loadTickets();
    if (opts.preset) {
      Object.assign(svc.form, opts.preset);
    } else if (!tab || tab === "repair") {
      // 正在看某张床时，报修位置默认填这张床
      const beds = bedList();
      if (tour.idx >= 0 && beds[tour.idx]) svc.form.loc = beds[tour.idx].name || svc.form.loc;
    }
    const m = $("#service");
    if (m) m.classList.remove("hidden");
    setSvcTab(tab || "repair");
    updateSvcBadge();
  }

  function closeService() {
    const m = $("#service");
    if (m) m.classList.add("hidden");
    closeBedMenu();
    saveSvc();
  }

  function bindService() {
    loadSvc();
    loadTickets();
    updateSvcBadge();

    $("#btnService").addEventListener("click", () => openService("repair"));
    $("#svcClose").addEventListener("click", closeService);
    $("#service").addEventListener("click", (e) => { if (e.target.id === "service") closeService(); });
    $$("#svcTabs button").forEach((b) => b.addEventListener("click", () => setSvcTab(b.dataset.tab)));

    // 表单输入（描述 / 位置补充 / 房间号 / 联系方式）
    [["rpRoom", "room"], ["rpContact", "contact"], ["rpLocNote", "locNote"], ["rpDesc", "desc"]].forEach(([id, key]) => {
      const el = $("#" + id);
      if (!el) return;
      el.addEventListener("input", () => {
        svc.form[key] = el.value;
        if (key === "desc") {
          $("#rpCount").textContent = el.value.length + " / 300";
          $$("#rpQuick .chip-btn").forEach((b, i) => b.classList.toggle("on", svc.form.cat === QUICK[i].cat && svc.form.desc === QUICK[i].desc));
        }
        if (key === "room" || key === "contact") saveSvc();
      });
    });
    $$("#rpUrg button").forEach((b) => b.addEventListener("click", () => { svc.form.urg = b.dataset.urg; syncRepairUI(); }));

    $("#fileRepairPhoto").addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!f) return;
      if (svc.form.photos.length >= 2) { toast("最多放 2 张照片", "warn"); return; }
      try {
        const url = await compressImage(f, 640, 0.66);
        svc.form.photos.push(url);
        renderRepairPhotos();
      } catch (err) { toast("照片处理失败，换一张试试", "err"); }
    });
    $("#rpSubmit").addEventListener("click", submitRepair);
    $("#doneCopy").addEventListener("click", () => {
      const t = tickets.find((x) => x.id === svc.lastId);
      if (t) copyText(ticketText(t), "工单文本已复制，去粘贴给宿管吧");
    });
    $("#doneTrack").addEventListener("click", () => { const id = svc.lastId; setSvcTab("tickets"); openTicket(id); });
    $("#doneAgain").addEventListener("click", () => {
      svc.form.desc = ""; svc.form.photos = []; svc.form.locNote = "";
      setSvcTab("repair");
    });

    // 工单列表 / 详情：事件委托（内容会整块重绘）
    $("#tkBox").addEventListener("click", (e) => {
      const star = e.target.closest("[data-star]");
      if (star) {
        svc.stars = +star.dataset.star;
        $$("#tkStars [data-star]").forEach((b) => b.classList.toggle("on", +b.dataset.star <= svc.stars));
        return;
      }
      const item = e.target.closest(".tk-item");
      if (item) { openTicket(item.dataset.id); return; }
      const btn = e.target.closest("[data-act]");
      if (btn) ticketAct(btn.dataset.act);
    });

    // 常用电话：填一次就记住
    [["ctHouse", "house"], ["ctRepair", "repair"], ["ctOther", "other"]].forEach(([id, key]) => {
      const el = $("#" + id);
      if (el) el.addEventListener("input", (e) => { svc.contacts[key] = e.target.value.trim(); saveSvc(); });
    });
  }

  /* ---------------- 状态 ---------------- */
  const state = {
    selectedId: null,
    annotate: false,
    showLabels: true,
    viewMode: "inside",
    autoRotate: false
  };

  /* ---------------- UI 绑定 ---------------- */
  function bindUI() {
    $("#btnImport").addEventListener("click", () => $("#filePly").click());
    $("#filePly").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) importModel(f);
    });
    $("#btnDemo").addEventListener("click", () => {
      const d = store.scenes.find((s) => s.kind === "demo");
      if (d) switchScene(d.id);
    });

    $("#btnAnno").addEventListener("click", () => setAnnotate(!state.annotate));
    $("#btnWalk").addEventListener("click", toggleWalk);
    $("#btnAddAnno").addEventListener("click", () => { setAnnotate(true); toast("在画面里点一下落点"); });
    $("#btnBedPreset").addEventListener("click", bedPreset);

    $("#btnExport").addEventListener("click", exportJson);
    $("#btnImportJson").addEventListener("click", () => $("#fileJson").click());
    $("#fileJson").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) importJson(f);
    });

    $("#chkLabels").addEventListener("change", (e) => { state.showLabels = e.target.checked; });
    $("#chkAll").addEventListener("change", (e) => {
      activeScene.annotations.forEach((a) => { a.visible = e.target.checked; });
      renderMarkers(); renderAnnoList(); save();
    });

    $$(".vb").forEach((b) => {
      if (b.dataset.view) b.addEventListener("click", () => goView(b.dataset.view));
      else if (b.dataset.move) b.addEventListener("click", () => walkOnce(b.dataset.move));
      else if (b.dataset.lift) {
        // 手机上没有键盘：按住「升 / 降」连续升降，松手停住
        const dir = b.dataset.lift;
        const start = (e) => {
          e.preventDefault();
          if (!walk.on) enterWalk({});
          lift.up = dir === "up" ? 1 : 0;
          lift.down = dir === "down" ? 1 : 0;
          b.classList.add("on");
        };
        const stop = () => {
          lift.up = lift.down = 0;
          b.classList.remove("on");
        };
        b.addEventListener("pointerdown", start);
        b.addEventListener("pointerup", stop);
        b.addEventListener("pointercancel", stop);
        b.addEventListener("pointerleave", stop);
        b.addEventListener("contextmenu", (e) => e.preventDefault());
      }
    });
    $("#btnAuto").addEventListener("click", (e) => {
      state.autoRotate = !state.autoRotate;
      controls.autoRotate = state.autoRotate;
      e.currentTarget.classList.toggle("on", state.autoRotate);
    });

    $("#segViewMode").addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;
      state.viewMode = btn.dataset.mode;
      $$("#segViewMode button").forEach((b) => b.classList.toggle("on", b === btn));
      goView("iso");
    });

    $("#btnFull").addEventListener("click", () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
      else document.exitFullscreen();
    });

    // 详情卡
    $("#detailClose").addEventListener("click", () => {
      closeDetail();
      state.selectedId = null;
      markerEls.forEach((el) => el.classList.remove("sel"));
      $$("#annoList .anno-item").forEach((it) => it.classList.remove("on"));
    });
    $("#detailEdit").addEventListener("click", () => openEditor($("#detailCard").dataset.id));
    $("#detailDelete").addEventListener("click", () => {
      const id = $("#detailCard").dataset.id;
      const a = activeScene.annotations.find((x) => x.id === id);
      if (a && confirm("删除标注「" + a.name + "」？")) deleteAnnotation(id);
    });
    $("#detailFocus").addEventListener("click", () => {
      const a = activeScene.annotations.find((x) => x.id === $("#detailCard").dataset.id);
      if (a) focusAnnotation(a);
    });
    $("#detailRepair").addEventListener("click", () => {
      const a = activeScene.annotations.find((x) => x.id === $("#detailCard").dataset.id);
      openService("repair", {
        preset: {
          loc: a ? (a.name || "公共区域") : "公共区域",
          locNote: a && a.tag && !/上铺|下铺/.test(a.tag) ? a.tag : ""
        }
      });
    });

    // 编辑器
    buildSwatches();
    $("#editorClose").addEventListener("click", () => $("#editor").classList.add("hidden"));
    $("#edCancel").addEventListener("click", () => $("#editor").classList.add("hidden"));
    $("#edSave").addEventListener("click", saveEditor);
    $("#edPickPhoto").addEventListener("click", () => $("#filePhoto").click());
    $("#filePhoto").addEventListener("change", async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!f) return;
      try {
        const url = await compressImage(f, 720, 0.78);
        editing.photo = url;
        const prev = $("#edPhotoPreview");
        prev.src = url; prev.hidden = false;
      } catch (err) { toast("图片处理失败", "err"); }
    });
    $("#edClearPhoto").addEventListener("click", () => {
      editing.photo = "";
      $("#edPhotoPreview").hidden = true;
    });
    $("#edMoveFront").addEventListener("click", () => {
      const dir = new THREE.Vector3();
      camera.getWorldDirection(dir);
      const p = camera.position.clone().add(dir.multiplyScalar(2.4));
      const l = toLocal(p);
      $("#edX").value = l[0].toFixed(2);
      $("#edY").value = l[1].toFixed(2);
      $("#edZ").value = l[2].toFixed(2);
    });

    // 帮助
    $("#btnGuide").addEventListener("click", () => $("#help").classList.remove("hidden"));
    $("#helpClose").addEventListener("click", () => $("#help").classList.add("hidden"));
    $("#help").addEventListener("click", (e) => { if (e.target.id === "help") $("#help").classList.add("hidden"); });

    // 移动端抽屉
    $("#btnToggleAnnoPanel").addEventListener("click", () => {
      $("#panelAnno").classList.toggle("open");
      $("#panelScene").classList.remove("open");
    });
    $("#btnToggleScenePanel").addEventListener("click", () => {
      $("#panelScene").classList.toggle("open");
      $("#panelAnno").classList.remove("open");
    });
    $$(".close-panel").forEach((b) => b.addEventListener("click", () => {
      b.closest(".panel").classList.remove("open");
    }));

    // 两侧标签：双击展开，单击给个提示；双击面板标题栏收起
    [["#tabScene", "#panelScene", "#panelAnno"], ["#tabAnno", "#panelAnno", "#panelScene"]].forEach(([t, p, o]) => {
      const tab = $(t), panel = $(p), other = $(o);
      let hintTimer = null;
      tab.addEventListener("click", () => {
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => toast("双击这个标签才展开面板", null, 1700), 250);
      });
      tab.addEventListener("dblclick", () => {
        clearTimeout(hintTimer);
        other.classList.remove("open");
        panel.classList.add("open");
      });
    });
    $$(".panel-head").forEach((h) => {
      h.addEventListener("dblclick", (e) => {
        if (e.target.closest("button")) return;
        h.closest(".panel").classList.remove("open");
      });
    });

    bindTweak();
    bindPerf();
    bindTour();
    bindService();

    // 拖拽导入
    let dragDepth = 0;
    window.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
      dragDepth++; document.body.classList.add("dragging");
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) document.body.classList.remove("dragging");
    });
    window.addEventListener("dragover", (e) => { e.preventDefault(); });
    window.addEventListener("drop", (e) => {
      e.preventDefault();
      dragDepth = 0; document.body.classList.remove("dragging");
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) {
        if (/\.json$/i.test(f.name)) importJson(f); else importModel(f);
      }
    });

    // 快捷键
    window.addEventListener("keydown", (e) => {
      const tag = (e.target.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();

      // 宿舍服务弹窗打开时，键盘只留给输入框和 Esc，别让方向键把场景带着走
      if (!$("#service").classList.contains("hidden")) {
        if (k === "escape") { e.preventDefault(); closeService(); }
        return;
      }
      closeBedMenu();

      // 校正模式下，方向键用来「拧」场景，而不是走路
      if (tune.on) {
        const t = activeScene && activeScene.transform;
        if (!t) { setTune(false); return; }
        const fine = e.shiftKey ? 4 : 1;
        let hit = true;
        if (k === "arrowup") t.tiltX = clamp((t.tiltX || 0) + 0.4 * fine, -60, 60);
        else if (k === "arrowdown") t.tiltX = clamp((t.tiltX || 0) - 0.4 * fine, -60, 60);
        else if (k === "arrowleft") t.tiltZ = clamp((t.tiltZ || 0) - 0.4 * fine, -60, 60);
        else if (k === "arrowright") t.tiltZ = clamp((t.tiltZ || 0) + 0.4 * fine, -60, 60);
        else if (k === "q") t.rotY = wrapDeg((t.rotY || 0) - 2 * fine);
        else if (k === "e") t.rotY = wrapDeg((t.rotY || 0) + 2 * fine);
        else if (k === "w") t.yOff = clamp((t.yOff || 0) + 0.02 * fine, -2, 2);
        else if (k === "s") t.yOff = clamp((t.yOff || 0) - 0.02 * fine, -2, 2);
        else if (k === "+" || k === "=" || k === "add") t.mul = clamp((t.mul || 1) * (1 + 0.02 * fine), 0.2, 6);
        else if (k === "-" || k === "_" || k === "subtract") t.mul = clamp((t.mul || 1) / (1 + 0.02 * fine), 0.2, 6);
        else if (k === "h") { if (!relevelScene()) toast("读不到几何数据，只能手动拧", "warn", 3000); }
        else if (k === "0") resetPose();
        else if (k === "g" || k === "escape") setTune(false);
        else hit = false;
        if (hit) {
          e.preventDefault();
          applyPoseNow(true);
          syncTweakUI();
          syncTuneHud();
        }
        return;
      }

      const dir = MOVE_KEYS[k];
      if (dir) {
        if (!$("#editor").classList.contains("hidden") || !$("#help").classList.contains("hidden")) return;
        const was = held[dir];
        held[dir] = 1;
        // 轻点一下也要有明显的半步，不然慢速下几乎看不出位移
        if (!was && walk.on) walkOnce(dir);
        e.preventDefault();
        return;
      }

      // 升高 / 降低视高：E、Space、PageUp 升，Q、PageDown 降，按住连续升降
      if (k === "e" || k === " " || k === "spacebar" || k === "pageup") {
        e.preventDefault();
        if (!$("#editor").classList.contains("hidden")) return;
        if (!walk.on) { if (!e.repeat) toast("先进屋参观（V），再按 E 把视角升到上铺高度", null, 2400); return; }
        lift.up = 1;
        lift.down = 0;
        return;
      }
      if (k === "q" || k === "pagedown") {
        e.preventDefault();
        if (!$("#editor").classList.contains("hidden")) return;
        if (!walk.on) { if (!e.repeat) toast("先进屋参观（V），再按 Q 降低视角", null, 2400); return; }
        lift.down = 1;
        lift.up = 0;
        return;
      }
      if (k === "shift") shiftHeld = true;

      if (k === "5") goView("top");
      else if (k === "6") goView("iso");
      else if (k === "r") { setEyeLift(0, true); if (walk.on) walk.last = null; goView("reset"); }
      else if (k === "v") toggleWalk();
      else if (k === "g") setTune(!tune.on);
      else if (k === "z") setEyeLift(eyeLift - liftSpeed() * 0.2);
      else if (k === "x") setEyeLift(eyeLift + liftSpeed() * 0.2);
      else if (k === "a") setAnnotate(!state.annotate);
      else if (k === "f") { if (perf.toggleHud) perf.toggleHud(); }
      else if (k === "h") $("#help").classList.toggle("hidden");
      else if (k === "escape") {
        $("#help").classList.add("hidden");
        $("#editor").classList.add("hidden");
        cancelBedPick(true);
        setAnnotate(false);
        closeDetail();
      } else if (k === "delete" && state.selectedId) {
        deleteAnnotation(state.selectedId);
      }
    });

    window.addEventListener("keyup", (e) => {
      const k = (e.key || "").toLowerCase();
      const dir = MOVE_KEYS[k];
      if (dir) held[dir] = 0;
      if (k === "e" || k === " " || k === "spacebar" || k === "pageup") lift.up = 0;
      if (k === "q" || k === "pagedown") lift.down = 0;
      if (k === "shift") shiftHeld = false;
    });
    window.addEventListener("blur", releaseKeys);

    // 相机状态存档
    let camSaveTimer = null;
    controls.addEventListener("end", () => {
      if (!activeScene || walk.on) return;
      clearTimeout(camSaveTimer);
      camSaveTimer = setTimeout(saveCamera, 500);
    });

    window.addEventListener("resize", onResize);
    setTimeout(() => $("#hint").classList.add("fade"), 9000);
  }

  function onResize() {
    const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
    viewCssW = w; viewCssH = h;
    camera.aspect = w / h;
    if (walk.on) camera.fov = walkFov();
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    applyPixelRatio();
  }

  /* ---------------- 主循环 ---------------- */
  let lastLoop = 0;
  function loop(now) {
    const dt = lastLoop ? Math.min((now - lastLoop) / 1000, 0.12) : 0;
    lastLoop = now;
    const animating = stepAnim(now);
    if (!animating && !walk.on) controls.update();
    if (dt > 0 && !animating) stepWalk(dt);
    if (postPipeline) postPipeline.render(scene, camera);
    else renderer.render(scene, camera);
    updateMarkerDOM();
    tickPerf(now);
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    if (!THREE || !Spark) {
      toast("渲染引擎加载失败，请确认 vendor/libs.js 存在", "err");
      return;
    }
    loadStore();

    let demo = store.scenes.find((s) => s.kind === "demo");
    if (!demo) {
      demo = {
        id: "demo", kind: "demo", name: "示例宿舍", size: 0, addedAt: Date.now(),
        transform: newTransform(), camera: null, annotations: [], seeded: false
      };
      store.scenes.unshift(demo);
    }

    bindUI();

    const want = store.scenes.find((s) => s.id === store.currentId);
    const start = want && want.kind === "file" && want.id !== "demo" ? want : demo;
    await switchScene(start.id);

    renderer.setAnimationLoop(loop);
  }

  window.addEventListener("error", (e) => {
    console.error(e.error || e.message);
  });

  // 调试/自动化钩子（不影响正常使用）
  window.__dorm = {
    camera, controls, renderer, perf, walk, sparkRenderer, postPipeline,
    get probePts() { return probePts; },
    get scene() { return activeScene; },
    get root() { return sceneRoot; },
    goView, addAnnotation, openEditor, selectAnnotation, state, bounds: () => currentBounds,
    splatCount, applyPixelRatio, effScale, applySplatTransform, computeHome, overviewPose, autoFloor, autoCeiling,
    enterWalk, exitWalk, toggleWalk, applyWalkCamera, eyeY, walkSpeed,
    tune, setTune, relevelScene, resetPose, applyPoseNow, walkFov, findSpawn,
    get eyeOffset() { return eyeLift; },
    get eyeLift() { return eyeLift; },
    setEyeLift, eyePct, liftSpeed, lift,
    // 宿舍助手
    tour, bedList, goBed, goCam, bedPose, bedOwnLevel, syncTourUI,
    bedSlots, castSplat, pickPoint, probeClear, sightClear, roomFrame, applyHd, setAnnotate,
    startBedPick, cancelBedPick, placeBedAt, get bedPick() { return bedPick; },
    svc, get tickets() { return tickets; }, openService, closeService, setSvcTab,
    openTicket, createTicket, addEvent, ticketAct, ticketText, renderTicketList,
    renderTips, loadTickets, persistTickets, updateSvcBadge, nextTicketNo, isClosed
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
