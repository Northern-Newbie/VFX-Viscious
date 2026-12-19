import path from 'node:path';

/**
 * Validates and normalizes an untrusted relative file path into safe POSIX segments
 * strictly confined within a target root directory. Throws on any traversal attempt.
 */
export function sanitizeWorkspaceRelativePath(rawInput: string): string {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('File path is required.');
  }
  if (rawInput.includes('\0')) {
    throw new Error('Invalid null byte in file path.');
  }

  const normalizedSlashes = rawInput.replace(/\\/g, '/').trim();
  if (/^[a-zA-Z]:/.test(normalizedSlashes)) {
    throw new Error('Drive-letter paths are not allowed.');
  }

  const rawSegments = normalizedSlashes.split('/').filter((seg) => seg.length > 0);
  if (rawSegments.length === 0) {
    throw new Error('File path cannot be empty.');
  }

  const cleanSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg === '.' || seg === '..') {
      throw new Error('Path traversal segments are not allowed.');
    }
    // Strip ASCII control characters while preserving unicode filenames (Japanese MMD names, etc.)
    const cleaned = seg.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!cleaned || cleaned === '.' || cleaned === '..') {
      throw new Error('Invalid path segment.');
    }
    cleanSegments.push(cleaned);
  }

  return cleanSegments.join('/');
}

/**
 * Resolves a sanitized relative path inside `baseDir` and verifies strict trailing-separator
 * confinement so writes can never escape `baseDir`.
 */
export function resolveSafeWorkspacePath(
  baseDir: string,
  rawRelativePath: string,
): { relativePath: string; absolutePath: string } {
  const safeRelative = sanitizeWorkspaceRelativePath(rawRelativePath);
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...safeRelative.split('/'));

  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Resolved path escapes workspace import directory.');
  }

  return {
    relativePath: safeRelative,
    absolutePath: resolvedTarget,
  };
}
