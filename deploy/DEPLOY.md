# 通用视频目标检测系统 - 部署手册

## 目录

1. [环境要求](#1-环境要求)
2. [快速部署 (Docker)](#2-快速部署-docker)
3. [手动部署](#3-手动部署)
4. [GPU 部署](#4-gpu-部署)
5. [生产配置](#5-生产配置)
6. [服务检查](#6-服务检查)

---

## 1. 环境要求

### 1.1 硬件要求

| 类型 | 最低配置 | 推荐配置 |
|------|----------|----------|
| CPU | 4 核 | 8 核 |
| 内存 | 8 GB | 16 GB |
| 存储 | 50 GB | 100 GB SSD |
| GPU | - | NVIDIA GTX 3060+ |

### 1.2 软件要求

| 软件 | 版本 |
|------|------|
| Docker | 20.10+ |
| Docker Compose | 2.0+ |
| NVIDIA Driver | 525+ (GPU 部署) |

### 1.3 网络要求

- 开放端口: 3000, 8000, 8001, 5432, 6379, 9000, 9001
- 摄像头网络可达

---

## 2. 快速部署 (Docker)

### 2.1 克隆项目

```bash
cd /opt
git clone <repository-url> dltcy
cd dltcy
```

### 2.2 配置环境变量（可选）

环境变量可通过 `.env` 文件或 `docker-compose.yml` 中的 `${VAR:-default}` 语法设置。

```bash
# .env 示例（可选）
JWT_SECRET=your-secure-jwt-secret
JWT_ENABLED=false
```

### 2.3 构建并启动所有服务

```bash
cd deploy

# 构建镜像
docker compose build

# 启动所有服务
docker compose up -d

# 查看状态
docker compose ps
```

### 2.4 服务地址

| 服务 | 地址 | 说明 |
|------|------|------|
| 前端 | http://localhost:3000 | nginx 托管的 React 应用 |
| 训练 API | http://localhost:8000 | FastAPI + Celery |
| 检测 API | http://localhost:8001 | FastAPI + WebSocket |
| PostgreSQL | localhost:5432 | 数据库 |
| Redis | localhost:6379 | Celery broker |
| MinIO Console | http://localhost:9001 | 对象存储控制台 |

### 2.5 关闭服务

```bash
cd deploy
docker compose down      # 停止容器，保留数据卷
docker compose down -v   # 停止并删除数据卷（慎用）
```

### 2.6 重建并重启

```bash
cd deploy
docker compose build --no-cache
docker compose up -d
```

### 2.7 镜像导出与迁移

生产环境构建的镜像可导出为压缩包，便于离线部署到其他机器。

#### 导出镜像

```bash
cd deploy

# 导出所有服务镜像（包含基础镜像）
docker save -o dltcy_images.tar \
  deploy-training-api:latest \
  deploy-celery-worker:latest \
  deploy-detection-api:latest \
  deploy-frontend:latest \
  redis:7-alpine \
  postgres:16-alpine \
  minio/minio:latest

# 或压缩导出（推荐，节省传输时间）
docker save -o dltcy_images.tar \
  deploy-training-api:latest \
  deploy-celery-worker:latest \
  deploy-detection-api:latest \
  deploy-frontend:latest \
  redis:7-alpine \
  postgres:16-alpine \
  minio/minio:latest | gzip > dltcy_images.tar.gz
```

#### 导入镜像

```bash
# 解压并导入（如使用压缩版本）
gunzip -c dltcy_images.tar.gz | docker load

# 或直接导入
docker load -i dltcy_images.tar
```

#### 验证导入

```bash
docker images | grep -E "(deploy|redis|postgres|minio)"
```

---

## 3. 手动部署

### 3.1 安装依赖

```bash
# 系统依赖 (Ubuntu)
apt update
apt install -y python3.11 python3-pip git ffmpeg libgl1 libglib2.0-0

# Python 依赖
pip install -r requirements.txt

# Node 依赖
npm install
```

### 3.2 启动基础设施

```bash
# Docker 启动数据库服务
cd deploy
docker compose up -d postgres redis minio
```

### 3.3 启动后端

```bash
# 训练 API（端口 8000）
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --workers 4

# Celery Worker（需单独终端）
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1

# 检测 API（端口 8001）
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --workers 2
```

### 3.4 启动前端

```bash
# 开发模式（热重载）
npm run dev

# 生产构建 + 预览
npm run build
npm run preview -- --host 0.0.0.0 --port 3000
```

### 3.5 服务看门狗 (自动重启)

使用看门狗脚本自动监控并重启服务：

```bash
# 创建日志目录
mkdir -p logs

# 启动看门狗（会自动管理所有后端服务）
./scripts/watchdog.sh

# 停止看门狗
pkill -f watchdog.sh
```

看门狗脚本 (`scripts/watchdog.sh`) 会自动：
- 每 10 秒检查一次服务状态
- 检测到服务离线时自动重启
- 将日志写入 `logs/watchdog.log`

监控的服务：
- 训练 API (端口 8000)
- 检测 API (端口 8001)
- Celery Worker

### 3.6 环境变量

手动部署时需设置以下环境变量：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `REDIS_URL` | `redis://localhost:6379/0` | Celery broker |
| `DATA_ROOT` | `./data` | 数据存储根目录 |
| `DATABASE_URL` | `sqlite:///./data/teatheft.db` | 开发用 SQLite；生产用 PostgreSQL |
| `MINIO_ENDPOINT` | `http://localhost:9000` | MinIO 地址 |
| `MINIO_ACCESS_KEY` | `minioadmin` | MinIO 用户 |
| `MINIO_SECRET_KEY` | `minioadmin` | MinIO 密码 |
| `MINIO_BUCKET` | `models` | MinIO bucket |
| `JWT_SECRET` | `your-secret-key-change-in-production` | JWT 密钥 |
| `JWT_ENABLED` | `false` | 是否启用 JWT 认证 |

---

## 4. GPU 部署

### 4.1 NVIDIA Driver

```bash
# 检查驱动
nvidia-smi
```

输出示例:
```
+-----------------------------------------------------------------------------+
| NVIDIA-SMI 525.105.17   Driver Version: 525.105.17   CUDA Version: 12.0             |
|-------------------------------+----------------------+----------------------+
| GPU  Name        Persistence-M| Bus-Id        Disp.A | Volatile Uncorr. ECC |
| Fan  Temp  Perf  Pwr:Usage/Cap|         Memory-Usage | GPU-Util  Compute M. |
|===============================+======================+======================|
|   0  NVIDIA GeForce ...  Off  | 00000000:01:00.0 Off |                  N/A |
| 30%   45C    P8    17W / 120W|      1MiB /  8192MiB |      0%      Default |
+-------------------------------+----------------------+----------------------+
```

### 4.2 NVIDIA Container Toolkit 验证

```bash
# 检查驱动
nvidia-smi

# 验证 Docker GPU 支持
docker run --rm --gpus all nvidia/cuda:12.0-base nvidia-smi
```

### 4.3 Docker Compose GPU 配置

GPU 支持已配置在 `docker-compose.yml` 的 `celery-worker` 和 `detection-api` 服务中：

```yaml
# docker-compose.yml（已配置）
services:
  celery-worker:
    build:
      context: ..
      dockerfile: deploy/Dockerfile.backend
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]

  detection-api:
    build:
      context: ..
      dockerfile: deploy/Dockerfile.backend
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
```

> **注意**：GPU 部署需要宿主机已安装 NVIDIA Driver 和 `nvidia-container-toolkit`。无 GPU 环境需注释掉 `deploy.resources` 配置块。

---

## 5. 生产配置

### 5.1 Nginx 配置（前端 Docker 部署时）

使用 Docker 部署时，前端容器内置 nginx。外部 nginx 仅需反向代理后端 API：

```nginx
# /etc/nginx/sites-available/dltcy
upstream training_api {
    server 127.0.0.1:8000;
}

upstream detection_api {
    server 127.0.0.1:8001;
}

server {
    listen 80;
    server_name your-domain.com;

    # 前端（Docker nginx 已在 :3000）
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location /api/ {
        proxy_pass http://training_api/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location /detection/ {
        proxy_pass http://detection_api/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 86400;
    }
}
```

### 5.2 Systemd 服务

```ini
# /etc/systemd/system/dltcy-training.service
[Unit]
Description=DLCY Training API
After=network.target redis.target postgresql.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/dltcy
ExecStart=/usr/local/bin/uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --workers 4
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```ini
# /etc/systemd/system/dltcy-detection.service
[Unit]
Description=DLCY Detection API
After=network.target redis.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/dltcy
ExecStart=/usr/local/bin/uvicorn live_detection:app --host 0.0.0.0 --port 8001 --workers 2
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```bash
# 启用服务
systemctl daemon-reload
systemctl enable dltcy-training dltcy-detection
systemctl start dltcy-training dltcy-detection
```

### 5.3 SSL/HTTPS

```bash
# 使用 Certbot
apt install certbot python3-certbot-nginx
certbot --nginx -d your-domain.com
```

### 5.4 日志配置

```bash
# /etc/logrotate.d/dltcy
/var/log/dltcy/*.log {
    daily
    rotate 30
    compress
    delaycompress
    missingok
    notifempty
    create 0640 www-data www-data
}
```
```

---

## 6. 服务检查

### 6.1 检查服务状态

```bash
cd deploy

# Docker 状态
docker compose ps

# 查看所有日志
docker compose logs -f

# 查看特定服务日志
docker compose logs -f training-api
docker compose logs -f detection-api
```

### 6.2 API 健康检查

```bash
# 训练 API
curl http://localhost:8000/health

# 检测 API
curl http://localhost:8001/health
```

### 6.3 摄像头测试

```bash
# 测试 RTSP 流连通性
ffmpeg -i rtsp://admin:123456@192.168.1.64:554/Streaming/Channels/101 -t 5 -f null -
```

### 6.4 GPU 检测

```bash
# 检查 GPU 是否可用
nvidia-smi

# 测试 YOLO GPU 推理
python3 -c "from ultralytics import YOLO; m = YOLO('data/models/original/yolo11n.pt'); print(m.device)"
```

### 6.5 日志位置

| 服务 | 日志方式 |
|------|---------|
| 所有 Docker 服务 | `docker compose logs [service]` |
| PostgreSQL | `docker compose logs postgres` |
| MinIO | `docker compose logs minio` |
| 手动运行的后端 | 终端 stdout |

---

## 7. 维护

### 7.1 数据备份

```bash
cd deploy

# PostgreSQL 数据库备份
docker compose exec postgres pg_dump -U teatheft teatheft > backup_$(date +%Y%m%d).sql

# 模型文件和数据备份
tar -czvf dltcy_data_$(date +%Y%m%d).tar.gz data/

# MinIO bucket 备份（使用 mc 客户端）
mc mirror minio/models minio_backups/
```

### 7.2 更新

```bash
cd deploy
git pull
docker compose build --no-cache
docker compose up -d
```

### 7.3 监控

```bash
cd deploy

# 容器资源使用
docker stats

# GPU 使用（需 nvidia-smi）
watch -n 1 nvidia-smi

# Celery 任务队列深度
docker compose exec celery-worker celery -A training_pipeline.celery_app inspect active
```

---

## 8. 故障排除

### 8.1 端口被占用

```bash
# 查找占用进程
lsof -i :8001

# 杀掉进程
kill <PID>
```

### 8.2 GPU 不可用

```bash
# 检查 NVIDIA Driver
nvidia-smi

# 验证 Docker GPU 支持
docker run --rm --gpus all nvidia/cuda:12.0-base nvidia-smi

# 确认 nvidia-container-toolkit 已安装
dpkg -l | grep nvidia-container
```

### 8.3 数据库连接失败

```bash
cd deploy

# 检查 PostgreSQL 状态
docker compose logs postgres

# 测试连接
docker compose exec postgres psql -U teatheft -d teatheft

# 重建数据库
docker compose down -v
docker compose up -d postgres
```

### 8.4 前端无法访问

```bash
cd deploy

# 检查容器是否运行
docker compose ps frontend

# 查看前端日志
docker compose logs frontend

# 检查 nginx 配置是否正确挂载
docker compose exec frontend cat /etc/nginx/nginx.conf
```

### 8.5 MinIO 无法访问

```bash
cd deploy

# 检查 MinIO 日志
docker compose logs minio

# 访问 MinIO Console: http://localhost:9001
# 默认账号密码: minioadmin / minioadmin
```

### 8.6 训练任务立即失败 (C3k2 模块错误)

**错误信息**:
```
Can't get attribute 'C3k2' on <module 'ultralytics.nn.modules.block'
```

**原因**: ultralytics 版本与预训练模型不兼容。预训练模型使用新版 ultralytics (8.3.0+) 创建，但当前安装的是旧版本。

**解决方案**:
```bash
pip install "ultralytics>=8.3.0"
```

### 8.7 训练任务立即失败 (polars 模块错误)

**错误信息**:
```
No module named 'polars'
```

**解决方案**:
```bash
pip install polars ultralytics-thop
```

### 8.8 训练状态显示成功但模型文件未生成

**排查步骤**:

1. 检查 Celery worker 日志:
```bash
# 查看 worker 输出
ps aux | grep celery
cat /path/to/celery/output.log | grep -E "(error|succeeded|FAILED)"
```

2. 常见失败原因:
   - 依赖缺失 (参考 8.6、8.7)
   - 数据集标注文件坐标超出 [0,1] 范围
   - 磁盘空间不足
   - GPU 不可用或内存不足

3. 重新启动 Celery worker:
```bash
pkill -f "celery.*worker"
celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1
```

### 8.9 pip 安装依赖时哈希校验失败

**错误信息**:
```
ERROR: THESE PACKAGES DO NOT MATCH THE HASHES FROM THE REQUIREMENTS FILE.
```

**解决方案**: 使用 `--no-deps` 标志跳过依赖检查:
```bash
pip install --no-deps --no-cache-dir -r requirements.txt
```

### 8.10 依赖安装顺序

如果遇到各种模块缺失错误，建议按以下顺序安装核心依赖:

```bash
pip install --no-cache-dir \
  fastapi==0.111.0 \
  uvicorn==0.29.0 \
  "celery[redis]==5.3.6" \
  "ultralytics>=8.3.0" \
  opencv-python-headless==4.9.0.80 \
  pydantic==2.7.1 \
  "pydantic-core==2.18.2" \
  sqlalchemy==2.0.30 \
  boto3==1.34.0 \
  "botocore>=1.34.0,<1.35.0" \
  "s3transfer>=0.9.0,<0.10.0" \
  websockets==12.0 \
  python-multipart==0.0.9 \
  redis==5.0.4 \
  PyJWT \
  polars \
  ultralytics-thop \
  annotated-types \
  httpx \
  starlette \
  jinja2 \
  orjson \
  ujson \
  email_validator \
  fastapi-cli
```

---

*文档版本: v1.3*
*最后更新: 2026-04-19*