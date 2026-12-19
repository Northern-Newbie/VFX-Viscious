import * as THREE from 'three';

export interface ProceduralTextureBundle {
  siltGrainMap: THREE.CanvasTexture;
  dripFlowMap: THREE.CanvasTexture;
  stoneBasinColor: THREE.CanvasTexture;
  stoneBasinBump: THREE.CanvasTexture;
  contactShadowMap: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function createSiltGrainTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const rand = seededRand(4419);

  // Layered value-like grain for mineral tidal-flat silt + subtle organic clumping
  const coarseSize = 32;
  const coarse = new Float32Array(coarseSize * coarseSize);
  for (let i = 0; i < coarse.length; i++) coarse[i] = rand();

  const sampleCoarse = (u: number, v: number) => {
    const x = ((u % 1) + 1) % 1 * coarseSize;
    const y = ((v % 1) + 1) % 1 * coarseSize;
    const x0 = Math.floor(x) % coarseSize;
    const y0 = Math.floor(y) % coarseSize;
    const x1 = (x0 + 1) % coarseSize;
    const y1 = (y0 + 1) % coarseSize;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = coarse[y0 * coarseSize + x0];
    const b = coarse[y0 * coarseSize + x1];
    const c = coarse[y1 * coarseSize + x0];
    const d = coarse[y1 * coarseSize + x1];
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const macro = sampleCoarse(u, v) * 0.55 + sampleCoarse(u * 2.0, v * 2.0) * 0.28;
      const fine = rand() * 0.17;
      const val = Math.floor(Math.max(0, Math.min(1, macro + fine)) * 255);
      const idx = (y * size + x) * 4;
      img.data[idx] = val;
      img.data[idx + 1] = val;
      img.data[idx + 2] = val;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createDripFlowTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#404040';
  ctx.fillRect(0, 0, size, size);

  const rand = seededRand(9907);
  // Soft vertical viscous streaks and trailing droplets
  for (let i = 0; i < 64; i++) {
    const x = rand() * size;
    const width = 3 + rand() * 11;
    const height = 45 + rand() * 150;
    const y = rand() * size;
    const alpha = 0.18 + rand() * 0.35;

    const drawStreak = (offsetY: number) => {
      const grad = ctx.createLinearGradient(x, y + offsetY, x, y + offsetY + height);
      grad.addColorStop(0, `rgba(255,255,255,0)`);
      grad.addColorStop(0.25, `rgba(225,225,225,${alpha})`);
      grad.addColorStop(0.82, `rgba(255,255,255,${Math.min(1, alpha * 1.45)})`);
      grad.addColorStop(1, `rgba(180,180,180,0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(x - width * 0.5, y + offsetY, width, height, width * 0.5);
      ctx.fill();
    };

    drawStreak(0);
    drawStreak(-size);
    drawStreak(size);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createStoneBasinTextures(maxAnisotropy: number): {
  color: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  cCtx.fillStyle = '#33363b';
  cCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  const rand = seededRand(2029);
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 4 + rand() * 22;
    const shade = Math.floor(42 + rand() * 28);
    cCtx.fillStyle = `rgba(${shade}, ${shade + 2}, ${shade + 5}, 0.22)`;
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();

    const bShade = Math.floor(90 + rand() * 80);
    bCtx.fillStyle = `rgba(${bShade}, ${bShade}, ${bShade}, 0.25)`;
    bCtx.beginPath();
    bCtx.arc(x, y, r * 0.8, 0, Math.PI * 2);
    bCtx.fill();
  }

  const color = new THREE.CanvasTexture(colorCanvas);
  color.colorSpace = THREE.SRGBColorSpace;
  color.wrapS = THREE.RepeatWrapping;
  color.wrapT = THREE.RepeatWrapping;
  color.repeat.set(3, 3);
  color.anisotropy = maxAnisotropy;

  const bump = new THREE.CanvasTexture(bumpCanvas);
  bump.wrapS = THREE.RepeatWrapping;
  bump.wrapT = THREE.RepeatWrapping;
  bump.repeat.set(3, 3);
  bump.anisotropy = maxAnisotropy;

  return { color, bump };
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.08,
    size / 2,
    size / 2,
    size * 0.48,
  );
  grad.addColorStop(0, 'rgba(0,0,0,0.65)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.28)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export function createProceduralTextureBundle(
  renderer: THREE.WebGLRenderer,
): ProceduralTextureBundle {
  const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const siltGrainMap = createSiltGrainTexture(maxAnisotropy);
  const dripFlowMap = createDripFlowTexture(maxAnisotropy);
  const stone = createStoneBasinTextures(maxAnisotropy);
  const contactShadowMap = createContactShadowTexture();

  return {
    siltGrainMap,
    dripFlowMap,
    stoneBasinColor: stone.color,
    stoneBasinBump: stone.bump,
    contactShadowMap,
    dispose: () => {
      siltGrainMap.dispose();
      dripFlowMap.dispose();
      stone.color.dispose();
      stone.bump.dispose();
      contactShadowMap.dispose();
    },
  };
}
