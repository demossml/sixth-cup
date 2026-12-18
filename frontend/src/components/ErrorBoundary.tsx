import { Component, type ErrorInfo, type ReactNode } from 'react'
import { clientLog } from '../lib/clientLog'

type Props = { children: ReactNode }
type State = { failed: boolean }

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    clientLog('error', `render: ${error.message}`, { stack: (info.componentStack ?? '').slice(0, 300) })
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className="max-w-[520px] mx-auto min-h-screen bg-page p-6 flex flex-col justify-center items-center text-center">
        <img src="/logo-mark.png" alt="" className="w-20 h-20 rounded-2xl mb-4" />
        <h1 className="text-[20px] font-semibold text-ink mb-2">Что-то пошло не так</h1>
        <p className="text-sm text-ink-secondary mb-4">Обновите экран — данные и корзина сохранятся.</p>
        <button type="button" className="btn max-w-[280px]" onClick={() => window.location.reload()}>Перезагрузить</button>
      </div>
    )
  }
}
