import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import * as fm from '../services/fundMembership.js';
const router = Router();
router.use(requireAuth);
const ID_RE = /^[1-9]\d{0,15}$/;
function sendFundError(res, next, e) {
  if (e instanceof fm.FundError)
    return res.status(e.status).json({
      error: e.code,
      ...e.extra,
    });
  return next(e);
}
router.get('/', (req, res, next) => {
  try {
    res.json(fm.listMyInvitations(req.user.id));
  } catch (e) {
    next(e);
  }
});
router.post('/:id/accept', (req, res, next) => {
  try {
    if (!ID_RE.test(req.params.id))
      return res.status(404).json({
        error: 'not_found',
      });
    res.json(fm.accept(req.user.id, Number(req.params.id)));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
router.post('/:id/reject', (req, res, next) => {
  try {
    if (!ID_RE.test(req.params.id))
      return res.status(404).json({
        error: 'not_found',
      });
    res.json(fm.reject(req.user.id, Number(req.params.id)));
  } catch (e) {
    sendFundError(res, next, e);
  }
});
export default router;
