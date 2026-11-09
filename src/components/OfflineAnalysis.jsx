/**
 * 离线视频/图片分析
 * 上传视频或图片文件进行离线分析
 */

import { useState, useRef, useEffect } from 'react'

const API_BASE = '/detection'

// 从模型路径提取可读名称（训练模型路径形如 .../models/<run_id>/weights/best.pt）
function modelDisplayName(path) {
  if (!path) return '模型'
  const parts = path.split('/').filter(Boolean)
  if (parts.length >= 3) return parts[parts.length - 3]
  return parts[parts.length - 1].replace('.pt', '')
}

const DEFAULT_LABEL_COLORS = {
  object: '#00f5ff',
}
const DEFAULT_LABEL_NAMES = {
  object: '目标',
}

let LABEL_COLORS = DEFAULT_LABEL_COLORS
let LABEL_NAMES = DEFAULT_LABEL_NAMES

async function loadCategories() {
  try {
    const res = await fetch(`${API_BASE}/categories`)
    if (res.ok) {
      const data = await res.json()
      if (data.labels) {
        const colors = {}
        const names = {}
        const defaultColors = Object.values(DEFAULT_LABEL_COLORS)
        data.labels.forEach((label, idx) => {
          colors[label] = defaultColors[idx % defaultColors.length]
          names[label] = label
        })
        LABEL_COLORS = colors
        LABEL_NAMES = names
      }
    }
  } catch (e) {
    console.warn('加载类别失败:', e)
  }
}

loadCategories()

// 训练类别 id -> 显示名称映射（用于把模型输出的类别ID翻译成可读名称）
let CATEGORY_NAMES = {}

async function loadTrainingCategories() {
  try {
    const res = await fetch('/api/categories')
    if (res.ok) {
      const data = await res.json()
      const map = {}
      const list = Array.isArray(data) ? data : []
      list.forEach((c) => {
        if (c.id && c.name) map[c.id] = c.name
      })
      CATEGORY_NAMES = map
    }
  } catch (e) {
    console.warn('加载训练类别失败:', e)
  }
}

loadTrainingCategories()

// 将检测返回的 label 翻译成可读名称
function displayLabel(label) {
  return CATEGORY_NAMES[label] || LABEL_NAMES[label] || label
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
  dropZone: {
    border: '2px dashed var(--color-border)',
    borderRadius: 12,
    padding: '40px 20px',
    textAlign: 'center',
    cursor: 'pointer',
    transition: 'all 0.2s ease',
  },
  dropZoneActive: {
    borderColor: 'var(--color-accent-cyan)',
    background: 'rgba(0, 245, 255, 0.05)',
  },
  button: {
    padding: '10px 20px',
    borderRadius: 8,
    border: 'none',
    background: 'linear-gradient(135deg, var(--color-accent-cyan) 0%, #3b82f6 100%)',
    color: '#000',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
}

export default function OfflineAnalysis({ apiBaseUrl }) {
  const [file, setFile] = useState(null)
  const [filePreview, setFilePreview] = useState(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState(null)
  const [cameraId, setCameraId] = useState('')
  const [skipFrames, setSkipFrames] = useState(5)
  const [models, setModels] = useState([])
  const [selectedModel, setSelectedModel] = useState('yolo11n.pt')
  const [dragActive, setDragActive] = useState(false)
  const fileInputRef = useRef(null)

  // 加载已训练模型列表
  useEffect(() => {
    fetch('/api/models')
      .then((res) => res.json())
      .then((data) => setModels(Array.isArray(data) ? data : []))
      .catch(() => {})
  }, [])

  const handleDrop = (e) => {
    e.preventDefault()
    setDragActive(false)
    const f = e.dataTransfer.files[0]
    if (f) handleFileSelect(f)
  }

  const handleFileSelect = (f) => {
    setFile(f)
    setError(null)
    setResult(null)
    // 创建预览
    const url = URL.createObjectURL(f)
    setFilePreview(url)
  }

  const handleInputChange = (e) => {
    const f = e.target.files[0]
    if (f) handleFileSelect(f)
  }

  const analyzeFile = async () => {
    if (!file) return

    setAnalyzing(true)
    setError(null)
    setResult(null)

    const formData = new FormData()
    formData.append('file', file)

    // 判断是图片还是视频
    const isImage = file.type.startsWith('image/')
    const endpoint = isImage ? '/analyze/image' : '/analyze/video'

    // 模型路径、摄像头ID、帧采样间隔作为查询参数传递
    const params = new URLSearchParams()
    if (selectedModel) params.append('model_path', selectedModel)
    if (cameraId) params.append('camera_id', cameraId)
    if (!isImage) params.append('skip_frames', skipFrames)
    const qs = params.toString()
    const url = `${apiBaseUrl}${endpoint}${qs ? '?' + qs : ''}`

    try {
      const res = await fetch(url, {
        method: 'POST',
        body: formData,
      })
      const data = await res.json()
      if (data.error) {
        setError(data.error)
      } else {
        setResult(data)
      }
    } catch (e) {
      setError(e.message)
    } finally {
      setAnalyzing(false)
    }
  }

  const formatTime = (sec) => {
    const m = Math.floor(sec / 60)
    const s = Math.floor(sec % 60)
    return `${m}:${s.toString().padStart(2, '0')}`
  }

  return (
    <div style={{ maxWidth: 1400, margin: '0 auto', padding: '20px 32px 32px', maxHeight: 'calc(100vh - 140px)', overflowY: 'auto' }}>
      <h1 style={{ fontSize: 20, fontWeight: 600, margin: '0 0 8px', color: 'var(--color-text-primary)' }}>
        离线分析
      </h1>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 24 }}>
        上传图片或视频文件进行离线分析
      </p>

      {/* 左右分栏布局 */}
      <div style={{ display: 'flex', gap: 24 }}>
        {/* 左侧：上传配置 */}
        <div style={{ width: 400, flexShrink: 0 }}>
          <div style={styles.card}>
            <div style={styles.cardHeader}>
              <span style={{ fontWeight: 600, color: 'var(--color-accent-cyan)' }}>上传文件</span>
            </div>

            <div
              style={{
                ...styles.dropZone,
                ...(dragActive ? styles.dropZoneActive : {}),
              }}
              onDragOver={(e) => { e.preventDefault(); setDragActive(true) }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*"
                style={{ display: 'none' }}
                onChange={handleInputChange}
              />
              {filePreview ? (
                <div style={{ position: 'relative' }}>
                  {file.type.startsWith('video/') ? (
                    <video src={filePreview} style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 8 }} />
                  ) : (
                    <img src={filePreview} alt="preview" style={{ maxWidth: '100%', maxHeight: 200, borderRadius: 8 }} />
                  )}
                  <p style={{ marginTop: 12, fontSize: 13, color: 'var(--color-text-muted)' }}>{file.name}</p>
                </div>
              ) : (
                <div style={{ color: 'var(--color-text-muted)' }}>
                  <p style={{ fontSize: 24, marginBottom: 8 }}>⬢</p>
                  <p style={{ fontSize: 13 }}>拖拽文件到此处，或点击选择</p>
                  <p style={{ fontSize: 11, marginTop: 8 }}>支持图片 (jpg, png) 和视频 (mp4, avi, mov)</p>
                </div>
              )}
            </div>

            {/* 参数设置 */}
            <div style={{ display: 'flex', gap: 16, marginTop: 20 }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)', marginBottom: 6 }}>摄像头ID</label>
                <input
                  type="text"
                  value={cameraId}
                  onChange={(e) => setCameraId(e.target.value)}
                  placeholder="用于记录报警"
                  style={styles.input}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)', marginBottom: 6 }}>帧采样间隔</label>
                <input
                  type="number"
                  value={skipFrames}
                  onChange={(e) => setSkipFrames(parseInt(e.target.value) || 5)}
                  min={1}
                  max={30}
                  style={styles.input}
                />
              </div>
            </div>

            {/* 模型选择 */}
            <div style={{ marginTop: 16 }}>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--color-text-muted)', marginBottom: 6 }}>选择模型</label>
              <select
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                style={styles.input}
              >
                <option value="yolo11n.pt">默认模型 (yolo11)</option>
                {models.map((m) => (
                  <option key={m.path} value={m.path}>
                    {modelDisplayName(m.path)} ({m.size_mb} MB)
                  </option>
                ))}
              </select>
            </div>

            {/* 分析按钮 */}
            <button
              onClick={analyzeFile}
              disabled={!file || analyzing}
              style={{
                ...styles.button,
                marginTop: 20,
                opacity: (!file || analyzing) ? 0.5 : 1,
                width: '100%',
              }}
            >
              {analyzing ? '分析中...' : '开始分析'}
            </button>
          </div>

          {/* 错误信息 */}
          {error && (
            <div style={{ marginTop: 16, padding: 16, borderRadius: 12, background: 'rgba(239, 68, 68, 0.1)', border: '1px solid var(--color-accent-red)', color: 'var(--color-accent-red)', fontSize: 13 }}>
              {error}
            </div>
          )}
        </div>

        {/* 右侧：分析结果 */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {!result ? (
            <div style={{ ...styles.card, height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: 400 }}>
              <div style={{ fontSize: 48, marginBottom: 16, opacity: 0.3 }}>⬢</div>
              <p style={{ color: 'var(--color-text-muted)', fontSize: 14, marginBottom: 8 }}>上传文件开始分析</p>
              <p style={{ color: 'var(--color-text-muted)', fontSize: 12, opacity: 0.7 }}>在左侧上传图片或视频文件</p>
            </div>
          ) : (
            <div style={styles.card}>
              <div style={styles.cardHeader}>
                <span style={{ fontWeight: 600, color: 'var(--color-accent-cyan)' }}>分析结果</span>
              </div>

              {/* 统计 */}
              {result.stats && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 20 }}>
                  <div style={{ textAlign: 'center', padding: 12, background: 'var(--color-bg-tertiary)', borderRadius: 8 }}>
                    <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-accent-cyan)' }}>{result.stats.total_frames}</div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>总帧数</div>
                  </div>
                  <div style={{ textAlign: 'center', padding: 12, background: 'var(--color-bg-tertiary)', borderRadius: 8 }}>
                    <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-accent-cyan)' }}>{result.stats.processed_frames}</div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>已处理帧</div>
                  </div>
                  <div style={{ textAlign: 'center', padding: 12, background: 'var(--color-bg-tertiary)', borderRadius: 8 }}>
                    <div style={{ fontSize: 20, fontWeight: 700, color: '#f59e0b' }}>{result.stats.detection_frames}</div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>检测帧</div>
                  </div>
                  <div style={{ textAlign: 'center', padding: 12, background: 'var(--color-bg-tertiary)', borderRadius: 8 }}>
                    <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--color-accent-red)' }}>{result.stats.alert_count}</div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>报警数</div>
                  </div>
                </div>
              )}

              {/* 检测结果 */}
              {result.detections && result.detections.length > 0 && (
                <div style={{ marginBottom: 20 }}>
                  <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: 12 }}>检测目标</h4>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {result.detections.map((d, i) => (
                      <span
                        key={i}
                        style={{
                          background: LABEL_COLORS[d.label] + '15',
                          border: `1px solid ${LABEL_COLORS[d.label]}`,
                          color: LABEL_COLORS[d.label],
                          borderRadius: 8,
                          padding: '6px 12px',
                          fontSize: 12,
                        }}
                      >
                        {displayLabel(d.label)} {((d.confidence || 0) * 100).toFixed(0)}%
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* 报警列表 */}
              {result.alerts && result.alerts.length > 0 && (
                <div>
                  <h4 style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-muted)', marginBottom: 12 }}>报警事件</h4>
                  {result.alerts.map((a, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 10, background: 'rgba(239, 68, 68, 0.05)', borderRadius: 8, marginBottom: 8 }}>
                      <span style={{ background: 'var(--color-accent-red)', color: '#fff', borderRadius: 6, padding: '4px 8px', fontSize: 10, fontWeight: 600 }}>ALERT</span>
                      <span style={{ flex: 1, color: 'var(--color-text-primary)', fontSize: 13 }}>
                        {displayLabel(a.label)} {((a.confidence || 0) * 100).toFixed(0)}%
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>
                        {a.frame ? `帧 ${a.frame}` : a.camera_id}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* 无检测结果 */}
              {(!result.detections || result.detections.length === 0) && (!result.alerts || result.alerts.length === 0) && (
                <p style={{ fontSize: 13, color: 'var(--color-text-muted)', textAlign: 'center', padding: 20 }}>
                  未检测到目标（可能是模型未训练）
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}