import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  resolveSafeWorkspacePath,
  sanitizeWorkspaceRelativePath,
} from './workspacePath';

test('sanitizeWorkspaceRelativePath accepts nested folders and unicode MMD names', () => {
  assert.equal(
    sanitizeWorkspaceRelativePath('Antigravity/scripts/mud_sim.py'),
    'Antigravity/scripts/mud_sim.py',
  );
  assert.equal(
    sanitizeWorkspaceRelativePath('Antigravity\\models\\ミク.pmx'),
    'Antigravity/models/ミク.pmx',
  );
});

test('sanitizeWorkspaceRelativePath rejects traversal, null bytes, and drive-letter paths', () => {
  assert.throws(() => sanitizeWorkspaceRelativePath('../secret.txt'));
  assert.throws(() => sanitizeWorkspaceRelativePath('Antigravity/../../etc/passwd'));
  assert.throws(() => sanitizeWorkspaceRelativePath('folder/file\0.png'));
  assert.throws(() => sanitizeWorkspaceRelativePath('C:/Windows/System32/cmd.exe'));
  assert.throws(() => sanitizeWorkspaceRelativePath('   '));
});

test('resolveSafeWorkspacePath strictly confines resolved paths within baseDir', () => {
  const baseDir = '/tmp/viscousfx-workspace-imports';
  const resolved = resolveSafeWorkspacePath(
    baseDir,
    'Antigravity/docs/mud_notes.md',
  );
  assert.equal(resolved.relativePath, 'Antigravity/docs/mud_notes.md');
  assert.equal(
    resolved.absolutePath,
    path.resolve(baseDir, 'Antigravity', 'docs', 'mud_notes.md'),
  );
  assert.equal(
    resolved.absolutePath.startsWith(path.resolve(baseDir) + path.sep),
    true,
  );
});
