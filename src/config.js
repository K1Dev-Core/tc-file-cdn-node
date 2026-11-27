import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultBaseUrl = process.env.NODE_ENV === 'production'
  ? 'https://manus.k1god.com'
  : `http://localhost:${Number.parseInt(process.env.PORT || '3002', 10) || 3002}`;
const integer = (value, fallback, min, max) => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};

export const config = Object.freeze({
  root,
  port: integer(process.env.PORT, 3002, 1, 65535),
  baseUrl: (process.env.BASE_URL || defaultBaseUrl).replace(/\/$/, ''),
  apiKey: process.env.API_KEY || '',
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
  maxFileSizeBytes: integer(process.env.MAX_FILE_SIZE_MB, 250, 1, 10_240) * 1024 * 1024,
  rateLimitWindowMs: integer(process.env.RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000),
  rateLimitMax: integer(process.env.RATE_LIMIT_MAX, 60, 1, 100_000),
  uploadDir: path.resolve(process.env.UPLOAD_DIR || path.join(root, 'public', 'uploads')),
  metadataDir: path.resolve(process.env.METADATA_DIR || path.join(root, 'data')),
  tempShareTtlMs: 60 * 60 * 1000,
  tempShareMaxFiles: integer(process.env.TEMP_SHARE_MAX_FILES, 10, 1, 50),
  tempShareMaxTotalBytes: integer(process.env.TEMP_SHARE_MAX_TOTAL_MB, 1024, 1, 10_240) * 1024 * 1024,
});
