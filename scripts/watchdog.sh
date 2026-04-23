#!/bin/bash
# 服务看门狗脚本 - 自动监控并重启训练和检测服务

LOG_DIR="./scripts/logs"
LOG_FILE="$LOG_DIR/watchdog.log"
mkdir -p "$LOG_DIR"

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOG_FILE"
}

check_and_restart_api() {
    local name=$1
    local port=$2
    local cmd=$3

    if lsof -i :$port > /dev/null 2>&1; then
        return 0  # 端口被占用，服务运行中
    fi

    log "⚠️ $name 未运行，正在重启..."
    $cmd >> "$LOG_FILE" 2>&1 &
    log "✅ $name 已启动 (PID: $!)"
}

# 清理之前的进程
cleanup() {
    log "正在清理旧进程..."
    pkill -f "training_pipeline" 2>/dev/null
    pkill -f "live_detection" 2>/dev/null
    pkill -f "celery.*worker" 2>/dev/null
    sleep 2
}

# 获取 Python 和 uvicorn 路径
get_python_path() {
    if command -v python3 &> /dev/null; then
        echo "python3"
    elif command -v python &> /dev/null; then
        echo "python"
    else
        echo "python3"
    fi
}

# 主循环
main() {
    log "🐕 看门狗服务启动"
    cleanup

    PYTHON_CMD=$(get_python_path)

    while true; do
        # 检查训练 API (端口 8000)
        check_and_restart_api "训练 API (8000)" 8000 "$PYTHON_CMD -m uvicorn training_pipeline:app --host 0.0.0.0 --port 8000"

        # 检查检测 API (端口 8001)
        check_and_restart_api "检测 API (8001)" 8001 "$PYTHON_CMD -m uvicorn live_detection:app --host 0.0.0.0 --port 8001"

        # 检查 Celery Worker
        if ! pgrep -f "celery.*worker" > /dev/null 2>&1; then
            log "⚠️ Celery Worker 未运行，正在重启..."
            $PYTHON_CMD -m celery -A training_pipeline.celery_app worker --loglevel=info --concurrency=1 >> "$LOG_FILE" 2>&1 &
            log "✅ Celery Worker 已启动 (PID: $!)"
        fi

        sleep 10  # 每 10 秒检查一次
    done
}

main
