import { authHeader } from '../testSupport/auth0';
import request from 'supertest';
import express from 'express';
const mockAnalysis = { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() };
const mockProject = { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() };
jest.mock('../database/prismaClient', () => ({ prisma: { analysis: mockAnalysis, project: mockProject } }));
import analysesRouter from '../api/analyses';
import projectsRouter from '../api/projects';
import { SHARE_SECRET_MESSAGE } from '../secrets';
const app = express(); app.use(express.json()); app.use('/api', analysesRouter, projectsRouter);
beforeEach(() => { jest.clearAllMocks(); });

// Projects check access with findFirst, then load the row by id with findUnique.
const ownedProject = (row: object) => {
  mockProject.findFirst.mockResolvedValue({ id: 'mine', userId: 'test-user', members: [] });
  mockProject.findUnique.mockResolvedValue(row);
};

describe.each([
  ['analyses', mockAnalysis, { id: 'mine', explanation: 'Clean code.', shareToken: null }],
  ['projects', mockProject, { id: 'mine', shareToken: null, files: [{ path: 'a.js', content: 'run()' }], analyses: [{ explanation: 'ok' }] }],
] as const)('%s share links', (kind, model, owned) => {
  const own = (row: object) => kind === 'projects' ? ownedProject(row) : model.findFirst.mockResolvedValue(row);
  it('creates a token for the owner, serves it publicly, and 404s after revoke', async () => {
    own(owned);
    model.update.mockImplementation(({ data }) => Promise.resolve({ shareToken: data.shareToken }));
    const created = await request(app).post(`/api/${kind}/mine/share`).set(authHeader());
    expect(created.status).toBe(200);
    expect(created.body.shareToken).toMatch(/^[\w-]{32}$/);
    expect(model.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: kind === 'analyses'
      ? { id: 'mine', userId: 'test-user' } : expect.objectContaining({ id: 'mine', OR: expect.arrayContaining([{ userId: 'test-user' }]) }) }));

    model.findUnique.mockResolvedValue({ createdAt: new Date() });
    const shared = await request(app).get(`/api/shared/${kind}/${created.body.shareToken}`);
    expect(shared.status).toBe(200);
    const [query] = model.findUnique.mock.lastCall;
    expect(query.where).toEqual({ shareToken: created.body.shareToken });
    expect(query.select).not.toHaveProperty('userId'); expect(query.select).not.toHaveProperty('chat'); expect(query.select).not.toHaveProperty('projectId');
    if (kind === 'projects') expect(query.select).toEqual(expect.objectContaining({ files: expect.anything(), analyses: expect.anything() }));

    model.updateMany.mockResolvedValue({ count: 1 });
    model.update.mockResolvedValue({});
    const revoked = await request(app).delete(`/api/${kind}/mine/share`).set(authHeader());
    expect(revoked.body).toEqual({ ok: true });
    if (kind === 'analyses') expect(model.updateMany).toHaveBeenCalledWith({ where: { id: 'mine', userId: 'test-user' }, data: { shareToken: null } });
    else expect(model.update).toHaveBeenLastCalledWith({ where: { id: 'mine' }, data: { shareToken: null } });
    model.findUnique.mockResolvedValue(null);
    expect((await request(app).get(`/api/shared/${kind}/${created.body.shareToken}`)).status).toBe(404);
  });
  it('returns the existing token instead of minting a new one', async () => {
    own({ ...owned, shareToken: 'existing' });
    const response = await request(app).post(`/api/${kind}/mine/share`).set(authHeader());
    expect(response.body).toEqual({ shareToken: 'existing' }); expect(model.update).not.toHaveBeenCalled();
  });
  it('hides another user\'s row on share and revoke', async () => {
    model.findFirst.mockResolvedValue(null); model.updateMany.mockResolvedValue({ count: 0 });
    expect((await request(app).post(`/api/${kind}/other/share`).set(authHeader())).status).toBe(404);
    expect((await request(app).delete(`/api/${kind}/other/share`).set(authHeader())).status).toBe(404);
    expect(model.update).not.toHaveBeenCalled();
  });
  it('requires a session to share or revoke', async () => {
    expect((await request(app).post(`/api/${kind}/mine/share`)).status).toBe(401);
    expect((await request(app).delete(`/api/${kind}/mine/share`)).status).toBe(401);
    expect(model.findFirst).not.toHaveBeenCalled(); expect(model.updateMany).not.toHaveBeenCalled();
  });
});

it.each([
  ['analysis explanation', 'analyses', mockAnalysis, { id: 'mine', shareToken: null, explanation: 'API_KEY="sk-live-abcdef123"' }],
  ['project file path', 'projects', mockProject, { id: 'mine', shareToken: null, files: [{ path: 'config/.env', content: 'x' }], analyses: [] }],
  ['project file content', 'projects', mockProject, { id: 'mine', shareToken: null, files: [{ path: 'k.txt', content: '-----BEGIN RSA PRIVATE KEY-----' }], analyses: [] }],
  ['linked analysis', 'projects', mockProject, { id: 'mine', shareToken: null, files: [], analyses: [{ explanation: 'password = "hunter2hunter2"' }] }],
] as const)('refuses to share when the %s contains a secret', async (_label, kind, model, row) => {
  if (kind === 'projects') ownedProject(row); else model.findFirst.mockResolvedValue(row);
  const response = await request(app).post(`/api/${kind}/mine/share`).set(authHeader());
  expect(response.status).toBe(400); expect(response.body).toEqual({ error: SHARE_SECRET_MESSAGE });
  expect(model.update).not.toHaveBeenCalled();
});
