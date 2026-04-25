import { useState, useEffect } from 'react'
import AnnotationPlatform from './components/AnnotationPlatform'
import LiveDetectionDashboard from './components/LiveDetectionDashboard'
import AlertHistory from './components/AlertHistory'
import OfflineAnalysis from './components/OfflineAnalysis'
import TrainingPlatform from './components/TrainingPlatform'

const TABS = [
  { id: 'annotation', label: '数据标注', icon: '⬡' },
  { id: 'training', label: '模型训练', icon: '⚡' },
  { id: 'detection', label: '实时监控', icon: '◉' },
  { id: 'offline', label: '离线分析', icon: '⬢' },
  { id: 'alerts', label: '报警检索', icon: '⚠' },
]

const styles = {
  container: {
    minHeight: '100vh',
    background: 'var(--color-bg-primary)',
    fontFamily: 'var(--font-sans)',
    backgroundImage: `
      radial-gradient(ellipse at top, rgba(0, 245, 255, 0.03) 0%, transparent 50%),
      radial-gradient(ellipse at 20% 20%, rgba(59, 130, 246, 0.05) 0%, transparent 40%),
      linear-gradient(180deg, var(--color-bg-primary) 0%, #0d1220 100%)
    `,
  },
  header: {
    background: 'linear-gradient(180deg, rgba(17, 24, 39, 0.95) 0%, rgba(17, 24, 39, 0.8) 100%)',
    backdropFilter: 'blur(20px)',
    borderBottom: '1px solid var(--color-border)',
    padding: '16px 32px',
    position: 'sticky',
    top: 0,
    zIndex: 100,
  },
  navButton: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '10px 20px', borderRadius: 8, border: 'none',
    background: 'transparent',
    color: 'var(--color-text-secondary)',
    fontSize: 14, fontWeight: 500, cursor: 'pointer',
    transition: 'all 0.2s ease',
    position: 'relative',
    overflow: 'hidden',
  },
  navButtonActive: {
    background: 'linear-gradient(135deg, rgba(0, 245, 255, 0.1) 0%, rgba(59, 130, 246, 0.1) 100%)',
    color: 'var(--color-accent-cyan)',
    boxShadow: 'var(--glow-cyan)',
  },
}

export default function App() {
  const [tab, setTab] = useState('annotation')
  const [status, setStatus] = useState({ online: false, trainingOnline: false, checking: true })

  // 真实检测后端健康状态
  useEffect(() => {
    const checkHealth = async () => {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 3000)

      try {
        // 检查检测API (8001)
        const res1 = await fetch('/detection/health', {
          method: 'GET',
          signal: controller.signal
        })
        const data1 = await res1.json()

        // 检查训练API (8000)
        let trainingOnline = false
        try {
          const res2 = await fetch('/api/health', {
            method: 'GET',
            signal: controller.signal
          })
          const data2 = await res2.json()
          trainingOnline = data2.status === 'healthy' || data2.status === 'degraded'
        } catch {}

        setStatus({ online: data1.status === 'healthy', trainingOnline, checking: false })
      } catch {
        setStatus({ online: false, trainingOnline: false, checking: false })
      } finally {
        clearTimeout(timeoutId)
      }
    }

    checkHealth()
    // 每 10 秒检查一次
    const interval = setInterval(checkHealth, 10000)
    return () => clearInterval(interval)
  }, [])

  return (
    <div style={styles.container}>
      {/* Header */}
      <header style={styles.header}>
        <div style={{ maxWidth: 1600, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          {/* Logo */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 40, height: 40,
              background: 'linear-gradient(135deg, var(--color-accent-cyan) 0%, var(--color-accent-blue) 100%)',
              borderRadius: 10,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: 'var(--glow-cyan)',
              fontSize: 20,
            }}>
              ⬡
            </div>
            <div>
              <h1 style={{ fontSize: 18, fontWeight: 600, margin: 0, letterSpacing: '0.5px' }}>通用视频目标检测系统</h1>
              <p style={{ fontSize: 11, color: 'var(--color-text-muted)', margin: 0, letterSpacing: '1px', textTransform: 'uppercase' }}>YOLOv8 AI Vision</p>
            </div>
          </div>

          {/* Tabs */}
          <nav style={{ display: 'flex', gap: 4, background: 'var(--color-bg-tertiary)', padding: 4, borderRadius: 12 }}>
            {TABS.map(t => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                style={{
                  ...styles.navButton,
                  ...(tab === t.id ? styles.navButtonActive : {}),
                }}
              >
                <span style={{ fontSize: 16 }}>{t.icon}</span>
                {t.label}
              </button>
            ))}
          </nav>

          {/* Status */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {status.checking ? (
                <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>检查中...</span>
              ) : (
                <>
                  <span style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: status.online ? 'var(--color-accent-green)' : 'var(--color-accent-red)',
                    boxShadow: status.online ? '0 0 10px var(--color-accent-green)' : '0 0 10px var(--color-accent-red)',
                  }} />
                  <span style={{ fontSize: 12, color: status.online ? 'var(--color-accent-green)' : 'var(--color-accent-red)' }}>
                    {status.online ? '检测服务在线' : '检测服务离线'}
                  </span>
                  <span style={{ color: 'var(--color-border)' }}>|</span>
                  <span style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: status.trainingOnline ? 'var(--color-accent-green)' : 'var(--color-accent-red)',
                    boxShadow: status.trainingOnline ? '0 0 10px var(--color-accent-green)' : '0 0 10px var(--color-accent-red)',
                  }} />
                  <span style={{ fontSize: 12, color: status.trainingOnline ? 'var(--color-accent-green)' : 'var(--color-accent-red)' }}>
                    {status.trainingOnline ? '训练服务在线' : '训练服务离线'}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main style={{ maxWidth: 1600, margin: '0 auto', padding: '32px 32px', display: 'flex', flexDirection: 'column' }}>
        {tab === 'annotation' && <AnnotationPlatform />}
        {tab === 'training' && <TrainingPlatform trainingOnline={status.trainingOnline} />}
        {tab === 'detection' && <LiveDetectionDashboard wsBaseUrl={`${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/detection`} apiBaseUrl="/detection" />}
        {tab === 'offline' && <OfflineAnalysis apiBaseUrl="/detection" />}
        {tab === 'alerts' && <AlertHistory />}
      </main>
    </div>
  )
}