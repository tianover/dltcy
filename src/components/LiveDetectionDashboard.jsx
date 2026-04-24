/**
 * 实时监控面板
 * 连接视频流，实时检测并显示检测结果
 */

import { useState, useRef, useEffect, useCallback } from 'react'

const DETECTION_API = '/detection'

// 默认值
const DEFAULT_LABEL_COLORS = {
  object: '#00f5ff',
}
const DEFAULT_LABEL_NAMES = {
  object: '目标',
}

let LABEL_COLORS = DEFAULT_LABEL_COLORS
let LABEL_NAMES = DEFAULT_LABEL_NAMES

// 加载类别配置（返回 {colors, names} 对象）
async function loadCategories() {
  try {
    const res = await fetch(`${DETECTION_API}/categories`)
    if (res.ok) {
      const data = await res.json()
      if (data.labels) {
        const colors = {}
        const names = {}
        data.labels.forEach((label, idx) => {
          const defaultColors = Object.values(DEFAULT_LABEL_COLORS)
          const defaultNames = Object.values(DEFAULT_LABEL_NAMES)
          colors[label] = defaultColors[idx % defaultColors.length]
          names[label] = label
        })
        return { colors, names }
      }
    }
  } catch (e) {
    console.warn('加载类别失败:', e)
  }
  return { colors: DEFAULT_LABEL_COLORS, names: DEFAULT_LABEL_NAMES }
}

const styles = {
  card: {
    background: 'linear-gradient(135deg, var(--color-bg-card) 0%, var(--color-bg-secondary) 100%)',
    border: '1px solid var(--color-border)',
    borderRadius: 16,
    padding: 20,
  },
  cardHeader: {
    background: 'linear-gradient(135deg, rgba(0, 245, 255, 0.05) 0%, rgba(59, 130, 246, 0.05) 100%)',
    borderBottom: '1px solid var(--color-border)',
    margin: '-20px -20px 20px -20px',
    padding: '16px 20px',
    borderRadius: '16px 16px 0 0',
  },
  input: {
    width: '100%',
    padding: '10px 14px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-tertiary)',
    color: 'var(--color-text-primary)',
    fontSize: 13,
    outline: 'none',
  },
  buttonPrimary: {
    padding: '10px 20px',
    borderRadius: 8,
    border: 'none',
    background: 'linear-gradient(135deg, var(--color-accent-cyan) 0%, var(--color-accent-blue) 100%)',
    color: '#0a0e17',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    boxShadow: 'var(--glow-cyan)',
  },
  glowDot: (color) => ({
    width: 8,
    height: 8,
    borderRadius: '50%',
    background: color,
    boxShadow: `0 0 10px ${color}`,
  }),
}

function formatTime(ts) {
  return new Date(ts * 1000).toLocaleTimeString()
}

// ─── Camera Config Panel ──────────────────────────────────────────────────────

function CameraConfigPanel({ apiBase, onCameraAdded, models }) {
  const [url, setUrl] = useState('')
  const [id, setId] = useState('')
  const [selectedModel, setSelectedModel] = useState('')
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState(null)

  const submit = async () => {
    if (!url || !id) { setErr('请填写摄像头ID和URL'); return; }
    setLoading(true); setErr(null)
    try {
      const modelPath = selectedModel || 'yolo11n.pt'
      const res = await fetch(`${apiBase}/cameras`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ camera_id: id, url, model_path: modelPath }),
      })
      if (!res.ok) { const e = await res.json(); throw new Error(e.detail); }
      onCameraAdded({ camera_id: id, url, model_path: modelPath })
      setUrl(''); setId(''); setSelectedModel('')
    } catch (e) {
      setErr(e.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={styles.card}>
      <p style={{ margin: '0 0 16px', fontWeight: 600, fontSize: 14 }}>添加摄像头</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div>
          <label style={{ fontSize: 11, color: 'var(--color-text-muted)', display: 'block', marginBottom: 6 }}>摄像头 ID</label>
          <input
            value={id} onChange={e => setId(e.target.value)}
            placeholder="例如 cam-01"
            style={styles.input}
          />
        </div>
        <div>
          <label style={{ fontSize: 11, color: 'var(--color-text-muted)', display: 'block', marginBottom: 6 }}>流地址 URL</label>
          <input
            value={url} onChange={e => setUrl(e.target.value)}
            placeholder="rtsp:// 或 http://"
            style={styles.input}
          />
        </div>
        <div>
          <label style={{ fontSize: 11, color: 'var(--color-text-muted)', display: 'block', marginBottom: 6 }}>选择模型</label>
          <select
            value={selectedModel}
            onChange={e => setSelectedModel(e.target.value)}
            style={styles.input}
          >
            <option value="yolo11n.pt">默认模型 (yolo11)</option>
            {models.map(m => (
              <option key={m.path} value={m.path}>
                {m.path.split('/').pop().replace('.pt', '')} ({m.size_mb} MB)
              </option>
            ))}
          </select>
        </div>
        {err && <p style={{ margin: 0, fontSize: 12, color: 'var(--color-accent-red)' }}>{err}</p>}
        <button
          onClick={submit} disabled={loading}
          style={{
            ...styles.buttonPrimary,
            opacity: loading ? 0.6 : 1,
          }}
        >
          {loading ? '连接中...' : '开始检测 →'}
        </button>
      </div>
    </div>
  )
}

// ─── Alert Log ────────────────────────────────────────────────────────────────

function AlertLog({ alerts, labelNames }) {
  const endRef = useRef(null)
  const [selectedImage, setSelectedImage] = useState(null)
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [alerts.length])

  return (
    <div style={{ overflowY: 'auto' }}>
      {alerts.length === 0 && (
        <p style={{ fontSize: 13, color: 'var(--color-text-muted)', textAlign: 'center', padding: 20 }}>暂无报警</p>
      )}
      {[...alerts].reverse().map(a => (
        <div key={a.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--color-border)' }}>
          {a.image_path ? (
            <img
              src={`${window.location.protocol}//${window.location.host}${a.image_path}`}
              alt="报警图片"
              style={{ width: 64, height: 48, objectFit: 'cover', borderRadius: 4, cursor: 'pointer', flexShrink: 0 }}
              onClick={() => setSelectedImage(a.image_path)}
              onError={(e) => { e.target.style.display = 'none' }}
            />
          ) : (
            <span style={{
              background: 'rgba(239, 68, 68, 0.15)',
              color: 'var(--color-accent-red)',
              borderRadius: 6,
              padding: '4px 10px',
              fontSize: 10,
              fontWeight: 600,
              letterSpacing: '0.5px',
              flexShrink: 0,
            }}>
              ALERT
            </span>
          )}
          <div style={{ flex: 1 }}>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-primary)' }}>
              {(labelNames || LABEL_NAMES)[a.label] || a.label}
              <span style={{ color: 'var(--color-text-muted)', fontSize: 12, marginLeft: 8 }}>
                {((a.confidence || 0) * 100).toFixed(0)}%
              </span>
            </p>
            <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
              {a.camera_id} · {formatTime(a.timestamp)}
            </p>
            {a.image_path && (
              <p style={{ margin: '2px 0 0', fontSize: 10, color: 'var(--color-accent-cyan)', cursor: 'pointer' }} onClick={() => setSelectedImage(a.image_path)}>
                查看图片 ↗
              </p>
            )}
          </div>
        </div>
      ))}
      <div ref={endRef} />
      {selectedImage && (
        <div
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
          onClick={() => setSelectedImage(null)}
        >
          <img src={`${window.location.protocol}//${window.location.host}${selectedImage}`} alt="报警图片" style={{ maxWidth: '90%', maxHeight: '90%', objectFit: 'contain', borderRadius: 8 }} />
          <button style={{ position: 'absolute', top: 20, right: 20, padding: '8px 16px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer', fontSize: 14 }} onClick={() => setSelectedImage(null)}>关闭</button>
        </div>
      )}
    </div>
  )
}

// ─── Detection Feed ───────────────────────────────────────────────────────────

function DetectionFeed({ detections, labelNames, labelColors }) {
  if (detections.length === 0) return (
    <p style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>当前帧无检测</p>
  )
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {detections.map((d, i) => {
        const color = (labelColors || LABEL_COLORS)[d.label] || '#888'
        // 所有检测都触发报警，全部显示粗体
        return (
          <span
            key={i}
            style={{
              background: color + '20',
              border: `1px solid ${color}`,
              color,
              borderRadius: 8,
              padding: '6px 12px',
              fontSize: 12,
              fontWeight: 600,
            }}
          >
            {(labelNames || LABEL_NAMES)[d.label] || d.label} {((d.confidence || 0) * 100).toFixed(0)}%
          </span>
        )
      })}
    </div>
  )
}

// ─── Single Camera View ───────────────────────────────────────────────────────

function CameraView({ cameraId, wsBase, onRemove, labelNames, labelColors }) {
  const [frame, setFrame] = useState(null)
  const [detections, setDetections] = useState([])
  const [stats, setStats] = useState({ fps: 0, detections: 0, alerts: 0 })
  const [alerts, setAlerts] = useState([])
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const ws = new WebSocket(`${wsBase}/ws/${cameraId}`)
    ws.onopen = () => setConnected(true)
    ws.onclose = () => setConnected(false)
    ws.onerror = () => setConnected(false)
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data)
      if (msg.type === 'frame') {
        setFrame(`data:image/jpeg;base64,${msg.jpeg_b64}`)
        setDetections(msg.detections || [])
        setStats(msg.stats || {})
        if (msg.alerts?.length > 0) {
          setAlerts(prev => [...prev, ...msg.alerts].slice(-100))
        }
      }
    }
    return () => ws.close()
  }, [cameraId, wsBase])

  return (
    <div style={{ background: 'var(--color-bg-card)', border: '1px solid var(--color-border)', borderRadius: 16, overflow: 'hidden', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 20px', borderBottom: '1px solid var(--color-border)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={styles.glowDot(connected ? '#10b981' : '#ef4444')} />
          <span style={{ fontWeight: 500, fontSize: 14 }}>{cameraId}</span>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)', background: 'var(--color-bg-tertiary)', padding: '4px 10px', borderRadius: 6 }}>
            {stats.fps} fps · {stats.detections} 检测 · {stats.alerts} 报警
          </span>
        </div>
        <button
          onClick={onRemove}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', fontSize: 18 }}
        >
          ×
        </button>
      </div>

      {/* 左右两列布局 */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {/* 左侧：视频预览 */}
        <div style={{ flex: 1, background: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 0 }}>
          {frame ? (
            <img src={frame} alt="Live feed" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
          ) : (
            <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>
              {connected ? '等待画面...' : '连接中...'}
            </p>
          )}
        </div>

        {/* 右侧：检测和报警 */}
        <div style={{ width: 260, borderLeft: '1px solid var(--color-border)', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
          {/* Detections - 占 1/10 */}
          <div style={{ padding: '14px 20px', borderBottom: '1px solid var(--color-border)', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <p style={{ margin: '0 0 10px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px', flexShrink: 0 }}>
              当前帧检测
            </p>
            <DetectionFeed detections={detections} labelNames={labelNames} labelColors={labelColors} />
          </div>

          {/* Alerts - 占 9/10 */}
          <div style={{ padding: '14px 20px', flex: 9, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <p style={{ margin: '0 0 10px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px', flexShrink: 0 }}>
              报警记录
            </p>
            <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
              <AlertLog alerts={alerts} labelNames={labelNames} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────

export default function LiveDetectionDashboard({
  wsBaseUrl,
  apiBaseUrl = '/detection',
}) {
  const [cameras, setCameras] = useState([])
  const [activeCamera, setActiveCamera] = useState(null)  // 当前查看的摄像头
  const [models, setModels] = useState([])
  const [fullRecognitionEnabled, setFullRecognitionEnabled] = useState(true)
  const [labelColors, setLabelColors] = useState(DEFAULT_LABEL_COLORS)
  const [labelNames, setLabelNames] = useState(DEFAULT_LABEL_NAMES)

  // 加载模型列表
  useEffect(() => {
    fetch('/api/models')
      .then(res => res.json())
      .then(data => setModels(data))
      .catch(() => {})
  }, [])

  // 加载摄像头列表
  useEffect(() => {
    fetch('/detection/cameras')
      .then(res => res.json())
      .then(data => {
        if (data.cameras) {
          setCameras(data.cameras)
        }
      })
      .catch(() => {})
  }, [])

  // 加载类别配置
  useEffect(() => {
    loadCategories().then(({ colors, names }) => {
      setLabelColors(colors)
      setLabelNames(names)
      LABEL_COLORS = colors
      LABEL_NAMES = names
    })
  }, [])

  const addCamera = useCallback((camera) => {
    setCameras(prev => {
      if (prev.find(c => c.camera_id === camera.camera_id)) return prev
      return [...prev, camera]
    })
  }, [])

  const removeCamera = useCallback(async (id) => {
    try {
      await fetch(`${apiBaseUrl}/cameras/${id}`, { method: 'DELETE' })
    } catch {}
    setCameras(prev => prev.filter(c => c.camera_id !== id))
    if (activeCamera === id) setActiveCamera(null)
  }, [apiBaseUrl, activeCamera])

  const toggleFullRecognition = async () => {
    const newEnabled = !fullRecognitionEnabled
    try {
      const res = await fetch(`${DETECTION_API}/categories/set-merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newEnabled),
      })
      if (res.ok) {
        setFullRecognitionEnabled(newEnabled)
        const { colors, names } = await loadCategories()
        setLabelColors(colors)
        setLabelNames(names)
        LABEL_COLORS = colors
        LABEL_NAMES = names
      }
    } catch (e) {
      console.warn('切换全量识别失败:', e)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden', maxHeight: 'calc(100vh - 140px)' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexShrink: 0, paddingRight: 8 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>实时监控</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--color-text-muted)' }}>
            {cameras.length} 个摄像头 · {activeCamera || '未选择'}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <style>{`.full-rec-tooltip { position: absolute; bottom: -36px; left: 50%; transform: translateX(-50%); background: #222; color: #fff; font-size: 11px; padding: 6px 10px; border-radius: 6px; white-space: nowrap; opacity: 0; pointer-events: none; transition: opacity 0.2s; z-index: 10; } .full-rec-btn:hover .full-rec-tooltip { opacity: 1; }`}</style>
          <span style={{ fontSize: 14, color: fullRecognitionEnabled ? '#10b981' : '#666', fontWeight: fullRecognitionEnabled ? 600 : 400 }}>
            全量识别
          </span>
          <button
            className="full-rec-btn"
            onClick={toggleFullRecognition}
            style={{
              position: 'relative',
              width: 64,
              height: 34,
              borderRadius: 17,
              border: `2px solid ${fullRecognitionEnabled ? '#10b981' : '#555'}`,
              background: fullRecognitionEnabled ? '#10b981' : 'transparent',
              cursor: 'pointer',
              transition: 'all 0.2s',
              padding: 0,
            }}
          >
            <span style={{
              position: 'absolute',
              top: 4,
              left: fullRecognitionEnabled ? 32 : 4,
              width: 24,
              height: 24,
              borderRadius: '50%',
              background: '#fff',
              transition: 'all 0.2s',
              boxShadow: '0 2px 5px rgba(0,0,0,0.3)',
            }} />
            <span className="full-rec-tooltip">
              {fullRecognitionEnabled ? '已开启：显示 COCO 80 类 + 自定义类别' : '已关闭：仅显示数据库类别'}
            </span>
          </button>
        </div>
      </div>

      {/* 主体：侧边栏 + 主区域 */}
      <div style={{ display: 'flex', flex: 1, gap: 16, minHeight: 0, alignItems: 'stretch', overflow: 'hidden' }}>
        {/* 左侧：侧边栏 */}
        <div style={{
          width: 280,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          minHeight: 0,
          boxSizing: 'border-box',
        }}>
          {/* 配置面板 - 固定 */}
          <CameraConfigPanel apiBase={apiBaseUrl} onCameraAdded={addCamera} models={models} />

          {/* 摄像头列表 - 超出可滚动 */}
          {cameras.length > 0 && (
            <div style={{
              background: 'var(--color-bg-card)',
              border: '1px solid var(--color-border)',
              borderRadius: 12,
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              minHeight: 0,
              overflow: 'hidden',
            }}>
              <p style={{ fontSize: 12, fontWeight: 600, marginBottom: 12, color: 'var(--color-text-muted)', flexShrink: 0 }}>
                摄像头列表
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, overflowY: 'auto', flex: 1, minHeight: 0 }}>
                {cameras.map(cam => (
                  <div
                    key={cam.camera_id}
                    onClick={() => setActiveCamera(cam.camera_id)}
                    style={{
                      padding: '10px 12px',
                      background: activeCamera === cam.camera_id ? 'var(--color-bg-tertiary)' : 'transparent',
                      border: `1px solid ${activeCamera === cam.camera_id ? 'var(--color-accent)' : 'var(--color-border)'}`,
                      borderRadius: 8,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 500, fontSize: 13 }}>{cam.camera_id}</div>
                      <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                        {cam.model_path?.split('/').pop()?.replace('.pt', '') || 'yolo11'}
                      </div>
                    </div>
                    <button
                      onClick={(e) => { e.stopPropagation(); removeCamera(cam.camera_id); }}
                      style={{
                        fontSize: 11,
                        color: 'var(--color-accent-red)',
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        padding: '4px 8px',
                      }}
                    >
                      删除
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* 右侧：主预览区 */}
        <div style={{ flex: 1, minWidth: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}>
          {activeCamera ? (
            <CameraView
              cameraId={activeCamera}
              wsBase={wsBaseUrl}
              onRemove={() => { setActiveCamera(null); removeCamera(activeCamera); }}
              labelNames={labelNames}
              labelColors={labelColors}
            />
          ) : cameras.length === 0 ? (
            <div style={{
              background: 'var(--color-bg-card)',
              border: '1px solid var(--color-border)',
              borderRadius: 16,
              padding: 20,
              textAlign: 'center',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              boxSizing: 'border-box',
            }}>
              <div style={{ fontSize: 48, marginBottom: 12, opacity: 0.3 }}>◉</div>
              <p style={{ color: 'var(--color-text-muted)', fontSize: 14, marginBottom: 8 }}>添加摄像头开始实时检测</p>
              <p style={{ color: 'var(--color-text-muted)', fontSize: 12, opacity: 0.7 }}>在左侧面板填写信息并点击"开始检测"</p>
            </div>
          ) : (
            <div style={{
              background: 'var(--color-bg-card)',
              border: '1px solid var(--color-border)',
              borderRadius: 16,
              padding: 20,
              textAlign: 'center',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              boxSizing: 'border-box',
            }}>
              <div style={{ fontSize: 48, marginBottom: 12, opacity: 0.3 }}>◉</div>
              <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>从左侧选择摄像头查看预览</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}