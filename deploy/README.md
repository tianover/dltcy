# 通用视频目标检测系统 - Docker 部署指南

## 目录结构

```
deploy/
├── docker-compose.yml      # Docker Compose 配置
├── Dockerfile.backend      # 后端 Python 服务镜像
├── Dockerfile.frontend     # 前端 React + Nginx 镜像
├── nginx.conf              # Nginx 反向代理配置
├── .env.example            # 环境变量配置示例
└── README.md               # 部署文档（本文件）
```

## 快速开始

### 1. 前置要求

- Docker >= 20.10
- Docker Compose >= 2.0
- 系统内存 >= 8GB（推荐 16GB）
- 磁盘空间 >= 20GB

### 2. 配置环境变量

```bash
cd deploy
cp .env.example .env
# Set POSTGRES_PASSWORD, JWT_SECRET (at least 32 random characters),
# and JWT_PASSWORD (at least 12 characters) in .env before starting.
```

Docker Compose enables the single-admin login by default. The frontend and both
APIs share the JWT cookie; use the configured `JWT_USERNAME` and `JWT_PASSWORD`
to sign in. Set `JWT_COOKIE_SECURE=true` when serving the site over HTTPS.
Development runs outside Compose with JWT disabled unless `JWT_ENABLED=true` is
explicitly set.

### 3. 构建并启动所有服务

```bash
cd deploy
docker compose build
docker compose up -d
```

### 4. 验证服务状态

```bash
docker compose ps
```

访问 http://localhost:3000 查看前端界面。

## 服务架构

| 服务 | 端口 | 说明 |
|------|------|------|
| `postgres` | 5432 | PostgreSQL 15 数据库 |
| `redis` | 6379 | Redis 7 消息队列 |
| `training-api` | 8000 | 训练后端 FastAPI |
| `celery-worker` | - | Celery 异步训练任务 |
| `detection-api` | 8001 | 检测后端 FastAPI + WebSocket |
| `frontend` | 3000 | React + Nginx 前端 |

## 国内镜像源配置

本部署方案默认使用国内镜像源加速：

### Python pip 镜像
- 阿里云镜像: `https://mirrors.aliyun.com/pypi/simple/`
- 配置在 `Dockerfile.backend` 中

### npm 镜像
- 阿里云镜像: `https://registry.npmmirror.com`
- 配置在 `Dockerfile.frontend` 中

### Docker 镜像（可选）
如需使用国内 Docker 镜像加速，需配置 Docker daemon：

```json
{
  "registry-mirrors": [
    "https://docker.mirrors.ustc.edu.cn",
    "https://hub-mirror.c.163.com"
  ]
}
```

## GPU 加速支持

如需在训练和检测时启用 GPU 加速（NVIDIA GPU）：

1. 安装 NVIDIA Container Toolkit
2. 修改 `docker-compose.yml` 中的后端服务配置：

```yaml
training-api:
  # ... 其他配置 ...
  deploy:
    resources:
      reservations:
        devices:
          - driver: nvidia
            count: 1
            capabilities: [gpu]
```

## 数据持久化

部署时创建了以下 Docker 命名卷：

| 卷名 | 用途 |
|------|------|
| `postgres_data` | PostgreSQL 数据文件 |
| `redis_data` | Redis 持久化数据 |

本地数据目录 `data/` 通过挂载映射到容器内 `/app/data`。

训练 API 和检测 API 共用 `DATABASE_URL` 指向的 PostgreSQL，因此类别、摄像头和报警记录使用同一数据库。旧版本保存在 `data/teatheft.db` 的摄像头/报警记录不会自动迁移；升级前请先备份并按需迁移这些记录。

## 常用操作

### 查看日志

```bash
# 所有服务日志
docker compose logs -f

# 指定服务日志
docker compose logs -f training-api
docker compose logs -f celery-worker
docker compose logs -f detection-api
```

### 重启服务

```bash
docker compose restart
# 或指定服务
docker compose restart training-api
```

### 停止服务

```bash
docker compose down
```

### 清理数据（重置）

```bash
# 停止并删除容器和数据卷
docker compose down -v

# 重新构建启动
docker compose build
docker compose up -d
```

## 健康检查

各服务健康检查配置：

- `training-api`: HTTP GET `http://localhost:8000/health`
- `detection-api`: HTTP GET `http://localhost:8001/health`
- `postgres`: `pg_isready` 命令
- `redis`: `redis-cli ping` 命令

## 网络连接

前端通过 Nginx 反向代理访问后端 API：

- `/api/*` → `training-api:8000`
- `/detection/*` → `detection-api:8001`
- `/ws/*` → `detection-api:8001/ws/` (WebSocket)
- `/annotations/images/*` → `training-api:8000`

## 故障排查

### 服务无法启动

```bash
# 查看具体服务日志
docker compose logs <service_name>

# 检查容器状态
docker compose ps
```

### 数据库连接失败

等待 postgres 服务完全启动后再启动其他服务：
```bash
docker compose up -d postgres
sleep 10
docker compose up -d
```

### 前端无法访问 API

确认 training-api 和 detection-api 已正常运行：
```bash
curl http://localhost:8000/health
curl http://localhost:8001/health
```

## 生产环境建议

1. **设置强凭据**：配置唯一的 PostgreSQL 密码、JWT 密钥和管理员密码；不要提交 `.env`
2. **配置 HTTPS**：在前端 Nginx 前加一层反向代理（如 Caddy），并设置 `JWT_COOKIE_SECURE=true`
3. **限制跨域来源**：按需设置 `CORS_ORIGINS`，默认仅允许本机前端来源
4. **数据备份**：定期备份 `postgres_data`、`redis_data` 和挂载的数据目录
5. **资源限制与日志**：按实际负载限制 CPU/内存并配置日志收集