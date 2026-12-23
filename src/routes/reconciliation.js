import { Router } from 'express';
import multer from 'multer';
import { requireAuth } from '../middleware/auth.js';
import { FileExtractError } from '../services/fileExtractor.js';
import { confirmPreviewRows } from '../services/expenseConfirm.js';
import {
  analyze,
  closeReconciliation,
  getReconciliationStatus,
  PeriodError,
} from '../services/reconciliation/index.js';
const router = Router();
router.use(requireAuth);
const FILE_EXTS = ['pdf', 'csv', 'txt'];
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    const ext = (file.originalname.split('.').pop() || '').toLowerCase();
    if (FILE_EXTS.includes(ext) || IMAGE_EXTS.includes(ext)) return cb(null, true);
    cb(new Error('Solo se permiten PDF, CSV o imágenes (PNG/JPG/WEBP)'));
  },
});
function analyzeUpload(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err)
      return res.status(400).json({
        error: err.message,
        code: 'bad_upload',
      });
    next();
  });
}
router.post('/analyze', analyzeUpload, async (req, res, next) => {
  try {
    if (!req.file)
      return res.status(400).json({
        error: 'Archivo requerido',
        code: 'missing_file',
      });
    const paymentMethodId = Number(req.body.payment_method_id);
    if (!paymentMethodId)
      return res.status(400).json({
        error: 'Tarjeta requerida',
        code: 'missing_card',
      });
    const period = req.body.period;
    let answers = {};
    if (req.body.answers) {
      try {
        answers = typeof req.body.answers === 'string' ? JSON.parse(req.body.answers) : req.body.answers;
      } catch (_) {
        answers = {};
      }
    }
    const result = await analyze(
      {
        file: req.file,
        payment_method_id: paymentMethodId,
        period,
        answers,
      },
      req.user.id,
    );
    res.json(result);
  } catch (e) {
    if (e instanceof PeriodError)
      return res.status(400).json({
        error: e.message,
        code: 'invalid_period',
      });
    if (e && e.code === 'card_not_found')
      return res.status(404).json({
        error: e.message,
        code: 'card_not_found',
      });
    if (e && e.code === 'card_mismatch') {
      return res.status(409).json({
        error: e.message,
        code: 'card_mismatch',
        details: e.details,
      });
    }
    if (e instanceof FileExtractError) {
      const status = e.status || 503;
      return res.status(status).json({
        error: e.message,
        code: status === 422 ? 'extract_unreliable' : 'extract_failed',
      });
    }
    next(e);
  }
});
router.post('/confirm', async (req, res, next) => {
  try {
    const { rows, budget_plan_id, payment_method_id, period, statement_total_ars } = req.body || {};
    if (!Array.isArray(rows))
      return res.status(400).json({
        error: 'rows requerido',
      });
    const withFund = budget_plan_id
      ? rows.map((r) =>
          r.budget_plan_id == null
            ? {
                ...r,
                budget_plan_id,
              }
            : r,
        )
      : rows;
    const result = await confirmPreviewRows(withFund, req.user.id);
    if (result.incomplete) {
      return res.status(422).json({
        error: 'Filas incompletas',
        code: 'incomplete_rows',
        rows: result.incomplete,
      });
    }
    if (result.fundError) {
      return res.status(result.fundError.status).json({
        error: result.fundError.error,
        ...(result.fundError.code
          ? {
              code: result.fundError.code,
            }
          : {}),
      });
    }
    if (result.pmError) {
      return res.status(403).json({
        error: result.pmError.error,
        code: result.pmError.code,
        rows: result.pmError.rows,
      });
    }
    let cuadre = null;
    if (payment_method_id && period && statement_total_ars != null) {
      let st;
      try {
        st = getReconciliationStatus(Number(payment_method_id), period, req.user.id);
      } catch (e) {
        if (e?.code !== 'card_not_found') throw e;
      }
      const esperado = st ? Number(statement_total_ars) : NaN;
      const actual = st ? Number(st.current_total_ars) || 0 : 0;
      if (Number.isFinite(esperado)) {
        const delta = Math.round((actual - esperado) * 100) / 100;
        const tolerancia = Math.max(5, Math.abs(esperado) * 0.01);
        cuadre = {
          ok: Math.abs(delta) <= tolerancia,
          esperado_ars: esperado,
          cargado_ars: actual,
          delta_ars: delta,
          faltante: delta < -tolerancia,
        };
      }
    }
    res.json({
      saved: result.saved,
      ids: result.ids,
      skipped_no_rate: result.skipped_no_rate,
      cuadre,
    });
  } catch (e) {
    next(e);
  }
});
router.post('/close', (req, res, next) => {
  try {
    const { payment_method_id, period, statement_total_ars } = req.body || {};
    if (!payment_method_id)
      return res.status(400).json({
        error: 'Tarjeta requerida',
        code: 'missing_card',
      });
    const result = closeReconciliation(
      {
        payment_method_id: Number(payment_method_id),
        period,
        statement_total_ars,
      },
      req.user.id,
    );
    res.json(result);
  } catch (e) {
    if (e instanceof PeriodError)
      return res.status(400).json({
        error: e.message,
        code: 'invalid_period',
      });
    if (e && e.code === 'card_not_found')
      return res.status(404).json({
        error: e.message,
        code: 'card_not_found',
      });
    next(e);
  }
});
router.get('/status', (req, res, next) => {
  try {
    const paymentMethodId = Number(req.query.payment_method_id);
    if (!paymentMethodId)
      return res.status(400).json({
        error: 'Tarjeta requerida',
        code: 'missing_card',
      });
    const status = getReconciliationStatus(paymentMethodId, req.query.period, req.user.id);
    res.json(status);
  } catch (e) {
    if (e instanceof PeriodError)
      return res.status(400).json({
        error: e.message,
        code: 'invalid_period',
      });
    if (e && e.code === 'card_not_found')
      return res.status(404).json({
        error: e.message,
        code: 'card_not_found',
      });
    next(e);
  }
});
export default router;
