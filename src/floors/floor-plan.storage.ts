import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createReadStream, existsSync, mkdirSync } from 'fs';
import { unlink, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { randomUUID } from 'crypto';

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
};

const MAX_BYTES = 10 * 1024 * 1024;

/**
 * Stores floor-plan images on the server's disk (UPLOAD_DIR, default ./uploads).
 * Files are never served statically: they are streamed through an authenticated,
 * tenant-checked endpoint. Swap this class for an S3-compatible implementation
 * later without touching the controller.
 */
@Injectable()
export class FloorPlanStorage {
  private readonly root = resolve(
    process.env.UPLOAD_DIR ?? join(process.cwd(), 'uploads'),
    'floor-plans',
  );

  constructor() {
    if (!existsSync(this.root)) mkdirSync(this.root, { recursive: true });
  }

  async save(floorId: string, dataUrl: string) {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dataUrl);
    if (!match) throw new BadRequestException('Invalid image data.');
    const mime = match[1].toLowerCase();
    const extension = EXTENSIONS[mime];
    if (!extension) throw new BadRequestException('Unsupported image type.');

    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length) throw new BadRequestException('The image is empty.');
    if (buffer.length > MAX_BYTES)
      throw new BadRequestException(
        'Floor plan images must be 10 MB or smaller.',
      );

    const fileName = `${floorId}-${randomUUID()}.${extension}`;
    await writeFile(join(this.root, fileName), buffer);
    return { fileName, mime };
  }

  open(fileName: string) {
    const safe = fileName.replace(/[^a-zA-Z0-9._-]/g, '');
    const path = join(this.root, safe);
    if (!safe || !existsSync(path))
      throw new NotFoundException('Floor plan image not found.');
    return createReadStream(path);
  }

  async remove(fileName?: string | null) {
    if (!fileName) return;
    const safe = fileName.replace(/[^a-zA-Z0-9._-]/g, '');
    await unlink(join(this.root, safe)).catch(() => undefined);
  }
}
