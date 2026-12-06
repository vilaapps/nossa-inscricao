import type { APIRoute } from 'astro';
import { prisma } from '../../../lib/server/prisma';
import {
  checkWebRateLimit,
  jsonResponse,
} from '../../../lib/server/auth-guard';

const MAX_LOG_BODY_BYTES = 16 * 1024; // 16KB
const REDACTED_KEYS = new Set([
  'password',
  'token',
  'authorization',
  'ccv',
  'cvv',
  'number',
  'carddetails',
  'creditcard',
  'creditcardtoken',
]);

function sanitizeLogPayload(input: unknown, depth: number = 0): unknown {
  if (depth > 4 || input === null || input === undefined) {
    return null;
  }
  if (typeof input === 'string') {
    return input.slice(0, 1000);
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 20).map((item) => sanitizeLogPayload(item, depth + 1));
  }
  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input as Record<string, unknown>).slice(0, 25)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeLogPayload(val, depth + 1);
      }
    }
    return out;
  }
  return String(input).slice(0, 200);
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const forwarded = request.headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim() || clientAddress || 'unknown';

  const rate = checkWebRateLimit(`frontend-logs:${ip}`, 20, 60_000);
  if (!rate.allowed) {
    return jsonResponse({ success: false, message: 'Rate limit exceeded.' }, 429);
  }

  try {
    const rawText = await request.text();
    if (!rawText || rawText.length > MAX_LOG_BODY_BYTES) {
      return jsonResponse(
        { success: false, message: 'Payload de log inválido ou acima do limite permitido.' },
        413,
      );
    }

    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ success: false, message: 'Formato inválido.' }, 400);
    }

    const safeData = sanitizeLogPayload(parsed);

    await prisma.systemLog.create({
      data: {
        source: 'FRONTEND',
        errorData: safeData as any,
      },
    });

    return jsonResponse({ success: true }, 200);
  } catch {
    return jsonResponse({ success: false }, 400);
  }
};
