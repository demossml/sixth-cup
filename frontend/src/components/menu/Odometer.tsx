import { memo } from 'react'

/**
 * Одометр цены (handoff §6.3): каждая цифра — колонка 0–9, сдвиг
 * `translateY(-d × 10%)` за 280 ms по `--ease-ios`. Края маскируются
 * градиентом, чтобы цифра не «резалась». Выключен в reduced-motion.
 */
function Odometer({ value, className = '' }: { value: string; className?: string }) {
  return (
    <span className={`odo ${className}`} aria-label={value}>
      {[...value].map((ch, i) =>
        /\d/.test(ch) ? (
          <span className="odo__win" key={`${ch}-${i}`} aria-hidden="true">
            <span className="odo__col" style={{ transform: `translateY(-${Number(ch) * 10}%)` }}>
              {'0123456789'.split('').map((d) => (
                <span className="odo__digit" key={d}>{d}</span>
              ))}
            </span>
          </span>
        ) : (
          <span className="odo__sep" key={`${ch}-${i}`} aria-hidden="true">{ch}</span>
        ),
      )}
    </span>
  )
}

export default memo(Odometer)
