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
| Python | 3.10+ |
| Node.js | 18+ |
| NVIDIA Driver | 525+ |

### 1.3 网络要求

- 开放端口: 3000, 8000, 8001, 5432, 6379, 9000
- 摄像头网络可达

---

## 2. 快速部署 (Docker)

### 2.1 克隆项目

```bash
cd /opt
git clone <repository-url> tea-theft-detection
cd tea-theft-detection
```

### 2.2 配置环境变量

```bash
cp .env.example .env
# 编辑 .env 文件
```

```bash
# .env 示例
POSTGRES_PASSWORD=your_secure_password
MINIO_ROOT_USER=minioadmin
MINIO_ROOT_PASSWORD=minioadmin_secret
REDIS_PASSWORD=redis_secret
JWT_SECRET=your_jwt_secret
```

### 2.3 启动所有服务

```bash
# 构建并启动
docker compose up -d --build

# 查看状态
docker compose ps
```

### 2.4 服务地址

| 服务 | 地址 |
|------|------|
| 前端 | http://localhost:3000 |
| 训练 API | http://localhost:8000 |
| 检测 API | http://localhost:8001 |
| PostgreSQL | localhost:5432 |
| Redis | localhost:6379 |
| MinIO | http://localhost:9000 |

---

## 3. 手动部署

### 3.1 安装依赖

```bash
# 系统依赖 (Ubuntu)
apt update
apt install -y python3.10 python3-pip git ffmpeg docker.io docker-compose

# Python 依赖
pip install -r requirements.txt

# Node 依赖
npm install
```

### 3.2 启动基础设施

```bash
# Docker 启动数据库服务
docker compose up -d postgres redis minio
```

### 3.3 启动后端

```bash
# 训练 API
uvicorn training_pipeline:app --host 0.0.0.0 --port 8000 --workers 4

# 检测 API (单 GPU)
uvicorn live_detection:app --host 0.0.0.0 --port 8001 --workers 2
```

### 3.4 启动前端

```bash
# 生产构建
npm run build

# 使用 Nginx 或
npm run preview -- --host 0.0.0.0 --port 3000
```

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

### 4.2 CUDA 容器

```bash
# 使用 NVIDIA CUDA 基础镜像
docker run --gpus all -d \
  --name tea-detection-gpu \
  -p 8001:8001 \
  -v /data:/data \
  -e CUDA_VISIBLE_DEVICES=0 \
  tea-theft-detection:latest
```

### 4.3 Docker Compose GPU 配置

```yaml
# docker-compose.yml
services:
  detection-api:
    build: .
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: 1
              capabilities: [gpu]
    environment:
      - CUDA_VISIBLE_DEVICES=0
```

---

## 5. 生产配置

### 5.1 Nginx 配置

```nginx
# /etc/nginx/sites-available/tea-detection
upstream frontend {
    server 127.0.0.1:3000;
}

upstream detection-api {
    server 127.0.0.1:8001;
}

server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://frontend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location /api {
        proxy_pass http://detection-api;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

    location /ws {
        proxy_pass http://detection-api;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
    }
}
```

### 5.2 Systemd 服务

```ini
# /etc/systemd/system/tea-detection.service
[Unit]
Description=Tea Theft Detection System
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/tea-theft-detection
ExecStart=/usr/bin/python3 -m uvicorn live_detection:app --host 0.0.0.0 --port 8001 --workers 4
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```bash
# 启用服务
systemctl daemon-reload
systemctl enable tea-detection
systemctl start tea-detection
```

### 5.3 SSL/HTTPS

```bash
# 使用 Certbot
apt install certbot python3-certbot-nginx
certbot --nginx -d your-domain.com
```

### 5.4 日志配置

```bash
# /etc/logrotate.d/tea-detection
/var/log/tea-detection.log {
    daily
    rotate 30
    compress
    delaycompress
    missingok
    notifempty
    create 0640 www-data www-data
}
```

---

## 6. 服务检查

### 6.1 检查服务状态

```bash
# Docker 状态
docker compose ps
docker compose logs -f

# 服务健康检查
curl http://localhost:8001/health
curl http://localhost:8000/health
```

### 6.2 摄像头测试

```bash
# 测试 RTSP 流
ffmpeg -i rtsp://admin:123456@192.168.1.64:554/Streaming/Channels/101 -t 5 -f null -
```

### 6.3 GPU 检测

```bash
# 测试 GPU 推理
python3 -c "from ultralytics import YOLO; m = YOLO('best.pt'); print(m.device)"
```

### 6.4 日志位置

| 服务 | 日志路径 |
|------|---------|
| 前端 | Docker stdout |
| 后端 | Docker stdout |
| PostgreSQL | /var/log/postgresql/ |
| MinIO | Docker stdout |

---

## 7. 维护

### 7.1 备份

```bash
# 数据库备份
docker compose exec postgres pg_dump -U postgres tea_detection > backup_$(date +%Y%m%d).sql

# 模型文件备份
tar -czvf models_$(date +%Y%m%d).tar.gz data/models/
```

### 7.2 更新

```bash
git pull
docker compose build
docker compose up -d
```

### 7.3 监控

```bash
# 资源使用
docker stats

# GPU 使用
watch -n 1 nvidia-smi
```

---

## 8. 故障排除

### 问题: 端口被占用

```bash
# 查找占用进程
lsof -i :8001
# 杀掉进程
kill <PID>
```

### 问题: GPU 不可用

```bash
# 检查 CUDA
nvidia-smi
# 检查 Docker GPU 支持
docker run --rm --gpus all nvidia/cuda:12.0 base nvidia-smi
```

### 问题: 数据库连接失败

```bash
# 检查 PostgreSQL
docker compose logs postgres
# 测试连接
docker compose exec postgres psql -U postgres
```

---

*文档版本: v1.0*
*最后更新: 2026-04-15*