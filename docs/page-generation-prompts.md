# Project Feature List & Page-Generation Prompts

This document summarizes the feature list of the **通用视频目标检测系统 (General-Purpose Video Object Detection System)** and converts each feature into a self-contained English prompt that an AI code generator (v0, bolt.new, Cursor, Claude, etc.) can use to reproduce the React frontend page.

---

## 1. Project Overview

A computer-vision application built on YOLO (Ultralytics). It is a single-page app (React 18 + Vite 5) with 5 tabs, backed by two FastAPI services:

- **Training backend** (port 8000) — dataset management, annotation storage, category management, Celery-based YOLO training, model management.
- **Detection backend** (port 8001) — camera management, WebSocket live inference, offline image/video analysis, alert history.

The 5 frontend tabs (state-based, no router):

| Tab | Component | Purpose |
|-----|-----------|---------|
| 数据标注 (Annotation) | `AnnotationPlatform.jsx` | Draw bounding boxes on images/videos and export/import YOLO datasets |
| 模型训练 (Training) | `TrainingPlatform.jsx` | Launch and monitor YOLO fine-tuning jobs, manage models |
| 实时监控 (Live Detection) | `LiveDetectionDashboard.jsx` | Real-time camera detection over WebSocket with live alert feed |
| 离线分析 (Offline Analysis) | `OfflineAnalysis.jsx` | Upload a single image/video for offline inference |
| 报警检索 (Alert History) | `AlertHistory.jsx` | Search and paginate historical detection events |

---

## 2. Tech Stack & Shared Conventions

These conventions apply to **all** pages and are referenced by every prompt below.

### Stack
- **React 18 + Vite 5**, plain JavaScript (JSX). No TypeScript, no CSS framework, no component library.
- **No router** — tabs are switched via React state in `App.jsx`.
- **Inline styles only** — there are no separate CSS files or styled-components; all styling uses inline `style` objects and CSS variables defined globally in `index.html`.
- **No shared component files** — each page defines its own sub-components inline.

### Dark theme CSS variables (from `index.html`)
```
--color-bg-primary: #0a0e17
--color-bg-secondary: #111827
--color-bg-tertiary: #1a2236
--color-bg-card: #151d2e
--color-accent-cyan: #00f5ff   (primary accent)
--color-accent-blue: #3b82f6
--color-accent-purple: #8b5cf6
--color-accent-green: #10b981
--color-accent-red: #ef4444
--color-text-primary: #f1f5f9
--color-text-secondary: #94a3b8
--color-text-muted: #64748b
--color-border: #1e293b
--glow-cyan: 0 0 20px rgba(0, 245, 255, 0.3)
```

### API conventions
- All requests are **relative**, no absolute host.
- `/api/*` → training backend (port 8000). Use constant `TRAINING_API = '/api'`.
- `/detection/*` → detection backend (port 8001). Use constant `DETECTION_API = '/detection'`.
- WebSocket: `${wsBase}/ws/{camera_id}` where `wsBase` derives the scheme from `window.location.protocol` (`ws`/`wss`).
- `/annotations/images/*` proxies to the training backend.

### Visual language
- Dark background, cyan/blue accent gradients, card panels with `linear-gradient(135deg, rgba(20,24,40,...), ...)`.
- Uppercase, muted (`--color-text-muted`) section titles.
- Hover states: border + `box-shadow` transitions (`--glow-cyan`).
- Status dots (green = online, red = offline/error).

### Important
- **All UI text is in Chinese** (labels, buttons, tooltips, empty states) — keep the exact Chinese strings given in each prompt.

---

## 3. Feature List Summary

| # | Feature | Component | One-line description |
|---|---------|-----------|----------------------|
| 1 | 数据标注 | `AnnotationPlatform` | Drag-and-drop images/videos, draw bounding boxes on a canvas, export/import YOLO-format datasets |
| 2 | 模型训练 | `TrainingPlatform` | Select a dataset, set YOLO11 hyperparameters, launch Celery training, monitor progress, manage models |
| 3 | 实时监控 | `LiveDetectionDashboard` | Add camera streams, live detection via WebSocket with per-frame detections and alert log |
| 4 | 离线分析 | `OfflineAnalysis` | Upload one image/video for offline inference with aggregated results |
| 5 | 报警检索 | `AlertHistory` | Filter and paginate historical alerts by label, camera, and time range |

---

## 4. Feature Descriptions

### 4.1 数据标注 (Annotation Platform)

**Purpose:** Let users drag in images/videos, draw bounding boxes on a canvas, and export the annotations in YOLO format (or upload them directly as a training dataset).

**UI sections:**
- Header bar with three buttons: `导入数据集` (purple), `导出 YOLO` (cyan, disabled while there are 0 annotations), `上传训练` / `保存修改` (green — label toggles based on whether a dataset already exists).
- Stats row: 4 cards — `文件数量`, `标注总数`, plus up to 2 per-label counts (top 2 labels with count > 0).
- 3-column workspace grid (`360px / 1fr / 300px`):
  - Left card `文件列表`: upload drop-zone + file list.
  - Center: annotation canvas (or empty state `请选择文件开始标注`).
  - Right card: `标注类别` (label picker), `标注列表` (annotations of the selected file with per-item delete), `操作说明`, `类别管理` (add / delete current label).
- Import modal (fixed overlay) for ZIP datasets.

**Interactions:**
- Upload zone: drag-drop or click-to-browse (`accept="image/*,video/*"`, multiple). Each file is uploaded immediately to get a server URL (falling back to a local blob URL).
- Canvas: mousedown/move/up to draw boxes (only committed if width > 8 and height > 8); boxes filled with the label color, dashed while dragging.
- File list: select file, delete (also deletes server image), `清空全部`.
- Category add via `prompt()`, delete via `confirm()` (guarded: if only 1 label remains, alert `至少保留一个类别`).

**API calls:**
- `GET/POST/DELETE /api/categories`
- `GET /api/annotations/load`, `POST /api/annotations/save` (auto-save on every change), `DELETE /api/annotations/clear`
- `POST /api/annotations/images/upload` → `{url}`, `DELETE /api/annotations/images/{imageId}`, `POST /api/annotations/images/batch-upload` (ZIP)
- `POST /api/datasets/upload` (batches of ≤500 images/labels, appends `dataset_id` for continuation)

**Special behaviors:**
- YOLO export uses JSZip → `images/train/*` + `labels/train/*.txt`, downloaded as a blob named `tea_annotations_{timestamp}.zip`.
- Label class index offset: user categories are stored as `80 + user_index` (YOLO COCO 80-class offset); parsing subtracts 80.
- Image source resolution handles blob URLs, base64, and server URLs; original `File` objects are lost after JSON serialization and must be reconstructed.
- Default label: `{ id: 'object', name: '目标', color: '#00f5ff' }`.

### 4.2 模型训练 (Training Platform)

**Purpose:** Select a dataset, configure YOLO11 training hyperparameters, launch a Celery training task, monitor progress, and manage trained models.

**UI sections:** two-column grid (`380px / 1fr`).
- Left `训练配置`:
  - `选择数据集` dropdown (options show `name (num_images 张)`), selected-dataset info card with `删除`.
  - `训练参数`: `模型大小` select, `Epochs` number input (1–500), `图像尺寸` select, `批次大小` select.
  - `开始训练` button (label varies: `训练服务离线` / `训练进行中...` / `开始训练`).
- Right column: `训练任务` panel (task cards) + `已训练模型` panel (max-height 280px).
  - Task card: status badge (`等待`/`启动`/`训练中`/`完成`/`失败`), `model_size | dataset_name`, `started_at`, progress bar + `%`, live metrics grid (up to 6), `停止`/`删除` button.
  - Model card: `model_{id}`, modified date + `{size_mb} MB`, `mAP:` value, `下载`/`删除` buttons.

**API calls:**
- `GET /api/datasets`, `GET /api/models`, `GET /api/train`
- `POST /api/train` body `{dataset_id, model_size, epochs, imgsz, batch}`
- `DELETE /api/train/{taskId}?action=stop` and `?action=delete`
- `GET /api/models/{modelId}/download` → blob, `DELETE /api/models/{modelId}`, `DELETE /api/datasets/{id}`

**Special behaviors:**
- Polls `GET /api/train` every 2000ms while any task is PENDING/STARTED/PROGRESS.
- Model sizes: `yolo11n/s/m/l/x`; image sizes 320–1024; batch sizes 8–64.
- Start button disabled when no dataset selected, training service offline, or a task is PROGRESS.

### 4.3 实时监控 (Live Detection Dashboard)

**Purpose:** Add camera streams, run live detection over WebSocket, and show per-frame detections plus a live alert log.

**UI sections:**
- Header: title `实时监控`, `{n} 个摄像头 · {activeCamera || '未选择'}`, and a `全量识别` toggle switch (pill with tooltip).
- Left sidebar (280px): camera config panel + `摄像头列表`.
  - `添加摄像头`: `摄像头 ID` input, `流地址 URL` input, `选择模型` select (default `yolo11n.pt`), error line, `开始检测 →` button.
  - Camera rows: id + model name + `删除`.
- Right preview: `CameraView` (empty states `添加摄像头开始实时检测` / `从左侧选择摄像头查看预览`).
  - Header: green/red glow status dot, `{fps} fps · {detections} 检测 · {alerts} 报警`, remove ×.
  - Body split: left video preview (`<img>` from base64 JPEG), right 260px column — `当前帧检测` (1/10 height) and `报警记录` (9/10).
  - DetectionFeed: colored chips `label confidence%`. AlertLog: rows with thumbnail (from `image_path`), `label confidence%`, `camera_id · time`, `查看图片 ↗`, fullscreen image modal with `关闭`.

**API calls:**
- `GET /api/models`, `GET /detection/cameras`, `POST /detection/cameras` `{camera_id, url, model_path}`, `DELETE /detection/cameras/{id}`
- `GET /detection/categories`, `POST /detection/categories/set-merge` (raw boolean body)
- WebSocket `/detection/ws/{camera_id}`

**WebSocket message format (server → client):**
```json
{
  "type": "frame",
  "jpeg_b64": "<base64 JPEG>",
  "detections": [{"label": "...", "confidence": 0.92, "bbox": [x1, y1, x2, y2]}],
  "stats": {"fps": 25, "detections": 3, "alerts": 1},
  "alerts": [{"id": "...", "camera_id": "...", "label": "...", "confidence": 0.9, "timestamp": 1234567890, "bbox": [...], "image_path": "/data/alert_images/..."}]
}
```

**Special behaviors:**
- Frame rendered as `data:image/jpeg;base64,${msg.jpeg_b64}`.
- Alerts capped at the last 100; the backend applies a 10-second alert cooldown and `FRAME_SKIP=3` frame sampling.
- `全量识别` tooltip: `已开启：显示 COCO 80 类 + 自定义类别 / 已关闭：仅显示数据库类别`.

### 4.4 离线分析 (Offline Analysis)

**Purpose:** Upload a single image/video for offline inference and show aggregated detection/alert results.

**UI sections:** two-column (400px + flex).
- Left `上传文件`: drop zone (preview `<img>`/`<video>` or placeholder `支持图片 (jpg, png) 和视频 (mp4, avi, mov)`), params — `摄像头ID` text input, `帧采样间隔` number input (1–30, default 5), `选择模型` select, `开始分析` button (disabled until a file is chosen); a red error box.
- Right `分析结果`: 4 stat tiles (`总帧数`, `已处理帧`, `检测帧`, `报警数`), `检测目标` chip list, `报警事件` list (ALERT badge, label + confidence, `帧 n` / camera_id), fallback `未检测到目标（可能是模型未训练）`.

**API calls:**
- `GET /api/models`
- Image files → `POST /detection/analyze/image?model_path=&camera_id=`
- Video files → `POST /detection/analyze/video?model_path=&camera_id=&skip_frames=`

**Special behaviors:**
- Endpoint chosen by `file.type.startsWith('image/')`; `skip_frames` appended only for video.
- File preview via `URL.createObjectURL`.

### 4.5 报警检索 (Alert History)

**Purpose:** Search and paginate historical detection events with label/camera/time filters.

**UI sections:**
- Header `检测事件检索` / subtitle `查看历史检测记录`.
- Stats grid (4): `总检测数`, `目标检测` (count of the `object` label), `摄像头` (current filter or `全部`), `类别` (current filter or `全部`).
- Filters row: `类别` select, `摄像头` select, `开始时间` + `结束时间` `datetime-local` inputs, `查询` button.
- Result grid (`auto-fill minmax(200px, 1fr)`): alert cards with thumbnail (or `无图片`), label tag (cyan), `confidence%`, `camera_id`, timestamp.
- Pagination: `上一页` / `下一页`, `第 X / Y 页 (共 N 条)`.
- Fullscreen image modal (`关闭`).

**API calls:**
- `GET /detection/cameras`, `GET /detection/categories`, `GET /api/categories`
- `GET /detection/alerts?label=&camera_id=&start_time=&end_time=&offset=&limit=100` → `{alerts, total}`

**Special behaviors:**
- Default time range = today `00:00:00` → `23:59:59`.
- `start_time`/`end_time` converted to Unix seconds.
- Stats (`by_label`) computed from the current page only, not the full filtered set.
- Images rendered from `${protocol}//${host}${alert.image_path}`.

---

## 5. Page-Generation Prompts

Each prompt below is **self-contained** — you can copy one prompt and paste it into an AI code generator to reproduce that page.

---

### Prompt 1 — Data Annotation Page (数据标注)

Build a single-page React 18 component (plain JSX, no TypeScript, no UI library) for **image/video bounding-box annotation** in a YOLO-based object detection app. Use inline `style` objects and these global CSS variables (already defined): `--color-bg-primary #0a0e17`, `--color-bg-secondary #111827`, `--color-bg-tertiary #1a2236`, `--color-bg-card #151d2e`, `--color-accent-cyan #00f5ff`, `--color-accent-purple #8b5cf6`, `--color-accent-green #10b981`, `--color-accent-red #ef4444`, `--color-text-primary #f1f5f9`, `--color-text-secondary #94a3b8`, `--color-text-muted #64748b`, `--color-border #1e293b`, `--glow-cyan`. Dark theme, cyan accents. **All UI text in Chinese.**

**Layout:**
- A top header bar with three buttons: `导入数据集` (purple), `导出 YOLO` (cyan; disabled when there are 0 annotations), and `上传训练` (green; this button toggles its label to `保存修改` when an existing dataset id is set).
- A stats row of up to 4 cards: `文件数量`, `标注总数`, and up to 2 per-label count cards (top 2 labels with count > 0).
- A 3-column grid (`360px / 1fr / 300px`):
  - Left card titled `文件列表` containing a drag-and-drop upload zone (also click-to-browse, `accept="image/*,video/*"`, multiple files) and a file list. Each file row is selectable, has a delete (✕) button, and there is a `清空全部` button.
  - Center: a canvas for drawing boxes. When no file is selected, show empty state `请选择文件开始标注`.
  - Right card containing: a `标注类别` label picker list, an `标注列表` (annotations of the selected file, each with a delete ×), an `操作说明` help section, and `类别管理` (buttons to add a category via `prompt()` and delete the current one via `confirm()`; block deletion with alert `至少保留一个类别` when only 1 label remains).

**Behavior:**
- On file drop/select, upload the file immediately to get a server URL; fall back to a local blob URL on failure. Support resolving image sources that are blob URLs, base64 strings, or server URLs.
- Canvas drawing: on mousedown/mousemove/mouseup draw a rectangle; only commit it if width > 8 and height > 8. Fill the box with the label color; show a dashed outline while dragging. The active label determines the box color/class.
- Auto-save annotations on every change.
- Default label is `{ id: 'object', name: '目标', color: '#00f5ff' }`.
- An import modal (fixed overlay) accepts a ZIP dataset with YOLO structure `images/train/*.jpg` + `labels/train/*.txt`; ignore macOS `._` files.

**API (use `/api` as the base for the training backend):**
- `GET /api/categories` → label list; `POST /api/categories`, `DELETE /api/categories/{id}`
- `GET /api/annotations/load`, `POST /api/annotations/save`, `DELETE /api/annotations/clear`
- `POST /api/annotations/images/upload` → `{url}`; `DELETE /api/annotations/images/{imageId}`; `POST /api/annotations/images/batch-upload` (ZIP)
- `POST /api/datasets/upload` (multipart: images + labels + name + optional dataset_id; send in batches of ≤500)

**YOLO format:** `class_index x_center y_center width height` (normalized 0–1). When exporting, write user category indices as `80 + user_index` (YOLO COCO offset); when parsing, subtract 80. Export a ZIP via JSZip with `images/train/` and `labels/train/`, downloaded as `tea_annotations_{timestamp}.zip`.

---

### Prompt 2 — Model Training Page (模型训练)

Build a single-page React 18 component (plain JSX, inline styles, no UI library) for **YOLO model training management**. Dark theme using CSS variables `--color-bg-primary #0a0e17`, `--color-bg-card #151d2e`, `--color-accent-cyan #00f5ff`, `--color-accent-green #10b981`, `--color-accent-red #ef4444`, `--color-accent-purple #8b5cf6`, `--color-text-primary #f1f5f9`, `--color-text-secondary #94a3b8`, `--color-text-muted #64748b`, `--color-border #1e293b`, `--glow-cyan`. Cyan accents, card panels with subtle gradients. **All UI text in Chinese.** The component receives a `trainingOnline` boolean prop.

**Layout — two-column grid (`380px / 1fr`):**
- Left panel `训练配置`:
  - `选择数据集` dropdown — options render `{name} ({num_images} 张)`. Below it, a selected-dataset info card with a `删除` button.
  - `训练参数` group: `模型大小` select (`yolo11n`/`yolo11s`/`yolo11m`/`yolo11l`/`yolo11x`), `Epochs` number input (min 1, max 500), `图像尺寸` select (320–1024), `批次大小` select (8–64).
  - `开始训练` button. Its label is dynamic: `训练服务离线` when `trainingOnline` is false, `训练进行中...` when a task is in progress, otherwise `开始训练`. Disable it when no dataset is selected, the service is offline, or a task is in PROGRESS.
- Right column with two stacked panels:
  - `训练任务` — a list of task cards. Each card shows a status badge (`等待`/`启动`/`训练中`/`完成`/`失败`), `{model_size} | {dataset_name}`, `{started_at}`, a progress bar with `%`, a live metrics grid (up to 6 metric tiles), and a `停止`/`删除` button (both confirm via `confirm()`).
  - `已训练模型` (max-height 280px, scrollable) — model cards showing `model_{id}`, modified date + `{size_mb} MB`, `mAP: {value}`, and `下载`/`删除` buttons.

**Behavior:**
- Poll `GET /api/train` every 2000ms while any task has status PENDING/STARTED/PROGRESS; update progress bars and metrics live.
- Download a model as a blob and trigger a save as `model_{id}.pt`.

**API (base `/api`):**
- `GET /api/datasets`, `GET /api/models`, `GET /api/train`
- `POST /api/train` body `{dataset_id, model_size, epochs, imgsz, batch}`
- `DELETE /api/train/{taskId}?action=stop` and `?action=delete`
- `GET /api/models/{modelId}/download`, `DELETE /api/models/{modelId}`, `DELETE /api/datasets/{id}`

---

### Prompt 3 — Live Detection Dashboard (实时监控)

Build a single-page React 18 component (plain JSX, inline styles, no UI library) for **real-time camera detection over WebSocket**. Dark theme using CSS variables `--color-bg-primary #0a0e17`, `--color-bg-card #151d2e`, `--color-accent-cyan #00f5ff`, `--color-accent-green #10b981`, `--color-accent-red #ef4444`, `--color-text-primary #f1f5f9`, `--color-text-secondary #94a3b8`, `--color-text-muted #64748b`, `--color-border #1e293b`, `--glow-cyan`. **All UI text in Chinese.** The component receives `wsBaseUrl` and `apiBaseUrl` props (the detection backend base, e.g. `/detection`).

**Layout:**
- Header: title `实时监控`, subtitle `{n} 个摄像头 · {activeCamera || '未选择'}`, and a `全量识别` toggle switch (pill) with tooltip `已开启：显示 COCO 80 类 + 自定义类别` / `已关闭：仅显示数据库类别`.
- Left sidebar (280px):
  - `添加摄像头` panel: `摄像头 ID` text input, `流地址 URL` text input, `选择模型` select (default `yolo11n.pt`), an error line, and a `开始检测 →` button.
  - `摄像头列表`: rows showing camera id + model name + `删除`.
- Right preview area:
  - Empty states: `添加摄像头开始实时检测` (no cameras) and `从左侧选择摄像头查看预览` (no camera selected).
  - When a camera is selected, show a camera view with a header containing a glowing status dot (green/red), `{fps} fps · {detections} 检测 · {alerts} 报警`, and a remove ×.
  - Body split into two columns: left = video preview (`<img>` fed by base64 JPEG frames); right (260px) = `当前帧检测` panel (1/10 height) and `报警记录` panel (9/10 height).

**Components:**
- Detection feed: colored chips `{label} {confidence%}`.
- Alert log rows: thumbnail from `image_path`, `{label} {confidence%}`, `{camera_id} · {time}`, a `查看图片 ↗` link, and a fullscreen image modal with a `关闭` button.

**Behavior:**
- Fetch the camera list on load and the model list for the dropdown.
- Selecting a camera opens a WebSocket to `${wsBase}/ws/{cameraId}` (derive `ws`/`wss` from `window.location.protocol`). On receiving a message, render `jpeg_b64` as `data:image/jpeg;base64,${jpeg_b64}`, update detection chips and stats, and append new alerts (cap at the last 100).
- The `全量识别` toggle calls `POST {apiBaseUrl}/categories/set-merge` with a raw boolean body.

**API (base `{apiBaseUrl}` = detection backend, `/api` = training backend):**
- `GET /api/models`, `GET {apiBaseUrl}/categories`, `GET {apiBaseUrl}/cameras`, `POST {apiBaseUrl}/cameras` `{camera_id, url, model_path}`, `DELETE {apiBaseUrl}/cameras/{id}`, `POST {apiBaseUrl}/categories/set-merge`
- WebSocket `{wsBase}/ws/{camera_id}` — messages: `{"type":"frame","jpeg_b64":"...","detections":[{"label":"...","confidence":0.9,"bbox":[x1,y1,x2,y2]}],"stats":{"fps":25,"detections":3,"alerts":1},"alerts":[...]}`. Also handle `{"type":"connected"}` and `{"type":"error","message":"..."}`.

---

### Prompt 4 — Offline Analysis Page (离线分析)

Build a single-page React 18 component (plain JSX, inline styles, no UI library) for **offline image/video inference**. Dark theme using CSS variables `--color-bg-primary #0a0e17`, `--color-bg-card #151d2e`, `--color-accent-cyan #00f5ff`, `--color-accent-green #10b981`, `--color-accent-red #ef4444`, `--color-text-primary #f1f5f9`, `--color-text-secondary #94a3b8`, `--color-text-muted #64748b`, `--color-border #1e293b`, `--glow-cyan`. **All UI text in Chinese.** The component receives `apiBaseUrl` (detection backend base, e.g. `/detection`).

**Layout — two columns (400px + flexible right column):**
- Left card `上传文件`:
  - A drag-and-drop / click-to-browse upload zone for a single file (`accept` images and videos). Show an `<img>` preview for images, a `<video>` preview for videos, or placeholder text `支持图片 (jpg, png) 和视频 (mp4, avi, mov)`.
  - Parameter inputs: `摄像头ID` text input, `帧采样间隔` number input (min 1, max 30, default 5), `选择模型` select.
  - `开始分析` button (disabled until a file is chosen).
  - A red error message box (shown on failure).
- Right card `分析结果`:
  - 4 stat tiles: `总帧数`, `已处理帧`, `检测帧`, `报警数`.
  - `检测目标` chip list.
  - `报警事件` list: each row has an ALERT badge, label + confidence, and `帧 {n}` (for video) or camera id.
  - Fallback text `未检测到目标（可能是模型未训练）` when there are no detections.

**Behavior:**
- Preview the file with `URL.createObjectURL`.
- Choose the endpoint by file type: image files → `POST {apiBaseUrl}/analyze/image?model_path=&camera_id=`; video files → `POST {apiBaseUrl}/analyze/video?model_path=&camera_id=&skip_frames=` (append `skip_frames` only for video). Upload as multipart `file`.
- Load the model list for the `选择模型` dropdown.

**API (base `{apiBaseUrl}` = detection backend, `/api` = training backend):**
- `GET /api/models` for the model dropdown.
- `POST {apiBaseUrl}/analyze/image` and `POST {apiBaseUrl}/analyze/video` (multipart file upload).
- Image response shape: `{status, filename, detections:[{label,confidence,bbox}], alerts:[...]}`. Video response shape: `{status, filename, video_info:{fps,width,height,duration_sec}, stats:{total_frames,processed_frames,detection_frames,alert_count}, alerts:[...]}`.

---

### Prompt 5 — Alert History Page (报警检索)

Build a single-page React 18 component (plain JSX, inline styles, no UI library) for **searching historical detection alerts**. Dark theme using CSS variables `--color-bg-primary #0a0e17`, `--color-bg-card #151d2e`, `--color-accent-cyan #00f5ff`, `--color-accent-green #10b981`, `--color-text-primary #f1f5f9`, `--color-text-secondary #94a3b8`, `--color-text-muted #64748b`, `--color-border #1e293b`, `--glow-cyan`. **All UI text in Chinese.** The component receives `apiBaseUrl` (detection backend base, e.g. `/detection`).

**Layout:**
- Header: `检测事件检索` with subtitle `查看历史检测记录`.
- Stats grid (4 cards): `总检测数`, `目标检测` (count of the `object` label), `摄像头` (current filter or `全部`), `类别` (current filter or `全部`).
- Filters row: `类别` select (`全部`/`目标`), `摄像头` select (from camera list, plus `全部`), `开始时间` and `结束时间` `datetime-local` inputs, and a `查询` button.
- Result grid: `grid-template-columns: repeat(auto-fill, minmax(200px, 1fr))`. Each alert card shows a thumbnail (or `无图片` if `image_path` is empty), a cyan label tag, `{confidence%}`, `{camera_id}`, and the timestamp.
- Pagination footer: `上一页` / `下一页` buttons and text `第 {page} / {totalPages} 页 (共 {total} 条)`.
- Clicking an alert opens a fullscreen image modal with a `关闭` button.

**Behavior:**
- Default time range = today from `00:00:00` to `23:59:59`; convert the selected datetimes to Unix seconds.
- Build the label name/color map from both `GET {apiBaseUrl}/categories` (detection labels) and `GET /api/categories` (training custom categories).
- Fetch a page of alerts on `查询` and on pagination; compute the stats cards from the current page only.
- Render alert images from `${window.location.protocol}//${window.location.host}${alert.image_path}`.

**API (base `{apiBaseUrl}` = detection backend, `/api` = training backend):**
- `GET {apiBaseUrl}/cameras`, `GET {apiBaseUrl}/categories`, `GET /api/categories`
- `GET {apiBaseUrl}/alerts?label=&camera_id=&start_time=&end_time=&offset=&limit=100` → `{total, offset, limit, alerts:[{id, camera_id, label, confidence, timestamp, bbox, image_path}]}`
