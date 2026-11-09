# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

通用视频目标检测系统 — 基于 YOLO (Ultralytics) 的计算机视觉应用，包含：

- **训练后端** (`training_pipeline.py`) — FastAPI + Celery + Redis 用于微调 YOLO 模型
- **检测后端** (`live_detection.py`) — FastAPI + WebSocket 用于实时视频流推理
- **前端** (`src/`) — React 18 + Vite 5，单页应用含5个Tab
- **数据库** — PostgreSQL (`docker-compose`) / SQLite（开发环境 `./data/teatheft.db`）

## 常用命令

```bash
# 开发环境（需同时运行前后端 + Redis）
npm run dev                                        # 前端 (端口 3000，Vite proxy 转发 /api → 8000, /detection → 8001)
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --reload  # 训练 API
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --reload     # 检测 API
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1  # Celery Worker

# 服务看门狗（自动监控并重启后端服务）
mkdir -p logs && ./scripts/watchdog.sh

# Python 依赖
pip install -r requirements.txt

# 生产构建
npm run build   # 前端打包到 dist/
npm run preview # 预览打包结果

# Docker 部署
cd deploy
docker compose build                    # 构建所有镜像
docker compose up -d                    # 启动所有服务
docker compose logs -f                  # 查看日志
docker compose down                     # 停止服务
```

## 架构

### Vite 代理配置 (`vite.config.js`)
- `/api/*` → `http://localhost:8000` (训练 API，**路径重写去除 /api 前缀**)
- `/detection/*` → `http://localhost:8001` (检测 API，**路径重写去除 /detection 前缀**，WebSocket 已启用)

**重要**: 前端请求 `/api/health` 会转发到 `http://localhost:8000/health`（无 `/api` 前缀）

### 后端职责
- **检测 API (8001)**: 摄像头管理、报警历史、离线视频/图片分析；`/ws/{camera_id}` WebSocket 推送 base64 编码检测帧
- **训练 API (8000)**: 数据集上传与管理、Celery 异步训练任务、模型下载；**依赖 Redis** 进行 Celery broker

### 数据库表 (`DATABASE_URL`；开发环境默认 SQLite `data/teatheft.db`)

| 表名 | 用途 |
|------|------|
| `cameras` | 摄像头配置 (camera_id, url, model_path) |
| `alerts` | 报警记录 (id, camera_id, label, confidence, timestamp, bbox, image_path) |
| `categories` | 检测类别 (id, name, color, sort_order) |
| `datasets` | 数据集元数据 (id, name, num_images, num_labels, created_at) |
| `trained_models` | 训练记录 (id, dataset_id, run_id, model_size, status, model_path) |
| `training_tasks` | Celery 训练任务跟踪 (task_id, dataset_id, status, progress, current_epoch, total_epochs) |

### 前端 Tab 路由 (`src/App.jsx`)

| Tab | 组件 | 路由 |
|-----|------|------|
| 数据标注 | `AnnotationPlatform.jsx` | `/` |
| 模型训练 | `TrainingPlatform.jsx` | `/training` |
| 实时监控 | `LiveDetectionDashboard.jsx` | `/detection` |
| 离线分析 | `OfflineAnalysis.jsx` | `/offline` |
| 报警检索 | `AlertHistory.jsx` | `/alerts` |

### 运行时行为
- YOLO 模型按 `model_path` 懒加载缓存于内存
- 报警冷却间隔 10 秒，同一摄像头连续报警最短间隔
- 帧采样间隔 `FRAME_SKIP=3`，每隔3帧检测一次
- 摄像头通过 WebSocket 连接时加载模型，断开时释放

### 标注格式
YOLO 文本格式: `类别索引 x_center y_center width height` (归一化坐标 0-1)

标注转换函数 (`AnnotationPlatform.jsx`):
- `toYolo(ann, w, h, labels)` — 标注对象 → YOLO 格式字符串
- `fromYolo(line, w, h)` — YOLO 格式字符串 → 标注对象

数据集导入使用 `JSZip` 库解压 ZIP 文件，支持 YOLO 标准结构：`images/train/*.jpg` + `labels/train/*.txt`

### YOLO 类别索引偏移
用户定义的类别索引在训练时会加上 **80**（YOLO COCO 80类），存储到 `labels/train/*.txt` 时使用 `80 + user_category_index`。标注界面可读取标准 0-based 索引和历史 80-based 偏移；越界类别会被忽略，后端也会拒绝无效类别索引。

### 文件上传/导入注意事项
导入数据集后，图片以服务器 URL（如 `/api/uploads/xxx.jpg`）存储，原图 File 对象丢失。**导出上传时**需要从服务器重新下载图片重建 File 对象（见 `AnnotationPlatform.jsx` 中 blob URL 处理逻辑）。本地拖入的图片保留原始 File 对象，不经过此路径。

## 认证机制 (`auth_middleware.py`)
- 本地默认关闭 JWT；Docker Compose 默认启用单管理员登录
- 启用时必须提供至少 32 字符的 `JWT_SECRET`、`JWT_USERNAME` 和至少 12 字符的 `JWT_PASSWORD`
- 登录通过 HttpOnly、SameSite Strict Cookie 认证训练/检测 API 和 WebSocket；HTTPS 部署应设置 `JWT_COOKIE_SECURE=true`
- 训练和检测服务使用同一个 `DATABASE_URL`，Docker 默认共用 PostgreSQL

## Docker 部署

### 服务架构

| 服务 | 端口 | 说明 |
|------|------|------|
| `postgres` | 5432 | PostgreSQL 数据库 |
| `redis` | 6379 | Celery broker |
| `training-api` | 8000 | 训练后端 FastAPI |
| `celery-worker` | - | Celery 异步训练 |
| `detection-api` | 8001 | 检测后端 FastAPI |
| `frontend` | 3000 | React + nginx |

### 关键文件

| 文件 | 作用 |
|------|------|
| `deploy/Dockerfile.backend` | Python 后端镜像（python:3.11-slim + ffmpeg + OpenCV） |
| `deploy/Dockerfile.frontend` | 多阶段构建：Node 18 构建 + nginx:alpine 托管 |
| `deploy/nginx.conf` | 前端 nginx 配置：React Router + /api/ 和 /detection/ 反向代理 + WebSocket |
| `deploy/docker-compose.yml` | 所有服务编排，GPU 支持已配置 |
| `live_detection.py` | 检测后端：WebSocket 流处理、OpenCV 帧读取、YOLO 推理 |
| `training_pipeline.py` | 训练后端：数据集管理、Celery 任务、模型管理 |
| `scripts/watchdog.sh` | 服务看门狗脚本，自动监控并重启后端服务 |
| `scripts/coco2yolo.py` | COCO 格式数据集转换为 YOLO 格式 |

## CSS 主题变量 (`index.html`)

```css
--color-bg-primary: #0a0e17
--color-bg-secondary: #111827
--color-bg-tertiary: #1a2236
--color-bg-card: #151d2e
--color-accent-cyan: #00f5ff   /* 主要强调色 */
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

## 重要代码模式

### 文件上传限制补丁
`training_pipeline.py` 开头有一个 Starlette MultiPartParser 补丁，将 max_files 从默认 1000 提升到 5000：

```python
import starlette.formparsers
_orig_MultiPartParser_init = starlette.formparsers.MultiPartParser.__init__
def _patched_MultiPartParser_init(self, *args, max_files: int | float = 5000, **kwargs):
    _orig_MultiPartParser_init(self, *args, max_files=max_files, **kwargs)
starlette.formparsers.MultiPartParser.__init__ = _patched_MultiPartParser_init
```

此补丁必须在 FastAPI 导入前执行，否则不生效。

### 线程安全
`live_detection.py` 中的全局变量通过 `threading.Lock()` 保护：
- `labels_lock` — 保护 `LABELS` 的并发读写
- `alerts_lock` — 保护 `alerts[]` 列表的并发修改

### nginx 反向代理配置
`deploy/nginx.conf` 包含关键代理规则：
- `/api/*` → `training-api:8000`（训练 API）
- `/annotations/images/*` → `training-api:8000`（标注图片访问）
- `/detection/*` → `detection-api:8001`（检测 API）
- `/ws/*` → `detection-api:8001/ws/*`（WebSocket，支持长连接）

前端直接访问 `/annotations/images/{id}.jpg` 时会通过 nginx 代理到后端，确保图片能正常加载。`client_max_body_size` 已设置为 1024m 以支持大文件上传。
