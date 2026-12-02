import request from 'supertest';
import express from 'express';

// In-memory rows so fork, member, chat, file, comment, and activity routes share real state.
type Row = Record<string, any>;
const db = {
  users: [] as Row[],
  projects: [] as Row[],
  files: [] as Row[],
  members: [] as Row[],
  comments: [] as Row[],
  activities: [] as Row[],
};
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${++seq}`;
const pick = (row: Row, select?: Row) => {
  if (!select) return { ...row };
  return Object.fromEntries(Object.entries(select).map(([key, value]) => {
    if (value && typeof value === 'object' && 'select' in value) {
      const related = row[key];
      if (!related) return [key, related];
      return [key, pick(related, value.select)];
    }
    return [key, row[key]];
  }));
};
const filesOf = (project: Row, spec?: Row) => db.files.filter(f => f.projectId === project.id).map(f => pick(f, spec?.select));
const membersOf = (project: Row, email: string) => db.members.filter(m => m.projectId === project.id && m.email === email).map(m => ({ role: m.role }));
const visible = (project: Row, or: Row[]) => or.some(c => c.userId ? c.userId === project.userId
  : db.members.some(m => m.projectId === project.id && m.email === c.members.some.email));
const memberEmail = (or: Row[]) => or.find(c => c.members)!.members.some.email;
const withAuthor = (comment: Row) => ({
  ...comment,
  author: (() => {
    const user = db.users.find(u => u.id === comment.authorId)!;
    return { email: user.email, name: user.name ?? null };
  })(),
});
const withActor = (activity: Row) => ({
  ...activity,
  actor: (() => {
    const user = db.users.find(u => u.id === activity.actorId)!;
    return { email: user.email, name: user.name ?? null };
  })(),
});
const matchesWhere = (row: Row, where: Row = {}) => Object.entries(where).every(([key, value]) => {
  if (value && typeof value === 'object' && 'in' in value) return (value.in as unknown[]).includes(row[key]);
  return row[key] === value;
});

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
      files.create.forEach((file: Row) => db.files.push({ version: 1, ...file, id: nextId('file'), projectId: project.id }));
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
  projectFile: {
    update: async ({ where, data }: Row) => Object.assign(db.files.find(f => f.id === where.id)!, data),
    updateMany: async ({ where, data }: Row) => {
      const found = db.files.filter(f => matchesWhere(f, where));
      found.forEach((file) => {
        const next = { ...data };
        if (next.version?.increment) {
          next.version = file.version + next.version.increment;
        }
        Object.assign(file, next);
      });
      return { count: found.length };
    },
    findFirst: async ({ where, select }: Row) => {
      const file = db.files.find(f => matchesWhere(f, where));
      return file ? pick(file, select) : null;
    },
    findFirstOrThrow: async ({ where, select }: Row) => {
      const file = db.files.find(f => matchesWhere(f, where));
      if (!file) throw new Error('File missing');
      return pick(file, select);
    },
  },
  projectMember: {
    count: async ({ where }: Row) => db.members.filter(m => m.projectId === where.projectId).length,
    create: async ({ data }: Row) => {
      if (db.members.some(m => m.projectId === data.projectId && m.email === data.email)) throw Object.assign(new Error('dup'), { code: 'P2002' });
      const member = { ...data, id: nextId('member'), createdAt: new Date() };
      db.members.push(member);
      return member;
    },
    findFirst: async ({ where, select }: Row) => {
      const member = db.members.find(m => matchesWhere(m, where));
      return member ? pick(member, select) : null;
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
  fileComment: {
    findMany: async ({ where, orderBy, select }: Row) => {
      let rows = db.comments.filter(c => matchesWhere(c, where)).map(withAuthor);
      if (Array.isArray(orderBy)) {
        rows = [...rows].sort((a, b) => {
          for (const rule of orderBy) {
            const [key, dir] = Object.entries(rule)[0] as [string, string];
            const left = a[key];
            const right = b[key];
            if (left === right) continue;
            const cmp = left < right ? -1 : 1;
            return dir === 'desc' ? -cmp : cmp;
          }
          return 0;
        });
      }
      return rows.map(row => pick(row, select));
    },
    findFirst: async ({ where, select }: Row) => {
      const comment = db.comments.find(c => matchesWhere(c, where));
      return comment ? pick(withAuthor(comment), select) : null;
    },
    create: async ({ data, select }: Row) => {
      const comment = { ...data, id: nextId('comment'), resolvedAt: null, createdAt: new Date() };
      db.comments.push(comment);
      return pick(withAuthor(comment), select);
    },
    update: async ({ where, data, select }: Row) => {
      const comment = Object.assign(db.comments.find(c => c.id === where.id)!, data);
      return pick(withAuthor(comment), select);
    },
    delete: async ({ where }: Row) => {
      db.comments = db.comments.filter(c => c.id !== where.id);
    },
  },
  projectActivity: {
    create: async ({ data }: Row) => {
      const activity = { ...data, id: nextId('activity'), createdAt: new Date() };
      db.activities.push(activity);
      return activity;
    },
    findMany: async ({ where, orderBy, skip = 0, take, select }: Row) => {
      let rows = db.activities.filter(a => matchesWhere(a, where)).map(withActor);
      if (orderBy?.createdAt === 'desc') rows = [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      rows = rows.slice(skip, take == null ? undefined : skip + take);
      return rows.map(row => pick(row, select));
    },
    deleteMany: async ({ where }: Row) => {
      const before = db.activities.length;
      db.activities = db.activities.filter(a => !matchesWhere(a, where));
      return { count: before - db.activities.length };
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
import { SECRET_MESSAGE } from '../secrets';

const app = express();
app.use(express.json());
app.use('/api', projectsRouter, chatRouter);
const as = (user: string) => ({ 'x-test-user': user });
const fileOf = (projectId: string, path = 'a.js') => db.files.find(f => f.projectId === projectId && f.path === path)!;
const tenLines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');

beforeEach(() => {
  seq = 0;
  db.users = ['owner', 'bob', 'viewer', 'editor'].map(id => ({
    id, email: `${id}@example.com`, name: id, plan: 'FREE', usageMonth: usageMonth(), chatMessagesUsed: 0,
  }));
  db.projects = [{ id: 'shared', userId: 'owner', source: 'zip', label: 'demo', metadata: { name: 'demo', totalFiles: 1 }, chat: [{ role: 'user', content: 'hi' }], shareToken: 'tok', createdAt: new Date() }];
  db.files = [
    { id: 'f0', projectId: 'shared', path: 'a.js', name: 'a.js', content: 'run()', language: 'javascript', version: 1 },
    { id: 'f1', projectId: 'shared', path: 'src/index.ts', name: 'index.ts', content: tenLines, language: 'typescript', version: 1 },
  ];
  db.members = [];
  db.comments = [];
  db.activities = [];
  mockCreate.mockReset();
});

describe('POST /api/shared/projects/:token/fork', () => {
  it('creates an independent private copy whose edits leave the original untouched', async () => {
    const forked = await request(app).post('/api/shared/projects/tok/fork').set(as('bob'));
    expect(forked.status).toBe(201);
    const copy = db.projects.find(p => p.id === forked.body.projectId)!;
    expect(copy).toEqual(expect.objectContaining({ userId: 'bob', label: 'demo', source: 'zip', shareToken: null, chat: [], metadata: { name: 'demo', totalFiles: 1 } }));
    expect(fileOf(copy.id)).toEqual(expect.objectContaining({ path: 'a.js', content: 'run()', version: 1 }));
    expect(fileOf(copy.id).id).not.toBe('f0');
    expect(db.users.find(u => u.id === 'bob')!.chatMessagesUsed).toBe(0);

    const edited = await request(app).post(`/api/projects/${copy.id}/files`).set(as('bob'))
      .send({ path: 'a.js', content: 'changed()', expectedVersion: 1 });
    expect(edited.status).toBe(200);
    expect(edited.body.version).toBe(2);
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
    expect((await request(app).post('/api/projects/shared/files').set(as('viewer')).send({ path: 'a.js', content: 'x()', expectedVersion: 1 })).status).toBe(403);
    expect((await request(app).post('/api/chat').set(as('viewer')).send({ projectId: 'shared', message: 'hi' })).status).toBe(403);
    expect(fileOf('shared').content).toBe('run()');

    for (const user of ['viewer', 'editor']) {
      expect((await request(app).delete('/api/projects/shared').set(as(user))).status).toBe(403);
      expect((await request(app).post('/api/projects/shared/share').set(as(user))).status).toBe(403);
      expect((await request(app).post('/api/projects/shared/members').set(as(user)).send({ email: 'x@example.com', role: 'VIEWER' })).status).toBe(403);
      expect((await request(app).delete(`/api/projects/shared/members/${editorId}`).set(as(user))).status).toBe(403);
    }
    expect((await request(app).get('/api/projects/shared').set(as('bob'))).status).toBe(404);

    expect((await request(app).post('/api/projects/shared/files').set(as('editor')).send({ path: 'a.js', content: 'edited()', expectedVersion: 1 })).status).toBe(200);
    expect(fileOf('shared').content).toBe('edited()');
    mockCreate.mockResolvedValue({ choices: [{ message: { content: '{"answer":"It runs.","edit":null}' } }] });
    expect((await request(app).post('/api/chat').set(as('editor')).send({ projectId: 'shared', message: 'what?', openPath: 'a.js' })).status).toBe(200);
    expect(db.users.find(u => u.id === 'editor')!.chatMessagesUsed).toBe(1);
    expect(db.users.find(u => u.id === 'owner')!.chatMessagesUsed).toBe(0);

    expect((await request(app).patch(`/api/projects/shared/members/${editorId}`).set(as('owner')).send({ role: 'VIEWER' })).status).toBe(200);
    expect((await request(app).post('/api/projects/shared/files').set(as('editor')).send({ path: 'a.js', content: 'again()', expectedVersion: 2 })).status).toBe(403);
    expect((await request(app).delete(`/api/projects/shared/members/${editorId}`).set(as('owner'))).status).toBe(200);
    expect((await request(app).get('/api/projects/shared').set(as('editor'))).status).toBe(404);
    expect((await request(app).get('/api/projects').set(as('editor'))).body.projects).toEqual([]);
  });
});

describe('file version conflicts and activity', () => {
  beforeEach(async () => {
    db.users[0].plan = 'PRO';
    await request(app).post('/api/projects/shared/members').set(as('owner')).send({ email: 'editor@example.com', role: 'EDITOR' });
  });

  it('increments version on save, rejects stale expectedVersion, and caps activity at 30', async () => {
    const first = await request(app).post('/api/projects/shared/files').set(as('owner'))
      .send({ path: 'src/index.ts', content: `${tenLines}\n`, expectedVersion: 1 });
    expect(first.status).toBe(200);
    expect(first.body.version).toBe(2);
    expect(fileOf('shared', 'src/index.ts')).toEqual(expect.objectContaining({ content: `${tenLines}\n`, version: 2 }));

    const stale = await request(app).post('/api/projects/shared/files').set(as('editor'))
      .send({ path: 'src/index.ts', content: 'stale()\n', expectedVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('FILE_CONFLICT');
    expect(stale.body.file).toEqual(expect.objectContaining({ path: 'src/index.ts', content: `${tenLines}\n`, version: 2 }));
    expect(fileOf('shared', 'src/index.ts').content).toBe(`${tenLines}\n`);

    for (let i = 0; i < 35; i += 1) {
      const version = fileOf('shared', 'src/index.ts').version;
      await request(app).post('/api/projects/shared/files').set(as('owner'))
        .send({ path: 'src/index.ts', content: `v${i}\n`, expectedVersion: version });
    }
    const activity = await request(app).get('/api/projects/shared/activity').set(as('editor'));
    expect(activity.status).toBe(200);
    expect(activity.body.activities).toHaveLength(30);
    expect(activity.body.activities[0].action).toBe('file.update');
    expect(activity.body.activities[0].filePath).toBe('src/index.ts');
    expect(db.activities.filter(a => a.projectId === 'shared')).toHaveLength(30);

    expect((await request(app).get('/api/projects/shared/activity').set(as('bob'))).status).toBe(404);
    expect((await request(app).get('/api/projects/shared/activity')).status).toBe(401);
  });
});

describe('file comments', () => {
  beforeEach(async () => {
    db.users[0].plan = 'PRO';
    await request(app).post('/api/projects/shared/members').set(as('owner')).send({ email: 'viewer@example.com', role: 'VIEWER' });
    await request(app).post('/api/projects/shared/members').set(as('owner')).send({ email: 'editor@example.com', role: 'EDITOR' });
  });

  it('lets viewers post valid comments, rejects bad ranges/secrets, and gates delete', async () => {
    const created = await request(app).post('/api/projects/shared/comments').set(as('viewer')).send({
      filePath: 'src/index.ts', startLine: 2, endLine: 5, body: 'Looks odd here.',
    });
    expect(created.status).toBe(201);
    expect(created.body.comment).toEqual(expect.objectContaining({
      filePath: 'src/index.ts', startLine: 2, endLine: 5, body: 'Looks odd here.', authorId: 'viewer',
    }));
    expect(db.users.find(u => u.id === 'viewer')!.chatMessagesUsed).toBe(0);

    const outOfRange = await request(app).post('/api/projects/shared/comments').set(as('viewer')).send({
      filePath: 'src/index.ts', startLine: 12, endLine: 12, body: 'Too far.',
    });
    expect(outOfRange.status).toBe(400);

    const secret = await request(app).post('/api/projects/shared/comments').set(as('viewer')).send({
      filePath: 'src/index.ts', startLine: 1, endLine: 1, body: 'const password = "hunter2xyz";',
    });
    expect(secret.status).toBe(400);
    expect(secret.body.error).toBe(SECRET_MESSAGE);

    const ownerComment = await request(app).post('/api/projects/shared/comments').set(as('owner')).send({
      filePath: 'src/index.ts', startLine: 1, endLine: 1, body: 'Owner note.',
    });
    expect(ownerComment.status).toBe(201);

    expect((await request(app).delete(`/api/projects/shared/comments/${created.body.comment.id}`).set(as('viewer'))).status).toBe(200);
    expect((await request(app).delete(`/api/projects/shared/comments/${ownerComment.body.comment.id}`).set(as('viewer'))).status).toBe(403);
    expect((await request(app).get('/api/projects/shared/comments').set(as('bob'))).status).toBe(404);
    expect((await request(app).post('/api/projects/shared/comments')).status).toBe(401);
  });
});
