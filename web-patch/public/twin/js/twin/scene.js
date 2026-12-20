/**
 * 三维表现层：把遥测帧映射到库区三维场景（数字孪生体的「形」）。
 *
 * 单位换算：后台坐标是毫米，场景统一用米（1 unit = 1 m），避免相机 near/far 精度问题。
 * 坐标映射：世界 X = 跨长方向，世界 Y = 起升高度，世界 Z = 跨宽方向。
 */

import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';

const MM = 0.001;

/** 状态 → 材质颜色。 */
const STATUS_COLOR = {
  库存: 0x8fb3cf,
  待入库: 0x22d3ee,
  吊运中: 0xfbbf24,
  已出库: 0x475569,
};

export class TwinScene {
  constructor(canvas) {
    this.canvas = canvas;
    this.center = { x: 90000, y: 15000 };
    this.materialMeshes = new Map();
    this.cranes = new Map();
    this.smoothing = 0.14;
    this.initRenderer();
    this.initScene();
    this.initCamera();
    this.animate = this.animate.bind(this);
    this.raf = requestAnimationFrame(this.animate);
  }

  initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.3;
  }

  initScene() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0e1826);
    this.scene.fog = new THREE.Fog(0x0e1826, 150, 420);

    const hemi = new THREE.HemisphereLight(0xa8ccff, 0x1d2c3c, 1.75);
    this.scene.add(hemi);

    const ambient = new THREE.AmbientLight(0x6688aa, 0.55);
    this.scene.add(ambient);

    const dir = new THREE.DirectionalLight(0xffffff, 3.2);
    dir.position.set(70, 120, 60);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.camera.near = 10;
    dir.shadow.camera.far = 400;
    dir.shadow.camera.left = -140;
    dir.shadow.camera.right = 140;
    dir.shadow.camera.top = 80;
    dir.shadow.camera.bottom = -80;
    dir.shadow.bias = -0.0008;
    this.scene.add(dir);

    const fill = new THREE.DirectionalLight(0x4f7fff, 1.1);
    fill.position.set(-60, 60, -80);
    this.scene.add(fill);
  }

  initCamera() {
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.5, 1200);
    this.camera.position.set(0, 74, 104);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 25;
    this.controls.maxDistance = 420;
    this.controls.target.set(0, 4, 0);
    this.controls.update();
    this.resize();
  }

  /** 毫米 → 世界坐标。 */
  toWorld(mmX, mmY, mmZ) {
    return new THREE.Vector3((mmX - this.center.x) * MM, mmZ * MM, (mmY - this.center.y) * MM);
  }

  /** 世界坐标 → 屏幕像素（用于叠加 HTML 标签）。 */
  project(mmX, mmY, mmZ) {
    const v = this.toWorld(mmX, mmY, mmZ).project(this.camera);
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ((v.x + 1) / 2) * rect.width,
      y: ((1 - v.y) / 2) * rect.height,
      visible: v.z < 1,
    };
  }

  /**
   * 装载库区静态几何（对应后端 POST /api/v1/wms/twin/warehouse 的返回）。
   */
  loadWarehouse(warehouse) {
    this.warehouse = warehouse;
    const bay = warehouse.bay ?? { xStart: 0, xEnd: 180000, yStart: 0, yEnd: 30000 };
    this.center = { x: (bay.xStart + bay.xEnd) / 2, y: (bay.yStart + bay.yEnd) / 2 };
    this.bay = bay;

    this.structure = this.scene.getObjectByName('__structure__');
    if (this.structure) {
      this.scene.remove(this.structure);
      this.disposeTree(this.structure);
    }
    const root = new THREE.Group();
    root.name = '__structure__';
    this.scene.add(root);

    const widthM = (bay.xEnd - bay.xStart) * MM;
    const depthM = (bay.yEnd - bay.yStart) * MM;

    // 地坪 + 网格
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(widthM + 30, depthM + 26),
      new THREE.MeshStandardMaterial({ color: 0x1d2c3d, roughness: 0.9, metalness: 0.08 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.02;
    floor.receiveShadow = true;
    root.add(floor);

    const grid = new THREE.GridHelper(Math.max(widthM, depthM) + 24, 40, 0x3a6285, 0x22344a);
    grid.position.y = 0.01;
    root.add(grid);

    // 跨边界轮廓
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(widthM, 0.02, depthM)),
      new THREE.LineBasicMaterial({ color: 0x49a6dc }),
    );
    root.add(outline);

    // 库位：InstancedMesh（垫块厚 0.08 m，顶面位于 0.08 m，与静态板坯底面对齐）
    const slots = warehouse.slots ?? [];
    const slotGeo = new THREE.BoxGeometry(9, 0.08, 5.4);
    const slotMat = new THREE.MeshStandardMaterial({ color: 0x35597a, roughness: 0.75, metalness: 0.25 });
    this.slotMesh = new THREE.InstancedMesh(slotGeo, slotMat, Math.max(slots.length, 1));
    this.slotMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.slotMesh.receiveShadow = true;
    root.add(this.slotMesh);
    const dummy = new THREE.Object3D();
    slots.forEach((s, i) => {
      const p = this.toWorld(s.x, s.y, (s.z ?? 0) + 40);
      dummy.position.copy(p);
      dummy.updateMatrix();
      this.slotMesh.setMatrixAt(i, dummy.matrix);
      this.slotMesh.setColorAt(i, new THREE.Color(0x2e4f6d));
    });
    this.slotMesh.instanceMatrix.needsUpdate = true;

    // 机组
    (warehouse.machines ?? []).forEach(m => {
      const p = this.toWorld(m.x, m.y, 0);
      const box = new THREE.Mesh(
        new THREE.BoxGeometry(7, 4.4, 6.4),
        new THREE.MeshStandardMaterial({ color: 0x2f3f52, roughness: 0.6, metalness: 0.5 }),
      );
      box.position.set(p.x, 2.2, p.z);
      box.castShadow = true;
      box.receiveShadow = true;
      root.add(box);
      this.addLabel(root, m.code, p.x, 5.4, p.z, 0x8ab4ff);
    });

    // 料口
    (warehouse.ports ?? []).forEach(port => {
      const p = this.toWorld(port.x, port.y, 0);
      const color = port.kind === 'inlet' ? 0x22d3ee : 0xf59e0b;
      const pad = new THREE.Mesh(
        new THREE.BoxGeometry(8, 0.25, 6),
        new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.5 }),
      );
      pad.position.set(p.x, 0.12, p.z);
      root.add(pad);
      this.addLabel(root, port.name ?? port.code, p.x, 2.6, p.z, color);
    });

    // 行车（重建）：this.cranes 存的是 {group, trolley, spreader...} 记录对象，
    // 释放资源要拿真正的 Object3D（.group），否则会抛 obj.traverse is not a function
    this.cranes.forEach(rec => {
      this.scene.remove(rec.group);
      this.disposeTree(rec.group);
    });
    this.cranes.clear();
    this.followCode = null;
    (warehouse.cranes ?? []).forEach(c => root.add(this.buildCrane(c)));

    this.controls.target.set(0, 6, 0);
    this.controls.update();
  }

  /** 文字标签（Canvas 贴图 Sprite，避免额外依赖）。 */
  addLabel(parent, text, x, y, z, color = 0xffffff) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(8,14,22,0.72)';
    ctx.fillRect(0, 0, 256, 64);
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 34);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    sprite.scale.set(9, 2.25, 1);
    sprite.position.set(x, y, z);
    parent.add(sprite);
    return sprite;
  }

  /** 构造一部行车的三维结构：主梁 + 立柱 + 小车 + 吊具 + 钢丝绳。 */
  buildCrane(crane) {
    const bay = this.bay;
    const depthM = (bay.yEnd - bay.yStart) * MM;
    const railY = 14;
    const group = new THREE.Group();
    group.name = `crane-${crane.code}`;
    group.position.x = ((crane.initialX ?? this.center.x) - this.center.x) * MM;

    const steel = new THREE.MeshStandardMaterial({ color: 0x5f9bd4, roughness: 0.42, metalness: 0.72 });
    const darkSteel = new THREE.MeshStandardMaterial({ color: 0x3a6b95, roughness: 0.55, metalness: 0.65 });

    // 主梁：沿跨宽方向
    const girder = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.4, depthM), steel);
    girder.position.set(0, railY, 0);
    girder.castShadow = true;
    group.add(girder);

    // 两条端梁 + 立柱
    [-1, 1].forEach(sign => {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(1.1, railY, 1.1), darkSteel);
      leg.position.set(0, railY / 2, (sign * (depthM - 2.4)) / 2);
      leg.castShadow = true;
      group.add(leg);
    });

    // 小车
    const trolley = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.3, 3.0), darkSteel);
    trolley.castShadow = true;
    group.add(trolley);

    // 吊具（夹钳）
    const spreader = new THREE.Group();
    const beam = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.36, 1.4), steel);
    beam.castShadow = true;
    spreader.add(beam);
    const jawL = new THREE.Mesh(new THREE.BoxGeometry(5.0, 0.72, 0.32), darkSteel);
    const jawR = new THREE.Mesh(new THREE.BoxGeometry(5.0, 0.72, 0.32), darkSteel);
    jawL.position.set(0, -0.36, -0.5);
    jawR.position.set(0, -0.36, 0.5);
    spreader.add(jawL, jawR);
    group.add(spreader);

    // 钢丝绳（4 根）
    const ropeGeo = new THREE.BufferGeometry();
    ropeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(4 * 2 * 3), 3));
    const ropes = new THREE.LineSegments(
      ropeGeo,
      new THREE.LineBasicMaterial({ color: 0x88a4c0, transparent: true, opacity: 0.75 }),
    );
    group.add(ropes);

    this.scene.add(group);
    const record = { group, trolley, spreader, jawL, jawR, ropes, code: crane.code, target: { x: 0, y: 0, z: 0 } };
    this.cranes.set(crane.code, record);
    return group;
  }

  /** 用一帧遥测更新场景（带指数平滑，避免 10 Hz 数据在 60 fps 下抖动）。 */
  update(frame, dt) {
    if (!frame) return;
    const k = 1 - Math.exp(-dt / this.smoothing);

    // 行车（大车/门架）：只沿 X 轴（跨长方向）行走，
    // 横向 Y 由小车承担、垂直 Z 由吊具承担——门架不随吊钩横移，符合真实桥式起重机运动学。
    (frame.cranes ?? []).forEach(c => {
      const rec = this.cranes.get(c.code);
      if (!rec) return;

      // ① 大车：仅 X 方向平移；Z 恒为 0（门架始终骑在跨宽两侧轨道上）
      const bridgeX = (c.x - this.center.x) * MM;
      rec.group.position.x += (bridgeX - rec.group.position.x) * k;
      rec.group.position.z = 0;

      // ② 小车：沿跨宽方向横移（相对跨中线），不改变门架位置
      const trolleyZ = (c.y - this.center.y) * MM;
      const trolleyY = 14;
      rec.trolley.position.set(0, trolleyY - 0.6, trolleyZ);

      // ③ 吊具：随小车横移，按起升高度和回转角更新
      const spreaderY = c.z * MM + 0.45;
      rec.spreader.position.set(0, spreaderY, trolleyZ);
      const yaw = THREE.MathUtils.degToRad(c.rotation ?? 0);
      rec.spreader.rotation.y = yaw;
      if (this.followCode === c.code) {
        const dx = rec.group.position.x - this.controls.target.x;
        this.camera.position.x += dx;
        this.controls.target.x += dx;
      }
      const halfOpen = Math.max(c.opening, 60) * MM * 0.5;
      rec.jawL.position.z = -halfOpen - 0.16;
      rec.jawR.position.z = halfOpen + 0.16;

      // ④ 钢丝绳：从小车四角垂到吊具四角
      const pos = rec.ropes.geometry.attributes.position;
      const top = trolleyY - 1.1;
      const bottom = spreaderY + 0.2;
      const corners = [
        [-1.1, -1.3],
        [1.1, -1.3],
        [-1.1, 1.3],
        [1.1, 1.3],
      ];
      corners.forEach(([dx, dz], i) => {
        pos.setXYZ(i * 2, dx, top, trolleyZ + dz);
        const x = dx * Math.cos(yaw) + dz * Math.sin(yaw);
        const z = dz * Math.cos(yaw) - dx * Math.sin(yaw);
        pos.setXYZ(i * 2 + 1, x * 0.4, bottom, trolleyZ + z * 0.4);
      });
      pos.needsUpdate = true;
      rec.ropes.geometry.computeBoundingSphere();
      rec.target = { x: c.x, y: c.z, z: c.y };
    });

    // 材料
    const seen = new Set();
    (frame.materials ?? []).forEach(m => {
      seen.add(m.id);
      let mesh = this.materialMeshes.get(m.id);
      if (!mesh) {
        const geo = new THREE.BoxGeometry(1, 1, 1);
        mesh = new THREE.Mesh(
          geo,
          new THREE.MeshStandardMaterial({ color: 0x8fb3cf, roughness: 0.45, metalness: 0.45, emissive: 0x000000 }),
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.code = m.code;
        mesh.scale.set((m.length ?? 8500) * MM, (m.thickness ?? 220) * MM, (m.width ?? 1250) * MM);
        this.scene.add(mesh);
        this.materialMeshes.set(m.id, mesh);
      }
      // 吊运中的材料跟随吊具夹钳中心（pickupZ=300 mm 时底面高 80 mm，与地面鞍座垫块顶面 80 mm 无缝衔接，消除夹取跳变）
      const thickHalf = (m.thickness ?? 220) * 0.5;
      const saddleTop = 80;
      let world;
      mesh.rotation.y = 0;
      if (m.onCrane) {
        const craneCode = (m.locationCode ?? '').replace('CRANE-', '');
        const c = (frame.cranes ?? []).find(x => x.code === craneCode);
        mesh.rotation.y = THREE.MathUtils.degToRad(c?.rotation ?? 0);
        const liftBase = Math.max(saddleTop, (c ? c.z : 300) - 220);
        world = this.toWorld(c ? c.x : m.x, c ? c.y : m.y, liftBase + thickHalf);
      } else {
        world = this.toWorld(m.x, m.y, (m.z ?? 0) + saddleTop + thickHalf);
      }
      if (m.onCrane) {
        const carrier = this.cranes.get((m.locationCode ?? '').slice(6));
        if (carrier) world.x = carrier.group.position.x;
      }
      mesh.position.copy(world);

      const color = STATUS_COLOR[m.status] ?? 0x8fb3cf;
      mesh.material.color.lerp(new THREE.Color(color), 0.12);
      mesh.material.emissive.lerp(new THREE.Color(m.onCrane ? 0x6b3d00 : 0x000000), 0.1);
    });

    // 清理已离场材料
    this.materialMeshes.forEach((mesh, id) => {
      if (!seen.has(id)) {
        this.scene.remove(mesh);
        mesh.geometry.dispose();
        mesh.material.dispose();
        this.materialMeshes.delete(id);
      }
    });
  }

  /** 库位高亮（孪生体选中库位/材料时用）。 */
  highlightSlot(slotCode) {
    if (!this.warehouse) return;
    const idx = (this.warehouse.slots ?? []).findIndex(s => s.code === slotCode);
    if (idx < 0 || !this.slotMesh) return;
    const s = this.warehouse.slots[idx];
    const dummy = new THREE.Object3D();
    const p = this.toWorld(s.x, s.y, (s.z ?? 0) + 40);
    dummy.position.copy(p);
    dummy.updateMatrix();
    this.slotMesh.setMatrixAt(idx, dummy.matrix);
  }

  focusCrane(code) {
    const rec = this.cranes.get(code);
    if (!rec) return;
    this.followCode = this.followCode === code ? null : code;
    this.controls.target.set(this.followCode ? rec.group.position.x : 0, 6, 0);
    this.controls.update();
  }

  resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const w = Math.max(rect.width, 1);
    const h = Math.max(rect.height, 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  animate(now) {
    this.raf = requestAnimationFrame(this.animate);
    const dt = Math.min((now - (this.lastTime ?? now)) / 1000, 0.1);
    this.lastTime = now;
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  disposeTree(obj) {
    obj.traverse(child => {
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach(m => {
          if (m.map) m.map.dispose();
          m.dispose();
        });
      }
    });
  }
}
