# 通用视频目标检测系统 - 操作手册

## 系统概述

本系统是一套基于 YOLO v11 的通用视频目标检测系统，支持数据标注和实时监控。适用于各种视频检测场景。

---

## 目录

1. [快速开始](#1-快速开始)
2. [数据标注](#2-数据标注)
3. [实时监控](#3-实时监控)
4. [API 接口](#4-api-接口)
5. [常见问题](#5-常见问题)

---

## 1. 快速开始

### 1.1 启动服务

```bash
# 启动前端 (端口 3000)
cd dltcy
npm run dev
# 访问 http://localhost:3000

# 启动后端 API
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --reload
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --reload
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1

```

### 1.2 服务端口

| 服务 | 端口 | 说明 |
|------|------|------|
| 前端 | 3000 | Web 界面 |
| 训练 API | 8000 | 训练相关 |
| 检测 API | 8001 | 实时检测 |

---

## 2. 数据标注

### 2.1 功能介绍

数据标注平台用于标注图片或视频中的目标对象，导出 YOLO 格式用于模型训练。

### 2.2 标注类别

| 类别 | 说明 | 颜色 |
|------|------|------|
| object | 目标对象 | 青色 |

### 2.3 操作步骤

**步骤 1: 上传文件**

1. 点击上传区域或拖放文件
2. 支持格式：图片 (jpg, png) / 视频 (mp4, mov)
3. 可一次上传多个文件

**步骤 2: 选择文件**

1. 点击左侧文件列表选择当前文件
2. 右侧画布显示文件内容

**步骤 3: 绘制标注框**

1. 在右侧选择标注类别
2. 在画布上点击并拖动绘制矩形框
3. 框选目标区域

**步骤 4: 管理标注**

- 悬停标注框显示删除按钮
- 右侧列表可查看/删除所有标注
- 点击 "导出 YOLO" 导出标注文件

### 2.4 导出格式

导出为 YOLO 文本格式，每行一个目标：

```
类别索引 x_center y_center width height
```

示例：
```
0 0.5 0.5 0.3 0.4
2 0.2 0.3 0.15 0.2
```

---

## 3. 实时监控

### 3.1 功能介绍

实时监控面板连接视频流，实时检测目标对象。

### 3.2 添加视频源

1. 填写视频源 ID（如 cam-01）
2. 填写 RTSP/HTTP 流地址或视频文件URL
3. 选择模型文件（默认 best.pt）
4. 点击 "开始检测"

### 3.3 RTSP 流地址格式

```bash
# 海康威视
rtsp://admin:123456@192.168.1.64:554/Streaming/Channels/101

# 大华
rtsp://admin:admin@192.168.1.64:554/cam/realmonitor?channel=1&subtype=0

# RTSP over HTTP
rtsp://192.168.1.64:554/live/ch00_0

# HTTP 流
http://192.168.1.64:8080/video
```

### 3.4 检测类别

| 类别 | 说明 |
|------|------|
| object | 目标对象 |

### 3.5 界面说明

- **绿色圆点**: 视频源在线
- **红色圆点**: 视频源离线
- **当前帧**: 实时检测结果
- **检测记录**: 历史检测列表

---

## 4. API 接口

### 4.1 训练 API (端口 8000)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | /health | 健康检查 |
| POST | /datasets/upload | 上传数据集 |
| GET | /datasets | 列出数据集 |
| DELETE | /datasets/{id} | 删除数据集 |
| POST | /train | 启动训练 |
| GET | /train/{task_id} | 查询训练状态 |
| GET | /models | 列出模型 |
| GET | /models/{id}/download | 下载模型 |

### 4.2 检测 API (端口 8001)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | /health | 健康检查 |
| POST | /cameras | 注册摄像头 |
| DELETE | /cameras/{camera_id} | 删除摄像头 |
| GET | /cameras | 列出摄像头 |
| GET | /cameras/{camera_id}/events | 检测事件 |
| WS | /ws/{camera_id} | 实时画面 WebSocket |

### 4.3 WebSocket 消息格式

**发送 (客户端)**:
```json
{"type": "ping"}
```

**接收 (服务器)**:
```json
{
  "type": "frame",
  "jpeg_b64": "...",
  "detections": [
    {"label": "object", "confidence": 0.92, "bbox": [x, y, w, h]}
  ],
  "stats": {"fps": 25, "detections": 3},
  "alerts": [
    {"id": "uuid", "label": "object", "confidence": 0.92, "timestamp": 1234567890}
  ]
}
```

---

## 5. 常见问题

### Q1: 前端无法访问？

```bash
# 检查端口是否被占用
lsof -i :3000

# 重新启动
npm run dev
```

### Q2: 摄像头连接失败？

1. 检查 RTSP 地址是否正确
2. 检查网络连通性
3. 检查摄像头账号密码
4. 确认摄像头已开启 RTSP 服务

### Q3: 检测不到画面？

1. 检查浏览器是否支持 WebSocket
2. 检查防火墙设置
3. 查看浏览器控制台错误信息

### Q4: 模型文件在哪？

模型文件 (best.pt) 需要通过训练 API 生成，或从 MinIO 下载。

### Q5: 如何停止检测？

点击摄像头卡片右上角的 × 按钮，或刷新页面。

### Q6: 训练任务状态很快显示完成但没有生成模型文件？

可能原因:
1. **依赖版本不兼容**: ultralytics 版本与预训练模型不匹配，升级到 8.3.0+:
   ```bash
   pip install "ultralytics>=8.3.0"
   ```
2. **缺少 polars 模块**: 安装缺失的依赖:
   ```bash
   pip install polars ultralytics-thop
   ```
3. **Celery worker 未重启**: 升级依赖后需重启:
   ```bash
   pkill -f "celery.*worker"
   celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1
   ```

### Q7: 数据集标注被忽略？

检查标注文件 (YOLO txt) 坐标是否超出 [0,1] 范围。训练日志中会有类似警告:
```
ignoring corrupt image/label: non-normalized or out of bounds coordinates [1.014583]
```

---

## 技术支持

如有问题，请检查：
1. 后端服务是否运行 (端口 8001)
2. 摄像头网络是否可达
3. 模型文件是否存在

---

*文档版本: v1.1*
*最后更新: 2026-04-19*