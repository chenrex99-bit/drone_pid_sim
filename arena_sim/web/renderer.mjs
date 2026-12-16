/**
 * renderer.mjs — Three.js 3D FAI F9A-B 球場、球門、球機與三視角鏡頭
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

function enuToThreePos(pos) {
  return new THREE.Vector3(pos[0], pos[2], -pos[1]);
}

/**
 * 透過正交基底變換 P * R_enu * P^T (det(P)=+1) 轉換至 Three.js Y-up 四元數，保證無鏡像
 */
const _tmpMat4 = new THREE.Matrix4();
function enuRotMatToThreeQuat(R, targetQuat) {
  _tmpMat4.set(
    R[0][0], R[0][2], -R[0][1], 0,
    R[2][0], R[2][2], -R[2][1], 0,
    -R[1][0], -R[1][2], R[1][1], 0,
    0, 0, 0, 1
  );
  targetQuat.setFromRotationMatrix(_tmpMat4);
}

export class ArenaRenderer {
  constructor(containerEl, arenaConfig) {
    this.container = containerEl;
    this.arena = arenaConfig;
    this.cameraMode = "endline"; // 'endline' | 'los' | 'chase' | 'orbit'
    this.targetDroneId = "R1";
    this.orientationAssist = true;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x060b16);
    this.scene.fog = new THREE.Fog(0x060b16, 12, 28);

    const w = containerEl.clientWidth || 800;
    const h = containerEl.clientHeight || 560;
    this.camera = new THREE.PerspectiveCamera(52, w / h, 0.1, 60);
    // 預設：站在己方端線球網正後方看穿整個球場與對方球門
    this.camera.position.set(-4.4, 1.85, 0);
    this.camera.lookAt(0.8, 1.55, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    containerEl.appendChild(this.camera ? this.renderer.domElement : document.createElement("div"));

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.enablePan = true;
    this.orbit.minDistance = 0.6;
    this.orbit.maxDistance = 24;
    this.orbit.maxPolarAngle = Math.PI * 0.495;
    this.orbit.enabled = true;
    this.orbit.target.set(0.8, 1.55, 0);
    this.orbit.update();

    this._needsPresetSnap = true;
    this._lastTargetTeam = "red";
    this._prevChasePos = null;

    this.droneMeshes = new Map();
    this.shockwaves = [];
    this.retreatLineMat = null;
    this.redGoalRing = null;
    this.blueGoalRing = null;
    this.floorGuide = null;

    this._buildLights();
    this._buildArena();
    this._buildFloorGuide();
    this._onResize = () => this.resize();
    window.addEventListener("resize", this._onResize);
  }

  _buildLights() {
    this.scene.add(new THREE.AmbientLight(0xdbeafe, 0.72));
    const dir = new THREE.DirectionalLight(0xffffff, 1.15);
    dir.position.set(4, 9, 5);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.left = -6;
    dir.shadow.camera.right = 6;
    dir.shadow.camera.top = 6;
    dir.shadow.camera.bottom = -6;
    this.scene.add(dir);

    const fill = new THREE.DirectionalLight(0x60a5fa, 0.35);
    fill.position.set(-5, 4, -4);
    this.scene.add(fill);
  }

  _buildArena() {
    const { length: L, width: W, height: H, goalXOffset, goalHeight, goalRadius, goalTubeRadius } = this.arena;

    // 地板
    const floorGeo = new THREE.PlaneGeometry(L, W);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.88, metalness: 0.1 });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // 地板格線與紅藍半場邊線 (0.5m 方格)
    const grid = new THREE.GridHelper(L, 12, 0x263454, 0x172136);
    grid.scale.set(1, 1, W / L);
    grid.position.y = 0.004;
    this.scene.add(grid);

    // 中線（進球後越位重置線）
    const midGeo = new THREE.BoxGeometry(0.06, 0.01, W);
    this.retreatLineMat = new THREE.MeshBasicMaterial({ color: 0x94a3b8 });
    const midLine = new THREE.Mesh(midGeo, this.retreatLineMat);
    midLine.position.set(0, 0.008, 0);
    this.scene.add(midLine);

    // 籠場外框線與半透明護網
    const cageGeo = new THREE.BoxGeometry(L, H, W);
    const edges = new THREE.EdgesGeometry(cageGeo);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.45 });
    const wireBox = new THREE.LineSegments(edges, lineMat);
    wireBox.position.set(0, H * 0.5, 0);
    this.scene.add(wireBox);

    const netMat = new THREE.MeshBasicMaterial({
      color: 0x1e293b,
      wireframe: true,
      transparent: true,
      opacity: 0.14,
    });
    const netMesh = new THREE.Mesh(new THREE.BoxGeometry(L, H, W, 12, 6, 6), netMat);
    netMesh.position.set(0, H * 0.5, 0);
    this.scene.add(netMesh);

    // 兩側 60cm 懸吊球門框（圓環沿 YZ 平面面向 X 軸）
    const makeGoal = (xPos, colorHex) => {
      const group = new THREE.Group();
      const torusGeo = new THREE.TorusGeometry(goalRadius, goalTubeRadius, 16, 48);
      const torusMat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.35,
        roughness: 0.35,
        metalness: 0.4,
      });
      const ring = new THREE.Mesh(torusGeo, torusMat);
      ring.rotation.y = Math.PI / 2;
      group.add(ring);

      // 上方懸吊桿至天花板
      const postH = H - (goalHeight + goalRadius);
      const postGeo = new THREE.CylinderGeometry(0.015, 0.015, postH, 8);
      const postMat = new THREE.MeshStandardMaterial({ color: 0x64748b });
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.y = goalRadius + postH * 0.5;
      group.add(post);

      group.position.set(xPos, goalHeight, 0);
      this.scene.add(group);
      return ring;
    };

    this.redGoalRing = makeGoal(-goalXOffset, 0xef4444);
    this.blueGoalRing = makeGoal(+goalXOffset, 0x3b82f6);
  }

  _buildFloorGuide() {
    const group = new THREE.Group();
    const ringGeo = new THREE.RingGeometry(0.11, 0.145, 28);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x22ff88,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.72,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    group.add(ring);

    // 地板投影朝向箭頭（+X 方向）
    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0.32, 0);
    arrowShape.lineTo(0.16, 0.07);
    arrowShape.lineTo(0.19, 0);
    arrowShape.lineTo(0.16, -0.07);
    arrowShape.closePath();
    const arrowGeo = new THREE.ShapeGeometry(arrowShape);
    const arrowMat = new THREE.MeshBasicMaterial({
      color: 0x22ff88,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
    });
    const arrow = new THREE.Mesh(arrowGeo, arrowMat);
    arrow.rotation.x = -Math.PI / 2;
    group.add(arrow);

    group.position.set(0, 0.015, 0);
    group.visible = false;
    this.scene.add(group);
    this.floorGuide = group;
  }

  _createDroneMesh(droneState) {
    const group = new THREE.Group();
    const isRed = droneState.team === "red";
    const teamColor = isRed ? 0xef4444 : 0x3b82f6;
    const isBrushed = droneState.quadKey === "QUAD_BRUSHED_1020";

    // 20cm 球形護籠線框
    const cageGeo = new THREE.IcosahedronGeometry(0.1, 1);
    const cageEdges = new THREE.EdgesGeometry(cageGeo);
    const cageMat = new THREE.LineBasicMaterial({
      color: droneState.role === "striker" ? (isRed ? 0xfca5a5 : 0x93c5fd) : teamColor,
      transparent: true,
      opacity: 0.88,
    });
    const cage = new THREE.LineSegments(cageEdges, cageMat);
    group.add(cage);

    // 非對稱機頭／機尾 LED 辨識燈環（實機尾燈設計）
    const equator = new THREE.Group();
    equator.rotation.x = Math.PI / 2;
    group.add(equator);

    const makeArc = (span, startAngle, colorHex, tubeR = 0.008) => {
      const geo = new THREE.TorusGeometry(0.09, tubeR, 8, 16, span);
      const mat = new THREE.MeshBasicMaterial({ color: colorHex });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.z = startAngle;
      equator.add(mesh);
      return mat;
    };

    const sideSpan = Math.PI * 0.42;
    const ledMat = makeArc(sideSpan, Math.PI * 0.5 - sideSpan / 2, teamColor, 0.007);
    makeArc(sideSpan, -Math.PI * 0.5 - sideSpan / 2, teamColor, 0.007);

    // 機頭 (+X)：高亮度螢光綠前弧燈
    const noseSpan = Math.PI * 0.46;
    makeArc(noseSpan, -noseSpan / 2, 0x22ff88, 0.0095);

    // 機尾 (-X)：高亮度粉紫尾燈弧＋實體橫向尾燈棒（模擬實機尾燈）
    const tailSpan = Math.PI * 0.54;
    makeArc(tailSpan, Math.PI - tailSpan / 2, 0xff2d95, 0.01);
    const tailBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.016, 0.022, 0.096),
      new THREE.MeshBasicMaterial({ color: 0xff2d95 })
    );
    tailBar.position.set(-0.088, 0.0, 0.0);
    group.add(tailBar);

    const tailPodGeo = new THREE.SphereGeometry(0.013, 8, 8);
    const tailPodMat = new THREE.MeshBasicMaterial({ color: 0xffb020 });
    for (const pz of [-0.044, 0.044]) {
      const pod = new THREE.Mesh(tailPodGeo, tailPodMat);
      pod.position.set(-0.084, 0.0, pz);
      group.add(pod);
    }

    // 攻擊手專屬高亮度金黃識別頂環
    if (droneState.role === "striker") {
      const crownGeo = new THREE.TorusGeometry(0.052, 0.008, 8, 20);
      const crownMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
      const crown = new THREE.Mesh(crownGeo, crownMat);
      crown.rotation.x = Math.PI / 2;
      crown.position.y = 0.095;
      group.add(crown);
    }

    // 中心機架與強化機頭方向箭頭 (+X Three.js = 機頭前進方向)
    const hubMat = new THREE.MeshStandardMaterial({ color: isBrushed ? 0xf59e0b : 0xe2e8f0, roughness: 0.4 });
    const hub = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.02, 0.05), hubMat);
    group.add(hub);

    const noseGeo = new THREE.ConeGeometry(0.022, 0.055, 8);
    const noseMat = new THREE.MeshBasicMaterial({ color: 0x22ff88 });
    const nose = new THREE.Mesh(noseGeo, noseMat);
    nose.rotation.z = -Math.PI / 2;
    nose.position.set(0.062, 0.01, 0);
    group.add(nose);

    // 玩家操控機專用：機身前方空中方向輔助指針
    const headingArrow = new THREE.Group();
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.006, 0.006, 0.19, 8),
      new THREE.MeshBasicMaterial({ color: 0x22ff88, transparent: true, opacity: 0.85 })
    );
    shaft.rotation.z = -Math.PI / 2;
    shaft.position.set(0.205, 0, 0);
    headingArrow.add(shaft);
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.02, 0.055, 10),
      new THREE.MeshBasicMaterial({ color: 0x22ff88, transparent: true, opacity: 0.92 })
    );
    tip.rotation.z = -Math.PI / 2;
    tip.position.set(0.32, 0, 0);
    headingArrow.add(tip);
    headingArrow.visible = false;
    group.add(headingArrow);

    // 4 顆旋轉槳盤
    const arm = isBrushed ? 0.042 : 0.05;
    const propMat = new THREE.MeshBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.55, side: THREE.DoubleSide });
    const props = [];
    for (const [px, pz] of [[arm, arm], [-arm, arm], [-arm, -arm], [arm, -arm]]) {
      const pMesh = new THREE.Mesh(new THREE.CircleGeometry(0.032, 12), propMat);
      pMesh.rotation.x = -Math.PI / 2;
      pMesh.position.set(px, 0.012, pz);
      group.add(pMesh);
      props.push(pMesh);
    }

    // 碰撞／抗飽和光環提示
    const fxGeo = new THREE.RingGeometry(0.11, 0.135, 24);
    const fxMat = new THREE.MeshBasicMaterial({ color: 0x10b981, side: THREE.DoubleSide, transparent: true, opacity: 0.0 });
    const fxRing = new THREE.Mesh(fxGeo, fxMat);
    fxRing.rotation.x = -Math.PI / 2;
    group.add(fxRing);

    group.castShadow = true;
    this.scene.add(group);
    return { group, props, fxMat, cageMat, ledMat, headingArrow };
  }

  setCameraMode(mode) {
    this.cameraMode = mode;
    this.orbit.enabled = true;
    this._needsPresetSnap = true;
    this._prevChasePos = null;
  }

  resetCurrentCamera() {
    this._needsPresetSnap = true;
    this._prevChasePos = null;
  }

  _applyCameraPreset(mode, targetState) {
    const isBluePilot = targetState && targetState.team === "blue";
    if (mode === "endline") {
      this.camera.position.set(isBluePilot ? 4.4 : -4.4, 1.85, 0);
      this.orbit.target.set(isBluePilot ? -0.8 : 0.8, 1.55, 0);
    } else if (mode === "los") {
      this.camera.position.set(isBluePilot ? 1.5 : -1.5, 1.8, 3.1);
      this.orbit.target.set(0, 1.4, 0);
    } else if (mode === "chase" && targetState) {
      const pThree = enuToThreePos(targetState.pos);
      const fwdEnu = [targetState.R[0][0], targetState.R[1][0], targetState.R[2][0]];
      const fwdThree = new THREE.Vector3(fwdEnu[0], 0, -fwdEnu[1]).normalize();
      if (fwdThree.lengthSq() < 0.01) fwdThree.set(isBluePilot ? -1 : 1, 0, 0);
      this.camera.position.copy(pThree).addScaledVector(fwdThree, -1.25).add(new THREE.Vector3(0, 0.48, 0));
      this.orbit.target.copy(pThree);
      this._prevChasePos = pThree.clone();
    } else {
      this.camera.position.set(0, 4.6, 5.4);
      this.orbit.target.set(0, 1.2, 0);
    }
    this.orbit.update();
  }

  setOrientationAssist(enabled) {
    this.orientationAssist = Boolean(enabled);
  }

  setTargetDrone(id) {
    const next = id || "SPEC";
    if (next !== this.targetDroneId) {
      this.targetDroneId = next;
      this._needsPresetSnap = true;
      this._prevChasePos = null;
    }
  }

  spawnShockwave(posEnu, color = 0xfef08a) {
    const geo = new THREE.RingGeometry(0.08, 0.11, 24);
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(enuToThreePos(posEnu));
    mesh.lookAt(this.camera.position);
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, mat, age: 0 });
  }

  updateFromSnapshot(snap, dtRender = 0.016) {
    // 越位中線警示色
    if (this.retreatLineMat) {
      const retreatAny = snap.needsRetreat.red || snap.needsRetreat.blue;
      this.retreatLineMat.color.setHex(retreatAny ? 0xf59e0b : 0x64748b);
    }

    // 更新 6 台球機
    let targetState = null;
    for (const d of snap.drones) {
      let entry = this.droneMeshes.get(d.id);
      if (!entry) {
        entry = this._createDroneMesh(d);
        this.droneMeshes.set(d.id, entry);
      }

      entry.group.visible = d.enabled;
      if (!d.enabled) continue;

      entry.group.position.copy(enuToThreePos(d.pos));
      enuRotMatToThreeQuat(d.R, entry.group.quaternion);

      for (const p of entry.props) {
        p.rotation.z += dtRender * 35;
      }

      if (d.freezeActive) {
        entry.fxMat.color.setHex(0x10b981);
        entry.fxMat.opacity = 0.85;
      } else if (d.saturated) {
        entry.fxMat.color.setHex(0xf97316);
        entry.fxMat.opacity = 0.5;
      } else {
        entry.fxMat.opacity = 0.0;
      }

      if (d.id === this.targetDroneId) targetState = d;
      if (entry.headingArrow) {
        entry.headingArrow.visible = this.orientationAssist && d.id === this.targetDroneId && d.enabled;
      }
    }

    if (this.floorGuide) {
      if (this.orientationAssist && targetState && targetState.enabled) {
        this.floorGuide.visible = true;
        this.floorGuide.position.set(targetState.pos[0], 0.015, -targetState.pos[1]);
        this.floorGuide.rotation.y = Math.atan2(targetState.R[1][0], targetState.R[0][0]);
      } else {
        this.floorGuide.visible = false;
      }
    }

    // 碰撞震波粒子
    if (snap.collisions && snap.collisions.length > 0) {
      for (const c of snap.collisions) {
        if (snap.time - c.t < 0.025 && this.shockwaves.length < 18) {
          this.spawnShockwave(c.pos, c.type === "goal_rim" ? 0x38bdf8 : 0xfef08a);
        }
      }
    }
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dtRender;
      const scale = 1 + sw.age * 7.5;
      sw.mesh.scale.setScalar(scale);
      sw.mat.opacity = Math.max(0, 0.9 - sw.age * 2.4);
      sw.mesh.lookAt(this.camera.position);
      if (sw.age >= 0.38) {
        this.scene.remove(sw.mesh);
        sw.mesh.geometry.dispose();
        sw.mat.dispose();
        this.shockwaves.splice(i, 1);
      }
    }

    // 鏡頭定位（切換預設或換隊時歸位一次，之後完全交給滑鼠自由旋轉／平移／縮放）
    const curTeam = targetState ? targetState.team : "red";
    if (this._needsPresetSnap || curTeam !== this._lastTargetTeam) {
      this._lastTargetTeam = curTeam;
      this._needsPresetSnap = false;
      this._applyCameraPreset(this.cameraMode, targetState);
    } else if (this.cameraMode === "chase" && targetState) {
      const pThree = enuToThreePos(targetState.pos);
      if (this._prevChasePos) {
        const delta = pThree.clone().sub(this._prevChasePos);
        this.camera.position.add(delta);
        this.orbit.target.add(delta);
      }
      this._prevChasePos = pThree.clone();
    }
    this.orbit.update();

    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 560;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
