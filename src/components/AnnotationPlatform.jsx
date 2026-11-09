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

// 解析 YOLO 格式行为标注对象 (用于导入已有数据集)
function fromYolo(yoloLine, imgW, imgH, labels) {
  const parts = yoloLine.trim().split(/\s+/)
  if (parts.length < 5) return null
  const [classIdxStr, xc, yc, w, h] = parts
  const classIdx = Number.parseInt(classIdxStr, 10)
  const labelIdx = classIdx < labels.length
    ? classIdx
    : classIdx >= 80
      ? classIdx - 80
      : -1
  if (!Number.isInteger(classIdx) || labelIdx < 0 || labelIdx >= labels.length) return null

  const [centerX, centerY, width, height] = [xc, yc, w, h].map(Number)
  if (![centerX, centerY, width, height].every(Number.isFinite)) return null

  return {
    id: uuid(),
    label: labels[labelIdx].id,
    x: (centerX - width / 2) * imgW,
    y: (centerY - height / 2) * imgH,
    w: width * imgW,
    h: height * imgH,
  }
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

// 保存到服务器
async function saveToStorage(files, labels) {
  try {
    const response = await fetch(`${TRAINING_API}/annotations/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ files, labels }),
    })
    if (!response.ok) {
      const err = await response.json()
      throw new Error(err.detail || '保存失败')
    }
    return await response.json()
  } catch (e) {
    console.error('保存失败:', e)
    throw e
  }
}

// 上传图片到服务器
async function uploadImageToServer(file) {
  const formData = new FormData()
  formData.append('file', file)
  const response = await fetch(`${TRAINING_API}/annotations/images/upload`, {
    method: 'POST',
    body: formData,
  })
  if (!response.ok) {
    throw new Error('图片上传失败')
  }
  return await response.json()
}

// 从服务器加载
async function loadFromStorage() {
  try {
    const response = await fetch(`${TRAINING_API}/annotations/load`)
    if (!response.ok) {
      if (response.status === 404) return { files: [], labels: [] }
      throw new Error('加载失败')
    }
    const data = await response.json()
    // 转换格式：将 imageUrl 设置为 url
    const files = (data.files || []).map(f => ({
      ...f,
      url: f.imageUrl || f.url,
    }))
    return { files, labels: data.labels || [] }
  } catch (e) {
    console.error('加载失败:', e)
    return { files: [], labels: [] }
  }
}

// 清空服务器数据
async function clearServerStorage() {
  try {
    await fetch(`${TRAINING_API}/annotations/clear`, { method: 'DELETE' })
  } catch (e) {
    console.error('清空失败:', e)
  }
}

// 从标注文件对象解析出图片 File（优先原始文件，其次 base64 / blob URL / 服务器 URL）
async function resolveImageFile(f) {
  const orig = f._originalFile
  // 注意：经过 JSON 序列化/反序列化后 _originalFile 会变成 {}（空对象），需用 instanceof 判断
  if (orig instanceof File || orig instanceof Blob) return orig
  if (f.imageData && typeof f.imageData === 'string' && f.imageData.startsWith('data:')) {
    return base64ToFile(f.imageData, f.name)
  }
  if (f.url) {
    const resp = await fetch(f.url)
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const blob = await resp.blob()
    if (blob.size === 0) throw new Error('Empty image')
    const contentType = resp.headers.get('Content-Type') || blob.type || 'image/jpeg'
    return new File([blob], f.name, { type: contentType })
  }
  throw new Error('无图片数据')
}

// 导出 YOLO 标准格式：images/train/* + labels/train/*.txt
async function exportYolo(files, labels) {
  const zip = new JSZip()
  const hasAnnotation = files.filter(f => f.annotations.length > 0)

  if (hasAnnotation.length === 0) return

  const imagesFolder = zip.folder('images/train')
  const labelsFolder = zip.folder('labels/train')
  let failedImages = 0

  for (const f of hasAnnotation) {
    // 标注文本（labels/train/<name>.txt）
    const lines = f.annotations.map((a) =>
      toYolo(a, f.naturalW || 640, f.naturalH || 480, labels)
    ).join('\n')
    const labelName = f.name.replace(/\.[^.]+$/, '.txt')
    labelsFolder.file(labelName, lines)

    // 图片（images/train/<name>）
    try {
      const imgFile = await resolveImageFile(f)
      imagesFolder.file(f.name, imgFile)
    } catch (e) {
      failedImages++
      console.warn(`导出图片失败: ${f.name} - ${e.message}`)
    }
  }

  if (failedImages > 0) {
    console.warn(`共 ${failedImages} 张图片导出失败，已跳过（标注文本仍导出）`)
  }

  try {
    const content = await zip.generateAsync({ type: 'blob' })
    const blobUrl = URL.createObjectURL(content)
    const a = document.createElement('a')
    a.href = blobUrl
    a.download = `tea_annotations_${Date.now()}.zip`
    a.click()
    URL.revokeObjectURL(blobUrl)
  } catch (e) {
    console.error('导出失败:', e)
  }
}

function base64ToFile(dataUrl, filename) {
  const arr = dataUrl.split(',')
  const mime = arr[0].match(/:(.*?);/)[1]
  const bstr = atob(arr[1])
  let n = bstr.length
  const u8arr = new Uint8Array(n)
  while (n--) u8arr[n] = bstr.charCodeAt(n)
  return new File([u8arr], filename, { type: mime })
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
  const errors = []

  for (const f of hasAnnotations) {
    let imgFile = fileMap.get(f.name)

    // 如果没有 originalFile，尝试从 base64 或 blob URL 加载
    if (!imgFile) {
      try {
        // 优先使用 base64 数据
        if (f.imageData && typeof f.imageData === 'string' && f.imageData.startsWith('data:')) {
          imgFile = base64ToFile(f.imageData, f.name)
        } else if (f.url && f.url.startsWith('blob:')) {
          // blob URL 需要特殊处理
          const resp = await fetch(f.url)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const blob = await resp.blob()
          if (blob.size === 0) throw new Error('Empty blob')
          imgFile = new File([blob], f.name, { type: blob.type || 'image/jpeg' })
        } else if (f.url) {
          // 服务器 URL（http:// 或 /api/ 开头）：从服务器下载
          const imgResp = await fetch(f.url)
          if (!imgResp.ok) throw new Error(`HTTP ${imgResp.status}`)
          const imgBlob = await imgResp.blob()
          if (imgBlob.size === 0) throw new Error('Empty image')
          // 从 Content-Type 推断文件类型
          const contentType = imgResp.headers.get('Content-Type') || 'image/jpeg'
          imgFile = new File([imgBlob], f.name, { type: contentType })
        } else {
          throw new Error('No image data available')
        }
      } catch (e) {
        errors.push(`${f.name}: ${e.message}`)
        continue
      }
    }
    if (imgFile) {
      imageFiles.push(imgFile)
    }

    // 生成 YOLO 标注
    const lines = f.annotations.map(a => toYolo(a, f.naturalW || 640, f.naturalH || 480, labels))
    const labelBlob = new Blob([lines.join('\n')], { type: 'text/plain' })
    const labelName = f.name.replace(/\.[^.]+$/, '.txt')
    labelFiles.push(new File([labelBlob], labelName, { type: 'text/plain' }))
  }

  if (errors.length > 0) {
    console.error('部分图片加载失败:', errors)
  }

  if (imageFiles.length === 0) {
    return { success: false, message: `没有可上传的图片: ${errors.slice(0, 3).join('; ')}` }
  }

  imageFiles.forEach(f => formData.append('images', f))
  labelFiles.forEach(f => formData.append('labels', f))
  formData.append('name', `tea_dataset_${Date.now()}`)

  // 分批上传，每批最多 500 个文件
  const BATCH_SIZE = 500
  let currentDatasetId = null

  for (let i = 0; i < imageFiles.length; i += BATCH_SIZE) {
    const batchFormData = new FormData()
    const imageBatch = imageFiles.slice(i, i + BATCH_SIZE)
    const labelBatch = labelFiles.slice(i, i + BATCH_SIZE)
    imageBatch.forEach(f => batchFormData.append('images', f))
    labelBatch.forEach(f => batchFormData.append('labels', f))
    batchFormData.append('name', `tea_dataset_${Date.now()}`)
    if (currentDatasetId) {
      batchFormData.append('dataset_id', currentDatasetId)
    }

    const batchNum = Math.floor(i / BATCH_SIZE) + 1
    const totalBatches = Math.ceil(imageFiles.length / BATCH_SIZE)

    const response = await fetch(`${TRAINING_API}/datasets/upload`, {
      method: 'POST',
      body: batchFormData,
    })
    if (!response.ok) {
      const errorText = await response.text()
      return { success: false, message: `上传失败: ${response.status} - ${errorText}` }
    }
    const result = await response.json()
    currentDatasetId = result.id
  }

  return { success: true, dataset: { id: currentDatasetId } }
}

// 保存修改（另存为新数据集）
async function saveDataset() {
  if (files.length === 0) return { success: false, message: '没有数据' }

  const hasAnnotations = files.filter(f => f.annotations.length > 0)
  if (hasAnnotations.length === 0) return { success: false, message: '没有标注数据' }

  setUploading(true)
  setUploadStatus('正在保存...')

  try {
    const formData = new FormData()
    const imageFiles = []
    const labelFiles = []

    for (const f of hasAnnotations) {
      // 获取图片数据
      let imgFile = null
      if (f.url && f.url.startsWith('blob:')) {
        const resp = await fetch(f.url)
        const blob = await resp.blob()
        imgFile = new File([blob], f.name, { type: blob.type || 'image/jpeg' })
      } else if (f.imageData && f.imageData.startsWith('data:')) {
        imgFile = base64ToFile(f.imageData, f.name)
      }

      if (!imgFile) continue
      imageFiles.push(imgFile)

      // 生成标注
      const lines = f.annotations.map(a => toYolo(a, f.naturalW || 640, f.naturalH || 480, labels))
      const labelBlob = new Blob([lines.join('\n')], { type: 'text/plain' })
      const labelName = f.name.replace(/\.[^.]+$/, '.txt')
      labelFiles.push(new File([labelBlob], labelName, { type: 'text/plain' }))
    }

    imageFiles.forEach(f => formData.append('images', f))
    labelFiles.forEach(f => formData.append('labels', f))
    formData.append('name', `${currentDatasetName || 'dataset'}_updated_${Date.now()}`)

    const response = await fetch(`${TRAINING_API}/datasets/upload`, {
      method: 'POST',
      body: formData,
    })

    if (response.ok) {
      const result = await response.json()
      setUploadStatus('保存成功')
      setCurrentDatasetId(result.id)
      setCurrentDatasetName(result.name)
      setTimeout(() => setUploadStatus(null), 3000)
      return { success: true, dataset: result }
    } else {
      setUploadStatus(null)
      return { success: false, message: `保存失败: ${response.status}` }
    }
  } catch (e) {
    setUploadStatus(null)
    return { success: false, message: `保存失败: ${e.message}` }
  } finally {
    setUploading(false)
  }
}

const styles = {
  pageWrapper: {
    padding: '24px 28px',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
    overflow: 'hidden',
    background: 'linear-gradient(180deg, rgba(0,245,255,0.02) 0%, rgba(59,130,246,0.02) 100%)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 20,
    flexShrink: 0,
    padding: '16px 20px',
    background: 'linear-gradient(135deg, rgba(20,24,40,0.9) 0%, rgba(30,35,55,0.9) 100%)',
    border: '1px solid var(--color-border)',
    borderRadius: 14,
    boxShadow: '0 4px 24px rgba(0,0,0,0.3)',
  },
  card: {
    background: 'linear-gradient(135deg, rgba(20,24,40,0.95) 0%, rgba(25,28,45,0.95) 100%)',
    border: '1px solid var(--color-border)',
    borderRadius: 16,
    padding: 20,
    overflow: 'hidden',
    backdropFilter: 'blur(10px)',
  },
  cardHeader: {
    background: 'linear-gradient(135deg, rgba(0, 245, 255, 0.08) 0%, rgba(59, 130, 246, 0.08) 100%)',
    borderBottom: '1px solid var(--color-border)',
    margin: '-20px -20px 20px -20px',
    padding: '16px 20px',
    borderRadius: '16px 16px 0 0',
  },
  statCard: {
    background: 'linear-gradient(135deg, rgba(20,24,40,0.9) 0%, rgba(25,28,45,0.9) 100%)',
    border: '1px solid var(--color-border)',
    borderRadius: 14,
    padding: '16px 20px',
    position: 'relative',
    overflow: 'hidden',
    transition: 'all 0.3s ease',
    cursor: 'default',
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
    transition: 'all 0.25s ease',
    boxShadow: '0 4px 15px rgba(0,245,255,0.3)',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  buttonSecondary: {
    padding: '10px 20px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'rgba(255,255,255,0.05)',
    color: 'var(--color-text-primary)',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.25s ease',
    backdropFilter: 'blur(10px)',
  },
  importButton: {
    padding: '10px 20px',
    borderRadius: 8,
    border: 'none',
    background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
    color: '#fff',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.25s ease',
    boxShadow: '0 4px 15px rgba(102, 126, 234, 0.35)',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  dangerButton: {
    padding: '10px 20px',
    borderRadius: 8,
    border: 'none',
    background: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)',
    color: '#fff',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.25s ease',
    boxShadow: '0 4px 15px rgba(239,68,68,0.3)',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  successButton: {
    padding: '10px 20px',
    borderRadius: 8,
    border: 'none',
    background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
    color: '#fff',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.25s ease',
    boxShadow: '0 4px 15px rgba(16,185,129,0.3)',
    display: 'flex',
    alignItems: 'center',
    gap: 8,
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
  miniButton: {
    padding: '5px 12px',
    borderRadius: 6,
    border: '1px solid var(--color-border)',
    background: 'rgba(255,255,255,0.05)',
    color: 'var(--color-text-secondary)',
    fontSize: 12,
    cursor: 'pointer',
    transition: 'all 0.2s',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  },
  iconBtn: {
    background: 'transparent',
    border: 'none',
    color: 'var(--color-text-muted)',
    cursor: 'pointer',
    fontSize: 14,
    padding: '4px 8px',
    borderRadius: 6,
    transition: 'all 0.2s',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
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
            onMouseEnter={e => {
              if (active !== l.id) {
                e.currentTarget.style.background = 'rgba(255,255,255,0.04)'
                e.currentTarget.style.color = 'var(--color-text-primary)'
              }
            }}
            onMouseLeave={e => {
              if (active !== l.id) {
                e.currentTarget.style.background = 'transparent'
                e.currentTarget.style.color = 'var(--color-text-secondary)'
              }
            }}
          >
            <span style={{ width: 10, height: 10, borderRadius: 3, background: l.color, boxShadow: active === l.id ? `0 0 10px ${l.color}` : 'none', transition: 'all 0.2s' }} />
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
            background: 'transparent', border: 'none', color: '#ef4444',
            cursor: 'pointer', fontSize: 11, padding: '4px 8px', borderRadius: 4, alignSelf: 'flex-end',
            transition: 'all 0.2s',
          }}
          onMouseEnter={e => { e.currentTarget.style.color = '#f87171'; e.currentTarget.style.background = 'rgba(239,68,68,0.1)' }}
          onMouseLeave={e => { e.currentTarget.style.color = '#ef4444'; e.currentTarget.style.background = 'transparent' }}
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
            background: selected === f.id ? 'rgba(0,245,255,0.08)' : 'transparent',
            border: selected === f.id ? '1px solid rgba(0,245,255,0.3)' : '1px solid transparent',
            transition: 'all 0.2s',
          }}
          onMouseEnter={e => {
            if (selected !== f.id) {
              e.currentTarget.style.background = 'rgba(255,255,255,0.03)'
              e.currentTarget.style.borderColor = 'rgba(255,255,255,0.08)'
            }
          }}
          onMouseLeave={e => {
            if (selected !== f.id) {
              e.currentTarget.style.background = 'transparent'
              e.currentTarget.style.borderColor = 'transparent'
            }
          }}
        >
          <span style={{ color: selected === f.id ? 'var(--color-accent-cyan)' : 'var(--color-text-muted)', fontSize: 16 }}>{f.type === 'video' ? '▶' : '○'}</span>
          <span style={{ flex: 1, fontSize: 12, color: 'var(--color-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {f.name}
          </span>
          <span style={{ fontSize: 11, color: 'var(--color-text-muted)', background: 'rgba(255,255,255,0.06)', padding: '2px 8px', borderRadius: 4 }}>
            {f.annotations.length}
          </span>
          <button
            onClick={(e) => { e.stopPropagation(); onDelete(f.id); }}
            style={{
              background: 'transparent', border: 'none', color: 'var(--color-text-muted)',
              cursor: 'pointer', fontSize: 14, padding: '4px 8px', borderRadius: 4,
              transition: 'all 0.2s',
            }}
            title="删除"
            onMouseEnter={e => { e.currentTarget.style.color = '#ef4444'; e.currentTarget.style.background = 'rgba(239,68,68,0.15)' }}
            onMouseLeave={e => { e.currentTarget.style.color = 'var(--color-text-muted)'; e.currentTarget.style.background = 'transparent' }}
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
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })

  const getLabel = (id) => labels.find((l) => l.id === id) || labels[0]

  const render = useCallback(() => {
    const canvas = canvasRef.current
    const media = mediaRef.current
    if (!canvas || !media) return
    // 确保媒体已完全加载，避免 drawImage 在 broken 状态下调用
    if (file.type === 'video') {
      if (media.readyState < 3) return
    } else {
      if (!media.complete || !media.naturalWidth) return
    }
    const ctx = canvas.getContext('2d')
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(media, 0, 0, canvas.width, canvas.height)

    file.annotations.forEach((ann, idx) => {
      const lbl = getLabel(ann.label)
      // scale: 将标注坐标从原图坐标系转换到 canvas 坐标系
      const canvasW = canvas.width
      const canvasH = canvas.height
      const scaleX = canvasW / (file.naturalW || canvasW)
      const scaleY = canvasH / (file.naturalH || canvasH)
      const x = ann.x * scaleX
      const y = ann.y * scaleY
      const w = ann.w * scaleX
      const h = ann.h * scaleY
      ctx.strokeStyle = lbl.color
      ctx.lineWidth = 1.5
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
      const rawX = Math.min(drawing.x0, drawing.x1)
      const rawY = Math.min(drawing.y0, drawing.y1)
      const rawW = Math.abs(drawing.x1 - drawing.x0)
      const rawH = Math.abs(drawing.y1 - drawing.y0)
      // drawing.x0/x1/y0/y1 是 canvas 像素坐标，无需缩放
      ctx.strokeStyle = lbl.color
      ctx.lineWidth = 1.5
      ctx.setLineDash([5, 3])
      ctx.strokeRect(rawX, rawY, rawW, rawH)
      ctx.setLineDash([])
      ctx.fillStyle = lbl.color + '18'
      ctx.fillRect(rawX, rawY, rawW, rawH)
    }
  }, [file, drawing, activeLabel, scale, offset, labels])

  useEffect(() => { render() }, [render])

  // 返回 CSS 坐标（相对于 Canvas 左上角）
  const canvasXY = (e) => {
    const rect = canvasRef.current.getBoundingClientRect()
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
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
  }

  const onMouseUp = (e) => {
    if (!drawing) return
    const { x, y } = canvasXY(e)
    const canvasX = x
    const canvasY = y
    const rawW = Math.abs(canvasX - drawing.x0)
    const rawH = Math.abs(canvasY - drawing.y0)
    if (rawW > 8 && rawH > 8) {
      // 将 canvas 像素坐标转换为原图坐标（与 fromYolo 导入的标注坐标系统一）
      const canvasW = canvasRef.current.width
      const canvasH = canvasRef.current.height
      const imgW = file.naturalW || canvasW
      const imgH = file.naturalH || canvasH
      const scaleX = canvasW / imgW
      const scaleY = canvasH / imgH
      const newAnn = {
        id: uuid(),
        label: activeLabel,
        x: Math.min(drawing.x0, canvasX) / scaleX,
        y: Math.min(drawing.y0, canvasY) / scaleY,
        w: rawW / scaleX,
        h: rawH / scaleY,
      }
      onUpdateAnnotations([...file.annotations, newAnn])
    }
    setDrawing(null)
  }

  const onMediaLoad = (e) => {
    const media = e.target
    const canvas = canvasRef.current
    if (!canvas) return
    const mW = media.videoWidth || media.naturalWidth
    const mH = media.videoHeight || media.naturalHeight
    const parentW = canvas.parentElement?.clientWidth || 800
    const parentH = canvas.parentElement?.clientHeight || 600
    const maxW = parentW
    const maxH = parentH
    const s = Math.min(maxW / mW, maxH / mH)
    canvas.width = Math.round(mW * s)
    canvas.height = Math.round(mH * s)
    // 同步设置 CSS 尺寸，使 rect.width === canvas.width
    canvas.style.width = canvas.width + 'px'
    canvas.style.height = canvas.height + 'px'
    setScale(s)
    setOffset({ x: 0, y: 0 })
    file.naturalW = mW
    file.naturalH = mH
    render()
  }

  return (
    <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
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
          background: '#000',
        }}
      />
    </div>
  )
}

// ─── Upload Zone ─────────────────────────────────────────────────────────────

function UploadZone({ onFiles }) {
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef(null)

  const handleFiles = async (fileList) => {
    const arr = Array.from(fileList)
    const originalArr = Array.from(fileList)  // 保存原始文件
    const processed = await Promise.all(arr.map(async (f, i) => {
      // 上传图片到服务器获取 URL
      const localBlobUrl = URL.createObjectURL(f)
      let imageUrl = localBlobUrl
      try {
        const uploaded = await uploadImageToServer(f)
        imageUrl = uploaded.url  // 使用服务器返回的 URL
        // 上传成功后释放本地 blob URL
        URL.revokeObjectURL(localBlobUrl)
      } catch (e) {
        console.warn('图片上传失败，使用本地 URL:', e)
      }
      return {
        id: uuid(),
        name: f.name,
        url: imageUrl,
        imageUrl: imageUrl,  // 保存服务器 URL 供持久化
        type: f.type.startsWith('video') ? 'video' : 'image',
        _originalFile: originalArr[i],  // 保存原始文件引用
        annotations: [],
      }
    }))
    onFiles(processed, originalArr)
  }

  return (
    <div
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { e.preventDefault(); setDragging(false); handleFiles(e.dataTransfer.files); }}
      onClick={() => inputRef.current.click()}
      style={{
        border: `2px dashed ${dragging ? 'var(--color-accent-cyan)' : 'rgba(255,255,255,0.15)'}`,
        borderRadius: 12,
        padding: '24px 20px',
        textAlign: 'center',
        cursor: 'pointer',
        background: dragging ? 'rgba(0, 245, 255, 0.08)' : 'rgba(255,255,255,0.02)',
        transition: 'all 0.25s ease',
        boxShadow: dragging ? '0 0 20px rgba(0,245,255,0.1)' : 'none',
      }}
    >
      <input ref={inputRef} type="file" multiple accept="image/*,video/*" style={{ display: 'none' }} onChange={(e) => handleFiles(e.target.files)} />
      <div style={{ width: 40, height: 40, borderRadius: 10, background: 'linear-gradient(135deg, rgba(0,245,255,0.1) 0%, rgba(59,130,246,0.1) 100%)', border: '1px solid rgba(0,245,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 10px', boxShadow: '0 0 15px rgba(0,245,255,0.1)' }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-cyan)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
          <polyline points="17 8 12 3 7 8"/>
          <line x1="12" y1="3" x2="12" y2="15"/>
        </svg>
      </div>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--color-text-secondary)', fontWeight: 500 }}>
        拖放文件或点击上传
      </p>
      <p style={{ margin: '6px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
        支持 JPG, PNG, MP4 等格式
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
  const [currentDatasetId, setCurrentDatasetId] = useState(null)  // 当前编辑的数据集
  const [currentDatasetName, setCurrentDatasetName] = useState(null)  // 当前编辑的数据集名称
  const [importing, setImporting] = useState(false)  // 导入中状态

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

  // 导入数据集的文件选择 refs
  const importZipInputRef = useRef(null)
  const [importZipFile, setImportZipFile] = useState(null)  // 选中的压缩包
  const [showImportModal, setShowImportModal] = useState(false)  // 显示导入弹窗

  // 初始化时加载保存的数据
  useEffect(() => {
    async function initLoad() {
      try {
        const { files: savedFiles, labels: savedLabels } = await loadFromStorage()
        if (savedFiles && savedFiles.length > 0) {
          setFiles(savedFiles)
          if (savedFiles[0]) setSelected(savedFiles[0].id)
        }
        if (savedLabels && savedLabels.length > 0) {
          setLabels(savedLabels)
          setActiveLabel(savedLabels[0].id)
        }
      } catch (e) {
        console.warn('加载保存数据失败:', e)
      }
    }
    initLoad()
  }, [])

  // 数据变化时自动保存
  useEffect(() => {
    if (files.length > 0) {
      saveToStorage(files, labels).catch(e => console.warn('自动保存失败:', e))
    }
  }, [files, labels])

  const addFiles = (newFiles, originalFiles = []) => {
    setOriginalFiles((prev) => [...prev, ...originalFiles])
    setFiles((prev) => {
      const updated = [...prev, ...newFiles]
      if (!selected && updated.length > 0) setSelected(updated[0].id)
      return updated
    })
  }

  const deleteFile = (id) => {
    // 找到要删除的文件，获取其 imageUrl
    const fileToDelete = files.find((f) => f.id === id)
    if (fileToDelete?.imageUrl) {
      // 提取图片 ID（从 URL 路径 /annotations/images/{id}）
      const match = fileToDelete.imageUrl.match(/\/annotations\/images\/([^/]+)/)
      if (match) {
        const imageId = match[1]
        fetch(`${TRAINING_API}/annotations/images/${imageId}`, { method: 'DELETE' })
          .catch(e => console.warn('删除服务器图片失败:', e))
      }
    }
    setFiles((prev) => {
      const next = prev.filter((f) => f.id !== id)
      return next
    })
    setSelected((s) => (s === id ? null : s))
  }

  const clearAll = async () => {
    setFiles([])
    setOriginalFiles([])
    setSelected(null)
    await clearServerStorage()
  }

  const updateAnnotations = (fileId, annotations) => {
    setFiles((prev) => prev.map((f) => (f.id === fileId ? { ...f, annotations } : f)))
  }

  // 导入本地 YOLO 数据集（从压缩包）
  async function importLocalDataset(zipFile) {
    setImporting(true)
    setUploadStatus('正在上传图片...')
    try {
      // 先批量上传ZIP中的图片到服务器
      const formData = new FormData()
      formData.append('file', zipFile)
      const uploadRes = await fetch(`${TRAINING_API}/annotations/images/batch-upload`, {
        method: 'POST',
        body: formData,
      })
      if (!uploadRes.ok) {
        throw new Error('批量上传图片失败')
      }
      const { images: imageMap } = await uploadRes.json()
      setUploadStatus('正在解析标注数据...')

      // 解压压缩包获取标注
      const zip = new JSZip()
      const zipContents = await zip.loadAsync(zipFile)

      // 收集标注文件（过滤掉 macOS 的 ._ 文件）
      const labelFiles = []
      for (const [filename, file] of Object.entries(zipContents.files)) {
        if (file.dir) continue
        if (filename.includes('/._') || filename.startsWith('._')) continue
        const ext = filename.split('.').pop().toLowerCase()
        if (ext === 'txt') {
          labelFiles.push({ filename, file })
        }
      }

      // 创建文件名到标注内容的映射
      const labelMap = new Map()
      for (const { filename, file } of labelFiles) {
        const text = await file.async('string')
        labelMap.set(filename, text)
      }

      // 获取当前类别（用于 fromYolo）
      const currentLabels = labels

      // 收集所有图片文件名（从imageMap的key获取）
      const imageFilenames = Object.keys(imageMap)
      const importedFiles = []

      for (const filename of imageFilenames) {
        try {
          const imgInfo = imageMap[filename]
          const imgUrl = imgInfo.url

          // 查找对应的标注文件
          const baseName = filename.replace(/\.[^.]+$/, '.txt')
          const possibleLabelNames = [
            baseName,
            baseName.replace('images/train/', 'labels/train/'),
            baseName.replace('images/', 'labels/'),
            `labels/train/${baseName}`,
          ]
          let labelText = null
          for (const name of possibleLabelNames) {
            if (labelMap.has(name)) {
              labelText = labelMap.get(name)
              break
            }
          }

          // 获取图片实际尺寸
          const dimensions = await new Promise((resolve) => {
            const img = new Image()
            img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
            img.onerror = () => resolve({ w: 640, h: 480 })
            img.src = imgUrl
          })

          let annotations = []
          if (labelText) {
            // 解析 YOLO 格式
            const lines = labelText.trim().split('\n').filter(l => l.trim())
            annotations = lines.map(line => fromYolo(line, dimensions.w, dimensions.h, currentLabels)).filter(Boolean)
          }

          importedFiles.push({
            id: uuid(),
            name: filename.split('/').pop(),  // 只保留文件名
            url: imgUrl,
            imageUrl: imgUrl,
            type: 'image',
            annotations,
            naturalW: dimensions.w,
            naturalH: dimensions.h,
          })
        } catch (e) {
          console.error(`处理图片 ${filename} 失败:`, e)
        }
      }

      if (importedFiles.length === 0) {
        setImporting(false)
        setUploadStatus(null)
        return { success: false, message: '数据集为空或导入失败' }
      }

      // 设置文件列表
      setFiles(importedFiles)
      setOriginalFiles([])
      if (importedFiles[0]) setSelected(importedFiles[0].id)
      setCurrentDatasetName(zipFile.name.replace('.zip', '') || 'imported_dataset')
      setShowImportModal(false)
      setImporting(false)
      setUploadStatus(null)

      return { success: true }
    } catch (e) {
      setImporting(false)
      setUploadStatus(null)
      return { success: false, message: `导入失败: ${e.message}` }
    }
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
    <div style={styles.pageWrapper}>
      {/* Header */}
      <div style={styles.header}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <div style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            background: 'linear-gradient(135deg, rgba(0,245,255,0.15) 0%, rgba(59,130,246,0.15) 100%)',
            border: '1px solid rgba(0,245,255,0.3)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: '0 0 20px rgba(0,245,255,0.15)',
          }}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-cyan)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="18" height="18" rx="2"/>
              <path d="M9 9h6v6H9z"/>
            </svg>
          </div>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--color-text-primary)', letterSpacing: '0.5px' }}>数据标注平台</h2>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--color-text-muted)' }}>
              上传图片/视频 · 绘制目标框 · 导出 YOLO 格式
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-evenly', width: '100%' }}>
          <button
            onClick={() => {
              setImportZipFile(null)
              setShowImportModal(true)
            }}
            style={styles.importButton}
            onMouseEnter={e => {
              e.currentTarget.style.boxShadow = '0 6px 20px rgba(102, 126, 234, 0.5)'
              e.currentTarget.style.transform = 'translateY(-2px)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.boxShadow = '0 4px 15px rgba(102, 126, 234, 0.35)'
              e.currentTarget.style.transform = 'translateY(0)'
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            导入数据集
          </button>
          <button
            onClick={() => exportYolo(files, labels)}
            disabled={stats.total === 0}
            style={{
              ...styles.buttonPrimary,
              opacity: stats.total > 0 ? 1 : 0.4,
              cursor: stats.total > 0 ? 'pointer' : 'default',
            }}
            onMouseEnter={e => {
              if (stats.total > 0) {
                e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,245,255,0.45)'
                e.currentTarget.style.transform = 'translateY(-2px)'
              }
            }}
            onMouseLeave={e => {
              e.currentTarget.style.boxShadow = '0 4px 15px rgba(0,245,255,0.3)'
              e.currentTarget.style.transform = 'translateY(0)'
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            导出 YOLO
          </button>
          <button
            onClick={async () => {
              setUploading(true)
              setUploadStatus(null)
              const result = currentDatasetId
                ? await saveDataset()
                : await uploadToTraining(files, originalFiles, labels)
              setUploading(false)
              setUploadStatus(result)
            }}
            disabled={uploading || stats.total === 0}
            style={{
              ...styles.successButton,
              opacity: uploading || stats.total === 0 ? 0.5 : 1,
              cursor: uploading || stats.total === 0 ? 'default' : 'pointer',
              marginLeft: 0,
            }}
            onMouseEnter={e => {
              if (uploading || stats.total === 0) return
              e.currentTarget.style.boxShadow = '0 6px 20px rgba(16,185,129,0.45)'
              e.currentTarget.style.transform = 'translateY(-2px)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.boxShadow = '0 4px 15px rgba(16,185,129,0.3)'
              e.currentTarget.style.transform = 'translateY(0)'
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="17 8 12 3 7 8"/>
              <line x1="12" y1="3" x2="12" y2="15"/>
            </svg>
            {uploading ? (currentDatasetId ? '保存中...' : '上传中...') : (currentDatasetId ? '保存修改' : '上传训练')}
          </button>
        </div>
      </div>

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, marginBottom: 16, flexShrink: 0 }}>
        {[{ label: '文件数量', value: files.length, color: 'var(--color-accent-cyan)', glow: 'var(--glow-cyan)' },
          { label: '标注总数', value: stats.total, color: 'var(--color-accent-blue)', glow: '0 0 15px rgba(59,130,246,0.4)' },
          ...stats.byLabel.filter((l) => l.count > 0).slice(0, 2).map(l => ({ label: l.name, value: l.count, color: l.color, glow: `0 0 15px ${l.color}66` }))
        ].map((stat, i) => (
          <div key={i} style={styles.statCard}
            onMouseEnter={e => {
              e.currentTarget.style.borderColor = stat.color + '66'
              e.currentTarget.style.boxShadow = `0 8px 32px rgba(0,0,0,0.3), ${stat.glow}`
              e.currentTarget.style.transform = 'translateY(-2px)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.borderColor = 'var(--color-border)'
              e.currentTarget.style.boxShadow = 'none'
              e.currentTarget.style.transform = 'translateY(0)'
            }}
          >
            <div style={{ ...styles.statCardGlow, background: stat.color, boxShadow: stat.glow }} />
            <p style={{ margin: 0, fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>{stat.label}</p>
            <p style={{ margin: '6px 0 0', fontSize: 30, fontWeight: 700, color: stat.color, letterSpacing: '-1px' }}>{stat.value}</p>
          </div>
        ))}
      </div>

      {/* Workspace */}
      <div style={{ display: 'grid', gridTemplateColumns: '360px minmax(0, 1fr) 300px', gap: 20, height: 'calc(100vh - 380px)', overflow: 'hidden' }}>
        {/* Left */}
        <div style={{ ...styles.card, display: 'flex', flexDirection: 'column', height: '100%' }}>
          <p style={{ margin: '0 0 12px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px', flexShrink: 0 }}>
            文件列表
          </p>
          <UploadZone onFiles={addFiles} style={{ flexShrink: 0 }} />
          <div style={{ marginTop: 12, flex: 1, overflowY: 'auto', minHeight: 0 }}>
            <FileList files={files} selected={selected} onSelect={setSelected} onDelete={deleteFile} onClear={clearAll} />
          </div>
        </div>

        {/* Center */}
        <div style={{ ...styles.card, display: 'flex', flexDirection: 'column', height: '100%', padding: 12 }}>
          {selectedFile ? (
            <div style={{ flex: 1, display: 'flex', overflow: 'auto', minHeight: 0 }}>
              <AnnotationCanvas
                file={selectedFile}
                activeLabel={activeLabel}
                labels={labels}
                onUpdateAnnotations={(anns) => updateAnnotations(selected, anns)}
              />
            </div>
          ) : (
            <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ width: 72, height: 72, borderRadius: 20, background: 'linear-gradient(135deg, rgba(0,245,255,0.08) 0%, rgba(59,130,246,0.08) 100%)', border: '1px dashed rgba(0,245,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px', boxShadow: '0 0 30px rgba(0,245,255,0.08)' }}>
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-cyan)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.6 }}>
                    <rect x="3" y="3" width="18" height="18" rx="2"/>
                    <circle cx="8.5" cy="8.5" r="1.5"/>
                    <polyline points="21 15 16 10 5 21"/>
                  </svg>
                </div>
                <p style={{ color: 'var(--color-text-muted)', fontSize: 14, fontWeight: 500 }}>请选择文件开始标注</p>
                <p style={{ color: 'var(--color-text-muted)', fontSize: 12, marginTop: 6, opacity: 0.6 }}>从左侧上传图片或视频</p>
              </div>
            </div>
          )}
        </div>

        {/* Right */}
        <div style={{ ...styles.card, display: 'flex', flexDirection: 'column', height: '100%' }}>
          <LabelPicker labels={labels} active={activeLabel} onChange={setActiveLabel} />
          {selectedFile && selectedFile.annotations.length > 0 && (
            <div style={{ marginTop: 16, borderTop: '1px solid var(--color-border)', paddingTop: 12, flexShrink: 0 }}>
              <p style={{ margin: '0 0 10px', fontSize: 11, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
                标注列表
              </p>
              {selectedFile.annotations.map((ann, idx) => {
                const lbl = labels.find((l) => l.id === ann.label) || labels[0]
                return (
                  <div key={ann.id} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6, padding: '8px 12px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', borderRadius: 8, transition: 'all 0.2s' }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; e.currentTarget.style.borderColor = lbl.color + '44' }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'rgba(255,255,255,0.03)'; e.currentTarget.style.borderColor = 'rgba(255,255,255,0.06)' }}
                  >
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: lbl.color, boxShadow: `0 0 8px ${lbl.color}66` }} />
                    <span style={{ fontSize: 12, flex: 1, color: 'var(--color-text-secondary)', fontWeight: 500 }}>{lbl.name}</span>
                    <span style={{ fontSize: 10, color: 'var(--color-text-muted)', background: 'rgba(255,255,255,0.05)', padding: '2px 6px', borderRadius: 4 }}>
                      #{idx + 1}
                    </span>
                    <button
                      onClick={() => updateAnnotations(selected, selectedFile.annotations.filter((_, i) => i !== idx))}
                      style={{
                        background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-muted)',
                        fontSize: 14, padding: '2px 8px', borderRadius: 4, transition: 'all 0.2s',
                      }}
                      onMouseEnter={e => { e.currentTarget.style.color = '#ef4444'; e.currentTarget.style.background = 'rgba(239,68,68,0.15)' }}
                      onMouseLeave={e => { e.currentTarget.style.color = 'var(--color-text-muted)'; e.currentTarget.style.background = 'none' }}
                    >
                      ×
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          <div style={{ marginTop: 16, borderTop: '1px solid var(--color-border)', paddingTop: 12, flexShrink: 0 }}>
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
          <div style={{ marginTop: 16, borderTop: '1px solid var(--color-border)', paddingTop: 12, flexShrink: 0 }}>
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
                  ...styles.miniButton,
                  border: '1px solid rgba(0,245,255,0.25)',
                  color: 'var(--color-accent-cyan)',
                  background: 'rgba(0,245,255,0.05)',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = 'rgba(0,245,255,0.12)'
                  e.currentTarget.style.borderColor = 'rgba(0,245,255,0.5)'
                  e.currentTarget.style.boxShadow = '0 0 10px rgba(0,245,255,0.15)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'rgba(0,245,255,0.05)'
                  e.currentTarget.style.borderColor = 'rgba(0,245,255,0.25)'
                  e.currentTarget.style.boxShadow = 'none'
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                添加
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
                  ...styles.miniButton,
                  border: '1px solid rgba(239,68,68,0.25)',
                  color: '#ef4444',
                  background: 'rgba(239,68,68,0.05)',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = 'rgba(239,68,68,0.12)'
                  e.currentTarget.style.borderColor = 'rgba(239,68,68,0.5)'
                  e.currentTarget.style.boxShadow = '0 0 10px rgba(239,68,68,0.15)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'rgba(239,68,68,0.05)'
                  e.currentTarget.style.borderColor = 'rgba(239,68,68,0.25)'
                  e.currentTarget.style.boxShadow = 'none'
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>
                删除当前
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 导入数据集弹窗 */}
      {showImportModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
          backdropFilter: 'blur(4px)',
        }}>
          <div style={{
            background: 'linear-gradient(135deg, rgba(20,24,40,0.98) 0%, rgba(25,28,45,0.98) 100%)',
            border: '1px solid var(--color-border)',
            borderRadius: 20, padding: 28, width: 560, maxHeight: '85vh', overflow: 'auto',
            boxShadow: '0 25px 60px rgba(0,0,0,0.5), 0 0 40px rgba(0,245,255,0.05)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: 'linear-gradient(135deg, rgba(102,126,234,0.2) 0%, rgba(118,75,162,0.2) 100%)', border: '1px solid rgba(102,126,234,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#667eea" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="17 8 12 3 7 8"/>
                  <line x1="12" y1="3" x2="12" y2="15"/>
                </svg>
              </div>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--color-text-primary)' }}>导入本地数据集</h3>
            </div>
            <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--color-text-muted)' }}>
              选择包含 YOLO 格式图片和标注文件的 ZIP 压缩包
            </p>

            {/* 压缩包选择 */}
            <div style={{ marginBottom: 20 }}>
              <div
                onClick={() => importZipInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation() }}
                onDrop={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  const files = Array.from(e.dataTransfer.files).filter(f => f.name.endsWith('.zip'))
                  if (files.length > 0) {
                    setImportZipFile(files[0])
                  }
                }}
                style={{
                  border: '2px dashed rgba(102,126,234,0.4)', borderRadius: 14, padding: 32,
                  textAlign: 'center', cursor: 'pointer',
                  background: 'rgba(102,126,234,0.05)',
                  transition: 'all 0.25s ease',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.borderColor = 'rgba(102,126,234,0.7)'
                  e.currentTarget.style.background = 'rgba(102,126,234,0.1)'
                  e.currentTarget.style.boxShadow = '0 0 20px rgba(102,126,234,0.1)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.borderColor = 'rgba(102,126,234,0.4)'
                  e.currentTarget.style.background = 'rgba(102,126,234,0.05)'
                  e.currentTarget.style.boxShadow = 'none'
                }}
              >
                <div style={{ width: 44, height: 44, borderRadius: 12, background: 'rgba(102,126,234,0.1)', border: '1px solid rgba(102,126,234,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#667eea" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                    <polyline points="17 8 12 3 7 8"/>
                    <line x1="12" y1="3" x2="12" y2="15"/>
                  </svg>
                </div>
                <p style={{ margin: 0, color: 'var(--color-text-secondary)', fontSize: 13, fontWeight: 500 }}>
                  点击选择 ZIP 压缩包或拖放到这里
                </p>
                <p style={{ margin: '8px 0 0', fontSize: 11, color: 'var(--color-text-muted)' }}>
                  支持 YOLO 标准结构：images/train/*.jpg + labels/train/*.txt
                </p>
              </div>
              <input
                ref={importZipInputRef}
                type="file"
                accept=".zip"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) setImportZipFile(file)
                }}
              />
              {importZipFile && (
                <div style={{ marginTop: 12, padding: 14, background: 'rgba(102,126,234,0.08)', border: '1px solid rgba(102,126,234,0.2)', borderRadius: 10, display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 36, height: 36, borderRadius: 8, background: 'rgba(102,126,234,0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#667eea" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                      <polyline points="14 2 14 8 20 8"/>
                    </svg>
                  </div>
                  <div>
                    <p style={{ margin: 0, fontSize: 13, fontWeight: 500, color: 'var(--color-text-primary)' }}>{importZipFile.name}</p>
                    <p style={{ margin: '4px 0 0', fontSize: 12, color: '#667eea' }}>
                      {(importZipFile.size / 1024 / 1024).toFixed(2)} MB
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* 操作按钮 */}
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                onClick={() => {
                  setShowImportModal(false)
                  setImportZipFile(null)
                }}
                style={{
                  ...styles.buttonSecondary,
                  flex: 1,
                  padding: '12px 20px',
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.background = 'rgba(255,255,255,0.1)'
                  e.currentTarget.style.borderColor = 'rgba(255,255,255,0.2)'
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.background = 'rgba(255,255,255,0.05)'
                  e.currentTarget.style.borderColor = 'var(--color-border)'
                }}
              >
                取消
              </button>
              <button
                onClick={async () => {
                  if (!importZipFile) {
                    alert('请选择 ZIP 压缩包')
                    return
                  }
                  const result = await importLocalDataset(importZipFile)
                  if (!result.success) {
                    alert(result.message)
                  }
                }}
                disabled={importing || !importZipFile}
                style={{
                  flex: 1,
                  background: !importZipFile ? 'rgba(255,255,255,0.05)' : 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
                  border: 'none',
                  borderRadius: 8, padding: '12px 20px',
                  color: importZipFile ? '#fff' : 'var(--color-text-muted)',
                  fontWeight: 600, cursor: importZipFile ? 'pointer' : 'default',
                  opacity: importing ? 0.6 : 1,
                  boxShadow: importZipFile ? '0 4px 15px rgba(102,126,234,0.35)' : 'none',
                  transition: 'all 0.25s ease',
                }}
                onMouseEnter={e => {
                  if (importZipFile && !importing) {
                    e.currentTarget.style.boxShadow = '0 6px 20px rgba(102,126,234,0.5)'
                    e.currentTarget.style.transform = 'translateY(-1px)'
                  }
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.boxShadow = importZipFile ? '0 4px 15px rgba(102,126,234,0.35)' : 'none'
                  e.currentTarget.style.transform = 'translateY(0)'
                }}
              >
                {importing ? '导入中...' : '导入'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}