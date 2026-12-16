export type Complexity = 'trivial' | 'simple' | 'medium' | 'complex'
export type GenerationBudget = { complexity: Complexity; maxInputTokens: number; initialMaxTokens: number; softMaxTokens: number; hardMaxTokens: number; temperature: number; maxSteps: number; timeoutMs: number }
export function resolveBudget(input: { complexity?: Complexity; kind?: 'chat' | 'analysis' | 'proposal' | 'document' } = {}): GenerationBudget {
  const kind = input.kind ?? 'chat'
  let complexity = input.complexity ?? (kind === 'chat' ? 'simple' : kind === 'analysis' ? 'medium' : kind === 'document' ? 'medium' : 'medium')
  if (kind === 'proposal' && complexity === 'trivial') complexity = 'simple'
  const table: Record<Complexity, GenerationBudget> = {
    trivial: { complexity: 'trivial', maxInputTokens: 8000, initialMaxTokens: 256, softMaxTokens: 512, hardMaxTokens: 1024, temperature: 0.2, maxSteps: 3, timeoutMs: 30000 },
    simple: { complexity: 'simple', maxInputTokens: 10000, initialMaxTokens: 512, softMaxTokens: 1024, hardMaxTokens: 2048, temperature: 0.3, maxSteps: 4, timeoutMs: 45000 },
    medium: { complexity: 'medium', maxInputTokens: 12000, initialMaxTokens: 1024, softMaxTokens: 2048, hardMaxTokens: 4096, temperature: 0.4, maxSteps: 6, timeoutMs: 60000 },
    complex: { complexity: 'complex', maxInputTokens: 16000, initialMaxTokens: 2048, softMaxTokens: 4096, hardMaxTokens: 8192, temperature: 0.4, maxSteps: 8, timeoutMs: 90000 },
  }
  return table[complexity]
}
