/**
 * 模型训练平台
 * 上传数据集、启动训练、查看训练状态
 */

import { useState, useEffect, useRef } from 'react'

const TRAINING_API = '/api'

const MODEL_SIZES = [
  { value: 'yolo11n', label: 'YOLO11 Nano', desc: '默认，最快', vram: 2.0 },
  { value: 'yolo11s', label: 'YOLO11 Small', desc: '较快', vram: 5.0 },
  { value: 'yolo11m', label: 'YOLO11 Medium', desc: '中等', vram: 12.0 },
  { value: 'yolo11l', label: 'YOLO11 Large', desc: '较慢', vram: 20.0 },
  { value: 'yolo11x', label: 'YOLO11 XLarge', desc: '最慢，精度最高', vram: 30.0 },
]

const IMG_SIZES = [
  { value: 640, label: '640', desc: '默认（推荐）' },
  { value: 320, label: '320', desc: '更快' },
  { value: 416, label: '416', desc: '较快' },
  { value: 480, label: '480', desc: '中等' },
  { value: 768, label: '768', desc: '较慢' },
  { value: 1024, label: '1024', desc: '最慢' },
]

const BATCH_SIZES = [
  { value: 16, label: '16', desc: '默认（推荐）' },
  { value: 8, label: '8', desc: '显存低' },
  { value: 32, label: '32', desc: '显存中' },
  { value: 64, label: '64', desc: '显存高' },
]

const STYLES = {
  card: {
    background: 'var(--color-bg-secondary)',
    borderRadius: 12,
    border: '1px solid var(--color-border)',
    padding: 24,
    marginBottom: 16,
  },
  title: {
    fontSize: 16,
    fontWeight: 600,
    color: 'var(--color-text-primary)',
    marginBottom: 16,
  },
  button: {
    background: 'linear-gradient(135deg, var(--color-accent-cyan) 0%, var(--color-accent-blue) 100%)',
    color: '#000',
    border: 'none',
    borderRadius: 8,
    padding: '12px 24px',
    fontSize: 14,
    fontWeight: 600,
    cursor: 'pointer',
    boxShadow: 'var(--glow-cyan)',
    transition: 'all 0.2s ease',
  },
  buttonHover: {
    transform: 'translateY(-1px)',
    boxShadow: '0 4px 20px rgba(0, 245, 255, 0.4)',
  },
  buttonDisabled: {
    opacity: 0.5,
    cursor: 'not-allowed',
  },
  uploadArea: {
    border: '2px dashed var(--color-border)',
    borderRadius: 12,
    padding: 32,
    textAlign: 'center',
    cursor: 'pointer',
    transition: 'all 0.2s ease',
    background: 'var(--color-bg-tertiary)',
  },
  uploadAreaActive: {
    borderColor: 'var(--color-accent-cyan)',
    background: 'rgba(0, 245, 255, 0.05)',
  },
  input: {
    width: '100%',
    padding: '12px 16px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-tertiary)',
    color: 'var(--color-text-primary)',
    fontSize: 14,
  },
  select: {
    width: '100%',
    padding: '12px 16px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-tertiary)',
    color: 'var(--color-text-primary)',
    fontSize: 14,
  },
  label: {
    fontSize: 13,
    color: 'var(--color-text-secondary)',
    marginBottom: 6,
    display: 'block',
  },
}

export default function TrainingPlatform() {
  // 数据集相关
  const [datasets, setDatasets] = useState([])
  const [selectedDataset, setSelectedDataset] = useState('')
  const [uploading, setUploading] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [showUpload, setShowUpload] = useState(false) // 展开/收起上传区域

  // 训练参数
  const [modelSize, setModelSize] = useState('yolo11n')
  const [epochs, setEpochs] = useState(50)
  const [imgsz, setImgsz] = useState(640)
  const [batch, setBatch] = useState(16)

  // 训练状态
  const [trainingTask, setTrainingTask] = useState(null)
  const [polling, setPolling] = useState(false)

  // 已有模型
  const [models, setModels] = useState([])

  // 文件上传
  const imageInputRef = useRef(null)
  const labelInputRef = useRef(null)
  const [imageFiles, setImageFiles] = useState([])
  const [labelFiles, setLabelFiles] = useState([])
  const [datasetName, setDatasetName] = useState('')

  // 交互状态
  const [buttonHover, setButtonHover] = useState({ upload: false, reset: false })

  // 加载数据集列表
  useEffect(() => {
    loadDatasets()
    loadModels()
  }, [])

  // 轮询训练状态
  useEffect(() => {
    if (!trainingTask) return

    const poll = async () => {
      try {
        const res = await fetch(`${TRAINING_API}/train/${trainingTask.task_id}`)
        const data = await res.json()
        setTrainingTask(data)
        if (data.status === 'SUCCESS' || data.status === 'FAILURE') {
          setPolling(false)
          loadModels()
        }
      } catch (e) {
        console.error('Failed to poll training status:', e)
      }
    }

    if (polling) {
      const interval = setInterval(poll, 2000)
      return () => clearInterval(interval)
    }
  }, [trainingTask, polling])

  const loadDatasets = async () => {
    try {
      const res = await fetch(`${TRAINING_API}/datasets`)
      if (res.ok) {
        const data = await res.json()
        setDatasets(data)
      }
    } catch (e) {
      console.error('Failed to load datasets:', e)
    }
  }

  const deleteDataset = async (id) => {
    try {
      const res = await fetch(`${TRAINING_API}/datasets/${id}`, { method: 'DELETE' })
      if (res.ok) {
        loadDatasets()
        if (selectedDataset === id) {
          setSelectedDataset('')
        }
      } else {
        const e = await res.json()
        alert(e.detail || '删除失败')
      }
    } catch (e) {
      console.error('Failed to delete dataset:', e)
      alert('删除失败')
    }
  }

  const loadModels = async () => {
    try {
      const res = await fetch(`${TRAINING_API}/models`)
      if (res.ok) {
        const data = await res.json()
        setModels(data)
      }
    } catch (e) {
      console.error('Failed to load models:', e)
    }
  }

  const deleteModel = async (modelId) => {
    try {
      const res = await fetch(`${TRAINING_API}/models/${modelId}`, { method: 'DELETE' })
      if (res.ok) {
        loadModels()
      } else {
        const e = await res.json()
        alert(e.detail || '删除失败')
      }
    } catch (e) {
      console.error('Failed to delete model:', e)
      alert('删除失败')
    }
  }

  const handleFileSelect = (e, type) => {
    const files = Array.from(e.target.files)
    if (type === 'image') {
      setImageFiles(files)
    } else {
      setLabelFiles(files)
    }
  }

  const uploadDataset = async () => {
    if (!imageFiles.length || !labelFiles.length || !datasetName) {
      alert('请选择图片、标注文件并输入数据集名称')
      return
    }

    setUploading(true)
    setProgressText('准备上传...')
    const BATCH_SIZE = 500
    let currentDatasetId = null

    try {
      for (let i = 0; i < imageFiles.length; i += BATCH_SIZE) {
        const imageBatch = imageFiles.slice(i, i + BATCH_SIZE)
        const labelBatch = labelFiles.slice(i, i + BATCH_SIZE)
        const formData = new FormData()
        imageBatch.forEach(f => formData.append('images', f))
        labelBatch.forEach(f => formData.append('labels', f))
        formData.append('name', datasetName)
        if (currentDatasetId) {
          formData.append('dataset_id', currentDatasetId)
        }

        const batchNum = Math.floor(i / BATCH_SIZE) + 1
        const totalBatches = Math.ceil(imageFiles.length / BATCH_SIZE)
        setProgressText(`上传中 第${batchNum}/${totalBatches}批 (${Math.min(i + BATCH_SIZE, imageFiles.length)}/${imageFiles.length})...`)

        const res = await fetch(`${TRAINING_API}/datasets/upload`, {
          method: 'POST',
          body: formData,
        })
        if (!res.ok) {
          const err = await res.json()
          throw new Error(err.detail || '上传失败')
        }
        const data = await res.json()
        currentDatasetId = data.id
      }

      setSelectedDataset(currentDatasetId)
      loadDatasets()
      setProgressText('')
      alert(`数据集上传成功！ID: ${currentDatasetId}`)
    } catch (e) {
      alert('上传失败: ' + e.message)
    } finally {
      setUploading(false)
      setProgressText('')
    }
  }

  const startTraining = async () => {
    if (!selectedDataset) {
      alert('请先选择或上传数据集')
      return
    }

    try {
      const res = await fetch(`${TRAINING_API}/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataset_id: selectedDataset,
          model_size: modelSize,
          epochs,
          imgsz,
          batch,
        }),
      })

      if (res.ok) {
        const data = await res.json()
        setTrainingTask(data)
        setPolling(true)
      } else {
        alert('启动训练失败')
      }
    } catch (e) {
      alert('启动训练失败: ' + e.message)
    }
  }

  const downloadModel = async (modelPath) => {
    try {
      // 从路径中提取模型ID (例如: data/models/b01f17f9/weights/best.pt -> b01f17f9)
      const parts = modelPath.split('/')
      const modelIdx = parts.findIndex(p => p === 'models')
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
      alert('下载失败: ' + e.message)
    }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24 }}>
      {/* 左侧：数据集 */}
      <div>
        {/* 折叠的上传区域 */}
        <div style={STYLES.card}>
          <div
            onClick={() => setShowUpload(!showUpload)}
            style={{ cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
          >
            <h3 style={{ ...STYLES.title, marginBottom: 0 }}>上传数据集</h3>
            <span style={{ fontSize: 18, color: 'var(--color-text-muted)' }}>
              {showUpload ? '▼' : '▶'}
            </span>
          </div>

          {/* 折叠时显示简要信息 */}
          {!showUpload && (
            <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8 }}>
              点击展开上传新数据集，或直接选择已有数据集
            </p>
          )}
        </div>

        {/* 展开的上传内容 */}
        {showUpload && (
          <div style={{ ...STYLES.card, marginTop: -8 }}>
            <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 16 }}>
              请选择图片文件和对应的YOLO标注文件（images和labels需一一对应）
            </p>

            <div style={{ marginBottom: 16 }}>
              <label style={STYLES.label}>数据集名称</label>
              <input
                type="text"
                value={datasetName}
                onChange={(e) => setDatasetName(e.target.value)}
                placeholder="例如: tea_theft_v1"
                style={STYLES.input}
              />
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={STYLES.label}>
                🖼️ 图片文件
                <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}> (支持 jpg/png/webp)</span>
              </label>

              {/* 图片文件选择区域 */}
              <div
                onClick={() => imageInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation() }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (e.dataTransfer.files.length) {
                    const event = { target: { files: e.dataTransfer.files } }
                    handleFileSelect(event, 'image')
                  }
                }}
                style={{
                  ...STYLES.uploadArea,
                  borderColor: imageFiles.length > 0 ? 'var(--color-accent-green)' : 'var(--color-border)',
                  background: imageFiles.length > 0 ? 'rgba(16, 185, 129, 0.05)' : 'var(--color-bg-tertiary)',
                }}
              >
                {imageFiles.length > 0 ? (
                  <div>
                    <div style={{ fontSize: 24, marginBottom: 8 }}>✅</div>
                    <div style={{ color: 'var(--color-accent-green)', fontWeight: 500 }}>
                      {imageFiles.length} 张图片已选择
                    </div>
                    <div style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 4 }}>
                      点击或拖拽替换
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: 24, marginBottom: 8 }}>🖼️</div>
                    <div style={{ color: 'var(--color-text-primary)', fontWeight: 500 }}>
                      点击选择图片
                    </div>
                    <div style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 4 }}>
                      或拖拽文件到此处
                    </div>
                  </div>
                )}
              </div>

              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={(e) => handleFileSelect(e, 'image')}
                style={{ display: 'none' }}
              />

              {imageFiles.length > 0 && (
                <div style={{
                  marginTop: 8,
                  padding: 12,
                  background: 'var(--color-bg-tertiary)',
                  borderRadius: 8,
                  fontSize: 12,
                }}>
                  <div style={{ color: 'var(--color-text-muted)', maxHeight: 60, overflow: 'auto' }}>
                    {imageFiles.slice(0, 5).map((f, i) => <div key={i} style={{ marginBottom: 2 }}>{f.name}</div>)}
                    {imageFiles.length > 5 && <div style={{ color: 'var(--color-text-muted)' }}>...还有 {imageFiles.length - 5} 个文件</div>}
                  </div>
                </div>
              )}
            </div>

            <div style={{ marginBottom: 16 }}>
              <label style={STYLES.label}>
                📄 标注文件
                <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}> (YOLO .txt 格式)</span>
              </label>

              {/* 标注文件选择区域 */}
              <div
                onClick={() => labelInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation() }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  if (e.dataTransfer.files.length) {
                    const event = { target: { files: e.dataTransfer.files } }
                    handleFileSelect(event, 'label')
                  }
                }}
                style={{
                  ...STYLES.uploadArea,
                  borderColor: labelFiles.length > 0 ? 'var(--color-accent-green)' : 'var(--color-border)',
                  background: labelFiles.length > 0 ? 'rgba(16, 185, 129, 0.05)' : 'var(--color-bg-tertiary)',
                }}
              >
                {labelFiles.length > 0 ? (
                  <div>
                    <div style={{ fontSize: 24, marginBottom: 8 }}>✅</div>
                    <div style={{ color: 'var(--color-accent-green)', fontWeight: 500 }}>
                      {labelFiles.length} 个标注文件已选择
                    </div>
                    <div style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 4 }}>
                      点击或拖拽替换
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: 24, marginBottom: 8 }}>📄</div>
                    <div style={{ color: 'var(--color-text-primary)', fontWeight: 500 }}>
                      点击选择标注文件
                    </div>
                    <div style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 4 }}>
                      或拖拽文件到此处
                    </div>
                  </div>
                )}
              </div>

              <input
                ref={labelInputRef}
                type="file"
                accept=".txt"
                multiple
                onChange={(e) => handleFileSelect(e, 'label')}
                style={{ display: 'none' }}
              />

              {labelFiles.length > 0 && (
                <div style={{
                  marginTop: 8,
                  padding: 12,
                  background: 'var(--color-bg-tertiary)',
                  borderRadius: 8,
                  fontSize: 12,
                }}>
                  <div style={{ color: 'var(--color-text-muted)', maxHeight: 60, overflow: 'auto' }}>
                    {labelFiles.slice(0, 5).map((f, i) => <div key={i} style={{ marginBottom: 2 }}>{f.name}</div>)}
                    {labelFiles.length > 5 && <div style={{ color: 'var(--color-text-muted)' }}>...还有 {labelFiles.length - 5} 个文件</div>}
                  </div>
                </div>
              )}
            </div>

            {/* 文件数量匹配提示 */}
            {imageFiles.length > 0 && labelFiles.length > 0 && (
              <div style={{
                marginBottom: 16,
                padding: 12,
                borderRadius: 8,
                fontSize: 13,
                background: imageFiles.length === labelFiles.length
                  ? 'rgba(16, 185, 129, 0.1)'
                  : 'rgba(239, 68, 68, 0.1)',
                color: imageFiles.length === labelFiles.length
                  ? 'var(--color-accent-green)'
                  : 'var(--color-accent-red)',
              }}>
                {imageFiles.length === labelFiles.length ? (
                  '✓ 图片与标注文件数量匹配'
                ) : (
                  `⚠ 图片与标注文件数量不匹配 (${imageFiles.length} vs ${labelFiles.length})`
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={uploadDataset}
                disabled={uploading || !imageFiles.length || !labelFiles.length || !datasetName}
                onMouseEnter={() => setButtonHover(prev => ({ ...prev, upload: true }))}
                onMouseLeave={() => setButtonHover(prev => ({ ...prev, upload: false }))}
                style={{
                  ...STYLES.button,
                  ...((uploading || !imageFiles.length || !labelFiles.length || !datasetName) ? STYLES.buttonDisabled : {}),
                  ...(buttonHover.upload && !uploading ? STYLES.buttonHover : {}),
                  flex: 1,
                }}
              >
                {uploading ? (
                  <>
                    <span style={{ marginRight: 8 }}>⏳</span>
                    {progressText || '上传中...'}
                  </>
                ) : (
                  <>
                    <span style={{ marginRight: 8 }}>📤</span>
                    上传数据集
                  </>
                )}
              </button>
              <button
                onClick={() => {
                  setImageFiles([])
                  setLabelFiles([])
                  setDatasetName('')
                  if (imageInputRef.current) imageInputRef.current.value = ''
                  if (labelInputRef.current) labelInputRef.current.value = ''
                }}
                onMouseEnter={() => setButtonHover(prev => ({ ...prev, reset: true }))}
                onMouseLeave={() => setButtonHover(prev => ({ ...prev, reset: false }))}
                style={{
                  ...STYLES.button,
                  ...(buttonHover.reset && !uploading ? STYLES.buttonHover : {}),
                  background: 'var(--color-bg-tertiary)',
                  color: 'var(--color-text-primary)',
                  boxShadow: 'none',
                }}
              >
                重置
              </button>
            </div>

            {/* 上传进度 */}
            {uploading && (
              <div style={{ marginTop: 16 }}>
                <div style={{
                  height: 4,
                  background: 'var(--color-bg-tertiary)',
                  borderRadius: 2,
                  overflow: 'hidden',
                }}>
                  <div style={{
                    height: '100%',
                    width: '100%',
                    background: 'linear-gradient(90deg, var(--color-accent-cyan), var(--color-accent-blue))',
                    animation: 'uploadPulse 1.5s ease-in-out infinite',
                  }} />
                </div>
                <style>{`
                  @keyframes uploadPulse {
                    0%, 100% { opacity: 0.6; }
                    50% { opacity: 1; }
                  }
                `}</style>
                <p style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 8, textAlign: 'center' }}>
                  正在上传 {imageFiles.length + labelFiles.length} 个文件...
                </p>
              </div>
            )}
          </div>
        )}

        {/* 选择已有数据集 */}
        <div style={STYLES.card}>
          <h3 style={STYLES.title}>选择数据集</h3>
          {datasets.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>暂无数据集</p>
          ) : (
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
          )}
          {selectedDataset && datasets.find(d => d.id === selectedDataset) && (
            <div style={{
              marginTop: 12,
              padding: 12,
              background: 'var(--color-bg-tertiary)',
              borderRadius: 8,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>
                  {datasets.find(d => d.id === selectedDataset).name}
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-text-muted)', marginTop: 4 }}>
                  {datasets.find(d => d.id === selectedDataset).num_images} 张图片
                </div>
              </div>
              <button
                onClick={() => {
                  const ds = datasets.find(d => d.id === selectedDataset)
                  if (confirm(`确定要删除数据集 "${ds.name}" 吗？`)) {
                    deleteDataset(selectedDataset)
                  }
                }}
                style={{
                  padding: '6px 12px',
                  fontSize: 12,
                  background: 'var(--color-accent-red)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                删除
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 右侧：训练配置 */}
      <div>
        <div style={STYLES.card}>
          <h3 style={STYLES.title}>训练参数</h3>
          <div style={{ marginBottom: 16 }}>
            <label style={STYLES.label}>模型大小</label>
            <select
              value={modelSize}
              onChange={(e) => setModelSize(e.target.value)}
              style={STYLES.select}
            >
              {MODEL_SIZES.map(m => (
                <option key={m.value} value={m.value}>{m.label} - {m.desc} ({m.vram}GB 显存)</option>
              ))}
            </select>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 16 }}>
            <div>
              <label style={STYLES.label}>Epochs (训练轮数)</label>
              <input
                type="number"
                value={epochs}
                onChange={(e) => setEpochs(Number(e.target.value))}
                min={1}
                max={500}
                style={STYLES.input}
              />
            </div>
            <div>
              <label style={STYLES.label}>图像尺寸 (imgsz)</label>
              <select
                value={imgsz}
                onChange={(e) => setImgsz(Number(e.target.value))}
                style={STYLES.select}
              >
                {IMG_SIZES.map(s => (
                  <option key={s.value} value={s.value}>{s.label} - {s.desc}</option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ marginBottom: 16 }}>
            <label style={STYLES.label}>批次大小 (batch)</label>
            <select
              value={batch}
              onChange={(e) => setBatch(Number(e.target.value))}
              style={STYLES.select}
            >
              {BATCH_SIZES.map(b => (
                <option key={b.value} value={b.value}>{b.label} - {b.desc}</option>
              ))}
            </select>
          </div>

          <button
            onClick={startTraining}
            disabled={!selectedDataset || (trainingTask && polling)}
            style={{ ...STYLES.button, ...((!selectedDataset || (trainingTask && polling)) ? STYLES.buttonDisabled : {}) }}
          >
            {trainingTask && polling ? '训练中...' : '开始训练'}
          </button>
        </div>

        {/* 训练状态 */}
        {trainingTask && (
          <div style={STYLES.card}>
            <h3 style={STYLES.title}>训练状态</h3>

            {/* 状态标签和进度 */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
              <span style={{
                padding: '4px 12px',
                borderRadius: 4,
                fontSize: 12,
                fontWeight: 600,
                background: trainingTask.status === 'SUCCESS' ? 'var(--color-accent-green)' :
                           trainingTask.status === 'FAILURE' ? 'var(--color-accent-red)' :
                           trainingTask.status === 'PENDING' ? 'var(--color-accent-yellow)' :
                           trainingTask.status === 'PROGRESS' ? 'var(--color-accent-cyan)' :
                           'var(--color-text-muted)',
                color: trainingTask.status === 'PENDING' ? '#000' : '#fff',
              }}>
                {trainingTask.status === 'PENDING' && '等待中'}
                {trainingTask.status === 'STARTED' && '启动中'}
                {trainingTask.status === 'PROGRESS' && '训练中'}
                {trainingTask.status === 'SUCCESS' && '完成'}
                {trainingTask.status === 'FAILURE' && '失败'}
              </span>

              {/* 进度条 */}
              {trainingTask.status === 'PROGRESS' && trainingTask.progress !== null && (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{
                    flex: 1,
                    height: 8,
                    background: 'var(--color-bg-tertiary)',
                    borderRadius: 4,
                    overflow: 'hidden',
                  }}>
                    <div style={{
                      height: '100%',
                      width: `${trainingTask.progress}%`,
                      background: 'linear-gradient(90deg, var(--color-accent-cyan), var(--color-accent-blue))',
                      transition: 'width 0.5s ease',
                    }} />
                  </div>
                  <span style={{ fontSize: 14, color: 'var(--color-text-secondary)', minWidth: 45 }}>
                    {trainingTask.progress}%
                  </span>
                </div>
              )}
            </div>

            {/* Epoch 信息 */}
            {trainingTask.current_epoch && trainingTask.total_epochs && (
              <div style={{
                marginBottom: 16,
                padding: 12,
                background: 'var(--color-bg-tertiary)',
                borderRadius: 8,
                fontSize: 13,
              }}>
                <div style={{ color: 'var(--color-text-secondary)', marginBottom: 4 }}>训练进度</div>
                <div style={{ color: 'var(--color-text-primary)', fontSize: 18, fontWeight: 600 }}>
                  Epoch {trainingTask.current_epoch} / {trainingTask.total_epochs}
                </div>
              </div>
            )}

            {/* 实时指标 */}
            {trainingTask.metrics && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
                  训练指标
                </div>
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: 8,
                }}>
                  {Object.entries(trainingTask.metrics).slice(0, 9).map(([key, value]) => (
                    <div key={key} style={{
                      padding: 8,
                      background: 'var(--color-bg-tertiary)',
                      borderRadius: 6,
                      textAlign: 'center',
                    }}>
                      <div style={{ fontSize: 10, color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>
                        {key.replace('train_', '').replace('val_', '')}
                      </div>
                      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-accent-cyan)' }}>
                        {typeof value === 'number' ? value.toFixed(4) : value}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 训练日志 */}
            {trainingTask.logs && trainingTask.logs.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 13, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
                  训练日志
                </div>
                <div style={{
                  background: 'var(--color-bg-primary)',
                  borderRadius: 8,
                  padding: 12,
                  maxHeight: 200,
                  overflow: 'auto',
                  fontFamily: 'monospace',
                  fontSize: 12,
                }}>
                  {trainingTask.logs.map((log, i) => (
                    <div key={i} style={{
                      padding: '4px 0',
                      borderBottom: i < trainingTask.logs.length - 1 ? '1px solid var(--color-border)' : 'none',
                      color: log.message?.includes('ERROR') ? 'var(--color-accent-red)' : 'var(--color-text-secondary)',
                    }}>
                      <span style={{ color: 'var(--color-text-muted)', marginRight: 8 }}>
                        [{log.time}]
                      </span>
                      {log.message}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 等待状态 */}
            {trainingTask.status === 'PENDING' && (
              <div style={{
                padding: 24,
                textAlign: 'center',
                color: 'var(--color-text-muted)',
              }}>
                <div style={{ fontSize: 24, marginBottom: 8 }}>⏳</div>
                <p>等待 Celery worker 处理任务...</p>
                <p style={{ fontSize: 12, marginTop: 4 }}>请确保 Celery worker 正在运行</p>
              </div>
            )}

            {/* 错误信息 */}
            {trainingTask.error && (
              <div style={{
                padding: 12,
                background: 'rgba(239, 68, 68, 0.1)',
                borderRadius: 8,
                color: 'var(--color-accent-red)',
                fontSize: 13,
              }}>
                错误: {trainingTask.error}
              </div>
            )}

            {/* 成功完成 */}
            {trainingTask.status === 'SUCCESS' && (
              <div style={{
                padding: 16,
                background: 'rgba(16, 185, 129, 0.1)',
                borderRadius: 8,
                textAlign: 'center',
              }}>
                <div style={{ fontSize: 24, marginBottom: 8 }}>🎉</div>
                <div style={{ color: 'var(--color-accent-green)', fontWeight: 600, marginBottom: 8 }}>
                  训练完成！
                </div>
                {trainingTask.model_path && (
                  <p style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                    模型已保存至: {trainingTask.model_path}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* 模型列表 */}
        <div style={STYLES.card}>
          <h3 style={STYLES.title}>已训练模型</h3>
          {models.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>暂无模型</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 200, overflowY: 'auto' }}>
              {models.map(m => (
                <div key={m.path} style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                  padding: 12, background: 'var(--color-bg-tertiary)', borderRadius: 8,
                }}>
                  <div>
                    <div style={{ fontWeight: 500, color: 'var(--color-text-primary)' }}>
                      {(() => { const parts = m.path.split('/'); const idx = parts.findIndex(p => p === 'models'); return `model_${parts[idx + 1]}`; })()}
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                      {m.modified ? new Date(m.modified * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''} {m.size_mb ? `| ${m.size_mb} MB` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      onClick={() => downloadModel(m.path)}
                      style={{ ...STYLES.button, padding: '6px 12px', fontSize: 12 }}
                    >
                      下载
                    </button>
                    <button
                      onClick={() => {
                        const parts = m.path.split('/')
                        const modelIdx = parts.findIndex(p => p === 'models')
                        const modelId = parts[modelIdx + 1]
                        if (confirm(`确定要删除模型 "${modelId}" 吗？`)) {
                          deleteModel(modelId)
                        }
                      }}
                      style={{
                        padding: '6px 12px',
                        fontSize: 12,
                        background: 'var(--color-accent-red)',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 6,
                        cursor: 'pointer',
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}