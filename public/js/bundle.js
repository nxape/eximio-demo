const state = {
  token: localStorage.getItem('bt_token'),
  user: JSON.parse(localStorage.getItem('bt_user') || 'null'),
  currentPage: null,
  pendingTxFilters: null,
  pendingMoreSection: null,
};
const REAUTH_GUARD_MS = 30000;
let reauthPromise = null;
let lastReauthAt = 0;
function clearLocalSession() {
  try {
    localStorage.removeItem('bt_token');
    localStorage.removeItem('bt_user');
  } catch (_) {}
  state.token = null;
  state.user = null;
}
async function handleUnauthorized(sentToken) {
  if (state.token && state.token !== sentToken) return;
  if (state.token === sentToken) clearLocalSession();
  await reauth();
}
function reauth() {
  if (reauthPromise) return reauthPromise;
  const now = Date.now();
  if (lastReauthAt && now - lastReauthAt < REAUTH_GUARD_MS) {
    signInFailed();
    return Promise.resolve(false);
  }
  lastReauthAt = now;
  reauthPromise = tryAutoLogin().finally(() => {
    reauthPromise = null;
  });
  return reauthPromise;
}
function afterSignIn() {
  if (document.getElementById('app').classList.contains('hidden')) {
    showApp();
    return;
  }
  const page = state.currentPage || initialPageFromHash();
  state.currentPage = null;
  navigateTo(page);
}
function signInFailed() {
  showSignInProblem();
}
async function api(path, opts = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(opts.headers || {}),
  };
  const sentToken = state.token;
  if (sentToken) headers['Authorization'] = 'Bearer ' + sentToken;
  const res = await fetch('/api' + path, {
    ...opts,
    headers,
  });
  if (res.status === 401) {
    await handleUnauthorized(sentToken);
    return null;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({
      error: res.statusText,
    }));
    const err = new Error(body.error || 'Error ' + res.status);
    err.code = body.code || null;
    err.httpStatus = res.status;
    err.body = body;
    throw err;
  }
  if (res.status === 204) return null;
  return res.json();
}
function isReauthError(e) {
  return !!(e && e.code === 'reauth' && e.httpStatus === 401);
}
async function apiUpload(path, formData) {
  const sentToken = state.token;
  const res = await fetch('/api' + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + sentToken,
    },
    body: formData,
  });
  if (res.status === 401) {
    await handleUnauthorized(sentToken);
    const err = new Error('Error 401');
    err.code = 'reauth';
    err.httpStatus = 401;
    throw err;
  }
  if (!res.ok) {
    const e = await res.json().catch(() => ({
      error: res.statusText,
    }));
    const err = new Error(e.error || 'Error ' + res.status);
    err.code = e.code || null;
    err.httpStatus = res.status;
    throw err;
  }
  return res.json();
}
const PM_TYPE_LABELS = {
  efectivo: 'Efectivo',
  credito: 'Crédito',
  debito: 'Débito',
  prestamo: 'Préstamo',
};
const PM_TYPE_ICONS = {
  efectivo: '💵',
  credito: '💳',
  debito: '💳',
  prestamo: '🤝',
};
const PM_TYPES_WITH_NETWORK = ['credito'];
const PM_NETWORKS = ['visa', 'master', 'otros'];
const PM_NETWORK_LABELS = {
  visa: 'Visa',
  master: 'Master',
  otros: 'Otros',
};
const PM_TYPES_ALTA = ['credito', 'debito', 'efectivo'];
const PM_OPTION_NEW = '__new__';
const SIN_CAT = 0;
function paymentChipHtml(payment, escFn) {
  if (!payment || !payment.type) return '';
  const icon = PM_TYPE_ICONS[payment.type] || '💳';
  const owned = state.user == null || payment.owner_id === state.user.id;
  let base = payment.label || payment.type;
  let ownerSuffix = '';
  if (!owned && payment.owner_name) {
    const marker = ' · ' + payment.owner_name;
    if (base.endsWith(marker)) base = base.slice(0, -marker.length);
    ownerSuffix = '<span class="pm-owner">· de ' + escFn(payment.owner_name) + '</span>';
  }
  return (
    '<span class="pm-chip">' +
    '<span aria-hidden="true">' +
    icon +
    '</span>' +
    '<span class="pm-label">' +
    escFn(base) +
    (ownerSuffix ? '&nbsp;' + ownerSuffix : '') +
    '</span>' +
    '</span>'
  );
}
function pmEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const PM_ISSUER_OTHER = '__otro__';
function pmComposeLabelPreview(o) {
  const parts = [PM_TYPE_LABELS[o.type] || o.type];
  if (o.issuerName) parts.push(o.issuerName);
  if (PM_TYPES_WITH_NETWORK.includes(o.type) && o.network) parts.push(PM_NETWORK_LABELS[o.network] || o.network);
  return parts.join(' ');
}
function pmfToggleField(field, on, trigger) {
  if (!field) return;
  if (on) {
    field.hidden = false;
    field.classList.add('pmf-reveal');
  } else {
    if (trigger && field.contains(document.activeElement)) trigger.focus();
    field.querySelectorAll('input,select').forEach((c) => {
      c.value = '';
    });
    field.hidden = true;
    field.classList.remove('pmf-reveal');
  }
}
function pmFormFields(prefix, pm, opts) {
  pm = pm || {};
  opts = opts || {};
  const isEdit = opts.mode === 'edit';
  const typeKeys = PM_TYPES_ALTA.concat(isEdit && pm.type && PM_TYPES_ALTA.indexOf(pm.type) === -1 ? [pm.type] : []);
  const typeOpts = typeKeys
    .map(
      (t) =>
        '<option value="' +
        t +
        '"' +
        (pm.type === t ? ' selected' : '') +
        '>' +
        PM_TYPE_ICONS[t] +
        ' ' +
        (PM_TYPE_LABELS[t] || t) +
        '</option>',
    )
    .join('');
  const effectiveType = pm.type || typeKeys[0];
  const showNet = PM_TYPES_WITH_NETWORK.includes(effectiveType);
  const showIssuer = effectiveType !== 'efectivo';
  const netOpts =
    '<option value="">Sin especificar</option>' +
    PM_NETWORKS.map(
      (n) =>
        '<option value="' + n + '"' + (pm.network === n ? ' selected' : '') + '>' + PM_NETWORK_LABELS[n] + '</option>',
    ).join('');
  let issuerHtml;
  if (opts.issuers && opts.issuers.length) {
    const matched = pm.issuer_id != null ? opts.issuers.filter((i) => String(i.id) === String(pm.issuer_id))[0] : null;
    const isOther = !matched && !!pm.issuer;
    const issuerOpts = opts.issuers
      .map(
        (i) =>
          '<option value="' +
          i.id +
          '"' +
          (matched && matched.id === i.id ? ' selected' : '') +
          '>' +
          pmEsc(i.display_name) +
          '</option>',
      )
      .join('');
    issuerHtml =
      '<div class="pmf-field" id="' +
      prefix +
      '-f-issuer"' +
      (showIssuer ? '' : ' hidden') +
      '>' +
      '<label class="pmf-lab" for="' +
      prefix +
      '-issuer">Banco o billetera</label>' +
      '<select id="' +
      prefix +
      '-issuer" class="input-field" aria-describedby="' +
      prefix +
      '-issuer-hint">' +
      '<option value="">Sin especificar</option>' +
      issuerOpts +
      '<option value="' +
      PM_ISSUER_OTHER +
      '"' +
      (isOther ? ' selected' : '') +
      '>Otro…</option>' +
      '</select>' +
      '<p class="pmf-hint" id="' +
      prefix +
      '-issuer-hint">Si no está en la lista, elige «Otro…» y escríbelo.</p>' +
      '</div>' +
      '<div class="pmf-field" id="' +
      prefix +
      '-f-issuer-other"' +
      (isOther ? '' : ' hidden') +
      '>' +
      '<label class="pmf-lab" for="' +
      prefix +
      '-issuer-other">Nombre del banco o billetera</label>' +
      '<input id="' +
      prefix +
      '-issuer-other" class="input-field" type="text" maxlength="40" ' +
      'placeholder="Ej. Billetera" autocomplete="off" value="' +
      (isOther ? pmEsc(pm.issuer) : '') +
      '">' +
      '</div>';
  } else {
    issuerHtml =
      '<div class="pmf-field" id="' +
      prefix +
      '-f-issuer"' +
      (showIssuer ? '' : ' hidden') +
      '>' +
      '<label class="pmf-lab" for="' +
      prefix +
      '-issuer-other">Banco o billetera</label>' +
      '<input id="' +
      prefix +
      '-issuer-other" class="input-field" type="text" maxlength="40" ' +
      'placeholder="Ej. Banco A" autocomplete="off" value="' +
      pmEsc(pm.issuer) +
      '">' +
      '</div>';
  }
  let ownerHtml = '';
  if (opts.members && opts.members.length > 1) {
    const currentOwner = pm.user_id != null ? pm.user_id : opts.meId;
    ownerHtml =
      '<div class="pmf-field" id="' +
      prefix +
      '-f-owner">' +
      '<label class="pmf-lab" for="' +
      prefix +
      '-owner">¿De quién es?</label>' +
      '<select id="' +
      prefix +
      '-owner" class="input-field">' +
      opts.members
        .map(
          (m) =>
            '<option value="' +
            m.user_id +
            '"' +
            (String(m.user_id) === String(currentOwner) ? ' selected' : '') +
            '>' +
            pmEsc(m.display_name) +
            (String(m.user_id) === String(opts.meId) ? ' (tú)' : '') +
            '</option>',
        )
        .join('') +
      '</select>' +
      (opts.fundName
        ? '<p class="pmf-hint">Se va a ver en el segmento <strong>' +
          pmEsc(opts.fundName) +
          '</strong>, para todos los miembros.</p>'
        : '') +
      '</div>';
  }
  return (
    '' +
    '<div class="pmf-field">' +
    '<label class="pmf-lab" for="' +
    prefix +
    '-type">Tipo de método</label>' +
    '<select id="' +
    prefix +
    '-type" class="input-field">' +
    typeOpts +
    '</select>' +
    (isEdit && pm.type === 'prestamo'
      ? '<p class="pmf-hint">Préstamo ya no se ofrece para métodos nuevos, pero este sigue funcionando.</p>'
      : '') +
    '</div>' +
    issuerHtml +
    '<div class="pmf-field" id="' +
    prefix +
    '-f-network"' +
    (showNet ? '' : ' hidden') +
    '>' +
    '<label class="pmf-lab" for="' +
    prefix +
    '-network">Red de la tarjeta</label>' +
    '<select id="' +
    prefix +
    '-network" class="input-field">' +
    netOpts +
    '</select>' +
    '</div>' +
    ownerHtml +
    '<div class="pmf-preview">' +
    '<div class="pmf-preview-lab">Se va a llamar</div>' +
    '<div class="pmf-preview-val" id="' +
    prefix +
    '-preview" role="status" aria-live="polite"></div>' +
    '</div>'
  );
}
function pmWireNetworkToggle(scope, prefix, opts) {
  opts = opts || {};
  const $ = (suffix) => scope.querySelector('#' + prefix + suffix);
  const typeSel = $('-type');
  if (!typeSel) return;
  const netSel = $('-network'),
    issuerSel = $('-issuer'),
    otherInp = $('-issuer-other');
  const ownerSel = $('-owner'),
    previewEl = $('-preview');
  function issuerName() {
    if (issuerSel) {
      if (issuerSel.value === PM_ISSUER_OTHER) return otherInp ? otherInp.value.trim() : '';
      if (!issuerSel.value) return '';
      const found = (opts.issuers || []).filter((i) => String(i.id) === issuerSel.value)[0];
      return found ? found.display_name : '';
    }
    return otherInp ? otherInp.value.trim() : '';
  }
  function refreshPreview() {
    if (!previewEl) return;
    const type = typeSel.value;
    if (!type) {
      previewEl.innerHTML = '<span class="pmf-ph">Elige el tipo para empezar</span>';
      return;
    }
    let label = pmComposeLabelPreview({
      type,
      issuerName: type === 'efectivo' ? '' : issuerName(),
      network: netSel ? netSel.value : null,
    });
    if (ownerSel && opts.meId != null && String(ownerSel.value) !== String(opts.meId)) {
      const m = (opts.members || []).filter((x) => String(x.user_id) === String(ownerSel.value))[0];
      if (m) label += ' · ' + m.display_name;
    }
    previewEl.textContent = label;
  }
  function syncCascade(trigger) {
    const type = typeSel.value;
    pmfToggleField($('-f-issuer'), type !== 'efectivo', trigger);
    pmfToggleField(
      $('-f-issuer-other'),
      type !== 'efectivo' && !!issuerSel && issuerSel.value === PM_ISSUER_OTHER,
      trigger,
    );
    pmfToggleField($('-f-network'), PM_TYPES_WITH_NETWORK.includes(type), trigger);
    refreshPreview();
  }
  typeSel.addEventListener('change', () => syncCascade(typeSel));
  if (issuerSel)
    issuerSel.addEventListener('change', () => {
      syncCascade(issuerSel);
      if (issuerSel.value === PM_ISSUER_OTHER && otherInp) otherInp.focus();
    });
  [netSel, otherInp, ownerSel].forEach((elx) => {
    if (!elx) return;
    elx.addEventListener('input', refreshPreview);
    elx.addEventListener('change', refreshPreview);
  });
  refreshPreview();
}
function pmFormBody(scope, prefix) {
  const $ = (suffix) => scope.querySelector('#' + prefix + suffix);
  const type = $('-type').value;
  const netSel = $('-network'),
    issuerSel = $('-issuer'),
    otherInp = $('-issuer-other');
  const ownerSel = $('-owner');
  const netVal = netSel ? netSel.value : '';
  let issuer_id = null,
    issuerText = null;
  if (type !== 'efectivo') {
    if (issuerSel && issuerSel.value && issuerSel.value !== PM_ISSUER_OTHER) {
      issuer_id = Number(issuerSel.value);
    } else if (otherInp) {
      issuerText = otherInp.value.trim() || null;
    }
  }
  const body = {
    type,
    network: PM_TYPES_WITH_NETWORK.includes(type) && netVal ? netVal : null,
    issuer: issuerText,
    issuer_id,
  };
  if (ownerSel && ownerSel.value) body.owner_id = Number(ownerSel.value);
  return body;
}
function pmOptionHtml(pm) {
  return (
    '<option value="' +
    esc(pm.id) +
    '">' +
    (PM_TYPE_ICONS[pm.type] || '💳') +
    ' ' +
    esc(pm.label || pm.type) +
    '</option>'
  );
}
function pmNewOptionHtml() {
  return '<option value="' + PM_OPTION_NEW + '">➕ Nuevo método…</option>';
}
async function pmLoadFormOpts(planId) {
  const meId = state.user ? state.user.id : null;
  const issuers = await api('/payment-issuers').catch(() => null);
  let members = null;
  if (planId != null && planId !== '' && planId !== 'none') {
    const rows = await api('/budget-plans/' + planId + '/members').catch(() => null);
    if (Array.isArray(rows)) {
      members = rows.slice().sort((a, b) => {
        if (String(a.user_id) === String(meId)) return -1;
        if (String(b.user_id) === String(meId)) return 1;
        return String(a.display_name).localeCompare(String(b.display_name), 'es');
      });
    }
  }
  return {
    issuers: Array.isArray(issuers) ? issuers : null,
    members,
    meId,
    mode: 'create',
  };
}
function pmResultBannerHtml(kind, icon, title, bodyHtml) {
  return (
    '<div class="pmf-existing ' +
    kind +
    '" role="status" aria-live="polite">' +
    '<span class="ico" aria-hidden="true">' +
    icon +
    '</span>' +
    '<div><span class="et">' +
    title +
    '</span><span class="ed">' +
    bodyHtml +
    '</span></div>' +
    '</div>'
  );
}
function pmEditSavedBannerHtml(before, res) {
  const KEYS = ['type', 'network', 'issuer_id', 'issuer'];
  const norm = (v) => (v == null ? '' : String(v));
  const changed = KEYS.some((k) => norm(before[k]) !== norm(res[k]));
  const label = '<strong>' + pmEsc(res.label || res.type) + '</strong>';
  if (!changed) return pmResultBannerHtml('existing', '💡', 'No había cambios', label + ' ya estaba así.');
  const n = res.history_updated || 0;
  return pmResultBannerHtml(
    'created',
    '✅',
    'Listo, guardado',
    'Ahora se llama ' +
      label +
      '.' +
      (n > 0 ? ' También actualicé la etiqueta en ' + n + (n === 1 ? ' gasto.' : ' gastos.') : ''),
  );
}
function pmOutcomeBannerHtml(saved, where) {
  where = where || 'list';
  let rawLabel = saved.label || saved.type;
  const owner = saved.owner_name || null;
  if (owner && String(rawLabel).endsWith(' · ' + owner)) rawLabel = String(rawLabel).slice(0, -(' · ' + owner).length);
  const label = pmEsc(rawLabel);
  if (saved.outcome === 'created') {
    if (where === 'recon') {
      return pmResultBannerHtml(
        'created',
        '✅',
        'Listo, tarjeta creada',
        'Ya puedes subir el resumen de <strong>' + label + '</strong>.',
      );
    }
    return pmResultBannerHtml(
      'created',
      '✅',
      'Listo, método creado',
      'Ya puedes usar <strong>' + label + '</strong> en tus gastos.',
    );
  }
  if (saved.outcome === 'reactivated') {
    if (where === 'recon') {
      return pmResultBannerHtml(
        'reactivated',
        '♻️',
        'La reactivé',
        '<strong>' + label + '</strong> la habías dado de baja. Volvió a tu lista con su historial intacto.',
      );
    }
    return pmResultBannerHtml(
      'reactivated',
      '♻️',
      'Lo reactivé',
      '<strong>' + label + '</strong> lo habías dado de baja. Volvió a tu lista con su historial intacto.',
    );
  }
  if (where === 'recon') {
    return pmResultBannerHtml(
      'existing',
      '💡',
      'Esa tarjeta ya la tenías',
      '<strong>' + label + '</strong> ya estaba en tu lista, así que no creé otra.',
    );
  }
  if (where === 'picker' && owner) {
    return pmResultBannerHtml(
      'existing',
      '💡',
      'Ese método ya existía',
      '<strong>' +
        label +
        '</strong> ya estaba a nombre de <strong>' +
        pmEsc(owner) +
        '</strong>, así que no creé otro. Ya quedó elegido.',
    );
  }
  return pmResultBannerHtml(
    'existing',
    '💡',
    'Ese método ya lo tenías',
    '<strong>' +
      label +
      '</strong> ya estaba en tu lista, así que no creé otro.' +
      (where === 'picker' ? ' Ya quedó elegido.' : ''),
  );
}
function openPmCreateModal(onCreated, ctx) {
  ctx = ctx || {};
  const existing = document.getElementById('pmq-overlay');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = 'pmq-overlay';
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="pmq-title">' +
    '<div class="pmf-head">' +
    '<h3 id="pmq-title" class="pmf-title">Nuevo método de pago</h3>' +
    '<button id="pmq-close" class="pmf-close" type="button" aria-label="Cerrar">&times;</button>' +
    '</div>' +
    '<div id="pmq-result"></div>' +
    '<div id="pmq-body">' +
    '<div class="pmf-loading"><div class="loading"></div><span>Buscando bancos…</span></div>' +
    '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  function close() {
    overlay.remove();
  }
  overlay.querySelector('#pmq-close').addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
  async function renderForm() {
    const opts = await pmLoadFormOpts(ctx.planId);
    opts.fundName = ctx.fundName || null;
    const bodyEl = overlay.querySelector('#pmq-body');
    bodyEl.innerHTML =
      pmFormFields('pmq', {}, opts) +
      (opts.issuers
        ? ''
        : '<div class="pmf-error" id="pmq-cat-error">' +
          '<span class="ico" aria-hidden="true">⚠️</span>' +
          '<div>' +
          '<span class="et">No pude traer la lista de bancos</span>' +
          '<span class="ed">Escribe el nombre a mano y listo — el simio lo acomoda después 🦍</span>' +
          '<button type="button" class="pmf-retry" id="pmq-cat-retry">Reintentar</button>' +
          '</div>' +
          '</div>') +
      '<div class="pmf-actions">' +
      '<button id="pmq-save" class="btn-primary" type="button">Guardar método</button>' +
      '<button id="pmq-cancel" class="btn-secondary" type="button">Cancelar</button>' +
      '</div>';
    pmWireNetworkToggle(overlay, 'pmq', opts);
    overlay.querySelector('#pmq-cancel').addEventListener('click', close);
    const retry = overlay.querySelector('#pmq-cat-retry');
    if (retry)
      retry.addEventListener('click', () => {
        bodyEl.innerHTML = '<div class="pmf-loading"><div class="loading"></div><span>Buscando bancos…</span></div>';
        renderForm();
      });
    overlay.querySelector('#pmq-save').addEventListener('click', async () => {
      const body = pmFormBody(overlay, 'pmq');
      if (!body.type) return;
      if (body.owner_id != null && opts.meId != null && body.owner_id !== opts.meId && ctx.planId != null) {
        body.owner_user_id = body.owner_id;
        body.budget_plan_id = ctx.planId;
      }
      delete body.owner_id;
      const btn = overlay.querySelector('#pmq-save');
      const prevLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Guardando…';
      const resultEl = overlay.querySelector('#pmq-result');
      resultEl.innerHTML = '';
      try {
        const saved = await api('/payment-methods', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        resultEl.innerHTML = pmOutcomeBannerHtml(saved, 'picker');
        setTimeout(() => {
          if (!document.getElementById('pmq-overlay')) return;
          close();
          if (onCreated) onCreated(saved);
        }, 1400);
      } catch (e) {
        if (e.httpStatus === 403) {
          const ownerSel = overlay.querySelector('#pmq-owner');
          const ownerName = ownerSel ? (ownerSel.options[ownerSel.selectedIndex] || {}).text : null;
          resultEl.innerHTML = pmResultBannerHtml(
            '',
            '🚫',
            'No pude crearlo' + (ownerName ? ' a nombre de ' + pmEsc(String(ownerName).replace(/ \(tú\)$/, '')) : ''),
            'Para cargar un método de otra persona, los dos tienen que ser miembros del segmento ' +
              '<strong>' +
              pmEsc(ctx.fundName || 'activo') +
              '</strong>. Revisa los miembros en Más → Segmentos, ' +
              'o guárdalo a tu nombre.',
          );
          const b = resultEl.querySelector('.pmf-existing');
          if (b) {
            b.classList.remove('pmf-existing');
            b.classList.add('pmf-error');
          }
        } else {
          resultEl.innerHTML = pmResultBannerHtml('', '⚠️', 'No pude guardar el método', pmEsc(e.message));
          const b = resultEl.querySelector('.pmf-existing');
          if (b) {
            b.classList.remove('pmf-existing');
            b.classList.add('pmf-error');
          }
        }
        btn.disabled = false;
        btn.textContent = prevLabel;
      }
    });
  }
  renderForm();
}
function wirePmSelect(select, onSelected, getCtx) {
  if (!select) return;
  let prev = select.value;
  if (select.dataset) select.dataset.pmPrev = prev;
  select.addEventListener('change', () => {
    if (select.value !== PM_OPTION_NEW) {
      prev = select.value;
      if (select.dataset) select.dataset.pmPrev = prev;
      return;
    }
    const target = select.dataset && select.dataset.pmPrev != null ? select.dataset.pmPrev : prev;
    const exists = Array.prototype.some.call(select.options, (op) => op.value === target);
    select.value = exists ? target : '';
    openPmCreateModal(
      (saved) => {
        const already = Array.prototype.some.call(select.options, (op) => op.value === String(saved.id));
        if (!already) {
          const opt = document.createElement('option');
          opt.value = String(saved.id);
          opt.textContent = (PM_TYPE_ICONS[saved.type] || '💳') + ' ' + (saved.label || saved.type);
          const sentinel = select.querySelector('option[value="' + PM_OPTION_NEW + '"]');
          select.insertBefore(opt, sentinel);
        }
        select.value = String(saved.id);
        prev = select.value;
        if (select.dataset) select.dataset.pmPrev = prev;
        if (onSelected) onSelected(saved, select);
      },
      getCtx ? getCtx() : null,
    );
  });
}
function resolveScroller(el, doc) {
  doc = doc || (typeof document !== 'undefined' ? document : null);
  if (el && el.scrollHeight - el.clientHeight > 1) return el;
  return (doc && (doc.scrollingElement || doc.documentElement)) || el;
}
function fmt(n) {
  if (n == null) return '—';
  return (
    '$' +
    Number(n).toLocaleString('es-AR', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })
  );
}
function fmtSigned(n) {
  if (n == null) return '—';
  return n < 0 ? '−' + fmt(-n) : fmt(n);
}
function fmtUSD(n) {
  if (n == null) return '—';
  return (
    'US$ ' +
    Number(n).toLocaleString('es-AR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}
function fmtDate(d) {
  if (!d) return '—';
  const [y, m, day] = d.split('-');
  return day + '/' + m + '/' + y;
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
function thisMonth() {
  const d = new Date();
  return {
    month: d.getMonth() + 1,
    year: d.getFullYear(),
  };
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function fmtTs(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return fmtDate(d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()));
}
function fundPlural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}
function fundErrBox(et, ed, role) {
  return (
    '<div class="pmf-error"' +
    (role ? ' role="' + role + '"' : '') +
    '><span class="ico" aria-hidden="true">⚠️</span>' +
    '<div><span class="et">' +
    et +
    '</span><span class="ed">' +
    ed +
    '</span></div></div>'
  );
}
function openConfirmSheet(o) {
  const prev = document.getElementById('cfs-overlay');
  if (prev) prev.remove();
  const overlay = document.createElement('div');
  overlay.id = 'cfs-overlay';
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal-sheet cfs" role="dialog" aria-modal="true" aria-labelledby="cfs-title" tabindex="-1">' +
    '<div class="sheet-grab" aria-hidden="true"></div>' +
    '<div class="sheet-head"><div><div class="sheet-title" id="cfs-title">' +
    o.title +
    '</div></div>' +
    '<button type="button" class="sheet-close" aria-label="Cerrar">&times;</button></div>' +
    '<div class="cfs-body">' +
    o.body +
    '</div>' +
    '<div class="sheet-actions">' +
    o.actions
      .map(function (a, i) {
        return (
          '<button type="button" class="dsp-btn' +
          (a.cls ? ' ' + a.cls : '') +
          '" data-cfs="' +
          i +
          '">' +
          a.label +
          '</button>'
        );
      })
      .join('') +
    '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  const sheet = overlay.querySelector('.modal-sheet');
  const btns = Array.prototype.slice.call(overlay.querySelectorAll('.sheet-actions .dsp-btn'));
  const closeBtn = overlay.querySelector('.sheet-close');
  let busy = false;
  let closed = false;
  const ctl = {
    el: overlay,
    close: function (restoreFocus) {
      if (closed) return;
      closed = true;
      overlay.remove();
      if (restoreFocus !== false && o.opener && document.contains(o.opener)) o.opener.focus();
    },
    fail: function (et, ed) {
      setBusy(-1);
      const body = overlay.querySelector('.cfs-body');
      const old = body.querySelector('.cfs-fail');
      if (old) old.remove();
      body.insertAdjacentHTML('beforeend', '<div class="cfs-fail">' + fundErrBox(et, ed, 'alert') + '</div>');
      const first = btns.filter(function (b) {
        return !b.disabled;
      })[0];
      if (first) first.focus();
    },
  };
  function setBusy(idx) {
    busy = idx >= 0;
    btns.forEach(function (b, i) {
      const a = o.actions[i];
      if (busy) {
        b.disabled = true;
        if (i === idx) {
          b.setAttribute('aria-busy', 'true');
          b.innerHTML = '<span class="loading" aria-hidden="true"></span> ' + (a.busyLabel || a.label);
        }
      } else {
        b.disabled = false;
        b.removeAttribute('aria-busy');
        b.innerHTML = a.label;
      }
    });
    closeBtn.disabled = busy;
    if (busy) sheet.focus();
  }
  btns.forEach(function (b, i) {
    b.addEventListener('click', async function () {
      if (busy) return;
      const a = o.actions[i];
      if (a.cancel || !a.run) {
        ctl.close();
        return;
      }
      if (a.busyLabel) setBusy(i);
      await a.run(ctl);
    });
  });
  closeBtn.addEventListener('click', function () {
    if (!busy) ctl.close();
  });
  overlay.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (!busy) ctl.close();
      return;
    }
    if (e.key !== 'Tab') return;
    const f = Array.prototype.slice.call(sheet.querySelectorAll('button:not([disabled])'));
    if (!f.length) {
      e.preventDefault();
      sheet.focus();
      return;
    }
    const first = f[0],
      last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  const destructive = o.actions.some(function (a) {
    return a.cls === 'danger-primary';
  });
  const target = destructive ? btns[btns.length - 1] : btns[0];
  if (target) target.focus();
  return ctl;
}
const PERIOD_FUTURE_MONTHS = 2;
const PERIOD_FLOOR = '2018-01';
const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const MONTHS_FULL = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];
const isPeriod = (p) => typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
function periodAdd(p, n) {
  const y = Number(p.slice(0, 4)),
    m = Number(p.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12),
    mm = (((m % 12) + 12) % 12) + 1;
  return yy + '-' + String(mm).padStart(2, '0');
}
function periodLabel(p, full) {
  const m = Number(p.slice(5, 7)) - 1;
  return (full ? MONTHS_FULL : MONTHS_SHORT)[m] + ' ' + p.slice(0, 4);
}
function periodRange(selected) {
  const now = today().slice(0, 7);
  let max = periodAdd(now, PERIOD_FUTURE_MONTHS);
  let min = PERIOD_FLOOR;
  if (isPeriod(state.minPeriod) && state.minPeriod < min) min = state.minPeriod;
  if (isPeriod(selected)) {
    if (selected > max) max = selected;
    if (selected < min) min = selected;
  }
  const out = [];
  for (let p = max; p >= min; p = periodAdd(p, -1)) out.push(p);
  return out;
}
function periodOptionsHtml(selected, exclude) {
  let html = '',
    year = null;
  periodRange(selected).forEach(function (p) {
    if (exclude && p === exclude) return;
    const y = p.slice(0, 4);
    if (y !== year) {
      html += (year ? '</optgroup>' : '') + '<optgroup label="' + y + '">';
      year = y;
    }
    html +=
      '<option value="' + p + '"' + (p === selected ? ' selected' : '') + '>' + periodLabel(p, true) + '</option>';
  });
  return html + (year ? '</optgroup>' : '');
}
function periodPickerHtml(o) {
  const val = isPeriod(o.value) ? o.value : today().slice(0, 7);
  return (
    '<div class="pp" data-pp>' +
    '<button type="button" class="pp-step" data-step="prev" aria-label="Mes anterior" aria-controls="' +
    o.id +
    '">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg></button>' +
    '<span class="pp-field">' +
    '<select id="' +
    o.id +
    '" class="pp-select">' +
    periodOptionsHtml(val) +
    '</select>' +
    '<span class="pp-face" aria-hidden="true"><span class="pp-text">' +
    periodLabel(val, true) +
    '</span>' +
    '<svg class="pp-caret" viewBox="0 0 24 24"><path d="M7 10l5 5 5-5"/></svg></span>' +
    '</span>' +
    '<button type="button" class="pp-step" data-step="next" aria-label="Mes siguiente" aria-controls="' +
    o.id +
    '">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>' +
    '<span class="sr-only" aria-live="polite" data-pp-live></span>' +
    '</div>'
  );
}
function wirePeriodPicker(root) {
  root.querySelectorAll('[data-pp]').forEach(function (pp) {
    const sel = pp.querySelector('.pp-select');
    const prev = pp.querySelector('[data-step="prev"]');
    const next = pp.querySelector('[data-step="next"]');
    const live = pp.querySelector('[data-pp-live]');
    function sync(announce) {
      pp.querySelector('.pp-text').textContent = periodLabel(sel.value, true);
      prev.disabled = sel.selectedIndex >= sel.options.length - 1;
      next.disabled = sel.selectedIndex <= 0;
      if (announce) live.textContent = periodLabel(sel.value, true);
    }
    function step(d) {
      const i = sel.selectedIndex + d;
      if (i < 0 || i >= sel.options.length) return;
      sel.selectedIndex = i;
      sel.dispatchEvent(
        new Event('change', {
          bubbles: true,
        }),
      );
      sync(true);
    }
    prev.addEventListener('click', function () {
      step(1);
    });
    next.addEventListener('click', function () {
      step(-1);
    });
    sel.addEventListener('change', function () {
      sync(false);
    });
    sync(false);
  });
}
function dispStatus(s, isFuture) {
  const d = Number(s && s.disponible_ars) || 0;
  const noMov =
    !(Number(s && s.presupuesto_ars) || 0) &&
    !(s && s.totals && Number(s.totals.total_ars)) &&
    !(s && s.reservado && Number(s.reservado.total_ars));
  if (noMov)
    return {
      color: 'var(--text)',
      label: '',
      toco: false,
    };
  if (isFuture && d < 0)
    return {
      color: 'var(--red)',
      label: 'falta cubrir',
      toco: true,
    };
  return fundStatus(d);
}
function fundStatus(disponible) {
  if (disponible <= 0)
    return {
      color: 'var(--red)',
      label: 'tocaste fondo',
      toco: true,
    };
  return {
    color: 'var(--green)',
    label: '',
    toco: false,
  };
}
function segmentQS(segId) {
  return segId == null ? '' : '&plan_id=' + segId;
}
function buildMonthSelector(o) {
  const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const monthFull = [
    'Enero',
    'Febrero',
    'Marzo',
    'Abril',
    'Mayo',
    'Junio',
    'Julio',
    'Agosto',
    'Septiembre',
    'Octubre',
    'Noviembre',
    'Diciembre',
  ];
  const month = o.month,
    year = o.year;
  const anchorM = o.anchorMonth,
    anchorY = o.anchorYear;
  const currentYear = o.currentYear;
  const pfx = o.idPrefix || 'dash';
  const quickMonths = [2, 1, 0].map(function (back) {
    let m = anchorM - back,
      y = anchorY;
    while (m < 1) {
      m += 12;
      y--;
    }
    return {
      m: m,
      y: y,
    };
  });
  const monthBtns = quickMonths
    .map(function (q) {
      const on = q.m === month && q.y === year;
      const lab = monthNames[q.m - 1] + (q.y !== currentYear ? ' ' + String(q.y).slice(2) : '');
      return (
        '<button type="button" class="dh-month" data-m="' +
        q.m +
        '" data-y="' +
        q.y +
        '"' +
        ' aria-pressed="' +
        (on ? 'true' : 'false') +
        '">' +
        lab +
        '</button>'
      );
    })
    .join('');
  const otherOpts = [];
  const floorYear = Math.min(2018, isPeriod(state.minPeriod) ? Number(state.minPeriod.slice(0, 4)) : 2018);
  for (let y = currentYear; y >= floorYear; y--) {
    for (let m = 12; m >= 1; m--) {
      const sel = m === month && y === year ? ' selected' : '';
      otherOpts.push('<option value="' + m + '|' + y + '"' + sel + '>' + monthNames[m - 1] + ' ' + y + '</option>');
    }
  }
  const inRail = quickMonths.some(function (q) {
    return q.m === month && q.y === year;
  });
  const chipLab = inRail
    ? 'Otro ▾'
    : monthNames[month - 1] + (year !== currentYear ? ' ' + String(year).slice(2) : '') + ' ▾';
  const chipAttrs = inRail ? ' aria-hidden="true"' : ' aria-pressed="true"';
  const yearFlag = year !== currentYear ? '<span class="dh-year-flag">' + year + '</span>' : '';
  const hasProgress =
    o.dayOfMonth != null &&
    o.daysInMonth != null &&
    Number.isFinite(Number(o.dayOfMonth)) &&
    Number.isFinite(Number(o.daysInMonth));
  const progress = o.isPast ? 'mes cerrado' : hasProgress ? o.dayOfMonth + ' de ' + o.daysInMonth + ' días' : '';
  const whenSub = yearFlag + monthFull[month - 1] + ' ' + year + (progress ? ' · ' + progress : '');
  const isCurrentMonth = month === anchorM && year === anchorY;
  const backBtn = isCurrentMonth
    ? ''
    : '<button type="button" class="dh-back" id="' +
      pfx +
      '-back-today" data-m="' +
      anchorM +
      '" data-y="' +
      anchorY +
      '">↩ Volver a ' +
      monthNames[anchorM - 1] +
      ' ' +
      anchorY +
      '</button>';
  return (
    '<div class="dh-when">' +
    '<div class="dh-eyebrow" id="lbl-when">Cuándo</div>' +
    '<div class="dh-months" role="group" aria-labelledby="lbl-when">' +
    monthBtns +
    '<span class="dh-more">' +
    '<select id="' +
    pfx +
    '-other-month" aria-label="Elegir otro mes">' +
    otherOpts.join('') +
    '</select>' +
    '<span class="dh-more-btn"' +
    chipAttrs +
    '>' +
    chipLab +
    '</span>' +
    '</span>' +
    '</div>' +
    '<div class="dh-when-sub">' +
    whenSub +
    '</div>' +
    backBtn +
    '</div>'
  );
}
function buildSegmentSelector(o) {
  const segs = o.segments || [];
  const activeId = o.activeId === undefined ? null : o.activeId;
  const ICO = {
    global: '🏠',
    personal: '👤',
    fund: '🔎',
    project: '🧱',
  };
  const btns = segs
    .map(function (s, i) {
      const segAttr = s.id == null ? 'global' : String(s.id);
      const on =
        (s.id == null && activeId == null) || (s.id != null && activeId != null && String(s.id) === String(activeId));
      const divider =
        s.kind === 'project' && segs[i - 1] && segs[i - 1].kind !== 'project'
          ? '<span class="hs-seg-divider" role="presentation"></span>'
          : '';
      const meta =
        s.kind === 'project'
          ? '<span class="hs-seg-meta">· proyecto</span>'
          : s.member_count != null && s.kind === 'fund'
            ? '<span class="hs-seg-meta">· ' +
              s.member_count +
              ' persona' +
              (s.member_count === 1 ? '' : 's') +
              '</span>'
            : '';
      return (
        divider +
        '<button type="button" class="hs-seg' +
        (s.kind === 'project' ? ' is-project' : '') +
        '"' +
        ' data-seg="' +
        segAttr +
        '" aria-pressed="' +
        (on ? 'true' : 'false') +
        '">' +
        '<span class="hs-seg-ico" aria-hidden="true">' +
        (ICO[s.kind] || '🔎') +
        '</span>' +
        '<span class="hs-seg-name">' +
        esc(s.name) +
        '</span>' +
        meta +
        '<span class="hs-seg-check" aria-hidden="true">✓</span>' +
        '</button>'
      );
    })
    .join('');
  return '<div class="hs-wrap"><div class="hs-rail" role="group" aria-labelledby="lbl-scope">' + btns + '</div></div>';
}
function txRow(tx, catMap) {
  if (tx.reservado === true) return resTxRow(tx, catMap);
  const cat = (catMap || {})[tx.category_id];
  const missing = [];
  if (!tx.category_id) missing.push('categoría');
  const needsReview = missing.length > 0;
  const escTxt = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const refTrim = tx.reference != null && String(tx.reference).trim() ? String(tx.reference).trim() : '';
  const showingRef = refTrim !== '';
  const mainLabel = showingRef ? refTrim : tx.description;
  const rawTitle = showingRef ? ' title="Descripción: ' + esc(tx.description) + '"' : '';
  return (
    '<div class="tx-row">' +
    '<div class="w-9 h-9 rounded-full flex items-center justify-center text-lg flex-shrink-0 cursor-pointer tx-edit-btn" data-id="' +
    tx.id +
    '" style="background:' +
    ((cat?.color || '#6c7a8a') + '22') +
    '">' +
    (cat?.icon || '💰') +
    '</div>' +
    '<div class="flex-1 min-w-0 cursor-pointer tx-edit-btn" data-id="' +
    tx.id +
    '">' +
    '<div class="tx-title font-medium text-sm">' +
    '<span class="tx-title-txt truncate"' +
    rawTitle +
    '>' +
    escTxt(mainLabel) +
    '</span>' +
    (needsReview ? '<span class="badge badge-warning">⚠️ Revisar</span>' : '') +
    resBadgesHtml(tx) +
    '</div>' +
    '<div class="text-xs meta-line" style="color:var(--muted)">' +
    '<span class="meta-text">' +
    fmtDate(tx.date) +
    ' · ' +
    escTxt(cat?.name || 'Sin categoría') +
    (tx.merchant ? ' · ' + escTxt(tx.merchant) : '') +
    (tx.reference ? ' · 📝 ' + escTxt(tx.reference) : '') +
    '</span>' +
    paymentChipHtml(tx.payment, escTxt) +
    (tx.owner_name && state.user && tx.owner_id !== state.user.id
      ? '<span class="meta-text">· 👤 ' + escTxt(tx.owner_name) + '</span>'
      : '') +
    '</div>' +
    '</div>' +
    '<div class="text-right flex-shrink-0"><div class="font-semibold text-sm">' +
    fmt(tx.amount_ars) +
    '</div><div class="text-xs" style="color:var(--muted)">' +
    fmtUSD(tx.amount_usd) +
    '</div></div>' +
    '<button class="tx-del-btn ml-1 text-xl leading-none px-1" data-id="' +
    tx.id +
    '" aria-label="Eliminar gasto">×</button>' +
    '</div>'
  );
}
function buildListHeadHtml(o) {
  const sortVal = o.sortKey + '|' + o.sortOrder;
  const sortOpts = [
    ['date|desc', 'Fecha ↓ (más reciente)'],
    ['date|asc', 'Fecha ↑ (más antiguo)'],
    ['amount|desc', 'Monto ↓ (mayor primero)'],
    ['amount|asc', 'Monto ↑ (menor primero)'],
    ['category|asc', 'Categoría A→Z'],
    ['category|desc', 'Categoría Z→A'],
  ]
    .map(function (pair) {
      return '<option value="' + pair[0] + '"' + (sortVal === pair[0] ? ' selected' : '') + '>' + pair[1] + '</option>';
    })
    .join('');
  return (
    '<div class="hl-total">' +
    o.totalLabel +
    ': <strong>' +
    o.totalVisible +
    '</strong></div>' +
    '<select id="home-sort" class="input-field hl-sort" data-role="sort" aria-label="Ordenar gastos">' +
    sortOpts +
    '</select>'
  );
}
const HOME_FILTERS_VERSION = 1;
function homeFiltersKey(userId) {
  return 'bt_filters_' + userId;
}
function loadFilters(userId) {
  try {
    const raw = localStorage.getItem(homeFiltersKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.v !== HOME_FILTERS_VERSION) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}
function saveFilters(userId, filters) {
  try {
    localStorage.setItem(
      homeFiltersKey(userId),
      JSON.stringify({
        month: filters.month,
        year: filters.year,
        segment: filters.segment,
        category_id: filters.categoryId,
        payment_method_id: filters.paymentMethodId,
        v: HOME_FILTERS_VERSION,
      }),
    );
  } catch (_) {}
}
function reconcileFilters(saved, catalogs) {
  const out = {
    month: null,
    year: null,
    segment: null,
    categoryId: null,
    paymentMethodId: null,
  };
  if (!saved) return out;
  const m = Number(saved.month),
    y = Number(saved.year);
  if (Number.isInteger(m) && m >= 1 && m <= 12 && Number.isInteger(y) && y >= 2018 && y <= 2100) {
    out.month = m;
    out.year = y;
  }
  const seg = saved.segment;
  if (seg === null || seg === undefined) {
    out.segment = null;
  } else if (seg === 'none') {
    out.segment = 'none';
  } else {
    const exists = (catalogs.plans || []).some(function (p) {
      return String(p.id) === String(seg);
    });
    out.segment = exists ? Number(seg) : null;
  }
  const cat = saved.category_id;
  if (cat === SIN_CAT) {
    out.categoryId = SIN_CAT;
  } else if (cat != null) {
    const exists = (catalogs.categories || []).some(function (c) {
      return String(c.id) === String(cat);
    });
    out.categoryId = exists ? Number(cat) : null;
  }
  out.paymentMethodId = saved.payment_method_id != null ? saved.payment_method_id : null;
  return out;
}
function reconcilePaymentMethod(pmId, paymentMethods) {
  if (pmId == null) return null;
  if (pmId === 'reservado' || pmId === 'none') return 'reservado';
  const exists = (paymentMethods || []).some(function (pm) {
    return String(pm.id) === String(pmId);
  });
  return exists ? Number(pmId) : null;
}
const PM_SEG_RELOAD_TIMEOUT_MS = 10000;
const PM_RES_OPTION = '<option value="">🕒 Reservado</option>';
function pmSegDropHtml(label, segNew, segPrev) {
  return (
    '<strong>' +
    esc(label) +
    '</strong> no se puede usar en <strong>' +
    esc(segNew) +
    '</strong>, así que quedó en Reservado. Elige otro método o vuelve a <strong>' +
    esc(segPrev) +
    '</strong>.'
  );
}
function pmSegErrorHtml(seg) {
  return (
    'No pude traer los métodos de <strong>' +
    esc(seg) +
    '</strong>. Te dejé la lista de antes; si alguno no corre acá, te aviso al guardar.'
  );
}
function pmSegNoteShow(noteEl, kind, bodyHtml) {
  if (!noteEl) return;
  noteEl.className = 'pm-seg-note' + (kind === 'warn' ? ' warn' : '');
  noteEl.innerHTML =
    '<span class="ico" aria-hidden="true">' +
    (kind === 'warn' ? '⚠' : 'ℹ') +
    '</span>' +
    '<span>' +
    bodyHtml +
    '</span>';
  noteEl.hidden = false;
}
function pmSegNoteHide(noteEl) {
  if (!noteEl) return;
  noteEl.hidden = true;
  noteEl.innerHTML = '';
}
function pmOptionLabel(opt) {
  return opt ? String(opt.textContent || '').replace(/^\S+\s/, '') : '';
}
function wirePmSegmentReload(o) {
  if (!o || !o.planSel || !o.pmSel) return;
  const pmSel = o.pmSel;
  let seq = 0;
  let loading = false;
  let stableSeg = o.planSel.value;
  let goodHtml = '';
  let wanted = '';
  let wantedLabel = '';
  let dropped = null;
  const hasOption = (v) => !!v && Array.prototype.some.call(pmSel.options, (op) => op.value === v);
  function setBusy(on) {
    pmSel.disabled = on;
    if (on) pmSel.setAttribute('aria-busy', 'true');
    else pmSel.removeAttribute('aria-busy');
    if (o.saveBtn) o.saveBtn.disabled = on || !!(o.isSaving && o.isSaving());
  }
  function syncPrev() {
    if (pmSel.dataset) pmSel.dataset.pmPrev = pmSel.value;
  }
  function setMark(pre) {
    if (!o.field) return;
    o.field.classList.toggle('is-pre', !!pre);
    o.field.classList.toggle('is-open', !pre);
  }
  pmSel.addEventListener('change', function () {
    if (pmSel.value === PM_OPTION_NEW) return;
    dropped = null;
    pmSegNoteHide(o.noteEl);
  });
  o.planSel.addEventListener('change', async function () {
    const seg = o.planSel.value;
    if (!loading) {
      goodHtml = pmSel.innerHTML;
      wanted = pmSel.value;
      wantedLabel = pmOptionLabel(pmSel.options[pmSel.selectedIndex]);
    }
    const mine = ++seq;
    loading = true;
    pmSel.innerHTML = '<option value="">Cargando…</option>';
    setBusy(true);
    let list = null;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    try {
      const res = await Promise.race([
        api(
          '/payment-methods' + (seg ? '?budget_plan_id=' + encodeURIComponent(seg) : ''),
          ctrl
            ? {
                signal: ctrl.signal,
              }
            : {},
        ),
        new Promise(function (_, reject) {
          timer = setTimeout(function () {
            if (ctrl) ctrl.abort();
            reject(new Error('timeout'));
          }, o.timeoutMs || PM_SEG_RELOAD_TIMEOUT_MS);
        }),
      ]);
      list = Array.isArray(res) ? res : null;
    } catch (_) {
      list = null;
    }
    clearTimeout(timer);
    if (mine !== seq) return;
    loading = false;
    if (!list) {
      pmSel.innerHTML = goodHtml;
      pmSel.value = hasOption(wanted) ? wanted : '';
      syncPrev();
      setBusy(false);
      if (o.onChange) o.onChange();
      pmSegNoteShow(o.noteEl, 'warn', pmSegErrorHtml(o.segName(seg)));
      return;
    }
    pmSel.innerHTML =
      PM_RES_OPTION +
      list.map(pmOptionHtml).join('') +
      (o.extraOptions ? o.extraOptions(seg, list) : '') +
      pmNewOptionHtml();
    setBusy(false);
    if (o.onList) o.onList(list);
    const fromSeg = stableSeg;
    stableSeg = seg;
    if (wanted && hasOption(wanted)) {
      pmSel.value = wanted;
      syncPrev();
      pmSegNoteHide(o.noteEl);
      if (o.onChange) o.onChange();
      return;
    }
    if (!wanted && dropped && hasOption(dropped.id)) {
      const back = dropped;
      dropped = null;
      pmSel.value = back.id;
      syncPrev();
      setMark(back.wasPre);
      pmSegNoteHide(o.noteEl);
      if (o.onRestore) o.onRestore(back.id);
      if (o.onChange) o.onChange();
      return;
    }
    pmSel.value = '';
    syncPrev();
    if (o.onChange) o.onChange();
    if (wanted) {
      dropped = {
        id: wanted,
        label: wantedLabel,
        fromSeg: fromSeg,
        wasPre: !!(o.field && o.field.classList.contains('is-pre')),
      };
      setMark(false);
      if (o.onDrop) o.onDrop();
    }
    if (dropped) pmSegNoteShow(o.noteEl, '', pmSegDropHtml(dropped.label, o.segName(seg), o.segName(dropped.fromSeg)));
    else pmSegNoteHide(o.noteEl);
  });
}
const XS_CARET = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
function xsSelHtml(id, opts, extra) {
  return (
    '<span class="xs-sel"><select id="' +
    id +
    '"' +
    (extra || '') +
    '>' +
    opts +
    '</select>' +
    '<span class="xs-sel-face input-field" aria-hidden="true"><span class="xs-sel-txt"></span>' +
    XS_CARET +
    '</span></span>'
  );
}
function xsErrHtml(id) {
  return '<p id="' + id + '" class="xs-err" hidden></p>';
}
function xsAmountHtml(px, label, cur, value) {
  const usd = cur === 'USD';
  return (
    '<div class="xs-field">' +
    '<label class="xs-lab" for="' +
    px +
    '-amount">' +
    label +
    '</label>' +
    '<div class="xs-amount">' +
    '<div class="xs-cur" role="radiogroup" aria-label="Moneda">' +
    '<input type="radio" name="' +
    px +
    '-cur" id="' +
    px +
    '-cur-ars" value="ARS"' +
    (usd ? '' : ' checked') +
    '>' +
    '<label for="' +
    px +
    '-cur-ars"><span aria-hidden="true">$</span><span class="sr-only">Pesos</span></label>' +
    '<input type="radio" name="' +
    px +
    '-cur" id="' +
    px +
    '-cur-usd" value="USD"' +
    (usd ? ' checked' : '') +
    '>' +
    '<label for="' +
    px +
    '-cur-usd"><span aria-hidden="true">US$</span><span class="sr-only">Dólares</span></label>' +
    '</div>' +
    '<input id="' +
    px +
    '-amount" class="input-field sheet-amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0"' +
    ' value="' +
    esc(value || '') +
    '" aria-describedby="' +
    px +
    '-amount-hint ' +
    px +
    '-amount-err">' +
    '</div>' +
    '<p id="' +
    px +
    '-amount-hint" class="xs-hint" hidden></p>' +
    xsErrHtml(px + '-amount-err') +
    '</div>'
  );
}
function parseAmountInput(raw) {
  let s = String(raw == null ? '' : raw)
    .replace(/\s/g, '')
    .replace(/^(US)?\$/i, '');
  if (!s) return NaN;
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}
function amountInputText(n) {
  if (n == null || !Number.isFinite(Number(n))) return '';
  return String(Number(n)).replace('.', ',');
}
function xsOptionText(sel) {
  const o = sel && sel.options[sel.selectedIndex];
  return o ? o.textContent.replace(/^\s*└\s*/, '').trim() : '';
}
function xsWireSelects(root, onFit) {
  const sels = Array.prototype.slice.call(root.querySelectorAll('.xs-sel select'));
  function sync() {
    sels.forEach(function (s) {
      const t = s.parentNode.querySelector('.xs-sel-txt');
      if (t) t.textContent = xsOptionText(s);
    });
    if (onFit) onFit();
  }
  sels.forEach(function (s) {
    s.addEventListener('change', sync);
    if (typeof MutationObserver === 'function') {
      new MutationObserver(function () {
        sync();
      }).observe(s, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  });
  sync();
  return sync;
}
function xsFitSelects(root) {
  const cv = document.createElement('canvas').getContext('2d');
  if (!cv) return;
  root.querySelectorAll('.xs-ctx .sheet-ctx-grid > .sheet-f').forEach(function (f) {
    const s = f.querySelector('select');
    const face = f.querySelector('.xs-sel-face');
    if (!s || !face) return;
    f.classList.remove('sheet-f-wide');
    const cs = getComputedStyle(face);
    cv.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const need = cv.measureText(xsOptionText(s)).width + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    if (need + 22 > face.clientWidth) f.classList.add('sheet-f-wide');
  });
}
function xsFieldErr(root, px, key, msg) {
  const p = root.querySelector('#' + px + '-' + key + '-err');
  const input = root.querySelector('#' + px + '-' + key);
  if (p) {
    p.textContent = msg || '';
    p.hidden = !msg;
  }
  if (input) {
    if (msg) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  if (key === 'amount' && msg) {
    const h = root.querySelector('#' + px + '-amount-hint');
    if (h) h.hidden = true;
  }
}
function xsFormErr(root, px, show) {
  const box = root.querySelector('#' + px + '-form-err');
  if (!box) return;
  box.innerHTML = show
    ? fundErrBox(
        'No se pudo guardar el gasto',
        'Revisa la conexión y prueba de nuevo. Lo que escribiste sigue aquí.',
        'alert',
      )
    : '';
  box.hidden = !show;
}
function xsSaveError(root, px, e) {
  const code = (e && (e.code || (e.body && e.body.error))) || null;
  if (code === 'no_rate_for_usd') {
    xsFieldErr(root, px, 'amount', 'No hay cotización del dólar para esa fecha. Cárgalo en pesos o cambia la fecha.');
    return root.querySelector('#' + px + '-amount');
  }
  if (code === 'fund_not_found') {
    xsFieldErr(
      root,
      px,
      'plan',
      'Ese fondo ya no está entre los tuyos: puede que te hayan sacado o que lo hayan borrado. Elige otro.',
    );
    return root.querySelector('#' + px + '-plan');
  }
  if (code === 'payment_method_not_allowed') {
    xsFieldErr(
      root,
      px,
      'pm',
      'Ese método no se puede usar en este fondo. Elige uno tuyo o uno activo de alguien del fondo.',
    );
    return root.querySelector('#' + px + '-pm');
  }
  xsFormErr(root, px, true);
  return root.querySelector('#' + px + '-form-err .pmf-error');
}
let xsBlueCache = null;
function xsBlueToday() {
  const d = today();
  if (!xsBlueCache || xsBlueCache.d !== d) {
    xsBlueCache = {
      d: d,
      p: api('/dolar/today')
        .then(function (r) {
          const v = r && Number(r.blue_avg);
          return Number.isFinite(v) && v > 0 ? v : null;
        })
        .catch(function () {
          return null;
        }),
    };
  }
  return xsBlueCache.p;
}
function xsWireViewport(overlay, onResize) {
  const vv = window.visualViewport;
  const sheet = overlay.querySelector('.modal-sheet');
  function fit() {
    if (!vv) return;
    if (vv.height < window.innerHeight - 1) {
      overlay.style.top = vv.offsetTop + 'px';
      overlay.style.height = vv.height + 'px';
      overlay.style.bottom = 'auto';
    } else {
      overlay.style.top = '';
      overlay.style.height = '';
      overlay.style.bottom = '';
    }
    sheet.style.setProperty('--xs-vvh', vv.height + 'px');
    if (onResize) onResize();
  }
  function onFocus(e) {
    const t = e.target;
    if (!t || typeof t.scrollIntoView !== 'function') return;
    setTimeout(function () {
      if (document.contains(t))
        t.scrollIntoView({
          block: 'nearest',
        });
    }, 60);
  }
  if (vv) {
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    fit();
  }
  overlay.addEventListener('focusin', onFocus);
  return function () {
    if (vv) {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
    }
  };
}
function xsCurrency(root, px) {
  const c = root.querySelector('input[name="' + px + '-cur"]:checked');
  return c && c.value === 'USD' ? 'USD' : 'ARS';
}
function xsCategoryOpts(cats) {
  return (cats || [])
    .filter((c) => !c.parent_id)
    .map(
      (c) =>
        '<option value="' +
        c.id +
        '">' +
        (c.icon || '') +
        ' ' +
        esc(c.name) +
        '</option>' +
        (cats || [])
          .filter((s) => s.parent_id === c.id)
          .map((s) => '<option value="' + s.id + '">  └ ' + esc(s.name) + '</option>')
          .join(''),
    )
    .join('');
}
function xsPlanOpts(plans, selectedId) {
  return (plans || [])
    .map(
      (p) =>
        '<option value="' +
        p.id +
        '"' +
        (selectedId === p.id ? ' selected' : '') +
        '>' +
        esc(p.name) +
        (p.type === 'proyecto' ? ' (proyecto)' : '') +
        '</option>',
    )
    .join('');
}
const PM_DEBT_TYPES = ['credito', 'prestamo'];
const PM_HINT_RES = '<b>Sin pagar:</b> cuenta como gastado del mes y no sale de En cuenta hasta que lo pagues.';
function pmHintLines(o) {
  const out = [];
  const byOther = !!(o.edit && o.loaderId != null && o.meId != null && String(o.loaderId) !== String(o.meId));
  if (!o.pmId) {
    if (byOther)
      out.push([
        '🕒',
        '<b>Sin pagar:</b> queda en el Reservado de <b>' +
          esc(o.loaderName || 'quien lo cargó') +
          '</b>, que cargó el gasto.',
      ]);
    else if (o.edit && !o.wasRes)
      out.push([
        '🕒',
        '<b>Vuelve a sin pagar:</b> cuenta como gastado del mes y no sale de En cuenta hasta que lo pagues.',
      ]);
    else out.push(['🕒', PM_HINT_RES]);
    return out;
  }
  if (o.edit && o.wasRes) {
    out.push([
      '✓',
      '<b>Al guardar, queda pagado</b> con este método.' + (o.periodTxt ? ' Sigue en ' + esc(o.periodTxt) + '.' : ''),
    ]);
  }
  const pm = o.pm;
  if (pm && pm.user_id != null && o.meId != null) {
    const debt = PM_DEBT_TYPES.indexOf(pm.type) >= 0;
    if (String(pm.user_id) !== String(o.meId)) {
      const who = '<b>' + esc(pm.owner_name || 'otra persona') + '</b>';
      out.push(['👤', debt ? 'Tarjeta de ' + who + ': la deuda va a su nombre.' : 'Método de ' + who + '.']);
    } else if (byOther) {
      out.push(['👤', debt ? 'Tarjeta tuya: la deuda va a tu nombre.' : 'Método tuyo.']);
    }
  }
  return out;
}
function pmHintPaint(ul, lines) {
  if (!ul) return;
  ul.innerHTML = lines
    .map(function (l) {
      return '<li><span aria-hidden="true">' + l[0] + '</span><span>' + l[1] + '</span></li>';
    })
    .join('');
  ul.hidden = !lines.length;
}
function pmHintHtml(id) {
  return '<ul id="' + id + '" class="pm-hint" role="status" aria-live="polite" hidden></ul>';
}
const REC_SUB_ON = 'Aparece cada mes como Reservado';
const REC_SUB_OFF = 'No disponible en un proyecto';
const REC_PROJ_NOTE = 'Un fondo de proyecto no tiene gastos recurrentes. Elige un fondo mensual o tu Personal.';
function recOptHtml(px, checked) {
  return (
    '<div class="xs-opts" role="group" aria-label="Opciones del gasto">' +
    '<label class="xs-opt" id="' +
    px +
    '-rec-opt"><input type="checkbox" id="' +
    px +
    '-rec" aria-describedby="' +
    px +
    '-rec-note"' +
    (checked ? ' checked' : '') +
    '>' +
    '<span>Recurrente<small id="' +
    px +
    '-rec-sub">' +
    REC_SUB_ON +
    '</small></span></label>' +
    '<p id="' +
    px +
    '-rec-note" class="xs-opt-note" hidden></p>' +
    '</div>'
  );
}
function recOptSync(root, px, o) {
  const chk = root.querySelector('#' + px + '-rec');
  if (!chk) return;
  const opt = root.querySelector('#' + px + '-rec-opt');
  const note = root.querySelector('#' + px + '-rec-note');
  opt.classList.toggle('is-off', !!o.proj);
  if (o.proj) chk.checked = false;
  chk.disabled = !!o.proj;
  root.querySelector('#' + px + '-rec-sub').textContent = o.proj ? REC_SUB_OFF : REC_SUB_ON;
  if (o.proj) {
    note.textContent = REC_PROJ_NOTE;
    note.hidden = false;
    return;
  }
  if (!chk.checked) {
    note.hidden = true;
    note.textContent = '';
    return;
  }
  const nowP = today().slice(0, 7);
  const from = [periodAdd(isPeriod(o.period) ? o.period : nowP, 1), periodAdd(nowP, 1)].sort().pop();
  const until = periodAdd(from, 35);
  note.innerHTML =
    '🔁 Desde <b>' +
    MONTHS_FULL[Number(from.slice(5, 7)) - 1].toLowerCase() +
    (from.slice(0, 4) !== nowP.slice(0, 4) ? ' ' + from.slice(0, 4) : '') +
    '</b> aparece cada mes como Reservado, hasta <b>' +
    periodLabel(until, true).toLowerCase() +
    '</b>. Lo cambias en Fondos → ' +
    esc(o.fundName || 'Personal') +
    ' → Gastos recurrentes.';
  note.hidden = false;
}
async function openExpenseSheet(prefill, onSaved) {
  prefill = prefill || {};
  const existing = document.getElementById('add-sheet');
  if (existing) existing.remove();
  const active = document.activeElement;
  const opener =
    active && active !== document.body && typeof active.focus === 'function'
      ? active
      : document.getElementById('btn-add-expense');
  const segKind = prefill.segmentKind || 'global';
  const fromRec = prefill.fromRecurrentes || null;
  const isGlobalCtx = segKind === 'global' && !fromRec;
  const planPre =
    prefill.budget_plan_id != null && prefill.budget_plan_id !== 'none' ? Number(prefill.budget_plan_id) : null;
  const pmFundQS = planPre != null ? '?budget_plan_id=' + planPre : '';
  const [cats, payMethods, plans] = await Promise.all([
    api('/categories/flat').catch(() => []),
    api('/payment-methods' + pmFundQS).catch(() => []),
    api('/budget-plans').catch(() => []),
  ]);
  const catPre = prefill.category_id != null && prefill.category_id !== SIN_CAT ? Number(prefill.category_id) : null;
  const pmPre =
    prefill.payment_method_id != null &&
    prefill.payment_method_id !== 'none' &&
    prefill.payment_method_id !== 'reservado'
      ? Number(prefill.payment_method_id)
      : null;
  const mark = (on) => (on ? ' is-pre' : ' is-open');
  const period0 = isPeriod(prefill.period) ? prefill.period : today().slice(0, 7);
  const overlay = document.createElement('div');
  overlay.id = 'add-sheet';
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal-sheet xs" role="dialog" aria-modal="true" aria-labelledby="sheet-title">' +
    '<div class="sheet-grab" aria-hidden="true"></div>' +
    '<div class="sheet-head">' +
    '<div class="sheet-title" id="sheet-title">' +
    (fromRec ? 'Nuevo gasto recurrente' : 'Cargar un gasto') +
    '</div>' +
    '<button type="button" class="sheet-close" id="sheet-close" aria-label="Cerrar">&times;</button>' +
    '</div>' +
    xsAmountHtml('sheet', '¿Cuánto? *', 'ARS', '') +
    '<div class="xs-field">' +
    '<label class="xs-lab" for="sheet-desc">¿Qué gastaste? *</label>' +
    '<input id="sheet-desc" class="input-field" type="text" placeholder="Supermercado, farmacia…" autocomplete="off" aria-describedby="sheet-desc-err">' +
    xsErrHtml('sheet-desc-err') +
    '</div>' +
    '<div class="sheet-ctx xs-ctx">' +
    '<div class="sheet-ctx-head"><span aria-hidden="true">●</span> De tus filtros</div>' +
    (isGlobalCtx
      ? '<div class="text-xs" id="sheet-global-note" style="color:var(--text);line-height:1.35">' +
        'Va a <strong>Personal</strong>: un gasto no va a “Global”. Cámbialo si es de otro fondo.' +
        '</div>'
      : fromRec
        ? '<div class="text-xs" style="color:var(--text);line-height:1.35">Va a <strong>' +
          esc(fromRec.name) +
          '</strong>: lo abriste desde sus gastos recurrentes.</div>'
        : '') +
    '<div class="sheet-ctx-grid">' +
    '<div class="sheet-f' +
    mark(planPre != null) +
    '" id="sheet-plan-field">' +
    '<label for="sheet-plan">Fondo</label>' +
    xsSelHtml(
      'sheet-plan',
      '<option value="">Personal</option>' + xsPlanOpts(plans, planPre),
      ' aria-describedby="sheet-plan-err"',
    ) +
    xsErrHtml('sheet-plan-err') +
    '</div>' +
    '<div class="sheet-f' +
    mark(pmPre != null || prefill.payment_method_id === 'reservado') +
    '" id="sheet-pm-field">' +
    '<label for="sheet-pm">Método</label>' +
    xsSelHtml(
      'sheet-pm',
      PM_RES_OPTION + (payMethods || []).map(pmOptionHtml).join('') + pmNewOptionHtml(),
      ' aria-describedby="sheet-pm-hint sheet-pm-note sheet-pm-err"',
    ) +
    xsErrHtml('sheet-pm-err') +
    '</div>' +
    '</div>' +
    pmHintHtml('sheet-pm-hint') +
    '<div id="sheet-pm-note" class="pm-seg-note" role="status" aria-live="polite" hidden></div>' +
    '<button type="button" id="sheet-more" class="xs-more" aria-expanded="false" aria-controls="sheet-more-panel">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>' +
    '<span class="xs-more-txt" id="sheet-more-txt"></span>' +
    '<svg class="xs-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>' +
    '</button>' +
    '<div id="sheet-more-panel" class="xs-more-panel" hidden>' +
    '<div class="sheet-f"><label for="sheet-date">Fecha</label>' +
    '<input id="sheet-date" class="input-field" type="date" value="' +
    today() +
    '" aria-describedby="sheet-date-err">' +
    xsErrHtml('sheet-date-err') +
    '</div>' +
    '<div class="sheet-f" id="sheet-period-field"><label for="sheet-period">Mes</label>' +
    periodPickerHtml({
      id: 'sheet-period',
      value: period0,
    }) +
    '</div>' +
    '<div class="sheet-f' +
    mark(catPre != null) +
    '"><label for="sheet-cat">Categoría</label>' +
    xsSelHtml('sheet-cat', '<option value="">Sin categoría</option>' + xsCategoryOpts(cats)) +
    '</div>' +
    '</div>' +
    '</div>' +
    recOptHtml('sheet', !!fromRec) +
    '<section class="rec-match" id="sheet-match" role="region" aria-labelledby="sheet-match-h" hidden></section>' +
    '<p id="sheet-match-live" class="sr-only" role="status"></p>' +
    '<div id="sheet-form-err" class="xs-form-err" hidden></div>' +
    '<div class="sheet-actions xs-actions">' +
    '<p class="rec-match-peek" id="sheet-match-peek" hidden><span aria-hidden="true">🔁</span><span id="sheet-match-peek-t"></span>' +
    '<button type="button" class="pay-skip" id="sheet-match-ver" aria-controls="sheet-match">Ver</button></p>' +
    '<button type="button" id="sheet-save" class="btn-primary">Guardar reservado</button>' +
    '<button type="button" id="sheet-cancel" class="btn-secondary">Cancelar</button>' +
    '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  wirePeriodPicker(overlay);
  const markDirty = function (e) {
    if (e.isTrusted) overlay.dataset.dirty = '1';
  };
  overlay.addEventListener('input', markDirty);
  overlay.addEventListener('change', markDirty);
  const $ = (sel) => overlay.querySelector(sel);
  if (catPre != null) $('#sheet-cat').value = String(catPre);
  if (pmPre != null) $('#sheet-pm').value = String(pmPre);
  const fit = function () {
    xsFitSelects(overlay);
  };
  const syncSelects = xsWireSelects(overlay, fit);
  function syncSummary() {
    const d = $('#sheet-date').value;
    const p = $('#sheet-period').value;
    const differs = !!(d && isPeriod(p) && d.slice(0, 7) !== p);
    $('#sheet-period-field').classList.toggle('is-pre', differs);
    $('#sheet-more-txt').innerHTML =
      '<span class="sr-only">Fecha, mes y categoría: </span>' +
      (d === today() ? 'Hoy' : d ? fmtDate(d) : 'Sin fecha') +
      ' · <b>' +
      periodLabel(p, true) +
      '</b>' +
      (differs ? ' <span class="xs-flag">● mes de imputación</span>' : '') +
      ' · ' +
      esc(xsOptionText($('#sheet-cat')));
  }
  let hintSeq = 0;
  async function syncHint() {
    const hint = $('#sheet-amount-hint');
    if (xsCurrency(overlay, 'sheet') !== 'USD') {
      hint.hidden = true;
      hint.textContent = '';
      return;
    }
    if (!$('#sheet-amount-err').hidden) {
      hint.hidden = true;
      return;
    }
    hint.hidden = false;
    const d = $('#sheet-date').value;
    if (d && d !== today()) {
      hint.textContent = 'Se pasa a pesos con el dólar blue del ' + fmtDate(d) + ' al guardar.';
      return;
    }
    const mine = ++hintSeq;
    const blue = await xsBlueToday();
    if (mine !== hintSeq || xsCurrency(overlay, 'sheet') !== 'USD') return;
    const n = parseAmountInput($('#sheet-amount').value);
    if (!blue) {
      hint.textContent = 'Se pasa a pesos con el dólar blue de hoy al guardar.';
      return;
    }
    hint.innerHTML =
      n > 0
        ? '<strong>≈ ' + fmt(n * blue) + '</strong> con el dólar blue de hoy (' + fmt(blue) + '). Se fija al guardar.'
        : 'Con el dólar blue de hoy (' + fmt(blue) + '). Se fija al guardar.';
  }
  syncSummary();
  const moreBtn = $('#sheet-more');
  moreBtn.addEventListener('click', function () {
    const open = moreBtn.getAttribute('aria-expanded') !== 'true';
    moreBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    $('#sheet-more-panel').hidden = !open;
  });
  $('#sheet-date').addEventListener('change', function () {
    xsFieldErr(overlay, 'sheet', 'date', '');
    syncSummary();
    syncHint();
  });
  $('#sheet-period').addEventListener('change', syncSummary);
  $('#sheet-cat').addEventListener('change', syncSummary);
  overlay.querySelectorAll('input[name="sheet-cur"]').forEach(function (r) {
    r.addEventListener('change', function () {
      xsFieldErr(overlay, 'sheet', 'amount', '');
      syncHint();
    });
  });
  $('#sheet-amount').addEventListener('input', function () {
    xsFieldErr(overlay, 'sheet', 'amount', '');
    syncHint();
  });
  $('#sheet-desc').addEventListener('input', function () {
    xsFieldErr(overlay, 'sheet', 'desc', '');
  });
  $('#sheet-plan').addEventListener('change', function () {
    xsFieldErr(overlay, 'sheet', 'plan', '');
    xsFieldErr(overlay, 'sheet', 'pm', '');
    const gn = $('#sheet-global-note');
    if (gn) gn.hidden = !!$('#sheet-plan').value;
  });
  const pmById = {};
  const pmIndex = function (list) {
    (list || []).forEach(function (pm) {
      pmById[String(pm.id)] = pm;
    });
  };
  pmIndex(payMethods);
  const isResPm = function () {
    return !$('#sheet-pm').value;
  };
  function syncPm() {
    const v = $('#sheet-pm').value;
    if (v === PM_OPTION_NEW) return;
    pmHintPaint(
      $('#sheet-pm-hint'),
      pmHintLines({
        pmId: v,
        pm: pmById[v] || null,
        meId: state.user ? state.user.id : null,
        edit: false,
      }),
    );
    if (!saving) $('#sheet-save').textContent = saveLabel();
    match.syncPm();
    fit();
  }
  $('#sheet-pm').addEventListener('change', function () {
    xsFieldErr(overlay, 'sheet', 'pm', '');
    syncPm();
  });
  let saving = false;
  wirePmSegmentReload({
    planSel: $('#sheet-plan'),
    pmSel: $('#sheet-pm'),
    noteEl: $('#sheet-pm-note'),
    saveBtn: $('#sheet-save'),
    field: $('#sheet-pm-field'),
    segName: function (v) {
      if (!v) return 'Personal';
      const p = (plans || []).find(function (x) {
        return String(x.id) === String(v);
      });
      return p ? p.name : 'ese fondo';
    },
    isSaving: function () {
      return saving || match.busy();
    },
    onList: pmIndex,
    onChange: function () {
      syncPm();
    },
  });
  wirePmSelect(
    $('#sheet-pm'),
    function (saved) {
      pmIndex([saved]);
      syncPm();
    },
    function () {
      const planSel = $('#sheet-plan');
      const planId = planSel && planSel.value ? Number(planSel.value) : null;
      if (planId == null) return null;
      const opt = planSel.options[planSel.selectedIndex];
      return {
        planId: planId,
        fundName: opt ? opt.text : null,
      };
    },
  );
  const saveLabel = () => (isResPm() ? 'Guardar reservado' : 'Guardar gasto');
  const recChk = $('#sheet-rec');
  function planIsProject() {
    const v = $('#sheet-plan').value;
    const pl = v
      ? (plans || []).find(function (x) {
          return String(x.id) === v;
        })
      : null;
    return !!(pl && pl.type === 'proyecto');
  }
  function syncRec() {
    const v = $('#sheet-plan').value;
    const pl = v
      ? (plans || []).find(function (x) {
          return String(x.id) === v;
        })
      : null;
    recOptSync(overlay, 'sheet', {
      proj: planIsProject(),
      period: $('#sheet-period').value,
      fundName: pl ? pl.name : 'Personal',
    });
  }
  recChk.addEventListener('change', syncRec);
  $('#sheet-plan').addEventListener('change', syncRec);
  $('#sheet-period').addEventListener('change', syncRec);
  syncRec();
  const match = (function () {
    const box = $('#sheet-match');
    const live = $('#sheet-match-live');
    const peek = $('#sheet-match-peek');
    const sheetEl = overlay.querySelector('.modal-sheet');
    const actionsEl = overlay.querySelector('.xs-actions');
    const dismissed = {};
    let cands = [];
    let mode = 'ask';
    let paying = false;
    let seq = 0,
      timer = null,
      lastAnnounce = '',
      io = null;
    let errKey = '';
    const formKey = function (f) {
      return (f.plan || 'none') + '|' + f.period + '|' + f.amount + '|' + f.cur;
    };
    const comboKey = function (c, f) {
      return c.rule_id + '|' + c.period + '|' + f.amount + '|' + f.cur + '|' + (f.plan || 'none');
    };
    function form() {
      return {
        plan: $('#sheet-plan').value,
        period: $('#sheet-period').value,
        amount: parseAmountInput($('#sheet-amount').value),
        cur: xsCurrency(overlay, 'sheet'),
        cat: $('#sheet-cat').value,
        desc: $('#sheet-desc').value.trim(),
      };
    }
    function monthOf(p) {
      return isPeriod(p) ? MONTHS_FULL[Number(p.slice(5, 7)) - 1] : '';
    }
    function amountTxt(c) {
      return c.currency === 'USD' ? fmtUSD(c.amount) + ' ≈ ' + fmt(c.amount_ars) : fmt(c.amount);
    }
    function matchTxt(m) {
      const ord = ['monto', 'categoria', 'descripcion'];
      const NAME = {
        monto: 'monto',
        categoria: 'categoría',
        descripcion: 'descripción',
      };
      const l = ord
        .filter(function (k) {
          return (m || []).indexOf(k) >= 0;
        })
        .map(function (k) {
          return NAME[k];
        });
      return l.length > 1 ? l.slice(0, -1).join(', ') + ' y ' + l[l.length - 1] : l[0] || '';
    }
    function picked() {
      if (cands.length < 2) return cands[0] || null;
      const r = box.querySelector('input[name="sheet-match-pick"]:checked');
      return cands[r ? Number(r.value) : 0] || cands[0];
    }
    function payDetailHtml() {
      const f = form();
      const one = cands.length < 2;
      const mes = monthOf(f.period).toLowerCase();
      if (isResPm())
        return (
          (one ? 'Si es este' : 'Si es el que elegiste') +
          ', ya cuenta como gastado de ' +
          mes +
          ': no hace falta cargarlo de nuevo.'
        );
      const sel = $('#sheet-pm');
      const opt = sel.options[sel.selectedIndex];
      const monto = f.amount > 0 ? (f.cur === 'USD' ? fmtUSD(f.amount) : fmt(f.amount)) : '';
      return (
        (one ? 'Si es este' : 'Si es el que elegiste') +
        ', se paga con lo que cargaste (<b>' +
        esc(opt ? opt.textContent : '') +
        '</b>' +
        (monto ? ', ' + monto : '') +
        ') y no se suma otro gasto.'
      );
    }
    function hide() {
      cands = [];
      mode = 'ask';
      box.hidden = true;
      box.innerHTML = '';
      peek.hidden = true;
      live.textContent = '';
      lastAnnounce = '';
      if (io) {
        io.disconnect();
        io = null;
      }
      fit();
    }
    function render() {
      const f = form();
      const M = monthOf(f.period);
      const n = cands.length;
      let body;
      if (n === 1) {
        const c = cands[0];
        body =
          '<div class="rec-match-c"><span class="rec-match-t">' +
          esc(c.description) +
          '</span><span class="rec-match-a">' +
          amountTxt(c) +
          '</span>' +
          '<span class="rec-match-m">' +
          RES_CHIP +
          '<span class="badge badge-rec">🔁 Recurrente</span><span>Coincide en ' +
          matchTxt(c.match) +
          '</span></span></div>';
      } else {
        body =
          '<fieldset class="scope-opts"><legend class="rec-match-d">¿Es alguno de estos? Elige cuál.</legend>' +
          cands
            .map(function (c, i) {
              return (
                '<label class="scope-opt"><input type="radio" name="sheet-match-pick" value="' +
                i +
                '"' +
                (i === 0 ? ' checked' : '') +
                '>' +
                '<span>' +
                esc(c.description) +
                ' <span class="rec-match-a">' +
                amountTxt(c) +
                '</span>' +
                '<small>Reservado · ' +
                periodLabel(c.period, true).toLowerCase() +
                ' · coincide en ' +
                matchTxt(c.match) +
                '</small></span></label>'
              );
            })
            .join('') +
          '</fieldset>';
      }
      box.innerHTML =
        '<p class="rec-match-h" id="sheet-match-h" tabindex="-1">' +
        M +
        (n === 1 ? ' ya tiene un recurrente parecido' : ' ya tiene ' + n + ' recurrentes parecidos') +
        '</p>' +
        body +
        '<p class="rec-match-d" id="sheet-match-d">' +
        payDetailHtml() +
        '</p>' +
        '<p id="sheet-match-err" class="xs-err" role="alert" hidden></p>' +
        '<div class="rec-match-acts">' +
        '<button type="button" class="btn-secondary res-pay" id="sheet-match-yes">' +
        (isResPm() ? 'Es este: ya está reservado' : 'Es este: pagarlo') +
        '</button>' +
        '<button type="button" class="pay-skip" id="sheet-match-no">No, es otro</button>' +
        '</div>';
      box.hidden = false;
      $('#sheet-match-peek-t').innerHTML =
        M + ' ya tiene <b>' + (n === 1 ? esc(cands[0].description) : n + ' recurrentes') + '</b> como Reservado.';
      const ann = M + ' ya tiene ' + (n === 1 ? cands[0].description : n + ' recurrentes') + ' como Reservado.';
      if (ann !== lastAnnounce) {
        lastAnnounce = ann;
        live.textContent = ann;
      }
      box.querySelectorAll('input[name="sheet-match-pick"]').forEach(function (r) {
        r.addEventListener('change', syncPm2);
      });
      $('#sheet-match-yes').addEventListener('click', onYes);
      $('#sheet-match-no').addEventListener('click', onNo);
      watchPeek();
      fit();
    }
    function syncPeek() {
      const acts = box.querySelector('.rec-match-acts');
      if (box.hidden || !acts) {
        peek.hidden = true;
        return;
      }
      const a = acts.getBoundingClientRect();
      const s = sheetEl.getBoundingClientRect();
      const barTop = actionsEl.getBoundingClientRect().top + (peek.hidden ? 0 : peek.getBoundingClientRect().height);
      const whole = a.top >= s.top - 1 && a.bottom <= Math.min(s.bottom, barTop) + 1;
      peek.hidden = whole;
    }
    function watchPeek() {
      if (io) io.disconnect();
      const acts = box.querySelector('.rec-match-acts');
      if (typeof IntersectionObserver === 'function' && acts) {
        io = new IntersectionObserver(syncPeek, {
          root: sheetEl,
          threshold: 1,
        });
        io.observe(acts);
      }
      syncPeek();
    }
    sheetEl.addEventListener(
      'scroll',
      function () {
        if (!box.hidden) syncPeek();
      },
      {
        passive: true,
      },
    );
    $('#sheet-match-ver').addEventListener('click', function () {
      const h = $('#sheet-match-h');
      if (h)
        h.focus({
          preventScroll: true,
        });
      box.scrollIntoView({
        block: 'nearest',
      });
      peek.hidden = true;
      const acts = box.querySelector('.rec-match-acts');
      const over = acts ? acts.getBoundingClientRect().bottom - actionsEl.getBoundingClientRect().top + 8 : 0;
      if (over > 0) sheetEl.scrollTop += over;
      syncPeek();
    });
    function syncPm2() {
      if (box.hidden || mode !== 'ask') return;
      const d = $('#sheet-match-d');
      if (d) d.innerHTML = payDetailHtml();
      const y = $('#sheet-match-yes');
      if (y && !paying) y.textContent = isResPm() ? 'Es este: ya está reservado' : 'Es este: pagarlo';
    }
    function setErr(msg) {
      const e = $('#sheet-match-err');
      e.textContent = msg;
      e.hidden = false;
    }
    async function onYes() {
      const c = picked();
      if (!c || paying) return;
      if (isResPm()) {
        close();
        return;
      }
      const f = form();
      if (!(f.amount > 0)) {
        xsFieldErr(overlay, 'sheet', 'amount', 'Escribe cuánto gastaste.');
        $('#sheet-amount').focus();
        return;
      }
      paying = true;
      clearTimeout(timer);
      seq++;
      const yes = $('#sheet-match-yes'),
        no = $('#sheet-match-no'),
        save = $('#sheet-save');
      yes.textContent = 'Pagando…';
      yes.disabled = true;
      yes.setAttribute('aria-busy', 'true');
      no.disabled = true;
      save.disabled = true;
      $('#sheet-match-err').hidden = true;
      try {
        const res = await api('/recurrentes/' + c.rule_id + '/meses/' + c.period + '/pagar', {
          method: 'POST',
          body: JSON.stringify({
            payment_method_id: Number($('#sheet-pm').value),
            amount_ars: f.amount,
            origin_currency: f.cur,
            date: $('#sheet-date').value || today(),
          }),
        });
        paying = false;
        close();
        if (onSaved) onSaved(res);
      } catch (e) {
        paying = false;
        save.disabled = saving;
        if (isReauthError(e)) return;
        const code = (e && (e.code || (e.body && e.body.error))) || null;
        if (code === 'instancia_no_reservada') {
          mode = 'err';
          errKey = formKey(form());
          const d = $('#sheet-match-d');
          if (d) d.hidden = true;
          setErr('Ese mes ya se pagó o se descartó. Si es otro gasto, guárdalo con Guardar gasto.');
          box.querySelector('.rec-match-acts').innerHTML =
            '<button type="button" class="pay-skip" id="sheet-match-no">Entendido</button>';
          $('#sheet-match-no').addEventListener('click', onNo);
          watchPeek();
          return;
        }
        yes.textContent = 'Es este: pagarlo';
        yes.disabled = false;
        yes.removeAttribute('aria-busy');
        no.disabled = false;
        setErr(
          code === 'payment_method_not_allowed'
            ? 'Ese método no se puede usar en el fondo de este recurrente. Elige otro arriba.'
            : code === 'no_rate_for_usd'
              ? 'No hay cotización del dólar para esa fecha. Cambia la fecha o paga en pesos.'
              : 'No se pudo pagar. Revisa la conexión y prueba de nuevo.',
        );
      }
    }
    function onNo() {
      const f = form();
      cands.forEach(function (c) {
        dismissed[comboKey(c, f)] = true;
      });
      hide();
      $('#sheet-save').focus();
    }
    async function lookup() {
      const f = form();
      const mine = ++seq;
      if (!(f.amount > 0) || !isPeriod(f.period)) {
        if (!paying) hide();
        return;
      }
      let list = null;
      try {
        const r = await api('/recurrentes/candidatos', {
          method: 'POST',
          body: JSON.stringify({
            plan_id: f.plan || 'none',
            period: f.period,
            amount: f.amount,
            currency: f.cur,
            category_id: f.cat || null,
            description: f.desc.slice(0, 120),
          }),
        });
        list = r && Array.isArray(r.data) ? r.data : [];
      } catch (_) {
        list = [];
      }
      if (mine !== seq || paying || !document.contains(box)) return;
      if (mode === 'err' && formKey(form()) === errKey) return;
      const now = form();
      const fresh = list
        .filter(function (c) {
          return !dismissed[comboKey(c, now)];
        })
        .slice(0, 3);
      if (!fresh.length) {
        hide();
        return;
      }
      const same =
        fresh.length === cands.length &&
        fresh.every(function (c, i) {
          return c.rule_id === cands[i].rule_id && c.period === cands[i].period;
        }) &&
        mode === 'ask';
      cands = fresh;
      mode = 'ask';
      if (same && !box.hidden) {
        syncPm2();
        return;
      }
      render();
    }
    function schedule() {
      if (paying) return;
      clearTimeout(timer);
      timer = setTimeout(lookup, 300);
    }
    ['#sheet-plan', '#sheet-period', '#sheet-cat'].forEach(function (sel) {
      $(sel).addEventListener('change', schedule);
    });
    ['#sheet-amount', '#sheet-desc'].forEach(function (sel) {
      $(sel).addEventListener('input', schedule);
    });
    overlay.querySelectorAll('input[name="sheet-cur"]').forEach(function (r) {
      r.addEventListener('change', schedule);
    });
    return {
      syncPm: syncPm2,
      busy: function () {
        return paying;
      },
      stop: function () {
        clearTimeout(timer);
        seq++;
        if (io) io.disconnect();
      },
    };
  })();
  syncPm();
  syncSelects();
  const releaseViewport = xsWireViewport(overlay, fit);
  function close() {
    match.stop();
    releaseViewport();
    overlay.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
  }
  $('#sheet-close').addEventListener('click', close);
  $('#sheet-cancel').addEventListener('click', close);
  overlay.addEventListener('click', function (e) {
    if (e.target === overlay) close();
  });
  overlay.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });
  const amountEl = $('#sheet-amount');
  if (amountEl) amountEl.focus();
  $('#sheet-save').addEventListener('click', async function () {
    const btn = $('#sheet-save');
    if (match.busy()) return;
    const desc = $('#sheet-desc').value.trim();
    const amount = parseAmountInput($('#sheet-amount').value);
    const date = $('#sheet-date').value;
    xsFormErr(overlay, 'sheet', false);
    ['amount', 'desc', 'date', 'plan', 'pm'].forEach(function (k) {
      xsFieldErr(overlay, 'sheet', k, '');
    });
    let first = null;
    if (!(amount > 0)) {
      xsFieldErr(overlay, 'sheet', 'amount', 'Escribe cuánto gastaste.');
      first = first || $('#sheet-amount');
    }
    if (!desc) {
      xsFieldErr(overlay, 'sheet', 'desc', 'Escribe qué gastaste.');
      first = first || $('#sheet-desc');
    }
    if (!date) {
      moreBtn.setAttribute('aria-expanded', 'true');
      $('#sheet-more-panel').hidden = false;
      xsFieldErr(overlay, 'sheet', 'date', 'Elige la fecha del gasto.');
      first = first || $('#sheet-date');
    }
    if (first) {
      first.focus();
      return;
    }
    const planSel = $('#sheet-plan');
    saving = true;
    planSel.disabled = true;
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    const pmVal = $('#sheet-pm').value;
    const catVal = $('#sheet-cat').value;
    const body = {
      description: desc,
      amount_ars: amount,
      date: date,
      origin_currency: xsCurrency(overlay, 'sheet'),
      period: $('#sheet-period').value,
      category_id: catVal ? Number(catVal) : null,
      payment_method_id: pmVal ? Number(pmVal) : null,
      recurrente: recChk.checked && !recChk.disabled,
      budget_plan_id: planSel.value ? Number(planSel.value) : null,
      source: 'manual',
    };
    try {
      const saved = await api('/transactions', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      close();
      if (onSaved) onSaved(saved);
    } catch (e) {
      saving = false;
      planSel.disabled = false;
      btn.disabled = false;
      btn.textContent = saveLabel();
      if (isReauthError(e)) return;
      if ((e && (e.code || (e.body && e.body.error))) === 'proyecto_sin_recurrentes') {
        recOptSync(overlay, 'sheet', {
          proj: true,
        });
        planSel.focus();
        return;
      }
      const target = xsSaveError(overlay, 'sheet', e);
      if (target && typeof target.focus === 'function') {
        if (!target.hasAttribute('tabindex') && target.classList.contains('pmf-error'))
          target.setAttribute('tabindex', '-1');
        target.focus();
      }
    }
  });
}
async function openTxEditModal(tx, onSaved) {
  if (!tx) return;
  const existing = document.getElementById('tx-edit-overlay');
  if (existing) existing.remove();
  const opener = document.activeElement;
  const pmQS = tx.budget_plan_id != null ? '?budget_plan_id=' + tx.budget_plan_id : '';
  const needFull = tx.id != null && tx.recurrente_disponible === undefined;
  const [cats, payMethods, plans, refList, full] = await Promise.all([
    api('/categories/flat').catch(() => []),
    api('/payment-methods' + pmQS).catch(() => []),
    api('/budget-plans').catch(() => []),
    api('/transactions/references').catch(() => []),
    needFull ? api('/transactions/' + tx.id).catch(() => null) : null,
  ]);
  if (full) tx = Object.assign({}, tx, full);
  const wantPm = tx.payment_method_id != null ? tx.payment_method_id : null;
  const origSeg = tx.budget_plan_id != null ? String(tx.budget_plan_id) : '';
  function injectedPmOption(seg, list) {
    if (wantPm == null || seg !== origSeg) return '';
    if ((list || []).some((pm) => String(pm.id) === String(wantPm))) return '';
    const lbl = tx.payment && tx.payment.label ? tx.payment.label : 'Método #' + wantPm;
    const ico = (tx.payment && PM_TYPE_ICONS[tx.payment.type]) || '💳';
    return '<option value="' + esc(wantPm) + '">' + ico + ' ' + esc(lbl) + '</option>';
  }
  const pmOpts = (payMethods || []).map(pmOptionHtml).join('') + injectedPmOption(origSeg, payMethods);
  const viewPeriod = tx.period || (tx.date ? tx.date.slice(0, 7) : null);
  const cur0 = tx.origin_currency === 'USD' ? 'USD' : 'ARS';
  const isRes = tx.reservado === true;
  const recSig =
    tx.recurrente ||
    (tx.recurring_rule_id
      ? {
          rule_id: tx.recurring_rule_id,
          kind: 'instancia',
        }
      : null);
  const recRule = recSig ? await api('/recurrentes/' + recSig.rule_id).catch(() => null) : null;
  const instRule = tx.recurring_rule_id ? recRule : null;
  const recFund = recRule ? recRule.budget_plan_id : tx.budget_plan_id;
  const recPath = recSig ? 'fondos/' + (recFund == null ? 'personal' : recFund) + '/recurrentes' : null;
  const recUntil = (recSig && recSig.until_period) || (recRule && recRule.until_period) || null;
  const recPaused = ((recSig && recSig.status) || (recRule && recRule.status)) === 'pausada';
  const recAvail = tx.recurrente_disponible || null;
  const showRecOpt = !recSig && !!recAvail && (recAvail.ok === true || recAvail.motivo === 'proyecto');
  const amount0 = cur0 === 'USD' && tx.amount_usd != null ? tx.amount_usd : tx.amount_ars;
  const overlay = document.createElement('div');
  overlay.id = 'tx-edit-overlay';
  overlay.className = 'modal-overlay';
  overlay.innerHTML =
    '<div class="modal-sheet xs" role="dialog" aria-modal="true" aria-labelledby="txe-title">' +
    '<div class="sheet-grab" aria-hidden="true"></div>' +
    '<div class="sheet-head">' +
    '<div class="sheet-title" id="txe-title">Editar gasto</div>' +
    '<button type="button" class="sheet-close" id="txe-close" aria-label="Cerrar">&times;</button>' +
    '</div>' +
    (isRes
      ? '<div class="res-band" role="group" aria-label="Estado del gasto"><div class="res-band-t"><b>🕒 Reservado · aún no lo pagas</b>' +
        (isPeriod(viewPeriod) ? periodLabel(viewPeriod, true) + ' · ' : '') +
        'cuenta como gastado del mes.</div>' +
        '<button type="button" class="btn-secondary res-pay" id="txe-pay">Marcar como pagado</button></div>'
      : '') +
    (recSig
      ? '<a class="rec-band" href="#' +
        recPath +
        '" id="txe-rec"><span aria-hidden="true">🔁</span><span>' +
        (recPaused ? 'Recurrente en pausa' : 'Recurrente: cada mes hasta ' + shortMonthYear(recUntil)) +
        ' · <b>Gestionar</b></span>' +
        '<svg class="fd-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></a>'
      : '') +
    xsAmountHtml('txe', 'Monto *', cur0, amountInputText(amount0)) +
    '<div class="xs-field">' +
    '<label class="xs-lab" for="txe-desc">Descripción *</label>' +
    '<input id="txe-desc" class="input-field" type="text" autocomplete="off" value="' +
    esc(tx.description || '') +
    '" aria-describedby="txe-desc-err">' +
    xsErrHtml('txe-desc-err') +
    '</div>' +
    '<div class="sheet-ctx xs-ctx">' +
    '<div class="sheet-ctx-head">Dónde va</div>' +
    '<div class="sheet-ctx-grid">' +
    '<div class="sheet-f" id="txe-plan-field"><label for="txe-plan">Fondo</label>' +
    xsSelHtml(
      'txe-plan',
      '<option value="">Personal</option>' +
        xsPlanOpts(
          instRule
            ? (plans || []).filter(function (p) {
                return p.type !== 'proyecto';
              })
            : plans,
          null,
        ),
      ' aria-describedby="txe-plan-err"',
    ) +
    xsErrHtml('txe-plan-err') +
    '</div>' +
    '<div class="sheet-f" id="txe-pm-field"><label for="txe-pm">Método</label>' +
    xsSelHtml(
      'txe-pm',
      PM_RES_OPTION + pmOpts + pmNewOptionHtml(),
      ' aria-describedby="txe-pm-hint txe-pm-note txe-pm-err"',
    ) +
    xsErrHtml('txe-pm-err') +
    '</div>' +
    '</div>' +
    pmHintHtml('txe-pm-hint') +
    '<div id="txe-pm-note" class="pm-seg-note" role="status" aria-live="polite" hidden></div>' +
    '<div id="txe-more-panel" class="xs-more-panel">' +
    '<div class="sheet-f"><label for="txe-date">Fecha</label>' +
    '<input id="txe-date" class="input-field" type="date" value="' +
    esc(tx.date || today()) +
    '" aria-describedby="txe-date-err">' +
    xsErrHtml('txe-date-err') +
    '</div>' +
    '<div class="sheet-f"><label for="txe-period">Mes de imputación</label>' +
    periodPickerHtml({
      id: 'txe-period',
      value: viewPeriod,
    }) +
    '</div>' +
    '<div class="sheet-f"><label for="txe-cat">Categoría</label>' +
    xsSelHtml('txe-cat', '<option value="">Sin categoría</option>' + xsCategoryOpts(cats)) +
    '</div>' +
    '<div class="sheet-f"><label for="txe-reference">Referencia (opcional)</label>' +
    '<input id="txe-reference" class="input-field" type="text" maxlength="80" list="txe-ref-list" placeholder="Ej.: regalo de mamá, Carrefour">' +
    '<datalist id="txe-ref-list">' +
    (refList || []).map((r) => '<option value="' + esc(r) + '"></option>').join('') +
    '</datalist></div>' +
    '</div>' +
    '</div>' +
    (showRecOpt ? recOptHtml('txe', false) : '') +
    '<div id="txe-form-err" class="xs-form-err" hidden></div>' +
    '<div class="sheet-actions xs-actions">' +
    '<button type="button" id="txe-save" class="btn-primary">Guardar</button>' +
    '<button type="button" id="txe-cancel" class="btn-secondary">Cancelar</button>' +
    '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  wirePeriodPicker(overlay);
  const markDirty = function (e) {
    if (e.isTrusted) overlay.dataset.dirty = '1';
  };
  overlay.addEventListener('input', markDirty);
  overlay.addEventListener('change', markDirty);
  const $ = (sel) => overlay.querySelector(sel);
  $('#txe-cat').value = tx.category_id != null ? String(tx.category_id) : '';
  $('#txe-pm').value = wantPm != null ? String(wantPm) : '';
  $('#txe-plan').value = tx.budget_plan_id != null ? String(tx.budget_plan_id) : '';
  $('#txe-reference').value = tx.reference || '';
  const fit = function () {
    xsFitSelects(overlay);
  };
  const syncSelects = xsWireSelects(overlay, fit);
  let hintSeq = 0;
  async function syncHint() {
    const hint = $('#txe-amount-hint');
    if (xsCurrency(overlay, 'txe') !== 'USD') {
      hint.hidden = true;
      hint.textContent = '';
      return;
    }
    if (!$('#txe-amount-err').hidden) {
      hint.hidden = true;
      return;
    }
    hint.hidden = false;
    const d = $('#txe-date').value;
    const n = parseAmountInput($('#txe-amount').value);
    const base = 'Se guarda en pesos con el dólar blue del ' + (d ? fmtDate(d) : 'día del gasto');
    if (
      n > 0 &&
      tx.origin_currency === 'USD' &&
      d === tx.date &&
      Number(tx.amount_usd) === n &&
      tx.amount_ars != null
    ) {
      hint.innerHTML = base + ': <strong>≈ ' + fmt(tx.amount_ars) + '</strong>.';
      return;
    }
    if (n > 0 && d === today()) {
      const mine = ++hintSeq;
      const blue = await xsBlueToday();
      if (mine !== hintSeq || xsCurrency(overlay, 'txe') !== 'USD') return;
      if (blue) {
        hint.innerHTML = base + ': <strong>≈ ' + fmt(n * blue) + '</strong>.';
        return;
      }
    }
    hint.textContent = base + '.';
  }
  syncHint();
  overlay.querySelectorAll('input[name="txe-cur"]').forEach(function (r) {
    r.addEventListener('change', function () {
      xsFieldErr(overlay, 'txe', 'amount', '');
      syncHint();
    });
  });
  $('#txe-amount').addEventListener('input', function () {
    xsFieldErr(overlay, 'txe', 'amount', '');
    syncHint();
  });
  $('#txe-date').addEventListener('change', function () {
    xsFieldErr(overlay, 'txe', 'date', '');
    syncHint();
  });
  $('#txe-desc').addEventListener('input', function () {
    xsFieldErr(overlay, 'txe', 'desc', '');
  });
  $('#txe-plan').addEventListener('change', function () {
    xsFieldErr(overlay, 'txe', 'plan', '');
    xsFieldErr(overlay, 'txe', 'pm', '');
  });
  const pmById = {};
  const pmIndex = function (list) {
    (list || []).forEach(function (pm) {
      pmById[String(pm.id)] = pm;
    });
  };
  pmIndex(payMethods);
  function pmOf(v) {
    if (pmById[v]) return pmById[v];
    if (wantPm != null && String(wantPm) === v && tx.payment)
      return {
        user_id: tx.payment.owner_id,
        owner_name: tx.payment.owner_name,
        type: tx.payment.type,
      };
    return null;
  }
  function syncPm() {
    const v = $('#txe-pm').value;
    if (v === PM_OPTION_NEW) return;
    const p = $('#txe-period').value;
    pmHintPaint(
      $('#txe-pm-hint'),
      pmHintLines({
        pmId: v,
        pm: pmOf(v),
        meId: state.user ? state.user.id : null,
        edit: true,
        wasRes: isRes,
        loaderId: tx.owner_id,
        loaderName: tx.owner_name,
        periodTxt: isPeriod(p) ? periodLabel(p, true).toLowerCase() : '',
      }),
    );
    fit();
  }
  $('#txe-pm').addEventListener('change', function () {
    xsFieldErr(overlay, 'txe', 'pm', '');
    syncPm();
  });
  $('#txe-period').addEventListener('change', syncPm);
  let saving = false;
  wirePmSegmentReload({
    planSel: $('#txe-plan'),
    pmSel: $('#txe-pm'),
    noteEl: $('#txe-pm-note'),
    saveBtn: $('#txe-save'),
    segName: function (v) {
      if (!v) return 'Personal';
      const pl = (plans || []).find(function (x) {
        return String(x.id) === String(v);
      });
      return pl ? pl.name : 'ese fondo';
    },
    extraOptions: injectedPmOption,
    isSaving: function () {
      return saving;
    },
    onList: pmIndex,
    onChange: syncPm,
  });
  wirePmSelect(
    $('#txe-pm'),
    function (saved) {
      pmIndex([saved]);
      syncPm();
    },
    function () {
      const planSel = $('#txe-plan');
      const planId = planSel && planSel.value ? Number(planSel.value) : null;
      if (planId == null) return null;
      const opt = planSel.options[planSel.selectedIndex];
      return {
        planId: planId,
        fundName: opt ? opt.text : null,
      };
    },
  );
  const recChk = showRecOpt ? $('#txe-rec') : null;
  function syncRec() {
    if (!recChk) return;
    const v = $('#txe-plan').value;
    const pl = v
      ? (plans || []).find(function (x) {
          return String(x.id) === v;
        })
      : null;
    recOptSync(overlay, 'txe', {
      proj: !!(pl && pl.type === 'proyecto'),
      period: $('#txe-period').value,
      fundName: pl ? pl.name : 'Personal',
    });
  }
  if (recChk) {
    recChk.addEventListener('change', syncRec);
    $('#txe-plan').addEventListener('change', syncRec);
    $('#txe-period').addEventListener('change', syncRec);
    syncRec();
  }
  syncPm();
  syncSelects();
  const releaseViewport = xsWireViewport(overlay, fit);
  function close() {
    releaseViewport();
    overlay.remove();
    if (opener && typeof opener.focus === 'function') opener.focus();
  }
  $('#txe-close').addEventListener('click', close);
  $('#txe-cancel').addEventListener('click', close);
  if (recSig)
    $('#txe-rec').addEventListener('click', function (e) {
      e.preventDefault();
      releaseViewport();
      overlay.remove();
      fondosGo(recPath);
    });
  if (isRes)
    $('#txe-pay').addEventListener('click', function () {
      releaseViewport();
      overlay.remove();
      openPaySheet(tx, onSaved, opener);
    });
  overlay.addEventListener('click', function (e) {
    if (e.target === overlay) close();
  });
  overlay.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });
  const descEl = $('#txe-desc');
  if (descEl) descEl.focus();
  function recErr(code) {
    const fundName = (function () {
      const v = $('#txe-plan').value;
      const pl = v
        ? (plans || []).find(function (x) {
            return String(x.id) === v;
          })
        : null;
      return pl ? pl.name : 'Personal';
    })();
    const T = {
      ya_recurrente: [
        'Este gasto ya es Recurrente',
        'Alguien del fondo lo marcó hace un momento. Cierra y vuelve a abrirlo para gestionarlo.',
      ],
      instancia_de_recurrente: [
        'Este gasto es un mes de un recurrente',
        'Ya aparece cada mes. Gestiónalo en Fondos → ' + esc(fundName) + ' → Gastos recurrentes.',
      ],
      gasto_descartado: ['Este mes se descartó', 'Restáuralo desde Gastos recurrentes antes de editarlo.'],
    }[code];
    if (!T) return null;
    const box = $('#txe-form-err');
    box.innerHTML = fundErrBox(T[0], T[1], 'alert');
    box.hidden = false;
    const el = box.querySelector('.pmf-error');
    el.setAttribute('tabindex', '-1');
    return el;
  }
  $('#txe-save').addEventListener('click', async function () {
    const btn = $('#txe-save');
    const desc = $('#txe-desc').value.trim();
    const amount = parseAmountInput($('#txe-amount').value);
    const date = $('#txe-date').value;
    xsFormErr(overlay, 'txe', false);
    ['amount', 'desc', 'date', 'plan', 'pm'].forEach(function (k) {
      xsFieldErr(overlay, 'txe', k, '');
    });
    let first = null;
    if (!(amount > 0)) {
      xsFieldErr(overlay, 'txe', 'amount', 'Escribe cuánto gastaste.');
      first = first || $('#txe-amount');
    }
    if (!desc) {
      xsFieldErr(overlay, 'txe', 'desc', 'Escribe qué gastaste.');
      first = first || $('#txe-desc');
    }
    if (!date) {
      xsFieldErr(overlay, 'txe', 'date', 'Elige la fecha del gasto.');
      first = first || $('#txe-date');
    }
    if (first) {
      first.focus();
      return;
    }
    const planSel = $('#txe-plan');
    saving = true;
    planSel.disabled = true;
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    const pmVal = $('#txe-pm').value;
    const catVal = $('#txe-cat').value;
    const body = {
      description: desc,
      amount_ars: amount,
      date: date,
      period: $('#txe-period').value,
      category_id: catVal ? Number(catVal) : null,
      payment_method_id: pmVal ? Number(pmVal) : null,
      budget_plan_id: planSel.value ? Number(planSel.value) : null,
      reference: $('#txe-reference').value.trim() || null,
      origin_currency: xsCurrency(overlay, 'txe'),
    };
    if (recChk && recChk.checked && !recChk.disabled) body.recurrente = true;
    const origAmt =
      tx.origin_currency === 'USD' && tx.amount_usd != null ? Number(tx.amount_usd) : Number(tx.amount_ars);
    const amtChanged =
      instRule &&
      (Math.abs(amount - origAmt) > 0.004 || body.origin_currency !== (tx.origin_currency === 'USD' ? 'USD' : 'ARS'));
    const catChanged =
      instRule &&
      String(body.category_id == null ? '' : body.category_id) !== String(tx.category_id == null ? '' : tx.category_id);
    let scope = 'solo';
    if (amtChanged || catChanged) {
      scope = await askRecScope({
        desc: desc,
        period: tx.recurring_period,
        from: fmtRecAmount(origAmt, tx.origin_currency),
        to: fmtRecAmount(amount, body.origin_currency),
        amtChanged: amtChanged,
      });
      if (!scope) {
        saving = false;
        planSel.disabled = false;
        btn.disabled = false;
        btn.textContent = 'Guardar';
        btn.focus();
        return;
      }
    }
    try {
      if (scope === 'desde') {
        await api('/recurrentes/' + tx.recurring_rule_id + '/desde', {
          method: 'POST',
          body: JSON.stringify({
            period: tx.recurring_period,
            amount: amount,
            category_id: body.category_id,
          }),
        });
      }
      const saved = await api('/transactions/' + tx.id, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      close();
      if (onSaved) onSaved(saved);
    } catch (e) {
      saving = false;
      planSel.disabled = false;
      btn.disabled = false;
      btn.textContent = 'Guardar';
      if (isReauthError(e)) return;
      const code = (e && (e.code || (e.body && e.body.error))) || null;
      if (code === 'proyecto_sin_recurrentes' && recChk) {
        recOptSync(overlay, 'txe', {
          proj: true,
        });
        planSel.focus();
        return;
      }
      const target = recErr(code) || xsSaveError(overlay, 'txe', e);
      if (target && typeof target.focus === 'function') {
        if (!target.hasAttribute('tabindex') && target.classList.contains('pmf-error'))
          target.setAttribute('tabindex', '-1');
        target.focus();
      }
    }
  });
}
const RES_CHIP =
  '<span class="pm-chip is-res"><span aria-hidden="true">🕒</span><span class="pm-label">Reservado</span></span>';
function puenteRows(puente) {
  const PUENTE_TXT = {
    tarjetas_propias: 'Tus tarjetas',
    tarjetas_pagadas: 'Tarjetas con el resumen ya pagado',
    reservado: 'Reservado',
  };
  return ((puente && puente.lineas) || [])
    .filter(function (l) {
      return Number(l.ars) !== 0;
    })
    .map(function (l) {
      const amt = Number(l.ars);
      if (l.tipo === 'credito_otro') {
        const name = esc(l.display_name || 'otro miembro');
        return {
          html:
            (amt < 0 ? 'Saldo a favor de ' : 'Crédito de ') +
            name +
            (l.is_member === false ? ' (ya no está en el fondo)' : ''),
          amt: amt,
        };
      }
      return {
        html: PUENTE_TXT[l.tipo] || esc(l.tipo),
        amt: amt,
      };
    });
}
function puenteHeading(puente) {
  const pagadas = ((puente && puente.lineas) || []).some(function (l) {
    return l.tipo === 'tarjetas_pagadas' && Number(l.ars) !== 0;
  });
  return pagadas ? 'Lo que Disponible descuenta y En cuenta no:' : 'Todavía no salió de la cuenta:';
}
function resKey(r) {
  return r.id != null ? 'id:' + r.id : 'v:' + r.recurring_rule_id + ':' + r.recurring_period;
}
function resAmountHtml(r) {
  return r.origin_currency === 'USD' && r.amount_usd != null
    ? {
        main: fmtUSD(r.amount_usd),
        sub: '<span class="nw">≈ ' + fmt(r.amount_ars) + '</span> <span class="nw">· sin pagar</span>',
      }
    : {
        main: fmt(r.amount_ars),
        sub: 'sin pagar',
      };
}
function mergeVirtuales(rows, virt, sortKey, sortOrder) {
  if (!virt || !virt.length) return (rows || []).slice();
  if (sortKey !== 'amount' && sortKey !== 'category')
    return sortOrder === 'asc' ? rows.concat(virt) : virt.concat(rows);
  const dir = sortOrder === 'asc' ? 1 : -1;
  const keyOf =
    sortKey === 'amount'
      ? function (x) {
          return Number(x.amount_ars) || 0;
        }
      : function (x) {
          return x.category_name ? String(x.category_name) : null;
        };
  const cmp = function (a, b) {
    const ka = keyOf(a),
      kb = keyOf(b);
    if (sortKey === 'category') {
      if (ka == null && kb == null) return 0;
      if (ka == null) return 1;
      if (kb == null) return -1;
      return (
        dir *
        ka.localeCompare(kb, 'es', {
          sensitivity: 'base',
        })
      );
    }
    return dir * (ka - kb);
  };
  const v = virt.slice().sort(cmp);
  const out = [];
  let i = 0;
  rows.forEach(function (r) {
    while (i < v.length && cmp(v[i], r) < 0) out.push(v[i++]);
    out.push(r);
  });
  return out.concat(v.slice(i));
}
function resTxRow(r, catMap) {
  const cat = (catMap || {})[r.category_id];
  const a = resAmountHtml(r);
  const key = resKey(r);
  const p = r.period || (r.date || '').slice(0, 7);
  const aria =
    esc(r.description) + ', ' + (isRecRow(r) ? 'recurrente, ' : '') + 'reservado, sin pagar, ' + a.main + '. Abrir';
  return (
    '<div class="tx-row is-res">' +
    '<div class="w-9 h-9 rounded-full flex items-center justify-center text-lg flex-shrink-0 cursor-pointer tx-edit-btn" data-res="' +
    key +
    '" style="background:' +
    ((cat && cat.color ? cat.color : '#6c7a8a') + '22') +
    '" aria-hidden="true">' +
    (cat && cat.icon ? cat.icon : '💰') +
    '</div>' +
    '<div class="flex-1 min-w-0 cursor-pointer tx-edit-btn" data-res="' +
    key +
    '" role="button" tabindex="0" aria-label="' +
    aria +
    '">' +
    '<div class="tx-title font-medium text-sm"><span class="tx-title-txt truncate">' +
    esc(r.description) +
    '</span>' +
    resBadgesHtml(r) +
    '</div>' +
    '<div class="text-xs meta-line" style="color:var(--muted)">' +
    '<span class="meta-text">' +
    (isPeriod(p) ? periodLabel(p) : fmtDate(r.date)) +
    ' · ' +
    esc(cat && cat.name ? cat.name : 'Sin categoría') +
    '</span>' +
    RES_CHIP +
    (r.owner_name && state.user && r.owner_id !== state.user.id
      ? '<span class="meta-text">· 👤 ' + esc(r.owner_name) + '</span>'
      : '') +
    '</div>' +
    '</div>' +
    '<div class="text-right flex-shrink-0"><div class="font-semibold text-sm">' +
    a.main +
    '</div><div class="text-xs tx-sub-res">' +
    a.sub +
    '</div></div>' +
    resRowDelHtml(r) +
    '</div>'
  );
}
function isRecRow(r) {
  return !!(r && (r.recurrente != null || r.recurring_rule_id));
}
function resBadgesHtml(r) {
  return isRecRow(r) ? '<span class="badge badge-rec">🔁 Recurrente</span>' : '';
}
function resRowDelHtml(r) {
  if (r.recurring_rule_id) {
    return (
      '<button class="tx-del-btn tx-skip-btn ml-1 text-xl leading-none px-1" data-skip="' +
      resKey(r) +
      '" aria-label="Este mes no va: ' +
      esc(r.description) +
      '">×</button>'
    );
  }
  return r.id != null
    ? '<button class="tx-del-btn ml-1 text-xl leading-none px-1" data-id="' +
        r.id +
        '" aria-label="Eliminar ' +
        esc(r.description) +
        '">×</button>'
    : '<span class="ml-1 px-1" aria-hidden="true"></span>';
}
function resNoticeKey() {
  return 'bt_res_notice2_' + (state.user ? state.user.id : 'x');
}
function resNoticeSeen() {
  try {
    return localStorage.getItem(resNoticeKey()) === '1';
  } catch (_) {
    return true;
  }
}
function markResNoticeSeen() {
  try {
    localStorage.setItem(resNoticeKey(), '1');
  } catch (_) {}
}
async function openPaySheet(row, onDone, opener) {
  const prev = document.getElementById('pay-overlay');
  if (prev) prev.remove();
  opener = opener || document.activeElement;
  const planId = row.budget_plan_id != null ? row.budget_plan_id : null;
  const [payMethods, plans] = await Promise.all([
    api('/payment-methods' + (planId != null ? '?budget_plan_id=' + planId : '')).catch(() => []),
    api('/budget-plans').catch(() => []),
  ]);
  const plan = (plans || []).find(function (p) {
    return p.id === planId;
  });
  const fundName = planId == null ? 'Personal' : plan ? plan.name : 'Fondo';
  const usd = row.origin_currency === 'USD' && row.amount_usd != null;
  const p = row.period || (row.date || '').slice(0, 7);
  const monthName = isPeriod(p) ? MONTHS_FULL[Number(p.slice(5, 7)) - 1].toLowerCase() : 'ese mes';
  const a = resAmountHtml(row);
  const ov = document.createElement('div');
  ov.id = 'pay-overlay';
  ov.className = 'modal-overlay';
  ov.innerHTML =
    '<div class="modal-sheet xs" role="dialog" aria-modal="true" aria-labelledby="pay-t">' +
    '<div class="sheet-grab" aria-hidden="true"></div>' +
    '<div class="sheet-head"><div class="sheet-title" id="pay-t">Marcar como pagado</div>' +
    '<button type="button" class="sheet-close" id="pay-close" aria-label="Cerrar">&times;</button></div>' +
    '<div class="pay-sum"><span class="pay-sum-t">' +
    esc(row.description) +
    '</span><span class="pay-sum-a">' +
    a.main +
    '</span>' +
    '<span class="pay-sum-d">' +
    (row.recurring_rule_id ? '🔁 Recurrente · ' : '') +
    esc(fundName) +
    ' · ' +
    (isPeriod(p) ? periodLabel(p, true) : '') +
    '. El mes no cambia.</span></div>' +
    '<div class="xs-field"><label class="xs-lab" for="pay-pm">¿Con qué lo pagaste? *</label>' +
    xsSelHtml(
      'pay-pm',
      '<option value="">Elige un método</option>' + (payMethods || []).map(pmOptionHtml).join(''),
      ' aria-describedby="pay-pm-err"',
    ) +
    xsErrHtml('pay-pm-err') +
    '</div>' +
    '<div class="pay-two">' +
    '<div class="xs-field"><label class="xs-lab" for="pay-date">Fecha del pago</label>' +
    '<input id="pay-date" class="input-field" type="date" value="' +
    today() +
    '"></div>' +
    '<div class="xs-field"><label class="xs-lab" for="pay-amount">Monto pagado' +
    (usd ? ' (US$)' : '') +
    '</label>' +
    '<input id="pay-amount" class="input-field" type="text" inputmode="decimal" autocomplete="off" value="' +
    esc(amountInputText(usd ? row.amount_usd : row.amount_ars)) +
    '" aria-describedby="pay-amount-hint pay-amount-err"></div>' +
    '</div>' +
    '<p id="pay-amount-hint" class="xs-hint"></p>' +
    xsErrHtml('pay-amount-err') +
    '<div id="pay-form-err" class="xs-form-err" hidden></div>' +
    '<div class="sheet-actions xs-actions">' +
    '<button type="button" class="btn-primary" id="pay-save">Marcar como pagado</button>' +
    '<button type="button" class="btn-secondary" id="pay-cancel">Cancelar</button>' +
    paySheetExtraActionsHtml(row) +
    '</div>' +
    '</div>';
  document.body.appendChild(ov);
  const $ = (s) => ov.querySelector(s);
  const fit = function () {
    xsFitSelects(ov);
  };
  xsWireSelects(ov, fit);
  const release = xsWireViewport(ov, fit);
  let busy = false;
  function close(restore) {
    release();
    ov.remove();
    if (restore !== false && opener && document.contains(opener) && typeof opener.focus === 'function') opener.focus();
  }
  $('#pay-close').addEventListener('click', function () {
    if (!busy) close();
  });
  $('#pay-cancel').addEventListener('click', function () {
    if (!busy) close();
  });
  ov.addEventListener('click', function (e) {
    if (e.target === ov && !busy) close();
  });
  ov.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !busy) close();
  });
  async function syncHint() {
    const hint = $('#pay-amount-hint');
    if (!$('#pay-amount-err').hidden) {
      hint.hidden = true;
      return;
    }
    hint.hidden = false;
    if (!usd) {
      hint.textContent = 'Si pagaste otro monto, cámbialo acá: sólo afecta ' + monthName + '.';
      return;
    }
    const d = $('#pay-date').value;
    const n = parseAmountInput($('#pay-amount').value);
    if (d === today() && n > 0) {
      const blue = await xsBlueToday();
      if (blue) {
        hint.innerHTML =
          '<strong>≈ ' +
          fmt(n * blue) +
          '</strong> con el dólar blue del ' +
          fmtDate(d) +
          ' (' +
          fmt(blue) +
          '). Se fija al guardar.';
        return;
      }
    }
    hint.textContent = 'Se pasa a pesos con el dólar blue del ' + (d ? fmtDate(d) : 'día del pago') + ' al guardar.';
  }
  syncHint();
  $('#pay-amount').addEventListener('input', function () {
    xsFieldErr(ov, 'pay', 'amount', '');
    syncHint();
  });
  $('#pay-date').addEventListener('change', syncHint);
  $('#pay-pm').addEventListener('change', function () {
    xsFieldErr(ov, 'pay', 'pm', '');
  });
  wirePaySheetExtra(ov, row, close, onDone);
  $('#pay-pm').focus();
  $('#pay-save').addEventListener('click', async function () {
    if (busy) return;
    const pm = $('#pay-pm').value;
    const amount = parseAmountInput($('#pay-amount').value);
    xsFieldErr(ov, 'pay', 'pm', '');
    xsFieldErr(ov, 'pay', 'amount', '');
    xsFormErr(ov, 'pay', false);
    let first = null;
    if (!pm) {
      xsFieldErr(ov, 'pay', 'pm', 'Elige con qué lo pagaste: así sabemos si sale de la cuenta o va a la tarjeta.');
      first = $('#pay-pm');
    }
    if (!(amount > 0)) {
      xsFieldErr(ov, 'pay', 'amount', 'Escribe cuánto pagaste.');
      first = first || $('#pay-amount');
    }
    if (first) {
      first.focus();
      return;
    }
    busy = true;
    const btn = $('#pay-save');
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    try {
      let id = row.id;
      if (id == null) {
        const m = await api('/recurrentes/' + row.recurring_rule_id + '/meses/' + row.recurring_period, {
          method: 'PUT',
          body: '{}',
        });
        id = m && m.id;
      }
      await api('/transactions/' + id + '/pagar', {
        method: 'POST',
        body: JSON.stringify({
          payment_method_id: Number(pm),
          date: $('#pay-date').value || today(),
          amount_ars: amount,
          origin_currency: usd ? 'USD' : 'ARS',
        }),
      });
      close(false);
      if (onDone) onDone();
    } catch (e) {
      busy = false;
      btn.disabled = false;
      btn.textContent = 'Marcar como pagado';
      if (isReauthError(e)) return;
      const code = (e && (e.code || (e.body && e.body.error))) || null;
      if (code === 'payment_method_not_allowed') {
        xsFieldErr(
          ov,
          'pay',
          'pm',
          'Ese método no se puede usar en este fondo. Elige uno tuyo o uno activo de alguien del fondo.',
        );
        $('#pay-pm').focus();
        return;
      }
      if (code === 'no_rate_for_usd') {
        xsFieldErr(ov, 'pay', 'amount', 'No hay cotización del dólar para esa fecha. Cambia la fecha del pago.');
        syncHint();
        $('#pay-amount').focus();
        return;
      }
      const box = $('#pay-form-err');
      box.innerHTML =
        code === 'no_es_reservado' ||
        code === 'reservado_no_es_reservado' ||
        code === 'instancia_no_reservada' ||
        code === 'gasto_descartado' ||
        (e && e.httpStatus === 404)
          ? fundErrBox(
              'Este reservado ya no está para pagar',
              'Puede que alguien del fondo ya lo pagó o lo borró. Cierra y mira la lista actualizada.',
              'alert',
            )
          : fundErrBox(
              'No se pudo marcar como pagado',
              'Revisa la conexión y prueba de nuevo. Lo que elegiste sigue aquí.',
              'alert',
            );
      box.hidden = false;
    }
  });
}
function paySheetExtraActionsHtml(row) {
  return row.recurring_rule_id ? '<button type="button" class="pay-skip" id="pay-skip">Este mes no va</button>' : '';
}
function wirePaySheetExtra(ov, row, close, onDone) {
  const b = ov.querySelector('#pay-skip');
  if (b)
    b.addEventListener('click', function () {
      close(false);
      skipRecurrentMonth(row, onDone);
    });
}
let undoTimer = null;
function showUndoBar(text, onUndo) {
  const prev = document.getElementById('undo-bar');
  if (prev) prev.remove();
  clearTimeout(undoTimer);
  const bar = document.createElement('div');
  bar.id = 'undo-bar';
  bar.className = 'undo-bar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span class="undo-txt">' + text + '</span><button type="button" class="undo-btn">Deshacer</button>';
  document.body.appendChild(bar);
  const btn = bar.querySelector('.undo-btn');
  const ae = document.activeElement;
  if (btn && (!ae || ae === document.body || (ae.closest && ae.closest('.tx-row, #pay-overlay')))) btn.focus();
  btn.addEventListener('click', async function () {
    btn.disabled = true;
    btn.textContent = 'Deshaciendo…';
    clearTimeout(undoTimer);
    try {
      await onUndo();
      bar.remove();
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Deshacer';
      bar.querySelector('.undo-txt').textContent = 'No se pudo deshacer. Prueba de nuevo.';
    }
  });
  undoTimer = setTimeout(function tick() {
    if (bar.contains(document.activeElement)) {
      undoTimer = setTimeout(tick, 2000);
      return;
    }
    bar.remove();
  }, 10000);
  return bar;
}
async function skipRecurrentMonth(row, onDone) {
  const rule = row.recurring_rule_id,
    per = row.recurring_period;
  const mes = isPeriod(per) ? MONTHS_FULL[Number(per.slice(5, 7)) - 1].toLowerCase() : 'este mes';
  try {
    await api('/recurrentes/' + rule + '/meses/' + per, {
      method: 'DELETE',
    });
  } catch (e) {
    if (isReauthError(e)) return;
    const code = (e && (e.code || (e.body && e.body.error))) || null;
    showUndoBar(
      code === 'instancia_pagada'
        ? 'Ese mes ya está pagado: si no va, borra el gasto.'
        : 'No se pudo sacar ese mes. Revisa la conexión y prueba de nuevo.',
      null,
    )
      .querySelector('.undo-btn')
      .remove();
    return;
  }
  if (onDone) onDone();
  showUndoBar('<b>' + esc(row.description) + '</b>: ' + mes + ' no va.', async function () {
    await api('/recurrentes/' + rule + '/meses/' + per + '/restaurar', {
      method: 'POST',
    });
    if (onDone) onDone();
  });
}
function fmtRecAmount(n, cur) {
  return cur === 'USD' ? fmtUSD(n) : fmt(n);
}
function askRecScope(o) {
  return new Promise(function (resolve) {
    const per = o.period;
    const mes = isPeriod(per) ? MONTHS_FULL[Number(per.slice(5, 7)) - 1].toLowerCase() : 'este mes';
    const next = isPeriod(per)
      ? MONTHS_FULL[Number(periodAdd(per, 1).slice(5, 7)) - 1].toLowerCase()
      : 'el mes que viene';
    const prev = isPeriod(per) ? MONTHS_FULL[Number(periodAdd(per, -1).slice(5, 7)) - 1] : 'Los meses anteriores';
    const ov = document.createElement('div');
    ov.id = 'scope-overlay';
    ov.className = 'modal-overlay';
    ov.style.zIndex = '45';
    ov.innerHTML =
      '<div class="modal-sheet xs" role="dialog" aria-modal="true" aria-labelledby="scope-t">' +
      '<div class="sheet-grab" aria-hidden="true"></div>' +
      '<div class="sheet-head"><div class="sheet-title" id="scope-t">¿Desde cuándo vale el cambio?</div>' +
      '<button type="button" class="sheet-close" id="scope-close" aria-label="Cerrar">&times;</button></div>' +
      '<p class="scope-diff">' +
      (o.amtChanged
        ? esc(o.desc) + ' pasa de <b>' + o.from + '</b> a <b>' + o.to + '</b>.'
        : esc(o.desc) + ' cambia de categoría.') +
      '</p>' +
      '<fieldset class="scope-opts"><legend class="sr-only">Desde cuándo vale el cambio</legend>' +
      '<label class="scope-opt"><input type="radio" name="scope" value="solo" checked><span>Sólo ' +
      mes +
      '<small>En ' +
      next +
      ' vuelve ' +
      (o.amtChanged ? 'a ' + o.from : 'a lo de antes') +
      '.</small></span></label>' +
      '<label class="scope-opt"><input type="radio" name="scope" value="desde"><span>De ' +
      mes +
      ' en adelante' +
      '<small>' +
      prev +
      ' y los meses anteriores no cambian.</small></span></label>' +
      '</fieldset>' +
      '<div class="sheet-actions xs-actions"><button type="button" class="btn-primary" id="scope-ok">Guardar</button>' +
      '<button type="button" class="btn-secondary" id="scope-back">Volver</button></div>' +
      '</div>';
    document.body.appendChild(ov);
    function done(v) {
      ov.remove();
      resolve(v);
    }
    ov.querySelector('#scope-ok').addEventListener('click', function () {
      const c = ov.querySelector('input[name="scope"]:checked');
      done(c ? c.value : 'solo');
    });
    ov.querySelector('#scope-back').addEventListener('click', function () {
      done(null);
    });
    ov.querySelector('#scope-close').addEventListener('click', function () {
      done(null);
    });
    ov.addEventListener('click', function (e) {
      if (e.target === ov) done(null);
    });
    ov.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(null);
      }
    });
    ov.querySelector('input[name="scope"]:checked').focus();
  });
}
function shortMonthYear(p) {
  return isPeriod(p) ? MONTHS_SHORT[Number(p.slice(5, 7)) - 1].toLowerCase() + ' ' + p.slice(0, 4) : '';
}
function getTheme() {
  return document.documentElement.getAttribute('data-theme') || 'light';
}
function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try {
    localStorage.setItem('bt_theme', t);
  } catch (e) {}
}
function showSignInProblem() {
  document.getElementById('app').classList.add('hidden');
  const scr = document.getElementById('signin-problem');
  const btn = document.getElementById('sp-retry');
  btn.removeAttribute('aria-disabled');
  btn.firstElementChild.textContent = 'Reintentar';
  scr.hidden = false;
  const h = document.getElementById('sp-title');
  try {
    h.focus({
      preventScroll: true,
    });
  } catch (_) {
    h.focus();
  }
}
function showApp() {
  document.getElementById('signin-problem').hidden = true;
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('header-user').textContent = state.user?.displayName || state.user?.username || '';
  navigateTo(initialPageFromHash());
}
const pages = {};
function registerPage(name, fn) {
  pages[name] = fn;
}
const HASH_ROUTES = {
  despioje: 'despioje',
  home: 'home',
  inicio: 'home',
  reconciliation: 'reconciliation',
  conciliar: 'reconciliation',
  income: 'income',
  ingresos: 'income',
};
function pageFromHash(rawHash) {
  const raw = String(rawHash || '');
  let key;
  try {
    key = decodeURIComponent(raw.replace(/^#/, ''));
  } catch (_) {
    key = raw.replace(/^#/, '');
  }
  key = key.trim().toLowerCase();
  if (!key) return null;
  if (fondosRouteFrom(raw)) return pages.fondos ? 'fondos' : null;
  const page = HASH_ROUTES[key];
  return page && pages[page] ? page : null;
}
const FONDOS_SECTIONS = {
  miembros: 'fund',
  aportes: 'fund',
  recurrentes: 'both',
};
function fondosRouteFrom(rawHash) {
  const raw = String(rawHash || '');
  let key;
  try {
    key = decodeURIComponent(raw.replace(/^#/, ''));
  } catch (_) {
    key = raw.replace(/^#/, '');
  }
  const parts = key.trim().toLowerCase().split('/');
  if (parts[0] !== 'fondos' || parts.length > 3) return null;
  if (parts.length === 1)
    return {
      fund: null,
      section: null,
    };
  const fund = parts[1] === 'personal' ? 'personal' : /^[1-9]\d{0,9}$/.test(parts[1]) ? Number(parts[1]) : null;
  if (fund == null) return null;
  if (parts.length === 2)
    return {
      fund: fund,
      section: null,
    };
  const kind = FONDOS_SECTIONS[parts[2]];
  if (!kind || (fund === 'personal' && kind !== 'personal' && kind !== 'both')) return null;
  return {
    fund: fund,
    section: parts[2],
  };
}
function fondosGo(path, replace) {
  const url = '#' + path;
  if (location.hash !== url)
    history[replace ? 'replaceState' : 'pushState'](
      {
        page: 'fondos',
      },
      '',
      url,
    );
  state.fondosFocus = true;
  state.currentPage = null;
  navigateTo('fondos');
}
function initialPageFromHash() {
  return pageFromHash(location.hash) || 'home';
}
let popstateHash = null;
let fondosMountedHash = null;
window.addEventListener('popstate', function (e) {
  if (!state.user) return;
  popstateHash = location.hash;
  if (backGuardRestoring) {
    backGuardRestoring = false;
    return;
  }
  if (backGuard()) return;
  const page = fondosRouteFrom(location.hash)
    ? 'fondos'
    : e.state && e.state.page && pages[e.state.page]
      ? e.state.page
      : pageFromHash(location.hash) || null;
  if (!page) return;
  if (page === 'fondos') state.fondosFocus = true;
  state.currentPage = null;
  navigateTo(page);
});
let backGuardUrl = null;
let backGuardRestoring = false;
function backGuard() {
  const ov = document.getElementById('add-sheet') || document.getElementById('tx-edit-overlay');
  if (!ov) return false;
  const cancel = ov.querySelector('#sheet-cancel, #txe-cancel');
  if (ov.dataset.dirty !== '1') {
    if (cancel) cancel.click();
    return false;
  }
  backGuardUrl = location.href;
  backGuardRestoring = true;
  history.go(1);
  const isAdd = ov.id === 'add-sheet';
  const amt = ov.querySelector(isAdd ? '#sheet-amount' : '#txe-amount');
  const desc = ov.querySelector(isAdd ? '#sheet-desc' : '#txe-desc');
  const cur = ov.querySelector('input[name="' + (isAdd ? 'sheet' : 'txe') + '-cur"]:checked');
  const n = amt ? parseAmountInput(amt.value) : NaN;
  const amtTxt =
    Number.isFinite(n) && n > 0 ? (cur && cur.value === 'USD' ? fmtUSD(n) : fmt(n)) : amt ? amt.value.trim() : '';
  const what = [amtTxt, desc ? desc.value.trim() : ''].filter(Boolean).join(' · ');
  openConfirmSheet({
    title: isAdd ? '¿Descartar este gasto?' : '¿Descartar los cambios?',
    body:
      '<p>' +
      (what
        ? 'Escribiste <strong>' + esc(what) + '</strong> y todavía no lo guardaste.'
        : 'Todavía no guardaste lo que escribiste.') +
      ' Si vuelves atrás, se pierde.</p>',
    actions: [
      {
        label: isAdd ? 'Seguir cargando' : 'Seguir editando',
        cls: 'primary',
        cancel: true,
      },
      {
        label: 'Descartar',
        cls: 'danger',
        run: function (ctl) {
          ctl.close(false);
          ov.dataset.dirty = '';
          if (cancel) cancel.click();
          const to = backGuardUrl;
          backGuardUrl = null;
          if (to) history.back();
        },
      },
    ],
  });
  return true;
}
window.addEventListener('hashchange', function () {
  if (!state.user) return;
  if (popstateHash !== null && location.hash === popstateHash) {
    popstateHash = null;
    return;
  }
  if (state.currentPage === 'fondos' && location.hash === fondosMountedHash) return;
  const page = pageFromHash(location.hash);
  if (!page) return;
  state.currentPage = null;
  navigateTo(page);
});
function navigateTo(page, opts) {
  if (opts && opts.txFilters) state.pendingTxFilters = opts.txFilters;
  if (state.currentPage === page && !opts) return;
  if (page !== 'fondos' && fondosRouteFrom(location.hash))
    history.pushState(
      {
        page: page,
      },
      '',
      location.pathname + location.search,
    );
  state.currentPage = page;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  const el = document.getElementById('page-content');
  resolveScroller(el).scrollTop = 0;
  el.innerHTML = '<div class="flex justify-center py-12"><div class="loading"></div></div>';
  if (pages[page]) {
    Promise.resolve(pages[page](el)).catch((e) => {
      el.innerHTML = '<div class="card text-red-500 text-sm">Error: ' + esc(e.message) + '</div>';
    });
  }
}
registerPage('home', async function (el) {
  const monthNames = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const anchor = thisMonth();
  const currentYear = new Date().getFullYear();
  const home = {
    month: anchor.month,
    year: anchor.year,
    segment: null,
    categoryId: null,
    paymentMethodId: null,
    sortKey: 'date',
    sortOrder: 'desc',
    plans: [],
    segments: [],
    categories: [],
    paymentMethods: [],
    summary: null,
    txPage: null,
    metricsState: 'idle',
    listState: 'idle',
    listSeq: 0,
    metricsSeq: 0,
    invites: [],
    invState: {},
    invShowAll: false,
  };
  el.innerHTML =
    '<div id="home-guia" hidden></div>' +
    '<section id="home-invites" class="hinv-wrap" aria-label="Invitaciones a fondos" hidden></section>' +
    '<section id="home-controls" class="home-controls" aria-label="Filtros"></section>' +
    '<section id="home-metrics" aria-label="Métricas del mes"></section>' +
    '<section id="home-list-head" class="hl-head"></section>' +
    '<section id="home-list" class="card"></section>';
  const $guia = el.querySelector('#home-guia');
  const $invites = el.querySelector('#home-invites');
  const $controls = el.querySelector('#home-controls');
  const $metrics = el.querySelector('#home-metrics');
  const $listHead = el.querySelector('#home-list-head');
  const $list = el.querySelector('#home-list');
  const activeSeg = () =>
    home.segments.find(function (s) {
      return (
        (s.id == null && home.segment == null) ||
        (s.id != null && home.segment != null && String(s.id) === String(home.segment))
      );
    }) ||
    home.segments[0] || {
      id: null,
      name: 'Global',
      kind: 'global',
    };
  const segKind = () => activeSeg().kind;
  function parseSegAttr(v) {
    if (v === 'global') return null;
    if (v === 'none') return 'none';
    return Number(v);
  }
  async function loadCatalogs(opts) {
    const [plans, cats, invites] = await Promise.all([
      api('/budget-plans').catch(() => []),
      api('/categories/flat').catch(() => []),
      api('/invitations').catch(() => null),
    ]);
    if (!(opts && opts.keepInvites)) setInvites(invites);
    home.plans = plans || [];
    home.categories = cats || [];
    const recurrentes = home.plans.filter(function (p) {
      return p.type !== 'proyecto';
    });
    const proyectos = home.plans.filter(function (p) {
      return p.type === 'proyecto';
    });
    home.segments = [
      {
        id: null,
        name: 'Global',
        kind: 'global',
      },
    ]
      .concat([
        {
          id: 'none',
          name: 'Personal',
          kind: 'personal',
        },
      ])
      .concat(
        recurrentes.map(function (p) {
          return {
            id: p.id,
            name: p.name,
            kind: 'fund',
            member_count: p.member_count,
          };
        }),
      )
      .concat(
        proyectos.map(function (p) {
          return {
            id: p.id,
            name: p.name,
            kind: 'project',
          };
        }),
      );
  }
  async function loadPaymentMethods() {
    const segId = home.segment;
    const qs = segId != null && segId !== 'none' ? '?plan_id=' + segId : '';
    home.paymentMethods = (await api('/payment-methods' + qs).catch(() => [])) || [];
  }
  function renderControls() {
    const seg = activeSeg();
    const kind = seg.kind;
    const isGlobal = kind === 'global';
    const isProject = kind === 'project';
    const isPast = home.year < currentYear || (home.year === currentYear && home.month < new Date().getMonth() + 1);
    const s = home.summary;
    const whenHtml = buildMonthSelector({
      month: home.month,
      year: home.year,
      anchorMonth: anchor.month,
      anchorYear: anchor.year,
      currentYear: currentYear,
      isPast: isPast,
      dayOfMonth: s ? s.dayOfMonth : null,
      daysInMonth: s ? s.daysInMonth : null,
      idPrefix: 'home',
    });
    const scopeSub = isGlobal
      ? 'La suma de tus segmentos: Personal + tus fondos.'
      : kind === 'personal'
        ? 'Sólo tuyo, sin fondo: nadie más lo ve.'
        : isProject
          ? 'Los gastos de este proyecto.'
          : 'Sólo los gastos de este fondo.';
    const projectNote = isProject
      ? '<div class="hs-project-note" role="status">' +
        '<span aria-hidden="true">🧱</span>' +
        '<span>Un proyecto se paga con aportes, no con el ingreso del mes: por eso ' +
        '<strong>no entra en Ingresos ni Disponible</strong>. Los gastos y lo que debes ' +
        'en tarjetas sí son todos tuyos.</span>' +
        '</div>'
      : '';
    const catOpts =
      '<option value="">Todas las categorías</option>' +
      '<option value="none"' +
      (home.categoryId === SIN_CAT ? ' selected' : '') +
      '>🏷️ Sin categoría</option>' +
      home.categories
        .filter(function (c) {
          return !c.parent_id;
        })
        .map(function (c) {
          return (
            '<option value="' +
            c.id +
            '"' +
            (home.categoryId === c.id ? ' selected' : '') +
            '>' +
            c.icon +
            ' ' +
            esc(c.name) +
            '</option>' +
            home.categories
              .filter(function (x) {
                return x.parent_id === c.id;
              })
              .map(function (x) {
                return (
                  '<option value="' +
                  x.id +
                  '"' +
                  (home.categoryId === x.id ? ' selected' : '') +
                  '>  └ ' +
                  esc(x.name) +
                  '</option>'
                );
              })
              .join('')
          );
        })
        .join('');
    const pmOpts =
      '<option value="">Todos los métodos</option>' +
      '<option value="reservado"' +
      (home.paymentMethodId === 'reservado' ? ' selected' : '') +
      '>🕒 Reservado</option>' +
      home.paymentMethods
        .map(function (pm) {
          return (
            '<option value="' +
            pm.id +
            '"' +
            (String(home.paymentMethodId) === String(pm.id) ? ' selected' : '') +
            '>' +
            (PM_TYPE_ICONS[pm.type] || '💳') +
            ' ' +
            esc(pm.label || pm.type) +
            '</option>'
          );
        })
        .join('');
    const hasFilters = home.categoryId != null || home.paymentMethodId != null;
    const clearChip = hasFilters
      ? '<button type="button" class="hs-clear" data-role="clear">✕ Limpiar filtros</button>'
      : '';
    $controls.innerHTML =
      '<div class="dh-split">' +
      whenHtml +
      '<div class="dh-sep" role="presentation"></div>' +
      '<div class="dh-scope">' +
      '<div class="dh-eyebrow" id="lbl-scope">Qué estás viendo</div>' +
      buildSegmentSelector({
        segments: home.segments,
        activeId: home.segment,
      }) +
      '<div class="hs-scope-sub" role="status">' +
      scopeSub +
      '</div>' +
      projectNote +
      '</div>' +
      '</div>' +
      '<div class="hs-filters">' +
      '<select class="input-field" data-role="cat" aria-label="Filtrar por categoría">' +
      catOpts +
      '</select>' +
      '<select class="input-field" data-role="pm" aria-label="Filtrar por método de pago">' +
      pmOpts +
      '</select>' +
      '</div>' +
      clearChip;
    scrollRailToActive();
  }
  function paintWhenSub() {
    const target = $controls.querySelector('.dh-when-sub');
    if (!target) return;
    const s = home.summary;
    const isPast = home.year < currentYear || (home.year === currentYear && home.month < new Date().getMonth() + 1);
    const tmp = document.createElement('div');
    tmp.innerHTML = buildMonthSelector({
      month: home.month,
      year: home.year,
      anchorMonth: anchor.month,
      anchorYear: anchor.year,
      currentYear: currentYear,
      isPast: isPast,
      dayOfMonth: s ? s.dayOfMonth : null,
      daysInMonth: s ? s.daysInMonth : null,
      idPrefix: 'home',
    });
    const fresh = tmp.querySelector('.dh-when-sub');
    if (fresh) target.innerHTML = fresh.innerHTML;
  }
  function scrollRailToActive() {
    const active = $controls.querySelector('.hs-seg[aria-pressed="true"]');
    const rail = $controls.querySelector('.hs-rail');
    if (!active || !rail) return;
    rail.scrollLeft = Math.max(0, active.offsetLeft - (rail.clientWidth - active.offsetWidth) / 2);
  }
  function renderMetrics() {
    const seq = ++home.metricsSeq;
    home.metricsState = 'loading';
    if (!home.summary) {
      $metrics.innerHTML = '<div class="flex justify-center py-8"><div class="loading"></div></div>';
    }
    return api('/dashboard/summary?month=' + home.month + '&year=' + home.year + segmentQS(home.segment))
      .then(function (summary) {
        if (seq !== home.metricsSeq) return;
        home.summary = summary;
        home.metricsState = 'ready';
        paintMetrics();
        paintWhenSub();
      })
      .catch(function (e) {
        if (seq !== home.metricsSeq) return;
        home.metricsState = 'error';
        $metrics.innerHTML =
          '<div class="card mb-3" role="alert">' +
          '<div class="font-semibold text-sm" style="color:var(--red)">No pudimos cargar los números de este mes</div>' +
          '<div class="text-xs mt-1" style="color:var(--muted)">' +
          esc(e.message || 'Error de conexión') +
          '</div>' +
          '<button type="button" class="btn-secondary text-sm mt-2" data-role="retry-metrics">Reintentar</button>' +
          '</div>';
      });
  }
  function paintMetrics() {
    const s = home.summary;
    if (!s) {
      $metrics.innerHTML = '';
      return;
    }
    const kind = segKind();
    const isGlobal = kind === 'global';
    const isProject = kind === 'project';
    const isPast = home.year < currentYear || (home.year === currentYear && home.month < new Date().getMonth() + 1);
    const NA = '<span style="color:var(--muted)">No aplica</span>';
    const fs = dispStatus(
      s,
      home.year > currentYear || (home.year === currentYear && home.month > new Date().getMonth() + 1),
    );
    const presIsNeg = (s.presupuesto_ars || 0) < 0;
    const presValue = isProject ? NA : fmtSigned(s.presupuesto_ars);
    const presColor = isProject ? ';color:var(--muted)' : presIsNeg ? ';color:var(--red)' : '';
    const presMicro = isProject
      ? ''
      : presIsNeg
        ? '<div class="text-xs mt-1" style="color:var(--muted);line-height:1.3">⚠️ Asignaste a tus fondos más de lo que te entró.</div>'
        : isGlobal
          ? '<div class="text-xs mt-1" style="color:var(--muted);line-height:1.3">Lo que entró este mes.</div>'
          : '';
    const dispReal = s.disponible_real;
    const ecIsNeg = dispReal && dispReal.disponible_ars < 0;
    const ecBlock =
      isProject || !dispReal
        ? ''
        : '<button type="button" class="ec-toggle" data-role="acc" aria-expanded="false" aria-controls="home-ec-body">' +
          '<span class="ec-lab">En cuenta hoy <span class="acc-chevron" aria-hidden="true">▾</span></span>' +
          '<span class="ec-amt' +
          (ecIsNeg ? ' neg' : '') +
          '">' +
          fmtSigned(dispReal.disponible_ars) +
          '</span>' +
          '</button>' +
          (function () {
            const rows = puenteRows(dispReal.puente);
            if (!rows.length) {
              return (
                '<div class="ec-body" id="home-ec-body" hidden>Ingresos menos lo que ya salió de la cuenta (efectivo y débito). ' +
                'El crédito no salió todavía: se paga al cierre.</div>'
              );
            }
            return (
              '<div class="ec-body has-bridge" id="home-ec-body" hidden>Ingresos menos lo que ya salió de la cuenta (efectivo y débito).' +
              '<span class="ec-bridge-h">' +
              puenteHeading(dispReal.puente) +
              '</span><ul class="ec-bridge">' +
              rows
                .map(function (r) {
                  return '<li><span>' + r.html + '</span><span>' + fmtSigned(r.amt) + '</span></li>';
                })
                .join('') +
              '</ul></div>'
            );
          })();
    const d = s.deuda_cierre || {
      total_ars: 0,
      count: 0,
      solo_ars: 0,
      total_usd: 0,
    };
    const emptyNote =
      s.totals && s.totals.total_ars === 0
        ? '<p class="text-xs mt-2" style="color:var(--muted)">Todavía no cargaste nada en este mes.</p>'
        : '';
    const segCard =
      isGlobal && Array.isArray(s.breakdown_by_segment)
        ? (function () {
            const kv = function (lab, val) {
              return (
                '<div class="seg-kv"><span class="seg-kv-lab">' +
                lab +
                '</span>' +
                '<span class="seg-kv-val' +
                (val < 0 ? ' neg' : '') +
                '">' +
                fmtSigned(val) +
                '</span></div>'
              );
            };
            const rows = s.breakdown_by_segment
              .map(function (x) {
                const bodyId = 'home-seg-' + String(x.segment_key).replace(/[^a-z0-9]+/gi, '-');
                const ico = x.plan_id == null ? '👤' : '🔎';
                const meta = x.is_shared
                  ? '<span class="seg-meta">· ' +
                    x.member_count +
                    ' persona' +
                    (x.member_count === 1 ? '' : 's') +
                    '</span>'
                  : '';
                const overBadge = x.ingresos_ars < 0 ? '<span class="badge badge-warning">⚠️ Sobreasignado</span>' : '';
                const warnBanner =
                  x.ingresos_ars < 0
                    ? '<div class="seg-warn">⚠️ Asignaste a tus fondos más de lo que te entró este mes: ' +
                      'tu Personal queda en rojo hasta ajustar el reparto (Más → Ingresos).</div>'
                    : '';
                const people =
                  x.by_person && x.by_person.length
                    ? '<div class="seg-people"><div class="seg-people-grid">' +
                      '<span class="seg-people-h">Por persona</span>' +
                      '<span class="seg-people-h">Asignó</span>' +
                      '<span class="seg-people-h">Gastó</span>' +
                      x.by_person
                        .map(function (p) {
                          return (
                            '<span class="seg-people-name">' +
                            esc(p.display_name) +
                            '</span>' +
                            '<span class="seg-people-amt">' +
                            fmtSigned(p.ingresos_ars) +
                            '</span>' +
                            '<span class="seg-people-amt">' +
                            fmt(p.gastos_ars) +
                            '</span>'
                          );
                        })
                        .join('') +
                      '</div></div>'
                    : '';
                return (
                  '<div class="seg-row">' +
                  '<button type="button" class="seg-head" data-role="acc" aria-expanded="false" aria-controls="' +
                  bodyId +
                  '">' +
                  '<span class="seg-ico" aria-hidden="true">' +
                  ico +
                  '</span>' +
                  '<span class="seg-name">' +
                  esc(x.name) +
                  '</span>' +
                  meta +
                  overBadge +
                  '<span class="seg-amt' +
                  (x.gastos_ars ? '' : ' seg-amt-zero') +
                  '">' +
                  fmt(x.gastos_ars) +
                  '</span>' +
                  '<span class="acc-chevron" aria-hidden="true">▾</span>' +
                  '</button>' +
                  '<div class="seg-body" id="' +
                  bodyId +
                  '" hidden>' +
                  kv('Ingresos del mes', x.ingresos_ars) +
                  warnBanner +
                  kv('Gastos del mes', x.gastos_ars) +
                  kv('Disponible', x.disponible_ars) +
                  kv('En cuenta hoy', x.en_cuenta_ars) +
                  kv('A pagar al cierre', x.deuda_cierre ? x.deuda_cierre.solo_ars : 0) +
                  people +
                  '</div>' +
                  '</div>'
                );
              })
              .join('');
            return (
              '<div class="card mb-3" id="home-seg-card">' +
              '<div class="flex justify-between items-center mb-1">' +
              '<div class="font-semibold">Detalle por segmento</div>' +
              '<div class="text-xs" style="color:var(--muted)">Gastos de ' +
              monthNames[home.month - 1] +
              '</div>' +
              '</div>' +
              '<div class="seg-list">' +
              rows +
              '</div>' +
              '<div class="seg-foot">' +
              '<div><span class="seg-foot-lab">Global</span>' +
              '<span class="seg-foot-hint">Suma exacta de los segmentos.</span></div>' +
              '<span class="seg-amt">' +
              fmt(s.totals.total_ars) +
              '</span>' +
              '</div>' +
              '</div>'
            );
          })()
        : '';
    const kpiCard =
      isGlobal && s.ahorro_kpi
        ? (function () {
            const ars = s.ahorro_kpi.ars;
            const eyebrow = '<div class="kpi-eyebrow">Tu ahorro del mes</div>';
            if (ars > 0) {
              return (
                '<div class="kpi kpi-pos" role="status">' +
                eyebrow +
                '<div class="kpi-headline"><span class="kpi-verb">Ahorraste</span>' +
                '<span class="kpi-amount">' +
                fmt(ars) +
                '</span></div>' +
                '<div class="kpi-sub">Lo que te entró este mes menos lo que gastaste.</div>' +
                '</div>'
              );
            }
            if (ars < 0) {
              return (
                '<div class="kpi kpi-neg" role="status">' +
                eyebrow +
                '<div class="kpi-headline"><span class="kpi-verb">Gastaste</span>' +
                '<span class="kpi-amount">' +
                fmt(Math.abs(ars)) +
                '</span>' +
                '<span class="kpi-verb">de más</span></div>' +
                '<div class="kpi-sub">Gastaste más de lo que te entró este mes.</div>' +
                '</div>'
              );
            }
            const hasIngreso = (s.presupuesto_ars || 0) > 0;
            const verb = hasIngreso ? 'Quedaste en cero' : 'Sin ahorro por ahora';
            const kSub = hasIngreso
              ? 'Gastaste exactamente lo que te entró este mes.'
              : 'Carga tu ingreso del mes para ver cuánto ahorras.';
            return (
              '<div class="kpi kpi-zero" role="status">' +
              eyebrow +
              '<div class="kpi-headline"><span class="kpi-verb">' +
              verb +
              '</span></div>' +
              '<div class="kpi-sub">' +
              kSub +
              '</div>' +
              '</div>'
            );
          })()
        : '';
    const otrosFondos = s.otros_fondos || {
      total_ars: 0,
      count: 0,
    };
    const fundHint =
      !isGlobal && otrosFondos.total_ars > 0
        ? '<button type="button" id="home-fund-hint" class="fund-hint" data-role="go-global">➕ ' +
          fmt(otrosFondos.total_ars) +
          ' en otros fondos · Ver Global</button>'
        : '';
    const resNotice =
      s.reservado && s.reservado.count > 0 && !resNoticeSeen()
        ? '<div class="res-notice" role="status"><span class="ico" aria-hidden="true">🕒</span>' +
          '<p><b>Reservado ahora es un método de pago.</b>Lo que todavía no pagaste cuenta como gastado del mes. En cuenta hoy no baja hasta que lo pagues.</p>' +
          '<button type="button" data-role="res-notice-close" aria-label="Cerrar el aviso">&times;</button></div>'
        : '';
    $metrics.innerHTML =
      kpiCard +
      fundHint +
      resNotice +
      '<div class="grid grid-cols-2 gap-2 mb-3 home-tiles">' +
      '<div class="card text-center" style="padding:0.75rem 0.5rem">' +
      '<div class="text-xs mb-1" style="color:var(--muted)">Ingresos del mes</div>' +
      '<div class="font-bold" style="font-size:0.95rem' +
      presColor +
      '">' +
      presValue +
      '</div>' +
      presMicro +
      '</div>' +
      '<div class="card text-center" style="padding:0.75rem 0.5rem">' +
      '<div class="text-xs mb-1" style="color:var(--muted)">Disponible</div>' +
      '<div class="font-bold" style="font-size:0.95rem' +
      (isProject ? '' : ';color:' + fs.color) +
      '">' +
      (isProject ? NA : fmtSigned(s.disponible_ars)) +
      '</div>' +
      (!isProject && fs.toco
        ? '<div class="text-xs font-semibold mt-0.5" style="color:var(--red)">' + fs.label + '</div>'
        : '') +
      ecBlock +
      '</div>' +
      '</div>' +
      '<div class="grid grid-cols-2 gap-3 mb-3 home-tiles">' +
      '<div class="card text-center">' +
      '<div class="text-xs mb-1" style="color:var(--muted)">Gastos del mes</div>' +
      '<div class="text-xl font-bold" style="color:var(--accent)">' +
      fmt(s.totals.total_ars) +
      '</div>' +
      (s.totals.total_usd_origen > 0
        ? '<div class="text-xs" style="color:var(--muted)">' + fmtUSD(s.totals.total_usd_origen) + ' en dólares</div>'
        : '') +
      emptyNote +
      '</div>' +
      '<div class="card text-center">' +
      '<div class="text-xs mb-1" style="color:var(--muted)">A pagar al cierre</div>' +
      '<div class="text-xl font-bold">' +
      fmt(d.solo_ars != null ? d.solo_ars : d.total_ars) +
      '</div>' +
      '<div class="text-xs" style="color:var(--muted)">' +
      (isProject ? 'tus tarjetas · igual con proyecto' : 'tus tarjetas') +
      '</div>' +
      '</div>' +
      '</div>' +
      segCard +
      deudaCierreCard() +
      catDetailCard();
  }
  function deudaCierreCard() {
    const s = home.summary;
    if (!s) return '';
    const isGlobal = segKind() === 'global';
    const isFund = segKind() === 'fund';
    const co = isFund && s.credito_otros ? s.credito_otros : null;
    const others = co
      ? (co.by_owner || []).filter(function (o) {
          return Number(o.solo_ars) !== 0 || Number(o.total_usd) !== 0;
        })
      : [];
    const d = s.deuda_cierre || {
      total_ars: 0,
      count: 0,
    };
    const rows = d.breakdown || [];
    const hasDebt = d.total_ars > 0;
    const resHtml = resBlockHtml(s);
    const resHead =
      s.reservado && s.reservado.count > 0
        ? '<span class="dc-head-res">🕒 Reservado ' + fmt(s.reservado.total_ars) + '</span>'
        : '';
    const labelHtml = function (label) {
      const m = String(label || '').match(/^(.*?)\s*(···.*)$/);
      return m ? esc(m[1]) + ' <span class="dc-owner">' + esc(m[2]) + '</span>' : esc(label);
    };
    const usdAmt = function (totalUsd) {
      return totalUsd > 0
        ? '<span class="dc-amt-usd">' + fmtUSD(totalUsd) + '</span>'
        : '<span class="dc-amt-usd dc-amt-usd-empty" aria-hidden="true">&nbsp;</span>';
    };
    if (!hasDebt && !others.length) {
      return (
        '<div class="card mb-3" id="home-dc-card">' +
        '<div class="dc-head">' +
        '<div>' +
        '<div class="dc-eyebrow">🔴 A pagar al cierre · tus tarjetas</div>' +
        '<div class="font-bold" style="font-size:1.05rem;color:var(--text)">' +
        fmt(d.total_ars) +
        '</div>' +
        resHead +
        '</div>' +
        '<div class="dc-meta">Nada por pagar<br>este mes</div>' +
        '</div>' +
        resHtml +
        '</div>'
      );
    }
    const segDebtRows =
      isGlobal && Array.isArray(s.breakdown_by_segment)
        ? s.breakdown_by_segment.filter(function (x) {
            return x.deuda_cierre && (x.deuda_cierre.solo_ars > 0 || x.deuda_cierre.total_usd > 0);
          })
        : [];
    const segDebtHtml = segDebtRows.length
      ? '<div class="dc-group-lab">Por segmento</div>' +
        '<div class="dc-list" role="list">' +
        segDebtRows
          .map(function (x) {
            return (
              '<div class="dc-row" role="listitem">' +
              '<div class="dc-label">' +
              (x.plan_id == null ? '👤' : '🔎') +
              ' ' +
              esc(x.name) +
              '</div>' +
              '<div class="dc-amounts">' +
              '<span class="dc-amt">' +
              fmt(x.deuda_cierre.solo_ars) +
              '</span>' +
              usdAmt(x.deuda_cierre.total_usd) +
              '</div>' +
              '</div>'
            );
          })
          .join('') +
        '</div>'
      : '';
    const collapsed = isGlobal;
    return (
      '<div class="card dc-card mb-3" id="home-dc-card">' +
      '<button type="button" class="dc-head" data-role="acc"' +
      ' aria-expanded="' +
      (collapsed ? 'false' : 'true') +
      '" aria-controls="home-dc-body">' +
      '<div>' +
      '<div class="dc-eyebrow">🔴 A pagar al cierre · ' +
      (isFund ? 'tarjetas del fondo' : 'tus tarjetas') +
      '</div>' +
      (isFund
        ? '<div class="font-bold" style="font-size:1.05rem">' +
          fmtSigned(Number(d.solo_ars || 0) + Number(co ? co.solo_ars : 0)) +
          '</div>' +
          (others.length
            ? '<span class="dc-head-split"><span class="nw">' +
              fmt(d.solo_ars || 0) +
              ' tuyo</span> · <span class="nw">' +
              fmtSigned(co.solo_ars) +
              ' de otros</span></span>'
            : '')
        : '<div class="font-bold" style="font-size:1.05rem">' + fmt(d.solo_ars) + '</div>') +
      resHead +
      '</div>' +
      '<div class="dc-meta">Crédito + Préstamo<br>de ' +
      monthNames[home.month - 1] +
      '</div>' +
      '<span class="acc-chevron" aria-hidden="true">▾</span>' +
      '</button>' +
      '<div class="dc-body" id="home-dc-body"' +
      (collapsed ? ' hidden' : '') +
      '>' +
      (segDebtHtml ? '<div class="dc-group-lab">Por tarjeta</div>' : '') +
      (isFund
        ? '<div class="dc-group-lab">Tus tarjetas</div>' +
          (hasDebt ? '' : '<p class="dc-sub">Nada tuyo por pagar este mes.</p>')
        : '') +
      '<div class="dc-list" role="list">' +
      rows
        .map(function (row) {
          return (
            '<div class="dc-row" role="listitem">' +
            '<div class="dc-label">' +
            labelHtml(row.label) +
            '</div>' +
            '<div class="dc-amounts">' +
            '<span class="dc-amt">' +
            fmt(row.solo_ars) +
            '</span>' +
            usdAmt(row.total_usd) +
            '</div>' +
            '</div>'
          );
        })
        .join('') +
      '</div>' +
      segDebtHtml +
      (isFund && !hasDebt
        ? ''
        : '<div class="dc-foot">' +
          '<div class="dc-foot-lab">' +
          (isFund ? 'Tu total a pagar' : 'Total a pagar') +
          '<span class="dc-foot-hint">' +
          (isGlobal
            ? 'Tus tarjetas, las use quien las use. No incluye proyectos.'
            : 'Sólo tarjetas a tu nombre, las use quien las use.') +
          '</span>' +
          '</div>' +
          '<div class="dc-amounts">' +
          '<span class="dc-amt">' +
          fmt(d.solo_ars) +
          '</span>' +
          usdAmt(d.total_usd) +
          '</div>' +
          '</div>') +
      (others.length
        ? '<div class="dc-others"><div class="dc-group-lab">De otros del fondo</div><p class="dc-sub">Lo paga cada uno. No suma a tu total.</p>' +
          '<div class="dc-list" role="list">' +
          others
            .map(function (o) {
              const neg = Number(o.solo_ars) < 0;
              return (
                '<div class="dc-row" role="listitem"><div class="dc-label">' +
                (neg ? 'Saldo a favor de ' : 'Crédito de ') +
                esc(o.display_name) +
                (o.is_member === false ? ' (ya no está en el fondo)' : '') +
                '</div><div class="dc-amounts"><span class="dc-amt">' +
                fmtSigned(o.solo_ars) +
                '</span>' +
                usdAmt(o.total_usd) +
                '</div></div>'
              );
            })
            .join('') +
          '</div></div>'
        : '') +
      resHtml +
      '</div>' +
      '</div>'
    );
  }
  function resBlockHtml(s) {
    const r = s.reservado || {};
    const late = s.reservado_vencido || {};
    let lateHtml = '';
    if (late.count > 0 && s.is_current_month && isPeriod(late.latest_period)) {
      const lp = late.latest_period;
      const mName =
        MONTHS_FULL[Number(lp.slice(5, 7)) - 1].toLowerCase() +
        (Number(lp.slice(0, 4)) !== currentYear ? ' ' + lp.slice(0, 4) : '');
      lateHtml =
        '<button type="button" class="dc-late" data-role="res-late" data-p="' +
        lp +
        '"><span aria-hidden="true">⏳</span><span>' +
        (late.count === 1 ? 'Queda 1 reservado' : 'Quedan ' + late.count + ' reservados') +
        ' de meses anteriores sin pagar (' +
        fmt(late.total_ars) +
        '). ' +
        '<b>Ver ' +
        mName +
        ' ›</b></span></button>';
    }
    if (!(r.count > 0) && !lateHtml) return '';
    const me = state.user ? state.user.id : null;
    const people = (Array.isArray(r.by_person) ? r.by_person : []).slice().sort(function (a, b) {
      return (String(a.user_id) === String(me) ? -1 : 0) - (String(b.user_id) === String(me) ? -1 : 0);
    });
    const peopleHtml =
      people.length >= 2
        ? '<div class="dc-list" role="list" aria-label="Reservado por persona">' +
          people
            .map(function (x) {
              const name =
                esc(x.display_name || 'Alguien') +
                (String(x.user_id) === String(me) ? ' (tú)' : x.is_member === false ? ' (ya no está en el fondo)' : '');
              return (
                '<div class="dc-row is-person" role="listitem"><div class="dc-label">' +
                name +
                '</div>' +
                '<div class="dc-amounts"><span class="dc-amt">' +
                fmt(x.total_ars) +
                '</span></div></div>'
              );
            })
            .join('') +
          '</div>'
        : '';
    const n = Number(r.count) || 0;
    return (
      '<div class="dc-res">' +
      (n > 0
        ? '<div class="dc-res-head"><div class="dc-group-lab">🕒 Reservado · sin pagar</div><span class="dc-res-tot">' +
          fmt(r.total_ars) +
          '</span></div>' +
          '<p class="dc-sub">Cuenta como gastado del mes. No suma a la deuda de tarjetas.</p>' +
          peopleHtml +
          '<button type="button" class="dc-late dc-res-go" data-role="res-go"><span aria-hidden="true">📋</span><span>' +
          (n === 1 ? '1 gasto sin pagar.' : n + ' gastos sin pagar.') +
          ' <b>Ver en la lista ›</b></span></button>'
        : '') +
      lateHtml +
      '</div>'
    );
  }
  function catDetailCard() {
    const s = home.summary;
    if (!s || !Array.isArray(s.byCategory)) return '';
    const withSpend = s.byCategory.filter(function (c) {
      return c.total_ars > 0;
    });
    if (!withSpend.length) return '';
    return (
      '<div class="card mb-3">' +
      '<div class="font-semibold mb-3">Detalle</div>' +
      withSpend
        .map(function (c) {
          return (
            '<button type="button" class="mb-3 home-cat-row" data-cat-id="' +
            (c.id || '') +
            '"' +
            ' aria-label="Ver sólo los gastos de ' +
            esc(c.name || 'Sin categoría') +
            '">' +
            '<div class="flex justify-between text-sm mb-1">' +
            '<span>' +
            (c.icon || '💰') +
            ' ' +
            esc(c.name || 'Sin categoría') +
            '</span>' +
            '<span class="font-semibold">' +
            fmt(c.total_ars) +
            ' <span style="color:var(--muted)" class="text-xs">›</span></span>' +
            '</div>' +
            '</button>'
          );
        })
        .join('') +
      '</div>'
    );
  }
  function renderList() {
    const seq = ++home.listSeq;
    home.listState = 'loading';
    if (!home.txPage) {
      $list.innerHTML = '<div class="flex justify-center py-8"><div class="loading"></div></div>';
    }
    const catParam =
      home.categoryId === SIN_CAT ? '&category=none' : home.categoryId ? '&category=' + home.categoryId : '';
    const pmParam =
      home.paymentMethodId === 'reservado'
        ? '&payment_method=reservado'
        : home.paymentMethodId
          ? '&payment_method=' + home.paymentMethodId
          : '';
    const sortParam = '&sort=' + home.sortKey + '&order=' + home.sortOrder;
    const url =
      '/transactions?month=' +
      home.month +
      '&year=' +
      home.year +
      '&limit=200' +
      catParam +
      sortParam +
      segmentQS(home.segment) +
      pmParam;
    return api(url)
      .then(function (res) {
        if (seq !== home.listSeq) return;
        home.txPage = res;
        home.listState = 'ready';
        paintList();
      })
      .catch(function (e) {
        if (seq !== home.listSeq) return;
        home.listState = 'error';
        $listHead.innerHTML = '';
        $list.innerHTML =
          '<div class="text-center py-6" role="alert">' +
          '<div class="font-semibold text-sm" style="color:var(--red)">No pudimos cargar tus gastos</div>' +
          '<div class="text-xs mt-1" style="color:var(--muted)">' +
          esc(e.message || 'Error de conexión') +
          '</div>' +
          '<button type="button" class="btn-secondary text-sm mt-2" data-role="retry-list">Reintentar</button>' +
          '</div>';
      });
  }
  function paintList() {
    const res = home.txPage;
    const kind = segKind();
    const totalLabel =
      kind === 'global'
        ? 'Total del mes (Global)'
        : kind === 'personal'
          ? 'Total del mes en Personal'
          : kind === 'project'
            ? 'Total del mes en este proyecto'
            : 'Total del mes en este fondo';
    $listHead.innerHTML = buildListHeadHtml({
      totalLabel: totalLabel,
      totalVisible: fmt((res && res.sum_amount_ars) || 0),
      sortKey: home.sortKey,
      sortOrder: home.sortOrder,
    });
    const catMap = {};
    home.categories.forEach(function (c) {
      catMap[c.id] = c;
    });
    const rows = mergeVirtuales((res && res.data) || [], (res && res.virtuales) || [], home.sortKey, home.sortOrder);
    home.listRows = rows;
    if (!rows.length) {
      const filtered = home.categoryId != null || home.paymentMethodId != null;
      if (home.paymentMethodId === 'reservado') {
        $list.innerHTML =
          '<div class="text-center py-8 hl-empty-res">' +
          '<div class="text-3xl mb-2" aria-hidden="true">🕒</div>' +
          '<div class="font-semibold text-sm">Nada reservado en ' +
          MONTHS_FULL[home.month - 1].toLowerCase() +
          '</div>' +
          '<div class="text-xs mt-1" style="color:var(--text);line-height:1.4">Todo lo de este mes ya tiene método de pago.</div>' +
          '<button type="button" class="btn-secondary text-sm mt-3" data-role="clear">✕ Limpiar filtros</button>' +
          '</div>';
        return;
      }
      $list.innerHTML = filtered
        ? '<div class="text-center py-8">' +
          '<div class="text-3xl mb-2" aria-hidden="true">🔎</div>' +
          '<div class="font-semibold text-sm">Ningún gasto con estos filtros</div>' +
          '<div class="text-xs mt-1" style="color:var(--muted)">Prueba quitando la categoría o el método.</div>' +
          '<button type="button" class="btn-secondary text-sm mt-3" data-role="clear">✕ Limpiar filtros</button>' +
          '</div>'
        : '<div class="text-center py-8">' +
          '<div class="text-3xl mb-2" aria-hidden="true">🦍</div>' +
          '<div class="font-semibold text-sm">Sin gastos en ' +
          monthNames[home.month - 1] +
          '</div>' +
          '<div class="text-xs mt-1" style="color:var(--muted);line-height:1.4">Carga tu primer gasto del mes y acá lo vas a ver.</div>' +
          '</div>';
      return;
    }
    $list.innerHTML = rows
      .map(function (tx) {
        return txRow(tx, catMap);
      })
      .join('');
  }
  function listRowByKey(key) {
    return (
      (home.listRows || []).find(function (x) {
        return resKey(x) === key;
      }) || null
    );
  }
  function persist() {
    if (state.user && state.user.id != null) saveFilters(state.user.id, home);
    publishFilters();
  }
  function publishFilters() {
    const seg = activeSeg();
    state.homeFilters = {
      month: home.month,
      year: home.year,
      segment: home.segment,
      categoryId: home.categoryId,
      paymentMethodId: home.paymentMethodId,
      segmentKind: seg.kind,
      segmentName: seg.name,
    };
  }
  state.homeRefresh = function () {
    renderMetrics();
    renderList();
  };
  function onMonthOrSegmentChange() {
    persist();
    renderControls();
    renderMetrics();
    renderList();
  }
  function onListFilterChange() {
    persist();
    renderList();
  }
  function afterTxMutation() {
    renderMetrics();
    renderList();
  }
  $controls.addEventListener('click', function (ev) {
    const segBtn = ev.target.closest('.hs-seg');
    if (segBtn) {
      const next = parseSegAttr(segBtn.dataset.seg);
      if (String(next) === String(home.segment)) return;
      home.segment = next;
      home.paymentMethodId = null;
      loadPaymentMethods().then(onMonthOrSegmentChange);
      return;
    }
    const monthBtn = ev.target.closest('.dh-month, .dh-back');
    if (monthBtn && monthBtn.dataset.m) {
      home.month = Number(monthBtn.dataset.m);
      home.year = Number(monthBtn.dataset.y);
      onMonthOrSegmentChange();
      return;
    }
    if (ev.target.closest('[data-role="clear"]')) {
      home.categoryId = null;
      home.paymentMethodId = null;
      renderControls();
      onListFilterChange();
      return;
    }
    if (ev.target.closest('[data-role="retry-metrics"]')) {
      renderMetrics();
      return;
    }
  });
  $controls.addEventListener('change', function (ev) {
    const role = ev.target.dataset ? ev.target.dataset.role : null;
    if (role === 'cat') {
      const v = ev.target.value;
      home.categoryId = v === 'none' ? SIN_CAT : v ? Number(v) : null;
      renderControls();
      onListFilterChange();
      return;
    }
    if (role === 'pm') {
      const v = ev.target.value;
      home.paymentMethodId = v === 'reservado' ? 'reservado' : v ? Number(v) : null;
      renderControls();
      onListFilterChange();
      return;
    }
    if (ev.target.id === 'home-other-month') {
      const parts = String(ev.target.value).split('|');
      home.month = Number(parts[0]);
      home.year = Number(parts[1]);
      onMonthOrSegmentChange();
    }
  });
  $metrics.addEventListener('click', function (ev) {
    const acc = ev.target.closest('[data-role="acc"]');
    if (acc) {
      const open = acc.getAttribute('aria-expanded') === 'true';
      const body = document.getElementById(acc.getAttribute('aria-controls'));
      acc.setAttribute('aria-expanded', String(!open));
      if (body) body.hidden = open;
      return;
    }
    if (ev.target.closest('[data-role="retry-metrics"]')) {
      renderMetrics();
      return;
    }
    if (ev.target.closest('[data-role="res-notice-close"]')) {
      markResNoticeSeen();
      const n = $metrics.querySelector('.res-notice');
      if (n) n.remove();
      return;
    }
    if (ev.target.closest('[data-role="res-go"]')) {
      home.paymentMethodId = 'reservado';
      persist();
      renderControls();
      renderList().then(function () {
        const head = $listHead.querySelector('.hl-total');
        if (!head) return;
        head.setAttribute('tabindex', '-1');
        head.scrollIntoView({
          block: 'start',
        });
        head.focus({
          preventScroll: true,
        });
      });
      return;
    }
    const lateBtn = ev.target.closest('[data-role="res-late"]');
    if (lateBtn && isPeriod(lateBtn.dataset.p)) {
      home.month = Number(lateBtn.dataset.p.slice(5, 7));
      home.year = Number(lateBtn.dataset.p.slice(0, 4));
      onMonthOrSegmentChange();
      return;
    }
    if (ev.target.closest('[data-role="go-global"]')) {
      home.segment = null;
      home.paymentMethodId = null;
      loadPaymentMethods().then(onMonthOrSegmentChange);
    }
  });
  $list.addEventListener('keydown', function (ev) {
    if (
      (ev.key === 'Enter' || ev.key === ' ') &&
      ev.target.matches &&
      ev.target.matches('.tx-edit-btn[data-res][role="button"]')
    ) {
      ev.preventDefault();
      ev.target.click();
    }
  });
  $listHead.addEventListener('change', function (ev) {
    if (ev.target.dataset && ev.target.dataset.role === 'sort') {
      const parts = String(ev.target.value).split('|');
      home.sortKey = parts[0];
      home.sortOrder = parts[1];
      onListFilterChange();
    }
  });
  $list.addEventListener('click', async function (ev) {
    if (ev.target.closest('[data-role="clear"]')) {
      home.categoryId = null;
      home.paymentMethodId = null;
      renderControls();
      onListFilterChange();
      return;
    }
    if (ev.target.closest('[data-role="retry-list"]')) {
      renderList();
      return;
    }
    const skip = ev.target.closest('.tx-skip-btn');
    if (skip) {
      const r = listRowByKey(skip.dataset.skip);
      if (r) skipRecurrentMonth(r, afterTxMutation);
      return;
    }
    const del = ev.target.closest('.tx-del-btn');
    if (del) {
      if (!confirm('¿Eliminar este gasto?')) return;
      try {
        await api('/transactions/' + del.dataset.id, {
          method: 'DELETE',
        });
        afterTxMutation();
      } catch (e) {
        alert(e.message);
      }
      return;
    }
    const edit = ev.target.closest('.tx-edit-btn');
    if (edit && edit.dataset.res) {
      const r = listRowByKey(edit.dataset.res);
      if (!r) return;
      let base = r;
      if (r.id == null && r.recurring_rule_id) {
        const m = await api('/recurrentes/' + r.recurring_rule_id + '/meses/' + r.recurring_period, {
          method: 'PUT',
          body: '{}',
        }).catch(function () {
          return null;
        });
        base =
          m && m.id != null
            ? Object.assign({}, r, {
                id: m.id,
                virtual: false,
              })
            : r;
      }
      if (base.id == null) {
        openPaySheet(r, afterTxMutation, edit);
        return;
      }
      openTxEditModal(base, afterTxMutation);
      return;
    }
    if (edit) {
      const tx = ((home.txPage && home.txPage.data) || []).find(function (t) {
        return t.id === Number(edit.dataset.id);
      });
      if (tx) openTxEditModal(tx, afterTxMutation);
      return;
    }
  });
  $metrics.addEventListener('click', function (ev) {
    const row = ev.target.closest('.home-cat-row');
    if (!row) return;
    home.categoryId = row.dataset.catId ? Number(row.dataset.catId) : SIN_CAT;
    persist();
    renderControls();
    renderList();
    const head = $listHead.querySelector('.hl-total');
    if (head) {
      head.setAttribute('tabindex', '-1');
      head.focus();
    }
  });
  const HINV_MAX = 2;
  const HINV_ROLE_TXT = {
    member: 'Entras como <b>usuario</b>: vas a ver el fondo y cargar gastos y aportes.',
    admin: 'Entras como <b>admin</b>: además vas a poder invitar gente, cambiar roles y sacar a otros.',
  };
  function setInvites(list) {
    home.invites = (Array.isArray(list) ? list : []).slice().sort(function (a, b) {
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    home.invState = {};
    home.invShowAll = false;
  }
  function homeInviteHtml(i, o) {
    const fund = esc(i.fund && i.fund.name);
    const who = esc(i.invited_by_name);
    const tId = 'hinv-t-' + i.id;
    const open =
      '<article class="hinv' +
      (o.done ? ' is-done' : '') +
      '" data-inv-id="' +
      i.id +
      '" aria-labelledby="' +
      tId +
      '" tabindex="-1">';
    if (o.done === 'accepted')
      return (
        open +
        '<div class="hinv-done" role="status"><span class="ico" aria-hidden="true">✓</span><div id="' +
        tId +
        '">' +
        'Ya estás en <b>' +
        fund +
        '</b>. Lo encuentras en el selector de abajo.' +
        '<div class="hinv-actions"><button type="button" class="dsp-btn primary hinv-go" data-hinv="go" aria-label="Ver ' +
        fund +
        '">Ver ' +
        fund +
        '</button></div></div></div></article>'
      );
    if (o.done === 'rejected')
      return (
        open +
        '<div class="hinv-done is-neutral" role="status"><span class="ico" aria-hidden="true">✕</span><div id="' +
        tId +
        '">' +
        'Rechazaste la invitación a <b>' +
        fund +
        '</b>. No vas a ver nada de ese fondo.</div></div></article>'
      );
    if (o.done === 'expired')
      return (
        open +
        '<div class="hinv-done is-neutral" role="alert"><span class="ico" aria-hidden="true">⌛</span><div id="' +
        tId +
        '">' +
        'La invitación a <b>' +
        fund +
        '</b> venció. Si quieres entrar, pídele a ' +
        who +
        ' que te invite de nuevo.' +
        '<div class="hinv-actions"><button type="button" class="dsp-btn" data-hinv="dismiss">Entendido</button></div></div></div></article>'
      );
    if (o.done === 'gone')
      return (
        open +
        '<div class="hinv-done is-neutral" role="alert"><span class="ico" aria-hidden="true">⊘</span><div id="' +
        tId +
        '">' +
        'Esta invitación a <b>' +
        fund +
        '</b> ya no está activa: puede que haya vencido o que la hayan cancelado. Si quieres entrar, pídele a alguien del fondo que te invite de nuevo.' +
        '<div class="hinv-actions"><button type="button" class="dsp-btn" data-hinv="refresh">Actualizar</button></div></div></div></article>'
      );
    const err = o.err
      ? fundErrBox('No pude responder la invitación', 'Revisa la conexión y prueba de nuevo.', 'alert')
      : '';
    let actions;
    if (o.confirmReject) {
      actions =
        '<div class="hinv-confirm" role="group" aria-labelledby="hinv-cq-' +
        i.id +
        '"><p id="hinv-cq-' +
        i.id +
        '">¿Rechazar la invitación a <b>' +
        fund +
        '</b>? ' +
        who +
        ' va a ver que la rechazaste y no te va a poder volver a invitar a este fondo por 7 días.</p>' +
        err +
        (o.busy
          ? '<div class="hinv-actions"><button type="button" class="dsp-btn danger-primary" disabled aria-busy="true"><span class="loading" aria-hidden="true"></span> Rechazando…</button><button type="button" class="dsp-btn" disabled>Volver</button></div>'
          : '<div class="hinv-actions"><button type="button" class="dsp-btn danger-primary" data-hinv="reject-yes" aria-label="Sí, rechazar la invitación a ' +
            fund +
            '">Sí, rechazar</button><button type="button" class="dsp-btn" data-hinv="reject-back">Volver</button></div>') +
        '</div>';
    } else if (o.busy) {
      actions =
        err +
        '<div class="hinv-actions"><button type="button" class="dsp-btn primary" disabled aria-busy="true"><span class="loading" aria-hidden="true"></span> Aceptando…</button><button type="button" class="dsp-btn" disabled>Rechazar</button></div>';
    } else {
      actions =
        err +
        '<div class="hinv-actions"><button type="button" class="dsp-btn primary hinv-accept" data-hinv="accept" aria-label="Aceptar la invitación a ' +
        fund +
        '">Aceptar</button>' +
        '<button type="button" class="dsp-btn hinv-reject" data-hinv="reject" aria-label="Rechazar la invitación a ' +
        fund +
        '">Rechazar</button></div>';
    }
    return (
      open +
      '<div class="hinv-eyebrow"><span aria-hidden="true">👥</span> Invitación a un fondo</div>' +
      '<p class="hinv-text" id="' +
      tId +
      '"><b>' +
      who +
      '</b> te invita a <b>' +
      fund +
      '</b></p>' +
      '<div class="hinv-meta">' +
      (i.fund && i.fund.type === 'proyecto' ? 'Fondo de proyecto' : 'Fondo recurrente') +
      ' · vence el ' +
      fmtTs(i.expires_at) +
      '</div>' +
      '<div class="hinv-role">' +
      (HINV_ROLE_TXT[i.role] || HINV_ROLE_TXT.member) +
      ' Al aceptar, los miembros van a ver lo que cargues en este fondo y tus métodos de pago.</div>' +
      (o.confirmReject ? '' : '<p class="hinv-safe">Si no conoces a ' + who + ', recházala.</p>') +
      actions +
      '</article>'
    );
  }
  function renderInvites() {
    const list = home.invites || [];
    if (!list.length) {
      $invites.hidden = true;
      $invites.innerHTML = '';
      return;
    }
    const shown = home.invShowAll ? list : list.slice(0, HINV_MAX);
    $invites.innerHTML =
      shown
        .map(function (i) {
          return homeInviteHtml(i, home.invState[i.id] || {});
        })
        .join('') +
      (list.length > HINV_MAX && !home.invShowAll
        ? '<button type="button" class="hinv-more">Ver ' +
          fundPlural(list.length - HINV_MAX, 'invitación más', 'invitaciones más') +
          '</button>'
        : '');
    $invites.hidden = false;
  }
  function focusInvite(id, sel) {
    const art = $invites.querySelector('.hinv[data-inv-id="' + id + '"]');
    if (!art) return;
    const target = (sel && art.querySelector(sel)) || art.querySelector('button:not([disabled])') || art;
    target.focus();
  }
  async function respondInvite(id, action) {
    const st = home.invState[id] || {};
    try {
      const r = await api('/invitations/' + id + '/' + action, {
        method: 'POST',
      });
      if (!r) return;
      if (action === 'accept') {
        home.invState[id] = {
          done: 'accepted',
          planId: r.plan_id,
        };
        await loadCatalogs({
          keepInvites: true,
        });
        renderControls();
        if (home.segment == null) {
          renderMetrics();
          renderList();
        }
      } else {
        home.invState[id] = {
          done: 'rejected',
        };
      }
    } catch (e) {
      const code = e && e.body ? e.body.error : null;
      if (code === 'expired')
        home.invState[id] = {
          done: 'expired',
        };
      else if ((e && e.httpStatus === 404) || code === 'not_pending')
        home.invState[id] = {
          done: 'gone',
        };
      else
        home.invState[id] = {
          confirmReject: st.confirmReject,
          err: true,
        };
    }
    renderInvites();
    focusInvite(id);
  }
  $invites.addEventListener('click', function (ev) {
    if (ev.target.closest('.hinv-more')) {
      home.invShowAll = true;
      renderInvites();
      const third = $invites.querySelectorAll('.hinv')[HINV_MAX];
      if (third) third.focus();
      return;
    }
    const b = ev.target.closest('[data-hinv]');
    if (!b || b.disabled) return;
    const art = b.closest('.hinv');
    const id = Number(art.dataset.invId);
    const st = home.invState[id] || {};
    switch (b.dataset.hinv) {
      case 'accept':
        home.invState[id] = {
          busy: true,
        };
        renderInvites();
        focusInvite(id);
        respondInvite(id, 'accept');
        break;
      case 'reject':
        home.invState[id] = {
          confirmReject: true,
        };
        renderInvites();
        focusInvite(id, '[data-hinv="reject-back"]');
        break;
      case 'reject-back':
        home.invState[id] = {};
        renderInvites();
        focusInvite(id, '[data-hinv="reject"]');
        break;
      case 'reject-yes':
        home.invState[id] = {
          confirmReject: true,
          busy: true,
        };
        renderInvites();
        focusInvite(id);
        respondInvite(id, 'reject');
        break;
      case 'go':
        if (st.planId != null && String(st.planId) !== String(home.segment)) {
          home.segment = st.planId;
          home.paymentMethodId = null;
          loadPaymentMethods().then(function () {
            onMonthOrSegmentChange();
            const seg = $controls.querySelector('.hs-seg[aria-pressed="true"]');
            if (seg) seg.focus();
          });
        }
        break;
      case 'dismiss':
        home.invites = home.invites.filter(function (x) {
          return x.id !== id;
        });
        delete home.invState[id];
        renderInvites();
        {
          const next = $invites.querySelector('.hinv');
          if (next) next.focus();
        }
        break;
      case 'refresh':
        api('/invitations')
          .catch(function () {
            return null;
          })
          .then(function (list) {
            if (Array.isArray(list)) setInvites(list);
            renderInvites();
            const first = $invites.querySelector('.hinv');
            if (first) first.focus();
          });
        break;
    }
  });
  function renderGuiaCard() {
    const uid = state.user ? state.user.id : null;
    if (guiaSeen(uid)) {
      $guia.hidden = true;
      $guia.innerHTML = '';
      return;
    }
    $guia.innerHTML = guiaHomeCardHtml();
    $guia.hidden = false;
  }
  $guia.addEventListener('click', function (ev) {
    const b = ev.target.closest('[data-guia]');
    if (!b) return;
    markGuiaSeen(state.user ? state.user.id : null);
    if (b.dataset.guia === 'open') {
      state.pendingMoreSection = 'btn-guia';
      navigateTo('more');
      return;
    }
    if (b.dataset.guia === 'close') {
      $guia.innerHTML = guiaHomeDoneHtml();
      $guia.querySelector('[role="status"]').focus({
        preventScroll: true,
      });
    }
  });
  renderGuiaCard();
  const spinner =
    '<div class="flex justify-center py-8"><div class="loading" role="status" aria-label="Cargando"></div></div>';
  $metrics.innerHTML = spinner;
  $list.innerHTML = spinner;
  await loadCatalogs();
  const userId = state.user ? state.user.id : null;
  if (state.pendingTxFilters) {
    const f = state.pendingTxFilters;
    state.pendingTxFilters = null;
    if (f.month) home.month = f.month;
    if (f.year) home.year = f.year;
    if (f.category_id !== undefined) home.categoryId = f.category_id;
    if (f.plan_id !== undefined) home.segment = f.plan_id;
  } else if (userId != null) {
    const rec = reconcileFilters(loadFilters(userId), {
      plans: home.plans,
      categories: home.categories,
    });
    if (rec.month != null) {
      home.month = rec.month;
      home.year = rec.year;
    }
    home.segment = rec.segment;
    home.categoryId = rec.categoryId;
    home.paymentMethodId = rec.paymentMethodId;
  }
  await loadPaymentMethods();
  home.paymentMethodId = reconcilePaymentMethod(home.paymentMethodId, home.paymentMethods);
  publishFilters();
  renderInvites();
  renderControls();
  await Promise.all([renderMetrics(), renderList()]);
});
registerPage('reconciliation', async function (el) {
  let analysis = null;
  let faltanRows = [];
  let chosenFile = null;
  let catOpts = '';
  let pmOpts = '';
  let creditCards = [];
  let fundOpts = '';
  let analyzedPmId = null;
  let analyzedPeriod = null;
  const header =
    '<div class="more-section-header">' +
    '<button id="recon-back" class="more-back-btn" aria-label="Volver a Más">←</button>' +
    '<h2 class="font-bold text-lg">Conciliación de tarjetas</h2>' +
    '</div>';
  async function loadCatalogs() {
    const [cats, pms, plans] = await Promise.all([
      api('/categories/flat').catch(() => []),
      api('/payment-methods').catch(() => []),
      api('/budget-plans').catch(() => []),
    ]);
    fundOpts = (plans || [])
      .map(
        (p) =>
          '<option value="' + p.id + '">' + esc(p.name) + (p.type === 'proyecto' ? ' (proyecto)' : '') + '</option>',
      )
      .join('');
    catOpts = (cats || [])
      .filter((c) => !c.parent_id)
      .map(
        (c) =>
          '<option value="' +
          c.id +
          '">' +
          (c.icon || '') +
          ' ' +
          esc(c.name) +
          '</option>' +
          (cats || [])
            .filter((s) => s.parent_id === c.id)
            .map((s) => '<option value="' + s.id + '">  └ ' + esc(s.name) + '</option>')
            .join(''),
      )
      .join('');
    pmOpts = (pms || []).map(pmOptionHtml).join('');
    creditCards = (pms || []).filter((p) => p.type === 'credito');
  }
  function renderIngesta(msg, bannerHtml) {
    const cardOpts = creditCards.length ? creditCards.map(pmOptionHtml).join('') : '';
    const { month, year } = thisMonth();
    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;
    const defaultPeriod = prevYear + '-' + String(prevMonth).padStart(2, '0');
    el.innerHTML =
      header +
      '<p class="text-sm mb-3" style="color:var(--muted)">Sube el resumen de una tarjeta y Simio lo cruza con lo que ya cargaste. Marca lo que falta, lo que sobra y lo que no coincide, sin tocar nada por su cuenta.</p>' +
      (msg
        ? '<div class="error-card"><div class="et">No se pudo leer el resumen</div><div class="text-sm">' +
          esc(msg) +
          '</div></div>'
        : '') +
      '<div class="card">' +
      (creditCards.length
        ? (bannerHtml || '') +
          '<label class="field-lab" for="recon-pm">Tarjeta</label>' +
          '<select class="input-field mb-3" id="recon-pm">' +
          cardOpts +
          '</select>' +
          '<label class="field-lab" for="recon-period">Período del resumen</label>' +
          '<select class="input-field mb-3" id="recon-period">' +
          periodOptionsHtml(defaultPeriod) +
          '</select>' +
          '<label class="field-lab" id="recon-file-lab">Resumen</label>' +
          '<div class="dropzone" id="recon-drop" role="button" tabindex="0" aria-labelledby="recon-file-lab" aria-describedby="recon-drop-hint">' +
          '<span class="ico" aria-hidden="true">📄</span>' +
          '<span id="recon-drop-text">Toca para elegir el resumen</span>' +
          '<div class="hint" id="recon-drop-hint">PDF · CSV del homebanking · o una foto del resumen</div>' +
          '<input type="file" id="recon-file" accept=".pdf,.csv,.txt,.png,.jpg,.jpeg,.webp,.gif" class="hidden">' +
          '</div>' +
          '<button class="btn-primary w-full mt-3" id="recon-analyze">Cruzar con lo cargado</button>'
        : '<div class="state-empty"><span class="big-ico" aria-hidden="true">💳</span>' +
          '<div class="font-semibold" style="color:var(--text)">Todavía no tienes una tarjeta de crédito</div>' +
          '<div class="text-sm mt-1 mb-3">La conciliación cruza el resumen contra una tarjeta. Créala acá y seguimos.</div></div>' +
          '<div class="spare-actions">' +
          '<label class="spare-lbl">Red' +
          '<select class="input-field" id="new-pm-network">' +
          '<option value="visa">Visa</option><option value="master">Mastercard</option>' +
          '</select>' +
          '</label>' +
          '<label class="spare-lbl">Banco o billetera' +
          '<input class="input-field" id="new-pm-issuer" maxlength="40" placeholder="Banco A, Billetera…">' +
          '</label>' +
          '</div>' +
          '<button class="btn-primary w-full mt-3" id="new-pm-create">Crear la tarjeta y seguir</button>') +
      '</div>' +
      (creditCards.length
        ? '<div class="card" style="background:var(--surface2)">' +
          '<div class="flex items-center gap-2 mb-1"><span style="font-size:1.1rem" aria-hidden="true">🧠</span><div class="font-semibold text-sm">Cómo lee Simio el resumen</div></div>' +
          '<p class="text-xs" style="color:var(--muted)">Toma consumos, cuotas e impuestos, e ignora el "Pago de tu tarjeta" (ese no es un gasto). El "Total a pagar" no se concilia: puede arrastrar saldo del mes anterior.</p>' +
          '</div>'
        : '');
    wireBack();
    if (!creditCards.length) {
      const createBtn = el.querySelector('#new-pm-create');
      if (createBtn)
        createBtn.addEventListener('click', async () => {
          const issuer = (el.querySelector('#new-pm-issuer').value || '').trim();
          if (!issuer) {
            alert('Escribe el banco o emisor de la tarjeta.');
            return;
          }
          createBtn.disabled = true;
          createBtn.textContent = 'Creando…';
          try {
            const saved = await api('/payment-methods', {
              method: 'POST',
              body: JSON.stringify({
                type: 'credito',
                network: el.querySelector('#new-pm-network').value,
                issuer,
              }),
            });
            await loadCatalogs();
            renderIngesta(null, saved ? pmOutcomeBannerHtml(saved, 'recon') : '');
            const pmSelEl = saved ? el.querySelector('#recon-pm') : null;
            if (pmSelEl && Array.prototype.some.call(pmSelEl.options, (op) => op.value === String(saved.id))) {
              pmSelEl.value = String(saved.id);
            }
          } catch (e) {
            createBtn.disabled = false;
            createBtn.textContent = 'Crear la tarjeta y seguir';
            alert('No se pudo crear la tarjeta: ' + (e && e.message ? e.message : 'error desconocido'));
          }
        });
      return;
    }
    const drop = el.querySelector('#recon-drop');
    const fileInput = el.querySelector('#recon-file');
    const dropText = el.querySelector('#recon-drop-text');
    function setChosen(file) {
      chosenFile = file || null;
      if (chosenFile) {
        dropText.textContent = chosenFile.name;
        if (!drop.querySelector('.chosen')) {
          const c = document.createElement('div');
          c.className = 'chosen';
          c.textContent = 'Listo para cruzar';
          drop.appendChild(c);
        }
      }
    }
    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        fileInput.click();
      }
    });
    fileInput.addEventListener('change', (e) => {
      if (e.target.files[0]) setChosen(e.target.files[0]);
    });
    drop.addEventListener('dragover', (e) => {
      e.preventDefault();
      drop.classList.add('dragover');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
      e.preventDefault();
      drop.classList.remove('dragover');
      if (e.dataTransfer.files[0]) setChosen(e.dataTransfer.files[0]);
    });
    el.querySelector('#recon-analyze').addEventListener('click', runAnalyze);
  }
  function renderProcesando(cardLabel, period) {
    el.innerHTML =
      header +
      '<div class="card">' +
      '<div class="state-loading" role="status" aria-live="polite">' +
      '<span class="loading" style="width:2rem;height:2rem"></span>' +
      '<div>' +
      '<div class="font-semibold" style="color:var(--text)">Simio está leyendo el resumen…</div>' +
      '<div class="text-xs mt-1">Extrae los movimientos y los cruza con ' +
      esc(cardLabel) +
      ' · ' +
      esc(periodLabel(period)) +
      '.</div>' +
      '</div>' +
      '</div>' +
      '</div>';
    wireBack();
  }
  async function runAnalyze() {
    if (!chosenFile) {
      alert('Elige un archivo de resumen primero.');
      return;
    }
    const pmId = Number(el.querySelector('#recon-pm').value);
    const period = el.querySelector('#recon-period').value;
    const cardLabel = el.querySelector('#recon-pm').selectedOptions[0].textContent;
    analyzedPmId = pmId;
    analyzedPeriod = period;
    renderProcesando(cardLabel, period);
    try {
      const fd = new FormData();
      fd.append('file', chosenFile);
      fd.append('payment_method_id', String(pmId));
      fd.append('period', period);
      analysis = await apiUpload('/reconciliation/analyze', fd);
      faltanRows = (analysis.buckets.faltan || []).map((f) => ({
        ...f.suggested_row,
      }));
      const hasLines =
        analysis.buckets.faltan.length +
          analysis.buckets.sobran.length +
          analysis.buckets.difieren.length +
          analysis.buckets.ya_cargadas_count >
        0;
      if (!hasLines) renderVacio();
      else renderResultado();
    } catch (e) {
      if (isReauthError(e)) return;
      if (e && e.code === 'card_mismatch') renderIngesta(e.message);
      else if (e && (e.code === 'extract_failed' || e.code === 'extract_unreliable')) renderErrorExtract(e.message);
      else renderIngesta(e && e.message ? e.message : 'Error al analizar el resumen.');
    }
  }
  function renderVacio() {
    el.innerHTML =
      header +
      '<div class="card">' +
      '<div class="state-empty">' +
      '<span class="big-ico" aria-hidden="true">🫙</span>' +
      '<div class="font-semibold" style="color:var(--text)">Simio no encontró movimientos en el archivo</div>' +
      '<div class="text-sm mt-1">Puede ser una foto borrosa o un PDF protegido. Prueba con el CSV del homebanking, que se lee mejor.</div>' +
      '<button class="btn-secondary mt-3" id="recon-retry">Subir otro resumen</button>' +
      '</div>' +
      '</div>';
    wireBack();
    el.querySelector('#recon-retry').addEventListener('click', () => {
      chosenFile = null;
      renderIngesta();
    });
  }
  function renderErrorExtract(msg) {
    el.innerHTML =
      header +
      '<div class="error-card">' +
      '<div class="et">No se pudo leer el resumen</div>' +
      '<div class="text-sm">Simio tuvo un problema procesando el archivo (' +
      esc(msg || 'el lector no respondió') +
      '). No se guardó nada. Espera un momento y vuelve a intentar.</div>' +
      '<button class="btn-secondary mt-2" id="recon-retry">Reintentar</button>' +
      '</div>';
    wireBack();
    el.querySelector('#recon-retry').addEventListener('click', () => renderIngesta());
  }
  function renderResultado() {
    const b = analysis.buckets;
    const okCount = b.ya_cargadas_count;
    const faltanN = b.faltan.length,
      difN = b.difieren.length,
      sobN = b.sobran.length;
    const total = okCount + faltanN + difN + sobN || 1;
    const pct = (n) => Math.max(0, Math.round((n / total) * 100));
    el.innerHTML =
      header +
      '<div class="card" style="padding:.7rem 1rem">' +
      '<div class="flex items-center gap-2" style="flex-wrap:wrap">' +
      '<span class="badge badge-info">💳 ' +
      esc(analysis.chosen.card_label) +
      '</span>' +
      '<span class="badge badge-dup">' +
      esc(periodLabel(analysis.chosen.period)) +
      '</span>' +
      '<span class="text-xs ml-auto" style="color:var(--muted)">' +
      (okCount + faltanN + difN) +
      ' movimientos leídos</span>' +
      '</div>' +
      '<div class="recon-progress" role="img" aria-label="' +
      okCount +
      ' ya coinciden, ' +
      faltanN +
      ' faltan, ' +
      difN +
      ' difieren, ' +
      sobN +
      ' sobran">' +
      '<span class="seg-ok" style="width:' +
      pct(okCount) +
      '%"></span>' +
      '<span class="seg-falta" style="width:' +
      pct(faltanN) +
      '%"></span>' +
      '<span class="seg-difiere" style="width:' +
      pct(difN) +
      '%"></span>' +
      '<span class="seg-sobra" style="width:' +
      pct(sobN) +
      '%"></span>' +
      '</div>' +
      '<div class="recon-legend">' +
      '<span><span class="dot" style="background:var(--green)"></span>' +
      okCount +
      ' ya coinciden</span>' +
      '<span><span class="dot" style="background:var(--accent)"></span>' +
      faltanN +
      ' faltan</span>' +
      '<span><span class="dot" style="background:var(--yellow)"></span>' +
      difN +
      ' difieren</span>' +
      '<span><span class="dot" style="background:var(--muted)"></span>' +
      sobN +
      ' sobran</span>' +
      '</div>' +
      '</div>' +
      integrityHtml(analysis.integrity) +
      '<div id="recon-questions"></div>' +
      '<div id="recon-faltan"></div>' +
      '<div id="recon-difieren"></div>' +
      '<div id="recon-sobran"></div>' +
      explainedHtml(b.ya_cargadas_explicadas) +
      '<div class="card">' +
      '<div class="recon-close">' +
      '<div class="recon-close-total">' +
      '<label class="lab" for="recon-total">Total oficial del resumen</label>' +
      '<input class="input-field" id="recon-total" type="number" step="any" style="max-width:150px;text-align:right;font-weight:700" placeholder="0">' +
      '</div>' +
      '<button class="btn-primary w-full" id="recon-close-btn">Marcar ' +
      esc(periodMonthName(analysis.chosen.period)) +
      ' como conciliado</button>' +
      '<p class="text-xs mt-2 text-center" style="color:var(--muted)">Resuelve lo que falta y difiere antes de cerrar. Puedes cerrar de todas formas: quedará registrado el total oficial.</p>' +
      '</div>' +
      '</div>';
    wireBack();
    renderQuestions(analysis.questions);
    renderFaltan();
    renderDifieren(b.difieren);
    renderSobran(b.sobran);
    el.querySelector('#recon-close-btn').addEventListener('click', runClose);
  }
  function integrityHtml(integ) {
    if (!integ) return '';
    if (integ.ok === null || integ.ok === undefined) {
      return (
        '<div class="recon-integrity na"><span class="ico" aria-hidden="true">➖</span>' +
        '<div><div class="t">No se pudo validar el detalle</div>' +
        '<div class="d">El resumen no declara subtotales legibles, así que Simio no puede cuadrar el detalle contra el propio resumen. Revisa cada grupo de todas formas.</div></div></div>'
      );
    }
    if (integ.ok) {
      return (
        '<div class="recon-integrity ok"><span class="ico" aria-hidden="true">✅</span>' +
        '<div><div class="t">El detalle cuadra con el resumen</div>' +
        '<div class="d">La suma de los movimientos leídos (' +
        fmt(integ.extracted) +
        ') coincide con los subtotales del propio resumen. Diferencia ' +
        fmt(Math.abs(integ.delta || 0)) +
        ', dentro de tolerancia.</div></div></div>'
      );
    }
    return (
      '<div class="recon-integrity warn"><span class="ico" aria-hidden="true">⚠️</span>' +
      '<div><div class="t">El detalle no cuadra con el resumen</div>' +
      '<div class="d">La suma leída (' +
      fmt(integ.extracted) +
      ') no coincide con los subtotales del resumen (' +
      fmt(integ.expected) +
      '). Diferencia ' +
      fmt(Math.abs(integ.delta || 0)) +
      ' — puede que la lectura quedara incompleta. Revisa antes de conciliar.</div></div></div>'
    );
  }
  function explainedHtml(explicadas) {
    if (!explicadas || !explicadas.length) return '';
    const first = explicadas[0].line;
    const usd = first && first.amount_usd != null ? fmtUSD(first.amount_usd) : '';
    return (
      '<div class="explained">' +
      '<span class="ico" aria-hidden="true">ℹ️</span>' +
      '<span><b>' +
      explicadas.length +
      ' diferencia' +
      (explicadas.length === 1 ? '' : 's') +
      ' explicada' +
      (explicadas.length === 1 ? '' : 's') +
      '.</b> ' +
      esc(first ? first.description : '') +
      (usd ? ' (' + usd + ')' : '') +
      ' figura sin pesificar en el resumen. En Eximio ya está con su tasa del día — no es un error, no hay que tocar nada.</span>' +
      '</div>'
    );
  }
  function renderQuestions(questions) {
    const box = el.querySelector('#recon-questions');
    if (!questions || !questions.length) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML = questions
      .map(
        (q, qi) =>
          '<div class="question" role="group" aria-label="Pregunta de conciliación">' +
          '<div class="q-eyebrow"><span aria-hidden="true">🧠</span> Simio pregunta</div>' +
          '<div class="q-text">' +
          esc(q.prompt) +
          '</div>' +
          '<div class="q-opts" data-qi="' +
          qi +
          '">' +
          (q.options || [])
            .map(
              (o, oi) =>
                '<button type="button" class="q-opt' +
                (o.default || (oi === 0 && !q.options.some((x) => x.default)) ? ' sel' : '') +
                '" data-oi="' +
                oi +
                '" aria-pressed="' +
                (o.default || (oi === 0 && !q.options.some((x) => x.default)) ? 'true' : 'false') +
                '">' +
                esc(o.label) +
                '</button>',
            )
            .join('') +
          '</div>' +
          '</div>',
      )
      .join('');
    box.querySelectorAll('.q-opts').forEach((group) => {
      group.querySelectorAll('.q-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          group.querySelectorAll('.q-opt').forEach((b2) => {
            b2.classList.remove('sel');
            b2.setAttribute('aria-pressed', 'false');
          });
          btn.classList.add('sel');
          btn.setAttribute('aria-pressed', 'true');
        });
      });
    });
  }
  function renderFaltan() {
    const box = el.querySelector('#recon-faltan');
    const n = faltanRows.length;
    if (!n) {
      box.innerHTML =
        bucketHead('faltan', '＋', 'Faltan en Eximio', 'Nada por cargar de este resumen', 'badge-info', 0, false) +
        '<div class="bucket-body" hidden id="b-faltan"></div></div>';
      wireBucketToggle(box.querySelector('.bucket'), false);
      return;
    }
    box.innerHTML =
      bucketHead(
        'faltan',
        '＋',
        'Faltan en Eximio',
        'En el resumen, todavía no cargados · revisa y confirma',
        'badge-info',
        n,
        true,
      ) +
      '<div class="bucket-body" id="b-faltan">' +
      faltanRows.map((r, i) => faltanRowHtml(r, i)).join('') +
      '<label class="spare-lbl mt-2" style="flex:1 1 100%">Segmento para estos gastos' +
      '<select class="input-field" id="recon-fund">' +
      '<option value="">Personal</option>' +
      fundOpts +
      '</select>' +
      '</label>' +
      '<button class="btn-primary w-full mt-2" id="recon-confirm-faltan">Cargar <span id="recon-faltan-count">' +
      activeFaltan() +
      '</span> gastos marcados</button>' +
      '<p class="text-xs mt-1" style="color:var(--muted)">Se cargan tal cual los ves, en el segmento elegido. Puedes desmarcar cualquiera antes de guardar.</p>' +
      '</div></div>';
    wireBucketToggle(box.querySelector('.bucket'), true);
    wireFaltanRows(box);
    box.querySelector('#recon-confirm-faltan').addEventListener('click', runConfirmFaltan);
  }
  function faltanRowHtml(r, i) {
    const isUsd = r.origin_currency === 'USD';
    const isCargo = r.category_id === 11 && r.source === 'import' && !r.installment_total;
    const chip = isUsd
      ? '<span class="cur-chip">US$</span>'
      : r.category_id === 11
        ? '<span class="cur-chip">cargo</span>'
        : '';
    const amtLabel = isUsd
      ? fmtUSD(r.amount_ars) + ' · ' + fmtDate(r.date)
      : fmt(r.amount_ars) + ' · ' + fmtDate(r.date);
    const cuota =
      r.installment_total && r.installment_total > 1
        ? ' · cuota ' + (r.installment_current || '?') + '/' + r.installment_total
        : '';
    const bodyId = 'faltan-body-' + i;
    return (
      '<div class="tx-row accordion" data-index="' +
      i +
      '">' +
      '<div class="acc-header" data-index="' +
      i +
      '" role="button" tabindex="0" aria-expanded="false" aria-controls="' +
      bodyId +
      '">' +
      '<div class="acc-header-main">' +
      '<span class="acc-title">' +
      esc(r.description) +
      ' ' +
      chip +
      cuota +
      '</span>' +
      '<span class="acc-amount">' +
      amtLabel +
      '</span>' +
      '</div>' +
      '<div class="acc-header-meta">' +
      '<input type="checkbox" class="recon-inc" data-index="' +
      i +
      '" ' +
      (r.include !== false ? 'checked' : '') +
      ' aria-label="Incluir ' +
      esc(r.description) +
      '" style="width:20px;height:20px">' +
      '<span class="acc-chevron" aria-hidden="true">⌄</span>' +
      '</div>' +
      '</div>' +
      '<div class="acc-body" id="' +
      bodyId +
      '" hidden>' +
      '<div class="tx-fields">' +
      '<div class="tx-field tx-field-full"><label class="tx-field-label">Descripción</label>' +
      '<input class="input-field r-desc" data-index="' +
      i +
      '" type="text" value="' +
      esc(r.description) +
      '"></div>' +
      '<div class="tx-field"><label class="tx-field-label">' +
      (isUsd ? 'Monto (USD)' : 'Monto') +
      '</label>' +
      '<input class="input-field r-amount" data-index="' +
      i +
      '" type="number" step="any" value="' +
      (r.amount_ars != null ? r.amount_ars : '') +
      '"></div>' +
      '<div class="tx-field"><label class="tx-field-label">Fecha</label>' +
      '<input class="input-field r-date" data-index="' +
      i +
      '" type="date" value="' +
      esc(r.date) +
      '"></div>' +
      '<div class="tx-field"><label class="tx-field-label">Categoría</label>' +
      '<select class="input-field r-cat" data-index="' +
      i +
      '"><option value="">Sin categoría</option>' +
      catOpts +
      '</select></div>' +
      '<div class="tx-field"><label class="tx-field-label">Moneda</label>' +
      '<select class="input-field r-cur" data-index="' +
      i +
      '">' +
      '<option value="ARS"' +
      (!isUsd ? ' selected' : '') +
      '>Pesos (ARS)</option>' +
      '<option value="USD"' +
      (isUsd ? ' selected' : '') +
      '>Dólares (USD)</option>' +
      '</select></div>' +
      (r.installment_total && r.installment_total > 1
        ? '<div class="tx-field"><label class="tx-field-label">Cuota</label>' +
          '<input class="input-field" value="' +
          (r.installment_current || '?') +
          ' de ' +
          r.installment_total +
          '" disabled></div>'
        : '') +
      (r.notes
        ? '<div class="tx-field tx-field-full"><label class="tx-field-label">Nota</label>' +
          '<input class="input-field r-notes" data-index="' +
          i +
          '" type="text" value="' +
          esc(r.notes) +
          '"></div>'
        : '') +
      '</div>' +
      '</div>' +
      '</div>'
    );
  }
  function activeFaltan() {
    return faltanRows.filter((r) => r.include !== false).length;
  }
  function wireFaltanRows(box) {
    box.querySelectorAll('.r-cat').forEach((sel) => {
      const i = Number(sel.dataset.index);
      if (faltanRows[i].category_id != null) sel.value = String(faltanRows[i].category_id);
    });
    box.querySelectorAll('.acc-header').forEach((head) => {
      function toggle(e) {
        if (e && e.target && e.target.classList.contains('recon-inc')) return;
        const row = head.closest('.tx-row');
        const open = !row.classList.contains('open');
        row.classList.toggle('open', open);
        head.setAttribute('aria-expanded', String(open));
        const body = row.querySelector('.acc-body');
        if (open) body.removeAttribute('hidden');
        else body.setAttribute('hidden', '');
      }
      head.addEventListener('click', toggle);
      head.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault();
          toggle();
        }
      });
    });
    box.querySelectorAll('.recon-inc').forEach((chk) =>
      chk.addEventListener('change', (e) => {
        faltanRows[Number(e.target.dataset.index)].include = e.target.checked;
        const c = el.querySelector('#recon-faltan-count');
        if (c) c.textContent = String(activeFaltan());
      }),
    );
    box.querySelectorAll('.r-desc').forEach((inp) =>
      inp.addEventListener('input', (e) => {
        faltanRows[Number(e.target.dataset.index)].description = e.target.value;
      }),
    );
    box.querySelectorAll('.r-amount').forEach((inp) =>
      inp.addEventListener('input', (e) => {
        faltanRows[Number(e.target.dataset.index)].amount_ars =
          e.target.value === '' ? null : parseFloat(e.target.value);
      }),
    );
    box.querySelectorAll('.r-date').forEach((inp) =>
      inp.addEventListener('change', (e) => {
        faltanRows[Number(e.target.dataset.index)].date = e.target.value;
      }),
    );
    box.querySelectorAll('.r-cat').forEach((sel) =>
      sel.addEventListener('change', (e) => {
        faltanRows[Number(e.target.dataset.index)].category_id = e.target.value ? Number(e.target.value) : null;
      }),
    );
    box.querySelectorAll('.r-cur').forEach((sel) =>
      sel.addEventListener('change', (e) => {
        faltanRows[Number(e.target.dataset.index)].origin_currency = e.target.value === 'USD' ? 'USD' : 'ARS';
      }),
    );
    box.querySelectorAll('.r-notes').forEach((inp) =>
      inp.addEventListener('input', (e) => {
        faltanRows[Number(e.target.dataset.index)].notes = e.target.value || null;
      }),
    );
  }
  async function runConfirmFaltan() {
    const btn = el.querySelector('#recon-confirm-faltan');
    const toSave = faltanRows.filter((r) => r.include !== false);
    if (!toSave.length) {
      alert('No hay filas marcadas para cargar.');
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    try {
      const fundSel = el.querySelector('#recon-fund');
      const fundId = fundSel && fundSel.value ? Number(fundSel.value) : null;
      const payload = fundId
        ? {
            rows: toSave,
            budget_plan_id: fundId,
          }
        : {
            rows: toSave,
          };
      payload.payment_method_id = analyzedPmId;
      payload.period = analyzedPeriod;
      if (analysis && analysis.integrity && analysis.integrity.expected != null) {
        payload.statement_total_ars = analysis.integrity.expected;
      }
      const res = await api('/reconciliation/confirm', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      let txt = '✅ ' + res.saved + ' gasto' + (res.saved === 1 ? '' : 's') + ' cargado' + (res.saved === 1 ? '' : 's');
      if (res.skipped_no_rate && res.skipped_no_rate.length)
        txt += ' · ' + res.skipped_no_rate.length + ' en USD sin cotización quedaron sin cargar';
      if (res.cuadre && res.cuadre.faltante) {
        txt +=
          '\n⚠️ La tarjeta suma ' +
          fmt(res.cuadre.cargado_ars) +
          ' y el resumen dice ' +
          fmt(res.cuadre.esperado_ars) +
          ': faltan ' +
          fmt(Math.abs(res.cuadre.delta_ars)) +
          '. Revisa si alguna línea quedó sin cargar.';
      } else if (res.cuadre && res.cuadre.ok) {
        txt += ' · ✅ la tarjeta cuadra con el resumen';
      }
      faltanRows = faltanRows.filter((r) => r.include === false);
      renderFaltan();
      const box = el.querySelector('#recon-faltan');
      const note = document.createElement('div');
      note.className = 'text-sm mt-2';
      note.style.color = 'var(--green)';
      note.setAttribute('role', 'status');
      note.textContent = txt;
      box.appendChild(note);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Cargar ' + activeFaltan() + ' gastos marcados';
      if (e && e.code === 'incomplete_rows')
        alert('Algunas filas están incompletas (falta monto o descripción). Complétalas antes de cargar.');
      else alert('Error al cargar: ' + (e && e.message ? e.message : 'desconocido'));
    }
  }
  function renderDifieren(difieren) {
    const box = el.querySelector('#recon-difieren');
    const n = difieren.length;
    if (!n) {
      box.innerHTML = '';
      return;
    }
    box.innerHTML =
      bucketHead(
        'difieren',
        '≠',
        'No coinciden en monto',
        'Están en los dos lados, pero con importe distinto',
        'badge-warning',
        n,
        true,
      ) +
      '<div class="bucket-body" id="b-dif">' +
      difieren
        .map((d) => {
          const delta = d.delta_ars != null ? Math.abs(d.delta_ars) : null;
          const dir = d.delta_ars != null ? (d.delta_ars > 0 ? 'el resumen es mayor' : 'Eximio es mayor') : '';
          const resumenAmt =
            d.line.origin_currency === 'USD' && d.line.amount_usd != null
              ? fmtUSD(d.line.amount_usd)
              : fmt(d.line.amount_ars);
          const eximioAmt = fmt(d.tx.amount_ars);
          return (
            '<div class="diff-row">' +
            '<div class="diff-desc">' +
            esc(d.line.description) +
            ' · ' +
            fmtDate(d.line.date) +
            '</div>' +
            '<div class="diff-cmp">' +
            '<div class="diff-cell"><div class="lab">En el resumen</div><div class="val">' +
            resumenAmt +
            '</div></div>' +
            '<div class="diff-arrow" aria-hidden="true">→</div>' +
            '<div class="diff-cell"><div class="lab">En Eximio</div><div class="val">' +
            eximioAmt +
            '</div></div>' +
            '</div>' +
            (delta != null
              ? '<div class="diff-delta">⚠ Diferencia de ' + fmt(delta) + (dir ? ' · ' + dir : '') + '</div>'
              : '') +
            '<div class="diff-actions">' +
            '<button class="mini-btn go" data-txid="' +
            d.tx.id +
            '" data-to="' +
            (d.line.amount_ars != null ? d.line.amount_ars : '') +
            '">Ajustar Eximio a ' +
            fmt(d.line.amount_ars) +
            '</button>' +
            '<button class="mini-btn">Dejar como está</button>' +
            '</div>' +
            '</div>'
          );
        })
        .join('') +
      '</div></div>';
    wireBucketToggle(box.querySelector('.bucket'), true);
    box.querySelectorAll('.mini-btn.go').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const txid = btn.dataset.txid;
        const to = btn.dataset.to;
        if (to === '') return;
        if (!confirm('¿Ajustar el gasto en Eximio a ' + fmt(Number(to)) + '?')) return;
        btn.disabled = true;
        try {
          await api('/transactions/' + txid, {
            method: 'PATCH',
            body: JSON.stringify({
              amount_ars: Number(to),
            }),
          });
          const row = btn.closest('.diff-row');
          if (row) {
            row.style.opacity = '0.5';
            btn.textContent = 'Ajustado ✓';
          }
        } catch (e) {
          btn.disabled = false;
          alert('Error al ajustar: ' + (e && e.message ? e.message : 'desconocido'));
        }
      }),
    );
    box.querySelectorAll('.diff-actions .mini-btn:not(.go)').forEach((btn) =>
      btn.addEventListener('click', () => {
        const row = btn.closest('.diff-row');
        if (row) row.style.opacity = '0.5';
      }),
    );
  }
  function renderSobran(sobran) {
    const box = el.querySelector('#recon-sobran');
    const n = sobran.length;
    if (!n) {
      box.innerHTML = '';
      return;
    }
    const otherCards = (creditCards || []).filter((p) => p.id !== analyzedPmId);
    box.innerHTML =
      bucketHead(
        'sobran',
        '−',
        'Pendientes de conciliar',
        'Están en Eximio pero no en el resumen · decide qué hacer',
        'badge-dup',
        n,
        false,
      ) +
      '<div class="bucket-body" id="b-sob" hidden>' +
      '<p class="explained"><span class="ico" aria-hidden="true">🧠</span><span>Nada se toca sin que lo pidas. Si el gasto es de otra tarjeta o de otro mes, moverlo es mejor que borrarlo; el resumen también puede estar incompleto.</span></p>' +
      sobran
        .map(
          (s) =>
            '<div class="spare-row" data-txid="' +
            s.tx.id +
            '">' +
            '<div class="spare-main">' +
            '<div class="spare-desc">' +
            esc(s.tx.description) +
            '</div>' +
            '<div class="spare-meta">' +
            fmt(s.tx.amount_ars) +
            ' · ' +
            fmtDate(s.tx.date) +
            '</div>' +
            '<div class="spare-actions">' +
            (otherCards.length
              ? '<label class="spare-lbl">Mover a tarjeta' +
                '<select class="input-field spare-pm">' +
                '<option value="">— elige —</option>' +
                otherCards.map(pmOptionHtml).join('') +
                '</select>' +
                '</label>'
              : '') +
            '<label class="spare-lbl">Mover a mes' +
            '<select class="input-field spare-period">' +
            '<option value="">— elige —</option>' +
            periodOptionsHtml(null, analyzedPeriod) +
            '</select>' +
            '</label>' +
            '</div>' +
            '</div>' +
            '<div class="spare-btns">' +
            '<button class="mini-btn recon-move" data-txid="' +
            s.tx.id +
            '" disabled>Mover</button>' +
            '<button class="mini-btn warn recon-del" data-txid="' +
            s.tx.id +
            '">Borrar</button>' +
            '</div>' +
            '</div>',
        )
        .join('') +
      '</div></div>';
    wireBucketToggle(box.querySelector('.bucket'), false);
    box.querySelectorAll('.spare-row').forEach((row) => {
      const pmSel = row.querySelector('.spare-pm');
      const perSel = row.querySelector('.spare-period');
      const moveBtn = row.querySelector('.recon-move');
      const sync = () => {
        moveBtn.disabled = !((pmSel && pmSel.value) || (perSel && perSel.value));
      };
      if (pmSel) pmSel.addEventListener('change', sync);
      if (perSel) perSel.addEventListener('change', sync);
    });
    box.querySelectorAll('.recon-move').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const row = btn.closest('.spare-row');
        const pmSel = row.querySelector('.spare-pm');
        const perSel = row.querySelector('.spare-period');
        const patch = {};
        if (pmSel && pmSel.value) patch.payment_method_id = Number(pmSel.value);
        if (perSel && perSel.value) patch.period = perSel.value;
        if (!Object.keys(patch).length) return;
        const destino = [
          patch.payment_method_id ? 'la tarjeta ' + (pmSel.options[pmSel.selectedIndex].text || '') : null,
          patch.period ? 'el mes ' + patch.period : null,
        ]
          .filter(Boolean)
          .join(' y ');
        if (!confirm('¿Mover este gasto a ' + destino + '?')) return;
        btn.disabled = true;
        try {
          await api('/transactions/' + btn.dataset.txid, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          });
          row.remove();
        } catch (e) {
          btn.disabled = false;
          alert('No se pudo mover: ' + (e && e.message ? e.message : 'error desconocido'));
        }
      }),
    );
    box.querySelectorAll('.recon-del').forEach((btn) =>
      btn.addEventListener('click', async () => {
        if (
          !confirm(
            '¿Borrar este gasto de Eximio? Esta acción no se puede deshacer.\n\nSi el gasto existió pero está en la tarjeta o el mes equivocado, usa "Mover" en vez de borrarlo.',
          )
        )
          return;
        btn.disabled = true;
        try {
          await api('/transactions/' + btn.dataset.txid, {
            method: 'DELETE',
          });
          const row = btn.closest('.spare-row');
          if (row) row.remove();
        } catch (e) {
          btn.disabled = false;
          alert('Error al borrar: ' + (e && e.message ? e.message : 'desconocido'));
        }
      }),
    );
  }
  function bucketHead(kind, icon, title, sub, badgeClass, count, open) {
    const bodyId = 'b-' + (kind === 'faltan' ? 'faltan' : kind === 'difieren' ? 'dif' : 'sob');
    return (
      '<div class="bucket ' +
      kind +
      (open ? ' open' : '') +
      '">' +
      '<div class="bucket-head" role="button" tabindex="0" aria-expanded="' +
      (open ? 'true' : 'false') +
      '" aria-controls="' +
      bodyId +
      '">' +
      '<span class="bico" aria-hidden="true">' +
      icon +
      '</span>' +
      '<div class="bmeta">' +
      '<div class="btitle">' +
      title +
      '</div>' +
      '<div class="bsub">' +
      sub +
      '</div>' +
      '</div>' +
      '<span class="badge ' +
      badgeClass +
      ' bcount">' +
      count +
      '</span>' +
      '<span class="bchev" aria-hidden="true">⌄</span>' +
      '</div>'
    );
  }
  function wireBucketToggle(bucketEl, startOpen) {
    if (!bucketEl) return;
    const head = bucketEl.querySelector('.bucket-head');
    const body = bucketEl.querySelector('.bucket-body');
    if (!startOpen && body) body.setAttribute('hidden', '');
    if (startOpen && body) body.removeAttribute('hidden');
    function toggle() {
      const open = !bucketEl.classList.contains('open');
      bucketEl.classList.toggle('open', open);
      head.setAttribute('aria-expanded', String(open));
      if (open) body.removeAttribute('hidden');
      else body.setAttribute('hidden', '');
    }
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        toggle();
      }
    });
  }
  async function runClose() {
    const btn = el.querySelector('#recon-close-btn');
    const totalInput = el.querySelector('#recon-total');
    const totalArs = totalInput.value === '' ? null : Number(totalInput.value);
    btn.disabled = true;
    btn.textContent = 'Cerrando…';
    try {
      await api('/reconciliation/close', {
        method: 'POST',
        body: JSON.stringify({
          payment_method_id: analysis.chosen.payment_method_id,
          period: analysis.chosen.period,
          statement_total_ars: totalArs,
        }),
      });
      const status = await api(
        '/reconciliation/status?payment_method_id=' +
          analysis.chosen.payment_method_id +
          '&period=' +
          analysis.chosen.period,
      ).catch(() => null);
      renderCerrado(status);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Marcar ' + periodMonthName(analysis.chosen.period) + ' como conciliado';
      alert('Error al cerrar: ' + (e && e.message ? e.message : 'desconocido'));
    }
  }
  function renderCerrado(status) {
    const label = analysis.chosen.card_label;
    const period = analysis.chosen.period;
    const officialTotal = status && status.statement_total_ars != null ? status.statement_total_ars : null;
    const closedAt = status && status.reconciled_at ? fmtDate(status.reconciled_at.slice(0, 10)) : fmtDate(today());
    const editedAfter =
      status &&
      status.reconciled_at &&
      officialTotal != null &&
      Math.round(Number(status.current_total_ars)) !== Math.round(Number(officialTotal));
    el.innerHTML =
      header +
      '<div class="recon-final ok" role="status">' +
      '<div class="big">Mes cuadrado ✓</div>' +
      '<div class="sub">' +
      esc(label) +
      ' · ' +
      esc(periodLabel(period)) +
      (officialTotal != null ? ' · ' + fmt(officialTotal) : '') +
      '</div>' +
      '</div>' +
      '<div class="card" style="padding:.85rem 1rem">' +
      '<div class="flex items-center gap-2 mb-1"><span class="badge badge-success">Conciliado</span><span class="text-xs ml-auto" style="color:var(--muted)">cerrado el ' +
      closedAt +
      '</span></div>' +
      '<div class="text-sm">Quedó registrado el total oficial del resumen para esta tarjeta y período.</div>' +
      (editedAfter
        ? '<div class="edited-note"><span aria-hidden="true">⚠</span>' +
          '<span><b>Conciliado · editado después.</b> El total vivo (' +
          fmt(status.current_total_ars) +
          ') ya no coincide con el oficial (' +
          fmt(officialTotal) +
          '). Alguien agregó o editó un gasto de esta tarjeta en el período después del cierre. Revisa si conviene reconciliar.</span></div>'
        : '') +
      '<button class="btn-secondary w-full mt-2" id="recon-again">Volver a conciliar ' +
      esc(periodMonthName(period)) +
      '</button>' +
      '</div>';
    wireBack();
    el.querySelector('#recon-again').addEventListener('click', () => {
      analysis = null;
      faltanRows = [];
      chosenFile = null;
      renderIngesta();
    });
  }
  const MONTH_NAMES = [
    'Enero',
    'Febrero',
    'Marzo',
    'Abril',
    'Mayo',
    'Junio',
    'Julio',
    'Agosto',
    'Septiembre',
    'Octubre',
    'Noviembre',
    'Diciembre',
  ];
  function periodLabel(period) {
    const m = String(period || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return period || '';
    return MONTH_NAMES[Number(m[2]) - 1] + ' ' + m[1];
  }
  function periodMonthName(period) {
    const m = String(period || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return 'el período';
    return MONTH_NAMES[Number(m[2]) - 1];
  }
  function wireBack() {
    const back = el.querySelector('#recon-back');
    if (back)
      back.addEventListener('click', () => {
        state.currentPage = null;
        navigateTo('more');
      });
  }
  await loadCatalogs();
  renderIngesta();
});
const GUIA_SEEN_PREFIX = 'bt_guia_seen_';
function guiaSeenKey(userId) {
  return GUIA_SEEN_PREFIX + userId;
}
function guiaSeen(userId) {
  if (userId == null) return true;
  try {
    return localStorage.getItem(guiaSeenKey(userId)) !== null;
  } catch (_) {
    return true;
  }
}
function markGuiaSeen(userId) {
  if (userId == null) return;
  try {
    localStorage.setItem(guiaSeenKey(userId), '1');
  } catch (_) {}
}
function guiaHomeCardHtml() {
  return (
    '<section class="card guia-home-card" aria-labelledby="ghc-t">' +
    '<span class="ico" aria-hidden="true">🦍</span>' +
    '<div>' +
    '<h2 id="ghc-t">¿Primera vez por acá?</h2>' +
    '<p>Simio te muestra Eximio en 3 pasos. Tarda un minuto.</p>' +
    '<button class="btn-primary" type="button" data-guia="open">Ver la guía</button>' +
    '</div>' +
    '<button class="guia-home-close" type="button" data-guia="close" aria-label="Ocultar la guía de Inicio">✕</button>' +
    '</section>'
  );
}
function guiaHomeDoneHtml() {
  return '<p role="status" class="guia-intro guia-home-done" tabindex="-1">Listo. La guía queda en Más → Cómo usar Eximio.</p>';
}
function guiaHtml() {
  return (
    '<p class="guia-intro">Tres cosas y ya sabes usar Eximio. 🦍</p>' +
    '<section class="card guia-step" aria-labelledby="g1-t">' +
    '<span class="badge badge-info guia-kicker">Paso 1 de 3</span>' +
    '<h3 id="g1-t">Anota un gasto en <span class="hl">segundos</span></h3>' +
    '<p class="guia-lead">Toca <strong>Cargar</strong> abajo. Escribe cuánto y qué fue, y listo.</p>' +
    '<figure class="guia-sheet" aria-hidden="true">' +
    '<div class="guia-sheet-cap">Así se ve la hoja de carga</div>' +
    '<div class="guia-sheet-card">' +
    '<div class="guia-sheet-title">Cargar un gasto</div>' +
    '<span class="guia-sheet-lab">¿Cuánto? *</span>' +
    '<div class="guia-sheet-in amount"><span class="guia-sheet-cur">$</span> 5000</div>' +
    '<span class="guia-sheet-lab">¿Qué gastaste? *</span>' +
    '<div class="guia-sheet-in">Supermercado</div>' +
    '<span class="guia-sheet-lab">Método</span>' +
    '<div class="guia-sheet-in">🕒 Reservado</div>' +
    '<div class="guia-sheet-save">Guardar reservado</div>' +
    '</div>' +
    '</figure>' +
    '<p class="guia-note">El mes y el fondo salen de lo que estás mirando en Inicio. Los ves en la hoja y los puedes cambiar antes de guardar. Si no eliges con qué pagaste, queda Reservado hasta que lo pagues.</p>' +
    '<div class="guia-actions"><button class="btn-secondary guia-cta" type="button" data-guia="cargar">+ Cargar un gasto</button></div>' +
    '</section>' +
    '<section class="card guia-step" aria-labelledby="g2-t">' +
    '<span class="badge badge-info guia-kicker">Paso 2 de 3</span>' +
    '<h3 id="g2-t">Lo tuyo es tuyo. <span class="hl">Compartes</span> lo que quieres.</h3>' +
    '<p class="guia-lead">Arriba en Inicio eliges qué mirar. Son tres vistas:</p>' +
    '<dl class="guia-segs">' +
    '<div class="guia-seg">' +
    '<dt><span class="chip-like is-global"><span aria-hidden="true">🏠</span> Global</span></dt>' +
    '<dd>Todo junto: lo personal y tus fondos compartidos.</dd>' +
    '<dd>Los proyectos (un viaje, una obra) van aparte.</dd>' +
    '</div>' +
    '<div class="guia-seg">' +
    '<dt><span class="chip-like"><span aria-hidden="true">👤</span> Personal</span></dt>' +
    '<dd>Lo que es sólo tuyo.</dd>' +
    '<dd>Si no eliges fondo, el gasto cae acá.</dd>' +
    '</div>' +
    '<div class="guia-seg">' +
    '<dt><span class="chip-like"><span aria-hidden="true">🔎</span> Fondos</span></dt>' +
    '<dd>Lo que compartes, por ejemplo “Casa”.</dd>' +
    '<dd>Lo ven los que están en ese fondo. <button class="guia-link" type="button" data-guia="fondo">Crear un fondo</button></dd>' +
    '</div>' +
    '</dl>' +
    '</section>' +
    '<section class="card guia-step" aria-labelledby="g3-t">' +
    '<span class="badge badge-info guia-kicker">Paso 3 de 3</span>' +
    '<h3 id="g3-t">Sólo 2 cosas: <span class="hl">crédito</span> o <span class="hl">débito</span></h3>' +
    '<p class="guia-lead">Al cargar eliges con qué pagaste. Simio ya sabe si es crédito o débito.</p>' +
    '<div class="guia-pay">' +
    '<div class="guia-pay-tile credito">' +
    '<span class="ico" aria-hidden="true">💳</span>' +
    '<span class="kind">Crédito</span>' +
    '<p class="big">Se debe</p>' +
    '<p>Lo pagas cuando cierra la tarjeta. Lo ves en “A pagar al cierre”.</p>' +
    '</div>' +
    '<div class="guia-pay-tile debito">' +
    '<span class="ico" aria-hidden="true">💵</span>' +
    '<span class="kind">Débito · Efectivo</span>' +
    '<p class="big">Ya salió</p>' +
    '<p>El dinero ya se fue. Punto.</p>' +
    '</div>' +
    '</div>' +
    '<figure class="guia-pm">' +
    '<figcaption class="guia-sheet-cap">Por ejemplo, en el campo Método:</figcaption>' +
    '<ul>' +
    '<li><span aria-hidden="true">💳</span><span class="nm">Crédito Banco A Visa</span><span class="badge badge-warning">Se debe</span></li>' +
    '<li><span aria-hidden="true">💳</span><span class="nm">Débito Banco B</span><span class="badge badge-success">Ya salió</span></li>' +
    '<li><span aria-hidden="true">💵</span><span class="nm">Efectivo</span><span class="badge badge-success">Ya salió</span></li>' +
    '</ul>' +
    '</figure>' +
    '<p class="guia-note">¿Falta tu tarjeta? Elige “➕ Nuevo método…” en la hoja, o <button class="guia-link" type="button" data-guia="metodos">mira tus métodos</button>.</p>' +
    '</section>'
  );
}
registerPage('more', function (el) {
  const GROUPS = [
    {
      title: 'Fondos y planificación',
      items: [
        {
          icon: '💰',
          title: 'Ingresos',
          sub: 'Tus ingresos y cómo los repartes',
          id: 'btn-income',
          action: 'navigate-income',
        },
        {
          icon: '💼',
          title: 'Fondos',
          sub: 'Crear, compartir y configurar fondos',
          id: 'btn-plans',
          action: 'navigate-fondos',
        },
      ],
    },
    {
      title: 'Pagos y tarjetas',
      items: [
        {
          icon: '💳',
          title: 'Métodos de pago',
          sub: 'Gestionar tarjetas y métodos',
          id: 'btn-pmts',
          action: loadPaymentMethods,
        },
        {
          icon: '🔁',
          title: 'Conciliar resúmenes',
          sub: 'Cruzar el resumen de una tarjeta con lo cargado',
          id: 'btn-recon',
          action: 'navigate-reconciliation',
        },
      ],
    },
    {
      title: 'Organización',
      items: [
        {
          icon: '🏷️',
          title: 'Categorías',
          sub: 'Ver categorías disponibles',
          id: 'btn-cats',
          action: loadCategories,
        },
        {
          icon: '🦍',
          title: 'Despioje',
          sub: 'Aprueba lo dudoso y limpia lo cargado',
          id: 'btn-despioje',
          action: 'navigate-despioje',
          badge: true,
        },
      ],
    },
    {
      title: 'Cuenta',
      items: [
        {
          icon: '👤',
          title: 'Perfil',
          sub: 'Datos personales',
          id: 'btn-profile',
          action: loadProfile,
        },
        {
          icon: '🎨',
          title: 'Apariencia',
          sub: 'Tema claro u oscuro',
          id: 'btn-appearance',
          action: loadAppearance,
        },
      ],
    },
    {
      title: 'Ayuda',
      items: [
        {
          icon: '🧭',
          title: 'Cómo usar Eximio',
          sub: 'Cargar, compartir y pagar, en 3 pasos',
          id: 'btn-guia',
          action: loadGuia,
        },
      ],
    },
  ];
  const groups = GROUPS.map((g) => ({
    title: g.title,
    items: g.items.filter((it) => it.visible !== false),
  })).filter((g) => g.items.length > 0);
  el.innerHTML =
    '<div id="more-list" class="more-view">' +
    groups
      .map(
        (g) =>
          '<div class="more-group-title">' +
          g.title +
          '</div>' +
          '<div class="space-y-2 mb-4">' +
          g.items.map((it) => btn(it.icon, it.title, it.sub, it.id, it.badge, it.adminOnly)).join('') +
          '</div>',
      )
      .join('') +
    '</div>' +
    '<div id="more-section" class="more-view hidden">' +
    '<div class="more-section-header">' +
    '<button id="more-back" class="more-back-btn" aria-label="Volver">←</button>' +
    '<h2 id="more-section-title" class="font-bold text-lg"></h2>' +
    '</div>' +
    '<div id="sub"></div>' +
    '</div>';
  function btn(icon, title, sub, id, badge, adminOnly) {
    const badgeHtml = badge
      ? '<span id="' + id + '-badge" class="badge badge-warning dsp-menu-badge ml-auto hidden" role="status"></span>'
      : '';
    return (
      '<button class="card w-full text-left flex items-center gap-3' +
      (adminOnly ? ' hidden' : '') +
      '" style="transition:background 0.15s" id="' +
      id +
      '">' +
      '<span class="text-2xl">' +
      icon +
      '</span><div><div class="font-semibold">' +
      title +
      '</div><div class="text-xs" style="color:var(--muted)">' +
      sub +
      '</div></div>' +
      badgeHtml +
      '</button>'
    );
  }
  const listEl = el.querySelector('#more-list');
  const sectionEl = el.querySelector('#more-section');
  const titleEl = el.querySelector('#more-section-title');
  function enterSection(item) {
    if (item.action === 'navigate-income') {
      state.currentPage = null;
      navigateTo('income');
      return;
    }
    if (item.action === 'navigate-reconciliation') {
      state.currentPage = null;
      navigateTo('reconciliation');
      return;
    }
    if (item.action === 'navigate-despioje') {
      state.currentPage = null;
      navigateTo('despioje');
      return;
    }
    if (item.action === 'navigate-fondos') {
      history.replaceState(
        {
          page: 'more',
        },
        '',
        location.pathname + location.search,
      );
      fondosGo('fondos');
      return;
    }
    titleEl.textContent = item.title;
    listEl.classList.add('hidden');
    sectionEl.classList.remove('hidden');
    sectionEl.classList.add('entering');
    setTimeout(() => sectionEl.classList.remove('entering'), 220);
    item.action();
  }
  function backToList() {
    delete sectionEl.dataset.section;
    sectionEl.classList.add('hidden');
    el.querySelector('#sub').innerHTML = '';
    listEl.classList.remove('hidden');
    listEl.classList.add('entering');
    setTimeout(() => listEl.classList.remove('entering'), 220);
  }
  groups.forEach((g) =>
    g.items.forEach((item) => {
      const node = el.querySelector('#' + item.id);
      if (node) node.addEventListener('click', () => enterSection(item));
    }),
  );
  el.querySelector('#more-back').addEventListener('click', backToList);
  const findItem = (id) => groups.reduce((hit, g) => hit || g.items.find((it) => it.id === id), null);
  if (state.pendingMoreSection) {
    const pending = findItem(state.pendingMoreSection);
    state.pendingMoreSection = null;
    if (pending && typeof pending.action === 'function') enterSection(pending);
  }
  async function refreshDespiojeBadge() {
    const badge = el.querySelector('#btn-despioje-badge');
    if (!badge) return;
    try {
      const r = await api('/despioje');
      const uc = (r && r.ultima_carga) || null;
      const n = uc && typeof uc.pendientes === 'number' ? uc.pendientes : 0;
      if (n > 0) {
        badge.textContent = String(n);
        badge.setAttribute('aria-label', n + (n === 1 ? ' gasto espera' : ' gastos esperan') + ' aprobación');
        badge.classList.remove('hidden');
      } else {
        badge.textContent = '';
        badge.classList.add('hidden');
      }
    } catch (_) {
      badge.classList.add('hidden');
    }
  }
  refreshDespiojeBadge();
  async function resolveIsAdmin() {
    if (state.user && state.user.role) return state.user.role === 'admin';
    try {
      const me = await api('/auth/me');
      if (me && me.user) {
        state.user = Object.assign({}, state.user, me.user);
        return me.user.role === 'admin';
      }
    } catch (_) {}
    return false;
  }
  function loadGuia() {
    const sub = el.querySelector('#sub');
    sub.innerHTML = guiaHtml();
    sub
      .querySelector('[data-guia="cargar"]')
      .addEventListener('click', () => document.getElementById('btn-add-expense').click());
    sub.querySelector('[data-guia="fondo"]').addEventListener('click', () => enterSection(findItem('btn-plans')));
    sub.querySelector('[data-guia="metodos"]').addEventListener('click', () => enterSection(findItem('btn-pmts')));
    resolveScroller(el).scrollTop = 0;
    titleEl.setAttribute('tabindex', '-1');
    titleEl.focus({
      preventScroll: true,
    });
  }
  function loadAppearance() {
    const sub = el.querySelector('#sub');
    const cur = getTheme();
    sub.innerHTML =
      '<div class="card">' +
      '<div class="font-semibold mb-2">Tema</div>' +
      '<div class="flex gap-2">' +
      '<button class="btn-secondary flex-1" data-theme-val="light" aria-pressed="' +
      (cur === 'light') +
      '">☀️ Claro</button>' +
      '<button class="btn-secondary flex-1" data-theme-val="dark"  aria-pressed="' +
      (cur === 'dark') +
      '">🌙 Oscuro</button>' +
      '</div>' +
      '<p class="text-xs mt-2" style="color:var(--muted)">El cambio se aplica al instante y se recuerda en este dispositivo.</p>' +
      '</div>';
    sub.querySelectorAll('[data-theme-val]').forEach((b) => {
      if (b.dataset.themeVal === cur) b.style.borderColor = 'var(--accent)';
      b.addEventListener('click', () => {
        setTheme(b.dataset.themeVal);
        loadAppearance();
      });
    });
  }
  async function loadSuggestions() {
    const sub = el.querySelector('#sub');
    sub.innerHTML =
      '<div id="dups-section" class="mb-3"></div>' +
      '<div class="card">' +
      '<div class="font-semibold mb-1">Analizar mis gastos</div>' +
      '<p class="text-xs mb-3" style="color:var(--muted)">Revisa los últimos meses y propone mejoras ' +
      '(re-categorizar, sugerir referencias y posibles duplicados). No cambia nada: las propuestas quedan ' +
      'para que las revises abajo.</p>' +
      '<button id="suggest-run" class="btn-primary w-full">Analiza mis últimos meses</button>' +
      '<div id="suggest-result" class="text-sm mt-3" role="status" aria-live="polite"></div>' +
      '<div id="suggest-last" class="text-xs mt-2" style="color:var(--muted)"></div>' +
      '</div>' +
      '<div id="suggest-tray" class="mt-3"></div>';
    const dupsEl = sub.querySelector('#dups-section');
    const runBtn = sub.querySelector('#suggest-run');
    const resultEl = sub.querySelector('#suggest-result');
    const lastEl = sub.querySelector('#suggest-last');
    const trayEl = sub.querySelector('#suggest-tray');
    function dupHeader() {
      return (
        '<h3 class="font-bold mb-1">Duplicados exactos detectados al cargar</h3>' +
        '<p class="text-xs mb-2" style="color:var(--muted)">Estos gastos llegaron repetidos al cargar. ' +
        'Decide si los mantienes (no eran duplicados) o eliminas el sobrante.</p>'
      );
    }
    function dupEmpty() {
      dupsEl.innerHTML =
        dupHeader() +
        '<div class="card text-center py-4" style="color:var(--muted)">' +
        '<div class="text-sm">Sin duplicados exactos ✓</div>' +
        '</div>';
    }
    function dupCard(r) {
      return (
        '<div class="card mb-2" data-dup-id="' +
        r.id +
        '">' +
        '<div class="flex items-center gap-2 mb-1"><span class="badge badge-warning">Duplicado exacto</span></div>' +
        '<div class="font-medium text-sm">' +
        esc(r.description || '(sin descripción)') +
        '</div>' +
        '<div class="text-xs" style="color:var(--muted)">' +
        fmtDate(r.date) +
        ' · ' +
        fmt(r.amount_ars) +
        '</div>' +
        (r.duplicate_of_description
          ? '<div class="text-xs mt-1" style="color:var(--muted)">Duplicado de: "' +
            esc(r.duplicate_of_description) +
            '"</div>'
          : '') +
        '<div class="flex gap-2 mt-2 flex-wrap">' +
        '<button class="dup-keep btn-secondary text-sm" data-id="' +
        r.id +
        '">✓ Mantener (no es duplicado)</button>' +
        '<button class="dup-del btn-secondary text-sm" data-id="' +
        r.id +
        '" style="color:var(--red)">Eliminar sobrante</button>' +
        '</div>' +
        '<div class="dup-msg text-xs mt-2 hidden" style="color:var(--red)" role="status"></div>' +
        '</div>'
      );
    }
    function dropDupCard(id) {
      const card = dupsEl.querySelector('.card[data-dup-id="' + id + '"]');
      if (card) card.remove();
      if (!dupsEl.querySelector('.card[data-dup-id]')) dupEmpty();
    }
    function showDupMsg(id, text) {
      const card = dupsEl.querySelector('.card[data-dup-id="' + id + '"]');
      const msg = card && card.querySelector('.dup-msg');
      if (msg) {
        msg.textContent = text;
        msg.classList.remove('hidden');
      }
    }
    async function dupAction(id, action) {
      try {
        await api('/transactions/' + id + '/confirm-duplicate', {
          method: 'POST',
          body: JSON.stringify({
            action: action,
          }),
        });
        dropDupCard(id);
      } catch (e) {
        if (e.httpStatus === 404 || e.httpStatus === 409) {
          showDupMsg(id, 'Este duplicado ya no está disponible. Actualizando…');
        } else {
          showDupMsg(id, 'No se pudo aplicar: ' + (e.message || 'error'));
        }
        renderDups();
      }
    }
    async function renderDups() {
      dupsEl.innerHTML = '<div class="flex justify-center py-4"><div class="loading"></div></div>';
      let rows;
      try {
        rows = await api('/transactions/duplicates');
      } catch (e) {
        dupsEl.innerHTML =
          dupHeader() +
          '<div class="card text-sm text-center py-4" style="color:var(--muted)">No se pudieron cargar los duplicados exactos.</div>';
        return;
      }
      const data = rows || [];
      if (!data.length) {
        dupEmpty();
        return;
      }
      dupsEl.innerHTML = dupHeader() + data.map(dupCard).join('');
      dupsEl
        .querySelectorAll('.dup-keep')
        .forEach((b) => b.addEventListener('click', () => dupAction(b.dataset.id, 'keep')));
      dupsEl.querySelectorAll('.dup-del').forEach((b) =>
        b.addEventListener('click', () => {
          if (!confirm('Eliminar el gasto sobrante. Esta acción no se puede deshacer. ¿Confirmas?')) return;
          dupAction(b.dataset.id, 'delete');
        }),
      );
    }
    async function refreshLastRun() {
      try {
        const r = await api('/suggestions/runs?limit=1');
        const last = r && r.data && r.data[0];
        if (last && last.finished_at) {
          lastEl.textContent =
            'Última corrida: ' +
            fmtDate(last.finished_at.slice(0, 10)) +
            ' · ' +
            last.scanned +
            ' gasto' +
            (last.scanned === 1 ? '' : 's') +
            ' analizado' +
            (last.scanned === 1 ? '' : 's');
        } else {
          lastEl.textContent = 'Todavía no analizaste tus gastos.';
        }
      } catch (_) {
        lastEl.textContent = '';
      }
    }
    function txLine(snap) {
      const s = snap || {};
      const parts = [];
      if (s.amount_ars != null) parts.push(fmt(s.amount_ars));
      if (s.date) parts.push(fmtDate(s.date));
      else if (s.period) parts.push(s.period);
      return (
        '<div class="font-medium text-sm">' +
        esc(s.description || '(sin descripción)') +
        '</div>' +
        (parts.length ? '<div class="text-xs" style="color:var(--muted)">' + parts.join(' · ') + '</div>' : '')
      );
    }
    function deAFacet(label, from, to) {
      return (
        '<div class="text-xs mt-1">' +
        label +
        ': ' +
        '<span style="color:var(--muted)">' +
        esc(from || '—') +
        '</span> → ' +
        '<span class="font-semibold" style="color:var(--accent)">' +
        esc(to || '—') +
        '</span></div>'
      );
    }
    function cardReclasif(s) {
      const p = s.payload || {};
      const facets = [];
      if (p.category) facets.push(deAFacet('Categoría', p.category.current_name, p.category.suggested_name));
      if (p.reference) facets.push(deAFacet('Referencia', p.reference.current, p.reference.suggested));
      return (
        '<div class="card mb-2" data-sid="' +
        s.id +
        '">' +
        '<div class="flex items-center gap-2 mb-1"><span class="badge badge-info">Recategorizar</span></div>' +
        txLine(p.tx_snapshot) +
        facets.join('') +
        '<div class="flex gap-2 mt-2">' +
        '<button class="sug-approve btn-primary flex-1 text-sm" data-sid="' +
        s.id +
        '">Aprobar</button>' +
        '<button class="sug-discard btn-secondary flex-1 text-sm" data-sid="' +
        s.id +
        '">Descartar</button>' +
        '</div>' +
        '<div class="sug-msg text-xs mt-2 hidden" style="color:var(--red)" role="status"></div>' +
        '</div>'
      );
    }
    function dupSide(label, tx) {
      const t = tx || {};
      return (
        '<div class="text-xs mt-1"><span style="color:var(--muted)">' +
        label +
        ':</span> ' +
        '<span class="font-medium">' +
        esc(t.description || '(sin descripción)') +
        '</span> · ' +
        fmt(t.amount_ars) +
        (t.date ? ' · ' + fmtDate(t.date) : '') +
        '</div>'
      );
    }
    function cardDuplicado(s) {
      const p = s.payload || {};
      const score = typeof p.score === 'number' ? Math.round(p.score) : null;
      return (
        '<div class="card mb-2" data-sid="' +
        s.id +
        '">' +
        '<div class="flex items-center gap-2 mb-1"><span class="badge badge-dup">Posible duplicado</span>' +
        (score != null ? '<span class="text-xs" style="color:var(--muted)">score ' + score + '</span>' : '') +
        '</div>' +
        dupSide('Se conserva', p.base) +
        dupSide('Sobra (el de la derecha)', p.related) +
        '<div class="flex gap-2 mt-2 flex-wrap">' +
        '<button class="sug-resolve btn-secondary text-sm" data-sid="' +
        s.id +
        '">Resolver (marcar)</button>' +
        '<button class="sug-delete btn-secondary text-sm" data-sid="' +
        s.id +
        '" style="color:var(--red)">Eliminar el sobrante</button>' +
        '<button class="sug-discard btn-secondary text-sm" data-sid="' +
        s.id +
        '">Descartar</button>' +
        '</div>' +
        '<div class="sug-msg text-xs mt-2 hidden" style="color:var(--red)" role="status"></div>' +
        '</div>'
      );
    }
    function dropCard(sid) {
      const card = trayEl.querySelector('.card[data-sid="' + sid + '"]');
      if (card) card.remove();
      if (!trayEl.querySelector('.card[data-sid]')) renderEmpty();
    }
    function renderEmpty() {
      trayEl.innerHTML =
        '<div class="card text-center py-4" style="color:var(--muted)">' +
        '<div class="text-sm">No hay sugerencias por revisar ✓</div>' +
        '<div class="text-xs mt-1">Analiza tus últimos meses con el botón de arriba.</div>' +
        '</div>';
    }
    function showMsg(sid, text) {
      const card = trayEl.querySelector('.card[data-sid="' + sid + '"]');
      const msg = card && card.querySelector('.sug-msg');
      if (msg) {
        msg.textContent = text;
        msg.classList.remove('hidden');
      }
    }
    async function doAction(sid, path, body) {
      try {
        await api(path, {
          method: 'POST',
          body: JSON.stringify(body || {}),
        });
        dropCard(sid);
      } catch (e) {
        if (e.httpStatus === 409 || e.httpStatus === 404) {
          showMsg(sid, 'Esta sugerencia ya no está disponible. Actualizando…');
          renderTray();
        } else {
          showMsg(sid, 'No se pudo aplicar: ' + (e.message || 'error'));
        }
      }
    }
    async function renderTray() {
      trayEl.innerHTML = '<div class="flex justify-center py-4"><div class="loading"></div></div>';
      let body;
      try {
        body = await api('/suggestions?estado=pendiente&limit=50');
      } catch (e) {
        trayEl.innerHTML =
          '<div class="card text-sm text-center py-4" style="color:var(--muted)">No se pudo cargar la bandeja.</div>';
        return;
      }
      const data = (body && body.data) || [];
      if (!data.length) {
        renderEmpty();
        return;
      }
      const reclas = data.filter((s) => s.type === 'reclasificacion');
      const dups = data.filter((s) => s.type === 'duplicado');
      let html = '<h3 class="font-bold mb-2">Para revisar (' + data.length + ')</h3>';
      html += reclas.map(cardReclasif).join('');
      html += dups.map(cardDuplicado).join('');
      trayEl.innerHTML = html;
      trayEl
        .querySelectorAll('.sug-approve')
        .forEach((b) =>
          b.addEventListener('click', () => doAction(b.dataset.sid, '/suggestions/' + b.dataset.sid + '/approve')),
        );
      trayEl
        .querySelectorAll('.sug-discard')
        .forEach((b) =>
          b.addEventListener('click', () => doAction(b.dataset.sid, '/suggestions/' + b.dataset.sid + '/discard')),
        );
      trayEl.querySelectorAll('.sug-resolve').forEach((b) =>
        b.addEventListener('click', () => {
          if (!confirm('Marcar el gasto de la derecha como duplicado del de la izquierda. ¿Confirmas?')) return;
          doAction(b.dataset.sid, '/suggestions/' + b.dataset.sid + '/resolve-duplicate', {
            mode: 'mark',
          });
        }),
      );
      trayEl.querySelectorAll('.sug-delete').forEach((b) =>
        b.addEventListener('click', () => {
          if (!confirm('Eliminar el gasto sobrante (el de la derecha). Esta acción no se puede deshacer. ¿Confirmas?'))
            return;
          doAction(b.dataset.sid, '/suggestions/' + b.dataset.sid + '/resolve-duplicate', {
            mode: 'delete',
          });
        }),
      );
    }
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true;
      const original = runBtn.textContent;
      runBtn.textContent = 'Analizando…';
      resultEl.textContent = 'Analizando tus gastos…';
      let okResult = null;
      try {
        const sentToken = state.token;
        const res = await fetch('/api/suggestions/scan', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + sentToken,
          },
          body: JSON.stringify({}),
        });
        if (res.status === 401) {
          await handleUnauthorized(sentToken);
          return;
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, {
            stream: true,
          });
          const lines = buf.split('\n');
          buf = lines.pop();
          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            try {
              const ev = JSON.parse(line.slice(6));
              switch (ev.type) {
                case 'heartbeat':
                  break;
                case 'progress':
                  if (ev.text) resultEl.textContent = ev.text;
                  break;
                case 'done': {
                  okResult = ev.result;
                  const c = (okResult && okResult.created) || {
                    reclasificacion: 0,
                    duplicado: 0,
                    total: 0,
                  };
                  resultEl.textContent =
                    c.total +
                    ' sugerencia' +
                    (c.total === 1 ? '' : 's') +
                    ' nueva' +
                    (c.total === 1 ? '' : 's') +
                    ' (' +
                    c.reclasificacion +
                    ' reclasificación · ' +
                    c.duplicado +
                    ' duplicado)';
                  break;
                }
                case 'error':
                  resultEl.textContent = 'No se pudo analizar: ' + (ev.text || 'error');
                  break;
              }
            } catch (_) {}
          }
        }
      } catch (e) {
        resultEl.textContent = 'No se pudo analizar: ' + (e.message || 'error');
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = original;
        refreshLastRun();
        renderTray();
      }
    });
    refreshLastRun();
    renderTray();
    renderDups();
  }
  async function loadProfile() {
    const sub = el.querySelector('#sub');
    sub.innerHTML =
      '<h3 class="font-bold mb-3">Perfil</h3>' +
      '<div class="card">' +
      '<div class="text-xs mb-1" style="color:var(--muted)">Usuario</div>' +
      '<div class="font-semibold">' +
      esc(state.user?.displayName || state.user?.username || '') +
      '</div>' +
      '</div>';
  }
  async function loadPaymentMethods() {
    const sub = el.querySelector('#sub');
    sub.innerHTML = '<div class="flex justify-center py-4"><div class="loading"></div></div>';
    let issuers = await api('/payment-issuers').catch(() => null);
    if (!Array.isArray(issuers)) issuers = null;
    async function renderPm() {
      const methods = await api('/payment-methods');
      const meId = state.user ? state.user.id : null;
      sub.innerHTML =
        '<div class="flex items-center justify-between mb-2"><h3 class="font-bold">Métodos de pago</h3><button id="new-pm" class="btn-primary pm-add-btn text-sm">+ Agregar</button></div>' +
        ((methods || [])
          .map((pm) => {
            const owned = meId == null || pm.user_id === meId;
            let ident = pm.label || pm.type;
            if (!owned && pm.owner_name) {
              const marker = ' · ' + pm.owner_name;
              if (ident.endsWith(marker)) ident = ident.slice(0, -marker.length);
            }
            const subParts = [];
            subParts.push(
              owned ? 'tuya' : 'de <span class="pm-row-owner">' + pmEsc(pm.owner_name || 'otro miembro') + '</span>',
            );
            return (
              '<div class="card mb-2" id="pm-card-' +
              pm.id +
              '">' +
              '<div class="flex items-center gap-3">' +
              '<span class="text-2xl" aria-hidden="true">' +
              (PM_TYPE_ICONS[pm.type] || '💳') +
              '</span>' +
              '<div class="pm-row-main">' +
              '<div class="font-semibold text-sm pm-row-label">' +
              pmEsc(ident) +
              (pm.is_default ? ' <span class="badge badge-info">default</span>' : '') +
              '</div>' +
              '<div class="pm-row-sub">' +
              subParts.join(' · ') +
              '</div>' +
              '</div>' +
              '<div class="pm-row-acts">' +
              '<button class="pm-edit pm-act" data-id="' +
              pm.id +
              '" aria-label="Editar ' +
              pmEsc(ident) +
              '">✏️</button>' +
              (!pm.is_default
                ? '<button class="pm-default pm-act" data-id="' +
                  pm.id +
                  '" aria-label="Marcar ' +
                  pmEsc(ident) +
                  ' como default" title="Marcar como default">☆</button>'
                : '') +
              '<button class="pm-del pm-act pm-act-del" data-id="' +
              pm.id +
              '" aria-label="Desactivar ' +
              pmEsc(ident) +
              '">×</button>' +
              '</div>' +
              '</div>' +
              '<div class="pm-edit-form hidden mt-2 space-y-2" id="pm-form-' +
              pm.id +
              '"></div>' +
              '</div>'
            );
          })
          .join('') ||
          '<div class="card text-sm text-center py-4" style="color:var(--muted)">Sin métodos de pago configurados</div>') +
        ((methods || []).some((pm) => pm.type === 'prestamo')
          ? '<div class="pm-dormant-note">' +
            '<span class="dot" aria-hidden="true">●</span>' +
            '<span>Los préstamos siguen funcionando: se ven acá, cuentan en tu deuda y los puedes editar. ' +
            'Lo que ya no se puede es crear uno nuevo desde este botón.</span>' +
            '</div>'
          : '') +
        '<div id="pm-form" class="hidden card mt-3">' +
        '<div class="font-semibold mb-2 text-sm">Nuevo método</div>' +
        '<div id="pm-result"></div>' +
        pmFormFields(
          'pm',
          {},
          {
            issuers,
            meId,
            mode: 'create',
          },
        ) +
        (issuers
          ? ''
          : '<div class="pmf-error">' +
            '<span class="ico" aria-hidden="true">⚠️</span>' +
            '<div>' +
            '<span class="et">No pude traer la lista de bancos</span>' +
            '<span class="ed">Escribe el nombre a mano y listo — el simio lo acomoda después 🦍</span>' +
            '</div>' +
            '</div>') +
        '<div class="pmf-actions">' +
        '<button id="pm-save" class="btn-primary text-sm" type="button">Guardar método</button>' +
        '<button id="pm-cancel" class="btn-secondary text-sm" type="button">Cancelar</button>' +
        '</div>' +
        '</div>';
      pmWireNetworkToggle(sub, 'pm', {
        issuers,
        meId,
      });
      sub.querySelector('#new-pm')?.addEventListener('click', () => {
        sub.querySelector('#pm-form').classList.remove('hidden');
      });
      sub.querySelector('#pm-cancel')?.addEventListener('click', () => {
        sub.querySelector('#pm-form').classList.add('hidden');
      });
      sub.querySelector('#pm-save')?.addEventListener('click', async () => {
        const btn = sub.querySelector('#pm-save');
        const resultEl = sub.querySelector('#pm-result');
        btn.disabled = true;
        btn.textContent = 'Guardando…';
        try {
          const saved = await api('/payment-methods', {
            method: 'POST',
            body: JSON.stringify(pmFormBody(sub, 'pm')),
          });
          const banner = pmOutcomeBannerHtml(saved, 'list');
          await renderPm();
          const after = sub.querySelector('#pm-result');
          if (after) {
            after.innerHTML = banner;
            sub.querySelector('#pm-form').classList.remove('hidden');
          }
        } catch (e) {
          resultEl.innerHTML = pmResultBannerHtml('', '⚠️', 'No pude guardar el método', pmEsc(e.message));
          const b = resultEl.querySelector('.pmf-existing');
          if (b) {
            b.classList.remove('pmf-existing');
            b.classList.add('pmf-error');
          }
          btn.disabled = false;
          btn.textContent = 'Guardar método';
        }
      });
      sub.querySelectorAll('.pm-edit').forEach((b) => {
        b.addEventListener('click', () => {
          const id = b.dataset.id;
          const pm = (methods || []).find((m) => String(m.id) === String(id)) || {};
          const form = sub.querySelector('#pm-form-' + id);
          sub.querySelectorAll('.pme-done').forEach((d) => d.remove());
          if (!form.classList.contains('hidden')) {
            form.classList.add('hidden');
            return;
          }
          form.classList.remove('hidden');
          form.innerHTML =
            '<div class="pme-result"></div>' +
            pmFormFields('pme-' + id, pm, {
              issuers,
              meId,
              mode: 'edit',
            }) +
            '<div class="pmf-actions">' +
            '<button class="pme-save btn-primary text-sm" type="button">Guardar</button>' +
            '<button class="pme-cancel btn-secondary text-sm" type="button">Cancelar</button>' +
            '</div>';
          pmWireNetworkToggle(form, 'pme-' + id, {
            issuers,
            meId,
          });
          form.querySelector('.pme-cancel').addEventListener('click', () => form.classList.add('hidden'));
          form.querySelector('.pme-save').addEventListener('click', async () => {
            const saveBtn = form.querySelector('.pme-save');
            saveBtn.disabled = true;
            saveBtn.textContent = 'Guardando...';
            try {
              const res = await api('/payment-methods/' + id, {
                method: 'PATCH',
                body: JSON.stringify(pmFormBody(form, 'pme-' + id)),
              });
              const banner = pmEditSavedBannerHtml(pm, res || {});
              await renderPm();
              const card = sub.querySelector('#pm-card-' + id);
              if (card) {
                const done = document.createElement('div');
                done.className = 'pme-done';
                done.tabIndex = -1;
                done.innerHTML = banner;
                card.insertBefore(done, card.querySelector('.pm-edit-form'));
                done.focus();
              }
            } catch (e) {
              const res409 = form.querySelector('.pme-result');
              if (res409) res409.innerHTML = '';
              if (e && e.httpStatus === 409 && e.code === 'payment_method_duplicate' && res409) {
                const typeSelE = form.querySelector('#pme-' + id + '-type');
                const withNet = PM_TYPES_WITH_NETWORK.includes(typeSelE ? typeSelE.value : pm.type);
                const prevEl = form.querySelector('#pme-' + id + '-preview');
                const dupName = (prevEl && prevEl.textContent.trim()) || pm.label || pm.type;
                res409.innerHTML = pmResultBannerHtml(
                  '',
                  '⚠️',
                  'Ya tienes ese método',
                  'Ya hay un <strong>' +
                    pmEsc(dupName) +
                    '</strong> activo. Elige otro banco' +
                    (withNet ? ' o red' : '') +
                    ' para diferenciarlo, o usa el que ya tienes.',
                );
                const b = res409.querySelector('.pmf-existing');
                if (b) {
                  b.classList.remove('pmf-existing');
                  b.classList.add('pmf-error');
                  b.setAttribute('role', 'alert');
                  b.removeAttribute('aria-live');
                }
              } else {
                alert(e.message);
              }
              saveBtn.disabled = false;
              saveBtn.textContent = 'Guardar';
            }
          });
        });
      });
      sub.querySelectorAll('.pm-default').forEach((b) =>
        b.addEventListener('click', async () => {
          await api('/payment-methods/' + b.dataset.id, {
            method: 'PATCH',
            body: JSON.stringify({
              is_default: true,
            }),
          });
          await renderPm();
        }),
      );
      sub.querySelectorAll('.pm-del').forEach((b) =>
        b.addEventListener('click', async () => {
          if (!confirm('¿Desactivar este método de pago?')) return;
          await api('/payment-methods/' + b.dataset.id, {
            method: 'DELETE',
          });
          await renderPm();
        }),
      );
    }
    await renderPm();
  }
  async function loadCategories() {
    const sub = el.querySelector('#sub');
    sub.innerHTML = '<div class="flex justify-center py-4"><div class="loading"></div></div>';
    async function renderCats() {
      const cats = await api('/categories');
      const isAdmin = await resolveIsAdmin();
      const catColor = (c) => (/^#[0-9a-f]{6}$/i.test(c.color || '') ? c.color : '#6c7a8a');
      const editBtn = (c) =>
        isAdmin
          ? '<button type="button" class="cat-edit-btn" data-id="' +
            c.id +
            '" data-name="' +
            esc(c.name) +
            '" data-icon="' +
            esc(c.icon) +
            '" data-color="' +
            esc(catColor(c)) +
            '" aria-label="Editar ' +
            esc(c.name) +
            '"><span aria-hidden="true">✏️</span></button>'
          : '';
      sub.innerHTML =
        '<h3 class="font-bold mb-2">Categorías</h3>' +
        (isAdmin
          ? ''
          : '<p class="text-xs mb-2" style="color:var(--muted)">Las categorías son las mismas para toda la familia: sólo el administrador las edita.</p>') +
        (cats || [])
          .map(
            (c) =>
              '<div class="card mb-2 py-2" id="cat-card-' +
              c.id +
              '">' +
              '<div class="cat-row">' +
              '<span class="cat-ico" style="background:' +
              catColor(c) +
              '22" aria-hidden="true">' +
              esc(c.icon) +
              '</span>' +
              '<span class="cat-name">' +
              esc(c.name) +
              '</span>' +
              editBtn(c) +
              '</div>' +
              (c.children?.length
                ? '<ul class="cat-subs">' +
                  c.children
                    .map(
                      (s) =>
                        '<li class="cat-sub">' +
                        '<span class="cat-sub-name">' +
                        esc(s.icon) +
                        ' ' +
                        esc(s.name) +
                        '</span>' +
                        editBtn(s) +
                        '</li>',
                    )
                    .join('') +
                  '</ul>'
                : '') +
              '<div class="cat-edit-form hidden mt-2 space-y-2" id="cat-form-' +
              c.id +
              '"></div>' +
              '</div>',
          )
          .join('');
      sub.querySelectorAll('.cat-edit-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const { id, name, icon, color } = btn.dataset;
          const form =
            sub.querySelector('#cat-form-' + id) ||
            (() => {
              const card = btn.closest('.card');
              let f = card.querySelector('.cat-edit-form[id="cat-form-' + id + '"]');
              if (!f) {
                f = document.createElement('div');
                f.className = 'cat-edit-form mt-2 space-y-2';
                f.id = 'cat-form-' + id;
                card.appendChild(f);
              }
              return f;
            })();
          if (!form.classList.contains('hidden') && form.dataset.open === id) {
            form.classList.add('hidden');
            form.dataset.open = '';
            return;
          }
          form.dataset.open = id;
          form.classList.remove('hidden');
          form.innerHTML =
            '<div class="flex gap-2">' +
            '<input class="cf-icon input-field text-center" style="max-width:54px" value="' +
            esc(icon) +
            '" placeholder="🎯" aria-label="Ícono">' +
            '<input class="cf-name input-field flex-1" value="' +
            esc(name) +
            '" placeholder="Nombre" aria-label="Nombre">' +
            '<input class="cf-color" type="color" value="' +
            esc(color) +
            '" aria-label="Color" style="border:none;padding:2px;border-radius:8px;cursor:pointer">' +
            '</div>' +
            '<div class="flex gap-2">' +
            '<button class="cf-save btn-primary flex-1 text-sm">Guardar</button>' +
            '<button class="cf-cancel btn-secondary px-3 text-sm">Cancelar</button>' +
            '</div>';
          form.querySelector('.cf-cancel').addEventListener('click', () => {
            form.classList.add('hidden');
            form.dataset.open = '';
          });
          form.querySelector('.cf-save').addEventListener('click', async () => {
            const newName = form.querySelector('.cf-name').value.trim();
            const newIcon = form.querySelector('.cf-icon').value.trim();
            const newColor = form.querySelector('.cf-color').value;
            if (!newName) return alert('El nombre es requerido');
            const saveBtn = form.querySelector('.cf-save');
            saveBtn.disabled = true;
            saveBtn.textContent = 'Guardando...';
            try {
              await api('/categories/' + id, {
                method: 'PATCH',
                body: JSON.stringify({
                  name: newName,
                  icon: newIcon,
                  color: newColor,
                }),
              });
              await renderCats();
            } catch (e) {
              alert(e.message);
              saveBtn.disabled = false;
              saveBtn.textContent = 'Guardar';
            }
          });
        });
      });
    }
    await renderCats();
  }
});
registerPage('fondos', async function (el) {
  const route = fondosRouteFrom(location.hash) || {
    fund: null,
    section: null,
  };
  fondosMountedHash = location.hash;
  el.innerHTML = '<div id="sub" class="fd-page"></div>';
  const root = el.querySelector('#sub');
  root.addEventListener('click', function (e) {
    const a = e.target.closest('[data-fgo]');
    if (!a || !root.contains(a)) return;
    e.preventDefault();
    const to = a.getAttribute('data-fgo');
    if (to === 'more') {
      state.currentPage = null;
      navigateTo('more');
      return;
    }
    fondosGo(to);
  });
  const focusTitle = state.fondosFocus;
  state.fondosFocus = false;
  function afterPaint() {
    if (!focusTitle) return;
    const t = root.querySelector('.pg-title');
    if (t)
      t.focus({
        preventScroll: true,
      });
  }
  const FUND_ROLE_LABEL = {
    admin: 'Admin',
    member: 'Usuario',
  };
  const fundSpinner = '<div class="flex justify-center py-4"><div class="loading"></div></div>';
  const NOT_ADMIN_ERR = {
    et: 'Ya no eres admin de este fondo',
    ed: 'Otro admin te cambió el rol. Vuelve atrás para ver el fondo actualizado.',
  };
  const NET_ED = 'Revisa la conexión y prueba de nuevo.';
  const errCode = (e) => (e && e.body && e.body.error) || null;
  const cfsLi = (ico, html) =>
    '<li><span class="ico" aria-hidden="true">' + ico + '</span><span>' + html + '</span></li>';
  async function openLeaveFlow(ctx, opener) {
    const plan = ctx.plan;
    if (Number(plan.member_count) === 1) return openLastMemberSheet(ctx, opener);
    if (plan.role === 'admin') {
      let members = null;
      opener.disabled = true;
      opener.setAttribute('aria-busy', 'true');
      try {
        members = await api('/budget-plans/' + plan.id + '/members').catch(() => null);
      } finally {
        opener.disabled = false;
        opener.removeAttribute('aria-busy');
      }
      if (Array.isArray(members)) {
        plan.member_count = members.length;
        if (members.length === 1) return openLastMemberSheet(ctx, opener);
        const admins = members.filter((m) => m.role === 'admin');
        if (admins.length === 1 && admins[0].is_me) return openLastAdminSheet(ctx, opener);
      }
    }
    const name = esc(plan.name);
    openConfirmSheet({
      opener,
      title: '¿Salir de ' + name + '?',
      body:
        '<ul class="cfs-list">' +
        cfsLi('🚫', 'Dejas de ver el fondo y los gastos de los demás.') +
        cfsLi('🧾', 'Lo que cargaste <b>queda en el fondo</b>. Tus gastos los sigues viendo en tu lista.') +
        (plan.type !== 'proyecto'
          ? cfsLi('✂️', 'Se borra lo que tenías planificado repartir de tus ingresos a este fondo.')
          : '') +
        cfsLi('↩️', 'Para volver, alguien del fondo te tiene que invitar de nuevo.') +
        '</ul>',
      actions: [
        {
          label: 'Salir del fondo',
          cls: 'danger-primary',
          busyLabel: 'Saliendo…',
          run: async (ctl) => {
            try {
              await api('/budget-plans/' + plan.id + '/leave', {
                method: 'POST',
              });
              ctl.close(false);
              fondosGo('fondos', true);
            } catch (e) {
              const code = errCode(e);
              if (code === 'last_admin') {
                ctl.close(false);
                openLastAdminSheet(ctx, opener);
              } else if (code === 'last_member') {
                ctl.close(false);
                openLastMemberSheet(ctx, opener);
              } else if (e.httpStatus === 404) {
                ctl.close(false);
                fondosGo('fondos', true);
              } else ctl.fail('No pude sacarte del fondo', NET_ED);
            }
          },
        },
        {
          label: 'Cancelar',
          cancel: true,
        },
      ],
    });
  }
  function openLastAdminSheet(ctx, opener) {
    openConfirmSheet({
      opener,
      title: '¿Salir de ' + esc(ctx.plan.name) + '?',
      body: fundErrBox(
        'Eres el único admin',
        'Si sales, el fondo queda sin nadie que lo administre. Primero haz admin a otra persona en Miembros. Después sal del fondo.',
        'alert',
      ),
      actions: [
        {
          label: 'Ir a Miembros',
          cls: 'primary',
          run: (ctl) => {
            ctl.close(false);
            fondosGo('fondos/' + ctx.plan.id + '/miembros');
          },
        },
        {
          label: 'Cerrar',
          cancel: true,
        },
      ],
    });
  }
  function openLastMemberSheet(ctx, opener) {
    openConfirmSheet({
      opener,
      title: 'Eres la única persona en ' + esc(ctx.plan.name),
      body: '<p>No hay de quién salir: si sales, el fondo queda vacío. Si ya no lo usas, lo puedes borrar.</p>',
      actions: [
        {
          label: 'Borrar el fondo',
          cls: 'danger-primary',
          busyLabel: 'Borrando…',
          run: (ctl) => deleteFund(ctx, ctl, opener),
        },
        {
          label: 'Cancelar',
          cancel: true,
        },
      ],
    });
  }
  function openDeleteSheet(ctx, opener) {
    openConfirmSheet({
      opener,
      title: '¿Borrar ' + esc(ctx.plan.name) + '?',
      body:
        '<ul class="cfs-list">' +
        cfsLi('🗑️', 'Se borra el fondo y sus invitaciones pendientes.') +
        cfsLi('⚠️', '<b>No se puede deshacer.</b>') +
        '</ul>',
      actions: [
        {
          label: 'Borrar el fondo',
          cls: 'danger-primary',
          busyLabel: 'Borrando…',
          run: (ctl) => deleteFund(ctx, ctl, opener),
        },
        {
          label: 'Cancelar',
          cancel: true,
        },
      ],
    });
  }
  async function deleteFund(ctx, ctl, opener) {
    try {
      await api('/budget-plans/' + ctx.plan.id, {
        method: 'DELETE',
      });
      ctl.close(false);
      fondosGo('fondos', true);
    } catch (e) {
      const code = errCode(e);
      if (code === 'fund_not_empty') {
        ctl.close(false);
        openNotEmptySheet(ctx, e.body, opener);
      } else if (e.httpStatus === 404) {
        ctl.close(false);
        fondosGo('fondos', true);
      } else if (code === 'not_admin') ctl.fail(NOT_ADMIN_ERR.et, NOT_ADMIN_ERR.ed);
      else ctl.fail('No pude borrar el fondo', NET_ED);
    }
  }
  function fundCountsText(b) {
    const parts = [
      [b.transactions, 'gasto', 'gastos'],
      [b.incomes, 'ingreso', 'ingresos'],
      [b.contributions, 'aporte', 'aportes'],
      [b.recurring_rules, 'gasto recurrente', 'gastos recurrentes'],
    ]
      .filter((x) => Number(x[0]) > 0)
      .map((x) => fundPlural(Number(x[0]), x[1], x[2]));
    if (parts.length <= 1) return parts.join('');
    return parts.slice(0, -1).join(', ') + ' y ' + parts[parts.length - 1];
  }
  function openNotEmptySheet(ctx, body, opener) {
    const counts = fundCountsText(body || {});
    openConfirmSheet({
      opener,
      title: esc(ctx.plan.name) + ' tiene datos',
      body: fundErrBox(
        'No se puede borrar un fondo con registros',
        (counts ? 'Tiene ' + counts + '. ' : '') +
          'Simio no borra fondos con dinero registrado, para que nadie lo pierda con un solo toque 🦍',
        'alert',
      ),
      actions: [
        {
          label: 'Entendido',
          cls: 'primary',
          cancel: true,
        },
      ],
    });
  }
  const INVITE_ERR = {
    empty: {
      field: true,
      t: 'Escribe el mail de la persona que quieres invitar.',
    },
    invalid_email: {
      field: true,
      t: 'Ese mail no parece válido. Fíjate que tenga @ y algo después, como nombre@example.com.',
    },
    self_invite: {
      field: true,
      t: 'Ese es tu mail. Ya estás en este fondo 🦍',
    },
    already_invited: {
      et: 'Ya hay una invitación pendiente para ese mail',
      ed: 'Está abajo, en Invitaciones enviadas. Si quieres cambiarle el rol, revócala e invita de nuevo.',
    },
    recently_rejected: {
      et: 'Rechazaron una invitación a este fondo hace poco',
      ed: 'Simio no deja volver a invitar ese mail hasta que pasen 7 días desde el rechazo.',
    },
    invite_cap: {
      et: 'Llegaste al límite de invitaciones por ahora',
      ed: 'Se pueden mandar hasta 20 en 24 horas y tener hasta 20 pendientes por fondo. Revoca alguna pendiente o prueba más tarde.',
    },
    not_admin: NOT_ADMIN_ERR,
    network: {
      et: 'No pude enviar la invitación',
      ed: 'Revisa la conexión y prueba de nuevo.',
    },
  };
  const INV_STATUS = {
    pending: {
      cls: 'badge-warning',
      ico: '⏳',
      t: 'Pendiente',
    },
    accepted: {
      cls: 'badge-success',
      ico: '✓',
      t: 'Aceptada',
    },
    rejected: {
      cls: 'badge-danger',
      ico: '✕',
      t: 'Rechazada',
    },
    expired: {
      cls: 'badge-dup',
      ico: '○',
      t: 'Vencida',
    },
    revoked: {
      cls: 'badge-dup',
      ico: '⊘',
      t: 'Revocada',
    },
  };
  const memRoleBadge = (r) =>
    r === 'admin' ? '<span class="badge badge-info">Admin</span>' : '<span class="badge badge-dup">Usuario</span>';
  const memInitial = (name) => esc((String(name || '?').trim()[0] || '?').toUpperCase());
  function sortMembers(list) {
    const rank = (m) => (m.is_me ? 0 : m.role === 'admin' ? 1 : 2);
    return list
      .slice()
      .sort(
        (a, b) => rank(a) - rank(b) || String(a.display_name || '').localeCompare(String(b.display_name || ''), 'es'),
      );
  }
  function sortInvs(list) {
    const when = (i) => i.decided_at || i.expires_at || i.created_at || '';
    const pend = list
      .filter((i) => i.status === 'pending')
      .sort((a, b) => String(a.expires_at).localeCompare(String(b.expires_at)));
    const rest = list
      .filter((i) => i.status !== 'pending')
      .sort((a, b) => String(when(b)).localeCompare(String(when(a))));
    return pend.concat(rest);
  }
  async function loadFundMembers(ctx) {
    const sub = el.querySelector('#sub');
    const plan = ctx.plan;
    const st = {
      phase: 'loading',
      members: null,
      invs: [],
      open: new Set(),
      busyUid: null,
      memErr: null,
      banner: null,
      revoking: null,
      revokeOk: null,
      form: null,
      revokeErr: false,
    };
    const isAdmin = () => plan.role === 'admin';
    function head() {
      const n = st.members ? st.members.length : Number(plan.member_count) || 0;
      return (
        fondoHead(esc(plan.name), 'Miembros', 'fondos/' + plan.id) +
        '<div class="fm-sub"><span>' +
        fundPlural(n, 'miembro', 'miembros') +
        '</span></div>'
      );
    }
    function memberItem(m, admin, soloAdmin) {
      const actId = 'mem-acts-' + m.user_id;
      const open = st.open.has(m.user_id);
      const manageable = admin && (!m.is_me || m.role === 'admin');
      let acts = '';
      if (manageable) {
        const err = st.memErr && st.memErr.uid === m.user_id ? st.memErr : null;
        let btns;
        if (st.busyUid === m.user_id) {
          btns =
            '<button class="dsp-btn" disabled aria-busy="true"><span class="loading" aria-hidden="true"></span> Cambiando rol…</button>';
        } else if (m.is_me && soloAdmin) {
          btns = '';
        } else if (m.is_me) {
          btns =
            '<button class="dsp-btn mem-role-btn" data-uid="' +
            m.user_id +
            '" data-role="member">Pasarme a usuario</button>';
        } else {
          btns =
            (m.role === 'admin'
              ? '<button class="dsp-btn mem-role-btn" data-uid="' +
                m.user_id +
                '" data-role="member">Pasar a usuario</button>'
              : '<button class="dsp-btn mem-role-btn" data-uid="' +
                m.user_id +
                '" data-role="admin">Hacer admin</button>') +
            '<button class="dsp-btn danger mem-remove" data-uid="' +
            m.user_id +
            '">Sacar del fondo</button>';
        }
        const note =
          m.is_me && soloAdmin && !err
            ? fundErrBox(
                'Eres el único admin',
                'Haz admin a otra persona antes de pasarte a usuario. El fondo no puede quedar sin admin.',
                'alert',
              )
            : '';
        acts =
          '<div class="mem-acts" id="' +
          actId +
          '"' +
          (open ? '' : ' hidden') +
          '>' +
          btns +
          note +
          (err ? fundErrBox(err.et, err.ed, 'alert') : '') +
          '</div>';
      }
      return (
        '<li class="mem-item"><div class="mem-row">' +
        '<span class="mem-av" aria-hidden="true">' +
        memInitial(m.display_name) +
        '</span>' +
        '<div class="mem-main"><div class="mem-name">' +
        esc(m.display_name) +
        (m.is_me ? ' <span class="mem-me">(tú)</span>' : '') +
        '</div>' +
        '<div class="mem-role">' +
        memRoleBadge(m.role) +
        '</div></div>' +
        (manageable
          ? '<button class="mem-manage" data-uid="' +
            m.user_id +
            '" aria-expanded="' +
            (open ? 'true' : 'false') +
            '" aria-controls="' +
            actId +
            '" aria-label="' +
            (m.is_me ? 'Gestionar tu membresía' : 'Gestionar a ' + esc(m.display_name)) +
            '">Gestionar <span class="chev" aria-hidden="true">▾</span></button>'
          : '') +
        '</div>' +
        acts +
        '</li>'
      );
    }
    function inviteForm(o) {
      const def = o.err ? INVITE_ERR[o.err] : null;
      const fe = def && def.field ? def : null;
      const be = def && !def.field ? def : null;
      return (
        '<form class="card inv-form" id="inv-form" novalidate aria-labelledby="inv-title">' +
        '<div class="pmf-head"><h4 class="pmf-title" id="inv-title">Invitar a ' +
        esc(plan.name) +
        '</h4>' +
        '<button type="button" class="pmf-close" aria-label="Cerrar el formulario de invitación">×</button></div>' +
        '<div class="inv-result" id="inv-result">' +
        (be ? fundErrBox(be.et, be.ed, 'alert') : '') +
        (o.ok
          ? '<div class="pmf-existing created" role="status"><span class="ico" aria-hidden="true">✓</span><div><span class="et">Invitación lista para <span class="inv-ok-mail">' +
            esc(o.ok.email) +
            '</span></span>' +
            '<span class="ed">La va a ver en Inicio cuando entre a Eximio con ese mismo mail. Vence el ' +
            fmtTs(o.ok.expires_at) +
            '. ¿Ves un error en el mail? Revócala abajo y mándala de nuevo.</span></div></div>'
          : '') +
        '</div>' +
        '<div class="pmf-field"><label class="pmf-lab" for="inv-email">Mail de la persona</label>' +
        '<input id="inv-email" class="input-field" type="email" inputmode="email" autocomplete="email" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="nombre@example.com" value="' +
        esc(o.email || '') +
        '"' +
        (fe ? ' aria-invalid="true"' : '') +
        ' aria-describedby="' +
        (fe ? 'inv-email-err ' : '') +
        'inv-email-hint"' +
        (o.busy ? ' disabled' : '') +
        '>' +
        '<div class="inv-field-err" id="inv-email-err"' +
        (fe ? '' : ' hidden') +
        '><span aria-hidden="true">⚠️</span><span>' +
        (fe ? fe.t : '') +
        '</span></div>' +
        '<div class="pmf-hint" id="inv-email-hint">Tiene que entrar a Eximio con <b>este mismo mail</b> para ver la invitación. En esta demo no se envían mails: avísale tú.</div>' +
        '</div>' +
        '<fieldset class="inv-roles"' +
        (o.busy ? ' disabled' : '') +
        '><legend class="pmf-lab">Qué va a poder hacer</legend>' +
        '<label class="inv-role"><input type="radio" name="inv-role" value="member"' +
        (o.role !== 'admin' ? ' checked' : '') +
        '>' +
        '<span><span class="inv-role-t">Usuario</span><span class="inv-role-d">Ve el fondo, carga gastos y aportes, y usa los métodos de pago de los miembros.</span></span></label>' +
        '<label class="inv-role"><input type="radio" name="inv-role" value="admin"' +
        (o.role === 'admin' ? ' checked' : '') +
        '>' +
        '<span><span class="inv-role-t">Admin</span><span class="inv-role-d">Todo lo anterior, y además invita, cambia roles, saca gente (incluso a ti) y puede borrar el fondo.</span></span></label>' +
        '</fieldset>' +
        '<div class="pmf-actions">' +
        (o.busy
          ? '<button type="submit" class="btn-primary text-sm btn-busy" disabled aria-busy="true"><span class="loading" aria-hidden="true"></span> Enviando…</button>'
          : '<button type="submit" class="btn-primary text-sm">Enviar invitación</button>') +
        '<button type="button" class="btn-secondary text-sm inv-cancel"' +
        (o.busy ? ' disabled' : '') +
        '>' +
        (o.sent ? 'Listo' : 'Cancelar') +
        '</button>' +
        '</div>' +
        '</form>'
      );
    }
    function invRow(i) {
      const s = INV_STATUS[i.status] || {
        cls: 'badge-dup',
        ico: '○',
        t: esc(i.status),
      };
      const by = i.invited_by_me ? 'invitaste tú' : 'invitó ' + esc(i.invited_by_name);
      const when =
        i.status === 'pending'
          ? 'vence el ' + fmtTs(i.expires_at)
          : i.status === 'expired'
            ? 'venció el ' + fmtTs(i.expires_at)
            : fmtTs(i.decided_at);
      const revokeBtn =
        i.status === 'pending'
          ? st.revoking === i.id
            ? '<button class="mini-btn warn inv-revoke" disabled aria-busy="true">Revocando…</button>'
            : '<button class="mini-btn warn inv-revoke" data-id="' +
              i.id +
              '" aria-label="' +
              (i.email_masked
                ? 'Revocar la invitación a ' + esc(i.email_masked)
                : 'Revocar esta invitación anterior, sin mail') +
              '">Revocar</button>'
          : '';
      return (
        '<li class="inv-row"><div class="inv-row-main">' +
        (i.email_masked
          ? '<div class="inv-email">' + esc(i.email_masked) + '</div>'
          : '<div class="inv-email is-legacy">Invitación anterior, sin mail</div>') +
        '<div class="inv-meta"><span class="badge ' +
        s.cls +
        '"><span aria-hidden="true">' +
        s.ico +
        '&nbsp;</span>' +
        s.t +
        '</span>' +
        '<span>como ' +
        (FUND_ROLE_LABEL[i.role] || FUND_ROLE_LABEL.member).toLowerCase() +
        '</span></div>' +
        '<div class="inv-when">' +
        when +
        ' · ' +
        by +
        '</div>' +
        '</div>' +
        revokeBtn +
        '</li>'
      );
    }
    function render(opts) {
      opts = opts || {};
      if (!st.members) {
        sub.innerHTML =
          head() +
          (st.phase === 'error'
            ? '<div class="pmf-error" role="alert"><span class="ico" aria-hidden="true">⚠️</span><div><span class="et">No pude traer los miembros</span>' +
              '<span class="ed">' +
              NET_ED +
              '</span><button class="pmf-retry">Reintentar</button></div></div>'
            : '<div class="card"><div class="state-loading" role="status" aria-live="polite"><span class="loading" aria-hidden="true"></span><span>Cargando miembros…</span></div></div>');
        const retry = sub.querySelector('.pmf-retry');
        if (retry) retry.addEventListener('click', () => load());
        return;
      }
      const admin = isAdmin();
      const soloAdmin = st.members.filter((m) => m.role === 'admin').length === 1;
      const list =
        '<section class="card mem-card" aria-labelledby="mem-title"><h4 class="mem-card-title" id="mem-title" tabindex="-1">Quién está</h4>' +
        (st.banner ? fundErrBox(st.banner.et, st.banner.ed, 'alert') : '') +
        '<ul class="mem-list">' +
        st.members.map((m) => memberItem(m, admin, soloAdmin)).join('') +
        '</ul>' +
        (admin ? '' : '<p class="mem-note">Sólo un admin puede invitar gente, cambiar roles o sacar a alguien.</p>') +
        '</section>';
      let rest = '';
      if (admin) {
        const inviteBlock = st.form
          ? inviteForm(st.form)
          : '<button class="btn-primary inv-open text-sm" aria-expanded="false" aria-controls="inv-form">+ Invitar por mail</button>';
        const sent =
          '<section class="card" aria-labelledby="inv-sent-title"><h4 class="inv-sent-title" id="inv-sent-title" tabindex="-1">Invitaciones enviadas</h4>' +
          '<p class="inv-sent-sub">Las pendientes y las de los últimos 30 días.</p>' +
          (st.invs.length
            ? '<ul class="inv-list">' + st.invs.map(invRow).join('') + '</ul>'
            : '<p class="inv-empty">Todavía no invitaste a nadie a este fondo.</p>') +
          (st.revokeOk != null
            ? '<p class="inv-empty inv-revoked" role="status" tabindex="-1">' +
              (st.revokeOk ? 'Revocaste la invitación a ' + esc(st.revokeOk) + '.' : 'Revocaste la invitación.') +
              ' Aunque ya tenga el mail, en Eximio no la va a ver.</p>'
            : '') +
          (st.revokeErr ? fundErrBox('No pude revocar la invitación', NET_ED, 'alert') : '') +
          '</section>';
        rest = inviteBlock + sent;
      }
      sub.innerHTML = head() + list + rest;
      wire(opts);
    }
    function wire(opts) {
      sub.querySelectorAll('.mem-manage').forEach((b) =>
        b.addEventListener('click', () => {
          const uid = Number(b.dataset.uid);
          const panel = document.getElementById(b.getAttribute('aria-controls'));
          const open = b.getAttribute('aria-expanded') !== 'true';
          b.setAttribute('aria-expanded', String(open));
          if (panel) panel.hidden = !open;
          if (open) st.open.add(uid);
          else st.open.delete(uid);
        }),
      );
      sub.querySelectorAll('.mem-role-btn').forEach((b) => b.addEventListener('click', () => onRoleBtn(b)));
      sub.querySelectorAll('.mem-remove').forEach((b) => b.addEventListener('click', () => onRemoveBtn(b)));
      sub
        .querySelectorAll('.inv-revoke[data-id]')
        .forEach((b) => b.addEventListener('click', () => onRevoke(Number(b.dataset.id))));
      const openBtn = sub.querySelector('.inv-open');
      if (openBtn)
        openBtn.addEventListener('click', () => {
          st.form = {
            email: '',
            role: 'member',
          };
          render({
            focusEmail: true,
          });
        });
      const form = sub.querySelector('#inv-form');
      if (form) {
        const emailEl = form.querySelector('#inv-email');
        const closeForm = () => {
          st.form = null;
          render();
          const o = sub.querySelector('.inv-open');
          if (o) o.focus();
        };
        form.querySelector('.pmf-close').addEventListener('click', closeForm);
        form.querySelector('.inv-cancel').addEventListener('click', closeForm);
        form.querySelectorAll('input[name="inv-role"]').forEach((r) =>
          r.addEventListener('change', () => {
            st.form.role = r.value;
          }),
        );
        emailEl.addEventListener('input', () => {
          st.form.email = emailEl.value;
          if (st.form.err && INVITE_ERR[st.form.err] && INVITE_ERR[st.form.err].field) {
            st.form.err = null;
            const fe = form.querySelector('#inv-email-err');
            fe.hidden = true;
            fe.lastElementChild.textContent = '';
            emailEl.removeAttribute('aria-invalid');
            emailEl.setAttribute('aria-describedby', 'inv-email-hint');
          }
        });
        form.addEventListener('submit', (ev) => {
          ev.preventDefault();
          submitInvite();
        });
        if (opts.focusEmail) emailEl.focus();
      }
      if (opts.focus) {
        const n = sub.querySelector(opts.focus);
        if (n)
          n.focus({
            preventScroll: false,
          });
      }
    }
    async function load(opts) {
      opts = opts || {};
      if (!opts.quiet) {
        st.phase = 'loading';
        st.members = null;
        render();
      }
      try {
        const wantInvs = isAdmin();
        const [members, invs] = await Promise.all([
          api('/budget-plans/' + plan.id + '/members'),
          wantInvs
            ? api('/budget-plans/' + plan.id + '/invitations').catch((e) => {
                if (e.httpStatus === 403) return null;
                throw e;
              })
            : Promise.resolve([]),
        ]);
        if (!members) return;
        const me = members.find((m) => m.is_me);
        if (me) plan.role = me.role;
        plan.member_count = members.length;
        st.members = sortMembers(members);
        let inv = invs;
        if (isAdmin() && !wantInvs) inv = await api('/budget-plans/' + plan.id + '/invitations').catch(() => []);
        st.invs = isAdmin() ? sortInvs(inv || []) : [];
        if (!isAdmin()) {
          st.form = null;
          st.open.clear();
        }
        st.phase = 'ready';
      } catch (e) {
        if (e.httpStatus === 404) {
          fondosGo('fondos', true);
          return;
        }
        if (opts.quiet && st.members) {
          st.banner = {
            et: 'No pude actualizar la lista',
            ed: NET_ED,
          };
          render(opts);
          return;
        }
        st.phase = 'error';
        st.members = null;
      }
      render(opts);
    }
    function memberById(uid) {
      return (st.members || []).find((m) => m.user_id === uid);
    }
    const nameOf = (m) => esc(m.display_name);
    async function changeRole(uid, role, ctl) {
      const m = memberById(uid);
      try {
        await api('/budget-plans/' + plan.id + '/members/' + uid, {
          method: 'PATCH',
          body: JSON.stringify({
            role,
          }),
        });
        if (ctl) ctl.close(false);
        st.busyUid = null;
        st.memErr = null;
        st.banner = null;
        await load({
          quiet: true,
          focus: '.mem-manage[data-uid="' + uid + '"]',
        });
        if (!sub.querySelector('.mem-manage[data-uid="' + uid + '"]')) {
          const t = sub.querySelector('#mem-title');
          if (t) t.focus();
        }
      } catch (e) {
        const code = errCode(e);
        if (ctl && !code && e.httpStatus !== 404 && e.httpStatus !== 403) {
          ctl.fail('No pude cambiar el rol', NET_ED);
          return;
        }
        if (ctl) ctl.close(false);
        st.busyUid = null;
        if (code === 'last_admin') {
          st.memErr =
            m && m.is_me
              ? {
                  uid,
                  et: 'Eres el único admin',
                  ed: 'Haz admin a otra persona antes de pasarte a usuario. El fondo no puede quedar sin admin.',
                }
              : {
                  uid,
                  et: 'El fondo no puede quedar sin admin',
                  ed: 'Haz admin a otra persona primero.',
                };
          st.open.add(uid);
          render({
            focus: '.mem-manage[data-uid="' + uid + '"]',
          });
        } else if (code === 'not_admin') {
          st.banner = NOT_ADMIN_ERR;
          st.memErr = null;
          await load({
            quiet: true,
            focus: '#mem-title',
          });
        } else if (e.httpStatus === 404) {
          await load({
            quiet: true,
            focus: '#mem-title',
          });
        } else {
          st.memErr = {
            uid,
            et: 'No pude cambiar el rol',
            ed: NET_ED,
          };
          st.open.add(uid);
          render({
            focus: '.mem-manage[data-uid="' + uid + '"]',
          });
        }
      }
    }
    function onRoleBtn(b) {
      const uid = Number(b.dataset.uid);
      const role = b.dataset.role;
      const m = memberById(uid);
      if (!m) return;
      st.memErr = null;
      if (m.is_me) {
        openConfirmSheet({
          opener: b,
          title: '¿Dejar de ser admin de ' + esc(plan.name) + '?',
          body:
            '<ul class="cfs-list">' +
            cfsLi('✅', 'Sigues en el fondo y puedes cargar gastos y aportes.') +
            cfsLi('🔒', 'Ya no vas a poder invitar gente, cambiar roles, sacar a nadie ni revocar invitaciones.') +
            cfsLi('↩️', 'Para volver a ser admin, te tiene que nombrar otro admin.') +
            '</ul>',
          actions: [
            {
              label: 'Pasarme a usuario',
              cls: 'primary',
              busyLabel: 'Cambiando rol…',
              run: (ctl) => changeRole(uid, 'member', ctl),
            },
            {
              label: 'Cancelar',
              cancel: true,
            },
          ],
        });
      } else if (role === 'admin') {
        openConfirmSheet({
          opener: b,
          title: '¿Hacer admin a ' + nameOf(m) + '?',
          body:
            '<p>Va a poder hacer lo mismo que tú:</p><ul class="cfs-list">' +
            cfsLi('✉️', 'Invitar gente y revocar invitaciones.') +
            cfsLi('🔁', 'Cambiar roles y sacar a cualquiera, <b>incluso a ti</b>.') +
            cfsLi('🗑️', 'Borrar el fondo, si está vacío.') +
            '</ul>',
          actions: [
            {
              label: 'Hacer admin',
              cls: 'primary',
              busyLabel: 'Cambiando rol…',
              run: (ctl) => changeRole(uid, 'admin', ctl),
            },
            {
              label: 'Cancelar',
              cancel: true,
            },
          ],
        });
      } else {
        st.busyUid = uid;
        render();
        const g = sub.querySelector('.mem-manage[data-uid="' + uid + '"]');
        if (g) g.focus();
        changeRole(uid, 'member', null);
      }
    }
    function onRemoveBtn(b) {
      const uid = Number(b.dataset.uid);
      const m = memberById(uid);
      if (!m) return;
      st.memErr = null;
      openConfirmSheet({
        opener: b,
        title: '¿Sacar a ' + nameOf(m) + ' de ' + esc(plan.name) + '?',
        body:
          '<ul class="cfs-list">' +
          cfsLi('🚫', 'Deja de ver el fondo y no puede cargar nada más acá.') +
          cfsLi('🧾', 'Sus gastos y aportes ya cargados <b>quedan en el fondo</b>. El saldo no cambia.') +
          (plan.type !== 'proyecto'
            ? cfsLi('✂️', 'Se borra lo que tenía planificado repartir de sus ingresos a este fondo.')
            : '') +
          cfsLi('↩️', 'Si te arrepientes, la puedes volver a invitar por mail.') +
          '</ul>',
        actions: [
          {
            label: 'Sacar del fondo',
            cls: 'danger-primary',
            busyLabel: 'Sacando…',
            run: async (ctl) => {
              try {
                await api('/budget-plans/' + plan.id + '/members/' + uid, {
                  method: 'DELETE',
                });
                ctl.close(false);
                st.open.delete(uid);
                st.banner = null;
                await load({
                  quiet: true,
                  focus: '#mem-title',
                });
              } catch (e) {
                const code = errCode(e);
                if (!code && e.httpStatus !== 404 && e.httpStatus !== 403) {
                  ctl.fail('No pude sacar a ' + nameOf(m) + ' del fondo', NET_ED);
                  return;
                }
                ctl.close(false);
                if (code === 'last_admin') {
                  st.memErr = {
                    uid,
                    et: 'El fondo no puede quedar sin admin',
                    ed: 'Haz admin a otra persona primero.',
                  };
                  st.open.add(uid);
                  render({
                    focus: '.mem-manage[data-uid="' + uid + '"]',
                  });
                } else if (code === 'not_admin') {
                  st.banner = NOT_ADMIN_ERR;
                  await load({
                    quiet: true,
                    focus: '#mem-title',
                  });
                } else {
                  await load({
                    quiet: true,
                    focus: '#mem-title',
                  });
                }
              }
            },
          },
          {
            label: 'Cancelar',
            cancel: true,
          },
        ],
      });
    }
    async function submitInvite() {
      const form = sub.querySelector('#inv-form');
      const emailEl = form.querySelector('#inv-email');
      const checked = form.querySelector('input[name="inv-role"]:checked');
      st.form.email = emailEl.value;
      st.form.role = checked ? checked.value : 'member';
      st.form.ok = null;
      const v = emailEl.value.trim();
      if (!v) {
        st.form.err = 'empty';
        render({
          focusEmail: true,
        });
        return;
      }
      if (!/^[^\s@]+@[^\s@]+$/.test(v)) {
        st.form.err = 'invalid_email';
        render({
          focusEmail: true,
        });
        return;
      }
      st.form.err = null;
      st.form.busy = true;
      render();
      try {
        const r = await api('/budget-plans/' + plan.id + '/invitations', {
          method: 'POST',
          body: JSON.stringify({
            email: v,
            role: st.form.role,
          }),
        });
        if (!r) return;
        st.form = {
          email: '',
          role: 'member',
          ok: {
            email: v,
            expires_at: r.expires_at,
          },
          sent: true,
        };
        const invs = await api('/budget-plans/' + plan.id + '/invitations').catch(() => null);
        if (Array.isArray(invs)) st.invs = sortInvs(invs);
        render({
          focusEmail: true,
        });
      } catch (e) {
        if (e && e.httpStatus === 404) {
          fondosGo('fondos', true);
          return;
        }
        const code = errCode(e);
        st.form.busy = false;
        st.form.err = INVITE_ERR[code] ? code : 'network';
        render({
          focusEmail: true,
        });
      }
    }
    async function onRevoke(id) {
      const inv = st.invs.find((i) => i.id === id);
      st.revoking = id;
      st.revokeOk = null;
      st.revokeErr = false;
      if (st.form) {
        st.form.ok = null;
      }
      render();
      try {
        await api('/budget-plans/' + plan.id + '/invitations/' + id, {
          method: 'DELETE',
        });
        st.revokeOk = inv && inv.email_masked ? inv.email_masked : '';
      } catch (e) {
        const code = errCode(e);
        if (code === 'not_admin') st.banner = NOT_ADMIN_ERR;
        else if (code !== 'not_pending' && e.httpStatus !== 404) st.revokeErr = true;
      }
      st.revoking = null;
      if (st.banner) {
        await load({
          quiet: true,
          focus: '#mem-title',
        });
        return;
      }
      const invs = await api('/budget-plans/' + plan.id + '/invitations').catch(() => null);
      if (Array.isArray(invs)) st.invs = sortInvs(invs);
      render({
        focus: st.revokeOk != null ? '.inv-revoked' : '#inv-sent-title',
      });
    }
    await load();
  }
  async function loadRecurringAportes(ctx) {
    const sub = el.querySelector('#sub');
    const plan = ctx.plan;
    sub.innerHTML = '<div class="flex justify-center py-4"><div class="loading"></div></div>';
    const d = await api('/dashboard/fund/' + plan.id);
    const contributors = d.contributors || [];
    const anyAporte = contributors.some((c) => c.total_ars > 0);
    sub.innerHTML =
      fondoHead(esc(plan.name), 'Aportes', 'fondos/' + plan.id) +
      '<div class="text-xs mb-3" style="color:var(--muted)">Cuánto del ingreso de cada uno se reparte a este fondo (planificado). Se edita en Más → Ingresos.</div>' +
      '<div class="card mb-3"><div class="text-sm font-semibold mb-2">Aportes por miembro</div>' +
      (anyAporte
        ? contributors
            .map(
              (c) =>
                '<div class="flex justify-between text-sm py-1 border-b last:border-b-0" style="border-color:var(--border)"><span>' +
                esc(c.display_name) +
                '</span><span class="font-semibold">' +
                fmt(c.total_ars) +
                '</span></div>',
            )
            .join('')
        : '<div class="text-xs py-1" style="color:var(--muted)">Todavía nadie aportó a este fondo</div>') +
      '<div class="flex justify-between text-sm py-1 mt-1" style="color:var(--green)"><span class="font-semibold">Total</span><span class="font-bold">' +
      fmt(d.presupuesto_ars) +
      '</span></div>' +
      '</div>';
  }
  async function loadProjectFund(planId) {
    const sub = el.querySelector('#sub');
    sub.innerHTML = fundSpinner;
    const TRASH =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
    async function renderFund(focusSel) {
      let d, contribs, plans;
      try {
        [d, contribs, plans] = await Promise.all([
          api('/dashboard/fund/' + planId),
          api('/contributions?plan_id=' + planId),
          api('/budget-plans'),
        ]);
      } catch (e) {
        if (isReauthError(e)) return;
        if (e && (e.httpStatus === 404 || e.httpStatus === 403)) {
          fondosGo('fondos', true);
          return;
        }
        sub.innerHTML =
          fondoHead('Fondos', 'Aportes', 'fondos') +
          '<div class="pmf-error" role="alert"><span class="ico" aria-hidden="true">⚠️</span><div><span class="et">No pude traer los aportes</span>' +
          '<span class="ed">' +
          NET_ED +
          '</span><button type="button" class="pmf-retry">Reintentar</button></div></div>';
        sub.querySelector('.pmf-retry').addEventListener('click', function () {
          renderFund();
        });
        return;
      }
      const plan = (plans || []).find((p) => p.id === planId) || d.plan;
      const isOwner = plan && plan.role === 'admin';
      const name = esc(d.plan.name);
      sub.innerHTML =
        fondoHead(name, 'Aportes', 'fondos/' + planId) +
        '<section class="card fd-sum" aria-labelledby="ap-sum-t"><div class="fd-sum-head"><h2 id="ap-sum-t">Del proyecto</h2></div>' +
        '<div class="fd-tiles">' +
        '<div class="fd-tile"><span class="fd-tile-lab">Aportado</span><span class="fd-tile-val">' +
        fmt(d.aportado_ars) +
        '</span></div>' +
        '<div class="fd-tile"><span class="fd-tile-lab">Gastado</span><span class="fd-tile-val">' +
        fmt(d.gastado_ars) +
        '</span></div>' +
        '<div class="fd-tile"><span class="fd-tile-lab">Disponible</span><span class="fd-tile-val" style="color:' +
        (d.disponible_ars < 0 ? 'var(--badge-danger-fg)' : 'var(--badge-success-fg)') +
        '">' +
        fmtSigned(d.disponible_ars) +
        '</span>' +
        (d.disponible_ars < 0 ? '<span class="fd-amt-flag">Sin saldo</span>' : '') +
        '</div>' +
        '</div></section>' +
        '<div class="card mb-3"><div class="text-sm font-semibold mb-2">Quién aportó cuánto</div>' +
        ((d.contributors || [])
          .map(
            (c) =>
              '<div class="flex justify-between text-sm py-1 border-b last:border-b-0" style="border-color:var(--border)"><span>' +
              esc(c.display_name) +
              '</span><span class="font-semibold">' +
              fmt(c.total_ars) +
              '</span></div>',
          )
          .join('') || '<div class="text-xs py-1" style="color:var(--muted)">Todavía no hay aportes</div>') +
        '</div>' +
        '<section class="card mb-3" aria-labelledby="ap-list-t"><h2 id="ap-list-t" class="text-sm font-semibold mb-1">Aportes</h2>' +
        ((contribs || []).length
          ? '<ul class="ct-list">' +
            contribs
              .map(function (c) {
                const when = fmtDate(c.date) + (c.note ? ' · ' + esc(c.note) : '');
                const canDel = c.created_by === state.user.id || isOwner;
                return (
                  '<li class="ct-row"><span class="ct-who">' +
                  esc(c.display_name) +
                  '<span class="ct-when">' +
                  when +
                  '</span></span>' +
                  '<span class="ct-amt">' +
                  fmt(c.amount_ars) +
                  '</span>' +
                  (canDel
                    ? '<button type="button" class="ct-del" data-id="' +
                      c.id +
                      '" aria-label="Borrar el aporte de ' +
                      esc(c.display_name) +
                      ' del ' +
                      fmtDate(c.date) +
                      ' por ' +
                      fmt(c.amount_ars) +
                      '">' +
                      TRASH +
                      '</button>'
                    : '<span aria-hidden="true"></span>') +
                  '</li>'
                );
              })
              .join('') +
            '</ul>'
          : '<div class="text-xs py-1" style="color:var(--muted)">Sin aportes registrados</div>') +
        '</section>' +
        '<section class="card" aria-labelledby="ap-add-t"><h2 id="ap-add-t" class="text-sm font-semibold mb-2">Agregar un aporte</h2><div class="space-y-2">' +
        (isOwner
          ? '<label class="xs-lab" for="contrib-user">Quién aporta</label><select id="contrib-user" class="input-field"></select>'
          : '') +
        '<label class="xs-lab" for="contrib-amt">Monto</label>' +
        '<input id="contrib-amt" class="input-field" type="text" inputmode="decimal" placeholder="0">' +
        '<label class="xs-lab" for="contrib-date">Fecha</label>' +
        '<input id="contrib-date" class="input-field" type="date" value="' +
        today() +
        '">' +
        '<label class="xs-lab" for="contrib-note">Nota (opcional)</label>' +
        '<input id="contrib-note" class="input-field" placeholder="Ej.: aguinaldo" type="text">' +
        '<button type="button" id="contrib-add" class="btn-primary w-full" style="min-height:48px">Agregar aporte</button>' +
        '<div id="contrib-err" class="xs-err" role="alert" hidden></div>' +
        '</div></section>';
      const selEl = sub.querySelector('#contrib-user');
      if (selEl) {
        const known = {};
        (d.contributors || []).forEach((c) => {
          known[c.user_id] = c.display_name;
        });
        known[state.user.id] = state.user.displayName || state.user.username;
        selEl.innerHTML = Object.keys(known)
          .map(
            (uid) =>
              '<option value="' +
              uid +
              '"' +
              (Number(uid) === state.user.id ? ' selected' : '') +
              '>' +
              esc(known[uid]) +
              '</option>',
          )
          .join('');
      }
      const errEl = sub.querySelector('#contrib-err');
      const showErr = (t) => {
        errEl.textContent = t;
        errEl.hidden = !t;
      };
      sub.querySelector('#contrib-add').addEventListener('click', async () => {
        const amount_ars = parseAmountInput(sub.querySelector('#contrib-amt').value);
        const date = sub.querySelector('#contrib-date').value;
        showErr('');
        if (!(amount_ars > 0)) {
          showErr('Escribe cuánto aportas.');
          sub.querySelector('#contrib-amt').focus();
          return;
        }
        const body = {
          budget_plan_id: planId,
          amount_ars,
          date,
          note: sub.querySelector('#contrib-note').value || null,
        };
        const userSel = sub.querySelector('#contrib-user');
        if (userSel && userSel.value) body.user_id = Number(userSel.value);
        try {
          await api('/contributions', {
            method: 'POST',
            body: JSON.stringify(body),
          });
          await renderFund();
        } catch (e) {
          if (!isReauthError(e))
            showErr(e.httpStatus && e.httpStatus < 500 ? e.message : 'No pude agregar el aporte. ' + NET_ED);
        }
      });
      sub.querySelectorAll('.ct-del').forEach((b) =>
        b.addEventListener('click', () => {
          const c = (contribs || []).find((x) => String(x.id) === b.dataset.id);
          if (!c) return;
          const after = Number(d.disponible_ars) - Number(c.amount_ars);
          openConfirmSheet({
            opener: b,
            title: '¿Borrar este aporte?',
            body:
              '<p>Aporte de <strong>' +
              esc(c.display_name) +
              '</strong> del ' +
              fmtDate(c.date) +
              ' por <strong>' +
              fmt(c.amount_ars) +
              '</strong>' +
              (c.note ? ' (' + esc(c.note) + ')' : '') +
              '.</p>' +
              '<ul class="cfs-list">' +
              cfsLi('📉', 'El disponible del proyecto baja a ' + fmtSigned(after) + '.') +
              cfsLi('⚠️', '<b>No se puede deshacer.</b>') +
              '</ul>',
            actions: [
              {
                label: 'Borrar aporte',
                cls: 'danger-primary',
                busyLabel: 'Borrando…',
                run: async (ctl) => {
                  try {
                    await api('/contributions/' + c.id, {
                      method: 'DELETE',
                    });
                  } catch (e) {
                    if (e.httpStatus !== 404) {
                      ctl.fail('No pude borrar el aporte', NET_ED);
                      return;
                    }
                  }
                  ctl.close(false);
                  await renderFund();
                  const t = sub.querySelector('#ap-list-t');
                  if (t) {
                    t.setAttribute('tabindex', '-1');
                    t.focus();
                  }
                },
              },
              {
                label: 'Cancelar',
                cancel: true,
              },
            ],
          });
        }),
      );
    }
    await renderFund();
  }
  function fondoHead(crumb, title, backPath) {
    return (
      '<div class="pg-head"><a class="more-back-btn" href="#' +
      (backPath === 'more' ? '' : backPath) +
      '" data-fgo="' +
      backPath +
      '" aria-label="Volver a ' +
      crumb +
      '">←</a>' +
      '<div class="pg-head-txt"><span class="pg-crumb">' +
      crumb +
      '</span><h1 class="pg-title" tabindex="-1">' +
      title +
      '</h1></div></div>'
    );
  }
  const CHEV = '<svg class="fd-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  function loadingHtml(t) {
    return (
      '<div class="card"><div class="state-loading" role="status" aria-live="polite"><span class="loading" aria-hidden="true"></span><span>' +
      t +
      '</span></div></div>'
    );
  }
  function errorHtml(et) {
    return (
      '<div class="pmf-error" role="alert"><span class="ico" aria-hidden="true">⚠️</span><div><span class="et">' +
      et +
      '</span>' +
      '<span class="ed">' +
      NET_ED +
      '</span><button type="button" class="pmf-retry" data-fretry>Reintentar</button></div></div>'
    );
  }
  function wireRetry(fn) {
    const b = root.querySelector('[data-fretry]');
    if (b) b.addEventListener('click', fn);
  }
  const now = thisMonth();
  const monthLabel = MONTHS_FULL[now.month - 1] + ' ' + now.year;
  const shortDate = (d) =>
    d ? Number(d.slice(8, 10)) + ' ' + MONTHS_SHORT[Number(d.slice(5, 7)) - 1].toLowerCase() + ' ' + d.slice(0, 4) : '';
  function amtHtml(n) {
    if (n == null || !Number.isFinite(Number(n))) return '<span class="fd-amt-val">—</span>';
    const neg = Number(n) < 0;
    return (
      '<span class="fd-amt-val' +
      (neg ? ' is-neg' : '') +
      '">' +
      fmtSigned(n) +
      '</span>' +
      (neg ? '<span class="fd-amt-flag">Sin saldo</span>' : '')
    );
  }
  function amtAria(n) {
    if (n == null || !Number.isFinite(Number(n))) return 'disponible sin datos';
    return 'disponible ' + fmtSigned(n) + (Number(n) < 0 ? ', sin saldo' : '');
  }
  function tilesHtml(rows) {
    return (
      '<div class="fd-tiles">' +
      rows
        .map(function (r, i) {
          const last = i === rows.length - 1;
          const neg = last && Number(r[1]) < 0;
          return (
            '<div class="fd-tile"><span class="fd-tile-lab">' +
            r[0] +
            '</span>' +
            '<span class="fd-tile-val"' +
            (last ? ' style="color:' + (neg ? 'var(--badge-danger-fg)' : 'var(--badge-success-fg)') + '"' : '') +
            '>' +
            (r[1] == null ? '—' : last ? fmtSigned(r[1]) : fmt(r[1])) +
            '</span>' +
            (neg ? '<span class="fd-amt-flag">Sin saldo</span>' : '') +
            '</div>'
          );
        })
        .join('') +
      '</div>'
    );
  }
  function sumCardHtml(title, rows, homeSeg) {
    return (
      '<section class="card fd-sum" aria-labelledby="fd-sum-t"><div class="fd-sum-head"><h2 id="fd-sum-t">' +
      title +
      '</h2>' +
      (homeSeg !== undefined ? '<a href="#inicio" data-fhome="' + homeSeg + '">Ver en Inicio ›</a>' : '') +
      '</div>' +
      (rows ? tilesHtml(rows) : errorHtml('No pude traer los números del mes')) +
      '</section>'
    );
  }
  function wireHome(onRetry) {
    const a = root.querySelector('[data-fhome]');
    if (a)
      a.addEventListener('click', function (e) {
        e.preventDefault();
        const seg = a.getAttribute('data-fhome');
        navigateTo('home', {
          txFilters: {
            month: now.month,
            year: now.year,
            plan_id: seg === 'none' ? 'none' : Number(seg),
          },
        });
      });
    if (onRetry) wireRetry(onRetry);
  }
  function rowHtml(ico, t, d, path) {
    return (
      '<a class="fd-row" href="#' +
      path +
      '" data-fgo="' +
      path +
      '"><span class="ico" aria-hidden="true">' +
      ico +
      '</span>' +
      '<span class="fd-row-txt"><span class="fd-row-t">' +
      t +
      '</span><span class="fd-row-d">' +
      d +
      '</span></span>' +
      CHEV +
      '</a>'
    );
  }
  const segSummary = (seg) =>
    api('/dashboard/summary?month=' + now.month + '&year=' + now.year + '&plan_id=' + seg)
      .then(function (s) {
        return s
          ? [
              ['Ingresos', s.presupuesto_ars],
              ['Gastado', s.totals ? s.totals.total_ars : s.gastado_ars],
              ['Disponible', s.disponible_ars],
            ]
          : null;
      })
      .catch(function () {
        return null;
      });
  const projSummary = (id) =>
    api('/dashboard/fund/' + id)
      .then(function (d) {
        return d
          ? [
              ['Aportado', d.aportado_ars],
              ['Gastado', d.gastado_ars],
              ['Disponible', d.disponible_ars],
            ]
          : null;
      })
      .catch(function () {
        return null;
      });
  async function renderList() {
    root.innerHTML = fondoHead('Más', 'Fondos', 'more') + loadingHtml('Cargando tus fondos…');
    afterPaint();
    let plans, sum;
    try {
      [plans, sum] = await Promise.all([
        api('/budget-plans'),
        api('/dashboard/summary?month=' + now.month + '&year=' + now.year).catch(function () {
          return null;
        }),
      ]);
    } catch (e) {
      if (isReauthError(e)) return;
      root.innerHTML = fondoHead('Más', 'Fondos', 'more') + errorHtml('No pude traer tus fondos');
      wireRetry(renderList);
      return;
    }
    plans = plans || [];
    const seg = {};
    ((sum && sum.breakdown_by_segment) || []).forEach(function (r) {
      seg[r.plan_id == null ? 'none' : r.plan_id] = r.disponible_ars;
    });
    const projects = plans.filter(function (p) {
      return p.type === 'proyecto';
    });
    const projDisp = {};
    await Promise.all(
      projects.map(function (p) {
        return api('/dashboard/fund/' + p.id)
          .then(function (d) {
            projDisp[p.id] = d ? d.disponible_ars : null;
          })
          .catch(function () {
            projDisp[p.id] = null;
          });
      }),
    );
    function card(o) {
      return (
        '<a class="fd-card" href="#' +
        o.path +
        '" data-fgo="' +
        o.path +
        '" aria-label="' +
        o.aria +
        '">' +
        '<span class="fd-main"><span class="fd-name">' +
        o.nameHtml +
        '</span><span class="fd-meta" style="display:block">' +
        o.meta +
        '</span></span>' +
        '<span class="fd-amt"><span class="fd-amt-lab">' +
        o.lab +
        '</span>' +
        amtHtml(o.amt) +
        '</span>' +
        CHEV +
        '</a>'
      );
    }
    const personalMeta = 'Sólo tuyo · recibe lo que no va a otro fondo';
    const cards = [
      card({
        path: 'fondos/personal',
        nameHtml: 'Personal',
        meta: personalMeta,
        lab: 'Disponible',
        amt: sum ? seg.none : null,
        aria: 'Personal, sólo tuyo, ' + amtAria(sum ? seg.none : null),
      }),
    ];
    plans
      .filter(function (p) {
        return p.type !== 'proyecto';
      })
      .concat(projects)
      .forEach(function (p) {
        const isProj = p.type === 'proyecto';
        const members = fundPlural(Number(p.member_count) || 0, 'miembro', 'miembros');
        const meta =
          (isProj ? 'Proyecto' + (p.end_date ? ' hasta el ' + shortDate(p.end_date) : '') : 'Mensual') +
          ' · ' +
          members;
        const amt = isProj ? projDisp[p.id] : sum ? seg[p.id] : null;
        cards.push(
          card({
            path: 'fondos/' + p.id,
            nameHtml: esc(p.name),
            meta: meta,
            lab: isProj ? 'Disponible total' : 'Disponible',
            amt: amt,
            aria: esc(p.name) + ', ' + (isProj ? 'proyecto' : 'mensual') + ', ' + members + ', ' + amtAria(amt),
          }),
        );
      });
    root.innerHTML =
      fondoHead('Más', 'Fondos', 'more') +
      '<div class="more-group-title">Tus fondos · ' +
      monthLabel.toLowerCase() +
      '</div>' +
      '<div class="fd-list">' +
      cards.join('') +
      '</div>' +
      '<button type="button" class="btn-secondary fd-new" id="fd-new">+ Crear un fondo</button>' +
      '<p class="fd-note">Global no es un fondo: es la suma de todos y se ve en Inicio.</p>';
    const nb = root.querySelector('#fd-new');
    nb.addEventListener('click', function () {
      openCreateFundSheet(nb);
    });
    afterPaint();
  }
  function openCreateFundSheet(opener) {
    const prev = document.getElementById('nf-overlay');
    if (prev) prev.remove();
    const ov = document.createElement('div');
    ov.id = 'nf-overlay';
    ov.className = 'modal-overlay';
    ov.innerHTML =
      '<div class="modal-sheet xs" role="dialog" aria-modal="true" aria-labelledby="nf-t">' +
      '<div class="sheet-grab" aria-hidden="true"></div>' +
      '<div class="sheet-head"><div class="sheet-title" id="nf-t">Crear un fondo</div>' +
      '<button type="button" class="sheet-close" id="nf-close" aria-label="Cerrar">&times;</button></div>' +
      '<div class="xs-field"><label class="xs-lab" for="nf-name">Nombre</label>' +
      '<input id="nf-name" class="input-field" type="text" maxlength="60" autocomplete="off" placeholder="Ej.: Casa, Cancún 2027" aria-describedby="nf-name-err">' +
      xsErrHtml('nf-name-err') +
      '</div>' +
      '<fieldset class="xs-field"><legend class="xs-lab">Tipo</legend><div class="xs-opts">' +
      '<label class="xs-opt"><input type="radio" name="nf-type" value="recurrente" checked><span>Mensual<small>Se renueva cada mes</small></span></label>' +
      '<label class="xs-opt"><input type="radio" name="nf-type" value="proyecto"><span>Proyecto<small>Con fecha de inicio y fin</small></span></label>' +
      '</div></fieldset>' +
      '<div id="nf-dates" class="sheet-ctx-grid" hidden>' +
      '<div class="sheet-f"><label for="nf-start">Desde</label><input id="nf-start" class="input-field" type="date" value="' +
      today() +
      '"></div>' +
      '<div class="sheet-f"><label for="nf-end">Hasta</label><input id="nf-end" class="input-field" type="date" aria-describedby="nf-end-err"></div>' +
      '<div style="grid-column:1 / -1">' +
      xsErrHtml('nf-end-err') +
      '</div>' +
      '</div>' +
      '<p class="fd-note" style="margin:0">Quedas como admin. Para sumar gente, entra al fondo → Miembros e invita por mail.</p>' +
      '<div id="nf-form-err" class="xs-form-err" hidden></div>' +
      '<div class="sheet-actions xs-actions"><button type="button" class="btn-primary" id="nf-save">Crear fondo</button>' +
      '<button type="button" class="btn-secondary" id="nf-cancel">Cancelar</button></div>' +
      '</div>';
    document.body.appendChild(ov);
    const $ = (s) => ov.querySelector(s);
    const release = xsWireViewport(ov);
    let busy = false;
    function close() {
      release();
      ov.remove();
      if (opener && document.contains(opener)) opener.focus();
    }
    $('#nf-close').addEventListener('click', function () {
      if (!busy) close();
    });
    $('#nf-cancel').addEventListener('click', function () {
      if (!busy) close();
    });
    ov.addEventListener('click', function (e) {
      if (e.target === ov && !busy) close();
    });
    ov.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !busy) close();
    });
    ov.querySelectorAll('input[name="nf-type"]').forEach(function (r) {
      r.addEventListener('change', function () {
        $('#nf-dates').hidden = xsTypeOf() !== 'proyecto';
      });
    });
    function xsTypeOf() {
      const c = ov.querySelector('input[name="nf-type"]:checked');
      return c ? c.value : 'recurrente';
    }
    $('#nf-name').addEventListener('input', function () {
      xsFieldErr(ov, 'nf', 'name', '');
    });
    $('#nf-end').addEventListener('change', function () {
      xsFieldErr(ov, 'nf', 'end', '');
    });
    $('#nf-name').focus();
    $('#nf-save').addEventListener('click', async function () {
      if (busy) return;
      const name = $('#nf-name').value.trim();
      const type = xsTypeOf();
      xsFieldErr(ov, 'nf', 'name', '');
      xsFieldErr(ov, 'nf', 'end', '');
      $('#nf-form-err').hidden = true;
      if (!name) {
        xsFieldErr(ov, 'nf', 'name', 'Escribe el nombre del fondo.');
        $('#nf-name').focus();
        return;
      }
      const body = {
        name: name,
        type: type,
      };
      if (type === 'proyecto') {
        body.start_date = $('#nf-start').value;
        body.end_date = $('#nf-end').value;
        if (!body.start_date || !body.end_date || body.end_date < body.start_date) {
          xsFieldErr(ov, 'nf', 'end', 'Elige desde y hasta cuándo va el proyecto.');
          $('#nf-end').focus();
          return;
        }
      }
      busy = true;
      const btn = $('#nf-save');
      btn.disabled = true;
      btn.textContent = 'Creando…';
      try {
        const created = await api('/budget-plans', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        close();
        if (created && created.id) fondosGo('fondos/' + created.id);
        else renderList();
      } catch (e) {
        busy = false;
        btn.disabled = false;
        btn.textContent = 'Crear fondo';
        if (isReauthError(e)) return;
        const box = $('#nf-form-err');
        box.innerHTML = fundErrBox(
          'No pude crear el fondo',
          e && e.httpStatus && e.httpStatus < 500 && e.message ? esc(e.message) : NET_ED,
          'alert',
        );
        box.hidden = false;
      }
    });
  }
  async function renderPersonal() {
    const head =
      fondoHead('Fondos', 'Personal', 'fondos') +
      '<div class="fm-sub"><span>Sólo tuyo · recibe todo gasto e ingreso que no va a otro fondo</span></div>';
    root.innerHTML = head + loadingHtml('Cargando Personal…');
    afterPaint();
    const rows = await segSummary('none');
    root.innerHTML = head + sumCardHtml(monthLabel, rows, 'none') + personalExtraHtml();
    wireHome(renderPersonal);
    wirePersonalExtra();
    afterPaint();
  }
  function personalExtraHtml() {
    return '<div class="more-group-title">Configurar</div><div class="fd-rows">' + rrRowHtml('personal') + '</div>';
  }
  function wirePersonalExtra() {
    fillRrCount('none');
  }
  async function renderFund(plan) {
    const isProj = plan.type === 'proyecto';
    const isAdmin = plan.role === 'admin';
    const ctx = {
      plan: plan,
      onBack: function () {
        fondosGo('fondos/' + plan.id);
      },
    };
    const head =
      fondoHead('Fondos', esc(plan.name), 'fondos') +
      '<div class="fm-sub"><span>' +
      (isProj ? 'Fondo de proyecto' : 'Fondo mensual') +
      '</span>' +
      (isProj && plan.start_date
        ? '<span aria-hidden="true">·</span><span>' +
          fmtDate(plan.start_date) +
          ' → ' +
          fmtDate(plan.end_date) +
          '</span>'
        : '') +
      '<span aria-hidden="true">·</span><span>Eres ' +
      (isAdmin ? 'admin' : 'usuario') +
      '</span></div>';
    root.innerHTML = head + loadingHtml('Cargando el fondo…');
    afterPaint();
    const rows = isProj ? await projSummary(plan.id) : await segSummary(plan.id);
    const members =
      fundPlural(Number(plan.member_count) || 0, 'miembro', 'miembros') + (isAdmin ? ' · invita a alguien' : '');
    root.innerHTML =
      head +
      sumCardHtml(isProj ? 'Del proyecto' : monthLabel, rows, String(plan.id)) +
      '<div class="more-group-title">Configurar</div><div class="fd-rows">' +
      fundExtraRowsHtml(plan) +
      rowHtml('👥', 'Miembros', members, 'fondos/' + plan.id + '/miembros') +
      rowHtml(
        '🤝',
        'Aportes',
        isProj ? 'Dinero real aportado al proyecto' : 'Cuánto reparte cada miembro',
        'fondos/' + plan.id + '/aportes',
      ) +
      '</div>' +
      '<section class="fz" aria-labelledby="fz-title"><h2 id="fz-title" class="more-group-title">Salir o borrar</h2>' +
      '<button type="button" class="fz-btn fz-leave"><span class="fz-ico" aria-hidden="true">🚪</span><span><span class="fz-t">Salir del fondo</span>' +
      '<span class="fz-d">Dejas de verlo. Lo que cargaste queda en el fondo.</span></span></button>' +
      (isAdmin
        ? '<button type="button" class="fz-btn danger fz-delete"><span class="fz-ico" aria-hidden="true">🗑️</span><span><span class="fz-t">Borrar el fondo</span>' +
          '<span class="fz-d">Sólo si no tiene gastos, ingresos ni aportes.</span></span></button>'
        : '') +
      '</section>';
    wireHome(function () {
      renderFund(plan);
    });
    if (!isProj) fillRrCount(String(plan.id));
    const leaveBtn = root.querySelector('.fz-leave');
    leaveBtn.addEventListener('click', function () {
      openLeaveFlow(ctx, leaveBtn);
    });
    const delBtn = root.querySelector('.fz-delete');
    if (delBtn)
      delBtn.addEventListener('click', function () {
        openDeleteSheet(ctx, delBtn);
      });
    afterPaint();
  }
  function fundExtraRowsHtml(plan) {
    return plan.type === 'proyecto' ? '' : rrRowHtml(String(plan.id));
  }
  function renderMissing() {
    root.innerHTML =
      fondoHead('Fondos', 'Fondo', 'fondos') +
      '<div class="pmf-error" role="alert"><span class="ico" aria-hidden="true">⚠️</span><div><span class="et">Ese fondo ya no está entre los tuyos</span>' +
      '<span class="ed">Puede que te hayan sacado o que lo hayan borrado.</span>' +
      '<a class="pmf-retry" href="#fondos" data-fgo="fondos">Ver tus fondos</a></div></div>';
    afterPaint();
  }
  const RR_CHIP = {
    activa: '<span class="rr-chip on"><span aria-hidden="true">●</span>Activa</span>',
    pausada: '<span class="rr-chip paused"><span aria-hidden="true">⏸</span>Pausada</span>',
    cerrada: '<span class="rr-chip off"><span aria-hidden="true">■</span>Terminada</span>',
  };
  const RR_TXT = {
    activa: 'Activa',
    pausada: 'Pausada',
    cerrada: 'Terminada',
  };
  const nowP = today().slice(0, 7);
  const nextP = periodAdd(nowP, 1);
  const monthLow = (p) =>
    MONTHS_FULL[Number(p.slice(5, 7)) - 1].toLowerCase() +
    (p.slice(0, 4) !== nowP.slice(0, 4) ? ' ' + p.slice(0, 4) : '');
  function rrAmount(r) {
    return r.currency === 'USD' ? fmtUSD(r.amount) : fmt(r.amount);
  }
  function rrWhen(r) {
    if (r.status === 'activa') return 'Cada mes · hasta ' + shortMonthYear(r.until_period);
    const off = periodAdd(r.until_period, 1);
    if (r.status === 'pausada') return 'En pausa desde ' + shortMonthYear(off);
    return off > nowP ? 'Termina en ' + shortMonthYear(r.until_period) : 'Terminó en ' + shortMonthYear(r.until_period);
  }
  async function rrCount(seg) {
    try {
      const r = await api('/recurrentes?plan_id=' + seg);
      return (r && r.data ? r.data : []).filter(function (x) {
        return x.status === 'activa';
      }).length;
    } catch (_) {
      return null;
    }
  }
  function rrRowHtml(seg) {
    return (
      '<a class="fd-row" href="#fondos/' +
      seg +
      '/recurrentes" data-fgo="fondos/' +
      seg +
      '/recurrentes" data-rr-row>' +
      '<span class="ico" aria-hidden="true">🔁</span><span class="fd-row-txt"><span class="fd-row-t">Gastos recurrentes</span>' +
      '<span class="fd-row-d">Los que se repiten cada mes</span></span>' +
      CHEV +
      '</a>'
    );
  }
  async function fillRrCount(seg) {
    const n = await rrCount(seg);
    const d = root.querySelector('[data-rr-row] .fd-row-d');
    if (!d || n == null) return;
    d.textContent = 'Los que se repiten cada mes · ' + (n === 0 ? 'ninguno todavía' : n);
  }
  async function renderRecurrentes(planOrNull) {
    const seg = planOrNull ? String(planOrNull.id) : 'personal';
    const qSeg = planOrNull ? String(planOrNull.id) : 'none';
    const name = planOrNull ? esc(planOrNull.name) : 'Personal';
    const add =
      '<div class="pg-head-act"><button type="button" class="btn-primary" id="rr-add">+ Agregar</button></div>';
    const head = function (withAdd) {
      return fondoHead(name, 'Gastos recurrentes', 'fondos/' + seg).replace(
        /<\/div><\/div>$/,
        '</div>' + (withAdd ? add : '') + '</div>',
      );
    };
    root.innerHTML = head(false) + loadingHtml('Cargando los gastos recurrentes…');
    afterPaint();
    let rules;
    try {
      rules = ((await api('/recurrentes?plan_id=' + qSeg)) || {}).data || [];
    } catch (e) {
      if (isReauthError(e)) return;
      root.innerHTML = head(false) + errorHtml('No pude traer los gastos recurrentes');
      wireRetry(function () {
        renderRecurrentes(planOrNull);
      });
      return;
    }
    function openAdd(opener) {
      openExpenseSheet(
        {
          period: nowP,
          budget_plan_id: planOrNull ? planOrNull.id : 'none',
          segmentKind: planOrNull ? 'fund' : 'personal',
          segmentName: planOrNull ? planOrNull.name : 'Personal',
          fromRecurrentes: {
            name: planOrNull ? planOrNull.name : 'Personal',
          },
        },
        function () {
          renderRecurrentes(planOrNull);
        },
      );
    }
    if (!rules.length) {
      root.innerHTML =
        head(false) +
        '<section class="card rr-empty"><p>🔁 Todavía no hay gastos recurrentes en <b>' +
        name +
        '</b>.</p>' +
        '<p>Un recurrente aparece cada mes como Reservado: el alquiler, el gimnasio, una suscripción.</p>' +
        '<button type="button" class="btn-primary" id="rr-add">+ Cargar un recurrente</button></section>';
    } else {
      root.innerHTML =
        head(true) +
        '<p class="rr-intro">Cada mes aparecen como <b>Reservado</b> hasta que los pagas. Cambiar uno no toca los meses que ya pasaron.</p>' +
        '<div class="rr-list">' +
        rules
          .map(function (r) {
            return (
              '<button type="button" class="rr-row' +
              (r.status === 'cerrada' ? ' is-off' : '') +
              '" data-rr="' +
              r.id +
              '"' +
              ' aria-label="' +
              esc(r.description) +
              ', ' +
              rrAmount(r) +
              ', ' +
              rrWhen(r) +
              ', ' +
              RR_TXT[r.status] +
              '. Gestionar">' +
              '<span class="rr-t">' +
              esc(r.description) +
              '</span><span class="rr-a">' +
              rrAmount(r) +
              '</span>' +
              '<span class="rr-d">' +
              rrWhen(r) +
              '</span><span class="rr-s">' +
              (RR_CHIP[r.status] || '') +
              '</span>' +
              CHEV +
              '</button>'
            );
          })
          .join('') +
        '</div>';
    }
    const addBtn = root.querySelector('#rr-add');
    addBtn.addEventListener('click', function () {
      openAdd(addBtn);
    });
    root.querySelectorAll('[data-rr]').forEach(function (b) {
      b.addEventListener('click', function () {
        const r = rules.find(function (x) {
          return String(x.id) === b.dataset.rr;
        });
        if (r) openRuleSheet(r, planOrNull, b);
      });
    });
    afterPaint();
  }
  function openRuleSheet(r, planOrNull, opener) {
    const prev = document.getElementById('rule-overlay');
    if (prev) prev.remove();
    const active = r.status === 'activa';
    const minUntil = [r.from_period, nowP].sort().pop();
    const ov = document.createElement('div');
    ov.id = 'rule-overlay';
    ov.className = 'modal-overlay';
    ov.innerHTML =
      '<div class="modal-sheet xs" role="dialog" aria-modal="true" aria-labelledby="rule-t">' +
      '<div class="sheet-grab" aria-hidden="true"></div>' +
      '<div class="sheet-head"><div class="sheet-title" id="rule-t">' +
      esc(r.description) +
      '</div>' +
      '<button type="button" class="sheet-close" id="rule-close" aria-label="Cerrar">&times;</button></div>' +
      '<div><div class="rr-kv"><span>Monto</span><b>' +
      rrAmount(r) +
      ' por mes</b></div>' +
      '<div class="rr-kv"><span>Fondo</span><b>' +
      (planOrNull ? esc(planOrNull.name) : 'Personal') +
      '</b></div>' +
      '<div class="rr-kv"><span>Desde</span><b>' +
      periodLabel(r.from_period, true) +
      '</b></div>' +
      '<div class="rr-kv"><span>Estado</span>' +
      (RR_CHIP[r.status] || '') +
      '</div></div>' +
      (active
        ? '<div class="sheet-f"><label class="xs-lab" for="rule-until">Hasta</label>' +
          periodPickerHtml({
            id: 'rule-until',
            value: r.until_period,
          }) +
          xsErrHtml('rule-until-err') +
          '</div>' +
          '<p class="fd-note" style="margin:0">Para cambiar el monto, edita el reservado del mes desde el que vale el cambio.</p>' +
          '<div class="rr-acts">' +
          '<button type="button" class="fz-btn" id="rule-pause"><span class="fz-ico" aria-hidden="true">⏸</span><span><span class="fz-t">Pausar</span>' +
          '<span class="fz-d">Deja de aparecer desde ' +
          monthLow(nextP) +
          '. La reanudas cuando quieras.</span></span></button>' +
          '<button type="button" class="fz-btn danger" id="rule-end"><span class="fz-ico" aria-hidden="true">■</span><span><span class="fz-t">Terminar</span>' +
          '<span class="fz-d">No aparece más desde ' +
          monthLow(nextP) +
          '. Lo que ya cargaste no cambia.</span></span></button>' +
          '</div>'
        : r.status === 'pausada'
          ? '<div class="rr-acts"><button type="button" class="fz-btn" id="rule-resume"><span class="fz-ico" aria-hidden="true">▶</span><span><span class="fz-t">Reanudar</span>' +
            '<span class="fz-d">Vuelve a aparecer desde ' +
            monthLow(nextP) +
            ', por 36 meses.</span></span></button></div>'
          : '<p class="fd-note" style="margin:0">Si vuelve, cárgalo de nuevo como Recurrente.</p>') +
      '<div id="rule-form-err" class="xs-form-err" hidden></div>' +
      '<div class="sheet-actions xs-actions">' +
      (active ? '<button type="button" class="btn-primary" id="rule-save">Guardar</button>' : '') +
      '<button type="button" class="btn-secondary" id="rule-cancel">Cerrar</button></div>' +
      '</div>';
    document.body.appendChild(ov);
    const $ = (s) => ov.querySelector(s);
    if (active) {
      const sel = $('#rule-until');
      [].slice.call(sel.options).forEach(function (o) {
        if (o.value < minUntil) o.remove();
      });
      [].slice.call(sel.querySelectorAll('optgroup')).forEach(function (g) {
        if (!g.children.length) g.remove();
      });
      let top = sel.options[0] ? sel.options[0].value : r.until_period;
      const extra = [];
      for (let p = periodAdd(top, 1), i = 0; i < 120 && p <= periodAdd(r.until_period, 60); p = periodAdd(p, 1), i++)
        extra.unshift(p);
      if (extra.length)
        sel.insertAdjacentHTML(
          'afterbegin',
          extra
            .map(function (p) {
              return '<option value="' + p + '">' + periodLabel(p, true) + '</option>';
            })
            .join(''),
        );
      sel.value = r.until_period;
      wirePeriodPicker(ov);
    }
    const release = xsWireViewport(ov);
    let busy = false;
    function close(restore) {
      release();
      ov.remove();
      if (restore !== false && opener && document.contains(opener)) opener.focus();
    }
    $('#rule-close').addEventListener('click', function () {
      if (!busy) close();
    });
    $('#rule-cancel').addEventListener('click', function () {
      if (!busy) close();
    });
    ov.addEventListener('click', function (e) {
      if (e.target === ov && !busy) close();
    });
    ov.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !busy) close();
    });
    function fail(e) {
      busy = false;
      const msg =
        e && e.httpStatus && e.httpStatus < 500 && e.message ? esc(e.message) : 'Revisa la conexión y prueba de nuevo.';
      const box = $('#rule-form-err');
      box.innerHTML = fundErrBox('No se pudo guardar', msg, 'alert');
      box.hidden = false;
    }
    async function act(path, body) {
      if (busy) return;
      busy = true;
      try {
        await api('/recurrentes/' + r.id + path, {
          method: 'POST',
          body: JSON.stringify(body || {}),
        });
        close(false);
        renderRecurrentes(planOrNull);
      } catch (e) {
        if (!isReauthError(e)) fail(e);
      }
    }
    if (active) {
      $('#rule-save').addEventListener('click', async function () {
        if (busy) return;
        const v = $('#rule-until').value;
        if (v === r.until_period) {
          close();
          return;
        }
        busy = true;
        const b = $('#rule-save');
        b.disabled = true;
        b.textContent = 'Guardando…';
        try {
          await api('/recurrentes/' + r.id, {
            method: 'PATCH',
            body: JSON.stringify({
              until_period: v,
            }),
          });
          close(false);
          renderRecurrentes(planOrNull);
        } catch (e) {
          b.disabled = false;
          b.textContent = 'Guardar';
          if (!isReauthError(e)) fail(e);
        }
      });
      $('#rule-pause').addEventListener('click', function () {
        act('/pausar', {
          desde_period: nextP,
        });
      });
      $('#rule-end').addEventListener('click', function () {
        const endBtn = $('#rule-end');
        openConfirmSheet({
          opener: endBtn,
          title: '¿Terminar ' + esc(r.description) + '?',
          body:
            '<p>Deja de aparecer como Reservado desde <strong>' +
            periodLabel(nextP, true).toLowerCase() +
            '</strong>.</p>' +
            '<ul class="cfs-list">' +
            cfsLi(
              '✅',
              MONTHS_FULL[Number(nowP.slice(5, 7)) - 1] + ' y los meses anteriores no cambian, pagados o no.',
            ) +
            cfsLi('🔁', 'Si vuelve, cárgalo de nuevo como Recurrente.') +
            '</ul>',
          actions: [
            {
              label: 'Terminar',
              cls: 'danger-primary',
              busyLabel: 'Terminando…',
              run: async function (ctl) {
                try {
                  await api('/recurrentes/' + r.id + '/terminar', {
                    method: 'POST',
                    body: JSON.stringify({
                      desde_period: nextP,
                    }),
                  });
                  ctl.close(false);
                  close(false);
                  renderRecurrentes(planOrNull);
                } catch (e) {
                  ctl.fail('No pude terminarlo', NET_ED);
                }
              },
            },
            {
              label: 'Cancelar',
              cancel: true,
            },
          ],
        });
      });
      $('#rule-until').focus();
    } else if (r.status === 'pausada') {
      $('#rule-resume').addEventListener('click', function () {
        act('/reanudar', {
          desde_period: nextP,
        });
      });
      $('#rule-resume').focus();
    } else $('#rule-cancel').focus();
  }
  async function renderRoute() {
    if (route.fund == null) return renderList();
    if (route.fund === 'personal') return renderPersonalRoute(route.section);
    root.innerHTML = fondoHead('Fondos', 'Fondo', 'fondos') + loadingHtml('Cargando el fondo…');
    let plans;
    try {
      plans = await api('/budget-plans');
    } catch (e) {
      if (isReauthError(e)) return;
      root.innerHTML = fondoHead('Fondos', 'Fondo', 'fondos') + errorHtml('No pude traer el fondo');
      wireRetry(renderRoute);
      return;
    }
    const plan = (plans || []).find(function (p) {
      return p.id === route.fund;
    });
    if (!plan) return renderMissing();
    const ctx = {
      plan: plan,
      onBack: function () {
        fondosGo('fondos/' + plan.id);
      },
    };
    if (route.section === 'miembros') {
      await loadFundMembers(ctx);
      afterPaint();
      return;
    }
    if (route.section === 'aportes') {
      if (plan.type === 'proyecto') await loadProjectFund(plan.id);
      else await loadRecurringAportes(ctx);
      afterPaint();
      return;
    }
    if (route.section) return renderFundSection(plan, route.section, ctx);
    return renderFund(plan);
  }
  function renderPersonalRoute(section) {
    return section === 'recurrentes' ? renderRecurrentes(null) : renderPersonal();
  }
  function renderFundSection(plan, section) {
    return section === 'recurrentes' && plan.type !== 'proyecto' ? renderRecurrentes(plan) : renderFund(plan);
  }
  await renderRoute();
});
registerPage('income', async function (el) {
  let mk = today().slice(0, 7);
  async function render() {
    el.innerHTML = '<div class="flex justify-center py-12"><div class="loading"></div></div>';
    const [data, split, plans] = await Promise.all([
      api('/incomes?month=' + mk),
      api('/allocations?month=' + mk),
      api('/budget-plans'),
    ]);
    const incomes = data.incomes || [];
    const splitFunds = (plans || []).filter((p) => p.type !== 'proyecto');
    const allocByPlan = {};
    (split.allocations || []).forEach((a) => {
      allocByPlan[a.budget_plan_id] = a;
    });
    const sinRepartir = split.remaining_ars != null ? split.remaining_ars : 0;
    el.innerHTML =
      '<div class="more-section-header">' +
      '<button id="income-back" class="more-back-btn" aria-label="Volver a Más">←</button>' +
      '<h2 class="font-bold text-lg">Ingresos</h2>' +
      '</div>' +
      '<div class="text-xs mb-3" style="color:var(--muted)">Tus ingresos del mes y cómo los repartes a tus fondos.</div>' +
      '<div class="card mb-3">' +
      '<div class="flex items-center justify-between mb-2"><div class="text-sm font-semibold">Ingresos del mes</div>' +
      '<input id="inc-month" class="input-field text-sm" style="width:130px" type="month" value="' +
      mk +
      '"></div>' +
      (incomes.length
        ? incomes
            .map(
              (i) =>
                '<div class="flex items-center justify-between py-1 text-sm border-b last:border-b-0" style="border-color:var(--border)">' +
                '<span>' +
                esc(i.name || i.description) +
                '</span>' +
                '<span class="flex gap-2 items-center"><span class="font-semibold">' +
                fmt(i.amount_ars) +
                '</span>' +
                '<button class="inc-edit text-xs" style="color:var(--accent)" data-id="' +
                i.id +
                '" data-name="' +
                esc(i.name || i.description) +
                '" data-amt="' +
                i.amount_ars +
                '">editar</button>' +
                '<button class="inc-del" style="color:var(--red)" data-id="' +
                i.id +
                '">×</button></span>' +
                '</div>',
            )
            .join('')
        : '<div class="text-xs py-1" style="color:var(--muted)">Sin ingresos cargados este mes.</div>') +
      '<div class="flex gap-2 mt-2">' +
      '<input id="inc-name" class="input-field flex-1" placeholder="Nombre (ej: Sueldo)" type="text">' +
      '<input id="inc-amt" class="input-field" style="width:120px" type="number" placeholder="Monto">' +
      '<button id="inc-add" class="btn-primary px-3 text-sm">+ Agregar</button>' +
      '</div>' +
      '<div id="inc-err" class="text-xs mt-2 hidden" style="color:var(--red)"></div>' +
      '</div>' +
      '<div class="card text-center mb-3"><div class="text-xs" style="color:var(--muted)">Total ingresos del mes</div>' +
      '<div class="font-bold text-lg" style="color:var(--green)">' +
      fmt(data.total_ars) +
      '</div></div>' +
      '<div class="card mb-3"><div class="text-sm font-semibold mb-2">Mi reparto del total a fondos</div>' +
      (splitFunds.length
        ? splitFunds
            .map((p) => {
              const a = allocByPlan[p.id];
              const amt = a ? a.amount_ars : 0;
              return (
                '<div class="flex items-center justify-between gap-2 py-1 border-b last:border-b-0" style="border-color:var(--border)">' +
                '<span class="text-sm flex-1">' +
                esc(p.name) +
                (a && a.source === 'override'
                  ? ' <span class="text-xs" style="color:var(--muted)">(este mes)</span>'
                  : '') +
                '</span>' +
                '<input class="al-amt input-field text-sm" style="width:120px" type="number" placeholder="Monto" value="' +
                (amt || '') +
                '" data-id="' +
                p.id +
                '">' +
                '<button class="al-save btn-primary px-2 text-sm" data-id="' +
                p.id +
                '">Guardar</button>' +
                '</div>'
              );
            })
            .join('')
        : '<div class="text-xs py-1" style="color:var(--muted)">No tienes fondos recurrentes a los que repartir (crea uno en Fondos).</div>') +
      (sinRepartir > 0
        ? '<div class="flex justify-between text-sm py-1 mt-1" style="color:var(--muted)"><span class="font-semibold">Queda en Personal</span><span class="font-bold">' +
          fmt(sinRepartir) +
          '</span></div>'
        : '') +
      (split.over_allocated
        ? '<div class="text-xs mt-2" style="color:var(--yellow)">⚠️ Asignaste más de lo que te entró: tu Personal queda en ' +
          fmtSigned(-Math.abs(split.remaining_ars)) +
          ' este mes.</div>'
        : '') +
      '<div id="al-err" class="text-xs mt-2 hidden" style="color:var(--red)"></div>' +
      '</div>' +
      '<div class="grid grid-cols-2 gap-2">' +
      '<div class="card text-center" style="padding:0.75rem 0.4rem"><div class="text-xs mb-1" style="color:var(--muted)">Asignado</div><div class="font-bold" style="font-size:0.95rem;color:var(--accent)">' +
      fmt(split.asignado_ars) +
      '</div></div>' +
      '<div class="card text-center" style="padding:0.75rem 0.4rem"><div class="text-xs mb-1" style="color:var(--muted)">Queda en Personal</div><div class="font-bold" style="font-size:0.95rem;color:var(--text)">' +
      fmt(sinRepartir > 0 ? sinRepartir : 0) +
      '</div></div>' +
      '</div>';
    const incBack = el.querySelector('#income-back');
    if (incBack)
      incBack.addEventListener('click', () => {
        state.currentPage = null;
        navigateTo('more');
      });
    el.querySelector('#inc-month').addEventListener('change', (e) => {
      mk = e.target.value;
      render();
    });
    el.querySelector('#inc-add').addEventListener('click', async () => {
      const errEl = el.querySelector('#inc-err');
      errEl.classList.add('hidden');
      const name = el.querySelector('#inc-name').value.trim();
      const amount_ars = parseFloat(el.querySelector('#inc-amt').value);
      if (!name) {
        errEl.textContent = 'El nombre es requerido';
        errEl.classList.remove('hidden');
        return;
      }
      if (isNaN(amount_ars)) {
        errEl.textContent = 'El monto debe ser numérico';
        errEl.classList.remove('hidden');
        return;
      }
      try {
        await api('/incomes/extra', {
          method: 'POST',
          body: JSON.stringify({
            name,
            amount_ars,
            month_key: mk,
          }),
        });
        await render();
      } catch (e) {
        errEl.textContent = e.message;
        errEl.classList.remove('hidden');
      }
    });
    el.querySelectorAll('.inc-edit').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.id;
        const card = b.closest('div.flex.items-center.justify-between');
        if (!card) return;
        const curName = b.dataset.name || '';
        const curAmt = b.dataset.amt || '';
        card.innerHTML =
          '<input class="input-field flex-1" id="inc-edit-name-' +
          id +
          '" type="text" value="' +
          esc(curName) +
          '">' +
          '<input class="input-field" id="inc-edit-amt-' +
          id +
          '" style="width:120px" type="number" value="' +
          curAmt +
          '">' +
          '<button class="inc-edit-save btn-primary px-3 text-sm" data-id="' +
          id +
          '">Guardar</button>' +
          '<button class="inc-edit-cancel btn-secondary px-3 text-sm">Cancelar</button>' +
          '<div id="inc-edit-err-' +
          id +
          '" class="text-xs w-full hidden" style="color:var(--red)"></div>';
        card.querySelector('.inc-edit-save').addEventListener('click', async () => {
          const errEl = card.querySelector('#inc-edit-err-' + id);
          errEl.classList.add('hidden');
          const name = card.querySelector('#inc-edit-name-' + id).value.trim();
          const amount_ars = parseFloat(card.querySelector('#inc-edit-amt-' + id).value);
          if (isNaN(amount_ars) || amount_ars < 0) {
            errEl.textContent = 'El monto debe ser un número mayor o igual a 0';
            errEl.classList.remove('hidden');
            return;
          }
          try {
            await api('/incomes/' + id, {
              method: 'PATCH',
              body: JSON.stringify({
                name: name || 'Ingreso',
                amount_ars,
                description: name || 'Ingreso',
              }),
            });
            await render();
          } catch (e) {
            errEl.textContent = e.message;
            errEl.classList.remove('hidden');
          }
        });
        card.querySelector('.inc-edit-cancel').addEventListener('click', async () => {
          await render();
        });
      }),
    );
    el.querySelectorAll('.inc-del').forEach((b) =>
      b.addEventListener('click', async () => {
        if (!confirm('¿Borrar este ingreso?')) return;
        await api('/incomes/' + b.dataset.id, {
          method: 'DELETE',
        });
        await render();
      }),
    );
    el.querySelectorAll('.al-save').forEach((b) =>
      b.addEventListener('click', async () => {
        const errEl = el.querySelector('#al-err');
        errEl.classList.add('hidden');
        const input = el.querySelector('.al-amt[data-id="' + b.dataset.id + '"]');
        const raw = input ? input.value : '';
        const amount_ars = parseFloat(raw);
        if (raw === '' || isNaN(amount_ars) || amount_ars < 0) {
          errEl.textContent = 'El monto debe ser un número mayor o igual a 0';
          errEl.classList.remove('hidden');
          return;
        }
        try {
          await api('/allocations', {
            method: 'PUT',
            body: JSON.stringify({
              budget_plan_id: Number(b.dataset.id),
              amount_ars,
              month_key: mk,
            }),
          });
          await render();
        } catch (e) {
          errEl.textContent = e.message;
          errEl.classList.remove('hidden');
        }
      }),
    );
  }
  await render();
});
registerPage('despioje', async function (el) {
  const dsp = {
    data: null,
    methods: [],
    limpieza: null,
    limpiezaOpen: false,
  };
  const HOLD_COPY = {
    negativo_grande: {
      badge: null,
      title: 'Esto parece el pago del resumen anterior, no un gasto.',
      body: 'Es negativo y enorme: si lo apruebo, te bajo el mes entero. Bórralo salvo que sepas que es un gasto de verdad.',
      approveLabel: '✓ Es un gasto, apruébalo',
      rejectLabel: '🗑 Borrar',
      rejectPrimary: true,
    },
    posible_duplicado: {
      badge: {
        cls: 'badge-dup',
        text: 'Repetido',
      },
      title: 'Mismo monto, mismo día, misma descripción.',
      body: 'Puede ser el peaje de ida y el de vuelta —dos gastos legítimos— o la misma línea cargada dos veces. Tú sabes si pasaste dos veces.',
      approveLabel: '✓ Son dos, apruébalos',
      rejectLabel: '🗑 Es repetido, bórralo',
      rejectPrimary: false,
    },
    falta_tarjeta: {
      badge: {
        cls: 'badge-danger',
        text: 'Falta el método de pago',
      },
      title: 'No sé con qué método de pago se pagó.',
      body: 'Elige el método y el período, y lo apruebo. Si todavía no lo pagaste, elige Reservado.',
      approveLabel: '✓ Guardar y aprobar',
      rejectLabel: '🗑 Borrar',
      rejectPrimary: false,
      needsAssign: true,
    },
    falta_cotizacion: {
      badge: {
        cls: 'badge-danger',
        text: 'Falta la cotización',
      },
      title: (row) =>
        'No tengo la cotización del ' + fmtDate(row.date).slice(0, 5) + ', así que todavía no sé cuántos pesos fueron.',
      body: 'Lo dejo frenado con el monto en dólares: si lo cuento en cero te miento el panel. Escríbeme los pesos que te cobraron y lo apruebo.',
      approveLabel: '✓ Guardar y aprobar',
      rejectLabel: '🗑 Borrar',
      rejectPrimary: false,
      needsAmount: true,
    },
    falta_periodo: {
      badge: {
        cls: 'badge-danger',
        text: 'Falta el mes',
      },
      title: 'No sé a qué mes imputarlo.',
      body: 'Sin período no puedo saber en qué resumen cae, así que lo dejo frenado. Elige el mes, y lo apruebo.',
      approveLabel: '✓ Guardar y aprobar',
      rejectLabel: '🗑 Borrar',
      rejectPrimary: false,
      needsAssign: true,
    },
  };
  function holdCopy(holdReason, row) {
    const base = HOLD_COPY[holdReason];
    if (base) {
      return typeof base.title === 'function'
        ? Object.assign({}, base, {
            title: base.title(row || {}),
          })
        : base;
    }
    return {
      badge: null,
      title: 'Lo dejé frenado por si acaso.',
      body: 'No me convenció algo de esta línea y preferí no sumarla sin tu OK. Revísala y decide.',
      approveLabel: '✓ Aprobar',
      rejectLabel: '🗑 Borrar',
      rejectPrimary: false,
    };
  }
  function whoChip(row) {
    const mine = state.user && row.owner_id === state.user.id;
    const name = mine ? 'Tú' : row.owner_name || 'Otro miembro';
    return (
      '<span class="dsp-who' +
      (mine ? ' me' : '') +
      '">' +
      '<span aria-hidden="true">👤</span> ' +
      esc(name) +
      '</span>'
    );
  }
  function heldAmountHtml(row) {
    const enUsd = row && row.origin_currency === 'USD' && row.amount_usd != null;
    const txt = enUsd ? fmtUSD(row.amount_usd) : fmtSigned(row ? row.amount_ars : 0);
    return (
      '<div class="dsp-row-amt">' +
      '<span class="held-mark" aria-hidden="true">(</span>' +
      txt +
      '<span class="held-mark" aria-hidden="true">)</span>' +
      '<span class="sr-only"> — no suma todavía</span></div>'
    );
  }
  function ledgerLine(neto, sumaAprobada, nPend) {
    const abs = Math.abs(neto);
    const umbral = Math.max(Math.abs(sumaAprobada) * 0.01, 1000);
    const cabeza =
      '<p class="dsp-sub" style="margin-top:0.6rem">Lo frenado ' +
      '<b style="color:var(--text)">todavía no entra en ningún total</b>. ';
    const monto = (palabra) => '<b style="color:var(--text)">' + fmt(abs) + ' ' + palabra + '</b> de gasto.';
    if (abs < umbral) {
      return (
        cabeza +
        'Hay pagos y consumos frenados que casi se cancelan entre sí: si apruebas ' +
        'todo, el panel casi no se mueve, pero ' +
        (nPend === 1 ? 'el gasto va a quedar contado' : 'los ' + nPend + ' gastos van a quedar contados') +
        '.</p>'
      );
    }
    if (neto < 0) {
      return (
        cabeza +
        'Entre lo frenado hay un pago que resta más de lo que suman los consumos: ' +
        'si apruebas todo, el panel va a mostrar ' +
        monto('menos')
      );
    }
    return cabeza + 'Si apruebas todo, el panel va a mostrar ' + monto('más');
  }
  function cargadasDelLote(uc) {
    const leidas = uc.leidas != null ? uc.leidas : 0;
    const pend = uc.pendientes != null ? uc.pendientes : 0;
    return Math.max(0, leidas - pend);
  }
  function headHtml(uc, nPend) {
    const origen = uc.origen ? esc(uc.origen) : 'Tu última carga';
    const fecha = uc.fecha ? fmtDate(String(uc.fecha).slice(0, 10)) : '';
    const eyebrow = 'Última carga' + (fecha ? ' · ' + fecha : '');
    const leidas = uc.leidas != null ? uc.leidas : (uc.aprobadas || 0) + (uc.pendientes || 0);
    const aprob = uc.aprobadas || 0;
    const pend = uc.pendientes || 0;
    const netoPend = uc.suma_pendiente_ars || 0;
    const sumaPend = fmtSigned(netoPend);
    if (nPend === 0) {
      const tuvoPendientes = (uc.pendientes_iniciales || 0) > 0;
      return (
        '<section class="dsp-head ok" aria-labelledby="dsp-head-t">' +
        '<div class="dsp-eyebrow">' +
        eyebrow +
        '</div>' +
        '<h2 class="dsp-title" id="dsp-head-t">' +
        (tuvoPendientes ? 'Todo aprobado' : 'Entró todo derecho') +
        '</h2>' +
        '<p class="dsp-sub">' +
        origen +
        ': ' +
        (tuvoPendientes
          ? 'las ' + leidas + ' líneas están contadas. El panel muestra todo lo que cargaste.'
          : 'las ' + leidas + ' líneas entraron sin dudas y ya están contadas. No tuve que frenar ninguna.') +
        '</p>' +
        '</section>'
      );
    }
    return (
      '<section class="dsp-head" aria-labelledby="dsp-head-t">' +
      '<div class="dsp-eyebrow">' +
      eyebrow +
      '</div>' +
      '<h2 class="dsp-title" id="dsp-head-t">Hay ' +
      nPend +
      ' gasto' +
      (nPend === 1 ? '' : 's') +
      ' esperando tu OK</h2>' +
      '<p class="dsp-sub">' +
      origen +
      '. Entraron ' +
      leidas +
      ' línea' +
      (leidas === 1 ? '' : 's') +
      ': ' +
      aprob +
      ' ya ' +
      (aprob === 1 ? 'está contada' : 'están contadas') +
      ' y ' +
      pend +
      ' ' +
      (pend === 1 ? 'quedó frenada' : 'quedaron frenadas') +
      ' porque Simio no se la jugó solo.</p>' +
      '<div class="dsp-ledger">' +
      '<div class="dsp-ledger-cell">' +
      '<div class="dsp-ledger-lab"><span aria-hidden="true">✓</span> Ya suma</div>' +
      '<div class="dsp-ledger-val">' +
      fmt(uc.suma_aprobada_ars || 0) +
      '</div>' +
      '<div class="dsp-ledger-n">' +
      aprob +
      ' gasto' +
      (aprob === 1 ? '' : 's') +
      '</div>' +
      '</div>' +
      '<div class="dsp-ledger-plus"><span aria-hidden="true">+</span>' +
      '<span class="sr-only">más, pero todavía no sumado:</span></div>' +
      '<div class="dsp-ledger-cell held">' +
      '<div class="dsp-ledger-lab"><span aria-hidden="true">⏸</span> Frenado</div>' +
      '<div class="dsp-ledger-val">' +
      sumaPend +
      '</div>' +
      '<div class="dsp-ledger-n">' +
      pend +
      ' gasto' +
      (pend === 1 ? '' : 's') +
      '</div>' +
      '</div>' +
      '</div>' +
      ledgerLine(netoPend, uc.suma_aprobada_ars || 0, pend) +
      '</section>'
    );
  }
  function cmpHtml(labA, a, labB, b) {
    function cell(lab, t, isNew) {
      const x = t || {};
      return (
        '<div class="dsp-cmp-cell' +
        (isNew ? ' is-new' : '') +
        '">' +
        '<div class="dsp-cmp-lab">' +
        lab +
        '</div>' +
        '<div class="dsp-cmp-desc">' +
        esc(x.description || '(sin descripción)') +
        '</div>' +
        '<div class="dsp-cmp-val">' +
        (x.date ? fmtDate(x.date) + ' · ' : '') +
        fmt(x.amount_ars) +
        '</div>' +
        '</div>'
      );
    }
    return '<div class="dsp-cmp">' + cell(labA, a, false) + cell(labB, b, true) + '</div>';
  }
  function parseMontoArs(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s)
      return {
        ok: false,
        code: 'vacio',
      };
    if (!/^-?[\d.,]+$/.test(s))
      return {
        ok: false,
        code: 'no_numero',
      };
    if (s.charAt(0) === '-')
      return {
        ok: false,
        code: 'negativo',
      };
    const puntos = (s.match(/\./g) || []).length;
    const comas = (s.match(/,/g) || []).length;
    if (comas > 1)
      return {
        ok: false,
        code: 'ambiguo',
      };
    let normal;
    if (comas === 1) {
      const partes = s.split(',');
      const ent = partes[0],
        dec = partes[1];
      if (!/^\d{1,3}(\.\d{3})*$/.test(ent) && !/^\d+$/.test(ent))
        return {
          ok: false,
          code: 'ambiguo',
        };
      if (!/^\d+$/.test(dec))
        return {
          ok: false,
          code: 'ambiguo',
        };
      normal = ent.replace(/\./g, '') + '.' + dec;
    } else if (puntos === 0) {
      normal = s;
    } else if (puntos === 1) {
      const p = s.split('.');
      const ent = p[0],
        dec = p[1];
      if (!/^\d+$/.test(ent) || !/^\d+$/.test(dec))
        return {
          ok: false,
          code: 'ambiguo',
        };
      if (dec.length === 3) normal = ent + dec;
      else if (dec.length === 1 || dec.length === 2) normal = ent + '.' + dec;
      else
        return {
          ok: false,
          code: 'ambiguo',
        };
    } else {
      if (!/^\d{1,3}(\.\d{3})+$/.test(s))
        return {
          ok: false,
          code: 'ambiguo',
        };
      normal = s.replace(/\./g, '');
    }
    const n = Number(normal);
    if (!isFinite(n))
      return {
        ok: false,
        code: 'no_numero',
      };
    if (n === 0)
      return {
        ok: false,
        code: 'cero',
      };
    if (n < 0)
      return {
        ok: false,
        code: 'negativo',
      };
    return {
      ok: true,
      value: Math.round(n * 100) / 100,
    };
  }
  const MONTO_ERR = {
    no_numero: 'Escribe sólo números (puedes usar puntos y coma, como 167.585,50).',
    negativo: 'El monto tiene que ser positivo.',
    cero: 'El monto no puede ser cero: si no te cobraron nada, borra la fila.',
    ambiguo: 'No me queda claro ese número. Escríbelo como 167.585,50 o como 167585.50.',
  };
  function assignHtml(row) {
    if (row.hold_reason === 'falta_cotizacion') {
      const msgId = 'dsp-monto-msg-' + row.id;
      return (
        '<div class="dsp-assign dsp-assign-monto">' +
        '<label>Monto en pesos' +
        '<input class="input-field dsp-monto" type="text" inputmode="decimal" ' +
        'autocomplete="off" placeholder="167.585,50" aria-describedby="' +
        msgId +
        '" ' +
        'data-id="' +
        row.id +
        '">' +
        '<p class="dsp-msg dsp-msg-campo text-xs hidden" id="' +
        msgId +
        '" ' +
        'style="color:var(--red)" role="alert" aria-live="assertive"></p>' +
        '</label>' +
        '<p class="explained"><span class="ico" aria-hidden="true">🔎</span>' +
        '<span>Busca <b>' +
        esc(row.description || 'ese consumo') +
        '</b> en tu resumen y copia ' +
        'el importe en pesos de esa línea.</span></p>' +
        '</div>'
      );
    }
    if (!dsp.methods.length) {
      return (
        '<div class="dsp-assign dsp-assign-empty">' +
        '<p class="dsp-why"><span class="ico" aria-hidden="true">🦍🧠</span>' +
        '<span>No tienes ningún método de pago cargado, así que no hay de dónde elegir. ' +
        'Crea uno en <b>Más → Métodos de pago</b> y vuelve: este gasto te espera acá.</span></p>' +
        '</div>'
      );
    }
    const pmOpts = '<option value="">Elige uno…</option>' + dsp.methods.map(pmOptionHtml).join('');
    return (
      '<div class="dsp-assign">' +
      '<label>Método de pago' +
      '<select class="input-field dsp-pm" data-id="' +
      row.id +
      '">' +
      pmOpts +
      '</select>' +
      '</label>' +
      '<label>Período' +
      '<select class="input-field dsp-period" data-id="' +
      row.id +
      '">' +
      periodOptionsHtml(row.period || today().slice(0, 7)) +
      '</select>' +
      '</label>' +
      '</div>'
    );
  }
  function pendingRowHtml(row) {
    const c = holdCopy(row.hold_reason, row);
    const badges =
      '<span class="badge badge-warning">⏸ No suma</span>' +
      (c.badge ? '<span class="badge ' + c.badge.cls + '">' + c.badge.text + '</span>' : '');
    const meta = [row.date ? fmtDate(row.date) : null, row.pm_label || null, row.category_name || 'Sin categoría']
      .filter(Boolean)
      .map(esc)
      .join(' · ');
    return (
      '<article class="dsp-row pending" data-pid="' +
      row.id +
      '">' +
      '<div class="dsp-row-top">' +
      badges +
      whoChip(row) +
      '</div>' +
      '<div class="dsp-row-main">' +
      '<div>' +
      '<div class="dsp-row-desc">' +
      esc(row.description || '(sin descripción)') +
      '</div>' +
      '<div class="dsp-row-meta">' +
      meta +
      '</div>' +
      '</div>' +
      heldAmountHtml(row) +
      '</div>' +
      (row.duplicate_of ? cmpHtml('Ya cargado', row.duplicate_of, 'Este, frenado', row) : '') +
      '<p class="dsp-why"><span class="ico" aria-hidden="true">🦍🧠</span>' +
      '<span><b>' +
      c.title +
      '</b> ' +
      c.body +
      '</span></p>' +
      (c.needsAssign || c.needsAmount ? assignHtml(row) : '') +
      '<div class="dsp-actions">' +
      (c.rejectPrimary
        ? '<button class="dsp-btn dsp-approve" type="button" data-id="' +
          row.id +
          '">' +
          c.approveLabel +
          '</button>' +
          '<button class="dsp-btn danger-primary dsp-reject" type="button" data-id="' +
          row.id +
          '">' +
          c.rejectLabel +
          '</button>'
        : '<button class="dsp-btn danger dsp-reject" type="button" data-id="' +
          row.id +
          '">' +
          c.rejectLabel +
          '</button>' +
          '<button class="dsp-btn primary dsp-approve" type="button" data-id="' +
          row.id +
          '"' +
          ((c.needsAssign && !dsp.methods.length) || c.needsAmount ? ' disabled' : '') +
          '>' +
          c.approveLabel +
          '</button>') +
      '</div>' +
      '<p class="dsp-msg text-xs hidden" style="color:var(--red);margin-top:0.5rem" role="status"></p>' +
      '</article>'
    );
  }
  function sugRowHtml(s) {
    const p = s.payload || {};
    const snap = p.tx_snapshot || p.base || {};
    const owner = {
      owner_id: s.owner_id != null ? s.owner_id : snap.owner_id,
      owner_name: s.owner_name || snap.owner_name,
    };
    if (s.type === 'duplicado') {
      return (
        '<article class="dsp-row" data-sid="' +
        s.id +
        '">' +
        '<div class="dsp-row-top"><span class="badge badge-dup">Posible duplicado</span>' +
        whoChip(owner) +
        '</div>' +
        '<div class="dsp-row-main">' +
        '<div>' +
        '<div class="dsp-row-desc">' +
        esc((p.related || {}).description || (p.base || {}).description || '(sin descripción)') +
        '</div>' +
        '<div class="dsp-row-meta">' +
        ((p.related || {}).date ? fmtDate(p.related.date) : '') +
        '</div>' +
        '</div>' +
        '<div class="dsp-row-amt">' +
        fmt((p.related || {}).amount_ars != null ? p.related.amount_ars : (p.base || {}).amount_ars) +
        '</div>' +
        '</div>' +
        cmpHtml('Se queda', p.base, 'Sobra', p.related) +
        '<div class="dsp-actions">' +
        '<button class="dsp-btn dsp-sug-discard" type="button" data-sid="' +
        s.id +
        '">No es duplicado</button>' +
        '<button class="dsp-btn danger dsp-sug-delete" type="button" data-sid="' +
        s.id +
        '"><span aria-hidden="true">🗑</span> Borrar el sobrante</button>' +
        '</div>' +
        '<p class="dsp-msg text-xs hidden" style="color:var(--red);margin-top:0.5rem" role="status"></p>' +
        '</article>'
      );
    }
    const cat = p.category || {};
    const meta = [snap.date ? fmtDate(snap.date) : null, snap.pm_label || null].filter(Boolean).map(esc).join(' · ');
    return (
      '<article class="dsp-row" data-sid="' +
      s.id +
      '">' +
      '<div class="dsp-row-top"><span class="badge badge-info">Recategorizar</span>' +
      whoChip(owner) +
      '</div>' +
      '<div class="dsp-row-main">' +
      '<div>' +
      '<div class="dsp-row-desc">' +
      esc(snap.description || '(sin descripción)') +
      '</div>' +
      '<div class="dsp-row-meta">' +
      meta +
      '</div>' +
      '</div>' +
      '<div class="dsp-row-amt">' +
      fmt(snap.amount_ars) +
      '</div>' +
      '</div>' +
      '<p class="dsp-why"><span class="ico" aria-hidden="true">🦍🧠</span>' +
      '<span>Categoría: <span style="text-decoration:line-through">' +
      esc(cat.current_name || 'Sin categoría') +
      '</span> → ' +
      '<b style="color:var(--accent)">' +
      esc(cat.suggested_name || '—') +
      '</b>.' +
      (cat.reason ? ' ' + esc(cat.reason) : '') +
      '</span></p>' +
      '<div class="dsp-actions">' +
      '<button class="dsp-btn dsp-sug-discard" type="button" data-sid="' +
      s.id +
      '">Déjalo como está</button>' +
      '<button class="dsp-btn primary dsp-sug-approve" type="button" data-sid="' +
      s.id +
      '"><span aria-hidden="true">✓</span> Cámbiala</button>' +
      '</div>' +
      '<p class="dsp-msg text-xs hidden" style="color:var(--red);margin-top:0.5rem" role="status"></p>' +
      '</article>'
    );
  }
  function limpiezaRowHtml(tx) {
    const meta = [
      tx.date ? fmtDate(tx.date) : null,
      tx.payment_label || tx.pm_label || null,
      tx.period || null,
      tx.category_name || 'Sin categoría',
    ]
      .filter(Boolean)
      .map(esc)
      .join(' · ');
    return (
      '<article class="dsp-row" data-txid="' +
      tx.id +
      '">' +
      '<div class="dsp-row-top">' +
      whoChip(tx) +
      '</div>' +
      '<div class="dsp-row-main">' +
      '<div>' +
      '<div class="dsp-row-desc">' +
      esc(tx.description || '(sin descripción)') +
      '</div>' +
      '<div class="dsp-row-meta">' +
      meta +
      '</div>' +
      '</div>' +
      '<div class="dsp-row-amt">' +
      fmt(tx.amount_ars) +
      '</div>' +
      '</div>' +
      '<div class="dsp-tools">' +
      '<button class="dsp-tool dsp-move-pm" type="button" data-txid="' +
      tx.id +
      '"><span aria-hidden="true">💳</span> Cambiar método</button>' +
      '<button class="dsp-tool dsp-move-period" type="button" data-txid="' +
      tx.id +
      '"><span aria-hidden="true">📅</span> Cambiar mes</button>' +
      '<button class="dsp-tool danger dsp-del" type="button" data-txid="' +
      tx.id +
      '"><span aria-hidden="true">🗑</span> Borrar</button>' +
      '</div>' +
      '<div class="dsp-move hidden" data-txid="' +
      tx.id +
      '"></div>' +
      '<p class="dsp-msg text-xs hidden" style="color:var(--red);margin-top:0.5rem" role="status"></p>' +
      '</article>'
    );
  }
  function emptyInicioHtml() {
    return (
      '<div class="dsp-empty first">' +
      '<span class="big-ico" aria-hidden="true">🦍</span>' +
      '<div class="t">Todavía no cargaste nada</div>' +
      '<p class="d">Acá va a aparecer lo dudoso de cada carga: un pago que parece no ser un gasto ' +
      'o algo repetido. Tú lo apruebas o lo borras, y solo entonces suma.</p>' +
      '<p class="d dsp-empty-note"><b>Nada queda frenado sin que te enteres.</b> Cuando pase, te lo ' +
      'marco acá y el menú te muestra cuántos son.</p>' +
      '</div>'
    );
  }
  function emptyResueltoHtml(tuvoPendientes) {
    return (
      '<div class="dsp-empty">' +
      '<span class="big-ico" aria-hidden="true">🦍</span>' +
      '<div class="t">No hay nada que despiojar</div>' +
      '<p class="d">' +
      (tuvoPendientes
        ? 'Ningún gasto quedó frenado y no tengo mejoras para proponerte. Simio se va a dormir la siesta.'
        : 'Simio se va a dormir la siesta.') +
      '</p>' +
      '</div>'
    );
  }
  function render() {
    const d = dsp.data || {};
    const uc = d.ultima_carga || null;
    const pendientes = d.pendientes || [];
    const sugerencias = d.sugerencias || [];
    let html =
      '<div class="more-section-header">' +
      '<button id="dsp-back" class="more-back-btn" aria-label="Volver">←</button>' +
      '<h1 class="font-bold text-lg" style="margin:0">Despioje</h1>' +
      '</div>';
    if (!uc) {
      el.innerHTML = html + emptyInicioHtml();
      wireCommon();
      return;
    }
    html += headHtml(uc, pendientes.length);
    if (pendientes.length) {
      html +=
        '<div class="dsp-sec"><h3>Esperan tu OK</h3><span class="n">' +
        pendientes.length +
        '</span></div>' +
        '<p class="dsp-sec-hint">Mientras estén acá, no suman. Aprueba lo que esté bien; borra lo que no sea un gasto tuyo.</p>' +
        pendientes.map(pendingRowHtml).join('');
    }
    if (sugerencias.length) {
      if (pendientes.length) html += '<hr class="dsp-divider">';
      html +=
        '<div class="dsp-sec"><h3>De paso, revisa esto</h3><span class="n">' +
        sugerencias.length +
        '</span></div>' +
        '<p class="dsp-sec-hint">Estos gastos <b style="color:var(--text)">ya están contados</b>. Son mejoras ' +
        'sueltas: puedes dejarlas para después sin que te falte dinero en ningún lado.</p>' +
        sugerencias.map(sugRowHtml).join('');
    }
    if (!pendientes.length && !sugerencias.length) {
      html += emptyResueltoHtml((uc.pendientes_iniciales || 0) > 0);
    }
    html +=
      '<div class="bucket" id="dsp-limpieza" style="margin-top:1.25rem">' +
      '<div class="bucket-head" role="button" tabindex="0" aria-expanded="false" aria-controls="dsp-limpieza-body">' +
      '<span class="bico" aria-hidden="true">🧹</span>' +
      '<div class="bmeta">' +
      '<div class="btitle">Limpiar lo ya cargado</div>' +
      '<div class="bsub">Borrar, mover de método o de mes</div>' +
      '</div>' +
      '<span class="badge badge-dup bcount">' +
      cargadasDelLote(uc) +
      '</span>' +
      '<span class="bchev" aria-hidden="true">⌄</span>' +
      '</div>' +
      '<div class="bucket-body" id="dsp-limpieza-body" hidden></div>' +
      '</div>';
    el.innerHTML = html;
    wireCommon();
    wirePendientes();
    wireSugerencias();
    wireLimpieza();
  }
  function wireCommon() {
    const back = el.querySelector('#dsp-back');
    if (back)
      back.addEventListener('click', () => {
        state.currentPage = null;
        navigateTo('more');
      });
  }
  function rowMsg(node, text, opts) {
    if (!node) return;
    const alCampo = !!(opts && opts.campo);
    const msg = alCampo ? node.querySelector('.dsp-msg-campo') : node.querySelector('.dsp-msg:not(.dsp-msg-campo)');
    if (!msg) return;
    msg.textContent = text;
    msg.classList.toggle('hidden', !text);
  }
  function wirePendientes() {
    el.querySelectorAll('.dsp-monto').forEach((inp) => {
      const art = inp.closest('.dsp-row');
      const btn = art && art.querySelector('.dsp-approve');
      if (!btn) return;
      const sync = () => {
        const crudo = inp.value;
        const r = parseMontoArs(crudo);
        const enBlanco = !crudo.trim();
        btn.disabled = !r.ok;
        if (r.ok || enBlanco) {
          inp.removeAttribute('aria-invalid');
          rowMsg(art, '', {
            campo: true,
          });
        } else {
          inp.setAttribute('aria-invalid', 'true');
          rowMsg(art, MONTO_ERR[r.code] || MONTO_ERR.ambiguo, {
            campo: true,
          });
        }
      };
      inp.addEventListener('input', sync);
      inp.addEventListener('blur', sync);
      sync();
    });
    el.querySelectorAll('.dsp-approve').forEach((btn) =>
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        const art = btn.closest('.dsp-row');
        const pmSel = art.querySelector('.dsp-pm');
        const perSel = art.querySelector('.dsp-period');
        const montoInp = art.querySelector('.dsp-monto');
        if (montoInp) {
          const parsed = parseMontoArs(montoInp.value);
          if (!parsed.ok) {
            rowMsg(art, MONTO_ERR[parsed.code] || MONTO_ERR.ambiguo, {
              campo: true,
            });
            montoInp.setAttribute('aria-invalid', 'true');
            btn.disabled = true;
            return;
          }
          btn.disabled = true;
          try {
            await api('/transactions/' + id, {
              method: 'PATCH',
              body: JSON.stringify({
                amount_ars: parsed.value,
                origin_currency: 'ARS',
              }),
            });
          } catch (e) {
            btn.disabled = false;
            rowMsg(art, 'No se pudo guardar el monto: ' + (e.message || 'error'));
            return;
          }
        }
        if (pmSel || perSel) {
          const patch = {};
          if (pmSel && pmSel.value) patch.payment_method_id = Number(pmSel.value);
          if (perSel && perSel.value) patch.period = perSel.value;
          if (pmSel && !pmSel.value) {
            rowMsg(art, 'Elige un método de pago antes de aprobar.');
            return;
          }
          btn.disabled = true;
          try {
            await api('/transactions/' + id, {
              method: 'PATCH',
              body: JSON.stringify(patch),
            });
          } catch (e) {
            btn.disabled = false;
            rowMsg(art, 'No se pudo guardar el método de pago: ' + (e.message || 'error'));
            return;
          }
        }
        btn.disabled = true;
        try {
          await api('/despioje/' + id + '/approve', {
            method: 'POST',
            body: JSON.stringify({}),
          });
          await reload();
        } catch (e) {
          btn.disabled = false;
          if (e.httpStatus === 409 || e.httpStatus === 404) {
            rowMsg(art, 'Este gasto ya no está pendiente. Actualizando…');
            await reload();
          } else {
            rowMsg(art, 'No se pudo aprobar: ' + (e.message || 'error'));
          }
        }
      }),
    );
    el.querySelectorAll('.dsp-reject').forEach((btn) =>
      btn.addEventListener('click', async () => {
        if (
          !confirm(
            'Descartar este gasto: no va a sumar en ningún total.\n\n' +
              'Queda guardado como descartado, así que se puede revisar después. ¿Confirmas?',
          )
        )
          return;
        const id = btn.dataset.id;
        const art = btn.closest('.dsp-row');
        btn.disabled = true;
        try {
          await api('/despioje/' + id + '/reject', {
            method: 'POST',
            body: JSON.stringify({}),
          });
          await reload();
        } catch (e) {
          btn.disabled = false;
          if (e.httpStatus === 409 || e.httpStatus === 404) {
            rowMsg(art, 'Este gasto ya no está pendiente. Actualizando…');
            await reload();
          } else {
            rowMsg(art, 'No se pudo borrar: ' + (e.message || 'error'));
          }
        }
      }),
    );
  }
  function wireSugerencias() {
    async function sugAction(btn, path, body) {
      const sid = btn.dataset.sid;
      const art = btn.closest('.dsp-row');
      btn.disabled = true;
      try {
        await api(path, {
          method: 'POST',
          body: JSON.stringify(body || {}),
        });
        await reload();
      } catch (e) {
        btn.disabled = false;
        if (e.httpStatus === 409 || e.httpStatus === 404) {
          rowMsg(art, 'Esta sugerencia ya no está disponible. Actualizando…');
          await reload();
        } else {
          rowMsg(art, 'No se pudo aplicar: ' + (e.message || 'error'));
        }
      }
    }
    el.querySelectorAll('.dsp-sug-approve').forEach((b) =>
      b.addEventListener('click', () => sugAction(b, '/suggestions/' + b.dataset.sid + '/approve')),
    );
    el.querySelectorAll('.dsp-sug-discard').forEach((b) =>
      b.addEventListener('click', () => sugAction(b, '/suggestions/' + b.dataset.sid + '/discard')),
    );
    el.querySelectorAll('.dsp-sug-delete').forEach((b) =>
      b.addEventListener('click', () => {
        if (!confirm('Eliminar el gasto sobrante. Esta acción no se puede deshacer. ¿Confirmas?')) return;
        sugAction(b, '/suggestions/' + b.dataset.sid + '/resolve-duplicate', {
          mode: 'delete',
        });
      }),
    );
  }
  const LIMPIEZA_LIMIT = 500;
  function wireLimpieza() {
    const bucket = el.querySelector('#dsp-limpieza');
    if (!bucket) return;
    const head = bucket.querySelector('.bucket-head');
    const body = bucket.querySelector('.bucket-body');
    async function fillBody() {
      const uc = (dsp.data || {}).ultima_carga || {};
      if (uc.batch_id == null) {
        body.innerHTML = '<div class="dsp-empty"><div class="t">No hay nada cargado en este lote</div></div>';
        return;
      }
      if (dsp.limpieza) {
        pintarLimpieza(dsp.limpieza);
        return;
      }
      body.innerHTML =
        '<div class="state-loading" role="status" aria-live="polite">' +
        '<div class="loading"></div><div>Buscando lo cargado…</div></div>';
      try {
        const r = await api('/transactions?batch_id=' + encodeURIComponent(uc.batch_id) + '&limit=' + LIMPIEZA_LIMIT);
        dsp.limpieza = {
          data: (r && r.data) || [],
          total: r && typeof r.total === 'number' ? r.total : null,
        };
      } catch (e) {
        body.innerHTML =
          '<div class="error-card">' +
          '<div class="et">No pude traer lo cargado</div>' +
          '<div style="font-size:0.85rem;line-height:1.4">Prueba de nuevo en un momento; ' +
          'no se perdió nada de lo que cargaste.</div>' +
          '<div class="dsp-actions"><button class="dsp-btn primary" type="button" id="dsp-limpieza-retry">Reintentar</button></div>' +
          '</div>';
        const rt = body.querySelector('#dsp-limpieza-retry');
        if (rt)
          rt.addEventListener('click', () => {
            dsp.limpieza = null;
            fillBody();
          });
        return;
      }
      pintarLimpieza(dsp.limpieza);
    }
    function pintarLimpieza(payload) {
      const rows = (payload.data || []).filter((t) => t.approval_status !== 'pendiente');
      if (!rows.length) {
        body.innerHTML = '<div class="dsp-empty"><div class="t">No hay nada cargado en este lote</div></div>';
        return;
      }
      const faltan = payload.total != null && payload.total > (payload.data || []).length;
      body.innerHTML =
        (faltan
          ? '<p class="dsp-sec-hint">Te muestro ' +
            (payload.data || []).length +
            ' de ' +
            payload.total +
            '. Para ver el resto, entra por Inicio.</p>'
          : '') + rows.map(limpiezaRowHtml).join('');
      wireLimpiezaRows();
    }
    function toggle() {
      const open = !bucket.classList.contains('open');
      bucket.classList.toggle('open', open);
      head.setAttribute('aria-expanded', String(open));
      if (open) {
        body.removeAttribute('hidden');
        fillBody();
      } else body.setAttribute('hidden', '');
      dsp.limpiezaOpen = open;
    }
    head.addEventListener('click', toggle);
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        toggle();
      }
    });
    if (dsp.limpiezaOpen) toggle();
  }
  function wireLimpiezaRows() {
    const body = el.querySelector('#dsp-limpieza-body');
    if (!body) return;
    function openMover(txid, kind) {
      const box = body.querySelector('.dsp-move[data-txid="' + txid + '"]');
      if (!box) return;
      const sel =
        kind === 'pm'
          ? '<label>Método de pago<select class="input-field dsp-move-sel">' +
            '<option value="">Elige uno…</option>' +
            dsp.methods.map(pmOptionHtml).join('') +
            '</select></label>'
          : '<label>Mes<select class="input-field dsp-move-sel">' +
            periodOptionsHtml(today().slice(0, 7)) +
            '</select></label>';
      box.innerHTML =
        '<div class="dsp-assign">' +
        sel +
        '</div>' +
        '<div class="dsp-actions">' +
        '<button class="dsp-btn dsp-move-cancel" type="button">Cancelar</button>' +
        '<button class="dsp-btn primary dsp-move-ok" type="button" data-kind="' +
        kind +
        '" data-txid="' +
        txid +
        '">Mover</button>' +
        '</div>';
      box.classList.remove('hidden');
      const sl = box.querySelector('.dsp-move-sel');
      if (sl) sl.focus();
      box.querySelector('.dsp-move-cancel').addEventListener('click', () => {
        box.classList.add('hidden');
        box.innerHTML = '';
        const trigger = body.querySelector(
          (kind === 'pm' ? '.dsp-move-pm' : '.dsp-move-period') + '[data-txid="' + txid + '"]',
        );
        if (trigger) trigger.focus();
      });
      box.querySelector('.dsp-move-ok').addEventListener('click', async (ev) => {
        const val = box.querySelector('.dsp-move-sel').value;
        if (!val) return;
        const patch =
          kind === 'pm'
            ? {
                payment_method_id: Number(val),
              }
            : {
                period: val,
              };
        ev.currentTarget.disabled = true;
        const art = box.closest('.dsp-row');
        try {
          await api('/transactions/' + txid, {
            method: 'PATCH',
            body: JSON.stringify(patch),
          });
          dsp.limpieza = null;
          await reload();
        } catch (e) {
          ev.currentTarget.disabled = false;
          rowMsg(art, 'No se pudo mover: ' + (e.message || 'error'));
        }
      });
    }
    body
      .querySelectorAll('.dsp-move-pm')
      .forEach((b) => b.addEventListener('click', () => openMover(b.dataset.txid, 'pm')));
    body
      .querySelectorAll('.dsp-move-period')
      .forEach((b) => b.addEventListener('click', () => openMover(b.dataset.txid, 'period')));
    body.querySelectorAll('.dsp-del').forEach((b) =>
      b.addEventListener('click', async () => {
        if (
          !confirm(
            '¿Borrar este gasto de Eximio? Esta acción no se puede deshacer.\n\n' +
              'Si el gasto existió pero está en el método de pago o el mes equivocado, usa "Cambiar método" o "Cambiar mes".',
          )
        )
          return;
        const art = b.closest('.dsp-row');
        b.disabled = true;
        try {
          await api('/transactions/' + b.dataset.txid, {
            method: 'DELETE',
          });
          dsp.limpieza = null;
          await reload();
        } catch (e) {
          b.disabled = false;
          rowMsg(art, 'No se pudo borrar: ' + (e.message || 'error'));
        }
      }),
    );
  }
  async function reload() {
    try {
      dsp.data = await api('/despioje');
      dsp.limpieza = null;
    } catch (e) {
      el.innerHTML =
        '<div class="more-section-header">' +
        '<button id="dsp-back" class="more-back-btn" aria-label="Volver">←</button>' +
        '<h1 class="font-bold text-lg" style="margin:0">Despioje</h1>' +
        '</div>' +
        '<div class="error-card">' +
        '<div class="et">No pude traer el despioje</div>' +
        '<div style="font-size:0.85rem;line-height:1.4">Se cortó la conexión con el servidor. ' +
        'Prueba de nuevo en un momento; no se perdió nada de lo que cargaste.</div>' +
        '<div class="dsp-actions"><button class="dsp-btn primary" type="button" id="dsp-retry">Reintentar</button></div>' +
        '</div>';
      wireCommon();
      const retry = el.querySelector('#dsp-retry');
      if (retry)
        retry.addEventListener('click', () => {
          el.innerHTML = loadingHtml();
          reload();
        });
      return;
    }
    render();
  }
  function loadingHtml() {
    return (
      '<div class="more-section-header">' +
      '<button id="dsp-back" class="more-back-btn" aria-label="Volver">←</button>' +
      '<h1 class="font-bold text-lg" style="margin:0">Despioje</h1>' +
      '</div>' +
      '<div class="state-loading" role="status" aria-live="polite">' +
      '<div class="loading"></div><div>Buscando piojos…</div></div>'
    );
  }
  el.innerHTML = loadingHtml();
  dsp.methods = (await api('/payment-methods').catch(() => [])) || [];
  await reload();
});
document.getElementById('sp-retry').addEventListener('click', function () {
  if (this.getAttribute('aria-disabled') === 'true') return;
  this.setAttribute('aria-disabled', 'true');
  this.firstElementChild.textContent = 'Reintentando…';
  location.reload();
});
document.querySelectorAll('.nav-btn').forEach((btn) =>
  btn.addEventListener('click', () => {
    if (state.currentPage === btn.dataset.page) state.currentPage = null;
    navigateTo(btn.dataset.page);
  }),
);
const fabEl = document.getElementById('btn-add-expense');
if (fabEl)
  fabEl.addEventListener('click', function () {
    const h = state.homeFilters;
    const now = thisMonth();
    const period = h
      ? h.year + '-' + String(h.month).padStart(2, '0')
      : now.year + '-' + String(now.month).padStart(2, '0');
    openExpenseSheet(
      {
        period: period,
        budget_plan_id: h ? h.segment : null,
        category_id: h ? h.categoryId : null,
        payment_method_id: h ? h.paymentMethodId : null,
        segmentKind: h ? h.segmentKind : 'global',
        segmentName: h ? h.segmentName : 'Global',
      },
      function () {
        if (state.currentPage === 'home' && typeof state.homeRefresh === 'function') {
          state.homeRefresh();
        } else {
          state.currentPage = null;
          navigateTo('home');
        }
      },
    );
  });
async function tryAutoLogin() {
  try {
    const resp = await fetch('/api/auth/session', {
      method: 'POST',
    });
    if (resp.status === 200) {
      const data = await resp.json().catch(() => ({}));
      if (data && data.token) {
        state.token = data.token;
        state.user = data.user;
        localStorage.setItem('bt_token', data.token);
        localStorage.setItem('bt_user', JSON.stringify(data.user));
        afterSignIn();
        return true;
      }
      signInFailed();
      return false;
    }
    signInFailed();
    return false;
  } catch (_) {
    signInFailed();
    return false;
  }
}
if (state.token) {
  api('/auth/me')
    .then((data) => {
      if (data) {
        state.user = data.user;
        showApp();
      }
    })
    .catch(() => {
      reauth();
    });
} else {
  reauth();
}
