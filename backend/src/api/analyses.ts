import { randomBytes } from 'crypto';
import { Router, Response } from 'express';
import { prisma } from '../database/prismaClient';
import requireAuth, { AuthenticatedRequest } from '../middleware/requireAuth';
import { projectFiles } from './projects';
import { containsSecret, SHARE_SECRET_MESSAGE } from '../secrets';

const router = Router();

type CreateAnalysisBody = {
  repositoryUrl?: string;
  explanation?: string;
  projectId?: string;
};

router.get('/analyses', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const analyses = await prisma.analysis.findMany({
      where: { userId: req.user?.id },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        repositoryUrl: true,
        createdAt: true,
        explanation: true,
        userId: true,
      },
    });
    res.json({ analyses });
  } catch (err: unknown) {
    console.error('[DB Error] GET /analyses', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to fetch analyses: ${message}` });
  }
});

/**
 * POST /api/analyses
 * Creates a saved analysis for the current user.
 */
router.post('/analyses', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { repositoryUrl, explanation, projectId } = req.body as CreateAnalysisBody;

  if (!repositoryUrl || !explanation) {
    res.status(400).json({ error: 'repositoryUrl and explanation are required.' });
    return;
  }

  try {
    // Linking another user's project would expose its files via /analyses/:id/files.
    if (projectId && !(await prisma.project.findFirst({ where: { id: String(projectId), userId: req.user!.id }, select: { id: true } }))) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const saved = await prisma.analysis.create({
      data: {
        repositoryUrl,
        explanation,
        userId: req.user?.id || null,
        projectId: projectId ? String(projectId) : null,
      },
    });
    res.status(201).json({ analysis: saved });
  } catch (err: unknown) {
    console.error('[DB Error] POST /analyses', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to save analysis: ${message}` });
  }
});

/**
 * GET /api/analyses/:id
 * Returns a single analysis by ID belonging to the user.
 */
router.get('/analyses/:id', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    const analysis = await prisma.analysis.findFirst({ 
      where: { id: id as string, userId: req.user?.id } 
    });
    if (!analysis) {
      res.status(404).json({ error: 'Analysis not found or unauthorized.' });
      return;
    }
    res.json({ analysis });
  } catch (err: unknown) {
    console.error('[DB Error] GET /analyses/:id', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to fetch analysis: ${message}` });
  }
});

/**
 * DELETE /api/analyses/:id
 * Removes a saved analysis owned by the current user.
 */
router.delete('/analyses/:id', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    const result = await prisma.analysis.deleteMany({
      where: { id: id as string, userId: req.user?.id },
    });

    if (result.count === 0) {
      res.status(404).json({ error: 'Analysis not found or unauthorized.' });
      return;
    }

    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[DB Error] DELETE /analyses/:id', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to delete analysis: ${message}` });
  }
});

/**
 * GET /api/analyses/:id/files
 * Returns the files saved with the analysis's imported project. Never calls GitHub.
 */
router.get('/analyses/:id/files', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    const analysis = await prisma.analysis.findFirst({
      where: { id: id as string, userId: req.user?.id },
      select: { project: { select: { files: projectFiles } } },
    });

    if (!analysis) {
      res.status(404).json({ error: 'Analysis not found or unauthorized.' });
      return;
    }

    res.json({ files: analysis.project?.files ?? [] });
  } catch (err: unknown) {
    console.error('[DB Error] GET /analyses/:id/files', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to fetch analysis files: ${message}` });
  }
});

/**
 * POST /api/analyses/:id/share
 * Creates (or returns the existing) public read-only link token for an owned analysis.
 */
router.post('/analyses/:id/share', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    const analysis = await prisma.analysis.findFirst({
      where: { id: id as string, userId: req.user!.id },
      select: { id: true, explanation: true, shareToken: true },
    });

    if (!analysis) {
      res.status(404).json({ error: 'Analysis not found or unauthorized.' });
      return;
    }
    if (analysis.shareToken) {
      res.json({ shareToken: analysis.shareToken });
      return;
    }
    if (containsSecret(analysis.explanation)) {
      res.status(400).json({ error: SHARE_SECRET_MESSAGE });
      return;
    }

    const updated = await prisma.analysis.update({
      where: { id: analysis.id },
      data: { shareToken: randomBytes(24).toString('base64url') },
      select: { shareToken: true },
    });
    res.json({ shareToken: updated.shareToken });
  } catch (err: unknown) {
    console.error('[DB Error] POST /analyses/:id/share', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to share analysis: ${message}` });
  }
});

/**
 * DELETE /api/analyses/:id/share
 * Revokes the public link for an owned analysis.
 */
router.delete('/analyses/:id/share', requireAuth, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  try {
    const result = await prisma.analysis.updateMany({
      where: { id: id as string, userId: req.user!.id },
      data: { shareToken: null },
    });

    if (result.count === 0) {
      res.status(404).json({ error: 'Analysis not found or unauthorized.' });
      return;
    }

    res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[DB Error] DELETE /analyses/:id/share', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to revoke share link: ${message}` });
  }
});

/**
 * GET /api/shared/analyses/:token
 * Public, read-only view of a shared analysis. Never exposes owner or project ids.
 */
router.get('/shared/analyses/:token', async (req, res: Response): Promise<void> => {
  try {
    const analysis = await prisma.analysis.findUnique({
      where: { shareToken: String(req.params.token) },
      select: { repositoryUrl: true, explanation: true, createdAt: true },
    });

    if (!analysis) {
      res.status(404).json({ error: 'This shared analysis is unavailable.' });
      return;
    }

    res.json({ analysis });
  } catch (err: unknown) {
    console.error('[DB Error] GET /shared/analyses/:token', err);
    const message = err instanceof Error ? err.message : 'Database error';
    res.status(500).json({ error: `Failed to fetch shared analysis: ${message}` });
  }
});

export default router;
