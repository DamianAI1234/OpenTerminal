import React from 'react'

interface WorkspaceErrorBannerProps {
  title: string
  message: string
  onRetry: () => void
}

export const WorkspaceErrorBanner: React.FC<WorkspaceErrorBannerProps> = ({ title, message, onRetry }) => (
  <div
    className="section-card mono"
    style={{
      margin: 8,
      padding: 18,
      borderColor: 'rgba(255, 59, 92, 0.55)',
      background: '#0d070a',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: 8,
      textAlign: 'center'
    }}
  >
    <div className="neg" style={{ fontWeight: 800, fontSize: 12 }}>
      ⚠ {title}
    </div>
    <div className="muted" style={{ maxWidth: 640, fontSize: 11 }}>
      {message}
    </div>
    <button className="terminal-btn active" onClick={onRetry}>
      ↻ RETRY LOAD
    </button>
  </div>
)
