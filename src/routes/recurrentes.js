import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  RecurrenteError,
  listarReglas,
  getRule,
  assertPuedeGestionar,
  crearRegla,
  editarRegla,
  cortarRegla,
  reanudarRegla,
  partirRegla,
  editarMes,
  descartarMes,
  restaurarMes,
  candidatosDelMes,
  pagarMes,
  assertReglaYMes,
} from '../services/recurringRules.js';
import { PagoError, fechaDePago, validarPago } from '../services/reservadoPago.js';
import { getRateForDate } from '../services/dolarService.js';
const router = Router();
router.use(requireAuth);
const h = (fn) => async (req, res, next) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined) res.json(out);
  } catch (e) {
    if (e instanceof RecurrenteError || e instanceof PagoError)
      return res.status(e.status).json({
        error: e.message,
        code: e.code,
      });
    next(e);
  }
};
const idParam = (req) => Number(req.params.id);
const planParam = (q) => (q.plan_id == null || q.plan_id === '' || q.plan_id === 'none' ? null : Number(q.plan_id));
router.get(
  '/',
  h((req) => ({
    data: listarReglas(req.user.id, planParam(req.query)),
  })),
);
router.post(
  '/candidatos',
  h((req) => {
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const planId = b.plan_id == null || b.plan_id === '' || b.plan_id === 'none' ? null : Number(b.plan_id);
    return {
      data: candidatosDelMes(req.user.id, {
        planId,
        period: typeof b.period === 'string' ? b.period : '',
        amount: Number(b.amount),
        currency: b.currency === 'USD' ? 'USD' : 'ARS',
        categoryId:
          b.category_id == null || b.category_id === '' || b.category_id === 'none' ? null : Number(b.category_id),
        description: typeof b.description === 'string' ? b.description : '',
      }),
    };
  }),
);
router.get('/candidatos', (req, res) => {
  res.set('Allow', 'POST').status(405).json({
    error: 'Usa POST /api/recurrentes/candidatos.',
    code: 'metodo_no_permitido',
  });
});
router.get(
  '/:id',
  h((req) => assertPuedeGestionar(req.user.id, getRule(idParam(req)))),
);
router.post(
  '/',
  h((req, res) => {
    res.status(201).json(crearRegla(req.user.id, req.body || {}));
  }),
);
router.patch(
  '/:id',
  h((req) => editarRegla(req.user.id, idParam(req), req.body || {})),
);
router.post(
  '/:id/pausar',
  h((req) => cortarRegla(req.user.id, idParam(req), req.body || {}, 'pausada')),
);
router.post(
  '/:id/terminar',
  h((req) => cortarRegla(req.user.id, idParam(req), req.body || {}, 'cerrada')),
);
router.post(
  '/:id/reanudar',
  h((req, res) => {
    res.status(201).json(reanudarRegla(req.user.id, idParam(req), req.body || {}));
  }),
);
router.post(
  '/:id/desde',
  h((req, res) => {
    res.status(201).json(partirRegla(req.user.id, idParam(req), req.body || {}));
  }),
);
router.put(
  '/:id/meses/:period',
  h((req) => editarMes(req.user.id, idParam(req), req.params.period, req.body || {})),
);
router.delete(
  '/:id/meses/:period',
  h((req) => descartarMes(req.user.id, idParam(req), req.params.period)),
);
router.post(
  '/:id/meses/:period/pagar',
  h(async (req) => {
    const uid = req.user.id;
    const body = req.body || {};
    const rule = assertReglaYMes(uid, idParam(req), req.params.period);
    validarPago(
      {
        settlement_status: 'pagado',
        payment_method_id: null,
        budget_plan_id: rule.budget_plan_id,
      },
      uid,
      body,
    );
    const rate = await getRateForDate(fechaDePago(body));
    return pagarMes(uid, idParam(req), req.params.period, body, rate);
  }),
);
router.post(
  '/:id/meses/:period/restaurar',
  h(
    (req) =>
      restaurarMes(req.user.id, idParam(req), req.params.period) ?? {
        virtual: true,
      },
  ),
);
export default router;
