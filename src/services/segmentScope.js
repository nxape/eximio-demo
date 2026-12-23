import db from '../db/connection.js';
import { effectiveMonthSql } from './dateUtils.js';
import { contableSql, reservadoSql } from './contableFilter.js';
export function personalSegment(uid) {
  return {
    kind: 'personal',
    uid,
  };
}
export function fundSegment(planId) {
  return {
    kind: 'fund',
    planId,
  };
}
export function globalSegment(uid) {
  return {
    kind: 'global',
    uid,
  };
}
export function isMember(userId, planId) {
  if (!planId) return false;
  return !!db.prepare('SELECT 1 FROM budget_members WHERE user_id = ? AND budget_plan_id = ?').get(userId, planId);
}
export function memberUserIds(planId) {
  return db
    .prepare('SELECT user_id FROM budget_members WHERE budget_plan_id = ?')
    .all(planId)
    .map((r) => r.user_id);
}
export function allocationFor(userId, planId, monthKey) {
  const override = db
    .prepare(
      `
    SELECT amount_ars FROM income_allocations
    WHERE user_id = ? AND budget_plan_id = ? AND month_key = ?
  `,
    )
    .get(userId, planId, monthKey);
  if (override) return override.amount_ars;
  const tmpl = db
    .prepare(
      `
    SELECT amount_ars FROM income_allocations
    WHERE user_id = ? AND budget_plan_id = ? AND month_key IS NULL
  `,
    )
    .get(userId, planId);
  return tmpl ? tmpl.amount_ars : 0;
}
export function userIncomeForMonth(userId, monthKey) {
  return db
    .prepare(
      `
    SELECT COALESCE(SUM(amount_ars),0) AS s FROM incomes
    WHERE owner_id = ? AND month_key = ?
  `,
    )
    .get(userId, monthKey).s;
}
export function userAllocatedOut(userId, monthKey) {
  const rows = db
    .prepare(
      `
    SELECT budget_plan_id FROM income_allocations WHERE user_id = ?
  `,
    )
    .all(userId);
  const planIds = [...new Set(rows.map((r) => r.budget_plan_id))];
  let sum = 0;
  for (const pid of planIds) sum += allocationFor(userId, pid, monthKey);
  return sum;
}
export function memberRecurrentFundIds(uid) {
  return db
    .prepare(
      `
    SELECT bm.budget_plan_id AS id
    FROM budget_members bm
    JOIN budget_plans bp ON bp.id = bm.budget_plan_id
    WHERE bm.user_id = ? AND bp.type != 'proyecto'
    ORDER BY bp.name ASC
  `,
    )
    .all(uid)
    .map((r) => r.id);
}
export function resolveSegment(query, uid) {
  const raw = query?.budget_plan_id ?? query?.plan_id;
  if (raw === 'none') return personalSegment(uid);
  if (raw === undefined || raw === null) return globalSegment(uid);
  const id = Number(raw);
  if (Number.isInteger(id) && id > 0 && isMember(uid, id)) return fundSegment(id);
  return globalSegment(uid);
}
export function segmentFilterSql(segment, alias = '') {
  const p = alias ? alias + '.' : '';
  if (segment.kind === 'personal') {
    return {
      clause: `(${p}budget_plan_id IS NULL AND ${p}owner_id = ?)`,
      params: [segment.uid],
    };
  }
  if (segment.kind === 'fund') {
    return {
      clause: `(${p}budget_plan_id = ?)`,
      params: [segment.planId],
    };
  }
  const ids = memberRecurrentFundIds(segment.uid);
  const ph = ids.map(() => '?').join(',') || '0';
  return {
    clause: `((${p}budget_plan_id IS NULL AND ${p}owner_id = ?) OR ${p}budget_plan_id IN (${ph}))`,
    params: [segment.uid, ...ids],
  };
}
export function ingresosDelMes(segment, monthKey) {
  if (segment.kind === 'personal') {
    return userIncomeForMonth(segment.uid, monthKey) - userAllocatedOut(segment.uid, monthKey);
  }
  if (segment.kind === 'fund') {
    let total = 0;
    for (const uid of memberUserIds(segment.planId)) total += allocationFor(uid, segment.planId, monthKey);
    return total;
  }
  let total = ingresosDelMes(personalSegment(segment.uid), monthKey);
  for (const pid of memberRecurrentFundIds(segment.uid)) {
    total += ingresosDelMes(fundSegment(pid), monthKey);
  }
  return total;
}
export function gastosTotalsDelMes(segment, monthKey) {
  const sf = segmentFilterSql(segment, '');
  const acc = db
    .prepare(
      `
    SELECT COALESCE(SUM(amount_ars),0) AS total_ars,
           COALESCE(SUM(amount_usd),0) AS total_usd,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN origin_currency = 'USD' THEN amount_usd ELSE 0 END),0) AS total_usd_origen,
           COALESCE(SUM(CASE WHEN origin_currency = 'USD' THEN 1 ELSE 0 END),0) AS count_usd_origen
    FROM transactions
    WHERE ${contableSql()}
      AND ${effectiveMonthSql('')} = ?
      AND ${sf.clause}
  `,
    )
    .get(monthKey, ...sf.params);
  return sumarVirtuales(acc, virtualesDelSegmento(segment, monthKey));
}
export function sumarVirtuales(acc, virtuales) {
  for (const v of virtuales) {
    acc.total_ars += v.amount_ars;
    acc.total_usd += v.amount_usd ?? 0;
    acc.count += 1;
    if (v.origin_currency === 'USD') {
      acc.total_usd_origen += v.amount_usd;
      acc.count_usd_origen += 1;
    }
  }
  return acc;
}
export function gastoEnCuentaDelMes(segment, monthKey) {
  const sf = segmentFilterSql(segment, 't');
  return db
    .prepare(
      `
    SELECT COALESCE(SUM(t.amount_ars),0) AS s
    FROM transactions t
    JOIN payment_methods pm ON pm.id = t.payment_method_id
    WHERE ${contableSql('t')}
      AND pm.type IN ('efectivo','debito')
      AND ${effectiveMonthSql('t')} = ?
      AND ${sf.clause}
  `,
    )
    .get(monthKey, ...sf.params).s;
}
function deudaCierreWhereSql(segment, cardOwnerUid, monthKey, ownerOp = '=') {
  if (ownerOp !== '=' && ownerOp !== '<>') throw new Error(`deudaCierreWhereSql: ownerOp inválido (${ownerOp})`);
  const sf = segmentFilterSql(segment, 't');
  return {
    where: `pm.user_id ${ownerOp} ?
      AND pm.type IN ('credito','prestamo')
      AND ${effectiveMonthSql('t')} = ?
      AND ${mesTarjetaNoPagadaSql('t')}
      AND ${sf.clause}`,
    params: [cardOwnerUid, monthKey, ...sf.params],
  };
}
export function mesTarjetaNoPagadaSql(alias = 't') {
  const eff = effectiveMonthSql(alias);
  return `NOT EXISTS (SELECT 1 FROM card_monthly_status cms_pagado
      WHERE cms_pagado.payment_method_id = ${alias}.payment_method_id AND cms_pagado.is_paid = 1
        AND cms_pagado.year = CAST(substr(${eff},1,4) AS INTEGER) AND cms_pagado.month = CAST(substr(${eff},6,2) AS INTEGER))`;
}
export function deudaCierreDelMes(segment, cardOwnerUid, monthKey) {
  const w = deudaCierreWhereSql(segment, cardOwnerUid, monthKey);
  return db
    .prepare(
      `
    SELECT COALESCE(SUM(t.amount_ars),0) AS total_ars,
           COALESCE(SUM(CASE WHEN COALESCE(t.origin_currency,'ARS') <> 'USD' THEN t.amount_ars ELSE 0 END),0) AS solo_ars,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN t.amount_usd ELSE 0 END),0) AS total_usd,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN 1 ELSE 0 END),0) AS count_usd
    FROM transactions t
    JOIN payment_methods pm ON pm.id = t.payment_method_id
    WHERE ${contableSql('t')}
      AND ${w.where}
  `,
    )
    .get(...w.params);
}
export function deudaCierrePorMetodoDelMes(segment, cardOwnerUid, monthKey) {
  const w = deudaCierreWhereSql(segment, cardOwnerUid, monthKey);
  return db
    .prepare(
      `
    SELECT t.payment_method_id, pm.type, pm.network, pm.issuer, pm.last4,
           pm.user_id, u.display_name AS owner_name,
           COALESCE(SUM(t.amount_ars),0) AS total_ars_raw,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN COALESCE(t.origin_currency,'ARS') <> 'USD' THEN t.amount_ars ELSE 0 END),0) AS solo_ars_raw,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN t.amount_usd ELSE 0 END),0) AS total_usd_raw,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN 1 ELSE 0 END),0) AS count_usd
    FROM transactions t
    JOIN payment_methods pm ON pm.id = t.payment_method_id
    JOIN users u ON u.id = pm.user_id
    WHERE ${contableSql('t')}
      AND ${w.where}
    GROUP BY t.payment_method_id
    HAVING SUM(t.amount_ars) > 0
    ORDER BY t.payment_method_id ASC
  `,
    )
    .all(...w.params);
}
export function creditoOtrosDelMes(segment, viewerUid, monthKey) {
  const w = deudaCierreWhereSql(segment, viewerUid, monthKey, '<>');
  const total = db
    .prepare(
      `
    SELECT COALESCE(SUM(t.amount_ars),0) AS total_ars,
           COALESCE(SUM(CASE WHEN COALESCE(t.origin_currency,'ARS') <> 'USD' THEN t.amount_ars ELSE 0 END),0) AS solo_ars,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN t.amount_usd ELSE 0 END),0) AS total_usd,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN 1 ELSE 0 END),0) AS count_usd
    FROM transactions t
    JOIN payment_methods pm ON pm.id = t.payment_method_id
    WHERE ${contableSql('t')}
      AND ${w.where}
  `,
    )
    .get(...w.params);
  const planId = segment.kind === 'fund' ? segment.planId : null;
  const rows = db
    .prepare(
      `
    SELECT pm.user_id, u.display_name,
           COALESCE(SUM(t.amount_ars),0) AS total_ars_raw,
           COALESCE(SUM(CASE WHEN COALESCE(t.origin_currency,'ARS') <> 'USD' THEN t.amount_ars ELSE 0 END),0) AS solo_ars_raw,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN t.amount_usd ELSE 0 END),0) AS total_usd_raw,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN t.origin_currency = 'USD' THEN 1 ELSE 0 END),0) AS count_usd
    FROM transactions t
    JOIN payment_methods pm ON pm.id = t.payment_method_id
    JOIN users u ON u.id = pm.user_id
    WHERE ${contableSql('t')}
      AND ${w.where}
    GROUP BY pm.user_id
    ORDER BY pm.user_id ASC
  `,
    )
    .all(...w.params);
  const isMemberOf = (userId) => (planId == null ? null : isMember(userId, planId));
  return {
    total,
    by_owner: rows.map((r) => ({
      ...r,
      is_member: isMemberOf(r.user_id),
    })),
  };
}
export function tarjetasPagadasDelMes(segment, monthKey) {
  const sf = segmentFilterSql(segment, 't');
  return db
    .prepare(
      `
    SELECT COALESCE(SUM(t.amount_ars),0) AS s
    FROM transactions t
    JOIN payment_methods pm ON pm.id = t.payment_method_id
    WHERE ${contableSql('t')}
      AND pm.type IN ('credito','prestamo')
      AND NOT ${mesTarjetaNoPagadaSql('t')}
      AND ${effectiveMonthSql('t')} = ?
      AND ${sf.clause}
  `,
    )
    .get(monthKey, ...sf.params).s;
}
export function cotizacionDelMes(monthKey) {
  const fin = `${monthKey}-31`;
  const r =
    db
      .prepare('SELECT blue_avg FROM dollar_rates WHERE date <= ? AND blue_avg > 0 ORDER BY date DESC LIMIT 1')
      .get(fin) ??
    db.prepare('SELECT blue_avg FROM dollar_rates WHERE date > ? AND blue_avg > 0 ORDER BY date ASC LIMIT 1').get(fin);
  return r ? r.blue_avg : null;
}
export function montoArsDeRegla(rule, monthKey) {
  if (rule.currency !== 'USD') return rule.amount;
  const rate = cotizacionDelMes(monthKey);
  return rate == null ? null : Math.round(rule.amount * rate * 100) / 100;
}
export function instanciasVirtualesDelMes(segment, monthKey) {
  if (segment.kind === 'global') throw new Error('instanciasVirtualesDelMes: Global se suma por segmento');
  const sf = segmentFilterSql(segment, 'r');
  return db
    .prepare(
      `
    SELECT r.*
    FROM recurring_rules r
    WHERE ${sf.clause}
      AND r.from_period <= ? AND r.until_period >= ?
      AND NOT EXISTS (SELECT 1 FROM transactions t
                       WHERE t.recurring_rule_id = r.id AND t.recurring_period = ?)
    ORDER BY r.id
  `,
    )
    .all(...sf.params, monthKey, monthKey, monthKey)
    .map((r) => ({
      ...r,
      amount_ars: montoArsDeRegla(r, monthKey),
    }));
}
export function virtualesDelSegmento(segment, monthKey) {
  const segs =
    segment.kind === 'global'
      ? [personalSegment(segment.uid), ...memberRecurrentFundIds(segment.uid).map((id) => fundSegment(id))]
      : [segment];
  return segs
    .flatMap((sg) => instanciasVirtualesDelMes(sg, monthKey))
    .map((r) => ({
      rule_id: r.id,
      period: monthKey,
      owner_id: r.owner_id,
      budget_plan_id: r.budget_plan_id,
      description: r.description,
      category_id: r.category_id,
      amount_ars: r.amount_ars ?? 0,
      amount_usd: r.currency === 'USD' ? r.amount : null,
      origin_currency: r.currency === 'USD' ? 'USD' : 'ARS',
      until_period: r.until_period,
      status: r.status,
      sin_cotizacion: r.amount_ars == null,
    }));
}
export function reservadoDelMes(segment, monthKey) {
  const sf = segmentFilterSql(segment, '');
  const acc = db
    .prepare(
      `
    SELECT COALESCE(SUM(amount_ars),0) AS total_ars,
           COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN origin_currency = 'USD' THEN amount_usd ELSE 0 END),0) AS total_usd_origen,
           COALESCE(SUM(CASE WHEN origin_currency = 'USD' THEN 1 ELSE 0 END),0) AS count_usd_origen
    FROM transactions
    WHERE ${contableSql()} AND ${reservadoSql()}
      AND ${effectiveMonthSql('')} = ?
      AND ${sf.clause}
  `,
    )
    .get(monthKey, ...sf.params);
  for (const v of virtualesDelSegmento(segment, monthKey)) {
    acc.total_ars += v.amount_ars;
    acc.count += 1;
    if (v.origin_currency === 'USD') {
      acc.total_usd_origen += v.amount_usd;
      acc.count_usd_origen += 1;
    }
  }
  return acc;
}
export function reservadoPorPersonaDelMes(segment, monthKey) {
  const sf = segmentFilterSql(segment, 't');
  const rows = db
    .prepare(
      `
    SELECT t.owner_id AS user_id, COALESCE(SUM(t.amount_ars),0) AS total_ars, COUNT(*) AS count
    FROM transactions t
    WHERE ${contableSql('t')} AND ${reservadoSql('t')}
      AND ${effectiveMonthSql('t')} = ?
      AND ${sf.clause}
    GROUP BY t.owner_id
  `,
    )
    .all(monthKey, ...sf.params);
  const porId = new Map(
    rows.map((r) => [
      r.user_id,
      {
        ...r,
      },
    ]),
  );
  for (const v of virtualesDelSegmento(segment, monthKey)) {
    const r = porId.get(v.owner_id) ?? {
      user_id: v.owner_id,
      total_ars: 0,
      count: 0,
    };
    r.total_ars += v.amount_ars;
    r.count += 1;
    porId.set(v.owner_id, r);
  }
  const nombre = db.prepare('SELECT display_name FROM users WHERE id = ?');
  return [...porId.values()]
    .map((r) => ({
      user_id: r.user_id,
      display_name: nombre.get(r.user_id)?.display_name ?? String(r.user_id),
      total_ars: r.total_ars,
      count: r.count,
    }))
    .sort((a, b) => b.total_ars - a.total_ars || a.user_id - b.user_id);
}
export function reservadoVencido(segment, mesActualKey) {
  if (segment.kind === 'global') {
    const acc = reservadoVencido(personalSegment(segment.uid), mesActualKey);
    for (const pid of memberRecurrentFundIds(segment.uid)) {
      const f = reservadoVencido(fundSegment(pid), mesActualKey);
      acc.count += f.count;
      acc.total_ars += f.total_ars;
      if (f.latest_period && (!acc.latest_period || f.latest_period > acc.latest_period))
        acc.latest_period = f.latest_period;
    }
    return acc;
  }
  const sf = segmentFilterSql(segment, '');
  const acc = db
    .prepare(
      `
    SELECT COUNT(*) AS count, COALESCE(SUM(amount_ars),0) AS total_ars,
           MAX(${effectiveMonthSql('')}) AS latest_period
    FROM transactions
    WHERE ${contableSql()} AND ${reservadoSql()}
      AND ${effectiveMonthSql('')} < ?
      AND ${sf.clause}
  `,
    )
    .get(mesActualKey, ...sf.params);
  for (const v of instanciasVirtualesVencidas(segment, mesActualKey)) {
    acc.count += 1;
    acc.total_ars += v.amount_ars ?? 0;
    if (!acc.latest_period || v.period > acc.latest_period) acc.latest_period = v.period;
  }
  return acc;
}
export function instanciasVirtualesVencidas(segment, mesActualKey) {
  if (segment.kind === 'global') throw new Error('instanciasVirtualesVencidas: Global se suma por segmento');
  const sf = segmentFilterSql(segment, 'r');
  const reglas = db
    .prepare(`SELECT r.* FROM recurring_rules r WHERE ${sf.clause} AND r.from_period < ? ORDER BY r.id`)
    .all(...sf.params, mesActualKey);
  const cubiertos = db.prepare(
    'SELECT recurring_period AS p FROM transactions WHERE recurring_rule_id = ? AND recurring_period < ?',
  );
  const out = [];
  const sig = (p) => {
    const [y, m] = p.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  };
  for (const r of reglas) {
    const tiene = new Set(cubiertos.all(r.id, mesActualKey).map((x) => x.p));
    for (let p = r.from_period; p <= r.until_period && p < mesActualKey; p = sig(p)) {
      if (!tiene.has(p))
        out.push({
          rule_id: r.id,
          period: p,
          amount_ars: montoArsDeRegla(r, p),
        });
    }
  }
  return out;
}
export function computeSegmentMetrics(segment, uid, monthKey) {
  const ingresos_ars = ingresosDelMes(segment, monthKey);
  const gastos_ars = gastosTotalsDelMes(segment, monthKey).total_ars;
  const gasto_en_cuenta_ars = gastoEnCuentaDelMes(segment, monthKey);
  const reservado_ars = reservadoDelMes(segment, monthKey).total_ars;
  return {
    ingresos_ars,
    gastos_ars,
    disponible_ars: ingresos_ars - gastos_ars,
    gasto_en_cuenta_ars,
    en_cuenta_ars: ingresos_ars - gasto_en_cuenta_ars,
    deuda_cierre: deudaCierreDelMes(segment, uid, monthKey),
    reservado_ars,
  };
}
export function fundByPerson(planId, monthKey) {
  const rows = new Map();
  const members = db
    .prepare(
      `
    SELECT bm.user_id, u.display_name
    FROM budget_members bm JOIN users u ON u.id = bm.user_id
    WHERE bm.budget_plan_id = ?
  `,
    )
    .all(planId);
  for (const m of members) {
    rows.set(m.user_id, {
      user_id: m.user_id,
      display_name: m.display_name,
      ingresos_ars: allocationFor(m.user_id, planId, monthKey),
      gastos_ars: 0,
    });
  }
  const sf = segmentFilterSql(fundSegment(planId), '');
  const gastos = db
    .prepare(
      `
    SELECT owner_id, COALESCE(SUM(amount_ars),0) AS s
    FROM transactions
    WHERE ${contableSql()}
      AND ${effectiveMonthSql('')} = ?
      AND ${sf.clause}
    GROUP BY owner_id
  `,
    )
    .all(monthKey, ...sf.params);
  const porDueno = new Map(
    gastos.map((g) => [
      g.owner_id,
      {
        ...g,
      },
    ]),
  );
  for (const v of virtualesDelSegmento(fundSegment(planId), monthKey)) {
    const g = porDueno.get(v.owner_id) ?? {
      owner_id: v.owner_id,
      s: 0,
    };
    g.s += v.amount_ars;
    porDueno.set(v.owner_id, g);
  }
  for (const g of porDueno.values()) {
    if (!rows.has(g.owner_id)) {
      const u = db.prepare('SELECT display_name FROM users WHERE id = ?').get(g.owner_id);
      rows.set(g.owner_id, {
        user_id: g.owner_id,
        display_name: u ? u.display_name : String(g.owner_id),
        ingresos_ars: allocationFor(g.owner_id, planId, monthKey),
        gastos_ars: 0,
      });
    }
    rows.get(g.owner_id).gastos_ars = g.s;
  }
  return [...rows.values()].sort((a, b) => a.display_name.localeCompare(b.display_name));
}
export function segmentBreakdown(uid, monthKey) {
  const rows = [
    {
      segment_key: 'personal',
      plan_id: null,
      name: 'Personal',
      is_shared: false,
      member_count: 1,
      ...computeSegmentMetrics(personalSegment(uid), uid, monthKey),
      by_person: null,
    },
  ];
  for (const pid of memberRecurrentFundIds(uid)) {
    const plan = db.prepare('SELECT id, name FROM budget_plans WHERE id = ?').get(pid);
    const memberCount = db.prepare('SELECT COUNT(*) c FROM budget_members WHERE budget_plan_id = ?').get(pid).c;
    rows.push({
      segment_key: `fund:${pid}`,
      plan_id: pid,
      name: plan ? plan.name : String(pid),
      is_shared: memberCount > 1,
      member_count: memberCount,
      ...computeSegmentMetrics(fundSegment(pid), uid, monthKey),
      by_person: memberCount > 1 ? fundByPerson(pid, monthKey) : null,
    });
  }
  return rows;
}
