'use client'
// Conectores (ADR-0028, lib/connectors.js): packages of MCP servers per
// provider (Google Workspace...), kept current by a feed. Installing one
// creates its servers, adds their scopes to the SSO and allows them in the
// policies chosen; scope and URL changes from the feed wait for approval.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import Modal, { Btn } from '../../components/Modal'
import { L } from '../../lib/i18n.js'

const box = 'mt-0.5 h-4 w-4 accent-accent-text'

async function call(url, init) {
  const res = await fetch(url, init).catch(() => null)
  const data = res ? await res.json().catch(() => ({})) : {}
  return { ok: Boolean(res?.ok), data }
}

// What has to be done outside Stratum, from the connector's own data.
function Setup({ setup, guide }) {
  if (!setup) return null
  return (
    <details className="text-xs" data-testid="connector-setup">
      <summary className="cursor-pointer text-accent-text">{L('Qué hay que hacer en el proveedor')}</summary>
      <div className="mt-2 space-y-2 text-default">
        <div>
          {L('Dirección de retorno del cliente OAuth (la del ingreso con SSO):')}{' '}
          <code className="font-mono text-strong break-all select-all">{setup.redirectUri ?? L('falta STRATUM_CONSOLE_URL')}</code>
        </div>
        <div>
          {L('APIs a habilitar en el proyecto del cliente:')}
          <ul className="mt-1 flex flex-wrap gap-1">{setup.apis.map(a => <li key={a}><code className="font-mono bg-raised rounded px-1.5 py-0.5 select-all">{a}</code></li>)}</ul>
        </div>
        <div>
          {L('Scopes a declarar en la pantalla de consentimiento (acceso a datos):')}
          <ul className="mt-1 flex flex-col gap-0.5">{setup.scopes.map(s => <li key={s}><code className="font-mono select-all">{s}</code></li>)}</ul>
        </div>
        {setup.missingScopes.length > 0 && (
          <p className="text-warn">{L('El ingreso con SSO no pide todavía {n} de estos scopes: guarda el ingreso con SSO otra vez o aprueba la actualización.', { n: setup.missingScopes.length })}</p>
        )}
        {guide && <a href={guide} target="_blank" rel="noreferrer" className="text-accent-text underline underline-offset-2">{L('La guía completa, paso a paso')}</a>}
      </div>
    </details>
  )
}

function InstallModal({ connector, mode, servers, onClose, onDone }) {
  const offered = mode === 'add' ? connector.apps.filter(a => connector.installed.newApps.includes(a.name)) : connector.apps.filter(a => !a.retired)
  const [apps, setApps] = useState(() => offered.filter(a => mode === 'add' || a.default).map(a => a.name))
  const [policies, setPolicies] = useState(null)
  const [chosen, setChosen] = useState([])
  const [takeOver, setTakeOver] = useState([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    fetch('/api/policies').then(r => r.ok ? r.json() : []).then(p => setPolicies(Array.isArray(p) ? p : [])).catch(() => setPolicies([]))
  }, [])
  const flip = (list, set, v) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v])
  const clashes = servers.filter(s => apps.includes(s.name) && s.connector_id !== connector.id)

  async function save() {
    setSaving(true); setError('')
    const { ok, data } = await call(`/api/connectors/${connector.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: mode, apps, policyIds: chosen, takeOver }),
    })
    setSaving(false)
    if (!ok) return setError(data.message ?? L('No se pudo instalar.'))
    onDone(data)
  }

  return (
    <Modal title={mode === 'add' ? L('Agregar aplicaciones de {name}', { name: connector.name }) : L('Instalar {name}', { name: connector.name })} onClose={onClose} width="max-w-xl">
      <div className="space-y-4 text-sm">
        <p className="text-xs text-muted">{L('Cada aplicación es un servidor MCP con la cuenta de cada persona: al entrar con SSO, la persona da permiso a sus datos una sola vez. Quedan siempre disponibles en las aplicaciones; el modelo ve una línea de cada una y la abre cuando la necesita.')}</p>
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-strong mb-1">{L('Aplicaciones')}</legend>
          {offered.map(a => (
            <label key={a.name} className="flex items-start gap-2.5">
              <input type="checkbox" className={box} checked={apps.includes(a.name)} onChange={() => flip(apps, setApps, a.name)} data-testid={`connector-app-${a.name}`} />
              <span><span className="text-strong">{a.title}</span> <span className="font-mono text-xs text-muted">/mcp/{a.name}</span><span className="block text-xs text-muted">{a.description}</span></span>
            </label>
          ))}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-strong mb-1">{L('Políticas que las permiten')}</legend>
          <p className="text-xs text-muted">{L('Los equipos de estas políticas pueden usar todas sus herramientas. Las demás políticas no cambian: puedes sumarlas después desde Políticas.')}</p>
          {policies === null ? <p className="text-xs text-muted">{L('Cargando…')}</p> : policies.map(p => (
            <label key={p.id} className="flex items-start gap-2.5">
              <input type="checkbox" className={box} checked={chosen.includes(p.id)} onChange={() => flip(chosen, setChosen, p.id)} />
              <span>{p.name} <span className="text-xs text-muted">{Number(p.teams_using) === 1 ? L('· 1 equipo') : L('· {n} equipos', { n: p.teams_using })}</span></span>
            </label>
          ))}
        </fieldset>
        {clashes.length > 0 && (
          <fieldset className="space-y-2" data-testid="connector-clashes">
            <legend className="text-xs font-semibold text-warn mb-1">{L('Ya hay servidores con esos nombres')}</legend>
            {clashes.map(s => (
              <label key={s.id} className="flex items-start gap-2.5">
                <input type="checkbox" className={box} checked={takeOver.includes(s.name)} onChange={() => flip(takeOver, setTakeOver, s.name)} />
                <span>{L('Reemplazar /mcp/{name}: el conector toma el servidor, con su dirección, credencial y scopes. Su credencial actual se borra.', { name: s.name })}</span>
              </label>
            ))}
          </fieldset>
        )}
        {error && <p role="alert" className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Btn variant="secondary" onClick={onClose}>{L('Cancelar')}</Btn>
          <Btn disabled={saving || !apps.length || clashes.some(s => !takeOver.includes(s.name))} onClick={save}>
            {saving ? L('Instalando…') : mode === 'add' ? L('Agregar') : L('Instalar')}
          </Btn>
        </div>
      </div>
    </Modal>
  )
}

export default function Connectors({ canInstall, servers, onChanged }) {
  const [data, setData] = useState(null)
  const [installing, setInstalling] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { ok, data: d } = await call('/api/connectors')
    setData(ok ? d : { connectors: [], feed: null })
  }, [])
  useEffect(() => { load() }, [load])

  const after = (d) => { setData(d); onChanged() }
  async function act(c, body, method = 'POST') {
    setBusy(true); setError('')
    const { ok, data: d } = await call(`/api/connectors/${c.id}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined,
    })
    setBusy(false)
    if (!ok) return setError(d.message ?? L('No se pudo completar.'))
    after(d)
  }
  async function refresh() {
    setBusy(true); setError('')
    const { ok, data: d } = await call('/api/connectors', { method: 'POST' })
    setBusy(false)
    if (!ok) return setError(d.message ?? L('No se pudo leer el catálogo.'))
    if (!d.result?.ok) setError(L('No se pudo leer el catálogo de conectores: {message}', { message: d.result?.message ?? '' }))
    after(d)
  }

  // Nothing to offer and nobody who could look for it: nothing shown.
  if (!data || (!data.connectors.length && !data.feed?.error && !canInstall)) return null
  return (
    <section className="bg-card border border-border rounded-card p-5 space-y-4" aria-label={L('Conectores')} data-testid="connectors">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 max-w-3xl">
          <h2 className="text-base font-semibold text-strong">{L('Conectores')}</h2>
          <p className="text-xs text-muted">{L('Paquetes de servidores MCP por proveedor, que se mantienen al día solos. Los textos se actualizan solos; un cambio de scopes o de dirección espera tu aprobación.')}</p>
          {data.feed?.error && <p className="text-xs text-warn">{L('El catálogo no se pudo leer: {error}', { error: data.feed.error })}</p>}
        </div>
        {canInstall && <Btn variant="secondary" disabled={busy} onClick={refresh}>{L('Buscar actualizaciones')}</Btn>}
      </div>
      {error && <p role="alert" className="text-xs text-err bg-err-light rounded-lg px-3 py-2">{error}</p>}
      {!data.connectors.length && (
        <p className="text-xs text-muted">{data.feedUrl
          ? L('Todavía no se leyó el catálogo de conectores: la consola lo lee unos minutos después de arrancar, o ahora con Buscar actualizaciones.')
          : L('El catálogo de conectores está apagado (STRATUM_CONNECTOR_CATALOG_URL=off): se aplica a mano con stratum-admin connectors-update --file.')}</p>
      )}
      {data.connectors.map(c => {
        const i = c.installed
        return (
          <div key={c.id} className="border-t border-border pt-4 space-y-2" data-testid={`connector-${c.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="font-semibold text-strong">{c.name}</span>
                <span className="ml-2 text-xs text-muted">{i ? L('Instalado · {apps}', { apps: i.servers.map(s => s.name).join(', ') }) : c.apps.filter(a => !a.retired).map(a => a.title).join(', ')}</span>
              </div>
              {canInstall && (i ? (
                <div className="flex flex-wrap gap-1">
                  {i.newApps.length > 0 && <Btn variant="secondary" disabled={busy} onClick={() => setInstalling({ c, mode: 'add' })}>{L('Agregar aplicaciones')}</Btn>}
                  <Btn variant="secondary" disabled={busy} onClick={() => window.confirm(L('¿Desinstalar {name}? Se borran sus servidores y se quitan de las políticas.', { name: c.name })) && act(c, null, 'DELETE')}>{L('Desinstalar')}</Btn>
                </div>
              ) : c.ssoMatches ? (
                <Btn disabled={busy} onClick={() => setInstalling({ c, mode: 'install' })} data-testid={`connector-install-${c.id}`}>{L('Instalar')}</Btn>
              ) : (
                <span className="text-xs text-muted">{L('Para instalarlo, primero configura el')} <Link href="/sso" className="text-accent-text underline underline-offset-2">{L('ingreso con SSO')}</Link> {L('con {name}.', { name: c.name })}</span>
              ))}
            </div>
            {i?.pending && (
              <div className="bg-warn-light rounded-lg px-3 py-2 text-xs space-y-1" data-testid="connector-pending">
                <div className="font-semibold text-strong">{L('Actualización que espera tu aprobación (versión {version})', { version: i.pending.version })}</div>
                <ul className="space-y-0.5">
                  {i.pending.changes.map((ch, n) => (
                    <li key={n}>
                      <span className="font-mono">{ch.app}</span>{' '}
                      {ch.field === 'url'
                        ? <>{L('cambia de dirección:')} <code className="font-mono break-all">{ch.from}</code> → <code className="font-mono break-all">{ch.to}</code></>
                        : <>{L('cambia de scopes:')} {ch.to.filter(s => !ch.from.includes(s)).map(s => <code key={s} className="font-mono mr-1">+{s}</code>)}{ch.from.filter(s => !ch.to.includes(s)).map(s => <code key={s} className="font-mono mr-1">−{s}</code>)}</>}
                    </li>
                  ))}
                </ul>
                <p className="text-muted">{L('Con scopes nuevos, cada persona da permiso otra vez la próxima vez que entra.')}</p>
                {canInstall && (
                  <div className="flex gap-1 pt-1">
                    <Btn disabled={busy} onClick={() => act(c, { action: 'approve', version: i.pending.version })}>{L('Aprobar')}</Btn>
                    <Btn variant="secondary" disabled={busy} onClick={() => act(c, { action: 'decline' })}>{L('Rechazar')}</Btn>
                  </div>
                )}
              </div>
            )}
            {i?.retiredApps.length > 0 && (
              <p className="text-xs text-warn">
                {L('El proveedor ya no ofrece: {apps}.', { apps: i.retiredApps.join(', ') })}{' '}
                {canInstall && <button type="button" className="text-accent-text underline underline-offset-2" onClick={() => act(c, { action: 'remove', apps: i.retiredApps })}>{L('Quitarlas')}</button>}
              </p>
            )}
            {i?.newApps.length > 0 && <p className="text-xs text-muted">{L('Hay aplicaciones que todavía no instalaste: {apps}.', { apps: i.newApps.join(', ') })}</p>}
            {i && <Setup setup={i.setup} guide={c.guide} />}
          </div>
        )
      })}
      {installing && (
        <InstallModal connector={installing.c} mode={installing.mode} servers={servers ?? []} onClose={() => setInstalling(null)}
          onDone={(d) => { setInstalling(null); after(d) }} />
      )}
    </section>
  )
}
