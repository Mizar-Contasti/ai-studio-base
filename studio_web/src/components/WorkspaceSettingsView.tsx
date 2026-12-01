// Acceso al estudio (vale para todos los proyectos): dominio, cuentas de Google autorizadas y PIN.
// Va como pestaña «Acceso» dentro de los ajustes que abre el engranaje. Los botones van dentro de la tarjeta, abajo.
import React, { useState } from 'react'
import { Loader2, Save } from 'lucide-react'
import { Field, btnPrimary, inputCls } from './ui/controls'

export function WorkspaceForm({
  domain,
  googleClientId,
  allowedEmails,
  onSave,
}: {
  domain: string
  googleClientId: string
  allowedEmails: string[]
  onSave: (payload: Record<string, unknown>) => Promise<void>
}) {
  const [dom, setDom] = useState(domain || '')
  const [clientId, setClientId] = useState(googleClientId || '')
  const [emails, setEmails] = useState((allowedEmails || []).join(', '))
  const [pin, setPin] = useState('')
  const [saving, setSaving] = useState(false)

  const save = async () => {
    setSaving(true)
    try {
      await onSave({
        domain: dom.trim(),
        google_client_id: clientId.trim(),
        allowed_emails: emails.split(',').map((s) => s.trim()).filter(Boolean),
        ...(pin.trim() ? { auth_pin: pin.trim() } : {}),
      })
      setPin('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="card p-6 max-w-4xl space-y-6">
        <div>
          <div className="text-[15px] font-bold text-slate-100">Acceso al estudio</div>
          <p className="text-xs text-slate-400">Vale para todos los proyectos: dónde se publica la web y qué cuentas de Google pueden entrar.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-5">
          <Field label="Dominio (opcional)" hint="Dirección pública del estudio, si lo publicas (p. ej. con un túnel).">
            <input className={inputCls} value={dom} onChange={(e) => setDom(e.target.value)} placeholder="estudio.ejemplo.com" />
          </Field>
          <Field label="Google OAuth Client ID" hint="Para entrar con Google.">
            <input className={inputCls} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="1234567890-xxxx.apps.googleusercontent.com" />
          </Field>
        </div>
        <Field label="Cuentas de Google autorizadas" hint="Separadas por comas. Solo estas cuentas pueden entrar.">
          <input className={inputCls} value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="persona@ejemplo.com, otra@ejemplo.com" />
        </Field>
        <Field label="Nuevo PIN de acceso" hint="Déjalo vacío para mantener el actual.">
          <input type="password" autoComplete="new-password" className={inputCls} value={pin} onChange={(e) => setPin(e.target.value)} />
        </Field>
        <div className="pt-1">
          <button className={btnPrimary} disabled={saving} onClick={save}>
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Guardar cambios
          </button>
        </div>
      </div>
    </>
  )
}
