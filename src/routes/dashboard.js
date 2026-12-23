import { Router } from 'express';
import db from '../db/connection.js';
import { requireAuth } from '../middleware/auth.js';
import { isMember, getPlan, computeFundDashboard, isFundShared } from '../services/budgetPlanService.js';
import {
  resolveSegment,
  segmentFilterSql,
  globalSegment,
  ingresosDelMes,
  gastosTotalsDelMes,
  segmentBreakdown,
  fundByPerson,
  gastoEnCuentaDelMes,
  deudaCierreDelMes,
  deudaCierrePorMetodoDelMes,
  reservadoDelMes,
  reservadoVencido,
  reservadoPorPersonaDelMes,
  virtualesDelSegmento,
  creditoOtrosDelMes,
  tarjetasPagadasDelMes,
} from '../services/segmentScope.js';
import { presentCreditoOtros, presentPuente } from '../services/creditoOtros.js';
import { effectiveMonthSql, isCurrentMonthKey, windowFloorMonthKey } from '../services/dateUtils.js';
import { composeLabel } from '../services/paymentMethodLabel.js';
import { distributeRoundingResidue } from '../services/deudaCierreRounding.js';
import { contableSql } from '../services/contableFilter.js';
function monthProjection(monthKey, totalArs, dayOfMonth, daysInMonth, now) {
  const isCurrentMonth = isCurrentMonthKey(monthKey, now);
  const total = totalArs || 0;
  const projected = isCurrentMonth && total && dayOfMonth ? +((total * daysInMonth) / dayOfMonth).toFixed(0) : total;
  return {
    projected,
    isCurrentMonth,
  };
}
function sqlRound(value, digits = 0) {
  return db.prepare('SELECT ROUND(?, ?) AS r').get(value, digits).r;
}
function segmentName(segment) {
  if (segment.kind === 'fund') {
    const plan = getPlan(segment.planId);
    return plan ? plan.name : String(segment.planId);
  }
  return segment.kind === 'personal' ? 'Personal' : 'Global';
}
function sumarVirtualesPorCategoria(rows, virtuales, { idKey = 'id', extraKey = null } = {}) {
  if (!virtuales.length) return rows;
  const cat = db.prepare('SELECT id, name, color, icon FROM categories WHERE id = ?');
  for (const v of virtuales) {
    const catId = v.category_id ?? null;
    let r = rows.find((x) => (x[idKey] ?? null) === catId && (!extraKey || x[extraKey.key] === extraKey.value));
    if (!r) {
      const c = catId != null ? cat.get(catId) : null;
      r = extraKey
        ? extraKey.nueva(c, catId)
        : {
            id: c ? c.id : null,
            name: c ? c.name : null,
            color: c ? c.color : null,
            icon: c ? c.icon : null,
            total_ars: 0,
            total_usd: 0,
            total_usd_origen: 0,
            count: 0,
          };
      rows.push(r);
    }
    r.total_ars += v.amount_ars;
    if ('total_usd_origen' in r) {
      r.total_usd += v.amount_usd ?? 0;
      if (v.origin_currency === 'USD') r.total_usd_origen += v.amount_usd;
    } else if (v.origin_currency === 'USD') {
      r.total_usd += v.amount_usd;
    }
    if ('count' in r) r.count += 1;
  }
  return rows;
}
function presentReservadoPorPersona(rows, totalRaw, planId) {
  const filas = rows.map((r) => ({
    user_id: r.user_id,
    display_name: r.display_name,
    is_member: planId == null ? null : isMember(r.user_id, planId),
    total_ars: sqlRound(r.total_ars),
    total_ars_raw: r.total_ars,
    count: r.count,
    payment_method_id: r.user_id,
  }));
  return distributeRoundingResidue(filas, sqlRound(totalRaw), {
    amountKey: 'total_ars',
  }).map(({ total_ars_raw, payment_method_id, ...r }) => r);
}
function mesSiguiente(mk) {
  const [y, m] = mk.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
const router = Router();
router.use(requireAuth);
router.get('/summary', (req, res) => {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const month = req.query.month || today.slice(5, 7);
  const year = req.query.year || today.slice(0, 4);
  const uid = req.user.id;
  const m = String(month).padStart(2, '0');
  const monthKey = `${String(year)}-${m}`;
  const segment = resolveSegment(req.query, uid);
  const sf = segmentFilterSql(segment, 't');
  const planId = segment.kind === 'fund' ? segment.planId : null;
  const presupuesto_ars = ingresosDelMes(segment, monthKey);
  const totals = gastosTotalsDelMes(segment, monthKey);
  const gastado_ars = totals.total_ars;
  const reservadoRaw = reservadoDelMes(segment, monthKey);
  const disponible_ars = presupuesto_ars - gastado_ars;
  const ahorro_kpi = {
    ars: disponible_ars,
    is_negativo: disponible_ars < 0,
  };
  const plan = planId ? getPlan(planId) : null;
  const fund = plan ? computeFundDashboard(plan, monthKey, uid) : null;
  const byCategory = db
    .prepare(
      `
    SELECT c.id, c.name, c.color, c.icon,
           COALESCE(SUM(t.amount_ars),0) as total_ars,
           COALESCE(SUM(t.amount_usd),0) as total_usd,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN t.amount_usd ELSE 0 END),0) as total_usd_origen,
           COUNT(*) as count
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE ${contableSql('t')}
      AND ${effectiveMonthSql('t')} = ?
      AND ${sf.clause}
    GROUP BY t.category_id
    ORDER BY total_ars DESC
  `,
    )
    .all(monthKey, ...sf.params);
  sumarVirtualesPorCategoria(byCategory, virtualesDelSegmento(segment, monthKey));
  let otros_fondos = {
    total_ars: 0,
    count: 0,
  };
  if (segment.kind !== 'global') {
    const totalsGlobal = gastosTotalsDelMes(globalSegment(uid), monthKey);
    otros_fondos = {
      total_ars: Math.max(0, (totalsGlobal.total_ars || 0) - (totals.total_ars || 0)),
      count: Math.max(0, (totalsGlobal.count || 0) - (totals.count || 0)),
    };
  }
  const deudaRaw = deudaCierreDelMes(segment, uid, monthKey);
  const deuda_cierre = {
    total_ars: sqlRound(deudaRaw.total_ars),
    count: deudaRaw.count,
    total_usd: sqlRound(deudaRaw.total_usd, 2),
    count_usd: deudaRaw.count_usd,
    solo_ars: sqlRound(deudaRaw.solo_ars),
  };
  const deuda_cierre_breakdown = deudaCierrePorMetodoDelMes(segment, uid, monthKey)
    .map((r) => ({
      payment_method_id: r.payment_method_id,
      type: r.type,
      network: r.network,
      issuer: r.issuer,
      last4: r.last4,
      user_id: r.user_id,
      owner_name: r.owner_name,
      total_ars: sqlRound(r.total_ars_raw),
      count: r.count,
      total_ars_raw: r.total_ars_raw,
      solo_ars: sqlRound(r.solo_ars_raw),
      solo_ars_raw: r.solo_ars_raw,
      total_usd: sqlRound(r.total_usd_raw, 2),
      count_usd: r.count_usd,
    }))
    .sort((a, b) => b.total_ars - a.total_ars || b.payment_method_id - a.payment_method_id);
  const breakdown = distributeRoundingResidue(deuda_cierre_breakdown, deuda_cierre.solo_ars, {
    amountKey: 'solo_ars',
  }).map((row) => {
    delete row.total_ars_raw;
    delete row.solo_ars_raw;
    let label = composeLabel(row);
    if (row.user_id !== uid && row.owner_name) label += ' · ' + row.owner_name;
    return {
      ...row,
      label,
    };
  });
  const gasto_ya_salido_ars = gastoEnCuentaDelMes(segment, monthKey);
  const creditoOtrosRaw = creditoOtrosDelMes(segment, uid, monthKey);
  const credito_otros = presentCreditoOtros(creditoOtrosRaw, sqlRound);
  const disponible_real_ars = presupuesto_ars - gasto_ya_salido_ars;
  const tarjetas_pagadas_ars = tarjetasPagadasDelMes(segment, monthKey);
  const disponible_real = {
    gasto_ya_salido_ars,
    disponible_ars: disponible_real_ars,
    tarjetas_pagadas_ars,
    puente: presentPuente(
      {
        brecha: disponible_real_ars - disponible_ars,
        propias: deudaRaw.total_ars,
        otros: creditoOtrosRaw.by_owner,
        reservado: reservadoRaw.total_ars,
        pagadas: tarjetas_pagadas_ars,
      },
      sqlRound,
    ),
  };
  const reservado = {
    total_ars: reservadoRaw.total_ars,
    count: reservadoRaw.count,
    total_usd_origen: reservadoRaw.total_usd_origen,
    count_usd_origen: reservadoRaw.count_usd_origen,
    by_person: presentReservadoPorPersona(reservadoPorPersonaDelMes(segment, monthKey), reservadoRaw.total_ars, planId),
  };
  const reservado_vencido = reservadoVencido(segment, today.slice(0, 7));
  const dayOfMonth = Number(today.slice(8, 10));
  const daysInMonth = new Date(Number(year), Number(month), 0).getDate();
  const { projected: projectedSpend, isCurrentMonth } = monthProjection(
    monthKey,
    totals.total_ars,
    dayOfMonth,
    daysInMonth,
    now,
  );
  const categoriesWithBudget = byCategory.map((c) => ({
    ...c,
    budget_ars: null,
    budget_pct: null,
  }));
  const segmentInfo = {
    kind: segment.kind,
    plan_id: planId,
    name: segmentName(segment),
  };
  let breakdown_by_segment;
  if (segment.kind === 'global') {
    const segRows = segmentBreakdown(uid, monthKey);
    const deudaRows = segRows.map((r) => ({
      solo_ars: Math.round(r.deuda_cierre.solo_ars),
      solo_ars_raw: r.deuda_cierre.solo_ars,
    }));
    const adjusted = distributeRoundingResidue(deudaRows, deuda_cierre.solo_ars, {
      amountKey: 'solo_ars',
    });
    breakdown_by_segment = segRows.map((r, i) => ({
      ...r,
      deuda_cierre: {
        total_ars: Math.round(r.deuda_cierre.total_ars),
        solo_ars: adjusted[i].solo_ars,
        total_usd: Math.round(r.deuda_cierre.total_usd * 100) / 100,
        count: r.deuda_cierre.count,
      },
    }));
  }
  let by_person;
  if (segment.kind === 'fund' && isFundShared(planId)) {
    by_person = fundByPerson(planId, monthKey);
  }
  res.json({
    month: Number(month),
    year: Number(year),
    plan_id: planId || null,
    presupuesto_ars,
    gastado_ars,
    disponible_ars,
    fund,
    totals,
    byCategory: categoriesWithBudget,
    otros_fondos,
    deuda_cierre: {
      ...deuda_cierre,
      breakdown,
    },
    disponible_real,
    ahorro_kpi,
    segment: segmentInfo,
    ...(breakdown_by_segment
      ? {
          breakdown_by_segment,
        }
      : {}),
    ...(by_person
      ? {
          by_person,
        }
      : {}),
    reservado,
    reservado_vencido,
    credito_otros,
    projectedSpend,
    is_current_month: isCurrentMonth,
    dayOfMonth,
    daysInMonth,
  });
});
router.get('/fund/:planId', (req, res, next) => {
  try {
    const planId = Number(req.params.planId);
    if (!isMember(req.user.id, planId))
      return res.status(403).json({
        error: 'No sos miembro de este fondo',
      });
    const plan = getPlan(planId);
    if (!plan)
      return res.status(404).json({
        error: 'Fondo no encontrado',
      });
    const today = new Date().toISOString().slice(0, 10);
    const m = String(req.query.month || today.slice(5, 7)).padStart(2, '0');
    const y = String(req.query.year || today.slice(0, 4));
    const monthKey = `${y}-${m}`;
    const dash = computeFundDashboard(plan, monthKey, req.user.id);
    res.json({
      plan,
      ...dash,
    });
  } catch (e) {
    next(e);
  }
});
router.get('/trends', (req, res) => {
  const uid = req.user.id;
  const months = Math.min(Number(req.query.months || 12), 24);
  const segment = resolveSegment(req.query, uid);
  const sf = segmentFilterSql(segment, 't');
  const windowFloor = windowFloorMonthKey(months);
  const rows = db
    .prepare(
      `
    SELECT ${effectiveMonthSql('t')} as month_key, t.category_id AS category_id,
           c.name as category, c.color,
           COALESCE(SUM(amount_ars),0) as total_ars,
           COALESCE(SUM(CASE WHEN origin_currency = 'USD' THEN amount_usd ELSE 0 END),0) as total_usd
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE ${contableSql('t')}
      AND ${effectiveMonthSql('t')} >= ?
      AND ${sf.clause}
    GROUP BY month_key, t.category_id
    ORDER BY month_key, total_ars DESC
  `,
    )
    .all(windowFloor, ...sf.params);
  const hasta = new Date().toISOString().slice(0, 7);
  for (let mk = windowFloor; mk <= hasta; mk = mesSiguiente(mk)) {
    const virtuales = virtualesDelSegmento(segment, mk);
    if (!virtuales.length) continue;
    const delMes = rows.filter((r) => r.month_key === mk);
    sumarVirtualesPorCategoria(delMes, virtuales, {
      idKey: 'category_id',
      extraKey: {
        key: 'month_key',
        value: mk,
        nueva: (c, catId) => ({
          month_key: mk,
          category_id: catId,
          category: c ? c.name : null,
          color: c ? c.color : null,
          total_ars: 0,
          total_usd: 0,
        }),
      },
    });
    for (const r of delMes) if (!rows.includes(r)) rows.push(r);
  }
  rows.sort((a, b) => (a.month_key < b.month_key ? -1 : a.month_key > b.month_key ? 1 : b.total_ars - a.total_ars));
  res.json(rows.map(({ category_id, ...r }) => r));
});
router.get('/pace', (req, res) => {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const month = req.query.month || today.slice(5, 7);
  const year = req.query.year || today.slice(0, 4);
  const uid = req.user.id;
  const m = String(month).padStart(2, '0');
  const monthKey = `${String(year)}-${m}`;
  const segment = resolveSegment(req.query, uid);
  const { total_ars } = gastosTotalsDelMes(segment, monthKey);
  const dayOfMonth = Number(today.slice(8, 10));
  const daysInMonth = new Date(Number(year), Number(month), 0).getDate();
  const { projected: projectedSpend, isCurrentMonth } = monthProjection(
    monthKey,
    total_ars,
    dayOfMonth,
    daysInMonth,
    now,
  );
  res.json({
    total_ars_so_far: total_ars || 0,
    projected_month_total: projectedSpend,
    is_current_month: isCurrentMonth,
    day: dayOfMonth,
    days_in_month: daysInMonth,
  });
});
export default router;
