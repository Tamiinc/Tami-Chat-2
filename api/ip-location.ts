import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleIpLocationRequest } from '../lib/server/ipLocationHandler.js';

/**
 * GET /api/ip-location — Resolves client IP & geographic region for TamiOS diagnostics.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const result = await handleIpLocationRequest({
    httpMethod: (req.method || 'GET').toUpperCase(),
    headers: req.headers as Record<string, string | string[] | undefined>,
    clientIp: typeof req.socket?.remoteAddress === 'string' ? req.socket.remoteAddress : null,
  });

  for (const [k, v] of Object.entries(result.headers)) {
    res.setHeader(k, v);
  }
  return res.status(result.statusCode).send(result.body);
}
