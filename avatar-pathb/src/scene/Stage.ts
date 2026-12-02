import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { BOARD } from './boardMapping';

/** A camera framing request: a world-space box that must be fully visible. */
export interface FrameBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** z of the plane the box lives on (the board is at ~0, the teacher at ~0.5). */
  z: number;
}

/**
 * The classroom: floor, wall, soft lights, the 16:9 whiteboard plane and the
 * camera. It knows nothing about the teacher or the protocol.
 */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly boardMesh: THREE.Mesh;
  readonly boardTexture: THREE.CanvasTexture;
  readonly keyLight: THREE.DirectionalLight;
  private envMap: THREE.Texture | null = null;
  private camGoal = { pos: new THREE.Vector3(), look: new THREE.Vector3() };
  private camLook = new THREE.Vector3();
  private camSnap = true;

  /** Floor, wall and board frame (hidden in snapshot mode). */
  readonly room = new THREE.Group();

  constructor(
    readonly canvas: HTMLCanvasElement,
    boardCanvas: HTMLCanvasElement,
    opts: { transparent?: boolean } = {},
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: !!opts.transparent,
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene.background = opts.transparent ? null : new THREE.Color(0xdfe6ea);
    this.scene.add(this.room);
    this.camera = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 50);
    this.camera.position.set(0, 1.3, 6);

    // --- lights: a soft sky/ground fill plus one key light (casts shadows in tier A)
    const hemi = new THREE.HemisphereLight(0xffffff, 0xb8a58c, 1.6);
    this.scene.add(hemi);
    this.keyLight = new THREE.DirectionalLight(0xfff3e2, 1.8);
    this.keyLight.position.set(2.5, 4.5, 4.0);
    this.keyLight.target.position.set(0, 1, 0);
    this.keyLight.shadow.mapSize.set(1024, 1024);
    const sc = this.keyLight.shadow.camera;
    sc.left = -3; sc.right = 3; sc.top = 3; sc.bottom = -1; sc.near = 0.5; sc.far = 12;
    this.keyLight.shadow.bias = -0.0005;
    this.keyLight.shadow.radius = 3;
    this.scene.add(this.keyLight, this.keyLight.target);
    const fill = new THREE.DirectionalLight(0xdfe9ff, 0.5);
    fill.position.set(-3, 2.5, 3);
    this.scene.add(fill);

    // --- floor (procedural wood planks, no image files)
    const floorTex = new THREE.CanvasTexture(makePlankCanvas());
    floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(4, 4);
    floorTex.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 10),
      new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.85 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, 4);
    floor.receiveShadow = true;
    this.room.add(floor);

    // --- back wall + skirting board
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(14, 5),
      new THREE.MeshStandardMaterial({ color: 0xece4d6, roughness: 0.95 }),
    );
    wall.position.set(0, 2.5, -0.01);
    wall.receiveShadow = true;
    this.room.add(wall);
    const skirting = new THREE.Mesh(
      new THREE.BoxGeometry(14, 0.12, 0.03),
      new THREE.MeshStandardMaterial({ color: 0x8b6f52, roughness: 0.7 }),
    );
    skirting.position.set(0, 0.06, 0.005);
    this.room.add(skirting);

    // --- whiteboard: aluminium frame + the writable plane (CanvasTexture)
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xb9bec4, metalness: 0.6, roughness: 0.35 });
    const fw = 0.04;
    const { center: c, width: W, height: H } = BOARD;
    const bars: [number, number, number, number][] = [
      [c.x, c.y + H / 2 + fw / 2, W + 2 * fw, fw],
      [c.x, c.y - H / 2 - fw / 2, W + 2 * fw, fw],
      [c.x - W / 2 - fw / 2, c.y, fw, H],
      [c.x + W / 2 + fw / 2, c.y, fw, H],
    ];
    for (const [x, y, w, h] of bars) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), frameMat);
      m.position.set(x, y, 0.02);
      m.castShadow = true;
      this.room.add(m);
    }
    const tray = new THREE.Mesh(new THREE.BoxGeometry(W * 0.6, 0.03, 0.08), frameMat);
    tray.position.set(c.x, c.y - H / 2 - fw - 0.015, 0.05);
    this.room.add(tray);

    this.boardTexture = new THREE.CanvasTexture(boardCanvas);
    this.boardTexture.colorSpace = THREE.SRGBColorSpace;
    this.boardTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.boardTexture.generateMipmaps = true;
    this.boardTexture.minFilter = THREE.LinearMipmapLinearFilter;
    // Basic (unlit) material: the board must stay perfectly readable whatever the lighting.
    this.boardMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(W, H),
      new THREE.MeshBasicMaterial({ map: this.boardTexture, toneMapped: false }),
    );
    this.boardMesh.position.set(c.x, c.y, c.z);
    this.boardMesh.receiveShadow = false;
    this.scene.add(this.boardMesh);

    this.resize();
  }

  /** Tier settings that live on the renderer. */
  setQuality(opts: { shadows: boolean; pixelRatio: number; env: boolean }): void {
    this.renderer.shadowMap.enabled = opts.shadows;
    this.keyLight.castShadow = opts.shadows;
    this.renderer.setPixelRatio(opts.pixelRatio);
    if (opts.env && !this.envMap) {
      // "small HDRI optional": three's procedural RoomEnvironment, no file download.
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      pmrem.dispose();
    }
    this.scene.environment = opts.env ? this.envMap : null;
    this.scene.environmentIntensity = 0.35;
    // Materials must recompile after shadow changes.
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (!m) return;
      (Array.isArray(m) ? m : [m]).forEach((mm) => (mm.needsUpdate = true));
    });
    this.resize();
  }

  resize(): void {
    const el = this.canvas.parentElement ?? this.canvas;
    const w = Math.max(1, el.clientWidth);
    const h = Math.max(1, el.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.camSnap = true;
  }

  /**
   * Frame a world box: compute the camera distance so the box fits both
   * vertically and horizontally for the current aspect ratio.
   */
  frame(box: FrameBox, snap = false): void {
    const cx = (box.minX + box.maxX) / 2;
    const cy = (box.minY + box.maxY) / 2;
    const vfov = THREE.MathUtils.degToRad(this.camera.fov);
    const t = Math.tan(vfov / 2);
    const dH = (box.maxY - box.minY) / 2 / t;
    const dW = (box.maxX - box.minX) / 2 / (t * this.camera.aspect);
    const d = Math.max(dH, dW);
    // A slightly raised eye line, looking a little down, like a student sitting in class.
    this.camGoal.pos.set(cx, cy + 0.08 * d * 0.1 + 0.05, box.z + d);
    this.camGoal.look.set(cx, cy, box.z);
    if (snap) this.camSnap = true;
  }

  updateCamera(dt: number): void {
    const k = this.camSnap ? 1 : 1 - Math.exp(-dt * 3.5);
    this.camSnap = false;
    this.camera.position.lerp(this.camGoal.pos, k);
    this.camLook.lerp(this.camGoal.look, k);
    this.camera.lookAt(this.camLook);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}

function makePlankCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const g = c.getContext('2d')!;
  const rows = 8;
  for (let r = 0; r < rows; r++) {
    const base = 150 + ((r * 37) % 30);
    g.fillStyle = `rgb(${base + 40},${base + 8},${base - 40})`;
    g.fillRect(0, (r * 512) / rows, 512, 512 / rows);
    g.fillStyle = 'rgba(60,35,15,0.35)';
    g.fillRect(0, (r * 512) / rows, 512, 2);
    const off = (r * 173) % 512;
    g.fillRect(off, (r * 512) / rows, 2, 512 / rows);
    for (let i = 0; i < 14; i++) {
      g.fillStyle = `rgba(90,55,25,${0.05 + ((i * 7) % 5) * 0.015})`;
      g.fillRect(0, (r * 512) / rows + 4 + i * 4.3, 512, 1);
    }
  }
  return c;
}
