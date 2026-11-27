import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import express from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { HttpError } from '../errors.js';
import { deleteFile, getFileInfo, initializeStorage, openFile, saveFile } from '../storage.js';

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sharePath = (token) => path.join(config.metadataDir, `${token}.share.json`);
const upload = multer({
  storage: multer.diskStorage({
    destination: async (_req, _file, callback) => {
      const directory = path.join(os.tmpdir(), 'tc-file-cdn');
      try { await mkdir(directory, { recursive: true }); callback(null, directory); }
      catch (error) { callback(error); }
    },
    filename: (_req, _file, callback) => callback(null, randomUUID()),
  }),
  limits: { fileSize: config.maxFileSizeBytes, files: config.tempShareMaxFiles, fields: 2, parts: config.tempShareMaxFiles + 2 },
});

async function readShare(token) {
  if (!idPattern.test(token)) throw new HttpError(404, 'SHARE_NOT_FOUND', 'ลิงก์ฝากไฟล์นี้ไม่ถูกต้องหรือหมดอายุแล้ว');
  let share;
  try { share = JSON.parse(await readFile(sharePath(token), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) throw new HttpError(404, 'SHARE_NOT_FOUND', 'ลิงก์ฝากไฟล์นี้ไม่ถูกต้องหรือหมดอายุแล้ว');
    throw error;
  }
  if (Date.now() >= Date.parse(share.expiresAt)) {
    await removeShare(share);
    throw new HttpError(410, 'SHARE_EXPIRED', 'ลิงก์ฝากไฟล์หมดอายุแล้ว');
  }
  return share;
}

async function removeShare(share) {
  await Promise.allSettled(share.files.map((file) => deleteFile(file.id)));
  await rm(sharePath(share.token), { force: true });
}

export async function cleanupExpiredTempShares() {
  await initializeStorage();
  const names = await readdir(config.metadataDir);
  const now = Date.now();
  await Promise.all(names.filter((name) => name.endsWith('.share.json')).map(async (name) => {
    const file = path.join(config.metadataDir, name);
    try {
      const share = JSON.parse(await readFile(file, 'utf8'));
      if (!Number.isFinite(Date.parse(share.expiresAt)) || Date.parse(share.expiresAt) <= now) await removeShare(share);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      console.error('[temp shares] invalid metadata', { file, error });
    }
  }));
}

router.post('/', upload.array('files', config.tempShareMaxFiles), asyncRoute(async (req, res) => {
  const files = req.files ?? [];
  if (!files.length) throw new HttpError(400, 'FILES_REQUIRED', 'เลือกไฟล์อย่างน้อย 1 ไฟล์');
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > config.tempShareMaxTotalBytes) {
    await Promise.all(files.map((file) => rm(file.path, { force: true })));
    throw new HttpError(413, 'SHARE_TOO_LARGE', `ไฟล์รวมกันต้องไม่เกิน ${Math.floor(config.tempShareMaxTotalBytes / 1024 / 1024)} MB`);
  }

  await initializeStorage();
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + config.tempShareTtlMs).toISOString();
  const storedFiles = [];
  try {
    for (const file of files) {
      const id = randomUUID();
      const metadata = await saveFile({ id, tempPath: file.path, originalName: file.originalname, mimeType: file.mimetype, size: file.size });
      storedFiles.push({ id, filename: metadata.filename, mimeType: metadata.mimeType, size: metadata.size });
    }
    const share = { token, createdAt: new Date().toISOString(), expiresAt, files: storedFiles };
    await writeFile(sharePath(token), JSON.stringify(share), { flag: 'wx' });
    res.status(201).json({ data: { ...share, totalBytes } });
  } catch (error) {
    await Promise.allSettled(storedFiles.map((file) => deleteFile(file.id)));
    throw error;
  } finally {
    await Promise.all(files.map((file) => rm(file.path, { force: true })));
  }
}));

router.get('/:token', asyncRoute(async (req, res) => {
  const share = await readShare(req.params.token);
  const files = await Promise.all(share.files.map(async (file) => {
    const info = await getFileInfo(file.id);
    return { ...file, size: info.size, downloadUrl: `${config.baseUrl}/v1/temp-shares/${share.token}/files/${file.id}/download` };
  }));
  res.set('Cache-Control', 'no-store').json({ data: { token: share.token, createdAt: share.createdAt, expiresAt: share.expiresAt, files, totalBytes: files.reduce((sum, file) => sum + file.size, 0) } });
}));

router.get('/:token/files/:fileId/download', asyncRoute(async (req, res, next) => {
  const share = await readShare(req.params.token);
  if (!idPattern.test(req.params.fileId) || !share.files.some((file) => file.id === req.params.fileId)) throw new HttpError(404, 'FILE_NOT_FOUND', 'ไม่พบไฟล์ในลิงก์นี้');
  const info = await getFileInfo(req.params.fileId);
  const safeName = info.filename.replace(/[\r\n"\\]/g, '_').replace(/[^\x20-\x7E]/g, '_').slice(0, 120) || 'download';
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(info.size),
    'Content-Disposition': `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(info.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  if (info.size === 0) return res.end();
  try { await pipeline(openFile(info.id), res); }
  catch (error) { if (!res.headersSent) next(error); else res.destroy(error); }
}));

export { router as tempSharesRouter };
