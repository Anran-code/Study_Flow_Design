import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import flowIcon from '../../flow.svg'

export function Brand() {
  return <div className="brand"><img width="36" height="36" src={flowIcon} alt="" />StudyFlow</div>
}

export function tone(id: string) {
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return 'tone-' + (hash % 5)
}

export function Person({ id, mine }: { id: string; mine?: boolean }) {
  return <span className={'person ' + tone(id)}>
    <b aria-hidden="true">{id.slice(0, 1).toUpperCase()}</b>{id}{mine && '（我）'}
  </span>
}

export function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); close() }}>
    <header className="between"><h2>{title}</h2><button className="icon" aria-label="关闭" onClick={close}><X /></button></header>
    {children}
  </dialog>
}

export function Meter({ done, total }: { done: number; total: number }) {
  return <span className="meter" aria-hidden="true">
    <span style={{ width: (total ? 100 * done / total : 0) + '%' }} />
  </span>
}
