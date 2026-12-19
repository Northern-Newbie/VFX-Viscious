import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MATERIAL_PRESETS,
  STAGE_POOL_RADIUS,
  buildDriveSearchQuery,
  classifyDriveAsset,
  computeCharacterSlotX,
  computeDunkCyclePose,
  computeMeniscusLift,
  computeStageCameraScope,
  computeSyncedAudioTime,
  formatVideoTimestamp,
  generatePipelineCode,
  parseTimestampInput,
  selectSupportedMuxMimeType,
  stepVertexCoating,
} from './coatingMath';

test('submerged vertex rapidly accumulates persistent coating and wetness', () => {
  const res = stepVertexCoating({
    currentCoating: 0,
    currentWetness: 0,
    worldY: 0.2,
    normalY: 0,
    fluidLevel: 0.6,
    viscosity: 0.8,
    dripSpeed: 0.2,
    dryingRate: 0.2,
    dt: 0.1,
  });

  assert.ok(res.coating > 0.5, `expected heavy coating buildup, got ${res.coating}`);
  assert.ok(res.wetness >= 0.9, `expected near-full wetness, got ${res.wetness}`);
});

test('high viscosity retains coating longer than low viscosity above fluid surface', () => {
  const lowVisc = stepVertexCoating({
    currentCoating: 0.9,
    currentWetness: 0.9,
    worldY: 1.2,
    normalY: 0,
    fluidLevel: 0.5,
    viscosity: 0.15,
    dripSpeed: 0.8,
    dryingRate: 0.3,
    dt: 0.2,
  });

  const highVisc = stepVertexCoating({
    currentCoating: 0.9,
    currentWetness: 0.9,
    worldY: 1.2,
    normalY: 0,
    fluidLevel: 0.5,
    viscosity: 0.95,
    dripSpeed: 0.8,
    dryingRate: 0.3,
    dt: 0.2,
  });

  assert.ok(
    highVisc.coating > lowVisc.coating,
    `expected high viscosity (${highVisc.coating}) to retain more coating than low (${lowVisc.coating})`,
  );
  assert.ok(lowVisc.wetness < 0.9, 'expected wetness to start drying above surface');
});

test('meniscus collar peaks near subject boundary and decays radially', () => {
  const atEdge = computeMeniscusLift(0.35, 0.35, 0.2, 0.08, 0.7, 0);
  const farAway = computeMeniscusLift(2.5, 0.35, 0.2, 0.08, 0.7, 0);
  assert.ok(atEdge > 0.04, `expected positive meniscus lift near edge, got ${atEdge}`);
  assert.ok(Math.abs(farAway) < Math.abs(atEdge) * 0.25, 'expected radial damping far from body');
});

test('dunk cycle pose oscillates cleanly between raised and crouched positions', () => {
  const top = computeDunkCyclePose(0, 1);
  const bottom = computeDunkCyclePose(Math.PI / 0.72, 1);
  assert.ok(top.verticalOffset > bottom.verticalOffset, 'expected crouch to lower subject into mud');
  assert.ok(bottom.crouchFactor > 0.95, 'expected full crouch at half-cycle');
});

test('computeStageCameraScope scales zoom maxDistance, far plane, and unlocks bottom-to-top polar angles', () => {
  const small = computeStageCameraScope(1.6);
  const expanded = computeStageCameraScope(STAGE_POOL_RADIUS);
  assert.ok(expanded.maxDistance > small.maxDistance * 2.5);
  assert.ok(expanded.far >= 100);
  assert.ok(expanded.fogDensity < small.fogDensity);
  assert.ok(expanded.minPolarAngle > 0 && expanded.minPolarAngle < 0.2);
  assert.ok(
    expanded.maxPolarAngle > Math.PI * 0.75,
    `expected bottom-to-top maxPolarAngle > 135 deg, got ${expanded.maxPolarAngle}`,
  );
});

test('computeCharacterSlotX centers solo model and separates dual models symmetrically', () => {
  assert.equal(computeCharacterSlotX(1, false, 0.75), 0);
  assert.equal(computeCharacterSlotX(1, true, 0.75), -0.75);
  assert.equal(computeCharacterSlotX(2, true, 0.75), 0.75);
});

test('computeSyncedAudioTime applies offset and clamps safely to audio duration', () => {
  assert.equal(computeSyncedAudioTime(10, -12, 120), 0);
  assert.equal(computeSyncedAudioTime(10, 1.5, 120), 11.5);
  assert.ok(computeSyncedAudioTime(200, 0, 120) < 120);
});

test('selectSupportedMuxMimeType picks preferred supported mux container', () => {
  const webmOnly = selectSupportedMuxMimeType((m) => m.includes('vp9,opus'));
  assert.deepEqual(webmOnly, { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' });

  const mp4Pref = selectSupportedMuxMimeType((m) => m.includes('avc1'));
  assert.deepEqual(mp4Pref, {
    mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    extension: 'mp4',
  });
});

test('classifyDriveAsset categorizes folders, images, videos, PMX models, universal ZIP packs, VMD motions, audio songs, and shaders/docs', () => {
  assert.equal(classifyDriveAsset('Antigravity', 'application/vnd.google-apps.folder'), 'folder');
  assert.equal(classifyDriveAsset('glaze_ref.png', 'image/png'), 'image');
  assert.equal(classifyDriveAsset('GirlsDay_Expectation_Mud.mp4', 'video/mp4'), 'video');
  assert.equal(classifyDriveAsset('clip.webm', 'application/octet-stream'), 'video');
  assert.equal(classifyDriveAsset('avatar.pmx', 'application/octet-stream'), 'model3d');
  assert.equal(classifyDriveAsset('motion_and_song.zip', 'application/zip'), 'pack');
  assert.equal(classifyDriveAsset('dance_dunk.vmd', 'application/octet-stream'), 'motion');
  assert.equal(classifyDriveAsset('bgm_song.mp3', 'audio/mpeg'), 'audio');
  assert.equal(classifyDriveAsset('bgm_song.wav', 'application/octet-stream'), 'audio');
  assert.equal(classifyDriveAsset('mud_coat.fx', 'application/octet-stream'), 'shader');
  assert.equal(classifyDriveAsset('mud_nodes.py', 'text/x-python'), 'shader');
  assert.equal(classifyDriveAsset('technical_notes.md', 'text/markdown'), 'shader');
});

test('formatVideoTimestamp and parseTimestampInput handle m:ss and seconds accurately', () => {
  assert.equal(formatVideoTimestamp(27), '0:27');
  assert.equal(formatVideoTimestamp(85), '1:25');
  assert.equal(parseTimestampInput('0:27'), 27);
  assert.equal(parseTimestampInput('1:25'), 85);
  assert.equal(parseTimestampInput('42.5'), 42.5);
  assert.equal(parseTimestampInput('invalid'), null);
});

test('buildDriveSearchQuery includes video queries and .zip packs in model, motion, and audio queries', () => {
  const videoQuery = buildDriveSearchQuery('root', '', 'video');
  assert.match(videoQuery, /mimeType contains 'video\/'/);
  assert.match(videoQuery, /\.mp4/);

  const motionQuery = buildDriveSearchQuery('root', '', 'motion');
  assert.match(motionQuery, /'root' in parents/);
  assert.match(motionQuery, /\.vmd/);
  assert.match(motionQuery, /\.zip/);

  const audioQuery = buildDriveSearchQuery('root', '', 'audio');
  assert.match(audioQuery, /\.mp3/);
  assert.match(audioQuery, /audio\//);
  assert.match(audioQuery, /\.zip/);

  const searchQuery = buildDriveSearchQuery('root', "mud's glaze", 'all');
  assert.match(searchQuery, /mud\\'s glaze/);
  assert.doesNotMatch(searchQuery, /'root' in parents/);
});

test('generatePipelineCode produces valid parameterized output for all four pipelines', () => {
  const glaze = MATERIAL_PRESETS['chocolate-glaze'];
  const sludge = MATERIAL_PRESETS['tidal-sludge'];

  assert.match(generatePipelineCode('glsl', glaze), /Chocolate-Glaze Sheath/);
  assert.match(generatePipelineCode('unity-hlsl', sludge), /Tidal-Flat Sludge/);
  assert.match(generatePipelineCode('blender-bpy', glaze), /Principled BSDF/);
  assert.match(generatePipelineCode('mme-fx', sludge), /Ray-MMD/);
});
