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

    // The bytes must really be the declared image type (no renamed files).
    const head = buffer.subarray(0, 16);
    const isPng = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    const isWebp = head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP';
    const ok = extension === 'png' ? isPng : extension === 'jpg' ? isJpeg : extension === 'webp' ? isWebp : true;
    if (!ok) throw new BadRequestException('The file content does not match its image type.');

    let bytes = buffer;
    if (extension === 'svg') {
      // SVG can carry scripts: keep only the drawing.
      const text = buffer.toString('utf8');
      if (!/<svg[\s>]/i.test(text)) throw new BadRequestException('Invalid SVG file.');
      const clean = text
        .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
        .replace(/<script[^>]*\/>/gi, '')
        .replace(/<foreignObject[\s\S]*?<\/foreignObject\s*>/gi, '')
        .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/(href|xlink:href)\s*=\s*("\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '$1="#"')
        .replace(/<!ENTITY[\s\S]*?>/gi, '');
      bytes = Buffer.from(clean, 'utf8');
    }

    const fileName = `${floorId}-${randomUUID()}.${extension}`;
    await writeFile(join(this.root, fileName), bytes);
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
