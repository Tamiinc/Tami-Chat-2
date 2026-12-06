import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleVersionRequest } from '../lib/server/versionHandler.js';

/**
 * GET /api/version — Returns live Production deployment version metadata for TamiOS update checks.
 */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const result = await handleVersionRequest({
    httpMethod: (req.method || 'GET').toUpperCase(),
  });

  for (const [k, v] of Object.entries(result.headers)) {
    res.setHeader(k, v);
  }
  return res.status(result.statusCode).send(result.body);
}
