import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { newId } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { createAuthenticateHook } from '../plugins/auth.ts';

const ALLOWED_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const SAFE_FILENAME_RE = /^[a-f0-9-]+\.(png|jpg|webp|gif)$/;

export function registerUploadRoutes(app: FastifyInstance, db: Db, uploadsDir = config.uploadsDir): void {
  const authenticate = createAuthenticateHook(db);
  mkdirSync(uploadsDir, { recursive: true });

  app.post(
    '/api/v1/uploads',
    { preHandler: authenticate, schema: { tags: ['Uploads'] } },
    async (request, reply) => {
      const file = await request.file();
      if (!file) {
        throw new AppError(400, 'FILE_REQUIRED', 'Image file is required');
      }

      const ext = ALLOWED_MIME[file.mimetype];
      if (!ext) {
        throw new AppError(400, 'INVALID_FILE_TYPE', 'Only PNG, JPEG, WEBP or GIF images are allowed');
      }

      const buffer = await file.toBuffer();
      if (buffer.length === 0) {
        throw new AppError(400, 'EMPTY_FILE', 'Uploaded file is empty');
      }
      if (buffer.length > config.maxUploadBytes) {
        throw new AppError(413, 'FILE_TOO_LARGE', `File exceeds max size of ${config.maxUploadBytes} bytes`);
      }

      const filename = `${newId()}${ext}`;
      writeFileSync(join(uploadsDir, filename), buffer);

      return reply.status(201).send({
        data: {
          filename,
          url: `/api/v1/uploads/${filename}`,
          mimeType: file.mimetype,
          sizeBytes: buffer.length,
        },
      });
    },
  );

  app.get('/api/v1/uploads/:filename', { schema: { tags: ['Uploads'] } }, async (request, reply) => {
    const { filename } = request.params as { filename: string };
    if (!SAFE_FILENAME_RE.test(filename)) {
      throw new AppError(400, 'INVALID_FILENAME', 'Invalid filename');
    }

    const fullPath = join(uploadsDir, filename);
    if (!existsSync(fullPath)) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'File not found');
    }

    const mime = EXT_TO_MIME[extname(filename)] ?? 'application/octet-stream';
    reply.header('Content-Type', mime);
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    return reply.send(createReadStream(fullPath));
  });
}
