type Props = { title: string; body?: string; actionLabel?: string; onAction?: () => void }
export default function StateBlock({ title, body, actionLabel, onAction }: Props) {
  return (
    <div className="st-empty">
      <p className="st-empty__title">{title}</p>
      {body ? <p className="st-empty__text">{body}</p> : null}
      {actionLabel && onAction ? (
        <button type="button" className="st-btn st-btn--secondary mt-4" onClick={onAction}>{actionLabel}</button>
      ) : null}
    </div>
  )
}
