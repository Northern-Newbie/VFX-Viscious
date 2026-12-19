import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { resolveSafeWorkspacePath } from './src/utils/workspacePath.ts';

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = process.cwd();
const WORKSPACE_IMPORT_DIR = path.resolve(ROOT_DIR, 'workspace_imports');
const MAX_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB per HTTP chunk (well under Cloud Run's 32 MB limit)
const MAX_SINGLE_FILE_BYTES = 500 * 1024 * 1024; // 500 MB per file
const MAX_TOTAL_SYNC_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB total workspace cap

interface FirebaseConfigFile {
  apiKey?: string;
  projectId?: string;
}

function loadFirebaseApiKey(): string {
  const cfgPath = path.resolve(ROOT_DIR, 'firebase-applet-config.json');
  if (!existsSync(cfgPath)) return '';
  try {
    const parsed = JSON.parse(
      readFileSync(cfgPath, 'utf8'),
    ) as FirebaseConfigFile;
    return parsed.apiKey ?? '';
  } catch {
    return '';
  }
}

const FIREBASE_API_KEY = loadFirebaseApiKey();

// Short-lived in-memory cache of verified Firebase ID tokens (60s TTL)
const verifiedTokenCache = new Map<
  string,
  { uid: string; email: string; expiresAt: number }
>();

async function verifyFirebaseBearerToken(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      error: 'Sign in with Google before syncing files to the workspace.',
    });
    return;
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken || !FIREBASE_API_KEY) {
    res.status(401).json({ error: 'Invalid authentication token.' });
    return;
  }

  const cached = verifiedTokenCache.get(idToken);
  if (cached && cached.expiresAt > Date.now()) {
    next();
    return;
  }

  try {
    const verifyRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      },
    );
    if (!verifyRes.ok) {
      res.status(401).json({
        error: 'Session expired. Please sign in with Google again.',
      });
      return;
    }

    const data = (await verifyRes.json()) as {
      users?: Array<{ localId?: string; email?: string }>;
    };
    const user = data.users?.[0];
    if (!user?.localId) {
      res.status(401).json({ error: 'Unrecognized Google account.' });
      return;
    }

    verifiedTokenCache.set(idToken, {
      uid: user.localId,
      email: user.email ?? '',
      expiresAt: Date.now() + 60_000,
    });
    if (verifiedTokenCache.size > 64) {
      const now = Date.now();
      for (const [key, val] of verifiedTokenCache.entries()) {
        if (val.expiresAt <= now) verifiedTokenCache.delete(key);
      }
    }

    next();
  } catch {
    res.status(502).json({
      error: 'Unable to verify authentication session right now.',
    });
  }
}

async function listWorkspaceImportFiles(): Promise<{
  files: Array<{ relativePath: string; sizeBytes: number }>;
  totalBytes: number;
}> {
  if (!existsSync(WORKSPACE_IMPORT_DIR)) {
    return { files: [], totalBytes: 0 };
  }

  const files: Array<{ relativePath: string; sizeBytes: number }> = [];
  let totalBytes = 0;

  async function walk(dir: string, prefix: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(fullPath, relPath);
      } else if (entry.isFile() && !entry.name.endsWith('.viscouspart')) {
        const stat = await fs.stat(fullPath);
        files.push({ relativePath: relPath, sizeBytes: stat.size });
        totalBytes += stat.size;
      }
    }
  }

  await walk(WORKSPACE_IMPORT_DIR, '');
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return { files, totalBytes };
}

function parseHeaderInt(
  value: string | string[] | undefined,
  fallback: number,
): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : NaN;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  const syncRouter = express.Router();
  syncRouter.use((req, res, next) => {
    void verifyFirebaseBearerToken(req, res, next);
  });

  syncRouter.get('/list', async (_req, res) => {
    try {
      const listing = await listWorkspaceImportFiles();
      res.json(listing);
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to list workspace files.',
      });
    }
  });

  syncRouter.post(
    '/upload',
    express.raw({ type: '*/*', limit: `${MAX_CHUNK_BYTES}b` }),
    async (req, res) => {
      try {
        const rawHeader = req.headers['x-file-path'];
        const encodedPath = Array.isArray(rawHeader)
          ? rawHeader[0]
          : rawHeader;
        if (!encodedPath) {
          res.status(400).json({ error: 'Missing x-file-path header.' });
          return;
        }

        let decodedPath: string;
        try {
          decodedPath = decodeURIComponent(encodedPath);
        } catch {
          res.status(400).json({ error: 'Malformed x-file-path encoding.' });
          return;
        }

        const chunkIndex = parseHeaderInt(req.headers['x-chunk-index'], 0);
        const chunkTotal = parseHeaderInt(req.headers['x-chunk-total'], 1);
        if (
          !Number.isInteger(chunkIndex) ||
          !Number.isInteger(chunkTotal) ||
          chunkTotal < 1 ||
          chunkTotal > 256 ||
          chunkIndex < 0 ||
          chunkIndex >= chunkTotal
        ) {
          res.status(400).json({ error: 'Invalid chunk indices.' });
          return;
        }

        const { relativePath, absolutePath } = resolveSafeWorkspacePath(
          WORKSPACE_IMPORT_DIR,
          decodedPath,
        );

        const bodyBuffer = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.alloc(0);

        if (bodyBuffer.byteLength > MAX_CHUNK_BYTES) {
          res.status(413).json({
            error: `Upload chunk exceeds ${Math.round(MAX_CHUNK_BYTES / (1024 * 1024))} MB limit.`,
          });
          return;
        }

        await fs.mkdir(path.dirname(absolutePath), { recursive: true });

        if (chunkTotal === 1) {
          const currentUsage = await listWorkspaceImportFiles();
          let existingSize = 0;
          if (existsSync(absolutePath)) {
            existingSize = (await fs.stat(absolutePath)).size;
          }
          if (
            currentUsage.totalBytes - existingSize + bodyBuffer.byteLength >
            MAX_TOTAL_SYNC_BYTES
          ) {
            res.status(413).json({
              error: 'Workspace sync storage cap (2 GB) reached.',
            });
            return;
          }
          await fs.writeFile(absolutePath, bodyBuffer);
          res.json({
            ok: true,
            completed: true,
            relativePath,
            sizeBytes: bodyBuffer.byteLength,
          });
          return;
        }

        const partResolved = resolveSafeWorkspacePath(
          WORKSPACE_IMPORT_DIR,
          `${relativePath}.viscouspart`,
        );

        if (chunkIndex === 0) {
          await fs.writeFile(partResolved.absolutePath, bodyBuffer);
        } else {
          if (!existsSync(partResolved.absolutePath)) {
            res.status(400).json({
              error: 'Missing initial upload chunk; please retry file sync.',
            });
            return;
          }
          const partStat = await fs.stat(partResolved.absolutePath);
          if (partStat.size + bodyBuffer.byteLength > MAX_SINGLE_FILE_BYTES) {
            await fs.rm(partResolved.absolutePath, { force: true });
            res.status(413).json({
              error: `File exceeds ${Math.round(MAX_SINGLE_FILE_BYTES / (1024 * 1024))} MB limit.`,
            });
            return;
          }
          await fs.appendFile(partResolved.absolutePath, bodyBuffer);
        }

        if (chunkIndex === chunkTotal - 1) {
          const finalStat = await fs.stat(partResolved.absolutePath);
          const currentUsage = await listWorkspaceImportFiles();
          let existingSize = 0;
          if (existsSync(absolutePath)) {
            existingSize = (await fs.stat(absolutePath)).size;
          }
          if (
            currentUsage.totalBytes - existingSize + finalStat.size >
            MAX_TOTAL_SYNC_BYTES
          ) {
            await fs.rm(partResolved.absolutePath, { force: true });
            res.status(413).json({
              error: 'Workspace sync storage cap (2 GB) reached.',
            });
            return;
          }
          await fs.rename(partResolved.absolutePath, absolutePath);
          res.json({
            ok: true,
            completed: true,
            relativePath,
            sizeBytes: finalStat.size,
          });
          return;
        }

        res.json({
          ok: true,
          completed: false,
          relativePath,
          chunkIndex,
          chunkTotal,
        });
      } catch (err) {
        const status =
          err instanceof Error &&
          /traversal|invalid|escape|drive-letter|required|empty/i.test(
            err.message,
          )
            ? 400
            : 500;
        res.status(status).json({
          error:
            err instanceof Error ? err.message : 'Unable to save synced file.',
        });
      }
    },
  );

  syncRouter.delete('/clear', async (_req, res) => {
    try {
      await fs.rm(WORKSPACE_IMPORT_DIR, { recursive: true, force: true });
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({
        error:
          err instanceof Error
            ? err.message
            : 'Unable to clear synced workspace files.',
      });
    }
  });

  app.use('/api/workspace-sync', syncRouter);

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ViscousFX server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
