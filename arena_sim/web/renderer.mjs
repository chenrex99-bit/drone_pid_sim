/**
 * renderer.mjs — Three.js 3D 場館、動態展示舞台、五大特效動畫與球機渲染器
 */

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { resolveArenaConfig, resolveDroneSpec } from "../shared/presets.mjs";

function enuToThreePos(pos) {
  return new THREE.Vector3(pos[0], pos[2], -pos[1]);
}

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
    this.arena = { ...arenaConfig };
    this.venueTheme = "gymnasium";
    this.lowPowerMode = false;
    this.showcaseMode = true;
    this.showcaseAngle = 0.65;
    this.showcaseTime = 0;
    this.showcaseDroneType = "brushless_f9ab";

    this.cameraMode = "endline"; // 'endline' | 'los' | 'chase' | 'orbit'
    this.targetDroneId = "R1";
    this.orientationAssist = true;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xdbeafe);
    this.scene.fog = new THREE.Fog(0xdbeafe, 14, 38);

    const w = containerEl.clientWidth || 800;
    const h = containerEl.clientHeight || 560;
    this.camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 140);
    this.camera.position.set(-4.6, 2.5, 4.2);
    this.camera.lookAt(0, 1.4, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.touchAction = "none";
    containerEl.appendChild(this.renderer.domElement);

    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.08;
    this.orbit.enablePan = true;
    this.orbit.minDistance = 0.6;
    this.orbit.maxDistance = 42;
    this.orbit.maxPolarAngle = Math.PI * 0.72;
    this.orbit.enabled = true;
    this.orbit.target.set(0, 1.4, 0);
    this.orbit.update();

    this._needsPresetSnap = true;
    this._lastTargetTeam = "red";
    this._prevChasePos = null;

    this.droneMeshes = new Map();
    this.trails = new Map();
    this.shockwaves = [];
    this.netRipples = [];
    this.confetti = [];
    this.goalPulseRings = [];
    this.startBeacons = [];

    this.arenaGroup = null;
    this.lightsGroup = null;
    this.dirLight = null;
    this.retreatLineMat = null;
    this.redGoalGroup = null;
    this.blueGoalGroup = null;
    this.redGoalRing = null;
    this.blueGoalRing = null;
    this.goalGlow = { red: null, blue: null };
    this.floorGuide = null;
    this.checkpointRing = null;
    this.showcaseEntry = null;
    this.jumbotron = null;

    this.goalWobble = {
      red: { angle: 0, vel: 0 },
      blue: { angle: 0, vel: 0 },
    };
    this._goalCelebrateTimer = 0;
    this._goalCelebrateTeam = null;
    this._lastScoreStr = "0:0";

    this._buildLights();
    this._buildArena();
    this._buildFloorGuide();
    this._buildCheckpointRing();

    this._onResize = () => this.resize();
    this._onOrientationChange = () => {
      this.resize();
      setTimeout(() => this.resize(), 150);
    };
    window.addEventListener("resize", this._onResize);
    window.addEventListener("orientationchange", this._onOrientationChange);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this._onResize);
    }
  }

  _disposeObject3D(root) {
    if (!root) return;
    root.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m.map) m.map.dispose();
          m.dispose();
        }
      }
    });
  }

  setVenueTheme(theme) {
    const next = theme || "gymnasium";
    if (next === this.venueTheme) return;
    this.venueTheme = next;
    this._rebuildSceneEnvironment();
  }

  setLowPowerMode(flag) {
    this.lowPowerMode = Boolean(flag);
    this.renderer.shadowMap.enabled = !this.lowPowerMode;
    if (this.lowPowerMode) {
      for (const t of this.trails.values()) {
        this.scene.remove(t.line);
        t.line.geometry.dispose();
        t.line.material.dispose();
      }
      this.trails.clear();
    }
  }

  setShowcaseMode(enabled) {
    const next = Boolean(enabled);
    if (this.showcaseMode === next) return;
    this.showcaseMode = next;
    if (this.showcaseEntry) {
      this.showcaseEntry.group.visible = next;
    }
    if (!next) {
      this._needsPresetSnap = true;
      this._prevChasePos = null;
    }
  }

  setArenaConfig(arenaConfig) {
    if (!arenaConfig) return;
    this.arena = { ...arenaConfig };
    this._rebuildSceneEnvironment();
    this._needsPresetSnap = true;
  }

  _rebuildSceneEnvironment() {
    if (this.arenaGroup) {
      this.scene.remove(this.arenaGroup);
      this._disposeObject3D(this.arenaGroup);
      this.arenaGroup = null;
    }
    if (this.lightsGroup) {
      this.scene.remove(this.lightsGroup);
      this.lightsGroup = null;
    }
    this.startBeacons = [];
    this.jumbotron = null;
    this.goalGlow = { red: null, blue: null };

    this._buildLights();
    this._buildArena();

    const maxDim = Math.max(this.arena.length, this.arena.width, this.arena.height);
    this.orbit.maxDistance = maxDim * 3.0;
  }

  _buildLights() {
    const lg = new THREE.Group();
    const isEsports = this.venueTheme === "esports";
    const isLab = this.venueTheme === "lab";

    const skyHex = isEsports ? 0x0c132b : isLab ? 0xe6eef8 : 0xdbeafe;
    this.scene.background = new THREE.Color(skyHex);
    const maxDim = Math.max(this.arena?.length || 6, this.arena?.width || 3, this.arena?.height || 3);
    this.scene.fog = new THREE.Fog(skyHex, maxDim * 1.8, maxDim * 5.2);

    const hemi = new THREE.HemisphereLight(
      isEsports ? 0xc7d2fe : 0xffffff,
      isEsports ? 0x1e293b : 0x94a3b8,
      isEsports ? 0.72 : 1.05
    );
    lg.add(hemi);

    const dir = new THREE.DirectionalLight(isEsports ? 0xe0f2fe : 0xfffbeb, isEsports ? 1.15 : 1.25);
    dir.position.set(5, 13, 6);
    dir.castShadow = !this.lowPowerMode;
    dir.shadow.mapSize.set(1024, 1024);
    const span = Math.max(6, (this.arena?.length || 6) * 0.7);
    dir.shadow.camera.left = -span;
    dir.shadow.camera.right = span;
    dir.shadow.camera.top = span;
    dir.shadow.camera.bottom = -span;
    this.dirLight = dir;
    lg.add(dir);

    const fill = new THREE.DirectionalLight(isEsports ? 0x38bdf8 : 0x93c5fd, 0.42);
    fill.position.set(-6, 5, -5);
    lg.add(fill);

    this.lightsGroup = lg;
    this.scene.add(lg);
  }

  _createFloorTexture(theme, L, W) {
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");

    if (theme === "gymnasium") {
      // 陽光室內楓木運動地板
      ctx.fillStyle = "#eec88e";
      ctx.fillRect(0, 0, 1024, 512);
      const plankColors = ["#f3d5a5", "#e8ba78", "#e0ac64", "#f0cb93"];
      for (let y = 0; y < 512; y += 16) {
        ctx.fillStyle = plankColors[(y / 16) % plankColors.length];
        ctx.fillRect(0, y, 1024, 15);
      }
      ctx.fillStyle = "rgba(239, 68, 68, 0.11)";
      ctx.fillRect(24, 24, 488, 464);
      ctx.fillStyle = "rgba(59, 130, 246, 0.11)";
      ctx.fillRect(512, 24, 488, 464);
    } else if (theme === "esports") {
      // 炫彩電競競技地板
      ctx.fillStyle = "#101a38";
      ctx.fillRect(0, 0, 1024, 512);
      ctx.fillStyle = "rgba(239, 68, 68, 0.12)";
      ctx.fillRect(24, 24, 488, 464);
      ctx.fillStyle = "rgba(59, 130, 246, 0.12)";
      ctx.fillRect(512, 24, 488, 464);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.2)";
      ctx.lineWidth = 2;
      for (let x = 0; x <= 1024; x += 64) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, 512);
        ctx.stroke();
      }
      for (let y = 0; y <= 512; y += 64) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(1024, y);
        ctx.stroke();
      }
    } else {
      // 明亮科技飛控實驗室網格
      ctx.fillStyle = "#f1f5f9";
      ctx.fillRect(0, 0, 1024, 512);
      ctx.fillStyle = "rgba(239, 68, 68, 0.06)";
      ctx.fillRect(24, 24, 488, 464);
      ctx.fillStyle = "rgba(59, 130, 246, 0.06)";
      ctx.fillRect(512, 24, 488, 464);
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.5;
      const stepX = 1024 / Math.max(12, Math.round(L * 2));
      const stepY = 512 / Math.max(6, Math.round(W * 2));
      for (let x = 0; x <= 1024; x += stepX) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, 512);
        ctx.stroke();
      }
      for (let y = 0; y <= 512; y += stepY) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(1024, y);
        ctx.stroke();
      }
    }

    // 外框白線 / 中圈 / 起始起飛區標線
    const lineCol = theme === "lab" ? "#0284c7" : "#ffffff";
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 6;
    ctx.strokeRect(20, 20, 984, 472);

    ctx.beginPath();
    ctx.arc(512, 256, 84, 0, Math.PI * 2);
    ctx.stroke();

    ctx.setLineDash([12, 8]);
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 4;
    ctx.strokeRect(48, 72, 96, 368);
    ctx.strokeStyle = "#3b82f6";
    ctx.strokeRect(880, 72, 96, 368);
    ctx.setLineDash([]);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
  }

  _buildArena() {
    const { length: L, width: W, height: H, goalXOffset, goalHeight, goalRadius, goalTubeRadius } = this.arena;
    const grp = new THREE.Group();
    const theme = this.venueTheme;

    // 場館地面底座（比籠場大一圈，呈現運動館視覺延伸）
    const apronMat = new THREE.MeshStandardMaterial({
      color: theme === "esports" ? 0x090e22 : theme === "lab" ? 0xdbe3ef : 0xcbd5e1,
      roughness: 0.9,
      metalness: 0.05,
    });
    const apron = new THREE.Mesh(new THREE.PlaneGeometry(L + 12, W + 10), apronMat);
    apron.rotation.x = -Math.PI / 2;
    apron.position.y = -0.015;
    apron.receiveShadow = true;
    grp.add(apron);

    // 比賽地板（含程序化運動場地貼圖）
    const floorTex = this._createFloorTexture(theme, L, W);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: theme === "gymnasium" ? 0.45 : 0.72,
      metalness: 0.06,
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(L, W), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    grp.add(floor);

    // 中線（進球後越位重置警示燈帶）
    const midGeo = new THREE.BoxGeometry(0.08, 0.014, W);
    this.retreatLineMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const midLine = new THREE.Mesh(midGeo, this.retreatLineMat);
    midLine.position.set(0, 0.008, 0);
    grp.add(midLine);

    // 籠場外框線與護網
    const cageGeo = new THREE.BoxGeometry(L, H, W);
    const edges = new THREE.EdgesGeometry(cageGeo);
    const edgeHex = theme === "esports" ? 0x38bdf8 : theme === "lab" ? 0x0284c7 : 0x2563eb;
    const wireBox = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: edgeHex, transparent: true, opacity: 0.65 })
    );
    wireBox.position.set(0, H * 0.5, 0);
    grp.add(wireBox);

    const netMat = new THREE.MeshBasicMaterial({
      color: theme === "esports" ? 0x38bdf8 : 0x475569,
      wireframe: true,
      transparent: true,
      opacity: theme === "esports" ? 0.14 : 0.11,
    });
    const segX = Math.max(12, Math.round(L * 2));
    const segY = Math.max(6, Math.round(H * 2));
    const segZ = Math.max(6, Math.round(W * 2));
    const netMesh = new THREE.Mesh(new THREE.BoxGeometry(L, H, W, segX, segY, segZ), netMat);
    netMesh.position.set(0, H * 0.5, 0);
    grp.add(netMesh);

    // 兩側懸吊球門框（使用 group 以利 Q 彈晃動，並內建進球發光光暈與點光源）
    const outerR = this.arena.goalOuterRadius ?? (goalRadius + goalTubeRadius);
    const makeGoal = (xPos, colorHex, haloHex) => {
      const mount = new THREE.Group();
      mount.position.set(xPos, H, 0);

      const postH = Math.max(0.05, H - (goalHeight + outerR));
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, postH, 10),
        new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.5, roughness: 0.35 })
      );
      post.position.y = -postH * 0.5;
      mount.add(post);

      const ringMat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.35,
        roughness: 0.25,
        metalness: 0.35,
      });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(goalRadius, goalTubeRadius, 20, 48), ringMat);
      ring.rotation.y = Math.PI / 2;
      ring.position.y = -(H - goalHeight);
      mount.add(ring);

      const haloMat = new THREE.MeshBasicMaterial({
        color: haloHex,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const halo = new THREE.Mesh(new THREE.TorusGeometry(goalRadius, goalTubeRadius * 1.48, 16, 48), haloMat);
      halo.rotation.y = Math.PI / 2;
      halo.position.y = -(H - goalHeight);
      mount.add(halo);

      const light = new THREE.PointLight(colorHex, 0, Math.max(2.6, goalRadius * 9));
      light.position.set(0, -(H - goalHeight), 0);
      mount.add(light);

      grp.add(mount);
      return { mount, ring, halo, light };
    };

    const redG = makeGoal(-goalXOffset, 0xef4444, 0xff5252);
    const blueG = makeGoal(+goalXOffset, 0x3b82f6, 0x38bdf8);
    this.redGoalGroup = redG.mount;
    this.redGoalRing = redG.ring;
    this.blueGoalGroup = blueG.mount;
    this.blueGoalRing = blueG.ring;
    this.goalGlow = {
      red: { ring: redG.ring, halo: redG.halo, light: redG.light, timer: 0 },
      blue: { ring: blueG.ring, halo: blueG.halo, light: blueG.light, timer: 0 },
    };

    // 地面起始區 3-2-1 倒數起飛光柱
    const startMargin = Math.min(0.85, Math.max(0.45, (L * 0.5 - goalXOffset) * 0.55));
    const startX = L * 0.5 - startMargin;
    for (const [sideX, col] of [[-startX, 0xef4444], [startX, 0x3b82f6]]) {
      const ringMat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide, transparent: true, opacity: 0.0 });
      const rMesh = new THREE.Mesh(new THREE.RingGeometry(0.22, 0.32, 24), ringMat);
      rMesh.rotation.x = -Math.PI / 2;
      rMesh.position.set(sideX, 0.018, 0);
      grp.add(rMesh);

      const beamMat = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.0, side: THREE.DoubleSide });
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, H * 0.72, 16, 1, true), beamMat);
      beam.position.set(sideX, H * 0.36, 0);
      grp.add(beam);
      this.startBeacons.push({ ringMat, beamMat, beam, baseCol: col });
    }

    this._buildVenueDecor(grp, L, W, H, theme);

    this.arenaGroup = grp;
    this.scene.add(grp);
  }

  _buildVenueDecor(grp, L, W, H, theme) {
    if (theme === "gymnasium") {
      // 兩側彩色看台階梯與白色鋼構頂樑
      const tierColors = [0x3b82f6, 0xf59e0b, 0xef4444];
      for (const side of [-1, 1]) {
        for (let t = 0; t < 3; t++) {
          const bench = new THREE.Mesh(
            new THREE.BoxGeometry(L + 1.4, 0.35, 0.72),
            new THREE.MeshStandardMaterial({ color: tierColors[t], roughness: 0.65 })
          );
          bench.position.set(0, 0.2 + t * 0.38, side * (W * 0.5 + 1.1 + t * 0.78));
          bench.receiveShadow = true;
          grp.add(bench);
        }
      }
      const trussMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.5 });
      for (let i = -1; i <= 1; i++) {
        const beam = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, W + 2.4), trussMat);
        beam.position.set((i * L) / 3, H + 0.55, 0);
        grp.add(beam);
      }
    } else if (theme === "esports") {
      // 電競舞台角落發光光柱 + 懸空即時記分大螢幕
      const corners = [
        [-L * 0.5 - 0.35, -W * 0.5 - 0.35, 0xef4444],
        [-L * 0.5 - 0.35, +W * 0.5 + 0.35, 0xef4444],
        [+L * 0.5 + 0.35, -W * 0.5 - 0.35, 0x3b82f6],
        [+L * 0.5 + 0.35, +W * 0.5 + 0.35, 0x3b82f6],
      ];
      for (const [cx, cz, col] of corners) {
        const pillar = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.08, H + 0.6, 12),
          new THREE.MeshBasicMaterial({ color: col })
        );
        pillar.position.set(cx, (H + 0.6) * 0.5, cz);
        grp.add(pillar);
      }

      // 懸空 3D 大螢幕
      const jCanvas = document.createElement("canvas");
      jCanvas.width = 512;
      jCanvas.height = 192;
      const jCtx = jCanvas.getContext("2d");
      const jTex = new THREE.CanvasTexture(jCanvas);
      jTex.colorSpace = THREE.SRGBColorSpace;
      const screenMesh = new THREE.Mesh(
        new THREE.BoxGeometry(Math.min(3.4, L * 0.45), 1.15, 0.14),
        [
          new THREE.MeshBasicMaterial({ color: 0x1e293b }),
          new THREE.MeshBasicMaterial({ color: 0x1e293b }),
          new THREE.MeshBasicMaterial({ color: 0x1e293b }),
          new THREE.MeshBasicMaterial({ color: 0x1e293b }),
          new THREE.MeshBasicMaterial({ map: jTex }),
          new THREE.MeshBasicMaterial({ map: jTex }),
        ]
      );
      screenMesh.position.set(0, H + 0.95, 0);
      grp.add(screenMesh);
      this.jumbotron = { mesh: screenMesh, canvas: jCanvas, ctx: jCtx, texture: jTex, lastKey: "" };
      this._drawJumbotron("0 : 0", "DRONE SOCCER", "#38bdf8");
    } else {
      // 科技飛控實驗室：白色乾淨骨架＋青藍角落測量柱
      const postMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, H + 0.2, 0.1), postMat);
          post.position.set(sx * (L * 0.5 + 0.22), (H + 0.2) * 0.5, sz * (W * 0.5 + 0.22));
          grp.add(post);
        }
      }
    }
  }

  _drawJumbotron(scoreText, bannerText, accent = "#38bdf8") {
    if (!this.jumbotron) return;
    const key = `${scoreText}|${bannerText}|${accent}`;
    if (this.jumbotron.lastKey === key) return;
    this.jumbotron.lastKey = key;

    const { ctx, canvas, texture } = this.jumbotron;
    ctx.fillStyle = "#090f24";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, canvas.width - 12, canvas.height - 12);

    ctx.fillStyle = accent;
    ctx.font = "bold 28px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(bannerText, 256, 56);

    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 74px monospace";
    ctx.fillText(scoreText, 256, 146);
    texture.needsUpdate = true;
  }

  _buildFloorGuide() {
    const group = new THREE.Group();
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.145, 28),
      new THREE.MeshBasicMaterial({ color: 0x16a34a, side: THREE.DoubleSide, transparent: true, opacity: 0.78 })
    );
    ring.rotation.x = -Math.PI / 2;
    group.add(ring);

    const arrowShape = new THREE.Shape();
    arrowShape.moveTo(0.32, 0);
    arrowShape.lineTo(0.16, 0.07);
    arrowShape.lineTo(0.19, 0);
    arrowShape.lineTo(0.16, -0.07);
    arrowShape.closePath();
    const arrow = new THREE.Mesh(
      new THREE.ShapeGeometry(arrowShape),
      new THREE.MeshBasicMaterial({ color: 0x16a34a, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
    );
    arrow.rotation.x = -Math.PI / 2;
    group.add(arrow);

    const dropGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1, 0),
    ]);
    const dropMat = new THREE.LineBasicMaterial({ color: 0x16a34a, transparent: true, opacity: 0.45 });
    const dropLine = new THREE.Line(dropGeo, dropMat);
    group.add(dropLine);
    this.floorDropLine = dropLine;

    group.position.set(0, 0.015, 0);
    group.visible = false;
    this.scene.add(group);
    this.floorGuide = group;
  }

  _buildCheckpointRing() {
    const mesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.32, 0.026, 12, 36),
      new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x10b981,
        emissiveIntensity: 0.65,
        transparent: true,
        opacity: 0.92,
      })
    );
    mesh.rotation.y = Math.PI / 2;
    mesh.visible = false;
    this.scene.add(mesh);
    this.checkpointRing = mesh;
  }

  _createDroneMesh(droneState) {
    const group = new THREE.Group();
    const isRed = droneState.team === "red";
    const teamColor = isRed ? 0xdc2626 : 0x2563eb;
    const strikerColor = isRed ? 0xf97316 : 0x0ea5e9;
    const isBrushed = droneState.quadKey === "QUAD_BRUSHED_1020";
    const isHeavy = droneState.quadKey === "QUAD_HEAVY_C40";

    // 高對比球形防撞籠（確保在明亮體育館依然清楚顯眼）
    const cageGeo = new THREE.IcosahedronGeometry(0.1, isHeavy ? 2 : 1);
    const cageEdges = new THREE.EdgesGeometry(cageGeo);
    const cageMat = new THREE.LineBasicMaterial({
      color: droneState.role === "striker" ? strikerColor : teamColor,
      transparent: true,
      opacity: 0.92,
    });
    group.add(new THREE.LineSegments(cageEdges, cageMat));

    const equator = new THREE.Group();
    equator.rotation.x = Math.PI / 2;
    group.add(equator);

    const makeArc = (span, startAngle, colorHex, tubeR = 0.0085) => {
      const geo = new THREE.TorusGeometry(0.092, tubeR, 8, 16, span);
      const mat = new THREE.MeshBasicMaterial({ color: colorHex });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.rotation.z = startAngle;
      equator.add(mesh);
      return mat;
    };

    const sideSpan = Math.PI * 0.42;
    const ledMat = makeArc(sideSpan, Math.PI * 0.5 - sideSpan / 2, teamColor, 0.008);
    makeArc(sideSpan, -Math.PI * 0.5 - sideSpan / 2, teamColor, 0.008);

    // 機頭 (+X)：高亮度綠弧燈 + 尖錐
    const noseSpan = Math.PI * 0.46;
    makeArc(noseSpan, -noseSpan / 2, 0x16a34a, 0.01);

    // 機尾 (-X)：粉紫尾燈棒＋雙側橘黃燈珠
    const tailSpan = Math.PI * 0.54;
    makeArc(tailSpan, Math.PI - tailSpan / 2, 0xec4899, 0.0105);
    const tailBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.018, 0.024, 0.098),
      new THREE.MeshBasicMaterial({ color: 0xec4899 })
    );
    tailBar.position.set(-0.088, 0.0, 0.0);
    group.add(tailBar);

    const tailPodGeo = new THREE.SphereGeometry(0.013, 8, 8);
    const tailPodMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    for (const pz of [-0.044, 0.044]) {
      const pod = new THREE.Mesh(tailPodGeo, tailPodMat);
      pod.position.set(-0.084, 0.0, pz);
      group.add(pod);
    }

    // 攻擊手金黃頂環
    if (droneState.role === "striker") {
      const crown = new THREE.Mesh(
        new THREE.TorusGeometry(0.052, 0.009, 8, 20),
        new THREE.MeshBasicMaterial({ color: 0xfacc15 })
      );
      crown.rotation.x = Math.PI / 2;
      crown.position.y = 0.095;
      group.add(crown);
    }

    const hubMat = new THREE.MeshStandardMaterial({
      color: isBrushed ? 0xf59e0b : isHeavy ? 0x0f172a : 0x334155,
      roughness: 0.35,
    });
    group.add(new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.022, 0.052), hubMat));

    const nose = new THREE.Mesh(
      new THREE.ConeGeometry(0.023, 0.058, 8),
      new THREE.MeshBasicMaterial({ color: 0x22c55e })
    );
    nose.rotation.z = -Math.PI / 2;
    nose.position.set(0.064, 0.01, 0);
    group.add(nose);

    const headingArrow = new THREE.Group();
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.006, 0.006, 0.19, 8),
      new THREE.MeshBasicMaterial({ color: 0x16a34a, transparent: true, opacity: 0.9 })
    );
    shaft.rotation.z = -Math.PI / 2;
    shaft.position.set(0.205, 0, 0);
    headingArrow.add(shaft);
    const tip = new THREE.Mesh(
      new THREE.ConeGeometry(0.02, 0.055, 10),
      new THREE.MeshBasicMaterial({ color: 0x16a34a, transparent: true, opacity: 0.95 })
    );
    tip.rotation.z = -Math.PI / 2;
    tip.position.set(0.32, 0, 0);
    headingArrow.add(tip);
    headingArrow.visible = false;
    group.add(headingArrow);

    const arm = isBrushed ? 0.042 : 0.05;
    const propMat = new THREE.MeshBasicMaterial({
      color: 0x475569,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
    });
    const props = [];
    for (const [px, pz] of [[arm, arm], [-arm, arm], [-arm, -arm], [arm, -arm]]) {
      const pMesh = new THREE.Mesh(new THREE.CircleGeometry(0.032, 12), propMat);
      pMesh.rotation.x = -Math.PI / 2;
      pMesh.position.set(px, 0.013, pz);
      group.add(pMesh);
      props.push(pMesh);
    }

    // 攻擊手底部機尾識別小緞帶（實戰規則：3 節飄動雙色旗帶，一眼辨認進攻球與頭尾方向）
    let ribbonPivot = null;
    let ribbonSegments = null;
    if (droneState.role === "striker") {
      ribbonPivot = new THREE.Group();
      ribbonPivot.position.set(-0.072, -0.072, 0);
      const knot = new THREE.Mesh(
        new THREE.TorusGeometry(0.012, 0.004, 6, 12),
        new THREE.MeshBasicMaterial({ color: 0xfacc15 })
      );
      knot.rotation.y = Math.PI / 2;
      ribbonPivot.add(knot);

      const segColors = isRed
        ? [0xfacc15, 0xef4444, 0xfacc15]
        : [0xfacc15, 0x06b6d4, 0xfacc15];
      ribbonSegments = [];
      let parentSeg = ribbonPivot;
      for (let i = 0; i < 3; i++) {
        const segPivot = new THREE.Group();
        segPivot.position.set(i === 0 ? 0 : -0.052, 0, 0);
        const wLen = i === 2 ? 0.05 : 0.054;
        const wWidth = i === 2 ? 0.022 : 0.028;
        const segGeo = new THREE.PlaneGeometry(wLen, wWidth);
        const segMat = new THREE.MeshBasicMaterial({
          color: segColors[i],
          side: THREE.DoubleSide,
        });
        const segMesh = new THREE.Mesh(segGeo, segMat);
        segMesh.position.set(-wLen * 0.5, 0, 0);
        segMesh.rotation.x = Math.PI * 0.25;
        segPivot.add(segMesh);
        parentSeg.add(segPivot);
        ribbonSegments.push(segPivot);
        parentSeg = segPivot;
      }
      ribbonPivot.rotation.z = 0.85;
      group.add(ribbonPivot);
    }

    const fxMat = new THREE.MeshBasicMaterial({
      color: 0x10b981,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0,
    });
    const fxRing = new THREE.Mesh(new THREE.RingGeometry(0.11, 0.135, 24), fxMat);
    fxRing.rotation.x = -Math.PI / 2;
    group.add(fxRing);

    group.castShadow = !this.lowPowerMode;
    this.scene.add(group);
    return { group, props, fxMat, cageMat, ledMat, headingArrow, ribbonPivot, ribbonSegments };
  }

  _animateStrikerRibbon(entry, timeSec, speed = 0) {
    if (!entry.ribbonPivot || !entry.ribbonSegments) return;
    // 懸停時斜垂於機尾後下方 (+Z 正角使 -X 往下垂)；加速時往 -X 機尾後方平直揚起
    const trailAngle = Math.max(0.14, 0.92 - Math.min(1.0, speed / 3.8) * 0.72);
    entry.ribbonPivot.rotation.z = trailAngle;
    const freq = 9.0 + Math.min(12.0, speed * 3.5);
    const amp = 0.18 + Math.min(0.24, speed * 0.06);
    entry.ribbonSegments.forEach((seg, idx) => {
      seg.rotation.y = Math.sin(timeSec * freq - idx * 1.15) * amp;
      seg.rotation.z = Math.cos(timeSec * (freq * 0.85) - idx * 0.95) * (amp * 0.55);
    });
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
    const L = this.arena?.length || 6.0;
    const W = this.arena?.width || 3.0;
    const H = this.arena?.height || 3.0;
    const goalH = this.arena?.goalHeight || 1.85;

    if (mode === "endline") {
      // 由較低位置略由下往上仰視，穿過己方球門框下方看向全場與對方球門，避免己方球門遮擋視野
      const camX = (isBluePilot ? 1 : -1) * (L * 0.5 + Math.max(1.4, L * 0.23));
      const camY = Math.max(0.78, goalH * 0.44);
      this.camera.position.set(camX, camY, 0);
      this.orbit.target.set(isBluePilot ? -L * 0.18 : L * 0.18, goalH * 0.96, 0);
    } else if (mode === "los") {
      this.camera.position.set(isBluePilot ? L * 0.25 : -L * 0.25, Math.max(1.0, H * 0.36), W * 0.5 + Math.max(1.6, W * 0.55));
      this.orbit.target.set(0, goalH * 0.9, 0);
    } else if (mode === "chase" && targetState) {
      const pThree = enuToThreePos(targetState.pos);
      const fwdEnu = [targetState.R[0][0], targetState.R[1][0], targetState.R[2][0]];
      const fwdThree = new THREE.Vector3(fwdEnu[0], 0, -fwdEnu[1]).normalize();
      if (fwdThree.lengthSq() < 0.01) fwdThree.set(isBluePilot ? -1 : 1, 0, 0);
      const chaseDist = 1.25 * ((targetState.radius || 0.1) / 0.1);
      this.camera.position.copy(pThree).addScaledVector(fwdThree, -chaseDist).add(new THREE.Vector3(0, 0.48 * ((targetState.radius || 0.1) / 0.1), 0));
      this.orbit.target.copy(pThree);
      this._prevChasePos = pThree.clone();
    } else {
      const span = Math.max(L, W);
      this.camera.position.set(0, span * 0.75, span * 0.9);
      this.orbit.target.set(0, H * 0.4, 0);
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

  spawnShockwave(posEnu, color = 0xf59e0b) {
    const geo = new THREE.RingGeometry(0.08, 0.12, 24);
    const mat = new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.9 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(enuToThreePos(posEnu));
    mesh.lookAt(this.camera.position);
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, mat, age: 0 });
  }

  spawnNetRipple(posEnu, arena = this.arena) {
    const halfL = arena.length * 0.5;
    const halfW = arena.width * 0.5;
    const dists = [
      { d: Math.abs(halfL - Math.abs(posEnu[0])), rotY: Math.PI / 2, rotX: 0 },
      { d: Math.abs(halfW - Math.abs(posEnu[1])), rotY: 0, rotX: 0 },
      { d: Math.abs(arena.height - posEnu[2]), rotY: 0, rotX: Math.PI / 2 },
    ];
    dists.sort((a, b) => a.d - b.d);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.11, 24), mat);
    mesh.position.copy(enuToThreePos(posEnu));
    mesh.rotation.y = dists[0].rotY;
    mesh.rotation.x = dists[0].rotX;
    this.scene.add(mesh);
    this.netRipples.push({ mesh, mat, age: 0 });
  }

  triggerGoalWobble(goalId, relSpeed = 3.0) {
    const side = goalId === "blue_goal" ? "blue" : "red";
    const impulse = Math.max(0.8, Math.min(4.2, relSpeed * 0.9));
    this.goalWobble[side].vel += impulse;
  }

  spawnGoalCelebration(team) {
    this._goalCelebrateTimer = 2.4;
    this._goalCelebrateTeam = team;
    // 紅隊進球穿過藍方球環 (+goalXOffset)；藍隊進球穿過紅方球環 (-goalXOffset)，依球環本色發光
    const scoredGoalSide = team === "red" ? "blue" : "red";
    if (this.goalGlow[scoredGoalSide]) {
      this.goalGlow[scoredGoalSide].timer = 0.8;
    }

    const count = this.lowPowerMode ? 16 : 42;
    const gx = team === "red" ? this.arena.goalXOffset : -this.arena.goalXOffset;
    const gy = this.arena.goalHeight;
    const palette = team === "red" ? [0xef4444, 0xfacc15, 0xf97316, 0xffffff] : [0x3b82f6, 0x06b6d4, 0xfacc15, 0xffffff];
    const pulseHex = scoredGoalSide === "blue" ? 0x38bdf8 : 0xff3b3b;

    for (let p = 0; p < 2; p++) {
      const pMat = new THREE.MeshBasicMaterial({
        color: pulseHex,
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const pMesh = new THREE.Mesh(
        new THREE.TorusGeometry(this.arena.goalRadius, Math.max(0.015, this.arena.goalTubeRadius * 0.32), 10, 36),
        pMat
      );
      pMesh.rotation.y = Math.PI / 2;
      pMesh.position.set(gx, gy, 0);
      pMesh.visible = p === 0;
      this.scene.add(pMesh);
      this.goalPulseRings.push({ mesh: pMesh, mat: pMat, age: p === 0 ? 0 : -0.14 });
    }

    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: palette[i % palette.length], side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.075, 0.045), mat);
      mesh.position.set(gx + (Math.random() - 0.5) * 0.3, gy + (Math.random() - 0.5) * 0.3, (Math.random() - 0.5) * 0.4);
      this.scene.add(mesh);
      this.confetti.push({
        mesh,
        mat,
        vel: new THREE.Vector3((Math.random() - 0.5) * 4.5, 1.8 + Math.random() * 3.0, (Math.random() - 0.5) * 4.5),
        spin: new THREE.Vector3(Math.random() * 8, Math.random() * 8, Math.random() * 8),
        age: 0,
      });
    }
  }

  _updateEffects(dt) {
    // 1. 球門彈簧阻尼晃動
    for (const [side, grp] of [["red", this.redGoalGroup], ["blue", this.blueGoalGroup]]) {
      const st = this.goalWobble[side];
      const acc = -135 * st.angle - 10 * st.vel;
      st.vel += acc * dt;
      st.angle += st.vel * dt;
      if (grp) {
        grp.rotation.z = st.angle * 0.14;
      }
    }

    // 1b. 球環進球發光＋LED 閃爍光暈與擴散光環
    for (const side of ["red", "blue"]) {
      const g = this.goalGlow[side];
      if (!g) continue;
      if (g.timer > 0) {
        g.timer = Math.max(0, g.timer - dt);
        const env = Math.pow(g.timer / 0.8, 0.75);
        const pulse = 0.68 + 0.32 * Math.sin((0.8 - g.timer) * 22.0);
        g.ring.material.emissiveIntensity = 0.35 + 2.6 * env * pulse;
        g.halo.material.opacity = 0.58 * env * pulse;
        g.halo.scale.setScalar(1.0 + 0.14 * (1 - env) + 0.05 * pulse);
        g.light.intensity = (this.lowPowerMode ? 1.8 : 4.2) * env * pulse;
      } else if (g.halo.material.opacity > 0 || g.light.intensity > 0) {
        g.ring.material.emissiveIntensity = 0.35;
        g.halo.material.opacity = 0.0;
        g.halo.scale.setScalar(1.0);
        g.light.intensity = 0;
      }
    }

    for (let i = this.goalPulseRings.length - 1; i >= 0; i--) {
      const pr = this.goalPulseRings[i];
      pr.age += dt;
      if (pr.age < 0) continue;
      pr.mesh.visible = true;
      const t = pr.age / 0.55;
      if (t >= 1.0) {
        this.scene.remove(pr.mesh);
        pr.mesh.geometry.dispose();
        pr.mat.dispose();
        this.goalPulseRings.splice(i, 1);
      } else {
        pr.mesh.scale.setScalar(1.0 + t * 1.35);
        pr.mat.opacity = 0.9 * (1.0 - t);
      }
    }

    // 2. 護網波紋與碰撞震波
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      sw.mesh.scale.setScalar(1 + sw.age * 7.5);
      sw.mat.opacity = Math.max(0, 0.9 - sw.age * 2.4);
      sw.mesh.lookAt(this.camera.position);
      if (sw.age >= 0.38) {
        this.scene.remove(sw.mesh);
        sw.mesh.geometry.dispose();
        sw.mat.dispose();
        this.shockwaves.splice(i, 1);
      }
    }

    for (let i = this.netRipples.length - 1; i >= 0; i--) {
      const rp = this.netRipples[i];
      rp.age += dt;
      rp.mesh.scale.setScalar(1 + rp.age * 8.5);
      rp.mat.opacity = Math.max(0, 0.85 - rp.age * 2.1);
      if (rp.age >= 0.42) {
        this.scene.remove(rp.mesh);
        rp.mesh.geometry.dispose();
        rp.mat.dispose();
        this.netRipples.splice(i, 1);
      }
    }

    // 3. 進球彩帶飄落粒子
    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i];
      c.age += dt;
      c.vel.y -= 5.8 * dt;
      c.mesh.position.addScaledVector(c.vel, dt);
      c.mesh.rotation.x += c.spin.x * dt;
      c.mesh.rotation.y += c.spin.y * dt;
      c.mesh.rotation.z += c.spin.z * dt;
      if (c.age >= 2.2 || c.mesh.position.y < 0.02) {
        this.scene.remove(c.mesh);
        c.mesh.geometry.dispose();
        c.mat.dispose();
        this.confetti.splice(i, 1);
      }
    }

    if (this._goalCelebrateTimer > 0) {
      this._goalCelebrateTimer = Math.max(0, this._goalCelebrateTimer - dt);
    }
  }

  _updateTrails(drones) {
    if (this.lowPowerMode) return;
    const activeIds = new Set(drones.filter((d) => d.enabled).map((d) => d.id));
    for (const [id, tr] of this.trails.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(tr.line);
        tr.line.geometry.dispose();
        tr.line.material.dispose();
        this.trails.delete(id);
      }
    }

    const maxPts = 22;
    for (const d of drones) {
      if (!d.enabled) continue;
      let tr = this.trails.get(d.id);
      if (!tr) {
        const geo = new THREE.BufferGeometry();
        const arr = new Float32Array(maxPts * 3);
        geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
        const col = d.role === "striker" ? (d.team === "red" ? 0xf97316 : 0x06b6d4) : d.team === "red" ? 0xef4444 : 0x3b82f6;
        const mat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.65 });
        const line = new THREE.Line(geo, mat);
        line.frustumCulled = false;
        this.scene.add(line);
        tr = { pts: [], arr, line };
        this.trails.set(d.id, tr);
      }

      const pThree = enuToThreePos(d.pos);
      tr.pts.push(pThree);
      if (tr.pts.length > maxPts) tr.pts.shift();
      for (let i = 0; i < maxPts; i++) {
        const src = tr.pts[Math.min(i, tr.pts.length - 1)] || pThree;
        tr.arr[i * 3] = src.x;
        tr.arr[i * 3 + 1] = src.y;
        tr.arr[i * 3 + 2] = src.z;
      }
      tr.line.geometry.attributes.position.needsUpdate = true;
    }
  }

  /**
   * 首頁 / 4 步精靈背景 3D 動態展示模式
   */
  updateShowcase(dtRender, droneType = "brushless_f9ab", arenaId = "fai_f9ab", venueTheme = "gymnasium") {
    this.setShowcaseMode(true);
    if (arenaId && arenaId !== this.arena?.id) {
      this.setArenaConfig(resolveArenaConfig(arenaId));
    }
    if (venueTheme && venueTheme !== this.venueTheme) {
      this.setVenueTheme(venueTheme);
    }

    // 隱藏實戰機與輔助線
    for (const entry of this.droneMeshes.values()) entry.group.visible = false;
    if (this.floorGuide) this.floorGuide.visible = false;
    if (this.checkpointRing) this.checkpointRing.visible = false;
    for (const b of this.startBeacons) {
      b.ringMat.opacity = 0;
      b.beamMat.opacity = 0;
    }

    const spec = resolveDroneSpec(droneType);
    if (!this.showcaseEntry || this.showcaseDroneType !== spec.id) {
      if (this.showcaseEntry) {
        this.scene.remove(this.showcaseEntry.group);
        this._disposeObject3D(this.showcaseEntry.group);
      }
      this.showcaseDroneType = spec.id;
      this.showcaseEntry = this._createDroneMesh({
        team: "red",
        role: "striker",
        quadKey: spec.quadKey,
      });
    }

    this.showcaseTime += dtRender;
    this.showcaseAngle += dtRender * 0.24;

    const scale = (spec.ballRadius / 0.1) * 2.2;
    const g = this.showcaseEntry.group;
    g.visible = true;
    g.scale.setScalar(scale);
    g.position.set(0, Math.min(this.arena.height * 0.62, this.arena.goalHeight * 0.92) + Math.sin(this.showcaseTime * 2.2) * 0.08, 0);
    g.rotation.set(0.08, this.showcaseTime * 0.65, 0.04);
    for (const p of this.showcaseEntry.props) p.rotation.z += dtRender * 28;
    this._animateStrikerRibbon(this.showcaseEntry, this.showcaseTime, 1.4);

    const span = Math.max(this.arena.length, this.arena.width);
    this.camera.position.set(
      Math.cos(this.showcaseAngle) * span * 0.72,
      this.arena.height * 0.85,
      Math.sin(this.showcaseAngle) * span * 0.72
    );
    this.orbit.target.set(0, this.arena.goalHeight * 0.72, 0);
    this.orbit.update();

    this._updateEffects(dtRender);
    this.renderer.render(this.scene, this.camera);
  }

  updateFromSnapshot(snap, dtRender = 0.016) {
    this.setShowcaseMode(false);
    if (snap.arena && snap.arena.id && snap.arena.id !== this.arena?.id) {
      this.setArenaConfig(snap.arena);
    }
    if (snap.venueTheme && snap.venueTheme !== this.venueTheme) {
      this.setVenueTheme(snap.venueTheme);
    }

    // 越位中線警示色
    if (this.retreatLineMat) {
      const retreatAny = snap.needsRetreat.red || snap.needsRetreat.blue;
      this.retreatLineMat.color.setHex(retreatAny ? 0xef4444 : 0xf59e0b);
    }

    // 起始區 3-2-1 倒數光柱
    const phase = snap.matchPhase || snap.phase;
    for (const b of this.startBeacons) {
      if (phase === "countdown") {
        const pulse = 0.35 + 0.3 * Math.sin(snap.time * 12);
        const cd = snap.countdown || 0;
        const colHex = cd > 2 ? 0xef4444 : cd > 1 ? 0xf59e0b : 0x22c55e;
        b.ringMat.color.setHex(colHex);
        b.beamMat.color.setHex(colHex);
        b.ringMat.opacity = 0.85;
        b.beamMat.opacity = pulse;
      } else {
        b.ringMat.opacity = 0.0;
        b.beamMat.opacity = 0.0;
      }
    }

    // 電競大螢幕更新
    if (this.jumbotron) {
      const scoreTxt = `${snap.score.red} : ${snap.score.blue}`;
      if (this._goalCelebrateTimer > 0) {
        const teamTxt = this._goalCelebrateTeam === "red" ? "RED GOAL!!" : "BLUE GOAL!!";
        const accent = this._goalCelebrateTeam === "red" ? "#ef4444" : "#3b82f6";
        this._drawJumbotron(scoreTxt, teamTxt, accent);
      } else {
        this._drawJumbotron(scoreTxt, `SET ${snap.setNumber || 1}/${snap.totalSets || 3}`, "#38bdf8");
      }
    }

    // 穿環挑戰目標圈
    if (this.checkpointRing) {
      const ring = snap.drillState?.currentRing;
      if (ring) {
        this.checkpointRing.visible = true;
        this.checkpointRing.position.copy(enuToThreePos([ring.x, ring.y, ring.z]));
        this.checkpointRing.scale.setScalar(ring.radius / 0.32);
        this.checkpointRing.rotation.x += dtRender * 1.6;
      } else {
        this.checkpointRing.visible = false;
      }
    }

    // 清理不再存在的舊球機
    const activeIds = new Set(snap.drones.map((d) => d.id));
    for (const [id, entry] of this.droneMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(entry.group);
        this._disposeObject3D(entry.group);
        this.droneMeshes.delete(id);
      }
    }

    // 更新全部球機
    let targetState = null;
    for (const d of snap.drones) {
      const radius = d.radius || 0.1;
      const sig = `${d.quadKey}|${d.role}|${radius}`;
      let entry = this.droneMeshes.get(d.id);
      if (!entry || entry.sig !== sig) {
        if (entry) {
          this.scene.remove(entry.group);
          this._disposeObject3D(entry.group);
        }
        entry = this._createDroneMesh(d);
        entry.sig = sig;
        entry.group.scale.setScalar(radius / 0.1);
        this.droneMeshes.set(d.id, entry);
      }

      entry.group.visible = d.enabled;
      if (!d.enabled) continue;

      entry.group.position.copy(enuToThreePos(d.pos));
      enuRotMatToThreeQuat(d.R, entry.group.quaternion);

      const mNorms = d.motorNorm || [0.5, 0.5, 0.5, 0.5];
      entry.props.forEach((p, idx) => {
        const rpmScale = d.armed === false || phase === "countdown" ? 0 : 8 + (mNorms[idx] ?? 0.5) * 48;
        p.rotation.z += dtRender * rpmScale;
      });
      const speed = d.vel ? Math.hypot(d.vel[0], d.vel[1], d.vel[2]) : 0;
      this._animateStrikerRibbon(entry, snap.time || this.showcaseTime, speed);

      if (d.freezeActive) {
        entry.fxMat.color.setHex(0x10b981);
        entry.fxMat.opacity = 0.85;
      } else if (d.saturated) {
        entry.fxMat.color.setHex(0xf97316);
        entry.fxMat.opacity = 0.55;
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
        if (this.floorDropLine) {
          this.floorDropLine.scale.y = Math.max(0.05, targetState.pos[2] - 0.015);
        }
      } else {
        this.floorGuide.visible = false;
      }
    }

    this._updateTrails(snap.drones);
    this._updateEffects(dtRender);

    const curTeam = targetState ? targetState.team : "red";
    if (this._needsPresetSnap || curTeam !== this._lastTargetTeam) {
      this._lastTargetTeam = curTeam;
      this._needsPresetSnap = false;
      this._applyCameraPreset(this.cameraMode, targetState);
    } else if (this.cameraMode === "chase" && targetState) {
      const pThree = enuToThreePos(targetState.pos);
      if (this._prevChasePos) {
        const followAlpha = 1.0 - Math.exp(-10.0 * dtRender);
        const delta = pThree.clone().sub(this._prevChasePos).multiplyScalar(followAlpha);
        this.camera.position.add(delta);
        this.orbit.target.add(delta);
        this._prevChasePos.add(delta);
      } else {
        this._prevChasePos = pThree.clone();
      }
    }
    this.orbit.update();
    if (this.camera.position.y < 0.32) {
      this.camera.position.y = 0.32;
    }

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
