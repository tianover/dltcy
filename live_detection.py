"""
通用视频目标检测系统 - 实时视频流检测后端

功能说明：
    - 通过 WebSocket 接收 RTSP/HTTP 视频流
    - 使用 YOLOv8 模型进行目标检测
    - 实时推送检测结果到前端
    - 存储检测历史记录供查询

依赖安装：
    pip install fastapi uvicorn ultralytics opencv-python-headless websockets

启动命令：
    uvicorn live_detection:app --host 0.0.0.0 --port 8001 --reload
"""

from __future__ import annotations

import os            # 操作系统接口
import asyncio           # 异步IO
import base64           # Base64编码
import json            # JSON处理
import time             # 时间处理
import uuid             # 生成唯一ID
import threading        # 线程锁
import re
from datetime import datetime  # 日期时间
from pathlib import Path  # 路径处理
from typing import Any, Dict, List, Optional  # 类型注解

import cv2              # OpenCV图像处理
import numpy as np       # 数值计算
import jwt
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Query, UploadFile, File, Body  # FastAPI
from fastapi.middleware.cors import CORSMiddleware  # CORS中间件
from fastapi.responses import Response, JSONResponse  # 响应对象
from fastapi.staticfiles import StaticFiles  # 静态文件服务
from pydantic import BaseModel  # 数据模型
from sqlalchemy import (
    Column,
    Float,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    create_engine,
    text,
)

from auth_middleware import (
    AUTH_COOKIE_NAME,
    JWTAuthenticationMiddleware,
    decode_token,
    get_auth_config,
)

# ==================== 系统配置 ====================

# 检测类别定义（默认值，如果数据库无法连接则使用）- YOLOv8n COCO 80 类
# MERGE_DEFAULT_LABELS: 是否将默认标签与数据库标签合并（True=合并，False=仅使用数据库标签）
MERGE_DEFAULT_LABELS = True
DEFAULT_LABELS = [
    "人", "自行车", "汽车", "摩托车", "飞机", "公交车", "火车", "卡车", "船",
    "红绿灯", "消防栓", "停车标志", "停车收费表", "长凳", "鸟", "猫",
    "狗", "马", "羊", "牛", "大象", "熊", "斑马", "长颈鹿", "背包",
    "雨伞", "手提包", "领带", "行李箱", "飞盘", "滑雪板", "单板滑雪板", "运动球",
    "风筝", "棒球棒", "棒球手套", "滑板", "冲浪板", "网球拍",
    "瓶子", "酒杯", "杯子", "叉子", "刀子", "勺子", "碗", "香蕉", "苹果",
    "三明治", "橙子", "西兰花", "胡萝卜", "热狗", "披萨", "甜甜圈", "蛋糕", "椅子",
    "沙发", "盆栽", "床", "餐桌", "马桶", "电视", "笔记本电脑", "鼠标",
    "遥控器", "键盘", "手机", "微波炉", "烤箱", "烤面包机", "水槽", "冰箱",
    "书", "时钟", "花瓶", "剪刀", "泰迪熊", "吹风机", "牙刷"
]

# 报警冷却时间（秒）：同一摄像头连续报警的最短间隔
ALERT_COOLDOWN_SEC = 10

# 帧采样间隔：每隔N帧执行一次检测（节省计算资源）
FRAME_SKIP = 3

# JPEG压缩质量：1-100，数值越大质量越好但文件越大
JPEG_QUALITY = 50

# 推理图像大小：YOLOv8输入图像尺寸
INFER_SIZE = 640

# 报警历史最大存储数量：超出时删除最早的记录
MAX_ALERTS = 10000

# 模型路径配置
# 项目数据根目录
_DATA_ROOT = Path(os.getenv("DATA_ROOT", "./data"))
DEFAULT_MODEL_PATH = str(_DATA_ROOT / "models" / "original" / "yolo11n.pt")

# YOLO11 原始80类名称（用于双模型方案）
ORIGINAL_CLASSES = [
    'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat', 'traffic light',
    'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat', 'dog', 'horse', 'sheep', 'cow',
    'elephant', 'bear', 'zebra', 'giraffe', 'backpack', 'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee',
    'skis', 'snowboard', 'sports ball', 'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket', 'bottle',
    'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple', 'sandwich', 'orange',
    'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake', 'chair', 'couch', 'potted plant', 'bed',
    'dining table', 'toilet', 'tv', 'laptop', 'mouse', 'remote', 'keyboard', 'cell phone', 'microwave', 'oven',
    'toaster', 'sink', 'refrigerator', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair drier', 'toothbrush'
]

# ==================== FastAPI应用初始化 ====================

app = FastAPI(
    title="通用视频目标检测系统 - 实时检测API",
    version="1.0.0",
    description="实时视频流目标检测系统"
)
app.add_middleware(JWTAuthenticationMiddleware)

# 添加CORS中间件，允许跨域请求
_cors_origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000",
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],             # 允许所有HTTP方法
    allow_headers=["*"],           # 允许所有HTTP头
)

# 创建报警图片目录
alert_images_dir = Path("./data/alert_images")
alert_images_dir.mkdir(parents=True, exist_ok=True)

# 挂载静态文件服务，用于提供报警图片访问
app.mount("/data/alert_images", StaticFiles(directory=str(alert_images_dir)), name="alert_images")

# ==================== 数据库连接和摄像头加载 ====================

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./data/teatheft.db")
engine = create_engine(DATABASE_URL, pool_pre_ping=True)
db_metadata = MetaData()

Table(
    "cameras",
    db_metadata,
    Column("camera_id", String, primary_key=True),
    Column("url", Text, nullable=False),
    Column("model_path", Text, nullable=False, server_default="yolo11n.pt"),
    Column("created_at", Integer),
)
Table(
    "alerts",
    db_metadata,
    Column("id", String, primary_key=True),
    Column("camera_id", String, nullable=False),
    Column("label", String, nullable=False),
    Column("confidence", Float, nullable=False),
    Column("timestamp", Integer, nullable=False),
    Column("bbox", Text),
    Column("image_path", Text),
)
Index("idx_alerts_camera_id", db_metadata.tables["alerts"].c.camera_id)
Index("idx_alerts_timestamp", db_metadata.tables["alerts"].c.timestamp)
Index("idx_alerts_label", db_metadata.tables["alerts"].c.label)
Table(
    "categories",
    db_metadata,
    Column("id", String, primary_key=True),
    Column("name", String),
    Column("color", String),
    Column("sort_order", Integer, default=0),
    Column("created_at", Float),
)
db_metadata.create_all(bind=engine)


class DatabaseCursor:
    def __init__(self, connection):
        self.connection = connection
        self.result = None

    def execute(self, query, params=()):
        params = tuple(params)
        parameter_names = iter(range(len(params)))
        query = re.sub(r"\?", lambda _: f":p{next(parameter_names)}", query)
        values = {f"p{i}": value for i, value in enumerate(params)}
        self.result = self.connection.execute(text(query), values)
        return self

    def fetchone(self):
        return self.result.fetchone()

    def fetchall(self):
        return self.result.fetchall()


class DatabaseConnection:
    def __init__(self):
        self.connection = engine.connect()

    def cursor(self):
        return DatabaseCursor(self.connection)

    def commit(self):
        self.connection.commit()

    def close(self):
        self.connection.close()


def connect_db():
    return DatabaseConnection()

def init_cameras_table():
    """初始化 cameras 表"""
    db_metadata.create_all(bind=engine, tables=[db_metadata.tables["cameras"]])

def init_alerts_table():
    """初始化 alerts 表"""
    db_metadata.create_all(bind=engine, tables=[db_metadata.tables["alerts"]])

# ==================== 数据模型定义 ====================

class Camera(BaseModel):
    """摄像头配置模型"""
    camera_id: str           # 摄像头唯一标识
    url: str               # RTSP/HTTP视频流地址
    model_path: str = "yolo11n.pt"  # 使用的模型文件路径

class Alert(BaseModel):
    """报警记录模型"""
    id: str               # 报警唯一ID
    camera_id: str        # 触发报警的摄像头ID
    label: str            # 检测到的类别
    confidence: float    # 置信度（0-1）
    timestamp: int       # 时间戳（Unix时间）
    bbox: Optional[List[float]] = None  # 边界框坐标 [x1,y1,x2,y2]
    image_path: Optional[str] = None  # 报警图片路径

# ==================== 启动时加载摄像头 ====================

def load_cameras_from_db():
    """从数据库加载摄像头配置"""
    try:
        conn = connect_db()
        cursor = conn.cursor()
        cursor.execute("SELECT camera_id, url, model_path FROM cameras")
        rows = cursor.fetchall()
        conn.close()
        result = {}
        for row in rows:
            result[row[0]] = Camera(camera_id=row[0], url=row[1], model_path=row[2])
        return result
    except Exception as e:
        print(f"加载摄像头失败: {e}")
        return {}

def save_camera_to_db(camera: Camera):
    """保存摄像头到数据库"""
    conn = connect_db()
    cursor = conn.cursor()
    cursor.execute(
        """INSERT INTO cameras (camera_id, url, model_path) VALUES (?, ?, ?)
           ON CONFLICT (camera_id) DO UPDATE SET url = excluded.url, model_path = excluded.model_path""",
        (camera.camera_id, camera.url, camera.model_path)
    )
    conn.commit()
    conn.close()

def delete_camera_from_db(camera_id: str):
    """从数据库删除摄像头"""
    conn = connect_db()
    cursor = conn.cursor()
    cursor.execute("DELETE FROM cameras WHERE camera_id = ?", (camera_id,))
    conn.commit()
    conn.close()

# 启动时初始化表和加载摄像头
init_cameras_table()
init_alerts_table()
cameras = load_cameras_from_db()
print(f"已加载 {len(cameras)} 个摄像头配置")


def load_categories():
    """从数据库加载类别配置"""
    try:
        conn = connect_db()
        cursor = conn.cursor()

        # 读取类别
        cursor.execute("SELECT id FROM categories ORDER BY sort_order")
        labels = [row[0] for row in cursor.fetchall()]

        conn.close()

        if labels:
            if MERGE_DEFAULT_LABELS:
                # 合并默认标签与数据库标签，去重保持顺序
                combined = list(DEFAULT_LABELS)
                for label in labels:
                    if label not in combined:
                        combined.append(label)
                return combined
            return labels
        return DEFAULT_LABELS
    except Exception as e:
        print(f"加载类别失败: {e}")
        return DEFAULT_LABELS

# 启动时加载类别
LABELS = load_categories()
labels_lock = threading.Lock()  # 保护 LABELS 的线程锁


@app.get("/categories")
async def get_categories():
    """获取当前类别列表"""
    return {"labels": LABELS}


@app.post("/categories/reload")
async def reload_categories():
    """重新加载类别配置"""
    global LABELS
    with labels_lock:
        LABELS = load_categories()
    return {"message": "类别已重新加载", "labels": LABELS}


@app.post("/categories/set-merge")
async def set_merge_labels(enabled: bool = Body(...)):
    """设置是否合并默认标签"""
    global LABELS, MERGE_DEFAULT_LABELS
    with labels_lock:
        MERGE_DEFAULT_LABELS = enabled
        LABELS = load_categories()
    return {"message": f"全量识别已{'开启' if enabled else '关闭'}", "labels": LABELS}


# ==================== 全局存储 ====================

# 未使用的流存储（保留接口）
streams: Dict[str, asyncio.StreamReader] = {}

# 报警历史列表：按时间顺序存储
alerts: List[Alert] = []
alerts_lock = threading.Lock()  # 保护 alerts 列表的线程锁

# YOLO模型对象：��例模式
models: Dict[str, Any] = {}

# ==================== 模型加载 ====================

def get_model(model_path: str = None):
    """
    获取YOLO模型（延迟加载，按路径缓存）

    Args:
        model_path: 模型文件路径，默认使用环境变量或默认模型

    Returns:
        YOLO模型对象，如果加载失败返回None
    """
    global models
    # 获取模型路径
    if model_path is None:
        model_path = os.getenv("MODEL_PATH", str(DEFAULT_MODEL_PATH))

    # 路径转换逻辑：
    # 1. 绝对路径保持不变
    # 2. 相对路径 "runs/detect/" 开头的是训练模型路径，相对于项目根目录
    # 3. 只有文件名（如 "yolo11n.pt"）的才是预训练模型，转换到 data/models/original/
    if model_path and not os.path.isabs(model_path):
        if model_path.startswith('runs/'):
            # 训练模型路径，保持不变（相对于项目根目录）
            pass
        elif '/' not in model_path and '\\' not in model_path:
            # 预训练模型文件名，转换到 data/models/original/
            model_path = str(_DATA_ROOT / "models" / "original" / model_path)

    # 已加载则直接返回
    if model_path in models:
        return models[model_path]

    try:
        import torch
        import ultralytics.nn.tasks

        # 保存原始torch.load并修复PyTorch 2.6兼容性问题
        _original_torch_load = torch.load
        def _patched_load(*args, **kwargs):
            kwargs.setdefault('weights_only', False)
            return _original_torch_load(*args, **kwargs)
        torch.load = _patched_load
        # 添加ultralytics安全全局
        try:
            torch.serialization.add_safe_globals([ultralytics.nn.tasks.DetectionModel])
        except:
            pass

        from ultralytics import YOLO
        # 加载模型文件
        model = YOLO(model_path)
        print(f"模型加载成功: {model_path}")
        # 缓存模型
        models[model_path] = model
        return model
    except Exception as e:
        # 模型文件不存在时返回None，此时只进行视频流推送不做检测
        print(f"警告: 无法加载模型 - {e}")
        print("将仅推送视频流，不进行目标检测")
    return None

# ==================== 报警管理 ====================

def save_alert_image(frame: np.ndarray, bbox: List[float], camera_id: str, alert_id: str) -> Optional[str]:
    """
    保存报警图片到本地

    Args:
        frame: OpenCV视频帧
        bbox: 检测框坐标 [x1,y1,x2,y2]
        camera_id: 摄像头ID
        alert_id: 报警ID

    Returns:
        保存的图片路径，失败返回None
    """
    try:
        save_dir = Path("./data/alert_images")
        save_dir.mkdir(parents=True, exist_ok=True)

        # 绘制检测框
        x1, y1, x2, y2 = map(int, bbox)
        cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 0, 255), 2)

        # 保存图片
        filename = f"{camera_id}_{alert_id}_{int(time.time())}.jpg"
        filepath = save_dir / filename
        cv2.imwrite(str(filepath), frame, [cv2.IMWRITE_JPEG_QUALITY, 80])

        # 返回相对路径（用于API返回）
        return f"/data/alert_images/{filename}"
    except Exception as e:
        print(f"保存报警图片失败: {e}")
        return None


def add_alert(camera_id: str, label: str, confidence: float, bbox: List[float] = None, frame: np.ndarray = None):
    """
    添加报警到历史记录

    Args:
        camera_id: 摄像头ID
        label: 检测类别
        confidence: 置信度
        bbox: 边界框坐标
        frame: OpenCV视频帧（用于保存报警图片）

    Returns:
        Alert对象
    """
    alert_id = str(uuid.uuid4())
    timestamp = int(time.time())

    # 保存报警图片
    image_path = None
    if frame is not None and bbox is not None:
        image_path = save_alert_image(frame.copy(), bbox, camera_id, alert_id)

    alert = Alert(
        id=alert_id,
        camera_id=camera_id,
        label=label,
        confidence=confidence,
        timestamp=timestamp,
        bbox=bbox,
        image_path=image_path,
    )

    # 写入数据库
    try:
        conn = connect_db()
        cursor = conn.cursor()
        cursor.execute(
            "INSERT INTO alerts (id, camera_id, label, confidence, timestamp, bbox, image_path) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (alert.id, alert.camera_id, alert.label, alert.confidence, alert.timestamp, json.dumps(bbox) if bbox else None, image_path)
        )
        conn.commit()
        conn.close()
    except Exception as e:
        print(f"保存报警到数据库失败: {e}")

    with alerts_lock:
        alerts.append(alert)

        # 超出最大数量时删除旧记录
        if len(alerts) > MAX_ALERTS:
            alerts[:] = alerts[-MAX_ALERTS:]

    return alert

# ==================== 目标检测 ====================

def detect_objects(frame: np.ndarray, model_path: str = None) -> list:
    """
    使用YOLOv8模型检测目标

    Args:
        frame: OpenCV读取的视频帧（BGR格式）
        model_path: 模型文件路径，默认使用环境变量

    Returns:
        检测结果列表，每项包含：
        - label: 检测类别
        - confidence: 置信度
        - bbox: 边界框坐标 [x1,y1,x2,y2]
    """
    # 获取主模型（用户训练的模型）
    main_model = get_model(model_path)
    if main_model is None:
        return []  # 无模型时返回空结果

    detections = []

    # 判断是否是自定义模型：类别数 > 80（80原始类 + 用户自定义类）
    # 不能仅靠路径判断，训练模型可能保存在 data/models/ 或 runs/detect/ 下
    try:
        num_classes = len(main_model.names) if main_model.names else 0
    except TypeError:
        num_classes = len(list(main_model.names)) if main_model.names else 0
    is_custom_model = num_classes > len(ORIGINAL_CLASSES)

    # 如果是自定义模型，且全量识别开启（MERGE_DEFAULT_LABELS=True），则同时使用原版模型检测原80类
    if is_custom_model and MERGE_DEFAULT_LABELS:
        # 获取原版 YOLO11n 模型
        original_model_path = str(_DATA_ROOT / "models" / "original" / "yolo11n.pt")
        original_model = get_model(original_model_path)

        if original_model is not None:
            # 用原版模型检测（置信度阈值稍低以检测更多物体）
            results_orig = original_model(frame, imgsz=INFER_SIZE, conf=0.3, verbose=False)
            for r in results_orig:
                boxes = r.boxes
                for i in range(len(boxes)):
                    box = boxes[i]
                    cls_id = int(box.cls[0])       # 原版模型类别 0-79
                    conf = float(box.conf[0])
                    xyxy = box.xyxy[0].tolist()
                    detections.append({
                        "label": ORIGINAL_CLASSES[cls_id],  # 原80类名称
                        "confidence": conf,
                        "bbox": xyxy,
                    })

        # 获取用户自定义模型的检测结果
        results_main = main_model(frame, imgsz=INFER_SIZE, conf=0.3, verbose=False)
        for r in results_main:
            boxes = r.boxes
            for i in range(len(boxes)):
                box = boxes[i]
                cls_id = int(box.cls[0])         # 用户模型类别 0, 1, 2...
                conf = float(box.conf[0])
                xyxy = box.xyxy[0].tolist()
                # 使用模型的 names 获取类别名称，如果没有则使用 "user_obj_{cls_id}"
                label = main_model.names.get(cls_id, f"user_obj_{cls_id}")
                detections.append({
                    "label": label,
                    "confidence": conf,
                    "bbox": xyxy,
                })
    else:
        # 使用原版模型检测
        results = main_model(frame, imgsz=INFER_SIZE, conf=0.5, verbose=False)
        for r in results:
            boxes = r.boxes
            for i in range(len(boxes)):
                box = boxes[i]
                cls_id = int(box.cls[0])
                conf = float(box.conf[0])
                xyxy = box.xyxy[0].tolist()
                detections.append({
                    "label": ORIGINAL_CLASSES[cls_id] if cls_id < len(ORIGINAL_CLASSES) else "unknown",
                    "confidence": conf,
                    "bbox": xyxy,
                })

    return detections

def encode_frame(frame: np.ndarray) -> str:
    """
    将OpenCV帧编码为Base64字符串（用于WebSocket传输）

    Args:
        frame: OpenCV读取的视频帧

    Returns:
        Base64编码的JPEG图像字符串
    """
    h, w = frame.shape[:2]

    # 缩放图像以减小传输体积
    scale = min(640 / w, 480 / h, 1)
    if scale < 1:
        frame = cv2.resize(frame, (int(w * scale), int(h * scale)))

    # 编码为JPEG
    _, jpeg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, JPEG_QUALITY])
    return base64.b64encode(jpeg.tobytes()).decode()

# ==================== API端点 ====================

@app.get("/")
async def root():
    """根路径，返回服务状态"""
    return {"status": "ok", "service": "通用视频目标检测系统 - 实时检测"}

@app.get("/health")
async def health():
    """健康检查端点 - 返回详细服务状态"""
    # 检查 GPU 状态
    gpu_status = {"available": False, "memory_total": 0, "memory_used": 0}
    try:
        import torch
        if torch.cuda.is_available():
            gpu_status["available"] = True
            gpu_status["memory_total"] = torch.cuda.get_device_properties(0).total_memory if torch.cuda.device_count() > 0 else 0
            gpu_status["memory_used"] = torch.cuda.memory_allocated(0) if torch.cuda.device_count() > 0 else 0
    except:
        pass

    # 检查模型加载状态
    model_status = {"loaded_count": len(models), "models": []}
    for path, model in models.items():
        model_status["models"].append({
            "path": path,
            "loaded": model is not None
        })

    # 检查摄像头连接状态（WebSocket 连接数，无法直接获取）
    camera_status = {"total": len(cameras), "connected": 0}

    # 判断整体状态
    status = "healthy"
    if gpu_status["available"] and gpu_status["memory_used"] / max(gpu_status["memory_total"], 1) > 0.9:
        status = "degraded"  # GPU 内存接近耗尽
    # 注意：模型按需加载，没有预加载模型不代表服务不可用

    return {
        "status": status,
        "service": "detection-api",
        "gpu": gpu_status,
        "models": model_status,
        "cameras": camera_status
    }

# ----- 摄像头管理 -----

@app.post("/cameras")
async def add_camera(camera: Camera):
    """
    注册新摄像头

    Args:
        camera: 摄像头配置（Camera模型）

    Returns:
        注册结果
    """
    if camera.camera_id in cameras:
        raise HTTPException(status_code=400, detail="摄像头已存在")

    # 保存到数据库
    save_camera_to_db(camera)
    # 加载到内存
    cameras[camera.camera_id] = camera
    return {"status": "ok", "camera_id": camera.camera_id}

@app.delete("/cameras/{camera_id}")
async def remove_camera(camera_id: str):
    """
    删除摄像头

    Args:
        camera_id: 摄像头ID

    Returns:
        删除结果
    """
    if camera_id not in cameras:
        raise HTTPException(status_code=404, detail="摄像头不存在")

    # 从数据库删除
    delete_camera_from_db(camera_id)
    # 从内存删除
    del cameras[camera_id]
    if camera_id in streams:
        del streams[camera_id]
    return {"status": "ok"}

@app.get("/cameras")
async def list_cameras():
    """获取所有已注册的摄像头列表"""
    return {"cameras": list(cameras.values())}


@app.get("/cameras/{camera_id}/events")
async def get_camera_events(
    camera_id: str,
    limit: int = Query(100, ge=1, le=1000),
    start_time: Optional[int] = Query(None, description="开始时间戳筛选"),
    end_time: Optional[int] = Query(None, description="结束时间戳筛选"),
):
    """
    获取指定摄像头的报警事件

    Query参数:
        camera_id: 摄像头ID
        limit: 返回数量（默认100，最大1000）
        start_time: 按开始时间筛选（Unix时间戳）
        end_time: 按结束时间筛选（Unix时间戳）

    Returns:
        报警记录列表和总数
    """
    if camera_id not in cameras:
        raise HTTPException(status_code=404, detail="摄像头不存在")

    # 从数据库查询
    conn = connect_db()
    cursor = conn.cursor()

    query = "SELECT * FROM alerts WHERE camera_id = ?"
    params = [camera_id]

    if start_time:
        query += " AND timestamp >= ?"
        params.append(start_time)
    if end_time:
        query += " AND timestamp <= ?"
        params.append(end_time)

    query += " ORDER BY timestamp DESC LIMIT ?"
    params.append(limit)

    cursor.execute(query, params)
    rows = cursor.fetchall()

    # 获取总数
    count_query = "SELECT COUNT(*) FROM alerts WHERE camera_id = ?"
    count_params = [camera_id]
    if start_time:
        count_query += " AND timestamp >= ?"
        count_params.append(start_time)
    if end_time:
        count_query += " AND timestamp <= ?"
        count_params.append(end_time)

    cursor.execute(count_query, count_params)
    total = cursor.fetchone()[0]

    conn.close()

    alerts_list = []
    for row in rows:
        alerts_list.append({
            "id": row[0],
            "camera_id": row[1],
            "label": row[2],
            "confidence": row[3],
            "timestamp": row[4],
            "bbox": json.loads(row[5]) if row[5] else None,
            "image_path": row[6],
        })

    return {"total": total, "alerts": alerts_list}

# ----- 报警历史查询 -----

@app.get("/alerts")
async def get_alerts(
    camera_id: Optional[str] = Query(None, description="摄像头ID筛选"),
    label: Optional[str] = Query(None, description="报警类型筛选"),
    start_time: Optional[int] = Query(None, description="开始时间戳筛选"),
    end_time: Optional[int] = Query(None, description="结束时间戳筛选"),
    offset: int = Query(0, ge=0, description="偏移量"),
    limit: int = Query(100, ge=1, le=1000, description="返回结果数量限制"),
):
    """
    获取报警历史记录

    Query参数:
        camera_id: 按摄像头ID筛选
        label: 按报警类型筛选（hand_grab/concealment）
        start_time: 按开始时间筛选（Unix时间戳）
        end_time: 按结束时间筛选（Unix时间戳）
        offset: 偏移量（默认0）
        limit: 返回数量（默认100，最大1000）

    Returns:
        报警记录列表、总数和偏移量
    """
    conn = connect_db()
    cursor = conn.cursor()

    # 构建查询
    query = "SELECT * FROM alerts WHERE 1=1"
    count_query = "SELECT COUNT(*) FROM alerts WHERE 1=1"
    params = []
    count_params = []

    if camera_id:
        query += " AND camera_id = ?"
        count_query += " AND camera_id = ?"
        params.append(camera_id)
        count_params.append(camera_id)
    if label:
        query += " AND label = ?"
        count_query += " AND label = ?"
        params.append(label)
        count_params.append(label)
    if start_time:
        query += " AND timestamp >= ?"
        count_query += " AND timestamp >= ?"
        params.append(start_time)
        count_params.append(start_time)
    if end_time:
        query += " AND timestamp <= ?"
        count_query += " AND timestamp <= ?"
        params.append(end_time)
        count_params.append(end_time)

    # 获取总数
    cursor.execute(count_query, count_params)
    total = cursor.fetchone()[0]

    # 查询数据
    query += " ORDER BY timestamp DESC LIMIT ? OFFSET ?"
    params.extend([limit, offset])
    cursor.execute(query, params)
    rows = cursor.fetchall()

    conn.close()

    alerts_list = []
    for row in rows:
        alerts_list.append({
            "id": row[0],
            "camera_id": row[1],
            "label": row[2],
            "confidence": row[3],
            "timestamp": row[4],
            "bbox": json.loads(row[5]) if row[5] else None,
            "image_path": row[6],
        })

    return {
        "total": total,
        "offset": offset,
        "limit": limit,
        "alerts": alerts_list,
    }

@app.get("/alerts/stats")
async def get_alerts_stats():
    """
    获取报警统计数据

    Returns:
        - total: 报警总数
        - by_label: 按类别统计
        - by_camera: 按摄像头统计
    """
    conn = connect_db()
    cursor = conn.cursor()

    # 获取总数
    cursor.execute("SELECT COUNT(*) FROM alerts")
    total = cursor.fetchone()[0]

    if total == 0:
        conn.close()
        return {
            "total": 0,
            "by_label": {},
            "by_camera": {},
        }

    # 按类别统计
    cursor.execute("SELECT label, COUNT(*) FROM alerts GROUP BY label")
    by_label = {row[0]: row[1] for row in cursor.fetchall()}

    # 按摄像头统计
    cursor.execute("SELECT camera_id, COUNT(*) FROM alerts GROUP BY camera_id")
    by_camera = {row[0]: row[1] for row in cursor.fetchall()}

    conn.close()

    return {
        "total": total,
        "by_label": by_label,
        "by_camera": by_camera,
    }

@app.delete("/alerts")
async def clear_alerts():
    """清空所有报警历史记录"""
    # 从数据库删除
    conn = connect_db()
    cursor = conn.cursor()

    # 获取所有图片路径
    cursor.execute("SELECT image_path FROM alerts WHERE image_path IS NOT NULL")
    image_paths = [row[0] for row in cursor.fetchall()]

    # 删除数据库记录
    cursor.execute("DELETE FROM alerts")
    conn.commit()
    conn.close()

    # 删除图片文件
    for image_path in image_paths:
        try:
            Path(image_path).unlink(missing_ok=True)
        except Exception as e:
            print(f"删除报警图片失败: {e}")

    global alerts
    alerts.clear()
    return {"status": "ok", "message": "报警历史已清空"}

@app.get("/alerts/export")
async def export_alerts(
    camera_id: Optional[str] = Query(None, description="摄像头ID筛选"),
    label: Optional[str] = Query(None, description="报警类型筛选"),
    format: str = Query("json", regex="^(json|csv)$", description="导出格式"),
):
    """
    导出报警数据

    Query参数:
        camera_id: 按摄像头ID筛选
        label: 按报警类型筛选
        format: 导出格式（json/csv）

    Returns:
        导出文件
    """
    conn = connect_db()
    cursor = conn.cursor()

    query = "SELECT * FROM alerts WHERE 1=1"
    params = []

    if camera_id:
        query += " AND camera_id = ?"
        params.append(camera_id)
    if label:
        query += " AND label = ?"
        params.append(label)

    query += " ORDER BY timestamp DESC"

    cursor.execute(query, params)
    rows = cursor.fetchall()
    conn.close()

    alerts_list = []
    for row in rows:
        alerts_list.append({
            "id": row[0],
            "camera_id": row[1],
            "label": row[2],
            "confidence": row[3],
            "timestamp": row[4],
            "bbox": json.loads(row[5]) if row[5] else None,
            "image_path": row[6],
        })

    if format == "csv":
        # CSV格式导出
        csv_lines = ["ID,摄像头,类型,置信度,时间戳,时间"]
        for a in alerts_list:
            time_str = datetime.fromtimestamp(a["timestamp"]).strftime("%Y-%m-%d %H:%M:%S")
            csv_lines.append(f"{a['id']},{a['camera_id']},{a['label']},{a['confidence']:.3f},{a['timestamp']},{time_str}")

        csv_content = "\n".join(csv_lines)
        return Response(
            content=csv_content,
            media_type="text/csv",
            headers={"Content-Disposition": f"attachment; filename=alerts_{int(time.time())}.csv"},
        )
    else:
        # JSON格式导出
        return {
            "exported_at": int(time.time()),
            "total": len(alerts_list),
            "alerts": alerts_list,
        }

# ==================== WebSocket实时处理 ====================

@app.websocket("/ws/{camera_id}")
async def websocket_endpoint(ws: WebSocket, camera_id: str):
    """
    WebSocket实时视频流处理

    功能流程：
    1. 接受WebSocket连接
    2. 打开视频流
    3. 循环读取帧并进行检测
    4. 推送检测结果到前端
    5. 异常处理和连接关闭

    Args:
        ws: WebSocket连接对象
        camera_id: 摄像头ID
    """
    config = get_auth_config()
    if config["enabled"]:
        token = ws.cookies.get(AUTH_COOKIE_NAME)
        if not token:
            await ws.close(code=4401)
            return
        try:
            decode_token(token)
        except jwt.InvalidTokenError:
            await ws.close(code=4401)
            return

    # 接受连接
    await ws.accept()

    # 验证摄像头是否存在
    if camera_id not in cameras:
        await ws.send_json({"type": "error", "message": "摄像头不存在"})
        await ws.close()
        return

    camera = cameras[camera_id]

    # 发送连接确认
    await ws.send_json({"type": "connected", "camera_id": camera_id})

    # 会话统计
    frame_count = 0              # 已处理帧数
    session_alert_count = 0      # 会话报警数
    last_alert_time = 0          # 上次报警时间
    cap = None                   # 视频捕获对象初始化
    retry_count = 0              # 重试次数
    max_retries = 3              # 最大重试次数

    try:
        # 打开视频流
        cap = cv2.VideoCapture(camera.url)

        # 持续读取视频帧
        while True:
            ret, frame = cap.read()

            # 读取失败时重试
            if not ret:
                retry_count += 1
                if retry_count >= max_retries:
                    # 超过最大重试次数，退出循环
                    break
                cap.release()
                await asyncio.sleep(1)
                cap = cv2.VideoCapture(camera.url)
                if not cap.isOpened():
                    retry_count = 0  # 重置计数，下次失败重新计算
                continue

            frame_count += 1

            # 每隔FRAME_SKIP帧执行一次检测
            if frame_count % FRAME_SKIP == 0:
                # 执行目标检测，传入摄像头绑定的模型
                detections = detect_objects(frame, camera.model_path)

                # 检查是否有检测到目标（所有检测都触发报警）
                alerts_list = []
                now = time.time()
                theft_detections = detections

                # 触发报警（满足冷却时间）
                if theft_detections and (now - last_alert_time) > ALERT_COOLDOWN_SEC:
                    session_alert_count += 1
                    last_alert_time = now

                    # 保存报警到历史记录
                    for d in theft_detections:
                        alert = add_alert(
                            camera_id=camera_id,
                            label=d["label"],
                            confidence=d["confidence"],
                            bbox=d["bbox"],
                            frame=frame,
                        )
                        alerts_list.append(alert.model_dump())

                # 在帧上绘制检测框
                for d in detections:
                    label = d["label"]
                    conf = d["confidence"]
                    bbox = d["bbox"]
                    x1, y1, x2, y2 = map(int, bbox)

                    # 选择颜色：所有检测都显示红色报警
                    color = (0, 0, 255)

                    # 绘制边界框
                    cv2.rectangle(frame, (x1, y1), (x2, y2), color, 2)
                    # 绘制标签文字
                    cv2.putText(frame, f"{label} {conf:.2f}", (x1, y1 - 5),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, color, 1)

                # 编码并发送帧数据
                jpeg_b64 = encode_frame(frame)
                await ws.send_json({
                    "type": "frame",
                    "jpeg_b64": jpeg_b64,
                    "detections": detections,
                    "stats": {
                        "fps": 25,                      # 估算帧率
                        "detections": len(detections),  # 当前帧检测数
                        "alerts": session_alert_count,   # 会话报警数
                    },
                    "alerts": alerts_list,              # 新触发的报警
                })

            # 控制发送频率（约15fps）
            await asyncio.sleep(0.05)

    # 客户端断开连接
    except WebSocketDisconnect:
        pass
    # 其他异常
    except Exception as e:
        await ws.send_json({"type": "error", "message": str(e)})
    finally:
        # 释放视频流
        if cap is not None:
            cap.release()


# ==================== 离线视频分析 ====================

@app.post("/analyze/video")
async def analyze_video(
    file: UploadFile = File(..., description="上传视频文件"),
    camera_id: Optional[str] = Query(None, description="摄像头ID"),
    skip_frames: int = Query(5, description="每隔N帧检测一次"),
    model_path: Optional[str] = Query(None, description="模型文件路径"),
):
    """
    离线视频分析

    功能：
    1. 接收上传的视频文件
    2. 逐帧进行目标检测
    3. 返回检测结果和报警事件

    Args:
        file: 视频文件（mp4/avi/mov等格式）
        camera_id: 摄像头ID（可选，用于记录报警）
        skip_frames: 帧采样间隔（默认5，每5帧检测一次）

    Returns:
        分析结果统计和报警列表
    """
    import tempfile
    import os

    # 确定使用的模型路径
    used_model_path = model_path
    if used_model_path is None and camera_id and camera_id in cameras:
        used_model_path = cameras[camera_id].model_path

    # 创建临时文件保存上传的视频
    suffix = os.path.splitext(file.filename)[1] or ".mp4"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp_path = tmp.name
        content = await file.read()
        tmp.write(content)

    alerts = []          # 检测到的报警列表
    stats = {
        "total_frames": 0,       # 总帧数
        "processed_frames": 0,    # 已处理帧数
        "detection_frames": 0,   # 有检测的帧数
        "alert_count": 0,         # 报警数
    }

    try:
        # 打开视频
        cap = cv2.VideoCapture(tmp_path)
        if not cap.isOpened():
            cap.release()
            return JSONResponse(
                status_code=400,
                content={"error": "无法打开视频文件"}
            )

        # 获取视频信息
        fps = cap.get(cv2.CAP_PROP_FPS)
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))

        stats["total_frames"] = total_frames

        last_alert_time = 0  # 上次报警时间

        # 逐帧处理
        frame_idx = 0
        while True:
            ret, frame = cap.read()
            if not ret:
                break

            frame_idx += 1
            stats["total_frames"] = frame_idx

            # 帧采样
            if frame_idx % skip_frames != 0:
                continue

            stats["processed_frames"] += 1

            # 执行检测
            detections = detect_objects(frame, used_model_path)

            # 所有检测都触发报警
            theft_detections = detections

            if theft_detections:
                stats["detection_frames"] += 1
                now = time.time()

                # 触发报警（满足冷却时间）
                if (now - last_alert_time) > ALERT_COOLDOWN_SEC:
                    stats["alert_count"] += 1
                    last_alert_time = now

                    for d in theft_detections:
                        alert = add_alert(
                            camera_id=camera_id or "video",
                            label=d["label"],
                            confidence=d["confidence"],
                            bbox=d["bbox"],
                            frame=frame,
                        )
                        alerts.append({
                            **alert.model_dump(),
                            "frame": frame_idx,
                            "timestamp": frame_idx / fps if fps > 0 else 0,
                        })

        cap.release()

    finally:
        # 清理临时文件
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

    return {
        "status": "ok",
        "filename": file.filename,
        "video_info": {
            "fps": fps,
            "width": width,
            "height": height,
            "duration_sec": total_frames / fps if fps > 0 else 0,
        },
        "stats": stats,
        "alerts": alerts,
    }


@app.post("/analyze/image")
async def analyze_image(
    file: UploadFile = File(..., description="上传图片文件"),
    camera_id: Optional[str] = Query(None, description="摄像头ID"),
    model_path: Optional[str] = Query(None, description="模型文件路径"),
):
    """
    单张图片分析

    Args:
        file: 图片文件（jpg/png等格式）
        camera_id: 摄像头ID（可选）
        model_path: 模型文件路径（可选）

    Returns:
        检测结果
    """
    import tempfile
    import os

    # 确定使用的模型路径
    used_model_path = model_path
    if used_model_path is None and camera_id and camera_id in cameras:
        used_model_path = cameras[camera_id].model_path

    # 创建临时文件
    suffix = os.path.splitext(file.filename)[1] or ".jpg"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp_path = tmp.name
        content = await file.read()
        tmp.write(content)

    try:
        # 读取图片
        frame = cv2.imread(tmp_path)
        if frame is None:
            return JSONResponse(
                status_code=400,
                content={"error": "无法读取图片"}
            )

        # 执行检测
        detections = detect_objects(frame, used_model_path)

        # 所有检测都触发报警
        alerts = []
        theft_detections = detections
        if theft_detections:
            for d in theft_detections:
                alert = add_alert(
                    camera_id=camera_id or "image",
                    label=d["label"],
                    confidence=d["confidence"],
                    bbox=d["bbox"],
                    frame=frame,
                )
                alerts.append(alert.model_dump())

        return {
            "status": "ok",
            "filename": file.filename,
            "detections": detections,
            "alerts": alerts,
        }

    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)