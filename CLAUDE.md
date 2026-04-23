# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

通用视频目标检测系统 — 基于 YOLO (Ultralytics) 的计算机视觉应用，包含：

- **训练后端** (`training_pipeline.py`) — FastAPI + Celery + Redis 用于微调 YOLO 模型
- **检测后端** (`live_detection.py`) — FastAPI + WebSocket 用于实时视频流推理
- **前端** (`src/`) — React 18 + Vite 5，单页应用含5个Tab
- **数据库** — PostgreSQL (`docker-compose`) / SQLite（开发环境 `./data/teatheft.db`）
- **对象存储** — MinIO (可选) 用于模型文件存储

## 常用命令

```bash
# 开发环境（需同时运行前后端）
npm run dev                                        # 前端 (端口 3000，Vite proxy 会转发 /api → 8000, /detection → 8001)
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --reload  # 检测 API
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --reload  # 训练 API
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1  # Celery Worker

# 服务看门狗（自动监控并重启后端服务）
mkdir -p logs && ./scripts/watchdog.sh

# 生产构建
npm run build   # 前端打包到 dist/
npm run preview # 预览打包结果

# Docker 部署 (位于 deploy/ 目录)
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
- **训练 API (8000)**: 数据集上传与管理、Celery 异步训练任务、模型下载

### 数据库表 (SQLite)
- `cameras`: 摄像头配置 (camera_id, url, model_path)
- `alerts`: 报警记录 (id, camera_id, label, confidence, timestamp, bbox, image_path)
- `categories`: 检测类别 (id, name, color, sort_order)
- `datasets`: 数据集元数据
- `trained_models`: 训练记录

### 标注导出格式
YOLO 文本格式: `类别索引 x_center y_center width height` (归一化坐标，0-1)

### 前端 Tab 路由 (`App.jsx`)
| Tab | 组件 | 路由含义 |
|-----|------|---------|
| 数据标注 | `AnnotationPlatform` | `/` |
| 模型训练 | `TrainingPlatform` | `/training` |
| 实时监控 | `LiveDetectionDashboard` | `/detection` |
| 离线分析 | `OfflineAnalysis` | `/offline` |
| 报警检索 | `AlertHistory` | `/alerts` |

### 运行时行为
- YOLO 模型按 `model_path` 懒加载缓存于内存
- 报警冷却间隔 10 秒，同一摄像头连续报警最短间隔
- 帧采样间隔 `FRAME_SKIP=3`，每隔3帧检测一次
- 摄像头通过 WebSocket 连接时加载模型，断开时释放

### 认证机制 (`auth_middleware.py`)
- JWT 认证可通过 `JWT_ENABLED=true/false` 环境变量开启/关闭（默认关闭）
- `JWT_SECRET` 环境变量设置密钥（默认: `your-secret-key-change-in-production`）
- 认证禁用时，所有请求视为匿名用户

## Docker 部署

### 服务架构

| 服务 | 镜像/构建 | 端口 | 说明 |
|------|-----------|------|------|
| `postgres` | postgres:16-alpine | 5432 | PostgreSQL 数据库 |
| `redis` | redis:7-alpine | 6379 | Celery broker |
| `minio` | minio/minio | 9000, 9001 | S3 对象存储 |
| `training-api` | `deploy/Dockerfile.backend` | 8000 | 训练后端 FastAPI |
| `celery-worker` | `deploy/Dockerfile.backend` | - | Celery 异步训练 |
| `detection-api` | `deploy/Dockerfile.backend` | 8001 | 检测后端 FastAPI |
| `frontend` | `deploy/Dockerfile.frontend` | 3000 | React + nginx |

### 关键文件

| 文件 | 作用 |
|------|------|
| `deploy/Dockerfile.backend` | Python 后端镜像构建（python:3.11-slim + ffmpeg + OpenCV） |
| `deploy/Dockerfile.frontend` | 多阶段构建：Node 18 构建 + nginx:alpine 托管 |
| `deploy/nginx.conf` | 前端 nginx 配置：React Router + /api/ 和 /detection/ 反向代理 + WebSocket |
| `deploy/docker-compose.yml` | 所有服务编排，GPU 支持已配置 |
| `deploy/.dockerignore` | 构建时排除 node_modules、__pycache__、*.pt 等 |
| `live_detection.py` | 检测后端：WebSocket 流处理、OpenCV 帧读取、YOLO 推理 |
| `training_pipeline.py` | 训练后端：数据集管理、Celery 任务、MinIO 上传 |
| `auth_middleware.py` | 训练 API 的认证中间件 |
| `scripts/watchdog.sh` | 服务看门狗脚本，自动监控并重启后端服务 |
| `src/App.jsx` | 前端根组件，Tab 导航，健康状态轮询 |
| `src/components/` | 5个主要功能组件 |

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
