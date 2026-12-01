import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const mockFindUnique = jest.fn();
const mockCreate = jest.fn();
jest.mock('../database/prismaClient', () => ({
  prisma: { user: { findUnique: mockFindUnique, create: mockCreate } },
}));

import authRouter from '../api/auth';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const audience = 'https://voltix-api.test';
let issuer = '';
let server: Server;
let app: express.Express;

const sign = (claims: object, opts: jwt.SignOptions = {}) => jwt.sign(claims, keys.privateKey, {
  algorithm: 'RS256', keyid: 'k1', issuer, audience, expiresIn: '1h', ...opts,
});
const me = (token?: string) => {
  const req = request(app).get('/api/auth/me');
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

// A local stand-in for the Auth0 tenant: discovery, JWKS, and /userinfo.
beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/.well-known/openid-configuration') {
      res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}jwks.json` }));
    } else if (req.url === '/jwks.json') {
      res.end(JSON.stringify({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' }] }));
    } else if (req.url === '/userinfo') {
      res.end(JSON.stringify({ sub: 'github|42', email: 'Dev@Example.com', name: 'Dev' }));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  process.env.AUTH0_ISSUER_BASE_URL = issuer;
  process.env.AUTH0_AUDIENCE = audience;

  app = express();
  app.use('/api/auth', authRouter);
});

afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => jest.clearAllMocks());

it('rejects missing, forged, expired, and wrong-audience tokens', async () => {
  const forged = jwt.sign({ sub: 'github|42' }, 'not-the-key', { issuer, audience });
  expect((await me()).status).toBe(401);
  expect((await me(forged)).status).toBe(401);
  expect((await me(sign({ sub: 'github|42' }, { expiresIn: -10 }))).status).toBe(401);
  expect((await me(sign({ sub: 'github|42' }, { audience: 'https://other' }))).status).toBe(401);
  expect(mockFindUnique).not.toHaveBeenCalled();
});

it('maps a known Auth0 subject to the internal user id', async () => {
  mockFindUnique.mockResolvedValue({ id: 'uuid-1', email: 'dev@example.com' });
  const res = await me(sign({ sub: 'github|42' }));
  expect(res.status).toBe(200);
  expect(res.body.user).toEqual({ id: 'uuid-1', email: 'dev@example.com' });
  expect(mockCreate).not.toHaveBeenCalled();
});

it('creates the user from /userinfo on first login', async () => {
  mockFindUnique.mockResolvedValue(null);
  mockCreate.mockResolvedValue({ id: 'uuid-2', email: 'dev@example.com' });
  const res = await me(sign({ sub: 'github|42' }));
  expect(res.status).toBe(200);
  expect(mockCreate).toHaveBeenCalledWith({
    data: { auth0UserId: 'github|42', email: 'dev@example.com', name: 'Dev' },
  });
});

it('refuses to create a user when /userinfo is for a different subject', async () => {
  mockFindUnique.mockResolvedValue(null);
  const res = await me(sign({ sub: 'google-oauth2|7' }));
  expect(res.status).toBe(503);
  expect(mockCreate).not.toHaveBeenCalled();
});
