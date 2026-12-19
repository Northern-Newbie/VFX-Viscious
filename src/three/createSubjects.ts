import * as THREE from 'three';

export interface SubjectRig {
  root: THREE.Group;
  coatMeshes: THREE.Mesh[];
  setFloorLevel: (floorY: number) => void;
  dispose: () => void;
}

/**
 * Ensures any BufferGeometry (procedural or loaded .glb/.gltf) has dynamic
 * per-vertex coating & wetness attributes for persistent submersion shading.
 */
export function prepareGeometryForCoating(geometry: THREE.BufferGeometry): void {
  const posAttr = geometry.getAttribute('position');
  if (!posAttr) return;
  const count = posAttr.count;

  if (!geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }

  const coatingArr = new Float32Array(count);
  const wetnessArr = new Float32Array(count);

  const coatAttr = new THREE.BufferAttribute(coatingArr, 1);
  coatAttr.setUsage(THREE.DynamicDrawUsage);
  const wetAttr = new THREE.BufferAttribute(wetnessArr, 1);
  wetAttr.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute('aCoating', coatAttr);
  geometry.setAttribute('aWetness', wetAttr);
}

/**
 * Seeds an initial natural dipped coating state so the viewport opens with
 * rich visible coating & glossy meniscus transition on first paint.
 */
export function seedInitialCoating(
  meshes: THREE.Mesh[],
  fluidLevel: number,
  coatReachAboveSurface = 0.42,
): void {
  const v = new THREE.Vector3();
  for (const mesh of meshes) {
    mesh.updateWorldMatrix(true, false);
    const pos = mesh.geometry.getAttribute('position');
    const coat = mesh.geometry.getAttribute('aCoating') as THREE.BufferAttribute | undefined;
    const wet = mesh.geometry.getAttribute('aWetness') as THREE.BufferAttribute | undefined;
    if (!pos || !coat || !wet) continue;

    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      // Organic wavy coating shoreline (drips and previous dunk height)
      const wave =
        Math.sin(v.x * 8.5 + v.z * 6.0) * 0.08 +
        Math.cos(v.x * 15.0 - v.z * 11.0) * 0.04;
      const effectiveLine = fluidLevel + coatReachAboveSurface + wave;
      if (v.y <= effectiveLine) {
        const depth = effectiveLine - v.y;
        const c = Math.max(0, Math.min(1, 0.35 + depth * 1.45));
        const w = Math.max(0, Math.min(1, 0.55 + depth * 1.1));
        coat.setX(i, c);
        wet.setX(i, w);
      } else {
        coat.setX(i, 0);
        wet.setX(i, 0);
      }
    }
    coat.needsUpdate = true;
    wet.needsUpdate = true;
  }
}

export function clearCoating(meshes: THREE.Mesh[]): void {
  for (const mesh of meshes) {
    const coat = mesh.geometry.getAttribute('aCoating') as THREE.BufferAttribute | undefined;
    const wet = mesh.geometry.getAttribute('aWetness') as THREE.BufferAttribute | undefined;
    if (!coat || !wet) continue;
    (coat.array as Float32Array).fill(0);
    (wet.array as Float32Array).fill(0);
    coat.needsUpdate = true;
    wet.needsUpdate = true;
  }
}

function createLatheLimb(
  profile: Array<[number, number]>,
  segments = 28,
): THREE.BufferGeometry {
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.computeVertexNormals();

  // Weld seam normals (theta=0 and theta=2*PI) so outward displacement never splits
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const rows = pts.length;
  const nA = new THREE.Vector3();
  const nB = new THREE.Vector3();
  for (let row = 0; row < rows; row++) {
    const idxStart = row;
    const idxEnd = segments * rows + row;
    if (idxEnd < norm.count) {
      nA.fromBufferAttribute(norm, idxStart);
      nB.fromBufferAttribute(norm, idxEnd);
      nA.add(nB).normalize();
      norm.setXYZ(idxStart, nA.x, nA.y, nA.z);
      norm.setXYZ(idxEnd, nA.x, nA.y, nA.z);
    }
  }
  norm.needsUpdate = true;

  prepareGeometryForCoating(geo);
  return geo;
}

function createJointSphere(radius: number, segs = 16): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(radius, segs, segs);
  prepareGeometryForCoating(geo);
  return geo;
}

/**
 * Composite multi-part articulated studio mannequin (11 sculpted lathe parts)
 * designed for smooth dance-crouch dunking into the mud pool.
 */
export function createArticulatedMannequin(
  coatMaterial: THREE.MeshPhysicalMaterial,
): SubjectRig {
  const root = new THREE.Group();
  root.name = 'SculptedMannequin';
  const geometries: THREE.BufferGeometry[] = [];
  const coatMeshes: THREE.Mesh[] = [];

  const registerMesh = (geo: THREE.BufferGeometry, name: string): THREE.Mesh => {
    geometries.push(geo);
    const mesh = new THREE.Mesh(geo, coatMaterial);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    coatMeshes.push(mesh);
    return mesh;
  };

  // Pelvis / hip anchor group (feet rest at exact y = 0.00 in root local space)
  const pelvisPivot = new THREE.Group();
  pelvisPivot.position.set(0, 0.99, 0);
  root.add(pelvisPivot);

  const pelvisGeo = createLatheLimb([
    [0.001, -0.14],
    [0.13, -0.11],
    [0.175, -0.02],
    [0.165, 0.08],
    [0.125, 0.14],
    [0.001, 0.15],
  ]);
  const pelvisMesh = registerMesh(pelvisGeo, 'Pelvis');
  pelvisMesh.scale.set(1.08, 1.0, 0.82);
  pelvisPivot.add(pelvisMesh);

  // Upper torso / ribcage pivot
  const torsoPivot = new THREE.Group();
  torsoPivot.position.set(0, 0.11, 0);
  pelvisPivot.add(torsoPivot);

  const torsoGeo = createLatheLimb([
    [0.001, 0.0],
    [0.122, 0.03],
    [0.118, 0.14],
    [0.155, 0.28],
    [0.175, 0.42],
    [0.145, 0.51],
    [0.068, 0.55],
    [0.001, 0.56],
  ]);
  const torsoMesh = registerMesh(torsoGeo, 'Torso');
  torsoMesh.scale.set(1.06, 1.0, 0.78);
  torsoPivot.add(torsoMesh);

  // Neck + sculpted stylized studio head
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.54, 0.01);
  torsoPivot.add(headPivot);

  const headGeo = createLatheLimb([
    [0.001, -0.02],
    [0.056, 0.0],
    [0.052, 0.08],
    [0.085, 0.13],
    [0.112, 0.21],
    [0.114, 0.29],
    [0.095, 0.36],
    [0.045, 0.395],
    [0.001, 0.405],
  ]);
  const headMesh = registerMesh(headGeo, 'Head');
  headMesh.scale.set(0.95, 1.0, 1.04);
  headPivot.add(headMesh);

  // Arms (left & right with shoulder + elbow articulation)
  const upperArmGeo = createLatheLimb([
    [0.001, 0.04],
    [0.062, 0.02],
    [0.058, -0.08],
    [0.05, -0.22],
    [0.045, -0.32],
    [0.001, -0.34],
  ], 18);
  const foreArmGeo = createLatheLimb([
    [0.001, 0.03],
    [0.046, 0.01],
    [0.042, -0.1],
    [0.034, -0.24],
    [0.038, -0.32],
    [0.022, -0.36],
    [0.001, -0.37],
  ], 18);

  const leftShoulder = new THREE.Group();
  leftShoulder.position.set(-0.2, 0.45, 0);
  torsoPivot.add(leftShoulder);
  leftShoulder.add(registerMesh(createJointSphere(0.068), 'LeftShoulderJoint'));
  leftShoulder.add(registerMesh(upperArmGeo.clone(), 'LeftUpperArm'));
  const leftElbow = new THREE.Group();
  leftElbow.position.set(0, -0.31, 0);
  leftShoulder.add(leftElbow);
  leftElbow.add(registerMesh(createJointSphere(0.048), 'LeftElbowJoint'));
  leftElbow.add(registerMesh(foreArmGeo.clone(), 'LeftForeArm'));

  const rightShoulder = new THREE.Group();
  rightShoulder.position.set(0.2, 0.45, 0);
  torsoPivot.add(rightShoulder);
  rightShoulder.add(registerMesh(createJointSphere(0.068), 'RightShoulderJoint'));
  rightShoulder.add(registerMesh(upperArmGeo.clone(), 'RightUpperArm'));
  const rightElbow = new THREE.Group();
  rightElbow.position.set(0, -0.31, 0);
  rightShoulder.add(rightElbow);
  rightElbow.add(registerMesh(createJointSphere(0.048), 'RightElbowJoint'));
  rightElbow.add(registerMesh(foreArmGeo.clone(), 'RightForeArm'));

  upperArmGeo.dispose();
  foreArmGeo.dispose();

  // Legs (left & right with hip + knee articulation)
  const thighGeo = createLatheLimb([
    [0.001, 0.06],
    [0.092, 0.02],
    [0.09, -0.12],
    [0.078, -0.28],
    [0.062, -0.44],
    [0.001, -0.46],
  ], 24);
  const calfGeo = createLatheLimb([
    [0.001, 0.04],
    [0.06, 0.01],
    [0.064, -0.14],
    [0.052, -0.3],
    [0.042, -0.44],
    [0.052, -0.49],
    [0.001, -0.5],
  ], 24);

  const leftHip = new THREE.Group();
  leftHip.position.set(-0.105, -0.05, 0);
  pelvisPivot.add(leftHip);
  leftHip.add(registerMesh(createJointSphere(0.088), 'LeftHipJoint'));
  leftHip.add(registerMesh(thighGeo.clone(), 'LeftThigh'));
  const leftKnee = new THREE.Group();
  leftKnee.position.set(0, -0.44, 0);
  leftHip.add(leftKnee);
  leftKnee.add(registerMesh(createJointSphere(0.063), 'LeftKneeJoint'));
  leftKnee.add(registerMesh(calfGeo.clone(), 'LeftCalf'));

  const rightHip = new THREE.Group();
  rightHip.position.set(0.105, -0.05, 0);
  pelvisPivot.add(rightHip);
  rightHip.add(registerMesh(createJointSphere(0.088), 'RightHipJoint'));
  rightHip.add(registerMesh(thighGeo.clone(), 'RightThigh'));
  const rightKnee = new THREE.Group();
  rightKnee.position.set(0, -0.44, 0);
  rightHip.add(rightKnee);
  rightKnee.add(registerMesh(createJointSphere(0.063), 'RightKneeJoint'));
  rightKnee.add(registerMesh(calfGeo.clone(), 'RightCalf'));

  thighGeo.dispose();
  calfGeo.dispose();

  // Relaxed natural standing posture (no forced dunking bounce)
  torsoPivot.rotation.set(0.02, 0, 0);
  headPivot.rotation.set(-0.02, 0, 0);
  leftShoulder.rotation.set(-0.06, 0, -0.18);
  leftElbow.rotation.set(-0.22, 0, 0);
  rightShoulder.rotation.set(-0.06, 0, 0.18);
  rightElbow.rotation.set(-0.22, 0, 0);
  leftHip.rotation.set(-0.02, 0, -0.04);
  leftKnee.rotation.set(0.04, 0, 0);
  rightHip.rotation.set(-0.02, 0, 0.04);
  rightKnee.rotation.set(0.04, 0, 0);

  const setFloorLevel = (floorY: number) => {
    root.position.y = floorY;
  };

  setFloorLevel(0.14);

  return {
    root,
    coatMeshes,
    setFloorLevel,
    dispose: () => {
      for (const g of geometries) g.dispose();
    },
  };
}

/**
 * Classic VFX look-dev calibration shaderball (5 composite parts:
 * carved outer crown, inner core sphere, chamfered equatorial ring, fluted ribs, base plinth).
 */
export function createShaderBall(
  coatMaterial: THREE.MeshPhysicalMaterial,
): SubjectRig {
  const root = new THREE.Group();
  root.name = 'ShaderCalibrationBall';
  const geometries: THREE.BufferGeometry[] = [];
  const coatMeshes: THREE.Mesh[] = [];

  const registerMesh = (geo: THREE.BufferGeometry, name: string): THREE.Mesh => {
    prepareGeometryForCoating(geo);
    geometries.push(geo);
    const mesh = new THREE.Mesh(geo, coatMaterial);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    coatMeshes.push(mesh);
    return mesh;
  };

  const assembly = new THREE.Group();
  // Plinth base bottom sits at exact y = 0.00 in root local space
  assembly.position.set(0, 0.78, 0);
  root.add(assembly);

  // Outer sculpted shell
  const outerShell = new THREE.SphereGeometry(0.56, 48, 36);
  assembly.add(registerMesh(outerShell, 'OuterSphere'));

  // Raised equatorial bevel ring (catches specular highlight & edge beading)
  const collar = new THREE.TorusGeometry(0.54, 0.075, 20, 48);
  collar.rotateX(Math.PI / 2);
  const collarMesh = registerMesh(collar, 'EquatorialCollar');
  collarMesh.position.y = 0.06;
  assembly.add(collarMesh);

  // Upper crown torus for curvature inspection
  const crown = new THREE.TorusGeometry(0.32, 0.065, 18, 40);
  crown.rotateX(Math.PI / 2);
  const crownMesh = registerMesh(crown, 'CrownRing');
  crownMesh.position.y = 0.44;
  assembly.add(crownMesh);

  // Sculpted lower base plinth
  const baseGeo = createLatheLimb([
    [0.001, -0.78],
    [0.48, -0.78],
    [0.48, -0.7],
    [0.36, -0.62],
    [0.32, -0.44],
    [0.44, -0.34],
    [0.001, -0.34],
  ], 36);
  assembly.add(registerMesh(baseGeo, 'ShaderBallBase'));

  // Offset sculptural drip boss on front-right for edge-sheath test
  const bossGeo = new THREE.SphereGeometry(0.21, 28, 22);
  const bossMesh = registerMesh(bossGeo, 'CurvatureBoss');
  bossMesh.position.set(0.38, 0.22, 0.34);
  assembly.add(bossMesh);

  const setFloorLevel = (floorY: number) => {
    root.position.y = floorY;
  };

  setFloorLevel(0.14);

  return {
    root,
    coatMeshes,
    setFloorLevel,
    dispose: () => {
      for (const g of geometries) g.dispose();
    },
  };
}
