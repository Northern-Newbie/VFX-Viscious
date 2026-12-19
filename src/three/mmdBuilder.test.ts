import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as THREE from 'three';
import {
  buildVmdAnimationClip,
  computePmxNormalizedScale,
  convertPmxIkLimitation,
  evaluatePmxFrame,
  normalizeAssetPath,
  resolveTextureUrl,
  scaleQuaternionByRatio,
  sortPmxGrantRules,
  unpackAssetZip,
  type BuiltPmxRuntime,
} from './mmdBuilder';

/** Builds a minimal valid binary VMD buffer for testing camera vs body dance ranking. */
function buildSyntheticVmdBuffer(opts: {
  motions?: Array<{ boneName: string; frameNum: number }>;
  cameras?: Array<{ frameNum: number }>;
}): ArrayBuffer {
  const motions = opts.motions ?? [];
  const cameras = opts.cameras ?? [];
  const headerSize = 30 + 20;
  const totalSize =
    headerSize +
    4 +
    motions.length * 111 +
    4 + // morphCount = 0
    4 +
    cameras.length * 61;
  const buf = new ArrayBuffer(totalSize);
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  const enc = new TextEncoder();

  // Magic: "Vocaloid Motion Data 0002"
  u8.set(enc.encode('Vocaloid Motion Data 0002'), 0);
  u8.set(enc.encode('TestModel'), 30);

  let offset = headerSize;
  dv.setUint32(offset, motions.length, true);
  offset += 4;
  for (const m of motions) {
    u8.set(enc.encode(m.boneName).slice(0, 14), offset);
    offset += 15;
    dv.setUint32(offset, m.frameNum, true);
    offset += 4;
    // position (3 floats) = 0, rotation (4 floats) = (0,0,0,1)
    dv.setFloat32(offset + 24, 1.0, true);
    offset += 28 + 64;
  }

  // 0 morph frames
  dv.setUint32(offset, 0, true);
  offset += 4;

  // camera frames
  dv.setUint32(offset, cameras.length, true);
  offset += 4;
  for (const c of cameras) {
    dv.setUint32(offset, c.frameNum, true);
    offset += 61;
  }
  return buf;
}

test('normalizeAssetPath converts Windows backslashes and case consistently', () => {
  assert.equal(normalizeAssetPath('.\\Tex\\Hair_Main.PNG'), 'tex/hair_main.png');
  assert.equal(normalizeAssetPath('/textures/Skin.tga'), 'textures/skin.tga');
});

test('resolveTextureUrl matches exact path, nested path, and basename fallback', () => {
  const map = new Map<string, string>([
    ['model/tex/body.png', 'blob:body'],
    ['model/hair.tga', 'blob:hair'],
  ]);
  assert.equal(resolveTextureUrl('tex\\Body.PNG', map), 'blob:body');
  assert.equal(resolveTextureUrl('HAIR.tga', map), 'blob:hair');
  assert.equal(resolveTextureUrl('missing.png', map), null);
});

test('computePmxNormalizedScale normalizes standard MMD 20-unit height to 1.72m', () => {
  const scale = computePmxNormalizedScale(20, 1.72);
  assert.ok(Math.abs(scale - 0.086) < 1e-6);
  assert.equal(computePmxNormalizedScale(0, 1.72), 0.085);
});

test('convertPmxIkLimitation converts left-handed PMX knee limits to right-handed +X hinge', () => {
  // Standard MMD PMX knee limit in left-handed space: [-PI, 0, 0] to [-0.0087, 0, 0]
  const res = convertPmxIkLimitation([-Math.PI, 0, 0], [-0.0087, 0, 0]);
  assert.ok(Math.abs(res.rotationMin.x - 0.0087) < 1e-5);
  assert.ok(Math.abs(res.rotationMax.x - Math.PI) < 1e-5);
  assert.equal(res.rotationMin.y, 0);
  assert.equal(res.rotationMax.y, 0);
  assert.ok(res.limitation, 'expected single-axis knee hinge limitation');
  assert.deepEqual(
    [res.limitation!.x, res.limitation!.y, res.limitation!.z],
    [1, 0, 0],
  );
});

test('scaleQuaternionByRatio handles negative shoulder-cancel ratios accurately', () => {
  const q = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    Math.PI / 3,
  );
  const cancel = scaleQuaternionByRatio(q, -1.0, new THREE.Quaternion());
  const combined = q.clone().multiply(cancel);
  assert.ok(Math.abs(combined.x) < 1e-5);
  assert.ok(Math.abs(combined.y) < 1e-5);
  assert.ok(Math.abs(combined.z) < 1e-5);
  assert.ok(Math.abs(Math.abs(combined.w) - 1) < 1e-5);
});

test('buildVmdAnimationClip creates tracks at 30fps and enforces quaternion shortest-path continuity', () => {
  const rootBone = new THREE.Bone();
  rootBone.name = 'センター';
  const armBone = new THREE.Bone();
  armBone.name = '左腕';
  const duplicateHelper = new THREE.Bone();
  duplicateHelper.name = '左腕';
  const restPositions = [
    new THREE.Vector3(0, 10, 0),
    new THREE.Vector3(2, 14, 0),
    new THREE.Vector3(2, 14, 0),
  ];
  const morphMap = new Map<string, number>([['まばたき', 0]]);

  const clip = buildVmdAnimationClip(
    {
      motions: [
        {
          boneName: 'センター',
          frameNum: 0,
          position: [0, 0, 0],
          rotation: [0, 0, 0, 1],
        },
        {
          boneName: 'センター',
          frameNum: 30,
          position: [0, -5, 0],
          rotation: [0, 0, 0, 1],
        },
        {
          boneName: '左腕',
          frameNum: 0,
          position: [0, 0, 0],
          rotation: [0, 0, 0.38268, 0.92388],
        },
        // Antipodal negated quaternion on next frame (same orientation, opposite sign)
        {
          boneName: '左腕',
          frameNum: 15,
          position: [0, 0, 0],
          rotation: [0, 0, -0.38268, -0.92388],
        },
      ],
      morphs: [
        { morphName: 'まばたき', frameNum: 0, weight: 0 },
        { morphName: 'まばたき', frameNum: 15, weight: 1 },
      ],
    },
    [rootBone, armBone, duplicateHelper],
    restPositions,
    morphMap,
    'DanceTest',
  );

  assert.equal(clip.name, 'DanceTest');
  assert.ok(Math.abs(clip.duration - 1.0) < 1e-5, `expected 1.0s duration, got ${clip.duration}`);
  // Expect 4 tracks: bone[0].position, bone[0].quaternion, bone[1].quaternion (first match), morph[0]
  assert.equal(clip.tracks.length, 4);
  const posTrack = clip.tracks.find((t) => t.name === '.bones[0].position');
  assert.ok(posTrack, 'expected root position track');
  assert.equal(posTrack!.values[4], 5);

  const armQuatTrack = clip.tracks.find((t) => t.name === '.bones[1].quaternion');
  assert.ok(armQuatTrack, 'expected duplicate bone name to bind to first bone index 1');
  const q0 = new THREE.Quaternion(
    armQuatTrack!.values[0],
    armQuatTrack!.values[1],
    armQuatTrack!.values[2],
    armQuatTrack!.values[3],
  );
  const q1 = new THREE.Quaternion(
    armQuatTrack!.values[4],
    armQuatTrack!.values[5],
    armQuatTrack!.values[6],
    armQuatTrack!.values[7],
  );
  assert.ok(
    q0.dot(q1) > 0.999,
    `expected antipodal quaternion sign flip to be canonicalized, dot=${q0.dot(q1)}`,
  );
});

test('evaluatePmxFrame does not compound Grant rotations across repeated frames', () => {
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshBasicMaterial();
  const root = new THREE.Bone();
  root.name = '左肩';
  root.position.set(1, 12, 0);

  const cancel = new THREE.Bone();
  cancel.name = '左肩C';
  cancel.position.set(0.5, 0, 0);
  root.add(cancel);

  const twist = new THREE.Bone();
  twist.name = '左腕捩';
  twist.position.set(1, 0, 0);
  cancel.add(twist);

  const bones = [root, cancel, twist];
  const restPositions = bones.map((b) => b.position.clone());
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.add(root);
  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);

  // Verify bind-pose inverses were computed from real bone world positions (not Identity)
  assert.ok(
    Math.abs(skeleton.boneInverses[0].elements[13] - -12) < 1e-4,
    'expected boneInverses[0] to invert rest position y=12',
  );

  const mixer = new THREE.AnimationMixer(mesh);
  const targetQ = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    0.6,
  );
  const clip = buildVmdAnimationClip(
    {
      motions: [
        {
          boneName: '左肩',
          frameNum: 0,
          position: [0, 0, 0],
          rotation: [targetQ.x, targetQ.y, targetQ.z, targetQ.w],
        },
      ],
      morphs: [],
    },
    bones,
    restPositions,
    new Map(),
  );
  const action = mixer.clipAction(clip);
  action.play();

  const grants = sortPmxGrantRules([
    // Intentionally out of dependency order: twist depends on cancel, cancel depends on root
    {
      index: 2,
      parentIndex: 1,
      ratio: 0.5,
      affectRotation: true,
      affectPosition: false,
      isLocal: false,
      transformationClass: 0,
    },
    {
      index: 1,
      parentIndex: 0,
      ratio: -1.0,
      affectRotation: true,
      affectPosition: false,
      isLocal: false,
      transformationClass: 0,
    },
  ]);
  assert.equal(grants[0].index, 1, 'expected parent grant (cancel) sorted before dependent twist');

  const runtime: BuiltPmxRuntime = {
    root: new THREE.Group(),
    skinnedMesh: mesh,
    materials: [],
    textures: [],
    restPositions,
    savedBonePositions: restPositions.map((p) => p.clone()),
    savedBoneQuats: bones.map(() => new THREE.Quaternion()),
    preGrantQuats: bones.map(() => new THREE.Quaternion()),
    preGrantPositions: bones.map(() => new THREE.Vector3()),
    ikSolver: null,
    grants,
    morphNameToIndex: new Map(),
    mixer,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      skeleton.dispose();
    },
  };

  evaluatePmxFrame(runtime, 0, false, 1);
  const frame1CancelQ = cancel.quaternion.clone();
  const frame1TwistQ = twist.quaternion.clone();

  // Run 60 additional frames — bone quaternions must stay identical (zero compounding/spasm!)
  for (let i = 0; i < 60; i++) {
    evaluatePmxFrame(runtime, 1 / 60, false, 1);
  }
  assert.ok(
    Math.abs(cancel.quaternion.dot(frame1CancelQ)) > 0.999999,
    'expected cancel bone rotation not to drift across 60 frames',
  );
  assert.ok(
    Math.abs(twist.quaternion.dot(frame1TwistQ)) > 0.999999,
    'expected twist bone rotation not to drift across 60 frames',
  );
  // Shoulder + cancel(-1.0) should cancel cleanly to identity
  const cancelled = root.quaternion.clone().multiply(cancel.quaternion);
  assert.ok(Math.abs(Math.abs(cancelled.w) - 1) < 1e-4);

  runtime.dispose();
});

test('unpackAssetZip prioritizes body dance VMD ahead of camera-only VMD inside multi-VMD packs', async () => {
  const zip = new JSZip();
  const camVmd = buildSyntheticVmdBuffer({
    motions: [],
    cameras: [{ frameNum: 0 }, { frameNum: 30 }],
  });
  const danceVmd = buildSyntheticVmdBuffer({
    motions: [
      { boneName: 'center', frameNum: 0 },
      { boneName: 'center', frameNum: 30 },
    ],
    cameras: [],
  });
  zip.file('BAAM/01_BAAM_camera.vmd', new Uint8Array(camVmd));
  zip.file('BAAM/02_BAAM_dance.vmd', new Uint8Array(danceVmd));
  zip.file('BAAM/BAAM_song.mp3', new Uint8Array([9, 8, 7, 6, 5]));
  const buf = await zip.generateAsync({ type: 'arraybuffer' });

  const unpacked = await unpackAssetZip(buf);
  assert.equal(unpacked.motions.length, 1);
  assert.equal(unpacked.motions[0].name, '02_BAAM_dance.vmd');
  assert.equal(unpacked.motions[0].boneFrameCount, 2);
  assert.equal(unpacked.audio.length, 1);
});

test('unpackAssetZip unpacks a motion + song only ZIP without requiring a PMX model', async () => {
  const zip = new JSZip();
  zip.file('DancePack/motion_main.vmd', new Uint8Array([1, 2, 3, 4]));
  zip.file('DancePack/music_track.mp3', new Uint8Array([9, 8, 7, 6, 5]));
  zip.file('__MACOSX/DancePack/._motion_main.vmd', new Uint8Array([0]));
  const buf = await zip.generateAsync({ type: 'arraybuffer' });

  const unpacked = await unpackAssetZip(buf);
  assert.equal(unpacked.models.length, 0);
  assert.equal(unpacked.motions.length, 1);
  assert.equal(unpacked.motions[0].name, 'motion_main.vmd');
  assert.equal(unpacked.audio.length, 1);
  assert.equal(unpacked.audio[0].name, 'music_track.mp3');
  assert.equal(unpacked.audio[0].mimeType, 'audio/mpeg');
  assert.equal(unpacked.summary, '1 motion, 1 song');
});

test('unpackAssetZip unpacks character PMX + relative textures + motion + audio together', async () => {
  const zip = new JSZip();
  zip.file('AvatarPack/hero.pmx', new Uint8Array([0x50, 0x4d, 0x58, 0x20]));
  zip.file('AvatarPack/tex/skin.png', new Uint8Array([137, 80, 78, 71]));
  zip.file('AvatarPack/dance.vmd', new Uint8Array([1, 2, 3]));
  zip.file('AvatarPack/bgm.wav', new Uint8Array([82, 73, 70, 70]));
  const buf = await zip.generateAsync({ type: 'arraybuffer' });

  const unpacked = await unpackAssetZip(buf);
  assert.equal(unpacked.models.length, 1);
  assert.equal(unpacked.models[0].name, 'hero.pmx');
  assert.equal(unpacked.models[0].format, 'pmx');
  const texPaths = unpacked.models[0].textures.map((t) => t.path);
  assert.ok(texPaths.includes('avatarpack/tex/skin.png'));
  assert.ok(texPaths.includes('tex/skin.png'));
  assert.equal(unpacked.motions.length, 1);
  assert.equal(unpacked.audio.length, 1);
  assert.equal(unpacked.audio[0].mimeType, 'audio/wav');
});

test('unpackAssetZip throws when archive has zero supported models, motions, or audio', async () => {
  const zip = new JSZip();
  zip.file('readme.txt', 'hello world');
  const buf = await zip.generateAsync({ type: 'arraybuffer' });

  await assert.rejects(() => unpackAssetZip(buf), /No supported models/);
});
