import { Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

import { PrismaService } from '../prisma/prisma.service';

/** Keys whose values are never stored. */
const SECRET_KEY =
  /pass(word)?|token|secret|api[-_]?key|authorization|cookie|refresh/i;
const MAX_STRING = 2000;
const MAX_ARRAY = 20;
const MAX_JSON = 40_000;

/** Removes secrets and shortens big payloads (e.g. a predicted-data upload). */
export function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string')
    return value.length > MAX_STRING
      ? `${value.slice(0, MAX_STRING)}… (${value.length} characters)`
      : value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (depth > 6) return '…';
  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ARRAY)
      .map((item) => sanitize(item, depth + 1));
    if (value.length > MAX_ARRAY)
      items.push(
        `… ${value.length - MAX_ARRAY} more (${value.length} items in total)`,
      );
    return items;
  }
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY.test(key) ? '***' : sanitize(inner, depth + 1);
  }
  return out;
}

function capped(value: unknown) {
  if (value === undefined) return undefined;
  const clean = sanitize(value);
  const text = JSON.stringify(clean);
  if (text && text.length > MAX_JSON)
    return { truncated: true, preview: text.slice(0, MAX_JSON) };
  return clean as any;
}

/**
 * Activity log: one row per change made through the API (POST / PUT / PATCH /
 * DELETE) and per failed request of any kind (including rejected logins and
 * "not permitted"), with who did it, when, what was sent and what came back.
 * Successful reads (GET) and successful gateway uploads are not stored — they
 * would flood the table without helping to trace mistakes.
 * Writing is fire-and-forget: a logging problem never breaks the request.
 */
export function activityLogMiddleware(prisma: PrismaService) {
  const logger = new Logger('ActivityLog');

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS' || req.method === 'HEAD') return next();
    const started = Date.now();
    let responseBody: unknown;
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      responseBody = body;
      return json(body);
    };

    res.on('finish', () => {
      const status = res.statusCode;
      const success = status < 400;
      const path = (req.originalUrl ?? req.url).split('?')[0];
      if (success && req.method === 'GET') return;
      if (success && (path.startsWith('/ingest/') || path === '/auth/refresh'))
        return;
      if (path.startsWith('/support/activity')) return;

      const user = (req as any).user as
        | {
            id: string;
            email: string;
            name?: string;
            roleId: string;
            roleName: string;
            organizationId: string | null;
            selectedOrganizationId?: string | null;
          }
        | undefined;
      const body = (req as any).body;
      const segments = path.split('/').filter(Boolean);
      const resource = segments[0] ?? null;
      const params = (req as any).params ?? {};
      const targetId =
        params.id ??
        params.userId ??
        params.roleId ??
        (responseBody as any)?.id ??
        null;
      const route = (req as any).route?.path as string | undefined;

      prisma.auditLog
        .create({
          data: {
            userId: user?.id ?? null,
            roleId: user?.roleId ?? null,
            organizationId:
              user?.organizationId ??
              user?.selectedOrganizationId ??
              (typeof body?.organizationId === 'string'
                ? body.organizationId
                : null),
            requestId: (req.headers['x-request-id'] as string) ?? null,
            method: req.method,
            endpoint: path,
            action: route ? `${req.method} ${route}` : `${req.method} ${path}`,
            requestBody: capped(
              body && Object.keys(body).length ? body : undefined,
            ),
            queryParams: capped(
              Object.keys(req.query ?? {}).length ? req.query : undefined,
            ),
            pathParams: capped(Object.keys(params).length ? params : undefined),
            responseBody: capped(responseBody),
            statusCode: status,
            ipAddress:
              ((req.headers['x-forwarded-for'] as string) ?? req.ip ?? '')
                .split(',')[0]
                .trim() || null,
            userAgent:
              (req.headers['user-agent'] as string)?.slice(0, 300) ?? null,
            success,
            executionTime: Date.now() - started,
            actorEmail:
              user?.email ??
              (typeof body?.email === 'string' && resource === 'auth'
                ? body.email
                : null),
            actorName: user?.name ?? null,
            actorRole: user?.roleName ?? null,
            resource,
            targetId: typeof targetId === 'string' ? targetId : null,
          },
        })
        .catch((error: Error) =>
          logger.warn(`Could not store activity: ${error.message}`),
        );
    });
    next();
  };
}
