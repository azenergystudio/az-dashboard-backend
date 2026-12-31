import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { SaveCustomThemeDto } from './custom-themes.dto';

const HEX = /^#[0-9a-f]{6}$/;
const KEY = /^[a-z][a-z0-9-]{0,39}$/;

/** Keeps only well-formed "token: #rrggbb" pairs (lower-case), at most 150. */
function cleanTokens(tokens: Record<string, string>, label: string) {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(tokens ?? {})) {
    const value = String(raw ?? '').trim().toLowerCase();
    if (!KEY.test(key)) throw new BadRequestException(`${label}: "${key}" is not a valid colour name.`);
    if (!HEX.test(value)) throw new BadRequestException(`${label}: ${key} must be a colour like #1a2b3c.`);
    out[key] = value;
  }
  if (!Object.keys(out).length) throw new BadRequestException(`${label} has no colours.`);
  if (Object.keys(out).length > 150) throw new BadRequestException(`${label} has too many colours.`);
  return out;
}

@Injectable()
export class CustomThemesService {
  constructor(private readonly prisma: PrismaService) {}

  list() {
    return this.prisma.customTheme.findMany({ orderBy: { name: 'asc' } });
  }

  async get(id: string) {
    const theme = await this.prisma.customTheme.findUnique({ where: { id } });
    if (!theme) throw new NotFoundException('Theme not found.');
    return theme;
  }

  async create(dto: SaveCustomThemeDto, userId?: string) {
    const name = dto.name.trim();
    if (await this.prisma.customTheme.findUnique({ where: { name } }))
      throw new ConflictException(`A theme called "${name}" already exists.`);
    return this.prisma.customTheme.create({
      data: {
        name,
        description: dto.description?.trim() || null,
        light: cleanTokens(dto.light, 'Light mode'),
        dark: cleanTokens(dto.dark, 'Dark mode'),
        createdById: userId ?? null,
      },
    });
  }

  async update(id: string, dto: SaveCustomThemeDto) {
    await this.get(id);
    const name = dto.name.trim();
    const clash = await this.prisma.customTheme.findUnique({ where: { name } });
    if (clash && clash.id !== id) throw new ConflictException(`A theme called "${name}" already exists.`);
    return this.prisma.customTheme.update({
      where: { id },
      data: {
        name,
        description: dto.description?.trim() || null,
        light: cleanTokens(dto.light, 'Light mode'),
        dark: cleanTokens(dto.dark, 'Dark mode'),
      },
    });
  }

  /** Deletes a theme; organizations using it go back to the AZ Energy theme. */
  async remove(id: string) {
    await this.get(id);
    const value = `custom:${id}`;
    // Organizations on this theme go back to AZ Energy colours (a chart palette they chose is kept).
    const users = await this.prisma.organization.findMany({ where: { OR: [{ theme: value }, { theme: { startsWith: `${value};` } }] }, select: { id: true, theme: true } });
    for (const o of users) {
      const charts = (o.theme ?? '').split(';').find((p) => p.startsWith('charts='));
      await this.prisma.organization.update({ where: { id: o.id }, data: { theme: charts ?? null } });
    }
    const orgs = { count: users.length };
    await this.prisma.customTheme.delete({ where: { id } });
    return { deleted: true, organizationsReset: orgs.count };
  }

  /** Which organizations use each theme (for the theme list). */
  async usage() {
    const rows = await this.prisma.organization.findMany({
      where: { theme: { startsWith: 'custom:' } },
      select: { name: true, theme: true },
    });
    const map: Record<string, string[]> = {};
    for (const row of rows) (map[row.theme!.split(';')[0].slice(7)] ??= []).push(row.name);
    return map;
  }
}
