import { authHeader } from '../testSupport/auth0';
import request from 'supertest';
import express from 'express';
const mockAccess = jest.fn();
const mockLoad = jest.fn();
const mockList = jest.fn();
const mockDelete = jest.fn();
jest.mock('../database/prismaClient', () => ({ prisma: { project: { findFirst: mockAccess, findUnique: mockLoad, findMany: mockList, delete: mockDelete } } }));
import projectRouter from '../api/projects';
const app = express(); app.use('/api', projectRouter);
const owned = { id: 'mine', userId: 'test-user', members: [] };
beforeEach(() => { jest.clearAllMocks(); });
it('lists owned and shared-with-me projects without downloading snapshots', async () => {
  mockList.mockResolvedValue([
    { id: 'mine', label: 'a', userId: 'test-user', shareToken: 't', user: { email: 'test@example.com' }, members: [] },
    { id: 'theirs', label: 'b', userId: 'owner', shareToken: 'secret', user: { email: 'owner@example.com' }, members: [{ role: 'EDITOR' }] },
  ]);
  const response = await request(app).get('/api/projects').set(authHeader());
  expect(response.status).toBe(200);
  expect(response.body.projects).toEqual([
    { id: 'mine', label: 'a', shareToken: 't', role: 'OWNER' },
    { id: 'theirs', label: 'b', shareToken: null, role: 'EDITOR', ownerEmail: 'owner@example.com' },
  ]);
  expect(mockList).toHaveBeenCalledWith(expect.objectContaining({
    where: { OR: [{ userId: 'test-user' }, { members: { some: { email: 'test@example.com' } } }] },
    select: expect.not.objectContaining({ files: true }),
  }));
});
it('reopens an owned snapshot without model work or quota consumption', async () => {
  mockAccess.mockResolvedValue(owned);
  mockLoad.mockResolvedValue({ id: 'mine', files: [{ path: 'a.js', content: 'run()' }] });
  const response = await request(app).get('/api/projects/mine').set(authHeader());
  expect(response.status).toBe(200); expect(response.body.project.files).toHaveLength(1); expect(response.body.project.role).toBe('OWNER');
});
it('does not disclose or delete a project owned by someone else', async () => {
  mockAccess.mockResolvedValue(null);
  expect((await request(app).get('/api/projects/other').set(authHeader())).status).toBe(404);
  expect((await request(app).delete('/api/projects/other').set(authHeader())).status).toBe(404);
  expect(mockDelete).not.toHaveBeenCalled();
});
it('deletes an owned project, freeing its slot', async () => {
  mockAccess.mockResolvedValue(owned);
  expect((await request(app).delete('/api/projects/mine').set(authHeader())).status).toBe(200);
  expect(mockDelete).toHaveBeenCalledWith({ where: { id: 'mine' } });
});
it('requires a session to list projects', async () => {
  expect((await request(app).get('/api/projects')).status).toBe(401); expect(mockList).not.toHaveBeenCalled();
});
