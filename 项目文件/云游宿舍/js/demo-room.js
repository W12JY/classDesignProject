/* ===================================================
   示例宿舍：用基础几何体程序化搭一间四人间
   返回 { group, bounds, anchors, home }
   =================================================== */
window.buildDemoRoom = function (THREE) {
  const g = new THREE.Group();
  g.name = "demo-room";

  const W = 4.4, D = 4.6, H = 2.75;      // 宽 / 深 / 高
  const M = (c, rough = 0.86, metal = 0) =>
    new THREE.MeshStandardMaterial({ color: c, roughness: rough, metalness: metal });

  const mats = {
    floor: M(0x8d6a49, 0.92),
    wall: M(0xe9e1d4, 0.95),
    ceiling: M(0xf4f0e9, 1),
    wood: M(0xa97c50, 0.8),
    woodDark: M(0x6f5136, 0.82),
    metal: M(0x9aa3a8, 0.45, 0.55),
    white: M(0xf5f1e8, 0.9),
    rug: M(0x5c6f77, 1),
    door: M(0xd8c7ae, 0.8)
  };

  function box(w, h, d, x, y, z, mat, ry = 0, shadow = true) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.rotation.y = ry;
    if (shadow) { m.castShadow = true; m.receiveShadow = true; }
    g.add(m);
    return m;
  }
  function plane(w, h, x, y, z, mat, rx = 0, ry = 0) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.position.set(x, y, z);
    m.rotation.set(rx, ry, 0);
    m.receiveShadow = true;
    g.add(m);
    return m;
  }

  /* ---------- 房间外壳 ---------- */
  plane(W, D, 0, 0, 0, mats.floor, -Math.PI / 2);
  plane(W, D, 0, H, 0, mats.ceiling, Math.PI / 2);

  // 左右墙
  box(0.12, H, D, -W / 2 - 0.06, H / 2, 0, mats.wall, 0, false);
  box(0.12, H, D, W / 2 + 0.06, H / 2, 0, mats.wall, 0, false);

  // 后墙（中间留窗洞）
  const wz = -D / 2 - 0.06;
  const WIN_W = 1.7, WIN_B = 1.15, WIN_T = 2.25;
  const sideW = (W - WIN_W) / 2;
  box(sideW, H, 0.12, -(WIN_W / 2 + sideW / 2), H / 2, wz, mats.wall, 0, false);
  box(sideW, H, 0.12, (WIN_W / 2 + sideW / 2), H / 2, wz, mats.wall, 0, false);
  box(WIN_W, WIN_B, 0.12, 0, WIN_B / 2, wz, mats.wall, 0, false);
  box(WIN_W, H - WIN_T, 0.12, 0, (WIN_T + H) / 2, wz, mats.wall, 0, false);

  // 窗外的天光
  const sky = new THREE.Mesh(
    new THREE.PlaneGeometry(WIN_W + 0.8, 2.0),
    new THREE.MeshBasicMaterial({ color: 0xd6e8f6 })
  );
  sky.position.set(0, 1.72, wz - 0.55);
  g.add(sky);

  // 窗框 + 窗台
  const frameMat = M(0xffffff, 0.5, 0.1);
  box(WIN_W + 0.08, 0.07, 0.14, 0, WIN_T + 0.02, wz + 0.06, frameMat, 0, false);
  box(WIN_W + 0.08, 0.07, 0.14, 0, WIN_B - 0.02, wz + 0.06, frameMat, 0, false);
  box(0.07, WIN_T - WIN_B + 0.1, 0.14, -WIN_W / 2 - 0.02, (WIN_B + WIN_T) / 2, wz + 0.06, frameMat, 0, false);
  box(0.07, WIN_T - WIN_B + 0.1, 0.14, WIN_W / 2 + 0.02, (WIN_B + WIN_T) / 2, wz + 0.06, frameMat, 0, false);
  box(0.05, WIN_T - WIN_B, 0.1, 0, (WIN_B + WIN_T) / 2, wz + 0.07, frameMat, 0, false);
  box(WIN_W + 0.16, 0.08, 0.3, 0, WIN_B - 0.06, wz + 0.2, mats.white);

  // 前墙（留门洞）
  const fz = D / 2 + 0.06;
  const DOOR_X = 1.42, DOOR_W = 0.86, DOOR_T = 2.08;
  const lw = DOOR_X - DOOR_W / 2 + W / 2;
  box(lw, H, 0.12, (-W / 2 + DOOR_X - DOOR_W / 2) / 2, H / 2, fz, mats.wall, 0, false);
  const rw = W / 2 - (DOOR_X + DOOR_W / 2);
  if (rw > 0.02) box(rw, H, 0.12, (DOOR_X + DOOR_W / 2 + W / 2) / 2, H / 2, fz, mats.wall, 0, false);
  box(DOOR_W, H - DOOR_T, 0.12, DOOR_X, (DOOR_T + H) / 2, fz, mats.wall, 0, false);
  box(DOOR_W - 0.04, DOOR_T - 0.02, 0.06, DOOR_X, DOOR_T / 2, fz - 0.04, mats.door);
  box(0.05, 0.05, 0.12, DOOR_X - DOOR_W / 2 + 0.13, 1.02, fz - 0.1, mats.metal);

  /* ---------- 双层床 ---------- */
  const bedAnchors = [];

  function bunkBed(cx, color) {
    const len = 2.0, wid = 0.98, post = 0.07;
    const inner = cx > 0 ? cx - wid / 2 : cx + wid / 2;   // 靠过道一侧
    const outer = cx > 0 ? cx + wid / 2 : cx - wid / 2;   // 靠墙一侧

    for (const x of [inner, outer]) for (const z of [-len / 2, len / 2]) {
      box(post, 2.02, post, x, 1.01, z, mats.metal);
    }

    const levels = [0.3, 1.42];
    levels.forEach((y) => {
      box(wid + 0.02, 0.09, len, cx, y, 0, mats.woodDark);                          // 床板
      box(wid - 0.06, 0.16, len - 0.06, cx, y + 0.13, 0, mats.white);               // 床垫
      box(wid - 0.04, 0.09, len * 0.64, cx, y + 0.21, len * 0.17, M(color, 0.95));  // 被子
      box(wid * 0.62, 0.12, 0.3, cx, y + 0.22, -len / 2 + 0.28, M(0xffffff, 0.95)); // 枕头
      box(0.05, 0.4, 1.0, inner, y + 0.44, -0.42, mats.metal, 0, false);            // 过道侧护栏
      box(wid, 0.3, 0.05, cx, y + 0.25, -len / 2 + 0.02, mats.wood);                // 床头挡板
    });

    // 梯子（过道侧，靠前）
    const lx = inner + (cx > 0 ? -0.05 : 0.05);
    for (const z of [0.55, 0.95]) box(0.04, 1.5, 0.04, lx, 0.75, z, mats.metal, 0, false);
    for (let i = 0; i < 4; i++) box(0.05, 0.035, 0.48, lx, 0.3 + i * 0.36, 0.75, mats.metal, 0, false);
  }

  bunkBed(-1.62, 0x7fa2c4);
  bunkBed(1.62, 0xc08a7c);

  // 四个铺位锚点（略向过道偏移，标签更好读）
  bedAnchors.push(
    { name: "室友A的小铺", tag: "下铺", pos: [-1.18, 0.82, -0.62] },
    { name: "室友B的小铺", tag: "上铺", pos: [-1.18, 1.92, -0.62] },
    { name: "室友C的小铺", tag: "下铺", pos: [1.18, 0.82, -0.62] },
    { name: "室友D的小铺", tag: "上铺", pos: [1.18, 1.92, -0.62] }
  );

  /* ---------- 书桌 / 椅子 ---------- */
  function desk(cx, z0) {
    box(1.3, 0.06, 0.62, cx, 0.75, z0, mats.wood);
    for (const x of [cx - 0.6, cx + 0.6]) {
      box(0.06, 0.74, 0.06, x, 0.37, z0 - 0.25, mats.metal, 0, false);
      box(0.06, 0.74, 0.06, x, 0.37, z0 + 0.25, mats.metal, 0, false);
    }
    box(0.38, 0.02, 0.26, cx - 0.22, 0.79, z0 - 0.03, M(0x2b3238, 0.5));   // 笔记本
    box(0.32, 0.21, 0.02, cx - 0.22, 0.9, z0 - 0.14, M(0x3a4249, 0.4));    // 屏幕
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.043, 0.038, 0.1, 16), M(0xe8e2d6, 0.7));
    cup.position.set(cx + 0.36, 0.83, z0 + 0.1); cup.castShadow = true; g.add(cup);

    const chz = z0 + 0.62;
    box(0.42, 0.05, 0.42, cx, 0.45, chz, M(0x4b5563, 0.85));
    box(0.42, 0.44, 0.05, cx, 0.66, chz + 0.19, M(0x4b5563, 0.85));
    for (const dx of [-0.17, 0.17]) for (const dz of [-0.17, 0.17]) {
      box(0.04, 0.45, 0.04, cx + dx, 0.22, chz + dz, mats.metal, 0, false);
    }
  }
  desk(-1.08, 1.16);
  desk(1.08, 1.16);

  /* ---------- 衣柜 / 书架 / 杂物 ---------- */
  box(0.84, 1.9, 0.55, -1.78, 0.95, 1.92, mats.wood);
  box(0.03, 0.46, 0.05, -1.59, 1.12, 2.18, mats.metal, 0, false);
  box(0.03, 0.03, 0.06, -1.57, 1.02, 2.21, mats.metal, 0, false);

  // 后墙书架（左侧床头上方）
  box(0.78, 0.86, 0.26, -1.62, 1.88, -2.14, mats.wood);
  const bookColors = [0xa8563f, 0x3f6e8a, 0xc9a227, 0x5b7f5b, 0x8a5b8a];
  for (let i = 0; i < 5; i++) {
    box(0.07, 0.25 + (i % 3) * 0.03, 0.19, -1.88 + i * 0.1, 2.16, -2.12, M(bookColors[i], 0.9));
  }

  // 地毯
  plane(2.2, 1.5, 0, 0.008, 0.55, mats.rug, -Math.PI / 2);

  // 绿植
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.1, 0.22, 18), M(0xb5714f, 0.9));
  pot.position.set(-1.56, 2.42, -2.1); pot.castShadow = true; g.add(pot);
  const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 12), M(0x4f7350, 0.95));
  leaf.position.set(-1.56, 2.63, -2.1); leaf.scale.set(1, 0.82, 1); leaf.castShadow = true; g.add(leaf);

  /* ---------- 灯光 ---------- */
  g.add(new THREE.HemisphereLight(0xdfefff, 0x6b5744, 0.92));

  const sun = new THREE.DirectionalLight(0xfff3dd, 1.75);
  sun.position.set(0.6, 4.2, -6.5);
  sun.target.position.set(0, 0.6, 0.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -5; sun.shadow.camera.right = 5;
  sun.shadow.camera.top = 5; sun.shadow.camera.bottom = -5;
  sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 20;
  sun.shadow.bias = -0.0012;
  g.add(sun); g.add(sun.target);

  const lampPlate = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.06, 24), M(0xffffff, 0.9));
  lampPlate.position.set(0, H - 0.03, -0.4); g.add(lampPlate);
  const lampGlow = new THREE.Mesh(
    new THREE.CircleGeometry(0.28, 24),
    new THREE.MeshBasicMaterial({ color: 0xfff6e2 })
  );
  lampGlow.rotation.x = Math.PI / 2; lampGlow.position.set(0, H - 0.07, -0.4); g.add(lampGlow);

  const lamp = new THREE.PointLight(0xffe9c9, 11, 8, 2);
  lamp.position.set(0, H - 0.25, -0.4);
  g.add(lamp);

  const fill = new THREE.PointLight(0xcfe4ff, 4, 6, 2);
  fill.position.set(0, 1.9, 1.5);
  g.add(fill);

  /* ---------- 包围盒 ---------- */
  const bounds = new THREE.Box3(
    new THREE.Vector3(-W / 2, 0, -D / 2),
    new THREE.Vector3(W / 2, H, D / 2)
  );

  return { group: g, bounds, anchors: bedAnchors, home: { p: [0, 1.66, 2.04], t: [0, 1.1, -1.15] } };
};
