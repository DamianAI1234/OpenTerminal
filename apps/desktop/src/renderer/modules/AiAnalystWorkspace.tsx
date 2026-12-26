import React, { useEffect, useRef, useState } from 'react'
import { Maximize2, Minimize2, Sparkles, Trash2, X } from 'lucide-react'
import { terminalApi } from '../lib/api'

export type AiWorkflowKind = 'CHAT' | 'EQUITY_BRIEF' | 'MACRO_REGIME' | 'OPTIONS_CHECK'

export interface PendingAiPrompt {
  id: number
  prompt: string
  workflow?: AiWorkflowKind
}

interface AiAnalystWorkspaceProps {
  symbol: string
  initialPrompt?: PendingAiPrompt | null
  onClearInitialPrompt?: () => void
  isWide?: boolean
  onToggleWide?: () => void
  onClose?: () => void
}

interface ChatTurn {
  id: string
  role: 'user' | 'assistant'
  text: string
  provider?: string
  model?: string
  tools?: string[]
}

export const AiAnalystWorkspace: React.FC<AiAnalystWorkspaceProps> = ({
  symbol,
  initialPrompt,
  onClearInitialPrompt,
  isWide = false,
  onToggleWide,
  onClose
}) => {
  const [provider, setProvider] = useState<
    'AUTO' | 'GEMINI' | 'ANTHROPIC' | 'OPENAI' | 'GROQ' | 'OLLAMA' | 'QUANT_LOCAL'
  >('AUTO')
  const [modelOverride, setModelOverride] = useState('')
  const [workflow, setWorkflow] = useState<AiWorkflowKind>('EQUITY_BRIEF')
  const [prompt, setPrompt] = useState('')
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [running, setRunning] = useState(false)
  const [queuedPrompt, setQueuedPrompt] = useState<PendingAiPrompt | null>(null)
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)

  const submitQuery = async (queryText: string, wf: AiWorkflowKind = workflow): Promise<void> => {
    if (!queryText.trim() || running) return
    setTurns((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', text: `[${symbol}] ${queryText}` }])
    setPrompt('')
    setRunning(true)
    try {
      const res = await terminalApi.runAiAnalyst({
        prompt: queryText,
        symbol,
        workflow: wf,
        provider,
        model: modelOverride.trim() || undefined
      })
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.answer_md,
          provider: res.provider,
          model: res.model,
          tools: res.tools_used
        }
      ])
    } catch (err) {
      setTurns((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text: `Error running AI Analyst: ${err instanceof Error ? err.message : 'Unknown error'}`
        }
      ])
    } finally {
      setRunning(false)
    }
  }

  useEffect(() => {
    if (!initialPrompt) return
    const wf = initialPrompt.workflow || 'EQUITY_BRIEF'
    if (running) {
      setQueuedPrompt(initialPrompt)
    } else {
      setWorkflow(wf)
      void submitQuery(initialPrompt.prompt, wf)
    }
    onClearInitialPrompt?.()
  }, [initialPrompt?.id])

  useEffect(() => {
    if (!running && queuedPrompt) {
      const next = queuedPrompt
      setQueuedPrompt(null)
      const wf = next.workflow || 'EQUITY_BRIEF'
      setWorkflow(wf)
      void submitQuery(next.prompt, wf)
    }
  }, [running, queuedPrompt])

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns.length, running])

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', padding: 12, gap: 10 }}>
      {/* Drawer Header: Brand, Active Symbol, Width Toggle, Clear & Close */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          paddingBottom: 8,
          borderBottom: '1px solid var(--border-subtle)'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <Sparkles size={14} style={{ color: '#a78bfa', flexShrink: 0 }} />
          <span style={{ fontWeight: 700, fontSize: 12.5, color: '#f8fafc', letterSpacing: '0.03em' }}>
            AI FINANCIAL ANALYST
          </span>
          <span className="badge badge-green" style={{ fontSize: 9.5 }}>
            {symbol}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
          {turns.length > 0 && (
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '3px 7px', fontSize: 10 }}
              title="Clear AI Chat history"
              onClick={() => setTurns([])}
            >
              <Trash2 size={11} />
              Clear
            </button>
          )}
          {onToggleWide && (
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '4px 6px' }}
              title={isWide ? 'Compact drawer width' : 'Expand drawer width'}
              onClick={onToggleWide}
            >
              {isWide ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              className="terminal-btn"
              style={{ padding: '4px 6px' }}
              title="Close AI Chat (Esc)"
              onClick={onClose}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Model Selector & 1-Click Institutional Workflows */}
      <div className="section-card ai-glow-card" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="select-dark"
            style={{ flex: '1 1 180px', fontSize: 10.5 }}
            value={provider}
            onChange={(e) => setProvider(e.target.value as typeof provider)}
          >
            <option value="AUTO">AUTO (Best Key / Quant Brief)</option>
            <option value="GEMINI">Google Gemini API</option>
            <option value="ANTHROPIC">Anthropic Claude API</option>
            <option value="OPENAI">OpenAI API</option>
            <option value="GROQ">Groq API (Llama)</option>
            <option value="OLLAMA">Local Ollama (Apple Silicon)</option>
            <option value="QUANT_LOCAL">Deterministic Quant Brief (Zero-Key)</option>
          </select>
          <input
            className="input-dark"
            style={{ width: 135, fontSize: 10.5 }}
            placeholder="Model ID (optional)"
            value={modelOverride}
            onChange={(e) => setModelOverride(e.target.value)}
          />
        </div>

        <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="terminal-btn active"
            style={{ fontSize: 10, padding: '3px 8px' }}
            disabled={running}
            onClick={() =>
              submitQuery(
                `Generate a complete institutional equity research brief for ${symbol}: compare Auto-DCF & Reverse-DCF implied growth vs Wall Street consensus targets, credit/Altman Z/Piotroski F quality, macro factor betas, and CBOE options GEX walls.`,
                'EQUITY_BRIEF'
              )
            }
          >
            1. Equity Initiation ({symbol})
          </button>
          <button
            type="button"
            className="terminal-btn"
            style={{ fontSize: 10, padding: '3px 8px' }}
            disabled={running}
            onClick={() =>
              submitQuery(
                'Analyze the current Macro & Fed regime (Composite PMI, CPI/Core PCE, HY & CCC Credit OAS, 2s10s curve) and explain what assets and sectors historically lead or lag in this quadrant.',
                'MACRO_REGIME'
              )
            }
          >
            2. Macro &amp; Fed Regime
          </button>
          <button
            type="button"
            className="terminal-btn"
            style={{ fontSize: 10, padding: '3px 8px' }}
            disabled={running}
            onClick={() =>
              submitQuery(
                `Evaluate ${symbol} options positioning right now: ATM IV vs 20D Realized Vol (VRP), Dealer Net GEX regime, Call/Put walls, Zero-Gamma Flip, and which multi-leg structure (credit spread, iron condor, or debit vertical) fits best.`,
                'OPTIONS_CHECK'
              )
            }
          >
            3. Options &amp; GEX ({symbol})
          </button>
        </div>
      </div>

      {/* Chat Transcript */}
      <div
        className="section-card"
        style={{
          flex: 1,
          minHeight: 0,
          overflow: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          background: '#06080c'
        }}
      >
        {turns.length === 0 && (
          <div className="muted" style={{ padding: '20px 12px', textAlign: 'center', lineHeight: 1.65, fontSize: 11.5 }}>
            <div style={{ color: '#e2e8f0', fontWeight: 600, marginBottom: 6 }}>
              Tool-Grounded AI Copilot ({symbol})
            </div>
            Click any workflow above or ask a question below while keeping your live charts &amp; data open beside you.
            <div className="mono" style={{ fontSize: 10, marginTop: 8, color: '#64748b' }}>
              Live Python tools: SEC 3-Statements · Wall St Consensus · Industry DCF · Altman Z / Piotroski F · Macro Betas · CBOE Options GEX · FRED Credit OAS
            </div>
          </div>
        )}

        {turns.map((t) => (
          <div
            key={t.id}
            style={{
              padding: 11,
              borderRadius: 9,
              background: t.role === 'user' ? 'rgba(139, 92, 246, 0.09)' : '#0b0e14',
              border: `1px solid ${t.role === 'user' ? 'rgba(167, 139, 250, 0.35)' : 'var(--border-subtle)'}`
            }}
          >
            <div
              className="mono"
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 5, marginBottom: 6, fontSize: 9.5 }}
            >
              <span className={t.role === 'user' ? 'purple' : 'pos'} style={{ fontWeight: 700 }}>
                {t.role === 'user' ? 'DESK ANALYST' : `AI ANALYST (${t.provider} // ${t.model})`}
              </span>
              {t.tools && t.tools.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {t.tools.map((tl) => (
                    <span key={tl} className="badge badge-green" style={{ fontSize: 8.5 }}>
                      ✓ {tl}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <div className="ai-md-body">{t.text}</div>
          </div>
        ))}

        {running && (
          <div className="mono pos" style={{ padding: 10, fontSize: 10.5 }}>
            ✦ Running live DuckDB, DCF, Consensus, CBOE Options &amp; Macro Context tools...
          </div>
        )}
        <div ref={transcriptEndRef} />
      </div>

      {/* Prompt Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submitQuery(prompt, workflow)
        }}
        style={{ display: 'flex', gap: 6, alignItems: 'center' }}
      >
        <select
          className="select-dark"
          style={{ fontSize: 10.5, padding: '6px 7px' }}
          value={workflow}
          onChange={(e) => setWorkflow(e.target.value as typeof workflow)}
        >
          <option value="CHAT">Full Context</option>
          <option value="EQUITY_BRIEF">Equity &amp; DCF</option>
          <option value="MACRO_REGIME">Macro &amp; Fed</option>
          <option value="OPTIONS_CHECK">Options &amp; GEX</option>
        </select>
        <input
          className="input-dark"
          style={{ flex: 1, padding: '7px 12px', borderRadius: 999, fontSize: 11.5 }}
          placeholder={`Ask AI about ${symbol}...`}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
        <button type="submit" className="ai-glow-btn" style={{ padding: '6px 14px' }} disabled={running}>
          ✦ Send
        </button>
      </form>
    </div>
  )
}
