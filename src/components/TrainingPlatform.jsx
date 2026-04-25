/**
 * 模型训练平台 - Command Center Edition
 * 左侧: 数据集选择 + 训练参数
 * 右侧: 训练任务列表 + 已训练模型
 */

import { useState, useEffect, useCallback } from 'react'

const TRAINING_API = '/api'

const MODEL_SIZES = [
  { value: 'yolo11n', label: 'YOLO11 Nano', desc: '最快', vram: 2.0 },
  { value: 'yolo11s', label: 'YOLO11 Small', desc: '较快', vram: 5.0 },
  { value: 'yolo11m', label: 'YOLO11 Medium', desc: '中等', vram: 12.0 },
  { value: 'yolo11l', label: 'YOLO11 Large', desc: '较慢', vram: 20.0 },
  { value: 'yolo11x', label: 'YOLO11 XLarge', desc: '精度最高', vram: 30.0 },
]

const IMG_SIZES = [
  { value: 320, label: '320', desc: '最快' },
  { value: 416, label: '416', desc: '较快' },
  { value: 640, label: '640', desc: '推荐' },
  { value: 768, label: '768', desc: '较慢' },
  { value: 1024, label: '1024', desc: '最慢' },
]

const BATCH_SIZES = [
  { value: 8, label: '8', desc: '低显存' },
  { value: 16, label: '16', desc: '推荐' },
  { value: 32, label: '32', desc: '中显存' },
  { value: 64, label: '64', desc: '高显存' },
]

const STYLES = {
  root: {
    display: 'grid',
    gridTemplateColumns: '380px 1fr',
    gap: 20,
    height: 'calc(100vh - 140px)',
    minHeight: 600,
  },
  panel: {
    background: 'var(--color-bg-secondary)',
    borderRadius: 12,
    border: '1px solid var(--color-border)',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
  },
  panelHeader: {
    padding: '16px 20px',
    borderBottom: '1px solid var(--color-border)',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    background: 'linear-gradient(180deg, rgba(0,245,255,0.03) 0%, transparent 100%)',
  },
  panelTitle: {
    fontSize: 14,
    fontWeight: 600,
    color: 'var(--color-text-primary)',
    letterSpacing: '0.02em',
  },
  panelBadge: {
    fontSize: 10,
    padding: '2px 8px',
    borderRadius: 10,
    background: 'var(--color-accent-cyan)',
    color: '#000',
    fontWeight: 600,
  },
  panelContent: {
    padding: 20,
    flex: 1,
    overflow: 'auto',
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: 600,
    color: 'var(--color-text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.08em',
    marginBottom: 12,
  },
  select: {
    width: '100%',
    padding: '10px 14px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-tertiary)',
    color: 'var(--color-text-primary)',
    fontSize: 13,
    cursor: 'pointer',
    outline: 'none',
    transition: 'border-color 0.2s',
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
    transition: 'border-color 0.2s',
  },
  button: {
    width: '100%',
    padding: '12px 20px',
    borderRadius: 8,
    border: 'none',
    background: 'linear-gradient(135deg, var(--color-accent-cyan) 0%, var(--color-accent-blue) 100%)',
    color: '#000',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    boxShadow: '0 0 20px rgba(0,245,255,0.2)',
    transition: 'all 0.2s ease',
    letterSpacing: '0.02em',
  },
  buttonDisabled: {
    opacity: 0.4,
    cursor: 'not-allowed',
    boxShadow: 'none',
  },
  taskCard: {
    background: 'var(--color-bg-tertiary)',
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
    border: '1px solid var(--color-border)',
    transition: 'all 0.2s ease',
  },
  taskCardActive: {
    borderColor: 'var(--color-accent-cyan)',
    boxShadow: '0 0 20px rgba(0,245,255,0.1)',
  },
  modelCard: {
    background: 'var(--color-bg-tertiary)',
    borderRadius: 8,
    padding: 8,
    marginBottom: 6,
    border: '1px solid var(--color-border)',
  },
  emptyState: {
    textAlign: 'center',
    padding: '32px 16px',
    color: 'var(--color-text-muted)',
    fontSize: 13,
  },
  progressBar: {
    height: 6,
    background: 'var(--color-bg-primary)',
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: 8,
  },
  progressFill: {
    height: '100%',
    background: 'linear-gradient(90deg, var(--color-accent-cyan), var(--color-accent-blue))',
    borderRadius: 3,
    transition: 'width 0.5s ease',
  },
  statGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    gap: 8,
    marginTop: 12,
  },
  statItem: {
    background: 'var(--color-bg-primary)',
    borderRadius: 6,
    padding: '8px 10px',
    textAlign: 'center',
  },
  statLabel: {
    fontSize: 9,
    color: 'var(--color-text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.05em',
  },
  statValue: {
    fontSize: 14,
    fontWeight: 600,
    color: 'var(--color-accent-cyan)',
    marginTop: 2,
  },
}

const STATUS_CONFIG = {
  PENDING: { label: '等待', color: 'var(--color-accent-yellow)', bg: 'rgba(234,179,8,0.15)' },
  STARTED: { label: '启动', color: 'var(--color-accent-yellow)', bg: 'rgba(234,179,8,0.15)' },
  PROGRESS: { label: '训练中', color: 'var(--color-accent-cyan)', bg: 'rgba(0,245,255,0.15)' },
  SUCCESS: { label: '完成', color: 'var(--color-accent-green)', bg: 'rgba(16,185,129,0.15)' },
  FAILURE: { label: '失败', color: 'var(--color-accent-red)', bg: 'rgba(239,68,68,0.15)' },
}

export default function TrainingPlatform({ trainingOnline = true }) {
  const [datasets, setDatasets] = useState([])
  const [selectedDataset, setSelectedDataset] = useState('')
  const [models, setModels] = useState([])

  // 训练参数
  const [modelSize, setModelSize] = useState('yolo11n')
  const [epochs, setEpochs] = useState(50)
  const [imgsz, setImgsz] = useState(640)
  const [batch, setBatch] = useState(16)

  // 训练任务列表
  const [trainingTasks, setTrainingTasks] = useState([])

  // 加载数据
  const loadDatasets = useCallback(async () => {
    try {
      const res = await fetch(`${TRAINING_API}/datasets`)
      if (res.ok) setDatasets(await res.json())
    } catch (e) { setDatasets([]) }
  }, [])

  const loadModels = useCallback(async () => {
    try {
      const res = await fetch(`${TRAINING_API}/models`)
      if (res.ok) setModels(await res.json())
    } catch (e) { /* silent */ }
  }, [])

  // 加载训练任务
  const loadTrainingTasks = useCallback(async () => {
    try {
      const res = await fetch(`${TRAINING_API}/train`)
      if (res.ok) {
        const tasks = await res.json()
        setTrainingTasks(tasks)
        // 如果有正在训练的任务，刷新模型列表
        if (tasks.some(t => t.status === 'SUCCESS' || t.status === 'FAILURE')) {
          loadModels()
        }
      }
    } catch (e) { /* silent */ }
  }, [loadModels])

  useEffect(() => {
    loadDatasets()
    loadModels()
    loadTrainingTasks()
  }, [])

  // 轮询训练任务状态
  useEffect(() => {
    const hasActiveTasks = trainingTasks.some(t =>
      t.status === 'PENDING' || t.status === 'STARTED' || t.status === 'PROGRESS'
    )
    if (!hasActiveTasks) return

    const interval = setInterval(loadTrainingTasks, 2000)
    return () => clearInterval(interval)
  }, [trainingTasks, loadTrainingTasks])

  const startTraining = async () => {
    if (!selectedDataset) {
      alert('请先选择数据集')
      return
    }

    try {
      const res = await fetch(`${TRAINING_API}/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataset_id: selectedDataset, model_size: modelSize, epochs, imgsz, batch }),
      })

      if (res.ok) {
        loadTrainingTasks()
      } else {
        alert('启动训练失败')
      }
    } catch (e) {
      alert('启动训练失败: ' + e.message)
    }
  }

  const stopTraining = async (taskId) => {
    if (!confirm('确定要停止该训练任务吗？')) return
    try {
      const res = await fetch(`${TRAINING_API}/train/${taskId}?action=stop`, { method: 'DELETE' })
      if (res.ok) loadTrainingTasks()
    } catch (e) { /* silent */ }
  }

  const deleteTraining = async (taskId) => {
    if (!confirm('确定要删除该训练记录吗？')) return
    try {
      const res = await fetch(`${TRAINING_API}/train/${taskId}?action=delete`, { method: 'DELETE' })
      if (res.ok) loadTrainingTasks()
    } catch (e) { /* silent */ }
  }

  const downloadModel = async (modelPath) => {
    try {
      const parts = modelPath.split('/')
      const modelIdx = parts.findIndex(p => p === 'models')
      if (modelIdx === -1 || modelIdx + 1 >= parts.length) {
        console.error('Invalid model path:', modelPath)
        return
      }
      const modelId = parts[modelIdx + 1]
      const res = await fetch(`${TRAINING_API}/models/${modelId}/download`)
      if (res.ok) {
        const blob = await res.blob()
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `model_${modelId}.pt`
        a.click()
        URL.revokeObjectURL(url)
      }
    } catch (e) {
      alert('下载失败')
    }
  }

  const deleteModel = async (modelId) => {
    if (!confirm('确定要删除该模型吗？')) return
    try {
      const res = await fetch(`${TRAINING_API}/models/${modelId}`, { method: 'DELETE' })
      if (res.ok) loadModels()
    } catch (e) { /* silent */ }
  }

  const deleteDataset = async (id) => {
    try {
      const res = await fetch(`${TRAINING_API}/datasets/${id}`, { method: 'DELETE' })
      if (res.ok) {
        loadDatasets()
        if (selectedDataset === id) setSelectedDataset('')
      }
    } catch (e) { /* silent */ }
  }

  const selectedDs = datasets.find(d => d.id === selectedDataset)

  return (
    <div style={STYLES.root}>
      {/* 左侧面板 */}
      <div style={STYLES.panel}>
        <div style={STYLES.panelHeader}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-cyan)" strokeWidth="2">
            <path d="M12 2L2 7l10 5 10-5-10-5z"/>
            <path d="M2 17l10 5 10-5"/>
            <path d="M2 12l10 5 10-5"/>
          </svg>
          <span style={STYLES.panelTitle}>训练配置</span>
        </div>

        <div style={STYLES.panelContent}>
          {/* 数据集选择 */}
          <div style={{ marginBottom: 24 }}>
            <div style={STYLES.sectionTitle}>选择数据集</div>
            <select
              value={selectedDataset}
              onChange={(e) => setSelectedDataset(e.target.value)}
              style={STYLES.select}
            >
              <option value="">选择数据集...</option>
              {datasets.map(ds => (
                <option key={ds.id} value={ds.id}>
                  {ds.name} ({ds.num_images} 张)
                </option>
              ))}
            </select>

            {selectedDs && (
              <div style={{
                marginTop: 12,
                padding: 14,
                background: 'rgba(0,245,255,0.05)',
                borderRadius: 8,
                border: '1px solid rgba(0,245,255,0.2)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)' }}>
                      {selectedDs.name}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 4 }}>
                      {selectedDs.num_images} 张图片
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      if (confirm(`确定要删除数据集 "${selectedDs.name}" 吗？`)) {
                        deleteDataset(selectedDs.id)
                      }
                    }}
                    style={{
                      padding: '6px 12px',
                      fontSize: 11,
                      background: 'rgba(239,68,68,0.15)',
                      color: 'var(--color-accent-red)',
                      border: '1px solid rgba(239,68,68,0.3)',
                      borderRadius: 6,
                      cursor: 'pointer',
                    }}
                  >
                    删除
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 训练参数 */}
          <div style={{ marginBottom: 24 }}>
            <div style={STYLES.sectionTitle}>训练参数</div>

            <div style={{ marginBottom: 14 }}>
              <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 6, display: 'block' }}>
                模型大小
              </label>
              <select value={modelSize} onChange={(e) => setModelSize(e.target.value)} style={STYLES.select}>
                {MODEL_SIZES.map(m => (
                  <option key={m.value} value={m.value}>
                    {m.label} ({m.vram}GB VRAM)
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 6, display: 'block' }}>
                  Epochs
                </label>
                <input
                  type="number"
                  value={epochs}
                  onChange={(e) => setEpochs(Number(e.target.value))}
                  min={1} max={500}
                  style={STYLES.input}
                />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 6, display: 'block' }}>
                  图像尺寸
                </label>
                <select value={imgsz} onChange={(e) => setImgsz(Number(e.target.value))} style={STYLES.select}>
                  {IMG_SIZES.map(s => (
                    <option key={s.value} value={s.value}>{s.label} - {s.desc}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label style={{ fontSize: 12, color: 'var(--color-text-secondary)', marginBottom: 6, display: 'block' }}>
                批次大小
              </label>
              <select value={batch} onChange={(e) => setBatch(Number(e.target.value))} style={STYLES.select}>
                {BATCH_SIZES.map(b => (
                  <option key={b.value} value={b.value}>{b.label} - {b.desc}</option>
                ))}
              </select>
            </div>
          </div>

          {/* 开始训练按钮 */}
          <button
            onClick={startTraining}
            disabled={!selectedDataset || !trainingOnline || trainingTasks.some(t => t.status === 'PROGRESS')}
            style={{
              ...STYLES.button,
              ...((!selectedDataset || !trainingOnline || trainingTasks.some(t => t.status === 'PROGRESS')) ? STYLES.buttonDisabled : {}),
            }}
          >
            {!trainingOnline ? '训练服务离线' : trainingTasks.some(t => t.status === 'PROGRESS') ? '训练进行中...' : '开始训练'}
          </button>
        </div>
      </div>

      {/* 右侧面板 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minHeight: 0 }}>
        {/* 训练任务列表 */}
        <div style={{ ...STYLES.panel, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={STYLES.panelHeader}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-cyan)" strokeWidth="2">
              <circle cx="12" cy="12" r="10"/>
              <polyline points="12 6 12 12 16 14"/>
            </svg>
            <span style={STYLES.panelTitle}>训练任务</span>
            {trainingTasks.filter(t => t.status === 'PROGRESS').length > 0 && (
              <span style={STYLES.panelBadge}>
                {trainingTasks.filter(t => t.status === 'PROGRESS').length}
              </span>
            )}
          </div>

          <div style={{ ...STYLES.panelContent, padding: 16, flex: 1, overflow: 'auto' }}>
            {trainingTasks.length === 0 ? (
              <div style={{ ...STYLES.emptyState, height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <div style={{ fontSize: 32, marginBottom: 12, opacity: 0.5 }}>📋</div>
                <div>暂无训练任务</div>
                <div style={{ fontSize: 11, marginTop: 4 }}>选择数据集并点击开始训练</div>
              </div>
            ) : (
              trainingTasks.map((task) => {
                const status = STATUS_CONFIG[task.status] || STATUS_CONFIG.PENDING
                const isActive = ['PENDING', 'STARTED', 'PROGRESS'].includes(task.status)
                return (
                  <div
                    key={task.task_id}
                    style={{
                      ...STYLES.taskCard,
                      ...(task.status === 'PROGRESS' ? STYLES.taskCardActive : {}),
                      padding: '10px 14px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {/* 状态标签 */}
                      <span style={{
                        padding: '3px 8px',
                        borderRadius: 4,
                        fontSize: 10,
                        fontWeight: 600,
                        background: status.bg,
                        color: status.color,
                        flexShrink: 0,
                      }}>
                        {status.label}
                      </span>

                      {/* 任务信息 */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-primary)', display: 'flex', gap: 6, alignItems: 'center' }}>
                          <span>{task.model_size || modelSize}</span>
                          <span style={{ color: 'var(--color-text-muted)' }}>|</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{task.dataset_name || '未知数据集'}</span>
                        </div>
                        <div style={{ fontSize: 10, color: 'var(--color-text-muted)', marginTop: 2 }}>
                          {task.started_at ? new Date(task.started_at * 1000).toLocaleString('zh-CN') : ''}
                          {task.status === 'PROGRESS' && ` • ${task.progress || 0}%`}
                        </div>
                      </div>

                      {/* 进度条 (训练中) */}
                      {task.status === 'PROGRESS' && (
                        <div style={{ width: 80, flexShrink: 0 }}>
                          <div style={STYLES.progressBar}>
                            <div style={{ ...STYLES.progressFill, width: `${task.progress || 0}%` }} />
                          </div>
                        </div>
                      )}

                      {/* 完成/失败信息 */}
                      {task.status === 'SUCCESS' && (
                        <span style={{ fontSize: 10, color: 'var(--color-accent-green)', flexShrink: 0 }}>
                          ✓ 完成
                        </span>
                      )}
                      {task.status === 'FAILURE' && (
                        <span style={{ fontSize: 10, color: 'var(--color-accent-red)', flexShrink: 0 }}>
                          ✗ {task.error || '失败'}
                        </span>
                      )}

                      {/* 操作按钮 */}
                      <button
                        onClick={() => isActive ? stopTraining(task.task_id) : deleteTraining(task.task_id)}
                        style={{
                          padding: '4px 10px',
                          fontSize: 10,
                          background: 'rgba(239,68,68,0.15)',
                          color: 'var(--color-accent-red)',
                          border: '1px solid rgba(239,68,68,0.3)',
                          borderRadius: 4,
                          cursor: 'pointer',
                          flexShrink: 0,
                        }}
                      >
                        {isActive ? '停止' : '删除'}
                      </button>
                    </div>

                    {/* 实时指标 (训练中显示) */}
                    {task.metrics && task.status === 'PROGRESS' && (
                      <div style={{ ...STYLES.statGrid, marginTop: 8 }}>
                        {Object.entries(task.metrics).slice(0, 6).map(([key, val]) => (
                          <div key={key} style={STYLES.statItem}>
                            <div style={STYLES.statLabel}>{key.replace('train_', '').replace('val_', '')}</div>
                            <div style={STYLES.statValue}>
                              {typeof val === 'number' ? val.toFixed(4) : val}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>
        </div>

        {/* 已训练模型 */}
        <div style={{ ...STYLES.panel, maxHeight: 280, flexShrink: 0 }}>
          <div style={STYLES.panelHeader}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-cyan)" strokeWidth="2">
              <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
            </svg>
            <span style={STYLES.panelTitle}>已训练模型</span>
            <span style={{ ...STYLES.panelBadge, background: 'var(--color-text-muted)' }}>
              {models.length}
            </span>
          </div>

          <div style={{ ...STYLES.panelContent, padding: 12, overflow: 'auto' }}>
            {models.length === 0 ? (
              <div style={STYLES.emptyState}>
                <div style={{ fontSize: 24, marginBottom: 8, opacity: 0.5 }}>🗃️</div>
                <div>暂无模型</div>
              </div>
            ) : (
              <div style={{ maxHeight: 180, overflow: 'auto' }}>
                {models.map((m) => {
                  const parts = m.path.split('/')
                  const idx = parts.findIndex(p => p === 'models')
                  const modelId = parts[idx + 1]
                  return (
                    <div key={m.path} style={{ ...STYLES.modelCard, padding: '8px 12px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1 }}>
                        {/* 模型名称 */}
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--color-text-primary)' }}>
                            model_{modelId}
                          </div>
                          <div style={{ fontSize: 10, color: 'var(--color-text-muted)', marginTop: 2 }}>
                            {m.modified ? new Date(m.modified * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''}
                            {m.size_mb ? ` • ${m.size_mb} MB` : ''}
                          </div>
                        </div>

                        {/* mAP指标 */}
                        {m.metrics && (
                          <div style={{ fontSize: 10, color: 'var(--color-accent-cyan)', flexShrink: 0 }}>
                            mAP: {(m.metrics.map || m.metrics.map === 0) ? m.metrics.map.toFixed(3) : 'N/A'}
                          </div>
                        )}

                        {/* 按钮 */}
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            onClick={() => downloadModel(m.path)}
                            style={{
                              padding: '4px 8px',
                              fontSize: 10,
                              background: 'var(--color-bg-primary)',
                              color: 'var(--color-text-primary)',
                              border: '1px solid var(--color-border)',
                              borderRadius: 4,
                              cursor: 'pointer',
                            }}
                          >
                            下载
                          </button>
                          <button
                            onClick={() => deleteModel(modelId)}
                            style={{
                              padding: '4px 8px',
                              fontSize: 10,
                              background: 'rgba(239,68,68,0.15)',
                              color: 'var(--color-accent-red)',
                              border: '1px solid rgba(239,68,68,0.3)',
                              borderRadius: 4,
                              cursor: 'pointer',
                            }}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
