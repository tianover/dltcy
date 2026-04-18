# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with this repository.

## 项目概述

通用视频目标检测系统 — 使用 YOLOv8 进行视频流目标检测的计算机视觉应用。系统包含：

- **训练后端** (`training_pipeline.py`) — FastAPI + Celery + Redis 用于微调 YOLOv8 模型
- **检测后端** (`live_detection.py`) — FastAPI + WebSocket 服务器用于实时视频流推理
- **前端** (`src/`) — React 18 + Vite 5 用于数据标注和实时监控
- **数据库** — SQLite 存储于 `./data/teatheft.db`
- **存储** — MinIO (可选) 用于模型文件存储

## 命令

```bash
# 开发环境
npm run dev          # 前端 (端口 3000)
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --reload  # 检测 API
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --reload    # 训练 API

# 构建
npm run build        # 前端打包
npm run preview   # 预览打包结果
```

## 架构

### 后端通信
- **检测 API (8001)**: WebSocket 实时推送检测帧 base64 编码；REST API 管理摄像头和事件
- **训练 API (8000)**: Celery 异步任务；MinIO 存储模型文件

### 数据库表
- `categories`: 检测类别定义 (id, sort_order)
- `cameras`: 摄像头配置 (id, name, stream_url, model_path, status)
- `detections`: 检测记录 (id, camera_id, label, confidence, bbox, timestamp)
- `alerts`: 报警记录 (id, camera_id, label, confidence, timestamp)

### 运行时状态
- 摄像头通过 WebSocket 连接时加载 YOLOv8 模型
- 内存中缓存检测结果，周期性写入数据库
- 报警带冷却机制 (10秒间隔)

## 类别标签

| 标签 | 描述 |
|-----|-------------|
| object | 目标对象 |

详细操作手册见 `./docs/README.md`