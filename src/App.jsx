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
  const [authStatus, setAuthStatus] = useState('checking')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')

  useEffect(() => {
    fetch('/api/auth/session')
      .then(async (response) => {
        if (!response.ok) throw new Error('无法连接认证服务')
        const session = await response.json()
        setAuthStatus(session.authenticated ? 'authenticated' : 'unauthenticated')
      })
      .catch(() => {
        setAuthError('无法连接服务，请确认后端已启动后重试')
        setAuthStatus('error')
      })
  }, [])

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

  const login = async (event) => {
    event.preventDefault()
    setAuthError('')
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.detail || '登录失败')
      setPassword('')
      setAuthStatus('authenticated')
    } catch (error) {
      setAuthError(error.message)
    }
  }

  const logout = async () => {
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' })
      if (!response.ok) throw new Error('退出登录失败')
      setAuthStatus('unauthenticated')
    } catch (error) {
      setAuthError(error.message)
    }
  }

  if (authStatus !== 'authenticated') {
    return (
      <div style={{ ...styles.container, display: 'grid', placeItems: 'center', padding: 24 }}>
        <form
          onSubmit={login}
          style={{
            width: 'min(100%, 380px)',
            padding: 32,
            background: 'var(--color-bg-secondary)',
            border: '1px solid var(--color-border)',
            borderRadius: 16,
          }}
        >
          <h1 style={{ margin: '0 0 8px', fontSize: 20 }}>通用视频目标检测系统</h1>
          <p style={{ margin: '0 0 24px', color: 'var(--color-text-muted)', fontSize: 13 }}>
            {authStatus === 'checking' ? '正在验证登录状态…' : '请使用管理员账号登录'}
          </p>
          {authStatus !== 'checking' && (
            <>
              <label style={{ display: 'block', marginBottom: 6, fontSize: 12 }}>用户名</label>
              <input
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                style={loginInputStyle}
              />
              <label style={{ display: 'block', margin: '16px 0 6px', fontSize: 12 }}>密码</label>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                style={loginInputStyle}
              />
              {authError && (
                <p role="alert" style={{ color: 'var(--color-accent-red)', fontSize: 12 }}>{authError}</p>
              )}
              <button
                type="submit"
                style={{ ...styles.navButton, ...styles.navButtonActive, width: '100%', justifyContent: 'center', marginTop: 20 }}
              >
                登录
              </button>
            </>
          )}
        </form>
      </div>
    )
  }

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
            <button
              type="button"
              onClick={logout}
              style={{ ...styles.navButton, padding: '8px 12px', border: '1px solid var(--color-border)' }}
            >
              退出登录
            </button>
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

const loginInputStyle = {
  boxSizing: 'border-box',
  width: '100%',
  padding: '10px 12px',
  borderRadius: 8,
  border: '1px solid var(--color-border)',
  background: 'var(--color-bg-tertiary)',
  color: 'var(--color-text-primary)',
  fontSize: 14,
}