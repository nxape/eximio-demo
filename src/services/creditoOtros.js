import { distributeRoundingResidue } from './deudaCierreRounding.js';
export function presentCreditoOtros(raw, round) {
  const t = raw.total;
  const total = {
    total_ars: round(t.total_ars),
    solo_ars: round(t.solo_ars),
    total_usd: round(t.total_usd, 2),
    count: t.count,
    count_usd: t.count_usd,
  };
  const rows = raw.by_owner
    .filter((r) => r.total_ars_raw !== 0)
    .map((r) => ({
      user_id: r.user_id,
      display_name: r.display_name,
      is_member: r.is_member,
      total_ars: round(r.total_ars_raw),
      solo_ars: round(r.solo_ars_raw),
      solo_ars_raw: r.solo_ars_raw,
      total_usd: round(r.total_usd_raw, 2),
      count: r.count,
      count_usd: r.count_usd,
    }))
    .sort((a, b) => b.total_ars - a.total_ars || a.user_id - b.user_id);
  const by_owner = distributeRoundingResidue(rows, total.solo_ars, {
    amountKey: 'solo_ars',
  })
    .filter((r) => r.solo_ars !== 0 || r.total_usd !== 0)
    .map(({ solo_ars_raw, ...row }) => row);
  return {
    ...total,
    by_owner,
  };
}
export function presentPuente(raw, round) {
  const otros = [...raw.otros]
    .filter((o) => o.total_ars_raw !== 0)
    .sort((a, b) => b.total_ars_raw - a.total_ars_raw || a.user_id - b.user_id)
    .map((o) => ({
      tipo: 'credito_otro',
      user_id: o.user_id,
      display_name: o.display_name,
      is_member: o.is_member,
      ars_raw: o.total_ars_raw,
    }));
  const lineas = [
    {
      tipo: 'tarjetas_propias',
      ars_raw: raw.propias,
    },
    ...otros,
    {
      tipo: 'reservado',
      ars_raw: raw.reservado,
    },
    {
      tipo: 'tarjetas_pagadas',
      ars_raw: raw.pagadas,
    },
  ].map((l, i) => ({
    ...l,
    ars: round(l.ars_raw),
    payment_method_id: i,
  }));
  const brecha_ars = round(raw.brecha);
  const repartidas = distributeRoundingResidue(lineas, brecha_ars, {
    amountKey: 'ars',
  })
    .filter((l) => l.ars !== 0)
    .map(({ ars_raw, payment_method_id, ...l }) => l);
  return {
    brecha_ars,
    lineas: repartidas,
  };
}
