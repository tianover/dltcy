# 通用视频目标检测系统 - 操作手册

## 系统概述

本系统是一套基于 YOLOv11 的通用视频目标检测系统，支持数据标注、模型训练和实时监控，适用于各种视频检测场景。

### 核心功能

- **数据标注**: 图像/视频目标标注，导出 YOLO 格式
- **模型训练**: 基于 YOLOv11 的模型微调训练
- **实时监控**: RTSP/HTTP 视频流实时检测
- **离线分析**: 视频文件批量检测
- **报警检索**: 检测事件历史查询

---

## 目录

1. [快速开始](#1-快速开始)
2. [数据标注](#2-数据标注)
3. [模型训练](#3-模型训练)
4. [实时监控](#4-实时监控)
5. [Docker 部署](#5-docker-部署)
6. [API 接口](#6-api-接口)
7. [常见问题](#7-常见问题)

---

## 1. 快速开始

### 1.1 开发环境启动

需要同时运行 4 个服务：

```bash
# 终端 1: 前端 (端口 3000)
cd dltcy
npm run dev
# 访问 http://localhost:3000

# 终端 2: 训练 API (端口 8000)
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --reload

# 终端 3: 检测 API (端口 8001)
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --reload

# 终端 4: Celery Worker
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1
```

### 1.2 服务看门狗（自动重启）

```bash
mkdir -p logs
./scripts/watchdog.sh
```

### 1.3 服务端口

| 服务 | 端口 | 说明 |
|------|------|------|
| 前端 | 3000 | Web 界面（Vite 开发服务器） |
| 训练 API | 8000 | 数据集管理、模型训练 |
| 检测 API | 8001 | 实时检测、WebSocket |
| Redis | 6379 | Celery broker |
| PostgreSQL | 5432 | 数据库（Docker 部署时） |

### 1.4 前端 Tab 说明

| Tab | 功能 |
|-----|------|
| 数据标注 | 上传图片/视频，标注目标 |
| 模型训练 | 上传数据集，训练 YOLO 模型 |
| 实时监控 | 连接摄像头，实时检测 |
| 离线分析 | 批量检测视频/图片 |
| 报警检索 | 查询检测历史 |

---

## 2. 数据标注

### 2.1 功能介绍

数据标注平台用于标注图片或视频中的目标对象，导出 YOLO 格式用于模型训练。

### 2.2 操作步骤

**步骤 1: 上传文件**

1. 点击上传区域或拖放文件
2. 支持格式：图片 (jpg, png) / 视频 (mp4, mov)
3. 支持批量上传

**步骤 2: 选择文件**

1. 点击左侧文件列表选择当前文件
2. 右侧画布显示文件内容

**步骤 3: 绘制标注框**

1. 在右侧选择标注类别
2. 在画布上点击并拖动绘制矩形框

**步骤 4: 导出 YOLO**

点击 "导出 YOLO" 下载标注文件（.zip 压缩包）

### 2.3 导出格式

```
类别索引 x_center y_center width height
```

示例：
```
0 0.5 0.5 0.3 0.4
```

---

## 3. 模型训练

### 3.1 训练流程

1. **准备数据集**: 在数据标注页面导出 YOLO 格式数据集
2. **上传数据集**: 在模型训练页面上传数据集 zip 文件
3. **选择基础模型**: yolo11n/s/m/l/x 或上传自定义模型
4. **设置参数**: epochs、image_size、batch_size
5. **启动训练**: Celery 后台异步执行
6. **监控进度**: 页面实时显示训练状态
7. **下载模型**: 训练完成后下载 best.pt

### 3.2 训练参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| epochs | 100 | 训练轮数 |
| image_size | 640 | 输入图像尺寸 |
| batch_size | 16 | 批处理大小 |
| model_size | yolo11m | 基础模型大小 |

---

## 4. 实时监控

### 4.1 功能介绍

实时监控面板连接视频流，实时检测目标对象并推送报警。

### 4.2 添加视频源

1. 填写视频源 ID（如 cam-01）
2. 填写 RTSP/HTTP 流地址或视频文件 URL
3. 选择模型文件
4. 点击 "开始检测"

### 4.3 RTSP 流地址格式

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

### 4.4 WebSocket 连接

前端通过 WebSocket 接收实时检测帧：

```javascript
ws = new WebSocket('ws://localhost:8001/ws/{camera_id}')
```

---

## 5. Docker 部署

### 5.1 快速部署

```bash
cd deploy

# 构建并启动所有服务
docker compose up -d

# 查看状态
docker compose ps
```

### 5.2 环境变量配置

```bash
# .env 文件
cat > .env << EOF
POSTGRES_PASSWORD=your_secure_password
JWT_SECRET=your-secure-jwt-secret
JWT_ENABLED=false
EOF
```

---

## 6. API 接口

### 6.1 训练 API (8000)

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

### 6.2 检测 API (8001)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | /health | 健康检查 |
| POST | /cameras | 注册摄像头 |
| GET | /cameras | 列出摄像头 |
| DELETE | /cameras/{camera_id} | 删除摄像头 |
| GET | /cameras/{camera_id}/events | 检测事件 |
| WS | /ws/{camera_id} | 实时画面 WebSocket |

### 6.3 WebSocket 消息格式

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

## 7. 常见问题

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

### Q3: 训练服务显示离线？

```bash
# 检查训练 API 是否运行
curl http://localhost:8000/health

# 检查 Celery Worker
ps aux | grep celery

# 重启 Celery Worker
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1
```

### Q4: 训练任务状态很快显示完成但没有生成模型文件？

可能原因:
1. **依赖版本不兼容**: 升级 ultralytics:
   ```bash
   pip install "ultralytics>=8.3.0"
   ```
2. **缺少 polars 模块**:
   ```bash
   pip install polars ultralytics-thop
   ```
3. **Celery worker 未重启**: 升级依赖后需重启 worker

### Q5: 数据集标注被忽略？

检查标注文件 (YOLO txt) 坐标是否超出 [0,1] 范围。训练日志中会有类似警告:
```
ignoring corrupt image/label: non-normalized or out of bounds coordinates [1.014583]
```

### Q6: 训练后的模型类别索引显示异常？

训练时用户类别索引会加上 **80**（YOLO COCO 80类）再存储。解析时 `fromYolo` 会反向减去 80。如果导入第三方数据集类别数 < 80，解析会出现负数索引（已被代码修复，会回退到第一个类别）。

### Q7: 导入数据集后部分图片加载失败？

导入后的图片以服务器 URL 存储，本地拖入的图片保留原始 File 对象。导出上传时会从服务器重新下载图片重建 File 对象。如遇加载失败，检查服务器是否正常运行 `/api/uploads/` 路径可达。

### Q6: GPU 不可用？

```bash
# 检查 NVIDIA 驱动
nvidia-smi

# 验证 Docker GPU 支持
docker run --rm --gpus all nvidia/cuda:12.0-base nvidia-smi

# 确认 nvidia-container-toolkit 已安装
dpkg -l | grep nvidia-container
```

---

## 技术支持

如有问题，请检查：
1. 所有服务是否运行（前端 3000，训练 API 8000，检测 API 8001，Celery Worker）
2. 摄像头网络是否可达
3. 模型文件是否存在
4. 查看各服务日志

详细部署说明请参考: [DEPLOY.md](../deploy/DEPLOY.md)

---

*文档版本: v2.1*
*最后更新: 2026-04-25*
