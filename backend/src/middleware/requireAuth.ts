import 'dotenv/config';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { auth } from 'express-oauth2-jwt-bearer';
import { prisma } from '../database/prismaClient';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
}

const UNAUTHORIZED = 'Unauthorized. Please login again.';

let checkJwt: RequestHandler | undefined;
const verifier = () => checkJwt ??= auth({
  issuerBaseURL: process.env.AUTH0_ISSUER_BASE_URL,
  audience: process.env.AUTH0_AUDIENCE,
  tokenSigningAlg: 'RS256',
});

// Access tokens carry no email by default, so the first request reads it from /userinfo.
async function findOrCreateUser(subject: string, accessToken: string) {
  const existing = await prisma.user.findUnique({ where: { auth0UserId: subject } });
  if (existing) return existing;

  const res = await fetch(new URL('userinfo', process.env.AUTH0_ISSUER_BASE_URL), {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  const profile = res.ok ? await res.json() as { sub?: string; email?: string; name?: string } : {};
  if (profile.sub !== subject || !profile.email) throw new Error('Auth0 profile lookup failed');

  try {
    return await prisma.user.create({
      data: { auth0UserId: subject, email: profile.email.toLowerCase(), name: profile.name },
    });
  } catch (err) {
    // A concurrent first request already created this subject.
    if ((err as { code?: string }).code !== 'P2002') throw err;
    return prisma.user.findUniqueOrThrow({ where: { auth0UserId: subject } });
  }
}

const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
  verifier()(req, res, (err?: unknown) => {
    const subject = req.auth?.payload.sub;
    if (err || !subject) {
      res.status(401).json({ error: UNAUTHORIZED });
      return;
    }
    findOrCreateUser(subject, req.auth!.token)
      .then((user) => {
        req.user = { id: user.id, email: user.email };
        next();
      })
      .catch((failure: unknown) => {
        console.error('[Auth user lookup failed]', failure);
        res.status(503).json({ error: 'Sign-in is temporarily unavailable. Please try again.' });
      });
  });
};

export default requireAuth;
