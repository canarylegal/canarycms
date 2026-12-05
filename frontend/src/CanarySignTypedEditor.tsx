import { useEffect, useState } from 'react'
import {
  renderTypedSignature,
  SIGNATURE_STYLES,
  type SignatureMark,
  type SignatureStyleId,
  type TypedSignatureOption,
} from './canarySignMarks'

type Props = {
  text: string
  style: SignatureStyleId
  initials: boolean
  busy: boolean
  onText: (text: string) => void
  onStyle: (style: SignatureStyleId) => void
  onUse: (mark: SignatureMark) => void
}

export function CanarySignTypedEditor({
  text, style, initials, busy, onText, onStyle, onUse,
}: Props) {
  const name = text.trim()
  const [results, setResults] = useState<{
    name: string
    options: Partial<Record<SignatureStyleId, TypedSignatureOption>>
  }>()

  useEffect(() => {
    if (!name) return
    let active = true
    for (const { id } of SIGNATURE_STYLES) {
      void renderTypedSignature(name, id).then((option) => {
        if (active) setResults((previous) => ({
          name,
          options: { ...(previous?.name === name ? previous.options : {}), [id]: option },
        }))
      })
    }
    return () => { active = false }
  }, [name])

  const options = results?.name === name ? results.options : {}
  const available = SIGNATURE_STYLES.filter(({ id }) => options[id]?.mark)
  const settled = SIGNATURE_STYLES.every(({ id }) => options[id])
  const selectedStyle = options[style]?.mark ? style : settled ? available[0]?.id : undefined
  const selected = selectedStyle ? options[selectedStyle]?.mark : undefined
  const currentIndex = available.findIndex(({ id }) => id === selectedStyle)

  function cycle(step: number) {
    if (available.length < 2) return
    onStyle(available[(currentIndex + step + available.length) % available.length].id)
  }

  return (
    <>
      <label className="field" style={{ marginBottom: 8 }}>
        <span>{initials ? 'Letters for initials' : 'Name for signature'}</span>
        <input value={text} disabled={busy} onChange={(e) => onText(e.target.value)}
          placeholder={initials ? 'Your initials' : 'Your name as you sign'} />
      </label>
      <div className="portalSignStylePicker" role="group" aria-label="Signature style">
        <div className="portalSignStyleSwatch">
          {selected ? <img src={`data:image/png;base64,${selected.image_b64}`} alt={initials ? 'Typed initials preview' : 'Typed signature preview'} /> : (
            <span className="muted" role="status">{!name
              ? 'Enter text to preview.'
              : settled ? 'Typed preview unavailable. Choose Draw.' : 'Preparing preview…'}</span>
          )}
        </div>
        <div className="portalSignControls">
          <button type="button" className="btn" aria-label="Previous signature style"
            disabled={busy || !settled || available.length < 2} onClick={() => cycle(-1)}>Previous style</button>
          <button type="button" className="btn" aria-label="Next signature style"
            disabled={busy || !settled || available.length < 2} onClick={() => cycle(1)}>Next style</button>
          <span className="portalSignStyleAnnouncement" role="status">
            {selected && settled ? `Signature style ${currentIndex + 1} of ${available.length}` : ''}
          </span>
        </div>
      </div>
      {selected && <p className="muted portalSignStyleHelp">
        Check that every letter looks right in the preview. If anything is missing, choose Draw.
      </p>}
      <div className="portalSignControls portalSignMarkActions">
        <button type="button" className="btn primary" disabled={busy || !selected}
          onClick={() => { if (selected) onUse(selected) }}>{initials ? 'Use typed initials' : 'Use typed signature'}</button>
      </div>
    </>
  )
}
