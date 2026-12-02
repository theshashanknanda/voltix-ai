import { randomBytes } from 'crypto';
import { Prisma, ProjectRole } from '@prisma/client';
import { Router } from 'express';
import { prisma } from '../database/prismaClient';
import requireAuth, { AuthenticatedRequest } from '../middleware/requireAuth';
import { HttpError, respondError } from '../errors';
import { EDITS_ONLY_MESSAGE, languageForFilename } from './explainCode';
import { containsSecret, isSecretPath, SECRET_MESSAGE, SHARE_SECRET_MESSAGE } from '../secrets';
import { limitsFor, withUserLock } from '../billing/quotas';
import { saveImportedProject } from '../projects/importedProjects';

const router = Router();
export const projectFiles = {
  select: { path: true, name: true, content: true, language: true }, orderBy: { path: 'asc' },
} as const;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
type Access = 'read' | 'write' | 'own';

// Single gate for every project route. Non-members get 404 so ids are not
// disclosed; members lacking the needed role get 403.
export async function getProjectAccess(projectId: string, user: { id: string; email: string }, need: Access = 'read') {
  const email = normalizeEmail(user.email);
  const project = await prisma.project.findFirst({
    where: { id: projectId, OR: [{ userId: user.id }, { members: { some: { email } } }] },
    select: { id: true, userId: true, members: { where: { email }, select: { role: true } } },
  });
  if (!project) throw new HttpError(404, 'Project not found.');
  const role = project.userId === user.id ? 'OWNER' : project.members[0]?.role ?? 'VIEWER';
  if (need === 'own' && role !== 'OWNER') throw new HttpError(403, 'Only the project owner can do that.');
  if (need === 'write' && role === 'VIEWER') throw new HttpError(403, 'Viewers cannot change this project.');
  return { id: project.id, role };
}

router.get('/projects', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const email = normalizeEmail(req.user!.email);
    const projects = await prisma.project.findMany({
      where: { OR: [{ userId: req.user!.id }, { members: { some: { email } } }] }, orderBy: { createdAt: 'desc' },
      select: {
        id: true, source: true, label: true, createdAt: true, shareToken: true, userId: true,
        user: { select: { email: true } }, members: { where: { email }, select: { role: true } },
      },
    });
    res.json({ projects: projects.map(({ userId, user, members, shareToken, ...project }) => userId === req.user!.id
      ? { ...project, shareToken, role: 'OWNER' }
      : { ...project, shareToken: null, role: members[0]?.role ?? 'VIEWER', ownerEmail: user.email }) });
  } catch (error) { respondError(res, error, 'Unable to load saved projects.'); }
});
router.get('/projects/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id, role } = await getProjectAccess(String(req.params.id), req.user!);
    const project = await prisma.project.findUnique({ where: { id }, include: { files: projectFiles } });
    if (!project) { res.status(404).json({ error: 'Project not found.' }); return; }
    res.json({ project: { ...project, shareToken: role === 'OWNER' ? project.shareToken : null, role } });
  } catch (error) { respondError(res, error, 'Unable to load saved project.'); }
});
router.delete('/projects/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    await prisma.project.delete({ where: { id } });
    res.json({ ok: true });
  } catch (error) { respondError(res, error, 'Unable to remove saved project.'); }
});
router.post('/projects/:id/share', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    const project = await prisma.project.findUnique({
      where: { id },
      select: { id: true, shareToken: true, files: { select: { path: true, content: true } }, analyses: { select: { explanation: true } } },
    });
    if (!project) { res.status(404).json({ error: 'Project not found.' }); return; }
    if (project.shareToken) { res.json({ shareToken: project.shareToken }); return; }
    if (project.files.some(file => isSecretPath(file.path) || containsSecret(file.content))
      || project.analyses.some(analysis => containsSecret(analysis.explanation))) {
      res.status(400).json({ error: SHARE_SECRET_MESSAGE }); return;
    }
    const { shareToken } = await prisma.project.update({
      where: { id: project.id }, data: { shareToken: randomBytes(24).toString('base64url') }, select: { shareToken: true },
    });
    res.json({ shareToken });
  } catch (error) { respondError(res, error, 'Unable to share project.'); }
});
router.delete('/projects/:id/share', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    await prisma.project.update({ where: { id }, data: { shareToken: null } });
    res.json({ ok: true });
  } catch (error) { respondError(res, error, 'Unable to revoke share link.'); }
});
router.get('/shared/projects/:token', async (req, res) => {
  try {
    const project = await prisma.project.findUnique({
      where: { shareToken: String(req.params.token) },
      select: {
        label: true, source: true, metadata: true, createdAt: true, files: projectFiles,
        analyses: { select: { id: true, repositoryUrl: true, explanation: true, createdAt: true }, orderBy: { createdAt: 'desc' } },
      },
    });
    if (!project) { res.status(404).json({ error: 'This shared project is unavailable.' }); return; }
    res.json({ project });
  } catch (error) { respondError(res, error, 'Unable to load shared project.'); }
});
// Copies files and metadata only: no chat, analyses, members, or share token.
router.post('/shared/projects/:token/fork', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const shared = await prisma.project.findUnique({
      where: { shareToken: String(req.params.token) },
      select: { source: true, label: true, metadata: true, files: projectFiles },
    });
    if (!shared) { res.status(404).json({ error: 'This shared project is unavailable.' }); return; }
    const saved = await saveImportedProject(req.user!.id, {
      source: shared.source, label: shared.label, files: shared.files, metadata: shared.metadata as Prisma.InputJsonObject,
    });
    if (!saved) { res.status(400).json({ error: 'This shared project has no files to copy.' }); return; }
    res.status(201).json({ projectId: saved.projectId });
  } catch (error) { respondError(res, error, 'Unable to save a copy of this project.'); }
});

const ROLES: ProjectRole[] = ['VIEWER', 'EDITOR'];
const readRole = (value: unknown) => ROLES.find(role => role === value);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const memberFields = { id: true, email: true, role: true, createdAt: true } as const;

router.get('/projects/:id/members', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    const members = await prisma.projectMember.findMany({ where: { projectId: id }, orderBy: { createdAt: 'asc' }, select: memberFields });
    res.json({ members });
  } catch (error) { respondError(res, error, 'Unable to load collaborators.'); }
});
router.post('/projects/:id/members', requireAuth, async (req: AuthenticatedRequest, res) => {
  const email = typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
  const role = readRole(req.body?.role);
  if (!role || email.length > 254 || !EMAIL.test(email)) {
    res.status(400).json({ error: 'Enter a valid email and choose Viewer or Editor.' }); return;
  }
  if (email === normalizeEmail(req.user!.email)) { res.status(400).json({ error: 'You already own this project.' }); return; }
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    const member = await withUserLock(req.user!.id, async (tx, user) => {
      const limit = limitsFor(user.plan).collaboratorsPerProject;
      if (await tx.projectMember.count({ where: { projectId: id } }) >= limit) {
        throw new HttpError(402, user.plan === 'FREE'
          ? `Free projects can have ${limit} collaborator. Upgrade your plan to invite more.`
          : `Pro projects can have up to ${limit} collaborators.`, 'COLLABORATOR_LIMIT_REACHED');
      }
      return tx.projectMember.create({ data: { projectId: id, email, role }, select: memberFields });
    });
    res.status(201).json({ member });
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') { res.status(409).json({ error: 'That email is already a collaborator.' }); return; }
    respondError(res, error, 'Unable to invite collaborator.');
  }
});
router.patch('/projects/:id/members/:memberId', requireAuth, async (req: AuthenticatedRequest, res) => {
  const role = readRole(req.body?.role);
  if (!role) { res.status(400).json({ error: 'Choose Viewer or Editor.' }); return; }
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    const updated = await prisma.projectMember.updateMany({ where: { id: String(req.params.memberId), projectId: id }, data: { role } });
    if (!updated.count) { res.status(404).json({ error: 'Collaborator not found.' }); return; }
    res.json({ ok: true });
  } catch (error) { respondError(res, error, 'Unable to change role.'); }
});
router.delete('/projects/:id/members/:memberId', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'own');
    const removed = await prisma.projectMember.deleteMany({ where: { id: String(req.params.memberId), projectId: id } });
    if (!removed.count) { res.status(404).json({ error: 'Collaborator not found.' }); return; }
    res.json({ ok: true });
  } catch (error) { respondError(res, error, 'Unable to remove collaborator.'); }
});

function savedFiles(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object') : [];
}

function ownsPath(files: Record<string, unknown>[], filePath: string): boolean {
  return Boolean(filePath) && !filePath.includes('..') && !filePath.startsWith('/') && !filePath.includes('\\')
    && files.some(file => file.path === filePath);
}

function markSuggestion(chat: unknown, filePath: string, status: 'applied' | 'dismissed') {
  if (!Array.isArray(chat)) return [];
  const next = chat.slice();
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const item = next[index];
    if (!item || typeof item !== 'object') continue;
    const suggestion = (item as { suggestion?: { path?: unknown; status?: unknown } }).suggestion;
    if (suggestion?.path === filePath && suggestion.status === 'pending') {
      next[index] = { ...item, suggestion: { ...suggestion, status } };
      break;
    }
  }
  return next;
}

router.post('/projects/:id/files', requireAuth, async (req: AuthenticatedRequest, res) => {
  const filePath = req.body?.path;
  const content = req.body?.content;
  if (typeof filePath !== 'string' || typeof content !== 'string' || !content.trim()) {
    res.status(400).json({ error: 'The suggested edit is empty.' });
    return;
  }
  if (containsSecret(content) || isSecretPath(filePath)) {
    res.status(400).json({ error: SECRET_MESSAGE });
    return;
  }
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'write');
    const project = await prisma.project.findUnique({ where: { id }, include: { files: true } });
    if (!project) { res.status(404).json({ error: 'Project not found.' }); return; }
    const files = savedFiles(project.files);
    if (!ownsPath(files, filePath)) { res.status(400).json({ error: 'That file is not in this project.' }); return; }
    if (!languageForFilename(filePath)) { res.status(400).json({ error: EDITS_ONLY_MESSAGE }); return; }
    const fileId = files.find(file => file.path === filePath)?.id;
    if (typeof fileId !== 'string') { res.status(400).json({ error: 'That file is not in this project.' }); return; }
    await prisma.projectFile.update({ where: { id: fileId }, data: { content } });
    await prisma.project.update({
      where: { id: project.id },
      data: { chat: markSuggestion(project.chat, filePath, 'applied') as Prisma.InputJsonValue },
    });
    res.json({ path: filePath, content, message: `Edit applied to ${filePath}.` });
  } catch (error) { respondError(res, error, 'Unable to save the file.'); }
});

router.post('/projects/:id/files/dismiss', requireAuth, async (req: AuthenticatedRequest, res) => {
  const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
  if (!filePath) { res.status(400).json({ error: 'That file is not in this project.' }); return; }
  try {
    const { id } = await getProjectAccess(String(req.params.id), req.user!, 'write');
    const project = await prisma.project.findUnique({ where: { id } });
    if (!project) { res.status(404).json({ error: 'Project not found.' }); return; }
    await prisma.project.update({
      where: { id: project.id },
      data: { chat: markSuggestion(project.chat, filePath, 'dismissed') as Prisma.InputJsonValue },
    });
    res.json({ message: 'Suggestion dismissed.' });
  } catch (error) { respondError(res, error, 'Unable to dismiss the suggestion.'); }
});

export default router;
