/**
 * 数据标注平台
 * 拖放上传图片/视频，绘制标注框，导出 YOLO 格式
 */

import { useState, useRef, useEffect, useCallback } from 'react'
import JSZip from 'jszip'

// 默认类别（数据库未连接时使用）
const DEFAULT_LABELS = [
  { id: 'object', color: '#00f5ff', name: '目标' },
]

const STORAGE_KEY = 'annotations'
const TRAINING_API = '/api'

// 随机生成类别ID
function generateCategoryId() {
  return 'cat_' + Math.random().toString(36).slice(2, 8)
}

function uuid() {
  return Math.random().toString(36).slice(2, 10)
}

function toYolo(ann, imgW, imgH, labels) {
  const cx = ((ann.x + ann.w / 2) / imgW).toFixed(6)
  const cy = ((ann.y + ann.h / 2) / imgH).toFixed(6)
  const w = (ann.w / imgW).toFixed(6)
  const h = (ann.h / imgH).toFixed(6)
  const classIdx = labels.findIndex((l) => l.id === ann.label)
  return `${classIdx} ${cx} ${cy} ${w} ${h}`
}

// 将文件转换为 base64
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

// 保存到 localStorage（图片转为 base64）
async function saveToStorage(files, originalFiles) {
  try {
    // 创建文件名到原始文件的映射
    const fileMap = new Map()
    for (const f of originalFiles || []) {
      fileMap.set(f.name, f)
    }

    const data = await Promise.all(files.map(async (f) => {
      // 尝试从 originalFiles 获取图片数据
      let imageData = f.imageData
      if (!imageData && fileMap.has(f.name)) {
        const origFile = fileMap.get(f.name)
        imageData = await fileToBase64(origFile)
      }
      return {
        ...f,
        imageData,  // base64 格式的图片数据
        url: undefined,  // 不需要存 blob URL
      }
    }))
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data))
  } catch (e) {
    console.error('保存失败:', e)
  }
}

// 从 localStorage 加载
function loadFromStorage() {
  try {
    const data = localStorage.getItem(STORAGE_KEY)
    if (!data) return []
    const parsed = JSON.parse(data)
    // 将 base64 转换为 blob URL
    return parsed.map(f => ({
      ...f,
      url: f.imageData ? f.imageData : f.url,
    }))
  } catch (e) {
    console.error('加载失败:', e)
    return []
  }
}

function exportYolo(files, labels) {
  const zip = new JSZip()
  const hasAnnotation = files.filter(f => f.annotations.length > 0)

  hasAnnotation.forEach((f) => {
    const lines = f.annotations.map((a) =>
      toYolo(a, f.naturalW || 640, f.naturalH || 480, labels)
    ).join('\n')
    const labelName = f.name.replace(/\.[^.]+$/, '.txt')
    zip.file(labelName, lines)
  })

  if (hasAnnotation.length > 0) {
    zip.generateAsync({ type: 'blob' }).then((content) => {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(content)
      a.download = `tea_annotations_${Date.now()}.zip`
      a.click()
    })
  }
}

// 上传到训练后端
async function uploadToTraining(files, originalFiles, labels) {
  if (files.length === 0) return { success: false, message: '没有数据' }

  const hasAnnotations = files.filter(f => f.annotations.length > 0)
  if (hasAnnotations.length === 0) return { success: false, message: '没有标注数据' }

  // 创建文件名到原始文件的映射
  const fileMap = new Map()
  for (const f of originalFiles || []) {
    fileMap.set(f.name, f)
  }

  const formData = new FormData()
  const imageFiles = []
  const labelFiles = []

  for (const f of hasAnnotations) {
    let imgFile = fileMap.get(f.name)

    // 如果没有 originalFile，尝试从 base64 或 blob URL 加载
    if (!imgFile) {
      try {
        const resp = await fetch(f.url)
        const blob = await resp.blob()
        imgFile = new File([blob], f.name, { type: blob.type || 'image/jpeg' })
      } catch (e) {
        // 如果 fetch 失败，可能是 base64 格式
        if (f.imageData) {
          // base64 转 blob
          const base64Response = await fetch(f.imageData)
          const blob = await base64Response.blob()
          imgFile = new File([blob], f.name, { type: blob.type || 'image/jpeg' })
        } else {
          return { success: false, message: `加载图片失败: ${f.name}` }
        }
      }
    }
    imageFiles.push(imgFile)

    // 生成 YOLO 标注
    const lines = f.annotations.map(a => toYolo(a, f.naturalW || 640, f.naturalH || 480, labels))
    const labelBlob = new Blob([lines.join('\n')], { type: 'text/plain' })
    const labelName = f.name.replace(/\.[^.]+$/, '.txt')
    labelFiles.push(new File([labelBlob], labelName, { type: 'text/plain' }))
  }

  imageFiles.forEach(f => formData.append('images', f))
  labelFiles.forEach(f => formData.append('labels', f))
  formData.append('name', `tea_dataset_${Date.now()}`)

  try {
    const response = await fetch(`${TRAINING_API}/datasets/upload`, {
      method: 'POST',
      body: formData,
    })
    if (response.ok) {
      const result = await response.json()
      return { success: true, dataset: result }
    } else {
      return { success: false, message: `上传失败: ${response.status}` }
    }
  } catch (e) {
    return { success: false, message: `连接失败: ${e.message}` }
  }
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
  statCard: {
    background: 'linear-gradient(135deg, var(--color-bg-card) 0%, var(--color-bg-secondary) 100%)',
    border: '1px solid var(--color-border)',
    borderRadius: 12,
    padding: '16px 20px',
    position: 'relative',
    overflow: 'hidden',
  },
  statCardGlow: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: 3,
    height: '100%',
    background: 'var(--color-accent-cyan)',
    boxShadow: 'var(--glow-cyan)',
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
    transition: 'all 0.2s',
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
    transition: 'all 0.2s',
    boxShadow: 'var(--glow-cyan)',
  },
  labelButton: {
    display: 'flex', alignItems: 'center', gap: 10,
    padding: '10px 14px', borderRadius: 8, cursor: 'pointer', border: 'none',
    background: 'transparent',
    color: 'var(--color-text-secondary)',
    fontSize: 13, textAlign: 'left',
    transition: 'all 0.2s',
    width: '100%',
  },
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function LabelPicker({ labels, active, onChange }) {
  return (
    <div>
      <p style={{ margin: '0 0 12px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
        标注类别
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {labels.map((l) => (
          <button
            key={l.id}
            onClick={() => onChange(l.id)}
            style={{
              ...styles.labelButton,
              background: active === l.id ? `${l.color}15` : 'transparent',
              borderLeft: active === l.id ? `3px solid ${l.color}` : '3px solid transparent',
              color: active === l.id ? l.color : 'var(--color-text-secondary)',
            }}
          >
            <span style={{ width: 10, height: 10, borderRadius: 3, background: l.color, boxShadow: active === l.id ? `0 0 10px ${l.color}` : 'none' }} />
            {l.name}
          </button>
        ))}
      </div>
    </div>
  )
}

function FileList({ files, selected, onSelect, onDelete, onClear }) {
  if (files.length === 0) return (
    <p style={{ fontSize: 13, color: 'var(--color-text-muted)', textAlign: 'center', marginTop: 20 }}>
      暂无文件
    </p>
  )
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {files.length > 1 && (
        <button
          onClick={onClear}
          style={{
            background: 'transparent', border: 'none', color: 'var(--color-text-muted)',
            cursor: 'pointer', fontSize: 11, padding: '4px 8px', borderRadius: 4, textAlign: 'right',
          }}
        >
          清空全部
        </button>
      )}
      {files.map((f) => (
        <div
          key={f.id}
          onClick={() => onSelect(f.id)}
          style={{
            display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px',
            borderRadius: 8, cursor: 'pointer',
            background: selected === f.id ? 'var(--color-bg-tertiary)' : 'transparent',
            border: selected === f.id ? '1px solid var(--color-accent-cyan)' : '1px solid transparent',
            transition: 'all 0.2s',
          }}
        >
          <span style={{ color: 'var(--color-accent-cyan)', fontSize: 16 }}>{f.type === 'video' ? '▶' : '○'}</span>
          <span style={{ flex: 1, fontSize: 12, color: 'var(--color-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {f.name}
          </span>
          <span style={{ fontSize: 11, color: 'var(--color-text-muted)', background: 'var(--color-bg-tertiary)', padding: '2px 8px', borderRadius: 4 }}>
            {f.annotations.length}
          </span>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(f.id); }}
            style={{
              background: 'transparent', border: 'none', color: 'var(--color-text-muted)',
              cursor: 'pointer', fontSize: 14, padding: '2px 6px', borderRadius: 4,
            }}
            title="删除"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  )
}

// ─── Canvas Annotation Editor ────────────────────────────────────────────────

function AnnotationCanvas({ file, activeLabel, labels, onUpdateAnnotations }) {
  const canvasRef = useRef(null)
  const mediaRef = useRef(null)
  const [drawing, setDrawing] = useState(null)
  const [hoveredBox, setHoveredBox] = useState(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })

  const getLabel = (id) => labels.find((l) => l.id === id) || labels[0]

  const render = useCallback(() => {
    const canvas = canvasRef.current
    const media = mediaRef.current
    if (!canvas || !media) return
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(media, 0, 0, canvas.width, canvas.height)

    file.annotations.forEach((ann, idx) => {
      const lbl = getLabel(ann.label)
      const x = ann.x * scale + offset.x
      const y = ann.y * scale + offset.y
      const w = ann.w * scale
      const h = ann.h * scale
      ctx.strokeStyle = lbl.color
      ctx.lineWidth = hoveredBox === idx ? 2.5 : 1.5
      ctx.strokeRect(x, y, w, h)
      ctx.fillStyle = lbl.color + '22'
      ctx.fillRect(x, y, w, h)
      ctx.fillStyle = lbl.color
      ctx.fillRect(x, y - 16, ctx.measureText(lbl.name).width + 8, 16)
      ctx.fillStyle = '#fff'
      ctx.font = '10px sans-serif'
      ctx.fillText(lbl.name, x + 4, y - 4)
    })

    if (drawing) {
      const lbl = getLabel(activeLabel)
      const x = Math.min(drawing.x0, drawing.x1)
      const y = Math.min(drawing.y0, drawing.y1)
      const w = Math.abs(drawing.x1 - drawing.x0)
      const h = Math.abs(drawing.y1 - drawing.y0)
      ctx.strokeStyle = lbl.color
      ctx.lineWidth = 1.5
      ctx.setLineDash([5, 3])
      ctx.strokeRect(x, y, w, h)
      ctx.setLineDash([])
      ctx.fillStyle = lbl.color + '18'
      ctx.fillRect(x, y, w, h)
    }
  }, [file, drawing, hoveredBox, activeLabel, scale, offset, labels])

  useEffect(() => { render() }, [render])

  const canvasXY = (e) => {
    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    // 获取 CSS 显示尺寸与 Canvas 内部尺寸的比例
    const cssToCanvasX = canvas.width / rect.width
    const cssToCanvasY = canvas.height / rect.height
    return {
      x: (e.clientX - rect.left) * cssToCanvasX,
      y: (e.clientY - rect.top) * cssToCanvasY,
    }
  }

  const onMouseDown = (e) => {
    const { x, y } = canvasXY(e)
    setDrawing({ x0: x, y0: y, x1: x, y1: y })
  }

  const onMouseMove = (e) => {
    const { x, y } = canvasXY(e)
    if (drawing) {
      setDrawing((d) => ({ ...d, x1: x, y1: y }))
    }
    const hovered = file.annotations.findIndex((ann) => {
      return x >= ann.x && x <= ann.x + ann.w && y >= ann.y && y <= ann.y + ann.h
    })
    setHoveredBox(hovered >= 0 ? hovered : null)
  }

  const onMouseUp = (e) => {
    if (!drawing) return
    const { x, y } = canvasXY(e)
    const w = Math.abs(x - drawing.x0)
    const h = Math.abs(y - drawing.y0)
    if (w > 8 && h > 8) {
      const newAnn = {
        id: uuid(),
        label: activeLabel,
        x: (Math.min(drawing.x0, x) - offset.x) / scale,
        y: (Math.min(drawing.y0, y) - offset.y) / scale,
        w: w / scale,
        h: h / scale,
      }
      onUpdateAnnotations([...file.annotations, newAnn])
    }
    setDrawing(null)
  }

  const deleteHovered = () => {
    if (hoveredBox === null) return
    onUpdateAnnotations(file.annotations.filter((_, i) => i !== hoveredBox))
    setHoveredBox(null)
  }

  const onMediaLoad = (e) => {
    const media = e.target
    const canvas = canvasRef.current
    if (!canvas) return
    const mW = media.videoWidth || media.naturalWidth
    const mH = media.videoHeight || media.naturalHeight
    const parentW = canvas.parentElement?.clientWidth || 800
    const maxW = parentW - 4
    const maxH = 600  // 增加最大高度到600
    const s = Math.min(maxW / mW, maxH / mH, 1)
    canvas.width = Math.round(mW * s)
    canvas.height = Math.round(mH * s)
    setScale(s)
    setOffset({ x: 0, y: 0 })
    file.naturalW = mW
    file.naturalH = mH
    render()
  }

  return (
    <div>
      {file.type === 'video' ? (
        <video ref={mediaRef} src={file.url} onLoadedMetadata={onMediaLoad} style={{ display: 'none' }} muted />
      ) : (
        <img ref={mediaRef} src={file.url} onLoad={onMediaLoad} alt={file.name} style={{ display: 'none' }} />
      )}

      <canvas
        ref={canvasRef}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        style={{
          cursor: 'crosshair',
          border: '1px solid var(--color-border)',
          borderRadius: 12,
          display: 'block',
          width: '100%',
          maxHeight: '70vh',
          objectFit: 'contain',
          background: '#000',
        }}
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}>
        <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
          {file.annotations.length} 个标注框
        </span>
        {hoveredBox !== null && (
          <button
            onClick={deleteHovered}
            style={{
              padding: '6px 14px',
              borderRadius: 6,
              border: '1px solid var(--color-accent-red)',
              background: 'rgba(239, 68, 68, 0.1)',
              color: 'var(--color-accent-red)',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            删除标注
          </button>
        )}
      </div>
    </div>
  )
}

// ─── Upload Zone ─────────────────────────────────────────────────────────────

function UploadZone({ onFiles }) {
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef(null)

  const handleFiles = async (fileList) => {
    const arr = Array.from(fileList)
    const processed = await Promise.all(arr.map(async (f) => ({
      id: uuid(),
      name: f.name,
      url: URL.createObjectURL(f),
      imageData: await fileToBase64(f),  // 保存 base64 供持久化
      type: f.type.startsWith('video') ? 'video' : 'image',
      annotations: [],
    })))
    onFiles(processed)
  }

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
      onClick={() => inputRef.current.click()}
      style={{
        border: `2px dashed ${dragging ? 'var(--color-accent-cyan)' : 'var(--color-border)'}`,
        borderRadius: 12,
        padding: '28px 20px',
        textAlign: 'center',
        cursor: 'pointer',
        background: dragging ? 'rgba(0, 245, 255, 0.05)' : 'transparent',
        transition: 'all 0.2s',
      }}
    >
      <input ref={inputRef} type="file" multiple accept="image/*,video/*" style={{ display: 'none' }} onChange={(e) => handleFiles(e.target.files)} />
      <div style={{ fontSize: 24, marginBottom: 8 }}>⬡</div>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)' }}>
        拖放文件或点击上传
      </p>
      <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
        支持图片和视频格式
      </p>
    </div>
  )
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function AnnotationPlatform() {
  const [files, setFiles] = useState([])
  const [originalFiles, setOriginalFiles] = useState([])
  const [selected, setSelected] = useState(null)
  const [labels, setLabels] = useState(DEFAULT_LABELS)
  const [activeLabel, setActiveLabel] = useState(DEFAULT_LABELS[0].id)
  const [uploading, setUploading] = useState(false)
  const [uploadStatus, setUploadStatus] = useState(null)

  // 加载类别列表
  useEffect(() => {
    async function loadCategories() {
      try {
        const res = await fetch(`${TRAINING_API}/categories`)
        if (res.ok) {
          const data = await res.json()
          if (data.length > 0) {
            setLabels(data)
            setActiveLabel(data[0].id)
          }
        }
      } catch (e) {
        console.warn('加载类别失败，使用默认:', e)
      }
    }
    loadCategories()
  }, [])

  // 初始化时加载保存的数据
  useEffect(() => {
    const saved = loadFromStorage()
    if (saved.length > 0) {
      setFiles(saved)
      if (saved[0]) setSelected(saved[0].id)
    }
  }, [])

  // 数据变化时自动保存
  useEffect(() => {
    if (files.length > 0) {
      saveToStorage(files)
    }
  }, [files])

  const addFiles = (newFiles) => {
    setOriginalFiles((prev) => [...prev, ...newFiles])
    setFiles((prev) => {
      const updated = [...prev, ...newFiles]
      if (!selected && updated.length > 0) setSelected(updated[0].id)
      return updated
    })
  }

  const deleteFile = (id) => {
    setFiles((prev) => prev.filter((f) => f.id !== id))
    setSelected((s) => (s === id ? null : s))
  }

  const clearAll = () => {
    setFiles([])
    setOriginalFiles([])
    setSelected(null)
    localStorage.removeItem(STORAGE_KEY)
  }

  const updateAnnotations = (fileId, annotations) => {
    setFiles((prev) => prev.map((f) => (f.id === fileId ? { ...f, annotations } : f)))
  }

  const selectedFile = files.find((f) => f.id === selected)

  const stats = {
    total: files.reduce((sum, f) => sum + f.annotations.length, 0),
    byLabel: labels.map((l) => ({
      ...l,
      count: files.reduce((sum, f) => sum + f.annotations.filter((a) => a.label === l.id).length, 0),
    })),
  }

  return (
    <div style={{ padding: '0' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>数据标注平台</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--color-text-muted)' }}>
            上传图片/视频并标注目标框
          </p>
        </div>
        <button
          onClick={() => exportYolo(files, labels)}
          disabled={stats.total === 0}
          style={{
            ...styles.buttonPrimary,
            opacity: stats.total > 0 ? 1 : 0.4,
            cursor: stats.total > 0 ? 'pointer' : 'default',
          }}
        >
          导出 YOLO
        </button>
        <button
          onClick={async () => {
            setUploading(true)
            setUploadStatus(null)
            const result = await uploadToTraining(files, originalFiles, labels)
            setUploading(false)
            setUploadStatus(result)
          }}
          disabled={uploading || stats.total === 0}
          style={{
            ...styles.buttonPrimary,
            opacity: uploading || stats.total === 0 ? 0.4 : 1,
            cursor: uploading || stats.total === 0 ? 'default' : 'pointer',
            marginLeft: 12,
          }}
        >
          {uploading ? '上传中...' : '上传训练'}
        </button>
      </div>
      {uploadStatus && (
        <div style={{
          marginTop: 12,
          padding: '8px 12px',
          borderRadius: 8,
          background: uploadStatus.success ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
          border: `1px solid ${uploadStatus.success ? '#10b981' : '#ef4444'}`,
          color: uploadStatus.success ? '#10b981' : '#ef4444',
          fontSize: 13,
        }}>
          {uploadStatus.success
            ? `✓ 上传成功! 数据集: ${uploadStatus.dataset?.id}`
            : `✗ ${uploadStatus.message}`}
        </div>
      )}

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 24 }}>
        <div style={styles.statCard}>
          <div style={styles.statCardGlow} />
          <p style={{ margin: 0, fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>文件数量</p>
          <p style={{ margin: '4px 0 0', fontSize: 28, fontWeight: 600, color: 'var(--color-accent-cyan)' }}>{files.length}</p>
        </div>
        <div style={styles.statCard}>
          <div style={{ ...styles.statCardGlow, background: 'var(--color-accent-blue)' }} />
          <p style={{ margin: 0, fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>标注总数</p>
          <p style={{ margin: '4px 0 0', fontSize: 28, fontWeight: 600, color: 'var(--color-accent-blue)' }}>{stats.total}</p>
        </div>
        {stats.byLabel.filter((l) => l.count > 0).slice(0, 2).map((l) => (
          <div key={l.id} style={styles.statCard}>
            <div style={{ ...styles.statCardGlow, background: l.color }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: l.color }} />
              <p style={{ margin: 0, fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>{l.name}</p>
            </div>
            <p style={{ margin: 0, fontSize: 28, fontWeight: 600, color: l.color }}>{l.count}</p>
          </div>
        ))}
      </div>

      {/* Workspace */}
      <div style={{ display: 'grid', gridTemplateColumns: '240px 1fr 200px', gap: 20 }}>
        {/* Left */}
        <div style={styles.card}>
          <p style={{ margin: '0 0 12px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
            文件列表
          </p>
          <UploadZone onFiles={addFiles} />
          <div style={{ marginTop: 12 }}>
            <FileList files={files} selected={selected} onSelect={setSelected} onDelete={deleteFile} onClear={clearAll} />
          </div>
        </div>

        {/* Center */}
        <div style={styles.card}>
          {selectedFile ? (
            <AnnotationCanvas
              file={selectedFile}
              activeLabel={activeLabel}
              labels={labels}
              onUpdateAnnotations={(anns) => updateAnnotations(selected, anns)}
            />
          ) : (
            <div style={{ minHeight: 400, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 48, marginBottom: 16, opacity: 0.3 }}>◐</div>
                <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>请选择文件开始标注</p>
              </div>
            </div>
          )}
        </div>

        {/* Right */}
        <div style={styles.card}>
          <LabelPicker labels={labels} active={activeLabel} onChange={setActiveLabel} />
          {selectedFile && selectedFile.annotations.length > 0 && (
            <div style={{ marginTop: 20, borderTop: '1px solid var(--color-border)', paddingTop: 16 }}>
              <p style={{ margin: '0 0 10px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
                标注列表
              </p>
              {selectedFile.annotations.map((ann, idx) => {
                const lbl = labels.find((l) => l.id === ann.label) || labels[0]
                return (
                  <div key={ann.id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, padding: '6px 10px', background: 'var(--color-bg-tertiary)', borderRadius: 6 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: lbl.color }} />
                    <span style={{ fontSize: 12, flex: 1, color: 'var(--color-text-secondary)' }}>{lbl.name}</span>
                    <button
                      onClick={() => updateAnnotations(selected, selectedFile.annotations.filter((_, i) => i !== idx))}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)', fontSize: 14 }}
                    >
                      ×
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          <div style={{ marginTop: 20, borderTop: '1px solid var(--color-border)', paddingTop: 16 }}>
            <p style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
              操作说明
            </p>
            <p style={{ fontSize: 11, color: 'var(--color-text-muted)', lineHeight: 1.8, margin: 0 }}>
              绘制框：点击拖动<br />
              删除框：悬停点击删除<br />
              导出：YOLO 格式
            </p>
          </div>
          {/* 类别管理 */}
          <div style={{ marginTop: 20, borderTop: '1px solid var(--color-border)', paddingTop: 16 }}>
            <p style={{ margin: '0 0 8px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
              类别管理
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                onClick={() => {
                  const id = 'cat_' + Math.random().toString(36).slice(2, 8)
                  const name = prompt('请输入类别名称:')
                  if (!name) return
                  const color = '#' + Math.floor(Math.random() * 16777215).toString(16).padStart(6, '0')
                  fetch(`${TRAINING_API}/categories`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id, name, color, sort_order: labels.length }),
                  }).then(res => {
                    if (res.ok) {
                      setLabels(prev => [...prev, { id, name, color }])
                    }
                  })
                }}
                style={{
                  background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)',
                  color: 'var(--color-text-secondary)', padding: '4px 10px', borderRadius: 6, fontSize: 11, cursor: 'pointer',
                }}
              >
                + 添加
              </button>
              <button
                onClick={() => {
                  if (labels.length <= 1) { alert('至少保留一个类别'); return }
                  const id = activeLabel
                  if (!confirm(`确定删除类别 "${labels.find(l => l.id === id)?.name}" 吗？`)) return
                  fetch(`${TRAINING_API}/categories/${id}`, { method: 'DELETE' }).then(res => {
                    if (res.ok) {
                      setLabels(prev => prev.filter(l => l.id !== id))
                      if (activeLabel === id) setActiveLabel(labels[0].id)
                    }
                  })
                }}
                style={{
                  background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)',
                  color: 'var(--color-text-secondary)', padding: '4px 10px', borderRadius: 6, fontSize: 11, cursor: 'pointer',
                }}
              >
                删除当前
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}