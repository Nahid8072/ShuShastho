// 3D alpana behind the hero phone. Source for public/landing/scene.js; rebuild after editing:
//   npm i --no-save three@0.180.0 esbuild@0.28.2
//   npx esbuild landing/scene.mjs --bundle --minify --format=esm --outfile=public/landing/scene.js
import {
  AmbientLight, CircleGeometry, Color, DirectionalLight, ExtrudeGeometry, Group, InstancedMesh, Mesh,
  MeshStandardMaterial, Object3D, PerspectiveCamera, Scene, Shape, SphereGeometry, TorusGeometry, WebGLRenderer,
} from 'three';

/** Same proportions as the flat SVG drawn in landing.html, so the swap to 3D is not noticeable. */
const PETAL_RINGS = [
  { count: 8, inner: 2.34, length: 0.9, width: 0.56 },
  { count: 16, inner: 3.38, length: 0.55, width: 0.34 },
];
const DOT_RINGS = [
  { count: 8, radius: 3.02, size: 0.09, offset: 0.5 },
  { count: 32, radius: 4.16, size: 0.055, offset: 0 },
  { count: 48, radius: 4.48, size: 0.04, offset: 0.5 },
];

function petalGeometry(length, width) {
  const s = new Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(width, length * 0.35, width * 0.75, length * 0.8, 0, length);
  s.bezierCurveTo(-width * 0.75, length * 0.8, -width, length * 0.35, 0, 0);
  return new ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.04, bevelSegments: 3, curveSegments: 14 });
}

export function mount(canvas) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  const scene = new Scene();
  const camera = new PerspectiveCamera(32, 1, 0.1, 50);
  camera.position.z = 17.4;
  scene.add(new AmbientLight(0xffffff, 1.5));
  const key = new DirectionalLight(0xffffff, 2.4);
  key.position.set(-5, 6, 7);
  scene.add(key);

  const alpana = new Group();
  scene.add(alpana);
  const paste = new MeshStandardMaterial({ color: new Color('#DDF1E7'), roughness: 0.75 });
  const leaf = new MeshStandardMaterial({ color: new Color('#2E9A74'), roughness: 0.7 });
  const sun = new Mesh(new CircleGeometry(2.1, 96), new MeshStandardMaterial({ color: new Color('#E63946'), roughness: 0.9 }));
  alpana.add(sun);
  for (const [radius, tube] of [[2.24, 0.035], [3.3, 0.028], [4, 0.022]]) {
    alpana.add(new Mesh(new TorusGeometry(radius, tube, 10, 160), paste));
  }

  const dummy = new Object3D();
  const waves = [];
  PETAL_RINGS.forEach((ring, r) => {
    const mesh = new InstancedMesh(petalGeometry(ring.length, ring.width), r ? leaf : paste, ring.count);
    alpana.add(mesh);
    waves.push((time) => {
      for (let i = 0; i < ring.count; i += 1) {
        const a = (i / ring.count) * Math.PI * 2;
        const lift = Math.sin(time * 0.9 - r * 0.9 + a * 2);
        dummy.position.set(Math.sin(a) * ring.inner, Math.cos(a) * ring.inner, 0.12 + lift * 0.12);
        dummy.rotation.set(0, 0, -a);
        dummy.rotateX(0.16 + lift * 0.2);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    });
  });
  DOT_RINGS.forEach((ring, r) => {
    const mesh = new InstancedMesh(new SphereGeometry(ring.size, 14, 10), paste, ring.count);
    alpana.add(mesh);
    waves.push((time) => {
      for (let i = 0; i < ring.count; i += 1) {
        const a = ((i + ring.offset) / ring.count) * Math.PI * 2;
        dummy.position.set(Math.sin(a) * ring.radius, Math.cos(a) * ring.radius, 0.1 + Math.sin(time * 0.9 - 1.5 - r * 0.7 + a * 2) * 0.16);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    });
  });

  const target = { x: 0, y: 0 };
  addEventListener('pointermove', (e) => {
    target.x = (e.clientX / innerWidth - 0.5) * 0.5;
    target.y = (e.clientY / innerHeight - 0.5) * 0.35;
  }, { passive: true });

  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }).observe(canvas);

  // Only draws while the hero is on screen and the tab is visible.
  let frame = 0;
  let last = 0;
  let time = 0;
  const draw = (now) => {
    frame = requestAnimationFrame(draw);
    time += Math.min((now - last) / 1000, 0.05);
    last = now;
    alpana.rotation.z = -time * 0.05;
    alpana.rotation.y += (target.x - alpana.rotation.y) * 0.05;
    alpana.rotation.x += (target.y - 0.12 - alpana.rotation.x) * 0.05;
    waves.forEach((wave) => wave(time));
    renderer.render(scene, camera);
  };
  new IntersectionObserver(([entry]) => {
    cancelAnimationFrame(frame);
    if (entry.isIntersecting) frame = requestAnimationFrame(draw);
  }).observe(canvas);
}
