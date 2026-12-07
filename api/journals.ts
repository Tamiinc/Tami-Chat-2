import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleJournalsRequest } from '../lib/server/journalsHandler.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const result = await handleJournalsRequest({
    httpMethod: (req.method || 'GET').toUpperCase(),
    headers: req.headers as Record<string, string | string[] | undefined>,
    body: req.body ? JSON.stringify(req.body) : null,
    query: req.query as Record<string, string | string[] | undefined>,
  });

  if (result.headers) {
    for (const [k, v] of Object.entries(result.headers)) {
      res.setHeader(k, v);
    }
  }
  return res.status(result.statusCode).send(result.body);
}
