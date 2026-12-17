'use client'
// Marca (ADR-0031): the organization's colors, logos and a few messages,
// for its portal, Stratum Enterprise and this console. Owners change and
// publish it; Admins and Auditors see it. Every color that carries text is
// checked against 4.5:1 in both themes (lib/brand.js), and the page says
// what was asked and what is used.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Btn } from '../../components/Modal'
import { usePermissions } from '../../components/usePermissions'
import { deriveColors, themeVars, rgbToHex, PALETTE } from '../../lib/brand.js'
import { L, M, tr, intlLocale } from '../../lib/i18n.js'

const SLOTS = tr([
  { key: 'logo_light', label: M('Logo sobre fondo claro'), hint: M('El de los PDF y las páginas claras del portal. Mejor horizontal, de unos 600 × 150 px; los márgenes transparentes de un PNG se quitan solos.') },
  { key: 'logo_dark',  label: M('Logo sobre fondo oscuro'), hint: M('El de la barra lateral y del tema oscuro. Sin él, el claro.') },
  { key: 'icon',       label: M('Ícono'), hint: M('Cuadrado: la pestaña del navegador.') },
  { key: 'signin',     label: M('Imagen del ingreso'), hint: M('Al lado del ingreso al portal. Opcional.') },
])

const MESSAGE_LABELS = tr({
  welcome_title:  { label: M('Saludo del portal'), hint: M('{name} es el nombre de la persona. Vacío: el de Stratum.') },
  welcome_line:   { label: M('Línea bajo el saludo'), hint: M('Vacío: la de Stratum.') },
  signin_footer:  { label: M('Pie del ingreso'), hint: M('Bajo el ingreso al portal.') },
  help:           { label: M('Ayuda'), hint: M('A quién pedir ayuda: un nombre, un correo o un enlace.') },
  blocked_note:   { label: M('Al bloquear un mensaje'), hint: M('Se agrega al aviso de Stratum, que dice por qué se bloqueó.') },
  evaluator_note: { label: M('Si el evaluador no responde'), hint: M('Se agrega al aviso de Stratum.') },
  no_access_note: { label: M('Sin acceso'), hint: M('Se agrega cuando la persona no tiene acceso.') },
})

const ROLES = tr({
  fill: M('Botones y destacados'),
  text: M('Enlaces y texto'),
  nav: M('Barra lateral'),
  secondary: M('Secundario'),
})

const THEMES = tr({ light: M('Claro'), dark: M('Oscuro') })

const fmt = (v) => (v ? new Date(v).toLocaleString(intlLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : '—')
const asset = (sha) => `/api/brand/assets/${sha}`

function Section({ title, children, hint }) {
  return (
    <section className="bg-card border border-border rounded-card p-5 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-strong">{title}</h2>
        {hint && <p className="text-xs text-muted mt-0.5">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

function ColorField({ id, label, value, onChange, disabled, fallback }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-muted uppercase tracking-wide">{label}</label>
      <div className="flex items-center gap-2">
        <input type="color" aria-label={label} value={value ?? fallback} disabled={disabled}
               onChange={e => onChange(e.target.value)} className="h-10 w-12 rounded-md border border-border bg-card" />
        <input id={id} value={value ?? ''} disabled={disabled} placeholder={L('sin color')} data-testid={id}
               onChange={e => onChange(e.target.value.trim() || null)}
               className="w-32 bg-card border border-border-strong rounded-md px-3 h-10 text-sm font-mono text-strong" />
        {value && !disabled && <button type="button" onClick={() => onChange(null)} className="text-xs text-muted hover:text-default">{L('Quitar')}</button>}
      </div>
    </div>
  )
}

// What a person would see, in one theme, with the brand over Stratum's look.
function Preview({ theme, colors, spec, orgName, lang }) {
  // The side bar is dark in both themes; the card, the theme's.
  const logo = spec.assets.logo_dark ?? spec.assets.logo_light
  const cardLogo = theme === 'dark' ? (spec.assets.logo_dark ?? spec.assets.logo_light) : spec.assets.logo_light
  const said = spec.messages[lang] ?? {}
  const welcome = (said.welcome_title || L('Buenos días, {name}')).replace('{name}', 'Ana')
  return (
    <figure className="space-y-1.5" data-testid={`brand-preview-${theme}`}>
      <figcaption className="text-xs text-muted">{THEMES[theme]}</figcaption>
      <div style={themeVars(theme, colors)} className="bg-app text-default rounded-panel border border-border p-2.5 flex gap-2.5 min-h-[15rem]">
        <div className="bg-nav text-nav-text rounded-card w-32 shrink-0 p-2.5 flex flex-col gap-1.5">
          <div className="h-6 flex items-center mb-1">
            {logo ? <img src={asset(logo)} alt="" className="max-h-10 max-w-full object-contain object-left" /> : <span className="text-sm font-semibold truncate">{orgName}</span>}
          </div>
          <span className="rounded-md bg-nav-active text-on-nav-active text-xs font-semibold px-2 py-1.5">{L('Inicio')}</span>
          <span className="rounded-md text-xs px-2 py-1.5">{L('Agentes')}</span>
          <span className="rounded-md text-xs px-2 py-1.5 bg-nav-hover">{L('Consumo')}</span>
          <span className="mt-auto text-[11px] text-nav-active">{L('Mi cuenta')}</span>
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-2.5">
          <div className="bg-card border border-border rounded-card p-3 space-y-2">
            {cardLogo && <img src={asset(cardLogo)} alt="" className="max-h-5 max-w-[8rem] object-contain" />}
            <div className="text-sm font-semibold text-strong">{welcome}</div>
            <p className="text-xs text-muted">{said.welcome_line || L('¿En qué te ayudo hoy?')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-accent text-on-accent text-xs font-medium px-2.5 py-1.5">{L('Nueva conversación')}</span>
              <span className="rounded-full bg-accent-light text-accent-text text-[11px] px-2 py-0.5">{L('Seleccionado')}</span>
              <span className="text-xs text-accent-text underline">{L('Un enlace')}</span>
            </div>
          </div>
          <p className="text-[11px] text-muted px-1">{L('con Stratum')}</p>
        </div>
      </div>
    </figure>
  )
}

export default function BrandPage() {
  const { can } = usePermissions()
  const canManage = can('brand.manage')
  const [data, setData] = useState(null)
  const [versions, setVersions] = useState([])
  const [spec, setSpec] = useState(null)
  const [lang, setLang] = useState('es')
  const [orgName, setOrgName] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [note, setNote] = useState('')
  const [trimmed, setTrimmed] = useState({}) // the logos whose transparent margins the console took off

  const load = useCallback(async () => {
    const [d, v, me] = await Promise.all([
      fetch('/api/brand/draft').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/brand/versions').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/session').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ])
    setData(d); setSpec(d?.draft ?? null); setVersions(v?.versions ?? []); setOrgName(me?.org?.name ?? '')
  }, [])
  useEffect(() => { load() }, [load])

  // The colors as they would be, while typing: only once a color is complete.
  const colors = useMemo(() => {
    const ok = (c) => !c || /^#[0-9a-f]{6}$/i.test(c)
    if (!spec || !ok(spec.primary) || !ok(spec.secondary)) return null
    return deriveColors({ primary: spec.primary?.toLowerCase(), secondary: spec.primary ? spec.secondary?.toLowerCase() : null })
  }, [spec])
  const dirty = data && spec && JSON.stringify(spec) !== JSON.stringify(data.draft)

  if (!data || !spec) return <div className="px-4 py-6 md:px-10 md:py-8 text-sm text-muted">{L('Cargando…')}</div>

  const set = (patch) => setSpec(s => ({ ...s, ...patch }))
  const setMessage = (k, v) => setSpec(s => ({ ...s, messages: { ...s.messages, [lang]: { ...(s.messages[lang] ?? {}), [k]: v } } }))
  const editable = canManage && data.allowed

  async function send(url, method, body) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const out = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(out.message ?? L('No se pudo guardar.'))
    return out
  }

  async function act(what, fn, done) {
    setBusy(what); setError(''); setNotice('')
    try {
      await fn()
      setNotice(done)
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  // The draft, cleaned of empty messages: what the API keeps.
  const toSave = () => ({
    primary: spec.primary || null, secondary: spec.secondary || null, assets: spec.assets,
    messages: Object.fromEntries(Object.entries(spec.messages).map(([l, m]) => [l, Object.fromEntries(Object.entries(m).filter(([, v]) => v))])),
  })
  const save = () => act('save', () => send('/api/brand/draft', 'PUT', toSave()), L('Borrador guardado.'))
  const publish = () => act('publish', async () => {
    if (dirty) await send('/api/brand/draft', 'PUT', toSave())
    await send('/api/brand/publish', 'POST', { note })
    setNote('')
    // This console's own colors and logo come with the page.
    window.location.reload()
  }, L('Publicada.'))
  const again = (n) => act('again', async () => {
    if (!window.confirm(L('¿Volver a usar la versión {n}?', { n }))) return
    await send('/api/brand/publish', 'POST', { version: n })
    window.location.reload()
  }, '')
  const stop = () => act('stop', async () => {
    if (!window.confirm(L('¿Quitar la marca? El portal, Stratum Enterprise y la consola vuelven al aspecto de Stratum. Las versiones quedan.'))) return
    await send('/api/brand', 'DELETE')
    window.location.reload()
  }, '')

  async function upload(kind, file) {
    if (!file) return
    setBusy(kind); setError('')
    try {
      const res = await fetch(`/api/brand/assets?kind=${kind}`, { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.message ?? L('No se pudo subir.'))
      setSpec(s => ({ ...s, assets: { ...s.assets, [kind]: out.sha256 } }))
      setTrimmed(t => ({ ...t, [kind]: Boolean(out.trimmed) }))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  const changed = colors?.report.filter(r => r.changed) ?? []

  return (
    <div className="px-4 py-6 md:px-10 md:py-8 max-w-6xl space-y-5">
      <div className="max-w-2xl">
        <h1 className="text-[26px] font-semibold text-strong tracking-tight">{L('Marca')}</h1>
        <p className="text-sm text-muted mt-1">{L('Los colores, logos y algunos mensajes de tu organización en el portal, Stratum Enterprise y esta consola. Stratum cuida que todo se siga leyendo: si un color no alcanza el contraste, usa el más cercano que sí, y lo dice.')}</p>
        <p className="text-sm text-default mt-2" data-testid="brand-status">
          {data.published_version
            ? L('En uso: versión {n}.', { n: data.published_version })
            : L('Sin marca: se ve el aspecto de Stratum.')}
        </p>
      </div>

      {!data.allowed && (
        <p className="text-sm text-warn bg-warn-light rounded-lg px-4 py-3">{L('Tu plan no incluye la marca propia. Pídela a quien administra Stratum.')}</p>
      )}
      {error && <p role="alert" className="text-sm text-err bg-err-light rounded-lg px-4 py-3">{error}</p>}
      {notice && <p role="status" className="text-sm text-ok bg-ok-light rounded-lg px-4 py-3">{notice}</p>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-5 min-w-0">
          <Section title={L('Colores')} hint={L('Uno principal y, si quieres, uno secundario para marcas y gráficos. El resto se deriva para el tema claro y el oscuro.')}>
            <div className="flex flex-wrap gap-5">
              <ColorField id="brand-primary" label={L('Principal')} value={spec.primary} disabled={!editable}
                          fallback={rgbToHex(PALETTE.light.accent)} onChange={v => set({ primary: v, ...(v ? {} : { secondary: null }) })} />
              <ColorField id="brand-secondary" label={L('Secundario')} value={spec.secondary} disabled={!editable || !spec.primary}
                          fallback={rgbToHex(PALETTE.light['accent-text'])} onChange={v => set({ secondary: v })} />
            </div>
            {colors && (
              <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={L('Contraste')}>
                <table className="w-full text-xs" data-testid="brand-contrast">
                  <thead>
                    <tr className="text-left text-muted border-b border-border">
                      <th className="py-2 pr-3 font-semibold">{L('Dónde')}</th>
                      <th className="py-2 pr-3 font-semibold">{L('Tema')}</th>
                      <th className="py-2 pr-3 font-semibold">{L('Pedido')}</th>
                      <th className="py-2 pr-3 font-semibold">{L('Usado')}</th>
                      <th className="py-2 font-semibold">{L('Contraste')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {colors.report.map(r => (
                      <tr key={`${r.theme}-${r.role}`} className="border-b border-border last:border-0">
                        <td className="py-1.5 pr-3 text-default">{ROLES[r.role]}</td>
                        <td className="py-1.5 pr-3 text-muted">{THEMES[r.theme]}</td>
                        <td className="py-1.5 pr-3 font-mono">{r.asked}</td>
                        <td className={`py-1.5 pr-3 font-mono ${r.changed ? 'text-warn' : ''}`}>{r.used}</td>
                        <td className="py-1.5 tabular">{r.ratio.toFixed(2)}:1</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {changed.length > 0 && (
                  <p className="text-xs text-muted mt-2">{L('En amarillo, donde tu color no llegaba a 4,5:1: se usa el tono más cercano que sí llega.')}</p>
                )}
              </div>
            )}
          </Section>

          <Section title={L('Imágenes')} hint={L('PNG, WebP o JPEG. Sin SVG: puede llevar código.')}>
            <div className="grid gap-4 sm:grid-cols-2">
              {SLOTS.map(s => (
                <div key={s.key} className="space-y-1.5" data-testid={`brand-slot-${s.key}`}>
                  <div className="text-xs font-semibold text-muted uppercase tracking-wide">{s.label}</div>
                  <div className={`h-16 rounded-md border border-border flex items-center justify-center ${s.key === 'logo_dark' ? 'bg-nav' : 'bg-raised'}`}>
                    {spec.assets[s.key]
                      ? <img src={asset(spec.assets[s.key])} alt={s.label} className="max-h-12 max-w-[90%] object-contain" />
                      : <span className={`text-xs ${s.key === 'logo_dark' ? 'text-nav-muted' : 'text-muted'}`}>{L('Sin imagen')}</span>}
                  </div>
                  <p className="text-xs text-subtle">{s.hint}</p>
                  {trimmed[s.key] && <p className="text-xs text-muted" data-testid={`brand-trimmed-${s.key}`}>{L('Le quitamos los márgenes transparentes, para que se vea más grande.')}</p>}
                  {editable && (
                    <div className="flex items-center gap-3 text-xs">
                      <label className="text-accent-text hover:underline cursor-pointer">
                        {busy === s.key ? L('Subiendo…') : L('Subir')}
                        <input type="file" accept="image/png,image/webp,image/jpeg" className="sr-only" data-testid={`brand-upload-${s.key}`}
                               onChange={e => { upload(s.key, e.target.files?.[0]); e.target.value = '' }} />
                      </label>
                      {spec.assets[s.key] && (
                        <button type="button" className="text-muted hover:text-default"
                                onClick={() => setSpec(x => { const a = { ...x.assets }; delete a[s.key]; return { ...x, assets: a } })}>{L('Quitar')}</button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Section>

          <Section title={L('Mensajes')} hint={L('Se agregan a los de Stratum, nunca los reemplazan: la persona siempre sabe por qué se bloqueó un mensaje y que sus conversaciones se pueden auditar.')}>
            <div className="flex gap-1" role="tablist" aria-label={L('Idioma')}>
              {data.languages.map(l => (
                <button key={l} type="button" role="tab" aria-selected={lang === l} onClick={() => setLang(l)}
                        className={`text-xs px-3 py-1.5 rounded-md ${lang === l ? 'bg-raised text-strong font-semibold' : 'text-muted hover:bg-raised'}`}>
                  {l === 'es' ? L('Español') : L('Inglés')}
                </button>
              ))}
            </div>
            <div className="space-y-3">
              {data.messages.map(k => {
                const v = spec.messages[lang]?.[k] ?? ''
                return (
                  <div key={`${lang}-${k}`} className="space-y-1">
                    <label htmlFor={`msg-${k}`} className="text-xs font-semibold text-muted uppercase tracking-wide">{MESSAGE_LABELS[k]?.label ?? k}</label>
                    <input id={`msg-${k}`} value={v} disabled={!editable} maxLength={280} data-testid={`brand-msg-${k}`}
                           onChange={e => setMessage(k, e.target.value)}
                           className="w-full bg-card border border-border-strong rounded-md px-3 h-10 text-sm text-strong" />
                    <p className="text-xs text-subtle flex justify-between gap-3"><span>{MESSAGE_LABELS[k]?.hint}</span><span className="tabular">{v.length}/280</span></p>
                  </div>
                )
              })}
            </div>
          </Section>
        </div>

        <div className="space-y-5 min-w-0">
          <Section title={L('Vista previa')} hint={L('Así se vería en los dos temas, con lo que tienes ahora en la página.')}>
            <div className="space-y-4">
              <Preview theme="light" colors={colors} spec={spec} orgName={orgName} lang={lang} />
              <Preview theme="dark" colors={colors} spec={spec} orgName={orgName} lang={lang} />
            </div>
          </Section>

          {editable && (
            <Section title={L('Publicar')}>
              <p className="text-xs text-muted">
                {data.draft_updated_at ? L('Borrador guardado el {at} por {by}.', { at: fmt(data.draft_updated_at), by: data.draft_updated_by ?? '—' }) : L('Todavía no hay borrador guardado.')}
                {dirty && <span className="text-warn"> {L('Hay cambios sin guardar.')}</span>}
              </p>
              <input value={note} onChange={e => setNote(e.target.value)} maxLength={300} aria-label={L('Motivo del cambio')}
                     placeholder={L('Motivo del cambio (opcional)')} data-testid="brand-note"
                     className="w-full bg-card border border-border-strong rounded-md px-3 h-10 text-sm text-strong" />
              <div className="flex flex-wrap gap-2">
                <Btn variant="secondary" onClick={save} disabled={!!busy || !dirty} data-testid="brand-save">{busy === 'save' ? L('Guardando…') : L('Guardar borrador')}</Btn>
                <Btn onClick={publish} disabled={!!busy} data-testid="brand-publish">{busy === 'publish' ? L('Publicando…') : L('Publicar')}</Btn>
                {dirty && <Btn variant="secondary" onClick={() => setSpec(data.draft)} disabled={!!busy}>{L('Descartar cambios')}</Btn>}
              </div>
              <p className="text-xs text-subtle">{L('Publicar la pone en uso en el portal, Stratum Enterprise y la consola en menos de un minuto. Cada versión queda, y se puede volver a una anterior.')}</p>
            </Section>
          )}

          <Section title={L('Versiones')}>
            {versions.length === 0 ? (
              <p className="text-sm text-muted">{L('Todavía no se publicó ninguna.')}</p>
            ) : (
              <ul className="divide-y divide-border" data-testid="brand-versions">
                {versions.map(v => (
                  <li key={v.number} className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div className="min-w-0">
                      <span className="font-semibold text-strong">{L('Versión {n}', { n: v.number })}</span>
                      {v.number === data.published_version && <span className="ml-2 text-xs text-ok">{L('en uso')}</span>}
                      <div className="text-xs text-muted">{fmt(v.published_at)} · {v.published_by ?? '—'}{v.note ? ` · ${v.note}` : ''}</div>
                    </div>
                    {editable && v.number !== data.published_version && (
                      <button type="button" onClick={() => again(v.number)} disabled={!!busy} className="text-xs text-accent-text hover:underline">{L('Volver a esta')}</button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {editable && data.published_version && (
              <button type="button" onClick={stop} disabled={!!busy} className="text-xs text-err hover:underline" data-testid="brand-stop">{L('Quitar la marca')}</button>
            )}
          </Section>
        </div>
      </div>
    </div>
  )
}
