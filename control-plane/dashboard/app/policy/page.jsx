'use client'

import { useState, useEffect, useCallback } from 'react'
import Modal, { Field, Input, Select, Btn } from '../../components/Modal'
import { formatCost, formatCostCompact, formatTokens, nf } from '../../lib/format'
import { namesOf, allowedBy } from '../../lib/catalog'
import { KINDS, KIND_LABELS } from '../../lib/model-kind'
import { usePermissions } from '../../components/usePermissions'
import { CONTENT_ACTIONS, ACTION_LABELS, PII_TYPES, typeLabel } from '../../lib/sensitive'
import { L, M } from '../../lib/i18n.js'

// The same limit as lib/policies.js (not imported: that module is the server's).
const PEOPLE_INSTRUCTIONS_MAX = 2000


// ─── Policy form modal ────────────────────────────────────────────────────────
// MCP tools of one server in a policy (ADR-0016): none, every one, or these.
function McpTools({ server, tools, onChange }) {
  const prefix = `${server.name}/`
  const mine = tools.filter(t => t.startsWith(prefix))
  // Its own state: "Solo estas" with nothing typed yet is still "Solo estas".
  const [mode, setMode] = useState(mine.includes(`${prefix}*`) ? 'all' : mine.length ? 'some' : 'none')
  const [text, setText] = useState(mine.filter(t => t !== `${prefix}*`).map(t => t.slice(prefix.length)).join(', '))
  const others = tools.filter(t => !t.startsWith(prefix))
  const names = v => v.split(/[\s,]+/).map(x => x.trim()).filter(Boolean).map(x => prefix + x)
  // What a gateway last saw the server offer (Herramientas MCP): a name
  // typed that it does not offer is allowed and never called, so it is
  // pointed out, not refused (the list can be older than the server).
  const offered = s => (Array.isArray(s.tools) && s.tools.length && s.tools_at && !s.tools_error ? s.tools.map(t => t?.name).filter(Boolean) : null)
  const known = offered(server)
  const unknown = known && mode === 'some' ? names(text).map(n => n.slice(prefix.length)).filter(n => !known.includes(n)) : []
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="mcp-tools">
      <span className="font-mono text-sm text-strong min-w-[140px]">/mcp/{server.name}</span>
      <select aria-label={L('Herramientas de {name}', { name: server.name })} value={mode}
              onChange={e => {
                setMode(e.target.value)
                onChange(e.target.value === 'all' ? [...others, `${prefix}*`] : e.target.value === 'some' ? [...others, ...names(text)] : others)
              }}
              className="bg-card border border-border-strong rounded-md px-2 h-9 text-sm text-strong">
        <option value="none">{L('Ninguna')}</option>
        <option value="all">{L('Todas')}</option>
        <option value="some">{L('Solo estas')}</option>
      </select>
      {mode === 'some' && (
        <input aria-label={L('Herramientas permitidas de {name}', { name: server.name })} value={text} placeholder={L('buscar, crear_ticket')}
               onChange={e => { setText(e.target.value); onChange([...others, ...names(e.target.value)]) }}
               aria-describedby={unknown.length ? `mcp-unknown-${server.name}` : undefined}
               className="flex-1 min-w-[180px] bg-card border border-border-strong rounded-md px-3 h-9 text-sm text-strong placeholder-subtle" />
      )}
      {unknown.length > 0 && (
        <p id={`mcp-unknown-${server.name}`} role="status" className="basis-full text-xs text-warn" data-testid="mcp-tools-unknown">
          {unknown.length === 1
            ? L('{name} no está entre las herramientas que ofrece el servidor: revisa el nombre.', { name: unknown[0] })
            : L('{names} no están entre las herramientas que ofrece el servidor: revisa los nombres.', { names: unknown.join(', ') })}
          {' '}{L('Ofrece: {tools}.', { tools: known.slice(0, 15).join(', ') + (known.length > 15 ? '…' : '') })}
        </p>
      )}
    </div>
  )
}

// External guardrails (ADR-0024): what each one does in this policy, on what
// goes to the model and on its answer. Prompt Shields only checks the first.
const INPUT_ONLY = ['azure_prompt_shields']
const GUARD_ACTIONS = [['off', M('No usar')], ['log', M('Registrar')], ['block', M('Bloquear')]]
const useOf = (uses, name, stage) => uses.find(u => u.name === name && u.stage === stage)?.action ?? 'off'
function setUse(uses, name, stage, action) {
  const i = uses.findIndex(u => u.name === name && u.stage === stage)
  if (action === 'off') return uses.filter((_, j) => j !== i)
  if (i >= 0) return uses.map((u, j) => (j === i ? { ...u, action } : u))
  return [...uses, { name, stage, action }]
}

function Guardrails({ guardrails, uses, onChange }) {
  return (
    <fieldset className="space-y-3" data-testid="policy-guardrails">
      <legend className="block text-xs font-semibold text-muted uppercase tracking-wide">{L('Guardrails')}</legend>
      <p className="text-xs text-subtle">
        {L('Servicios externos que revisan lo que se envía al modelo y lo que responde, después de los datos sensibles. Bloquear rechaza el pedido (403')} <span className="font-mono">guardrail_blocked</span>{L('); registrar lo deja pasar y Requests lo marca. Una respuesta en streaming se revisa por partes: con bloquear, cada parte espera su revisión y llega a saltos. El texto va al servicio de cada guardrail.')}
      </p>
      <div className="space-y-2">
        {guardrails.map(g => (
          <div key={g.id} className="flex flex-wrap items-center gap-2" data-testid="policy-guardrail">
            <span className="font-mono text-sm text-strong min-w-[140px]">{g.name}{!g.enabled && <span className="ml-1 text-xs text-subtle font-sans">{L('(apagado)')}</span>}</span>
            {['input', 'output'].map(stage => (
              <label key={stage} className="flex items-center gap-1.5 text-xs text-muted">
                {stage === 'input' ? L('Pedido') : L('Respuesta')}
                <select aria-label={L('{name}: {stage}', { name: g.name, stage: stage === 'input' ? L('pedido') : L('respuesta') })}
                        value={useOf(uses, g.name, stage)} disabled={stage === 'output' && INPUT_ONLY.includes(g.kind)}
                        onChange={e => onChange(setUse(uses, g.name, stage, e.target.value))}
                        className="bg-card border border-border-strong rounded-md px-2 h-9 text-sm text-strong disabled:opacity-50">
                  {GUARD_ACTIONS.map(([v, label]) => <option key={v} value={v}>{L(label)}</option>)}
                </select>
              </label>
            ))}
          </div>
        ))}
      </div>
    </fieldset>
  )
}

function PolicyModal({ policy, allModels, aliases, mcpServers, guardrails, configured, onSave, onClose }) {
  const isEdit = !!policy
  const [form, setForm] = useState({
    name:                policy?.name                    ?? '',
    allowAllModels:      policy?.allow_all_models        ?? false,
    allowedModels:       policy?.allowed_models          ?? [],
    allowedProviders:    policy?.allowed_providers?.length ? policy.allowed_providers : null,
    maxTokensPerRequest: policy?.max_tokens_per_request  ?? '',
    // A new policy starts with a quota; an existing one without any shows empty.
    monthlyTokenQuota:   policy ? (policy.monthly_token_quota ?? '') : 1000000,
    monthlyBudgetUsd:    policy?.monthly_budget_usd      ?? 100,
    budgetEnforced:      policy?.budget_enforced         ?? false,
    peopleInstructions:  policy?.people_instructions     ?? '',
    defaultModel:        policy?.default_model           ?? '',
    mcpTools:            policy?.mcp_tools               ?? [],
    piiAction:           policy?.pii_action              ?? 'off',
    dlpAction:           policy?.dlp_action              ?? 'off',
    piiTypeActions:            policy?.pii_type_actions               ?? {},
    requireZdr:          policy?.require_zdr             ?? false,
    requireNoTraining:   policy?.require_no_training     ?? false,
    fallbackSameModel:   policy?.fallback_same_model     ?? false,
    guardrails:          policy?.guardrails              ?? [],
  })
  const [saving, setSaving] = useState(false)
  const [error,  setError]  = useState('')
  // The list shows one kind of model at a time, chat first (lib/model-kind.js).
  const [kind,   setKind]   = useState('chat')

  function set(k, v) { setForm(f => ({ ...f, [k]: v })) }

  // A model counts as chosen when the list names any of its IDs (an alias,
  // or "provider/id"), as gateways read it; unchecking removes every one.
  const isChosen = m => namesOf(m).some(n => form.allowedModels.includes(n))
  function toggleModel(m) {
    setForm(f => {
      const names = new Set(namesOf(m))
      return {
        ...f,
        allowedModels: f.allowedModels.some(n => names.has(n))
          ? f.allowedModels.filter(n => !names.has(n))
          : [...f.allowedModels, m.model_id],
      }
    })
  }
  const outside = form.allowedModels.filter(n => !allModels.some(m => namesOf(m).includes(n)))

  function toggleProvider(id) {
    setForm(f => {
      const cur = f.allowedProviders ?? []
      return { ...f, allowedProviders: cur.includes(id) ? cur.filter(p => p !== id) : [...cur, id] }
    })
  }

  async function submit() {
    if (!form.name.trim()) { setError(L('El nombre es requerido')); return }
    if (!form.allowAllModels && form.allowedModels.length === 0) {
      setError(L('Elige al menos un modelo, o permite todos.')); return
    }
    if (form.allowedProviders && form.allowedProviders.length === 0) {
      setError(L('Elige al menos un proveedor, o permite todos.')); return
    }
    setSaving(true)
    setError('')
    try {
      const url    = isEdit ? `/api/policies/${policy.id}` : '/api/policies'
      const method = isEdit ? 'PATCH' : 'POST'
      const res    = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) { setError(data.message ?? data.error ?? L('Error al guardar')); return }
      onSave(data)
    } catch { setError(L('Error de conexión')) }
    finally { setSaving(false) }
  }

  // What the default can be (lib/default-model.js): a chat model this form
  // allows, or a route with at least one; the server checks it again.
  const asPolicy = { allow_all_models: form.allowAllModels, allowed_models: form.allowedModels, allowed_providers: form.allowedProviders }
  const usable = m => m.enabled !== false && (m.kind ?? 'chat') === 'chat' && allowedBy(asPolicy, m) &&
    (!configured.length || configured.some(c => c.id === m.provider))
  const modelOf = t => allModels.find(m => m.provider === t.provider && (m.model_id === t.model || (m.aliases ?? []).includes(t.model)))
  const defaultModels = allModels.filter(usable)
  const defaultRoutes = aliases.filter(a => a.targets.some(t => usable(modelOf(t) ?? { provider: t.provider, model_id: t.model })))
  const isRoute = form.defaultModel.startsWith('stratum/')
  const knownDefault = !form.defaultModel || defaultRoutes.some(a => `stratum/${a.name}` === form.defaultModel) ||
    defaultModels.some(m => `${m.provider}/${m.model_id}` === form.defaultModel)

  // The kinds the catalog has, each with how many of its models are chosen.
  const kinds = KINDS.filter(k => k === 'chat' || allModels.some(m => (m.kind ?? 'chat') === k))
    .map(k => ({ id: k, chosen: allModels.filter(m => (m.kind ?? 'chat') === k && isChosen(m)).length }))

  // Group models by provider
  const grouped = allModels.filter(m => (m.kind ?? 'chat') === kind).reduce((acc, m) => {
    acc[m.provider] = acc[m.provider] ?? []
    acc[m.provider].push(m)
    return acc
  }, {})

  return (
    <Modal title={isEdit ? L('Editar política') : L('Nueva política')} onClose={onClose} width="max-w-xl">
      <div className="space-y-5">
        <Field label={L('Nombre *')}>
          <Input
            placeholder={L('Ej: Engineering Policy')}
            value={form.name}
            onChange={e => set('name', e.target.value)}
            autoFocus
          />
        </Field>

        {/* Providers */}
        <Field label={L('Proveedores')} hint={L('Los que este equipo puede usar, entre los configurados en la organización.')}>
          <div className="space-y-2 mt-1">
            <label className="flex items-center gap-2 text-sm text-strong">
              <input type="radio" name="providers" checked={form.allowedProviders === null}
                onChange={() => set('allowedProviders', null)} className="accent-accent-text" />
              {L('Todos los configurados')}
            </label>
            <label className="flex items-center gap-2 text-sm text-strong">
              <input type="radio" name="providers" checked={form.allowedProviders !== null}
                onChange={() => set('allowedProviders', form.allowedProviders ?? [])} className="accent-accent-text" />
              {L('Solo estos')}
            </label>
            {form.allowedProviders !== null && (
              <div className="flex flex-wrap gap-2 pl-6">
                {[...configured, ...form.allowedProviders.filter(id => !configured.some(c => c.id === id))
                  .map(id => ({ id, label: L('{id} (sin configurar)', { id }) }))].map(p => (
                  <label key={p.id} className="flex items-center gap-1.5 text-xs text-default border border-border rounded-md px-2 py-1">
                    <input type="checkbox" checked={form.allowedProviders.includes(p.id)}
                      onChange={() => toggleProvider(p.id)} className="accent-accent-text" />
                    {p.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        </Field>

        {/* What the providers it uses must promise about the data (migration 074) */}
        <fieldset className="space-y-2" data-testid="policy-data-terms">
          <legend className="block text-xs font-semibold text-muted uppercase tracking-wide">{L('Qué deben prometer los proveedores')}</legend>
          {[
            { k: 'requireZdr', mark: 'zdr', label: L('Solo proveedores sin retención de datos (ZDR)'), code: 'provider_not_zdr' },
            { k: 'requireNoTraining', mark: 'noTraining', label: L('Solo proveedores sin entrenamiento'), code: 'provider_may_train' },
          ].map(r => {
            const marked = configured.filter(c => c[r.mark])
            return (
              <label key={r.k} className="flex items-start gap-2.5 text-sm text-default">
                <input type="checkbox" className="accent-accent-text mt-0.5" checked={form[r.k]} data-testid={`policy-${r.mark}`}
                       onChange={e => set(r.k, e.target.checked)} />
                <span>
                  {r.label}
                  <span className="block text-xs text-muted mt-0.5">
                    {!configured.length
                      ? L('Se marcan en Proveedores.')
                      : marked.length
                        ? L('Marcados en Proveedores: {list}.', { list: marked.map(c => c.label).join(', ') })
                        : L('Ningún proveedor está marcado así en Proveedores: el equipo no podría usar ningún modelo.')}
                    {' '}{L('El gateway rechaza los demás (403')} <span className="font-mono">{r.code}</span>{L('). Gateways 1.4 o posterior.')}
                  </span>
                </span>
              </label>
            )
          })}
        </fieldset>

        {/* The same model at another provider, from the catalog (ADR-0034) */}
        <label className="flex items-start gap-2.5 text-sm text-default">
          <input type="checkbox" className="accent-accent-text mt-0.5" checked={form.fallbackSameModel} data-testid="policy-fallback"
                 onChange={e => set('fallbackSameModel', e.target.checked)} />
          <span>
            {L('Respaldo en otro proveedor con el mismo modelo')}
            <span className="block text-xs text-muted mt-0.5">
              {L('Si un proveedor falla antes de responder, el pedido va al mismo modelo y versión en otro proveedor configurado que esta política permite, según el catálogo (por ejemplo, Claude en Anthropic y en Google Cloud). Gateways 1.4 o posterior.')}
            </span>
          </span>
        </label>

        {/* Models */}
        <Field label={L('Modelos')}>
          <div className="space-y-2 mt-1">
            <label className="flex items-center gap-2 text-sm text-strong">
              <input type="radio" name="models" checked={form.allowAllModels}
                onChange={() => set('allowAllModels', true)} className="accent-accent-text" />
              {L('Todos los modelos de esos proveedores')}
            </label>
            <label className="flex items-center gap-2 text-sm text-strong">
              <input type="radio" name="models" checked={!form.allowAllModels}
                onChange={() => set('allowAllModels', false)} className="accent-accent-text" />
              {L('Solo los elegidos')}
            </label>
          </div>
          {!form.allowAllModels && (
          <div className="space-y-3 mt-3">
            {kinds.length > 1 && (
              <div role="group" aria-label={L('Tipo de modelo')} className="flex flex-wrap gap-1.5">
                {kinds.map(k => (
                  <button key={k.id} type="button" onClick={() => setKind(k.id)} aria-pressed={kind === k.id}
                    className={`min-h-[32px] px-3 rounded-full text-xs border ${kind === k.id
                      ? 'bg-ink border-ink text-on-ink' : 'bg-card border-border-strong text-strong hover:bg-raised'}`}>
                    {KIND_LABELS[k.id]}{k.chosen > 0 ? ` · ${k.chosen}` : ''}
                  </button>
                ))}
              </div>
            )}
            {Object.keys(grouped).length === 0 && (
              <p className="text-xs text-muted">{L('No hay modelos de este tipo en el catálogo.')}</p>
            )}
            {Object.entries(grouped).map(([provider, models]) => (
              <div key={provider}>
                <div className="text-xs text-muted uppercase tracking-wide mb-1.5">{provider}</div>
                <div className="space-y-1">
                  {models.map(m => {
                    const checked = isChosen(m)
                    return (
                      <label
                        key={m.model_id}
                        className={`flex items-center justify-between gap-3 px-3 py-2 rounded-lg cursor-pointer border transition-colors
                          ${checked
                            ? 'bg-accent/10 border-accent-text/40'
                            : 'bg-card border-border hover:border-border-strong'}`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleModel(m)}
                            className="accent-accent-text"
                          />
                          <span className="text-sm text-strong">{m.display_name}</span>
                          <span className="font-mono text-xs text-muted truncate"
                            title={(m.aliases ?? []).length ? L('También: {v1}', { v1: m.aliases.join(', ') }) : undefined}>
                            {m.model_id}{(m.aliases ?? []).length ? L(' (+{length} alias)', { length: m.aliases.length }) : ''}
                          </span>
                        </div>
                        <div className="text-xs text-subtle tabular-nums">
                          {m.cost_per_1k_output_tokens == null
                            ? L('Sin precio')
                            : L('{price}/1M salida', { price: formatCost(parseFloat(m.cost_per_1k_output_tokens) * 1000) })}
                        </div>
                      </label>
                    )
                  })}
                </div>
              </div>
            ))}
            {outside.length > 0 && (
              <p className="text-xs text-muted">{L('También permitidos, fuera del catálogo: {v}', { v: outside.join(', ') })}
              </p>
            )}
          </div>
          )}
        </Field>

        {/* Default model (H-09) */}
        <Field label={L('Modelo predeterminado')}
               hint={!form.defaultModel
                 ? L('Con el que empieza el chat de quienes tienen esta política, y adonde van los pedidos que no indican modelo. Sin uno, el portal empieza con el primero de la lista.')
                 : isRoute
                   ? L('Si el primer modelo de la ruta no se puede usar o su proveedor falla, va al siguiente. Owners, Admins y responsables de sus equipos reciben un aviso.')
                   : L('Sin respaldo: si deja de estar disponible, las personas empiezan con otro modelo. Con una ruta (Modelos → Rutas) hay un segundo modelo.')}>
          <Select value={form.defaultModel} onChange={e => set('defaultModel', e.target.value)} aria-label={L('Modelo predeterminado')}>
            <option value="">{L('Ninguno')}</option>
            {defaultRoutes.length > 0 && (
              <optgroup label={L('Rutas: con respaldo')}>
                {defaultRoutes.map(a => <option key={a.name} value={`stratum/${a.name}`}>stratum/{a.name}{a.description ? ` · ${a.description}` : ''}</option>)}
              </optgroup>
            )}
            {defaultModels.length > 0 && (
              <optgroup label={L('Modelos de chat')}>
                {defaultModels.map(m => <option key={`${m.provider}/${m.model_id}`} value={`${m.provider}/${m.model_id}`}>{m.display_name} · {m.provider}</option>)}
              </optgroup>
            )}
            {!knownDefault && <option value={form.defaultModel}>{L('{defaultModel} (esta política no lo permite)', { defaultModel: form.defaultModel })}</option>}
          </Select>
        </Field>

        {/* MCP tools (ADR-0016) */}
        {mcpServers.length > 0 && (
          <Field label={L('Herramientas MCP')}
                 hint={L('Las que los agentes y aplicaciones de estos equipos pueden llamar a través del gateway. Las demás no se listan, y llamarlas se rechaza. Solo estas: los nombres, separados por coma.')}>
            <div className="space-y-2 mt-1">
              {mcpServers.map(s => (
                <McpTools key={s.id} server={s} tools={form.mcpTools} onChange={t => set('mcpTools', t)} />
              ))}
            </div>
          </Field>
        )}

        {/* Limits */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label={L('Máx. tokens por pedido')} hint={L('De respuesta. El gateway baja a este número los pedidos que piden más. Vacío: sin límite.')}>
            <Input
              type="number" min="1" placeholder={L('Sin límite')}
              value={form.maxTokensPerRequest ?? ''}
              onChange={e => set('maxTokensPerRequest', e.target.value === '' ? null : parseInt(e.target.value))}
            />
          </Field>
          <Field label={L('Cuota mensual (tokens)')} hint={L('La aplica el gateway, por equipo. Vacío: sin cuota.')}>
            <Input
              type="number" min="1" placeholder={L('Sin cuota')}
              value={form.monthlyTokenQuota ?? ''}
              onChange={e => set('monthlyTokenQuota', e.target.value === '' ? null : parseInt(e.target.value))}
            />
          </Field>
          <Field label={L('Presupuesto mensual (US$)')} hint={form.budgetEnforced
            ? L('El gateway corta al llegar, con el gasto que calcula el control plane.')
            : L('Referencia para seguir el gasto; no corta pedidos.')}>
            <Input
              type="number"
              step="0.01"
              value={form.monthlyBudgetUsd}
              onChange={e => set('monthlyBudgetUsd', parseFloat(e.target.value))}
            />
          </Field>
        </div>

        <label className="flex items-start gap-2.5 text-sm text-default">
          <input type="checkbox" className="accent-accent-text mt-0.5" checked={form.budgetEnforced}
                 onChange={e => set('budgetEnforced', e.target.checked)} />
          <span>
            {L('Cortar los pedidos al llegar al presupuesto')}
            <span className="block text-xs text-muted mt-0.5">
              {L('Para cada equipo, con su presupuesto propio si tiene uno. El gasto llega a los gateways con cada sincronización, así que puede pasarse por lo que se gaste en ese minuto. Gateways 0.3 o posterior.')}
            </span>
          </span>
        </label>

        <fieldset className="space-y-3" data-testid="policy-sensitive">
          <legend className="block text-xs font-semibold text-muted uppercase tracking-wide">{L('Datos sensibles')}</legend>
          <p className="text-xs text-subtle">
            {L('El gateway revisa cada pedido antes de enviarlo al proveedor. Ocultar los cambia por [REDACTED:TIPO]; bloquear lo rechaza (403')} <span className="font-mono">sensitive_data_detected</span>{L('). En los dos casos y al registrar, Requests dice qué encontró, nunca el dato.')}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label={L('Datos personales')} hint={L('Emails, teléfonos, tarjetas, cédulas, SSN y direcciones IP.')}>
              <Select value={form.piiAction} onChange={e => set('piiAction', e.target.value)}>
                {CONTENT_ACTIONS.map(a => <option key={a} value={a}>{ACTION_LABELS[a]}</option>)}
              </Select>
            </Field>
            <Field label={L('Credenciales')} hint={L('Claves de API y tokens: lo que no tiene que salir de la red.')}>
              <Select value={form.dlpAction} onChange={e => set('dlpAction', e.target.value)}>
                {CONTENT_ACTIONS.map(a => <option key={a} value={a}>{ACTION_LABELS[a]}</option>)}
              </Select>
            </Field>
          </div>
          {/* An action per kind of personal data (migration 070). */}
          <details className="text-sm" open={Object.keys(form.piiTypeActions).length > 0} data-testid="policy-pii-types">
            <summary className="cursor-pointer text-xs text-accent-text">{L('Una acción distinta por tipo de dato personal')}</summary>
            <p className="text-xs text-subtle mt-2">
              {L('Por ejemplo, solo registrar los emails, para que el modelo pueda escribirle a alguien o responder un correo (los resultados de Gmail están llenos de direcciones), y bloquear cédulas y tarjetas. Lo que no cambies sigue la acción de arriba. Gateways 1.4 o posterior; los anteriores usan la de arriba para todos.')}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
              {PII_TYPES.map(t => (
                <Field key={t} label={typeLabel(t)}>
                  <Select value={form.piiTypeActions[t] ?? ''} data-testid={`policy-pii-${t}`}
                    onChange={e => set('piiTypeActions', Object.fromEntries(Object.entries({ ...form.piiTypeActions, [t]: e.target.value }).filter(([, a]) => a)))}>
                    <option value="">{L('Como los demás ({action})', { action: ACTION_LABELS[form.piiAction] })}</option>
                    {CONTENT_ACTIONS.map(a => <option key={a} value={a}>{ACTION_LABELS[a]}</option>)}
                  </Select>
                </Field>
              ))}
            </div>
          </details>
        </fieldset>

        {guardrails.length > 0 && <Guardrails guardrails={guardrails} uses={form.guardrails} onChange={u => set('guardrails', u)} />}

        <Field label={L('Instrucciones para personas')}
               hint={L('El gateway se las da al modelo primero, solo en los pedidos que una aplicación hace por una persona (como el portal de chat); nunca a agentes ni a claves propias. La aplicación puede mostrarlas. Cuentan como tokens de entrada en cada pedido. Hasta {PEOPLE_INSTRUCTIONS_MAX} caracteres; gateways 0.3 o posterior.', { PEOPLE_INSTRUCTIONS_MAX })}>
          <textarea
            rows={4} maxLength={PEOPLE_INSTRUCTIONS_MAX}
            placeholder={L('Por ejemplo: si falta contexto para responder bien, pregunta antes de responder.')}
            value={form.peopleInstructions}
            onChange={e => set('peopleInstructions', e.target.value)}
            className="w-full bg-card border border-border-strong rounded-md px-3 py-2 text-sm text-strong placeholder-subtle focus:outline-none focus:ring-2 focus:ring-accent-text/30 focus:border-accent-text transition-all"
          />
          <div className="text-xs text-muted mt-1 tabular text-right">{form.peopleInstructions.length} / {PEOPLE_INSTRUCTIONS_MAX}</div>
        </Field>

        {error && <p className="text-xs text-err">{error}</p>}

        <div className="flex gap-3 pt-1">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn onClick={submit} disabled={saving} className="flex-1">
            {saving ? L('Guardando…') : isEdit ? L('Guardar cambios') : L('Crear política')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

// ─── Default model, as the console sees it (lib/default-model.js) ─────────────
function DefaultModel({ policy }) {
  const st = policy.default_state ?? { state: 'none' }
  const tone = { degraded: 'text-warn', falling_back: 'text-warn', unusable: 'text-err' }[st.state]
  const said = {
    degraded: L('Sin su primer modelo: {detail}', { detail: st.detail }),
    falling_back: L('Usando su segundo modelo: {detail}', { detail: st.detail }),
    unusable: L('No se puede usar: {detail}', { detail: st.detail }),
  }[st.state]
  return (
    <div data-testid="default-model">
      <div className="text-xs text-muted mb-2">{L('Modelo predeterminado')}</div>
      {!policy.default_model ? (
        <span className="text-xs text-muted">{L('Ninguno: el portal empieza con el primero de la lista')}</span>
      ) : (
        <div className="space-y-1">
          <span className="text-xs border border-border rounded px-2 py-0.5 font-mono text-default">{policy.default_model}</span>
          {said
            ? <p role="status" className={`text-xs ${tone}`}>{said}</p>
            : <span className="ml-2 text-xs text-muted">{st.route ? (st.fallback ? L('con respaldo') : L('su ruta tiene un solo modelo usable')) : L('sin respaldo')}</span>}
        </div>
      )}
    </div>
  )
}

// ─── Delete confirm ───────────────────────────────────────────────────────────
function DeleteConfirm({ policy, onConfirm, onClose }) {
  const [deleting, setDeleting] = useState(false)
  const [error,    setError]    = useState('')

  async function confirm() {
    setDeleting(true)
    const res  = await fetch(`/api/policies/${policy.id}`, { method: 'DELETE' })
    const data = await res.json()
    if (!res.ok) { setError(data.message ?? data.error); setDeleting(false); return }
    onConfirm()
  }

  return (
    <Modal title={L('Eliminar política')} onClose={onClose} width="max-w-sm">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {L('¿Eliminas')} <strong className="text-strong">"{policy.name}"</strong>{L('? Esta acción no se puede deshacer.')}
        </p>
        {error && <p className="text-xs text-err">{error}</p>}
        <div className="flex gap-3">
          <Btn variant="secondary" onClick={onClose} className="flex-1">{L('Cancelar')}</Btn>
          <Btn variant="danger" onClick={confirm} disabled={deleting} className="flex-1">
            {deleting ? L('Eliminando…') : L('Eliminar')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function PolicyPage() {
  const { can } = usePermissions()
  const canManage = can('policies.manage')
  const [policies,  setPolicies]  = useState([])
  const [allModels, setAllModels] = useState([])
  const [aliases,   setAliases]   = useState([])
  const [mcpServers, setMcpServers] = useState([])
  const [guardrails, setGuardrails] = useState([])
  const [configured, setConfigured] = useState([])
  const [loading,   setLoading]   = useState(true)
  const [modal,     setModal]     = useState(null) // null | 'create' | { edit: p } | { delete: p }

  const load = useCallback(async () => {
    setLoading(true)
    const [p, m, prov, al, mcp, grd] = await Promise.all([
      fetch('/api/policies').then(r => r.json()),
      fetch('/api/models').then(r => r.json()),
      // Roles without providers.read (team managers) get 403: the form then lists none.
      fetch('/api/internal/providers').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/model-aliases').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/mcp-servers').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/guardrails').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    setPolicies(p)
    setAllModels(m)
    setAliases(al?.aliases ?? [])
    setMcpServers(mcp?.servers ?? [])
    setGuardrails(grd?.guardrails ?? [])
    const names = new Map((prov?.providers ?? []).map(c => [c.provider, c.provider_label ?? c.provider]))
    // Marked only when every enabled configuration of the provider is, as
    // the console checks a default model (lib/default-model.js).
    const enabled = (prov?.providers ?? []).filter(c => c.enabled)
    const every = (id, k) => enabled.some(c => c.provider === id) && enabled.filter(c => c.provider === id).every(c => c[k])
    setConfigured([...names].map(([id, label]) => ({ id, label, zdr: every(id, 'zdr'), noTraining: every(id, 'no_training') })))
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  function handleSave() { setModal(null); load() }

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-screen-xl space-y-5">

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Políticas')}</h1>
          <p className="text-sm text-muted mt-0.5">
            {L('Qué modelos y proveedores puede usar cada equipo, y cuántos tokens por mes.')}
          </p>
        </div>
        {canManage && <Btn onClick={() => setModal('create')}>{L('+ Nueva política')}</Btn>}
      </div>

      {loading ? (
        <div className="text-center text-muted text-sm py-10">{L('Cargando…')}</div>
      ) : (
        policies.map(policy => {
          const budget = parseFloat(policy.monthly_budget_usd ?? 0)
          return (
            <div key={policy.id} className="bg-card border border-border rounded-card overflow-hidden">

              {/* Header */}
              <div className="px-5 py-4 border-b border-border flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-semibold text-strong">{policy.name}</span>
                  <span className="ml-3 text-xs text-muted">
                    {policy.teams_using == 1 ? L('1 equipo asignado') : L('{n} equipos asignados', { n: policy.teams_using })}
                  </span>
                </div>
                {canManage && <div className="flex gap-2">
                  <button
                    onClick={() => setModal({ edit: policy })}
                    className="text-xs text-muted hover:text-strong px-3 py-1.5 rounded-lg border border-border hover:bg-raised transition-colors"
                  >
                    {L('Editar')}
                  </button>
                  <button
                    onClick={() => setModal({ delete: policy })}
                    className="text-xs text-err hover:text-err px-3 py-1.5 rounded-lg border border-err/30 hover:bg-err-light transition-colors"
                  >
                    {L('Eliminar')}
                  </button>
                </div>}
              </div>

              {/* Stats */}
              <div className="p-5 grid grid-cols-1 sm:grid-cols-3 gap-5">
                <div>
                  <div className="text-xs text-muted mb-1">{L('Cuota de tokens por mes')}</div>
                  <div className="text-lg font-semibold text-strong tabular">
                    {policy.monthly_token_quota ? formatTokens(policy.monthly_token_quota) : L('Sin límite')}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted mb-1">{L('Presupuesto mensual')}</div>
                  <div className="text-lg font-semibold text-strong tabular">{budget > 0 ? formatCostCompact(budget) : '—'}</div>
                  {budget > 0 && (
                    <div className="text-xs text-muted mt-0.5">{policy.budget_enforced ? L('Corta al llegar') : L('Referencia')}</div>
                  )}
                </div>
                <div>
                  <div className="text-xs text-muted mb-1">{L('Máx. tokens por pedido')}</div>
                  <div className="text-lg font-semibold text-strong tabular">
                    {policy.max_tokens_per_request ? nf(policy.max_tokens_per_request) : L('Sin límite')}
                  </div>
                </div>
              </div>

              {/* Providers and models */}
              <div className="px-5 pb-5 space-y-3">
                <div>
                  <div className="text-xs text-muted mb-2">{L('Proveedores')}</div>
                  {(policy.allowed_providers ?? []).length === 0 ? (
                    <span className="text-xs text-muted">{L('Todos los configurados')}</span>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {policy.allowed_providers.map(p => (
                        <span key={p} className="text-xs border border-border rounded px-2 py-0.5 font-mono text-default">{p}</span>
                      ))}
                    </div>
                  )}
                </div>
                {(policy.require_zdr || policy.require_no_training) && (
                  <div data-testid="policy-data-terms-summary">
                    <div className="text-xs text-muted mb-2">{L('Qué deben prometer los proveedores')}</div>
                    <div className="flex flex-wrap gap-2">
                      {policy.require_zdr && <span className="text-xs border border-border rounded px-2 py-0.5 text-default">{L('Sin retención (ZDR)')}</span>}
                      {policy.require_no_training && <span className="text-xs border border-border rounded px-2 py-0.5 text-default">{L('Sin entrenamiento')}</span>}
                    </div>
                  </div>
                )}
                {policy.fallback_same_model && (
                  <div className="text-xs text-default" data-testid="policy-fallback-summary">{L('Con respaldo en otro proveedor con el mismo modelo')}</div>
                )}
                <DefaultModel policy={policy} />
                <div data-testid="policy-sensitive-summary">
                  <div className="text-xs text-muted mb-2">{L('Datos sensibles')}</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    <span><span className="text-muted">{L('Personales:')}</span> <span className={(policy.pii_action ?? 'off') === 'off' ? 'text-muted' : 'text-strong'}>{ACTION_LABELS[policy.pii_action ?? 'off']}</span>{Object.keys(policy.pii_type_actions ?? {}).length > 0 && <span className="text-muted">{L(' (con excepciones: {types})', { types: Object.entries(policy.pii_type_actions).map(([t, a]) => `${typeLabel(t)}: ${ACTION_LABELS[a]}`).join(', ') })}</span>}</span>
                    <span><span className="text-muted">{L('Credenciales:')}</span> <span className={(policy.dlp_action ?? 'off') === 'off' ? 'text-muted' : 'text-strong'}>{ACTION_LABELS[policy.dlp_action ?? 'off']}</span></span>
                  </div>
                </div>
                {(policy.mcp_tools ?? []).length > 0 && (
                  <div>
                    <div className="text-xs text-muted mb-2">{L('Herramientas MCP')}</div>
                    <div className="flex flex-wrap gap-2">
                      {policy.mcp_tools.map(t => (
                        <span key={t} className="text-xs border border-border rounded px-2 py-0.5 font-mono text-default">{t.endsWith('/*') ? L('{v1}: todas', { v1: t.slice(0, -2) }) : t}</span>
                      ))}
                    </div>
                  </div>
                )}
                {(policy.guardrails ?? []).length > 0 && (
                  <div data-testid="policy-guardrails-summary">
                    <div className="text-xs text-muted mb-2">{L('Guardrails')}</div>
                    <div className="flex flex-wrap gap-2">
                      {policy.guardrails.map(u => (
                        <span key={`${u.name}/${u.stage}`} className="text-xs border border-border rounded px-2 py-0.5 text-default">
                          <span className="font-mono">{u.name}</span>: {u.stage === 'input' ? L('pedido') : L('respuesta')}, {u.action === 'block' ? L('bloquea') : L('registra')}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {policy.people_instructions && (
                  <div>
                    <div className="text-xs text-muted mb-2">{L('Instrucciones para personas')}</div>
                    <p className="text-sm text-default whitespace-pre-wrap border-l-2 border-border pl-3">{policy.people_instructions}</p>
                  </div>
                )}
                <div>
                  <div className="text-xs text-muted mb-2">{L('Modelos')}</div>
                  {policy.allow_all_models ? (
                    <span className="text-xs text-muted">{L('Todos')}</span>
                  ) : (policy.allowed_models ?? []).length === 0 ? (
                    <span className="text-xs text-err">{L('Ninguno: el gateway rechaza todos los pedidos de este equipo')}</span>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {policy.allowed_models.map(model => (
                        <span key={model} className="text-xs border border-border rounded px-2 py-0.5 font-mono text-default">
                          {model}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )
        })
      )}

      {/* Modals */}
      {modal === 'create' && (
        <PolicyModal allModels={allModels} aliases={aliases} mcpServers={mcpServers} guardrails={guardrails} configured={configured} onSave={handleSave} onClose={() => setModal(null)} />
      )}
      {modal?.edit && (
        <PolicyModal policy={modal.edit} allModels={allModels} aliases={aliases} mcpServers={mcpServers} guardrails={guardrails} configured={configured} onSave={handleSave} onClose={() => setModal(null)} />
      )}
      {modal?.delete && (
        <DeleteConfirm policy={modal.delete} onConfirm={handleSave} onClose={() => setModal(null)} />
      )}
    </div>
  )
}
