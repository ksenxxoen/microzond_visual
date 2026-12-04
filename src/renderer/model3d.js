// 3D-модель тела вращения по профилю (z, r).
import * as THREE from '../../node_modules/three/build/three.module.js';

const STEPS = 96;
const SMOOTH_COS = Math.cos((30 * Math.PI) / 180);
// Исходный вид и время плавного поворота к нему
const HOME = { az: 0.6, el: 0.3, zoom: 0.85 };
const TURN_MS = 320;
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

export class ModelView {
  constructor(host, clear = 0x161a1f) {
    this.host = host;
    this.section = true;
    this.profile = null;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(clear);
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(30, 1, 1, 5000);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x303038, 1.4));
    this.light = new THREE.DirectionalLight(0xffffff, 2.2);
    this.scene.add(this.light);
    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.skin = new THREE.MeshStandardMaterial({
      color: 0xaab4bf, metalness: 0.25, roughness: 0.45, side: THREE.DoubleSide,
    });
    this.cut = new THREE.MeshStandardMaterial({
      color: 0x338ced, metalness: 0, roughness: 0.8, side: THREE.DoubleSide,
    });

    this.radius = 100;
    this.frame = 0;
    this.tween = null;
    Object.assign(this, HOME);
    this.bindMouse();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  setProfile(profile, length) {
    this.profile = profile;
    this.length = length;
    let maxR = 0;
    for (const p of profile) maxR = Math.max(maxR, p[1]);
    this.radius = Math.hypot(length / 2, maxR);
    this.rebuild();
    // Новая деталь плавно доворачивается к исходному виду
    this.az = HOME.az - 0.5;
    this.el = HOME.el;
    this.zoom = HOME.zoom * 1.12;
    this.resetView();
  }

  // Цвета под схему оформления: фон, металл, срез
  setTheme(clear, skin, cut) {
    this.renderer.setClearColor(clear);
    this.skin.color.set(skin);
    this.cut.color.set(cut);
    this.render();
  }

  setSection(on) {
    this.section = on;
    this.rebuild();
    this.render();
  }

  resetView() {
    if (calm.matches) {
      Object.assign(this, HOME);
      this.tween = null;
    } else {
      this.tween = { from: { az: this.az, el: this.el, zoom: this.zoom }, t0: performance.now() };
    }
    this.render();
  }

  rebuild() {
    for (const m of [...this.group.children]) {
      m.geometry.dispose();
      this.group.remove(m);
    }
    if (!this.profile) return;
    // Ось детали вдоль X, центр модели в начале координат
    const pts = this.profile.map(([z, r]) => [z + this.length / 2, r]);
    const start = this.section ? Math.PI / 2 : 0;
    const sweep = this.section ? 1.5 * Math.PI : 2 * Math.PI;
    this.group.add(new THREE.Mesh(latheGeometry(pts, start, sweep), this.skin));

    if (this.section) {
      const shape = new THREE.Shape(pts.map(([x, y]) => new THREE.Vector2(x, y)));
      for (const angle of [0, Math.PI / 2]) {
        const cap = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.cut);
        cap.rotation.x = angle;
        this.group.add(cap);
      }
    }
  }

  resize() {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Сразу, иначе при изменении размера холст мигает
    this.draw();
  }

  // Кадр рисуется не чаще одного раза за обновление экрана
  render() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  draw() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.tween) {
      const k = Math.min(1, (performance.now() - this.tween.t0) / TURN_MS);
      const e = 1 - Math.pow(1 - k, 3);
      for (const key in HOME) this[key] = this.tween.from[key] + (HOME[key] - this.tween.from[key]) * e;
      if (k < 1) this.render();
      else this.tween = null;
    }
    const fov = (this.camera.fov * Math.PI) / 180;
    const fit = Math.min(1, this.camera.aspect);
    const dist = (this.radius / Math.sin(fov / 2) / fit) * 1.05 * this.zoom;
    this.camera.position.set(
      dist * Math.cos(this.el) * Math.sin(this.az),
      dist * Math.sin(this.el),
      dist * Math.cos(this.el) * Math.cos(this.az),
    );
    this.camera.lookAt(0, 0, 0);
    // Свет идет от камеры, чуть сверху и сбоку
    this.light.position.copy(this.camera.position).add(new THREE.Vector3(0, dist * 0.5, dist * 0.2));
    this.renderer.render(this.scene, this.camera);
  }

  bindMouse() {
    const c = this.renderer.domElement;
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      this.tween = null;
      drag = { x: e.clientX, y: e.clientY };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.az -= (e.clientX - drag.x) * 0.008;
      this.el = Math.max(-1.5, Math.min(1.5, this.el + (e.clientY - drag.y) * 0.008));
      drag = { x: e.clientX, y: e.clientY };
      this.render();
    });
    c.addEventListener('pointerup', () => (drag = null));
    c.addEventListener('pointercancel', () => (drag = null));
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.tween = null;
      this.zoom = Math.max(0.2, Math.min(3, this.zoom * (e.deltaY > 0 ? 1.1 : 0.9)));
      this.render();
    }, { passive: false });
  }
}

// Поверхность вращения замкнутого профиля вокруг оси X
function latheGeometry(pts, start, sweep) {
  const n = pts.length;
  const normals = [];
  for (let k = 0; k < n; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % n];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    normals.push([(b[1] - a[1]) / len, -(b[0] - a[0]) / len]);
  }
  // Нормаль в вершине: общая для плавного стыка, своя для острого ребра
  const blend = (k, other) => {
    const p = normals[k];
    const q = normals[(other + n) % n];
    if (p[0] * q[0] + p[1] * q[1] < SMOOTH_COS) return p;
    const len = Math.hypot(p[0] + q[0], p[1] + q[1]) || 1;
    return [(p[0] + q[0]) / len, (p[1] + q[1]) / len];
  };

  const pos = [];
  const nor = [];
  const index = [];
  for (let k = 0; k < n; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % n];
    if (a[1] < 1e-6 && b[1] < 1e-6) continue;
    const na = blend(k, k - 1);
    const nb = blend(k, k + 1);
    const base = pos.length / 3;
    for (let j = 0; j <= STEPS; j++) {
      const t = start + (sweep * j) / STEPS;
      const c = Math.cos(t);
      const s = Math.sin(t);
      pos.push(a[0], a[1] * c, a[1] * s, b[0], b[1] * c, b[1] * s);
      nor.push(na[0], na[1] * c, na[1] * s, nb[0], nb[1] * c, nb[1] * s);
    }
    for (let j = 0; j < STEPS; j++) {
      const i = base + j * 2;
      index.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(index);
  return g;
}

// Картинка модели для списка партий. Один скрытый вид на все картинки.
let thumbView = null;
const thumbs = new Map();

// colors: [фон, металл, срез] текущей схемы
export function thumbnail(key, profile, length, colors) {
  if (thumbs.has(key)) return thumbs.get(key);
  let url = null;
  try {
    if (!thumbView) {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;left:-5000px;top:0;width:360px;height:204px';
      document.body.appendChild(box);
      thumbView = new ModelView(box);
    }
    thumbView.setTheme(...colors);
    thumbView.setProfile(profile, length);
    thumbView.tween = null;
    Object.assign(thumbView, HOME);
    thumbView.draw();
    url = thumbView.renderer.domElement.toDataURL('image/png');
  } catch {
    url = null;
  }
  if (thumbs.size > 400) thumbs.clear();
  thumbs.set(key, url);
  return url;
}

export const hasThumb = (key) => thumbs.has(key);
