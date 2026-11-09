/**
 * 检测事件检索
 * 查看历史检测事件，支持筛选和搜索
 */

import { useState, useEffect, useCallback } from 'react'

const API_BASE = '/detection'

const DEFAULT_LABEL_NAMES = {
  object: '目标',
}

function buildLabelNames(labels) {
  const names = { ...DEFAULT_LABEL_NAMES }
  if (labels) {
    labels.forEach(label => {
      names[label] = label
    })
  }
  return names
}

const styles = {
  page: { padding: 24, margin: '0 auto', maxHeight: 'calc(100vh - 140px)', overflowY: 'auto', width: '100%', display: 'flex', flexDirection: 'column' },
  header: { marginBottom: 20 },
  title: { margin: 0, fontSize: 20, fontWeight: 600 },
  subtitle: { margin: '4px 0 0', fontSize: 13, color: 'var(--color-text-muted)' },
  filters: { display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' },
  filterGroup: { display: 'flex', alignItems: 'center', gap: 8 },
  label: { fontSize: 13, color: 'var(--color-text-secondary)' },
  select: { padding: '8px 12px', borderRadius: 8, border: '1px solid var(--color-border)', background: 'var(--color-bg-card)', color: 'var(--color-text-primary)', fontSize: 13 },
  input: { padding: '8px 12px', borderRadius: 8, border: '1px solid var(--color-border)', background: 'var(--color-bg-card)', color: 'var(--color-text-primary)', fontSize: 13 },
  statsGrid: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 16 },
  statCard: { background: 'var(--color-bg-card)', border: '1px solid var(--color-border)', borderRadius: 12, padding: 14, textAlign: 'center' },
  statLabel: { margin: 0, fontSize: 12, color: 'var(--color-text-muted)' },
  statValue: { margin: '4px 0 0', fontSize: 22, fontWeight: 600 },
  statUnit: { fontSize: 12, fontWeight: 400, color: 'var(--color-text-muted)', marginLeft: 2 },
  list: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 },
  alertItem: { background: 'var(--color-bg-card)', border: '1px solid var(--color-border)', borderRadius: 10, padding: 8, display: 'flex', flexDirection: 'column', gap: 4, cursor: 'pointer', transition: 'border-color 0.2s' },
  alertImage: { width: '100%', height: 120, objectFit: 'cover', borderRadius: 6, background: '#000' },
  alertInfo: { flex: 1 },
  alertMeta: { display: 'flex', gap: 4, marginTop: 2, fontSize: 9, color: 'var(--color-text-muted)' },
  tag: { display: 'inline-block', padding: '2px 6px', borderRadius: 4, fontSize: 9, fontWeight: 500 },
  empty: { textAlign: 'center', padding: 60, color: 'var(--color-text-muted)' },
  searchBtn: { padding: '8px 20px', borderRadius: 8, border: 'none', background: 'linear-gradient(135deg, var(--color-accent-cyan) 0%, var(--color-accent-blue) 100%)', color: '#0a0e17', fontSize: 13, fontWeight: 600, cursor: 'pointer', boxShadow: 'var(--glow-cyan)', marginLeft: 'auto' },
  pagination: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, marginTop: 16, padding: '12px 0' },
  pageBtn: { padding: '6px 12px', borderRadius: 6, border: '1px solid var(--color-border)', background: 'var(--color-bg-card)', color: 'var(--color-text-primary)', fontSize: 12, cursor: 'pointer' },
  pageInfo: { fontSize: 13, color: 'var(--color-text-muted)' },
  modal: { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 },
  modalImage: { maxWidth: '90%', maxHeight: '90%', objectFit: 'contain', borderRadius: 8 },
  modalClose: { position: 'absolute', top: 20, right: 20, padding: '8px 16px', background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: 6, color: '#fff', cursor: 'pointer', fontSize: 14 },
}

export default function AlertHistory() {
  const [alerts, setAlerts] = useState([])
  const [stats, setStats] = useState({ total: 0, by_label: {} })
  const [cameras, setCameras] = useState([])
  const [labelNames, setLabelNames] = useState(DEFAULT_LABEL_NAMES)
  const [filterLabel, setFilterLabel] = useState('')
  const [filterCamera, setFilterCamera] = useState('')
  const [selectedImage, setSelectedImage] = useState(null)
  // 获取当天时间范围默认值的函数
  const getDefaultTimeRange = () => {
    const now = new Date()
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0)
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59)
    const pad = n => String(n).padStart(2, '0')
    const toDatetimeLocal = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    return { start: toDatetimeLocal(start), end: toDatetimeLocal(end) }
  }
  const defaultTimes = getDefaultTimeRange()
  const [startTime, setStartTime] = useState(defaultTimes.start)
  const [endTime, setEndTime] = useState(defaultTimes.end)
  const [loading, setLoading] = useState(false)
  const [offset, setOffset] = useState(0)
  const [totalFiltered, setTotalFiltered] = useState(0)
  const limit = 100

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

  // 加载类别配置（检测类别 + 训练自定义类别 id -> 名称）
  useEffect(() => {
    Promise.all([
      fetch(`${API_BASE}/categories`).then(res => res.json()).catch(() => ({})),
      fetch('/api/categories').then(res => res.json()).catch(() => []),
    ]).then(([detData, trainData]) => {
      const names = buildLabelNames(detData.labels)
      const list = Array.isArray(trainData) ? trainData : []
      list.forEach(c => { if (c.id && c.name) names[c.id] = c.name })
      setLabelNames(names)
    }).catch(() => {})
  }, [])

  const fetchAlerts = useCallback(async (pageOffset = 0) => {
    setLoading(true)
    try {
      const params = new URLSearchParams()
      if (filterLabel) params.append('label', filterLabel)
      if (filterCamera) params.append('camera_id', filterCamera)
      if (startTime) params.append('start_time', Math.floor(new Date(startTime).getTime() / 1000))
      if (endTime) params.append('end_time', Math.floor(new Date(endTime).getTime() / 1000))
      params.append('offset', pageOffset.toString())
      params.append('limit', limit.toString())
      const url = `${API_BASE}/alerts?${params.toString()}`
      const res = await fetch(url)
      if (res.ok) {
        const data = await res.json()
        setAlerts(data.alerts || [])
        setTotalFiltered(data.total || 0)
        setOffset(pageOffset)

        // 计算统计数据（只显示当前页）
        const alertsData = data.alerts || []
        const by_label = {}
        alertsData.forEach(a => {
          by_label[a.label] = (by_label[a.label] || 0) + 1
        })
        setStats({ total: data.total || alertsData.length, by_label })
      }
    } catch (e) {
      console.error('获取告警失败:', e)
    }
    setLoading(false)
  }, [filterLabel, filterCamera, startTime, endTime])

  const currentPage = Math.floor(offset / limit) + 1
  const totalPages = Math.ceil(totalFiltered / limit)

  const goToPrevPage = () => {
    if (offset > 0) {
      fetchAlerts(offset - limit)
    }
  }

  const goToNextPage = () => {
    if (offset + limit < totalFiltered) {
      fetchAlerts(offset + limit)
    }
  }

  const statData = {
    object: stats.by_label?.object || 0,
  }

  return (
    <div style={styles.page}>
      {/* 上面：检索条件 */}
      <div style={styles.header}>
        <h2 style={styles.title}>检测事件检索</h2>
        <p style={styles.subtitle}>查看历史检测记录</p>
      </div>

      {/* 统计卡片 */}
      <div style={styles.statsGrid}>
        <div style={styles.statCard}>
          <p style={styles.statLabel}>总检测数</p>
          <p style={{ ...styles.statValue, color: '#00f5ff' }}>{stats.total}<span style={styles.statUnit}>次</span></p>
        </div>
        <div style={styles.statCard}>
          <p style={styles.statLabel}>目标检测</p>
          <p style={{ ...styles.statValue, color: '#00f5ff' }}>{statData.object}<span style={styles.statUnit}>次</span></p>
        </div>
        <div style={styles.statCard}>
          <p style={styles.statLabel}>摄像头</p>
          <p style={{ ...styles.statValue, color: '#00f5ff' }}>{filterCamera || '全部'}</p>
        </div>
        <div style={styles.statCard}>
          <p style={styles.statLabel}>类别</p>
          <p style={{ ...styles.statValue, color: '#00f5ff' }}>{filterLabel || '全部'}</p>
        </div>
      </div>

      {/* 筛选器 + 查询按钮 */}
      <div style={styles.filters}>
        <div style={styles.filterGroup}>
          <span style={styles.label}>类别:</span>
          <select style={styles.select} value={filterLabel} onChange={e => setFilterLabel(e.target.value)}>
            <option value="">全部</option>
            <option value="object">目标</option>
          </select>
        </div>
        <div style={styles.filterGroup}>
          <span style={styles.label}>摄像头:</span>
          <select style={styles.select} value={filterCamera} onChange={e => setFilterCamera(e.target.value)}>
            <option value="">全部</option>
            {cameras.map(cam => (
              <option key={cam.camera_id} value={cam.camera_id}>{cam.camera_id}</option>
            ))}
          </select>
        </div>
        <div style={styles.filterGroup}>
          <span style={styles.label}>开始时间:</span>
          <input type="datetime-local" style={styles.input} value={startTime} onChange={e => setStartTime(e.target.value)} />
        </div>
        <div style={styles.filterGroup}>
          <span style={styles.label}>结束时间:</span>
          <input type="datetime-local" style={styles.input} value={endTime} onChange={e => setEndTime(e.target.value)} />
        </div>
        <button style={styles.searchBtn} onClick={() => fetchAlerts(0)} disabled={loading}>
          {loading ? '查询中...' : '查询'}
        </button>
      </div>

      {/* 下面：结果列表 */}
      <div style={{ flex: 1, overflowY: 'auto', marginTop: 16 }}>
        {loading ? (
          <div style={{ ...styles.empty, background: 'var(--color-bg-card)', borderRadius: 16 }}>
            加载中...
          </div>
        ) : alerts.length === 0 ? (
          <div style={{ ...styles.empty, background: 'var(--color-bg-card)', borderRadius: 16 }}>
            暂无检测记录
          </div>
        ) : (
          <div style={styles.list}>
            {alerts.map(alert => (
              <div key={alert.id} style={styles.alertItem} onClick={() => alert.image_path && setSelectedImage(alert.image_path)}>
                {alert.image_path ? (
                  <img
                    src={`${window.location.protocol}//${window.location.host}${alert.image_path}`}
                    alt="报警图片"
                    style={styles.alertImage}
                    onError={(e) => { e.target.style.display = 'none' }}
                  />
                ) : (
                  <div style={{ ...styles.alertImage, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)', fontSize: 12 }}>
                    无图片
                  </div>
                )}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                  <div style={{ ...styles.tag, background: '#00f5ff20', color: '#00f5ff' }}>
                    {labelNames[alert.label] || alert.label}
                  </div>
                  <span style={{ fontSize: 11, color: '#00f5ff', fontWeight: 600 }}>
                    {(alert.confidence * 100).toFixed(1)}%
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 10, color: 'var(--color-text-muted)' }}>{alert.camera_id}</span>
                  <span style={{ fontSize: 10, color: 'var(--color-text-muted)' }}>
                    {new Date(alert.timestamp * 1000).toLocaleString()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 分页控件 */}
      {totalFiltered > 0 && (
        <div style={styles.pagination}>
          <button style={styles.pageBtn} onClick={goToPrevPage} disabled={offset === 0}>
            上一页
          </button>
          <span style={styles.pageInfo}>
            第 {currentPage} / {totalPages} 页 (共 {totalFiltered} 条)
          </span>
          <button style={styles.pageBtn} onClick={goToNextPage} disabled={offset + limit >= totalFiltered}>
            下一页
          </button>
        </div>
      )}

      {/* 图片查看模态框 */}
      {selectedImage && (
        <div style={styles.modal} onClick={() => setSelectedImage(null)}>
          <img src={`${window.location.protocol}//${window.location.host}${selectedImage}`} alt="报警图片" style={styles.modalImage} />
          <button style={styles.modalClose} onClick={() => setSelectedImage(null)}>关闭</button>
        </div>
      )}
    </div>
  )
}