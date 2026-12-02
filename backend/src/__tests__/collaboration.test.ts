import request from 'supertest';
import express from 'express';

// In-memory rows so fork, member, chat, and file routes share real state.
type Row = Record<string, any>;
const db = { users: [] as Row[], projects: [] as Row[], files: [] as Row[], members: [] as Row[] };
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${++seq}`;
const pick = (row: Row, select?: Row) => select ? Object.fromEntries(Object.keys(select).map(key => [key, row[key]])) : { ...row };
const filesOf = (project: Row, spec?: Row) => db.files.filter(f => f.projectId === project.id).map(f => pick(f, spec?.select));
const membersOf = (project: Row, email: string) => db.members.filter(m => m.projectId === project.id && m.email === email).map(m => ({ role: m.role }));
const visible = (project: Row, or: Row[]) => or.some(c => c.userId ? c.userId === project.userId
  : db.members.some(m => m.projectId === project.id && m.email === c.members.some.email));
const memberEmail = (or: Row[]) => or.find(c => c.members)!.members.some.email;

const mockCreate = jest.fn();
const mockDb: Row = {
  $queryRaw: jest.fn(),
  user: {
    findUnique: async ({ where }: Row) => db.users.find(u => u.id === where.id) ?? null,
    update: async ({ where, data }: Row) => Object.assign(db.users.find(u => u.id === where.id)!, data),
  },
  project: {
    count: async ({ where }: Row) => db.projects.filter(p => p.userId === where.userId).length,
    create: async ({ data }: Row) => {
      const { files, ...rest } = data;
      const project = { chat: [], shareToken: null, createdAt: new Date(), ...rest, id: nextId('project') };
      db.projects.push(project);
      files.create.forEach((file: Row) => db.files.push({ ...file, id: nextId('file'), projectId: project.id }));
      return project;
    },
    findFirst: async ({ where }: Row) => {
      const project = db.projects.find(p => p.id === where.id && visible(p, where.OR));
      return project ? { id: project.id, userId: project.userId, members: membersOf(project, memberEmail(where.OR)) } : null;
    },
    findMany: async ({ where }: Row) => db.projects.filter(p => visible(p, where.OR)).map(p => ({
      ...pick(p, { id: 1, label: 1, source: 1, createdAt: 1, shareToken: 1, userId: 1 }),
      user: { email: db.users.find(u => u.id === p.userId)!.email }, members: membersOf(p, memberEmail(where.OR)),
    })),
    findUnique: async ({ where, include, select }: Row) => {
      const project = db.projects.find(p => where.id ? p.id === where.id : p.shareToken === where.shareToken);
      const spec = (include ?? select)?.files;
      return project ? { ...project, ...(spec ? { files: filesOf(project, spec) } : {}) } : null;
    },
    update: async ({ where, data }: Row) => Object.assign(db.projects.find(p => p.id === where.id)!, data),
    delete: async ({ where }: Row) => { db.projects = db.projects.filter(p => p.id !== where.id); },
  },
  projectFile: { update: async ({ where, data }: Row) => Object.assign(db.files.find(f => f.id === where.id)!, data) },
  projectMember: {
    count: async ({ where }: Row) => db.members.filter(m => m.projectId === where.projectId).length,
    create: async ({ data }: Row) => {
      if (db.members.some(m => m.projectId === data.projectId && m.email === data.email)) throw Object.assign(new Error('dup'), { code: 'P2002' });
      const member = { ...data, id: nextId('member'), createdAt: new Date() };
      db.members.push(member);
      return member;
    },
    findMany: async ({ where }: Row) => db.members.filter(m => m.projectId === where.projectId),
    updateMany: async ({ where, data }: Row) => {
      const found = db.members.filter(m => m.id === where.id && m.projectId === where.projectId);
      found.forEach(m => Object.assign(m, data));
      return { count: found.length };
    },
    deleteMany: async ({ where }: Row) => {
      const before = db.members.length;
      db.members = db.members.filter(m => !(m.id === where.id && m.projectId === where.projectId));
      return { count: before - db.members.length };
    },
  },
};
mockDb.$transaction = (work: (tx: unknown) => unknown) => work(mockDb);
jest.mock('../database/prismaClient', () => ({ prisma: mockDb }));
jest.mock('openai', () => jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })));
jest.mock('../middleware/requireAuth', () => ({
  __esModule: true,
  default: (req: any, res: any, next: any) => {
    const id = req.headers['x-test-user'];
    if (!id) { res.status(401).json({ error: 'Unauthorized.' }); return; }
    req.user = { id, email: `${id}@example.com` };
    next();
  },
}));

import projectsRouter from '../api/projects';
import chatRouter from '../api/chat';
import { usageMonth } from '../billing/quotas';

const app = express();
app.use(express.json());
app.use('/api', projectsRouter, chatRouter);
const as = (user: string) => ({ 'x-test-user': user });
const fileOf = (projectId: string) => db.files.find(f => f.projectId === projectId)!;

beforeEach(() => {
  seq = 0;
  db.users = ['owner', 'bob', 'viewer', 'editor'].map(id => ({ id, email: `${id}@example.com`, plan: 'FREE', usageMonth: usageMonth(), chatMessagesUsed: 0 }));
  db.projects = [{ id: 'shared', userId: 'owner', source: 'zip', label: 'demo', metadata: { name: 'demo', totalFiles: 1 }, chat: [{ role: 'user', content: 'hi' }], shareToken: 'tok', createdAt: new Date() }];
  db.files = [{ id: 'f0', projectId: 'shared', path: 'a.js', name: 'a.js', content: 'run()', language: 'javascript' }];
  db.members = [];
  mockCreate.mockReset();
});

describe('POST /api/shared/projects/:token/fork', () => {
  it('creates an independent private copy whose edits leave the original untouched', async () => {
    const forked = await request(app).post('/api/shared/projects/tok/fork').set(as('bob'));
    expect(forked.status).toBe(201);
    const copy = db.projects.find(p => p.id === forked.body.projectId)!;
    expect(copy).toEqual(expect.objectContaining({ userId: 'bob', label: 'demo', source: 'zip', shareToken: null, chat: [], metadata: { name: 'demo', totalFiles: 1 } }));
    expect(fileOf(copy.id)).toEqual(expect.objectContaining({ path: 'a.js', content: 'run()' }));
    expect(fileOf(copy.id).id).not.toBe('f0');
    expect(db.users.find(u => u.id === 'bob')!.chatMessagesUsed).toBe(0);

    const edited = await request(app).post(`/api/projects/${copy.id}/files`).set(as('bob')).send({ path: 'a.js', content: 'changed()' });
    expect(edited.status).toBe(200);
    expect(fileOf(copy.id).content).toBe('changed()');
    expect(fileOf('shared').content).toBe('run()');
  });
  it('returns 402 PROJECT_LIMIT_REACHED on Free with one project and writes nothing', async () => {
    expect((await request(app).post('/api/shared/projects/tok/fork').set(as('bob'))).status).toBe(201);
    const second = await request(app).post('/api/shared/projects/tok/fork').set(as('bob'));
    expect(second.status).toBe(402); expect(second.body.code).toBe('PROJECT_LIMIT_REACHED');
    expect(db.projects.filter(p => p.userId === 'bob')).toHaveLength(1);
  });
  it('returns 404 for a revoked or unknown token and 401 when signed out', async () => {
    db.projects[0].shareToken = null;
    expect((await request(app).post('/api/shared/projects/tok/fork').set(as('bob'))).status).toBe(404);
    expect((await request(app).post('/api/shared/projects/nope/fork').set(as('bob'))).status).toBe(404);
    expect((await request(app).post('/api/shared/projects/tok/fork')).status).toBe(401);
    expect(db.projects).toHaveLength(1);
  });
});

describe('project members', () => {
  const invite = (email: string, role: string) => request(app).post('/api/projects/shared/members').set(as('owner')).send({ email, role });

  it('limits Free to one collaborator and Pro to more', async () => {
    expect((await invite(' Viewer@Example.com ', 'VIEWER')).status).toBe(201);
    expect(db.members[0].email).toBe('viewer@example.com');
    const second = await invite('editor@example.com', 'EDITOR');
    expect(second.status).toBe(402); expect(db.members).toHaveLength(1);
    db.users[0].plan = 'PRO';
    expect((await invite('editor@example.com', 'EDITOR')).status).toBe(201);
    expect((await invite('editor@example.com', 'VIEWER')).status).toBe(409);
  });

  it('enforces viewer, editor, and owner-only permissions, and 404s after removal', async () => {
    db.users[0].plan = 'PRO';
    await invite('viewer@example.com', 'VIEWER');
    const editorId = (await invite('editor@example.com', 'EDITOR')).body.member.id;

    const listed = await request(app).get('/api/projects').set(as('viewer'));
    expect(listed.body.projects).toEqual([expect.objectContaining({ id: 'shared', role: 'VIEWER', ownerEmail: 'owner@example.com', shareToken: null })]);
    expect((await request(app).get('/api/projects/shared').set(as('viewer'))).status).toBe(200);
    expect((await request(app).post('/api/projects/shared/files').set(as('viewer')).send({ path: 'a.js', content: 'x()' })).status).toBe(403);
    expect((await request(app).post('/api/chat').set(as('viewer')).send({ projectId: 'shared', message: 'hi' })).status).toBe(403);
    expect(fileOf('shared').content).toBe('run()');

    for (const user of ['viewer', 'editor']) {
      expect((await request(app).delete('/api/projects/shared').set(as(user))).status).toBe(403);
      expect((await request(app).post('/api/projects/shared/share').set(as(user))).status).toBe(403);
      expect((await request(app).post('/api/projects/shared/members').set(as(user)).send({ email: 'x@example.com', role: 'VIEWER' })).status).toBe(403);
      expect((await request(app).delete(`/api/projects/shared/members/${editorId}`).set(as(user))).status).toBe(403);
    }
    expect((await request(app).get('/api/projects/shared').set(as('bob'))).status).toBe(404);

    expect((await request(app).post('/api/projects/shared/files').set(as('editor')).send({ path: 'a.js', content: 'edited()' })).status).toBe(200);
    expect(fileOf('shared').content).toBe('edited()');
    mockCreate.mockResolvedValue({ choices: [{ message: { content: '{"answer":"It runs.","edit":null}' } }] });
    expect((await request(app).post('/api/chat').set(as('editor')).send({ projectId: 'shared', message: 'what?', openPath: 'a.js' })).status).toBe(200);
    expect(db.users.find(u => u.id === 'editor')!.chatMessagesUsed).toBe(1);
    expect(db.users.find(u => u.id === 'owner')!.chatMessagesUsed).toBe(0);

    expect((await request(app).patch(`/api/projects/shared/members/${editorId}`).set(as('owner')).send({ role: 'VIEWER' })).status).toBe(200);
    expect((await request(app).post('/api/projects/shared/files').set(as('editor')).send({ path: 'a.js', content: 'again()' })).status).toBe(403);
    expect((await request(app).delete(`/api/projects/shared/members/${editorId}`).set(as('owner'))).status).toBe(200);
    expect((await request(app).get('/api/projects/shared').set(as('editor'))).status).toBe(404);
    expect((await request(app).get('/api/projects').set(as('editor'))).body.projects).toEqual([]);
  });
});
