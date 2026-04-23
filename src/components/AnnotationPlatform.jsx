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
  const classIdx = parseInt(classIdxStr)
  // 反向偏移：后端将用户类别索引 +80
  const labelIdx = classIdx - 80
  const labelId = labels[labelIdx]?.id || labels[0]?.id || 'object'
  return {
    id: uuid(),
    label: labelId,
    x: (parseFloat(xc) - parseFloat(w) / 2) * imgW,
    y: (parseFloat(yc) - parseFloat(h) / 2) * imgH,
    w: parseFloat(w) * imgW,
    h: parseFloat(h) * imgH,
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
    if (e.name === 'QuotaExceededError') {
      console.warn('存储空间不足，数据量过大。标注数据将继续保留在内存中，关闭页面后需要重新导入。')
      // 尝试只保存不含图片的数据（标注信息）
      try {
        const minimalData = files.map(f => ({
          id: f.id,
          name: f.name,
          type: f.type,
          annotations: f.annotations,
          naturalW: f.naturalW,
          naturalH: f.naturalH,
        }))
        localStorage.setItem(STORAGE_KEY + '_minimal', JSON.stringify(minimalData))
      } catch (e2) {
        console.error('最小化保存也失败:', e2)
      }
    } else {
      console.error('保存失败:', e)
    }
  }
}

// 从 localStorage 加载
function loadFromStorage() {
  try {
    const data = localStorage.getItem(STORAGE_KEY)
    if (data) {
      const parsed = JSON.parse(data)
      // 将 base64 转换为 blob URL
      return parsed.map(f => ({
        ...f,
        url: f.imageData ? f.imageData : f.url,
      }))
    }
    // 尝试加载最小化保存的数据（不含图片）
    const minimalData = localStorage.getItem(STORAGE_KEY + '_minimal')
    if (minimalData) {
      console.warn('使用最小化备份数据，图片数据已丢失，需要重新导入。')
      const parsed = JSON.parse(minimalData)
      return parsed.map(f => ({
        ...f,
        url: undefined,
        imageData: undefined,
      }))
    }
    return []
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
          console.log(`处理图片 ${f.name}: base64 data, length=${f.imageData.length}`)
          imgFile = base64ToFile(f.imageData, f.name)
          console.log(`base64ToFile 结果:`, imgFile, imgFile instanceof File)
        } else if (f.url && f.url.startsWith('blob:')) {
          // blob URL 需要特殊处理
          console.log(`处理图片 ${f.name}: blob URL`)
          const resp = await fetch(f.url)
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
          const blob = await resp.blob()
          if (blob.size === 0) throw new Error('Empty blob')
          imgFile = new File([blob], f.name, { type: blob.type || 'image/jpeg' })
          console.log(`blobToFile 结果:`, imgFile, imgFile instanceof File)
        } else {
          console.log(`处理图片 ${f.name} 失败: imageData=${typeof f.imageData}, url=${f.url}`)
          throw new Error('No image data available')
        }
      } catch (e) {
        errors.push(`${f.name}: ${e.message}`)
        continue
      }
    } else {
      console.log(`处理图片 ${f.name}: 从 originalFiles 获取`)
    }
    imageFiles.push(imgFile)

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

  // 调试信息
  console.log('上传数据:', {
    imageCount: imageFiles.length,
    labelCount: labelFiles.length,
    imageFiles: imageFiles.map(f => ({ name: f.name, size: f.size, type: f.type, isFile: f instanceof File })),
    errors: errors.slice(0, 5),
  })
  console.log('imageFiles 详情:', imageFiles.map(f => String(f).substring(0, 100)))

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
    console.log(`上传第 ${batchNum}/${totalBatches} 批`)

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
  card: {
    background: 'linear-gradient(135deg, var(--color-bg-card) 0%, var(--color-bg-secondary) 100%)',
    border: '1px solid var(--color-border)',
    borderRadius: 16,
    padding: 20,
    overflow: 'hidden',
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
  buttonSecondary: {
    padding: '10px 20px',
    borderRadius: 8,
    border: '1px solid var(--color-border)',
    background: 'var(--color-bg-secondary)',
    color: 'var(--color-text-primary)',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    transition: 'all 0.2s',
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
      const canvasW = canvas.width
      const canvasH = canvas.height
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
    const processed = await Promise.all(arr.map(async (f, i) => ({
      id: uuid(),
      name: f.name,
      url: URL.createObjectURL(f),
      imageData: await fileToBase64(f),  // 保存 base64 供持久化
      type: f.type.startsWith('video') ? 'video' : 'image',
      _originalFile: originalArr[i],  // 保存原始文件引用
      annotations: [],
    })))
    onFiles(processed, originalArr)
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

  const addFiles = (newFiles, originalFiles = []) => {
    setOriginalFiles((prev) => [...prev, ...originalFiles])
    setFiles((prev) => {
      const updated = [...prev, ...newFiles]
      if (!selected && updated.length > 0) setSelected(updated[0].id)
      return updated
    })
  }

  const deleteFile = (id) => {
    setFiles((prev) => {
      const next = prev.filter((f) => f.id !== id)
      if (next.length === 0) localStorage.removeItem(STORAGE_KEY)
      return next
    })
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

  // 导入本地 YOLO 数据集（从压缩包）
  async function importLocalDataset(zipFile) {
    setImporting(true)
    try {
      // 解压压缩包
      const zip = new JSZip()
      const zipContents = await zip.loadAsync(zipFile)

      // 收集图片和标注文件（过滤掉 macOS 的 ._ 文件）
      const imageFiles = []
      const labelFiles = []

      for (const [filename, file] of Object.entries(zipContents.files)) {
        if (file.dir) continue
        // 跳过 macOS 的 ._ 隐藏文件（如 images/train/._xxx.jpg）
        if (filename.includes('/._') || filename.startsWith('._')) continue
        const ext = filename.split('.').pop().toLowerCase()
        if (['jpg', 'jpeg', 'png'].includes(ext)) {
          imageFiles.push({ filename, file })
        } else if (ext === 'txt') {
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

      const importedFiles = []

      for (const { filename } of imageFiles) {
        try {
          // 获取文件
          const fileObj = zipContents.files[filename]
          const blob = await fileObj.async('blob')
          const imgUrl = URL.createObjectURL(blob)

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

          // 获取图片 base64 用于存储
          const imageData = await fileToBase64(new File([blob], filename.split('/').pop(), { type: blob.type || 'image/jpeg' }))

          importedFiles.push({
            id: uuid(),
            name: filename.split('/').pop(),  // 只保留文件名
            url: imgUrl,
            imageData,
            type: 'image',
            annotations,
            naturalW: dimensions.w,
            naturalH: dimensions.h,
          })
        } catch (e) {
          console.error(`导入图片 ${filename} 失败:`, e)
        }
      }

      if (importedFiles.length === 0) {
        setImporting(false)
        return { success: false, message: '数据集为空或导入失败' }
      }

// 设置文件列表
      setFiles(importedFiles)
      setOriginalFiles([])  // 导入的数据没有原始 File 对象引用，需要从 imageData 或 url 重建
      if (importedFiles[0]) setSelected(importedFiles[0].id)
      setCurrentDatasetName(zipFile.name.replace('.zip', '') || 'imported_dataset')
      setShowImportModal(false)
      setImporting(false)

      return { success: true }
    } catch (e) {
      setImporting(false)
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
    <div style={{ padding: 0, height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexShrink: 0 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>数据标注平台</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--color-text-muted)' }}>
            上传图片/视频并标注目标框
          </p>
        </div>
        <button
          onClick={() => {
            setImportZipFile(null)
            setShowImportModal(true)
          }}
          style={{
            ...styles.buttonSecondary,
            marginRight: 12,
          }}
        >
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
        >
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
            ...styles.buttonPrimary,
            opacity: uploading || stats.total === 0 ? 0.4 : 1,
            cursor: uploading || stats.total === 0 ? 'default' : 'pointer',
            marginLeft: 12,
            background: currentDatasetId
              ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)'
              : undefined,
          }}
        >
          {uploading ? (currentDatasetId ? '保存中...' : '上传中...') : (currentDatasetId ? '保存修改' : '上传训练')}
        </button>
      </div>
      {uploadStatus && (
        <div style={{
          marginBottom: 12,
          padding: '8px 12px',
          borderRadius: 8,
          background: uploadStatus.success ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
          border: `1px solid ${uploadStatus.success ? '#10b981' : '#ef4444'}`,
          color: uploadStatus.success ? '#10b981' : '#ef4444',
          fontSize: 13,
          flexShrink: 0,
        }}>
          {uploadStatus.success
            ? `✓ 上传成功! 数据集: ${uploadStatus.dataset?.id}`
            : `✗ ${uploadStatus.message}`}
        </div>
      )}

      {/* Stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 16, marginBottom: 16, flexShrink: 0 }}>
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
                <div style={{ fontSize: 48, marginBottom: 16, opacity: 0.3 }}>◐</div>
                <p style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>请选择文件开始标注</p>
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

      {/* 导入数据集弹窗 */}
      {showImportModal && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000,
        }}>
          <div style={{
            background: 'var(--color-bg-card)', border: '1px solid var(--color-border)',
            borderRadius: 16, padding: 24, width: 560, maxHeight: '85vh', overflow: 'auto',
          }}>
            <h3 style={{ margin: '0 0 20px', fontSize: 18 }}>导入本地数据集</h3>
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
                  border: '2px dashed var(--color-border)', borderRadius: 12, padding: 32,
                  textAlign: 'center', cursor: 'pointer',
                  background: 'var(--color-bg-secondary)',
                }}
              >
                <p style={{ margin: 0, color: 'var(--color-text-muted)', fontSize: 14 }}>
                  点击选择 ZIP 压缩包或拖放到这里
                </p>
                <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--color-text-muted)' }}>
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
                <div style={{ marginTop: 12, padding: 12, background: 'var(--color-bg-secondary)', borderRadius: 8 }}>
                  <p style={{ margin: 0, fontSize: 13, fontWeight: 500 }}>{importZipFile.name}</p>
                  <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--color-text-muted)' }}>
                    {(importZipFile.size / 1024 / 1024).toFixed(2)} MB
                  </p>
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
                  flex: 1, background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)',
                  borderRadius: 8, padding: '12px 20px', color: 'var(--color-text-secondary)', cursor: 'pointer',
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
                  background: !importZipFile ? 'var(--color-bg-tertiary)' : 'linear-gradient(135deg, var(--color-accent-cyan) 0%, var(--color-accent-blue) 100%)',
                  border: 'none',
                  borderRadius: 8, padding: '12px 20px',
                  color: importZipFile ? '#000' : 'var(--color-text-muted)',
                  fontWeight: 600, cursor: importZipFile ? 'pointer' : 'default',
                  opacity: importing ? 0.6 : 1,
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