import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyStoredAssetKind,
  computeStoredRecordSize,
  detectRenderFrameSequences,
  formatStorageBytes,
  isInspectableTextAsset,
  makeStoredAssetId,
  planRenderSequenceTrim,
  summarizeLibraryUsage,
} from './assetLibrary';
import type { StoredAssetMeta } from '../types/shader';

test('summarizeLibraryUsage aggregates models, motions, audio, media, and arbitrary files accurately', () => {
  const metas: StoredAssetMeta[] = [
    {
      id: 'm1',
      name: 'hero.pmx',
      kind: 'model',
      format: 'pmx',
      sizeBytes: 2_500_000,
      source: 'drive',
      createdAt: 1,
    },
    {
      id: 'v1',
      name: 'dance.vmd',
      kind: 'motion',
      format: 'vmd',
      sizeBytes: 350_000,
      source: 'drive',
      createdAt: 2,
    },
    {
      id: 'a1',
      name: 'song.mp3',
      kind: 'audio',
      format: 'audio',
      sizeBytes: 4_150_000,
      source: 'local',
      createdAt: 3,
    },
    {
      id: 'vid1',
      name: 'expectation_mud.mp4',
      kind: 'video',
      format: 'mp4',
      sizeBytes: 12_000_000,
      relativePath: 'Antigravity/expectation_mud.mp4',
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: 4,
    },
    {
      id: 'img1',
      name: 'frame_027.png',
      kind: 'image',
      format: 'png',
      sizeBytes: 500_000,
      relativePath: 'Antigravity/renders/frame_027.png',
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: 5,
    },
    {
      id: 'f1',
      name: 'mud_bath_scene.blend',
      kind: 'file',
      format: 'blend',
      sizeBytes: 18_000_000,
      relativePath: 'Antigravity/mud_bath_scene.blend',
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: 6,
    },
    {
      id: 'f2',
      name: 'setup_nodes.py',
      kind: 'file',
      format: 'py',
      sizeBytes: 12_000,
      relativePath: 'Antigravity/scripts/setup_nodes.py',
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: 7,
    },
  ];

  const summary = summarizeLibraryUsage(metas);
  assert.equal(summary.modelCount, 1);
  assert.equal(summary.motionCount, 1);
  assert.equal(summary.audioCount, 1);
  assert.equal(summary.mediaCount, 2);
  assert.equal(summary.fileCount, 2);
  assert.equal(summary.totalBytes, 37_512_000);
});

test('classifyStoredAssetKind accepts every file type losslessly without dropping anything', () => {
  assert.deepEqual(classifyStoredAssetKind('character.pmx'), {
    kind: 'model',
    format: 'pmx',
  });
  assert.deepEqual(classifyStoredAssetKind('dance.vmd'), {
    kind: 'motion',
    format: 'vmd',
  });
  assert.deepEqual(classifyStoredAssetKind('track.mp3'), {
    kind: 'audio',
    format: 'audio',
  });
  assert.deepEqual(classifyStoredAssetKind('mud_reference.mp4'), {
    kind: 'video',
    format: 'mp4',
  });
  assert.deepEqual(classifyStoredAssetKind('swatch.png'), {
    kind: 'image',
    format: 'png',
  });
  assert.deepEqual(classifyStoredAssetKind('scene.blend'), {
    kind: 'file',
    format: 'blend',
  });
  assert.deepEqual(classifyStoredAssetKind('build_geo_nodes.py'), {
    kind: 'file',
    format: 'py',
  });
  assert.deepEqual(classifyStoredAssetKind('TECHNICAL_NOTES.md'), {
    kind: 'file',
    format: 'md',
  });
  assert.deepEqual(classifyStoredAssetKind('raw_data.custombin'), {
    kind: 'file',
    format: 'custombin',
  });
});

test('isInspectableTextAsset identifies markdown, python, and shader docs while excluding binary blend files', () => {
  assert.equal(isInspectableTextAsset('README.md'), true);
  assert.equal(isInspectableTextAsset('mud_sim.py'), true);
  assert.equal(isInspectableTextAsset('shader.glsl'), true);
  assert.equal(isInspectableTextAsset('mud_scene.blend'), false);
  assert.equal(isInspectableTextAsset('archive.zip'), false);
});

test('makeStoredAssetId is deterministic for Drive imports to avoid duplicate storage', () => {
  const id1 = makeStoredAssetId('motion', 'Dance Motion.vmd', 'drive-abc-123');
  const id2 = makeStoredAssetId('motion', 'Dance Motion.vmd', 'drive-abc-123');
  assert.equal(id1, id2);
  assert.match(id1, /^drive_drive-abc-123_motion_/);
});

test('computeStoredRecordSize sums model buffer plus all texture blobs', () => {
  const buf = new ArrayBuffer(1000);
  const textures = [
    { path: 'tex/a.png', blob: new Blob([new Uint8Array(400)]) },
    { path: 'tex/b.png', blob: new Blob([new Uint8Array(600)]) },
  ];
  assert.equal(computeStoredRecordSize(buf, textures), 2000);
});

test('formatStorageBytes formats bytes, KB, and MB cleanly', () => {
  assert.equal(formatStorageBytes(512), '512 B');
  assert.equal(formatStorageBytes(2048), '2.0 KB');
  assert.equal(formatStorageBytes(5 * 1024 * 1024), '5.0 MB');
});

test('detectRenderFrameSequences groups a 2000-frame PNG render and planRenderSequenceTrim keeps evenly spaced keyframes', () => {
  const frames: StoredAssetMeta[] = [];
  for (let i = 1; i <= 2000; i++) {
    const padded = String(i).padStart(4, '0');
    frames.push({
      id: `frame_${padded}`,
      name: `frame_${padded}.png`,
      kind: 'image',
      format: 'png',
      sizeBytes: 100_000,
      relativePath: `Antigravity/render/frame_${padded}.png`,
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: i,
    });
  }
  // Add non-sequence docs & video alongside the frames
  frames.push(
    {
      id: 'doc_1',
      name: 'technical_notes.md',
      kind: 'file',
      format: 'md',
      sizeBytes: 4_096,
      relativePath: 'Antigravity/technical_notes.md',
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: 9999,
    },
    {
      id: 'vid_1',
      name: 'GirlsDay_Expectation.mp4',
      kind: 'video',
      format: 'mp4',
      sizeBytes: 25_000_000,
      relativePath: 'Antigravity/GirlsDay_Expectation.mp4',
      folderName: 'Antigravity',
      source: 'drive',
      createdAt: 10000,
    },
  );

  const sequences = detectRenderFrameSequences(frames, 20);
  assert.equal(sequences.length, 1);
  assert.equal(sequences[0].count, 2000);
  assert.equal(sequences[0].label, 'Antigravity/render/frame_####.png');

  const plan = planRenderSequenceTrim(sequences[0], 12);
  assert.equal(plan.keepIds.length, 12);
  assert.equal(plan.deleteIds.length, 1988);
  assert.equal(plan.keepIds[0], 'frame_0001');
  assert.equal(plan.keepIds[plan.keepIds.length - 1], 'frame_2000');
  assert.equal(plan.freedBytes, 1988 * 100_000);
});
