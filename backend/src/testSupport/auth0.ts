// Route suites stub the Auth0 gate; auth.test.ts covers the real middleware.
jest.mock('../middleware/requireAuth', () => ({
  __esModule: true,
  default: (req: import('express').Request & { user?: object }, res: import('express').Response, next: () => void) => {
    if (req.headers.authorization !== 'Bearer test-token') {
      res.status(401).json({ error: 'Unauthorized. Please login again.' });
      return;
    }
    req.user = { id: 'test-user', email: 'test@example.com' };
    next();
  },
}));

export const authHeader = () => ({ Authorization: 'Bearer test-token' });
