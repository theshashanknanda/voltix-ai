import { Router } from 'express';
import requireAuth, { AuthenticatedRequest } from '../middleware/requireAuth';

const router = Router();

router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

export default router;
