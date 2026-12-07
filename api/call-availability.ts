import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleCallAvailabilityRequest } from '../lib/server/callAvailabilityHandler.js';

function normalizeBody(body: unknown): string | null {
  if (body == null) return null;
  if (typeof body === 'string') return body;
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  return JSON.stringify(body);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const result = await handleCallAvailabilityRequest({
    httpMethod: (req.method || 'GET').toUpperCase(),
    headers: req.headers as Record<string, string | string[] | undefined>,
    body: normalizeBody(req.body),
  });

  if (result.headers) {
    for (const [key, value] of Object.entries(result.headers)) {
      res.setHeader(key, value);
    }
  }

  return res.status(result.statusCode).send(result.body);
}
