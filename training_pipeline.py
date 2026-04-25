"""
通用视频目标检测系统 - 模型训练后端

功能说明：
    - 上传图像数据集（图片+YOLO格式标注）
    - 启动YOLOv8模型微调训练
    - 查询训练进度和结果
    - 下载训练好的模型

依赖安装：
    pip install fastapi uvicorn celery redis ultralytics sqlalchemy boto3 pydantic

启动命令：
    # 启动API服务
    uvicorn training_pipeline:app --reload

    # 启动Celery worker（用于后台训练任务）
    celery -A training_pipeline.celery_app worker --loglevel=info
"""

from __future__ import annotations
import os, uuid, shutil, json, time  # 标准库
from pathlib import Path            # 路径处理
from typing import Optional, List   # 类型注解

# Patch Starlette MultiPartParser to increase max_files limit before FastAPI loads
import starlette.formparsers
_orig_MultiPartParser_init = starlette.formparsers.MultiPartParser.__init__
def _patched_MultiPartParser_init(self, *args, max_files: int | float = 5000, **kwargs):
    _orig_MultiPartParser_init(self, *args, max_files=max_files, **kwargs)
starlette.formparsers.MultiPartParser.__init__ = _patched_MultiPartParser_init

from fastapi import FastAPI, UploadFile, File, HTTPException, BackgroundTasks, Form, Depends  # FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse  # 文件响应
from pydantic import BaseModel            # 数据模型
from celery import Celery                  # Celery任务队列
from celery.result import AsyncResult     # 异步结果

# 新增导入
import boto3
from botocore.client import Config
from sqlalchemy import create_engine, Column, String, Integer, Float
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker
from auth_middleware import get_current_user

# ==================== 系统配置 ====================

# 数据存储根目录
DATA_ROOT = Path(os.getenv("DATA_ROOT", "./data"))
# 模型保存目录
MODELS_ROOT = DATA_ROOT / "models"
# 预训练模型目录
PRETRAINED_MODELS_ROOT = DATA_ROOT / "models" / "original"
# 数据集保存目录
DATASETS_ROOT = DATA_ROOT / "datasets"

# 标注数据保存目录
ANNOTATIONS_ROOT = DATA_ROOT / "annotations"
# 标注图片存储目录
ANNOTATION_IMAGES_ROOT = ANNOTATIONS_ROOT / "images"

# 创建必要的目录
for d in [MODELS_ROOT, PRETRAINED_MODELS_ROOT, DATASETS_ROOT, ANNOTATIONS_ROOT, ANNOTATION_IMAGES_ROOT]:
    d.mkdir(parents=True, exist_ok=True)

# Redis连接地址（用于Celery）
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

# 检测类别定义
LABELS = ["object"]

# ==================== MinIO配置 ====================

MINIO_ENDPOINT = os.getenv("MINIO_ENDPOINT", "http://localhost:9000")
MINIO_ACCESS_KEY = os.getenv("MINIO_ACCESS_KEY", "minioadmin")
MINIO_SECRET_KEY = os.getenv("MINIO_SECRET_KEY", "minioadmin")
MINIO_BUCKET = os.getenv("MINIO_BUCKET", "models")


def get_minio_client():
    """获取MinIO客户端"""
    return boto3.client(
        "s3",
        endpoint_url=MINIO_ENDPOINT,
        aws_access_key_id=MINIO_ACCESS_KEY,
        aws_secret_access_key=MINIO_SECRET_KEY,
        config=Config(signature_version="s3v4"),
    )


def upload_model_to_minio(model_path: str, run_id: str):
    """上传模型到MinIO"""
    client = get_minio_client()
    try:
        client.head_bucket(Bucket=MINIO_BUCKET)
    except:
        client.create_bucket(Bucket=MINIO_BUCKET)

    client.upload_file(
        model_path, MINIO_BUCKET, f"{run_id}/best.pt",
        ExtraArgs={"ContentType": "application/octet-stream"}
    )
    return f"{MINIO_ENDPOINT}/{MINIO_BUCKET}/{run_id}/best.pt"


# ==================== PostgreSQL配置 ====================

DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "sqlite:///./data/teatheft.db"
)

engine = create_engine(DATABASE_URL, pool_pre_ping=True)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


class DatasetRecord(Base):
    __tablename__ = "datasets"
    id = Column(String, primary_key=True)
    name = Column(String)
    num_images = Column(Integer)
    num_labels = Column(Integer)
    created_at = Column(Float)
    version = Column(Integer, default=1)


class ModelRecord(Base):
    __tablename__ = "trained_models"
    id = Column(String, primary_key=True)
    dataset_id = Column(String)
    run_id = Column(String)
    model_size = Column(String)
    epochs = Column(Integer)
    status = Column(String)
    model_path = Column(String, nullable=True)
    minio_url = Column(String, nullable=True)
    metrics_json = Column(String, nullable=True)
    created_at = Column(Float)
    finished_at = Column(Float, nullable=True)


class CategoryRecord(Base):
    __tablename__ = "categories"
    id = Column(String, primary_key=True)  # 类别ID
    name = Column(String)                  # 显示名称
    color = Column(String)                 # 颜色
    sort_order = Column(Integer, default=0)  # 排序顺序
    created_at = Column(Float)


class TrainingTaskRecord(Base):
    __tablename__ = "training_tasks"
    task_id = Column(String, primary_key=True)
    dataset_id = Column(String)
    dataset_name = Column(String)
    model_size = Column(String)
    epochs = Column(Integer)
    imgsz = Column(Integer)
    batch = Column(Integer)
    status = Column(String, default="PENDING")
    progress = Column(Integer, nullable=True)
    current_epoch = Column(Integer, nullable=True)
    total_epochs = Column(Integer, nullable=True)
    metrics_json = Column(String, nullable=True)
    model_path = Column(String, nullable=True)
    error = Column(String, nullable=True)
    created_at = Column(Float)
    updated_at = Column(Float)


# 创建表
Base.metadata.create_all(bind=engine)

# 初始化默认类别
def init_default_categories():
    db = SessionLocal()
    try:
        existing = db.query(CategoryRecord).first()
        if not existing:
            default_labels = [
                {"id": "object", "name": "目标", "color": "#00f5ff"},
            ]
            for i, label in enumerate(default_labels):
                cat = CategoryRecord(
                    id=label["id"],
                    name=label["name"],
                    color=label["color"],
                    sort_order=i,
                    created_at=time.time()
                )
                db.add(cat)
            db.commit()
    finally:
        db.close()

init_default_categories()


def get_labels():
    """获取当前类别列表（用于训练）"""
    db = SessionLocal()
    try:
        categories = db.query(CategoryRecord).order_by(CategoryRecord.sort_order).all()
        return [c.id for c in categories]
    finally:
        db.close()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

# ==================== Celery配置 ====================

# 创建Celery应用
celery_app = Celery("training", broker=REDIS_URL, backend=REDIS_URL)
# 跟踪任务启动
celery_app.conf.task_track_started = True

# ==================== FastAPI应用 ====================

app = FastAPI(
    title="通用视频目标检测系统 - 训练API",
    version="1.0.0",
    description="YOLOv8模型微调训练服务"
)

# CORS middleware
# Allow origins from environment variable (comma-separated) or fallback to defaults
_cors_origins = os.getenv("CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    """健康检查端点 - 返回详细服务状态"""
    # 检查 Redis 连接
    redis_status = {"connected": False, "url": REDIS_URL}
    try:
        import redis
        r = redis.from_url(REDIS_URL, socket_connect_timeout=2)
        r.ping()
        redis_status["connected"] = True
    except Exception as e:
        redis_status["error"] = str(e)

    # 检查 Celery Worker 状态
    celery_status = {"available": False, "workers": 0}
    try:
        inspect = celery_app.control.inspect(timeout=2.0)
        stats = inspect.stats()
        if stats:
            celery_status["available"] = True
            celery_status["workers"] = len(stats)
    except Exception as e:
        celery_status["error"] = str(e)

    # 检查磁盘空间
    disk_status = {"free_bytes": 0, "total_bytes": 0}
    try:
        import shutil
        disk = shutil.disk_usage(DATA_ROOT)
        disk_status["free_bytes"] = disk.free
        disk_status["total_bytes"] = disk.total
    except:
        pass

    # 判断整体状态
    status = "healthy"
    if not redis_status["connected"]:
        status = "degraded"  # Redis 不可用
    if not celery_status["available"]:
        status = "degraded"  # Celery worker 不可用

    return {
        "status": status,
        "service": "training-api",
        "redis": redis_status,
        "celery": celery_status,
        "disk": disk_status
    }

# ==================== 数据模型 ====================

class DatasetMeta(BaseModel):
    """数据集元数据"""
    id: str                   # 数据集ID
    name: str                # 数据集名称
    num_images: int          # 图片数量
    num_labels: int        # 标注数量
    created_at: float       # 创建时间戳
    version: int           # 版本号

class TrainRequest(BaseModel):
    """训练请求模型"""
    dataset_id: str                    # 数据集ID
    model_size: str = "yolo11n"        # 模型大小（n/s/m/l/x）
    epochs: int = 50                   # 训练轮数
    imgsz: int = 640                  # 输入图像尺寸
    batch: int = 16                   # 批次大小
    patience: int = 10                 # 早停耐心值

class TrainStatus(BaseModel):
    """训练状态模型"""
    task_id: str                       # Celery任务ID
    status: str                      # 状态（PENDING/PROGRESS/SUCCESS/FAILURE）
    dataset_id: Optional[str] = None  # 数据集ID
    dataset_name: Optional[str] = None  # 数据集名称
    model_size: Optional[str] = None  # 模型大小
    progress: Optional[int] = None   # 进度百分比
    current_epoch: Optional[int] = None  # 当前epoch
    total_epochs: Optional[int] = None    # 总epochs
    metrics: Optional[dict] = None   # 训练指标
    model_path: Optional[str] = None # 模型路径
    error: Optional[str] = None      # 错误信息
    logs: Optional[list] = None      # 训练日志
    started_at: Optional[float] = None  # 开始时间

# ==================== 数据集管理 ====================

@app.post("/datasets/upload", response_model=DatasetMeta)
async def upload_dataset(
    images: List[UploadFile] = File(..., description="图像文件"),
    labels: List[UploadFile] = File(..., description="YOLO标注文件"),
    name: str = Form("dataset"),
    dataset_id: Optional[str] = Form(None, description="可选，用于分批追加文件到已有数据集"),
):
    """
    上传数据集

    上传图像和对应的YOLO格式标注文件，系统会自动：
    1. 创建数据集目录结构
    2. 保存图像和标注文件
    3. 生成数据集配置文件
    4. 创建验证集（从训练集划分10%）

    Args:
        images: 图像文件列表（支持jpg/png等格式）
        labels: YOLO格式标注文件列表
        name: 数据集名称
        dataset_id: 可选，用于分批追加文件到已有数据集

    Returns:
        DatasetMeta: 数据集元数据
    """
    # 检查是否有空文件
    if not images or not labels:
        raise HTTPException(status_code=422, detail="图片或标注文件不能为空")

    # 目录路径
    ds_path = DATASETS_ROOT / dataset_id if dataset_id else None
    img_path = None
    lbl_path = None

    if dataset_id is None:
        # 原有逻辑：创建新 dataset
        dataset_id = str(uuid.uuid4())[:8]
        ds_path = DATASETS_ROOT / dataset_id
        img_path = ds_path / "images" / "train"
        lbl_path = ds_path / "labels" / "train"
        img_path.mkdir(parents=True, exist_ok=True)
        lbl_path.mkdir(parents=True, exist_ok=True)
    else:
        # 分批追加：复用已有 dataset 目录
        ds_path = DATASETS_ROOT / dataset_id
        if not ds_path.exists():
            raise HTTPException(status_code=404, detail=f"数据集 {dataset_id} 不存在")
        img_path = ds_path / "images" / "train"
        lbl_path = ds_path / "labels" / "train"

    # 保存图像文件
    for f in images:
        dest = img_path / f.filename
        with dest.open("wb") as fh:
            fh.write(await f.read())

    # 保存标注文件
    for f in labels:
        dest = lbl_path / f.filename
        with dest.open("wb") as fh:
            fh.write(await f.read())

    # 仅在第一批（新建 dataset）时执行初始化操作
    is_first_batch = not (ds_path / "meta.json").exists()

    if is_first_batch:
        # 生成YAML配置文件（包含80原始类 + 用户类）
        _write_yaml(ds_path, dataset_id)
        # 转换标注文件的类别索引（0,1,2 -> 80,81,82）
        _convert_label_indices(ds_path)
        # 创建验证集（从训练集划分10%）
        _split_validation(ds_path)

    # 保存/更新元数据
    meta = DatasetMeta(
        id=dataset_id,
        name=name,
        num_images=len(list(img_path.iterdir())),
        num_labels=len(list(lbl_path.iterdir())),
        created_at=time.time(),
        version=1,
    )
    (ds_path / "meta.json").write_text(meta.model_dump_json())
    return meta


@app.get("/datasets", response_model=List[DatasetMeta])
def list_datasets():
    """
    获取数据集列表

    Returns:
        按创建时间倒序排列的数据集列表
    """
    result = []
    for ds_path in DATASETS_ROOT.iterdir():
        meta_file = ds_path / "meta.json"
        if meta_file.exists():
            result.append(DatasetMeta.model_validate_json(meta_file.read_text()))
    return sorted(result, key=lambda m: m.created_at, reverse=True)


@app.delete("/datasets/{dataset_id}")
def delete_dataset(dataset_id: str):
    """
    删除数据集

    Args:
        dataset_id: 数据集ID

    Returns:
        删除结果
    """
    ds_path = DATASETS_ROOT / dataset_id
    if not ds_path.exists():
        raise HTTPException(status_code=404, detail="数据集不存在")

    # 删除目录
    shutil.rmtree(ds_path)
    return {"message": f"数据集 {dataset_id} 已删除"}


# ==================== 标注数据管理 ====================

class AnnotationFile(BaseModel):
    """单个标注文件数据"""
    id: str
    name: str
    type: str  # "image" or "video"
    imageUrl: Optional[str] = None  # 图片 URL（从 /annotations/images/{id} 获取）
    naturalW: Optional[int] = None
    naturalH: Optional[int] = None
    annotations: list = []

class AnnotationData(BaseModel):
    """标注会话数据"""
    files: List[AnnotationFile]
    labels: List[dict]

class SaveAnnotationResponse(BaseModel):
    success: bool
    message: str
    count: int = 0

class ImageUploadResponse(BaseModel):
    id: str
    url: str
    filename: str

@app.post("/annotations/images/upload", response_model=ImageUploadResponse)
async def upload_annotation_image(file: UploadFile = File(...)):
    """
    上传标注图片到服务器

    Args:
        file: 图片文件

    Returns:
        图片 ID 和 URL
    """
    if not file:
        raise HTTPException(status_code=422, detail="没有文件")

    # 生成唯一 ID
    image_id = str(uuid.uuid4())[:12]
    # 保留原始扩展名
    ext = Path(file.filename).suffix if file.filename else '.jpg'
    if ext.lower() not in ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp']:
        ext = '.jpg'

    dest_path = ANNOTATION_IMAGES_ROOT / f"{image_id}{ext}"

    # 保存文件
    with dest_path.open("wb") as f:
        content = await file.read()
        f.write(content)

    return ImageUploadResponse(
        id=image_id,
        url=f"/annotations/images/{image_id}{ext}",
        filename=file.filename or "image.jpg"
    )

@app.get("/annotations/images/{image_id}")
def get_annotation_image(image_id: str):
    """
    获取标注图片

    Args:
        image_id: 图片 ID（可能含扩展名）

    Returns:
        图片文件
    """
    # 如果 image_id 包含扩展名，直接查找
    if '.' in image_id:
        img_path = ANNOTATION_IMAGES_ROOT / image_id
        if img_path.exists():
            return FileResponse(img_path)
    else:
        # 否则尝试各种扩展名
        for ext in ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp']:
            img_path = ANNOTATION_IMAGES_ROOT / f"{image_id}{ext}"
            if img_path.exists():
                return FileResponse(img_path)

    raise HTTPException(status_code=404, detail="图片不存在")

@app.delete("/annotations/images/{image_id}")
def delete_annotation_image(image_id: str):
    """
    删除标注图片

    Args:
        image_id: 图片 ID（含扩展名）

    Returns:
        操作结果
    """
    deleted = False
    for ext in ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp']:
        img_path = ANNOTATION_IMAGES_ROOT / f"{image_id}{ext}"
        if img_path.exists():
            img_path.unlink()
            deleted = True
            break

    if not deleted:
        raise HTTPException(status_code=404, detail="图片不存在")

    return {"success": True, "message": "图片已删除"}

@app.post("/annotations/images/batch-upload")
async def batch_upload_images(file: UploadFile = File(...)):
    """
    批量上传标注图片（从ZIP包）

    Args:
        file: ZIP压缩包，包含图片文件

    Returns:
        图片ID和URL的映射 {filename: {id, url}}
    """
    import zipfile
    import io

    if not file:
        raise HTTPException(status_code=422, detail="没有文件")

    # 读取ZIP内容
    zip_data = await file.read()
    result = {}

    try:
        with zipfile.ZipFile(io.BytesIO(zip_data), 'r') as zf:
            for filename in zf.namelist():
                if filename.endswith('/') or filename.startswith('.'):
                    continue  # 跳过目录和隐藏文件
                if '/._' in filename or filename.startswith('._'):
                    continue  # 跳过 macOS 的 AppleDouble 文件
                ext = filename.split('.')[-1].lower()
                if ext not in ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp']:
                    continue  # 只处理图片

                # 生成唯一ID
                image_id = str(uuid.uuid4())[:12]
                img_ext = f".{ext}"
                dest_path = ANNOTATION_IMAGES_ROOT / f"{image_id}{img_ext}"

                # 解压并保存
                img_data = zf.read(filename)
                with dest_path.open("wb") as f:
                    f.write(img_data)

                result[filename] = {
                    "id": image_id,
                    "url": f"/annotations/images/{image_id}{img_ext}"
                }
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="无效的ZIP文件")

    return {"images": result, "count": len(result)}

@app.post("/annotations/save", response_model=SaveAnnotationResponse)
async def save_annotations(data: AnnotationData):
    """
    保存标注数据到服务器

    Args:
        data: 包含所有标注文件的数据

    Returns:
        保存结果
    """
    if not data.files:
        raise HTTPException(status_code=422, detail="没有数据可保存")

    # 保存到文件
    ann_file = ANNOTATIONS_ROOT / "current.json"
    ann_file.write_text(data.model_dump_json())
    return SaveAnnotationResponse(
        success=True,
        message="标注数据已保存",
        count=len(data.files)
    )

@app.get("/annotations/load", response_model=AnnotationData)
def load_annotations():
    """
    从服务器加载标注数据

    Returns:
        标注会话数据
    """
    ann_file = ANNOTATIONS_ROOT / "current.json"
    if not ann_file.exists():
        return AnnotationData(files=[], labels=[])

    try:
        content = ann_file.read_text()
        return AnnotationData.model_validate_json(content)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"加载失败: {str(e)}")

@app.delete("/annotations/clear", response_model=dict)
def clear_annotations():
    """
    清空所有标注数据

    Returns:
        操作结果
    """
    ann_file = ANNOTATIONS_ROOT / "current.json"
    if ann_file.exists():
        ann_file.unlink()

    # 清空图片目录
    if ANNOTATION_IMAGES_ROOT.exists():
        for img_file in ANNOTATION_IMAGES_ROOT.iterdir():
            img_file.unlink()

    return {"success": True, "message": "标注数据已清空"}


@app.get("/datasets/{dataset_id}/contents")
def get_dataset_contents(dataset_id: str):
    """
    获取数据集内容列表

    Args:
        dataset_id: 数据集ID

    Returns:
        数据集包含的图片和标注文件列表
    """
    ds_path = DATASETS_ROOT / dataset_id
    if not ds_path.exists():
        raise HTTPException(status_code=404, detail="数据集不存在")

    images = []
    labels = []

    # 遍历 images 和 labels 目录
    for split in ["train", "val"]:
        img_dir = ds_path / "images" / split
        lbl_dir = ds_path / "labels" / split

        if img_dir.exists():
            for f in sorted(img_dir.iterdir()):
                if f.suffix.lower() in ['.jpg', '.jpeg', '.png']:
                    images.append({"filename": f.name, "split": split})

        if lbl_dir.exists():
            for f in sorted(lbl_dir.iterdir()):
                if f.suffix == '.txt':
                    labels.append({"filename": f.name, "split": split})

    return {"images": images, "labels": labels}


@app.get("/datasets/{dataset_id}/images/{split}/{filename}")
def get_dataset_image(dataset_id: str, split: str, filename: str):
    """
    获取数据集中的图片文件

    Args:
        dataset_id: 数据集ID
        split: 数据集划分（train/val）
        filename: 文件名

    Returns:
        图片文件
    """
    ds_path = DATASETS_ROOT / dataset_id
    if not ds_path.exists():
        raise HTTPException(status_code=404, detail="数据集不存在")

    img_path = ds_path / "images" / split / filename
    if not img_path.exists():
        raise HTTPException(status_code=404, detail="图片文件不存在")

    return FileResponse(img_path)


@app.get("/datasets/{dataset_id}/labels/{split}/{filename}")
def get_dataset_label(dataset_id: str, split: str, filename: str):
    """
    获取数据集中的标注文件

    Args:
        dataset_id: 数据集ID
        split: 数据集划分（train/val）
        filename: 文件名

    Returns:
        标注文件内容
    """
    ds_path = DATASETS_ROOT / dataset_id
    if not ds_path.exists():
        raise HTTPException(status_code=404, detail="数据集不存在")

    lbl_path = ds_path / "labels" / split / filename
    if not lbl_path.exists():
        raise HTTPException(status_code=404, detail="标注文件不存在")

    return FileResponse(lbl_path, media_type="text/plain")


# YOLO11 原始80类（用于保留预训练知识）
YOLO_ORIGINAL_CLASSES = {
    0: 'person', 1: 'bicycle', 2: 'car', 3: 'motorcycle', 4: 'airplane',
    5: 'bus', 6: 'train', 7: 'truck', 8: 'boat', 9: 'traffic light',
    10: 'fire hydrant', 11: 'stop sign', 12: 'parking meter', 13: 'bench', 14: 'bird',
    15: 'cat', 16: 'dog', 17: 'horse', 18: 'sheep', 19: 'cow',
    20: 'elephant', 21: 'bear', 22: 'zebra', 23: 'giraffe', 24: 'backpack',
    25: 'umbrella', 26: 'handbag', 27: 'tie', 28: 'suitcase', 29: 'frisbee',
    30: 'skis', 31: 'snowboard', 32: 'sports ball', 33: 'kite', 34: 'baseball bat',
    35: 'baseball glove', 36: 'skateboard', 37: 'surfboard', 38: 'tennis racket', 39: 'bottle',
    40: 'wine glass', 41: 'cup', 42: 'fork', 43: 'knife', 44: 'spoon',
    45: 'bowl', 46: 'banana', 47: 'apple', 48: 'sandwich', 49: 'orange',
    50: 'broccoli', 51: 'carrot', 52: 'hot dog', 53: 'pizza', 54: 'donut',
    55: 'cake', 56: 'chair', 57: 'couch', 58: 'potted plant', 59: 'bed',
    60: 'dining table', 61: 'toilet', 62: 'tv', 63: 'laptop', 64: 'mouse',
    65: 'remote', 66: 'keyboard', 67: 'cell phone', 68: 'microwave', 69: 'oven',
    70: 'toaster', 71: 'sink', 72: 'refrigerator', 73: 'book', 74: 'clock',
    75: 'vase', 76: 'scissors', 77: 'teddy bear', 78: 'hair drier', 79: 'toothbrush'
}
NUM_ORIGINAL_CLASSES = 80


def _write_yaml(ds_path: Path, dataset_id: str):
    """
    生成YOLO数据集配置文件（保留预训练模型的80类 + 用户自定义类）

    Args:
        ds_path: 数据集路径
        dataset_id: 数据集ID
    """
    labels = get_labels()
    # 用户标注的类别从 index 80 开始（保留原始80类）
    names_dict = {**YOLO_ORIGINAL_CLASSES, **{i + NUM_ORIGINAL_CLASSES: label for i, label in enumerate(labels)}}
    ds_path_abs = ds_path.resolve()
    yaml_content = f"""
# YOLO数据集配置（80原始类 + {len(labels)}个用户自定义类）
path: {ds_path_abs}
train: images/train
val: images/val

nc: {NUM_ORIGINAL_CLASSES + len(labels)}  # 类别数量（80原始类 + 用户类）
names:  # 类别名称
  {names_dict}
""".strip()
    (ds_path / "dataset.yaml").write_text(yaml_content)


def _split_validation(ds_path: Path):
    """
    从训练集划分验证集（10%）

    Args:
        ds_path: 数据集路径
    """
    val_img = ds_path / "images" / "val"
    val_lbl = ds_path / "labels" / "val"
    if not val_img.exists():
        val_img.mkdir(parents=True)
        val_lbl.mkdir(parents=True)

        # 获取训练集图像
        imgs = sorted((ds_path / "images" / "train").iterdir())
        split = max(1, len(imgs) // 10)  # 取10%

        # 复制最后split个图像到验证集
        for img in imgs[-split:]:
            shutil.copy(img, val_img / img.name)
            # 复制对应的标注文件
            lbl = ds_path / "labels" / "train" / img.with_suffix(".txt").name
            if lbl.exists():
                shutil.copy(lbl, val_lbl / lbl.name)


def _convert_label_indices(ds_path: Path):
    """
    将标注文件的类别索引从 0,1,2... 转换为 80,81,82...
    （因为前80个类别预留给YOLO原始类）

    Args:
        ds_path: 数据集路径
    """
    label_dirs = [
        ds_path / "labels" / "train",
        ds_path / "labels" / "val",
    ]

    for lbl_dir in label_dirs:
        if not lbl_dir.exists():
            continue
        for lbl_file in lbl_dir.glob("*.txt"):
            try:
                lines = lbl_file.read_text().strip().split('\n')
                converted_lines = []
                for line in lines:
                    if not line.strip():
                        continue
                    parts = line.split()
                    if len(parts) >= 5:
                        # 第一个数字是类别索引，加上80
                        class_idx = int(parts[0]) + NUM_ORIGINAL_CLASSES
                        parts[0] = str(class_idx)
                        converted_lines.append(' '.join(parts))
                    else:
                        converted_lines.append(line)
                lbl_file.write_text('\n'.join(converted_lines) + '\n')
            except Exception as e:
                print(f"转换标注文件失败 {lbl_file}: {e}")


def _find_detection_head(model_obj):
    """
    动态查找 YOLO 模型的检测头

    Args:
        model_obj: YOLO 模型对象

    Returns:
        检测头索引和检测头对象
    """
    from ultralytics.nn.modules import Detect
    for i, module in enumerate(model_obj.model):
        if isinstance(module, Detect):
            return i, module
    raise ValueError("未找到 Detect 检测头")


def _modify_model_for_new_classes(model, num_new_classes: int):
    """
    修改YOLO11模型的检测头，支持新增类别，同时保留原80类的检测能力

    Args:
        model: 原始YOLO模型（80类）
        num_new_classes: 新增类别数量

    Returns:
        修改后的模型（支持80+num_new_classes类）
    """
    import torch
    import torch.nn as nn

    if isinstance(model, YOLO):
        model_obj = model.model
    else:
        model_obj = model

    num_original_classes = 80
    num_total_classes = num_original_classes + num_new_classes

    # 动态查找检测头
    try:
        detect_idx, detect_head = _find_detection_head(model_obj)
        print(f"动态检测到检测头在索引 {detect_idx}")
    except ValueError:
        # 后备方案：使用硬编码索引（适用于 YOLO11 早期版本）
        detect_idx = 23
        detect_head = model_obj.model[detect_idx]
        print(f"使用后备检测头索引 {detect_idx}")

    print(f"修改YOLO11检测头: {num_original_classes}类 -> {num_total_classes}类")

    modified_count = 0
    # 遍历 cv3 的每个检测尺度
    for scale_idx in range(3):
        cv3_scale = detect_head.cv3[scale_idx]

        # cv3[scale_idx][0][1] 是 class 预测的 1x1 conv (输入64, 输出80)
        # cv3[scale_idx][1][1] 是 class 预测的 1x1 conv (输入80, 输出80)
        # cv3[scale_idx][2]   是 class 预测的 1x1 conv (输入80, 输出80)

        # 修改第一个 1x1 conv: Conv2d(64, 80) -> Conv2d(64, num_total_classes)
        old_conv1 = cv3_scale[0][1].conv
        new_conv1 = nn.Conv2d(old_conv1.in_channels, num_total_classes,
                            kernel_size=old_conv1.kernel_size, stride=old_conv1.stride,
                            padding=old_conv1.padding, bias=old_conv1.bias is not None)
        with torch.no_grad():
            # 复制原80类的权重
            new_conv1.weight[:, :80, :, :] = old_conv1.weight
            if new_conv1.bias is not None and old_conv1.bias is not None:
                new_conv1.bias[:80] = old_conv1.bias
            # 新类别从 class 15 (cat) 复制权重初始化
            for i in range(num_new_classes):
                src_idx = 15 + (i % 65)  # 从 cat (15) 开始复制
                if src_idx < 80:
                    new_conv1.weight[:, 80+i, :, :] = old_conv1.weight[:, src_idx, :, :]
        cv3_scale[0][1].conv = new_conv1
        cv3_scale[0][1].bn = nn.BatchNorm2d(num_total_classes)
        modified_count += 1

        # 修改第二个 1x1 conv: Conv2d(80, 80) -> Conv2d(80, num_total_classes)
        old_conv2 = cv3_scale[1][1].conv
        new_conv2 = nn.Conv2d(old_conv2.in_channels, num_total_classes,
                            kernel_size=old_conv2.kernel_size, stride=old_conv2.stride,
                            padding=old_conv2.padding, bias=old_conv2.bias is not None)
        with torch.no_grad():
            new_conv2.weight[:, :80, :, :] = old_conv2.weight
            if new_conv2.bias is not None and old_conv2.bias is not None:
                new_conv2.bias[:80] = old_conv2.bias
            for i in range(num_new_classes):
                src_idx = 15 + (i % 65)
                if src_idx < 80:
                    new_conv2.weight[:, 80+i, :, :] = old_conv2.weight[:, src_idx, :, :]
        cv3_scale[1][1].conv = new_conv2
        cv3_scale[1][1].bn = nn.BatchNorm2d(num_total_classes)
        modified_count += 1

        # 修改第三个 1x1 conv: Conv2d(80, 80) -> Conv2d(80, num_total_classes)
        old_conv3 = cv3_scale[2]
        new_conv3 = nn.Conv2d(old_conv3.in_channels, num_total_classes,
                            kernel_size=old_conv3.kernel_size, stride=old_conv3.stride,
                            padding=old_conv3.padding, bias=old_conv3.bias is not None)
        with torch.no_grad():
            new_conv3.weight[:, :80, :, :] = old_conv3.weight
            if new_conv3.bias is not None and old_conv3.bias is not None:
                new_conv3.bias[:80] = old_conv3.bias
            for i in range(num_new_classes):
                src_idx = 15 + (i % 65)
                if src_idx < 80:
                    new_conv3.weight[:, 80+i, :, :] = old_conv3.weight[:, src_idx, :, :]
        cv3_scale[2] = new_conv3
        modified_count += 1

        print(f"  尺度{scale_idx}: 已修改3个类别预测层")

    print(f"检测头修改完成，共修改 {modified_count} 个卷积层")
    return model

# ==================== 训练管理 ====================

@app.post("/train", response_model=TrainStatus)
def start_training(req: TrainRequest):
    """
    启动模型训练任务

    使用Celery异步执行训练任务，避免阻塞API请求。
    训练过程会定期报告进度。

    Args:
        req: TrainRequest训练请求

    Returns:
        TrainStatus: 任务状态（包含task_id用于查询进度）
    """
    # 验证数据集存在
    ds_path = DATASETS_ROOT / req.dataset_id
    if not ds_path.exists():
        raise HTTPException(status_code=404, detail="数据集不存在")

    # 提交Celery任务
    task = train_model.apply_async(
        kwargs={
            "dataset_id": req.dataset_id,
            "model_size": req.model_size,
            "epochs": req.epochs,
            "imgsz": req.imgsz,
            "batch": req.batch,
            "patience": req.patience,
        }
    )

    # 保存训练任务记录
    db = SessionLocal()
    try:
        # 获取数据集名称（从meta.json读取）
        meta_path = DATASETS_ROOT / req.dataset_id / "meta.json"
        if meta_path.exists():
            meta = DatasetMeta.model_validate_json(meta_path.read_text())
            dataset_name = meta.name
        else:
            dataset_name = req.dataset_id

        task_record = TrainingTaskRecord(
            task_id=task.id,
            dataset_id=req.dataset_id,
            dataset_name=dataset_name,
            model_size=req.model_size,
            epochs=req.epochs,
            imgsz=req.imgsz,
            batch=req.batch,
            status="PENDING",
            created_at=time.time(),
            updated_at=time.time(),
        )
        db.add(task_record)
        db.commit()
    finally:
        db.close()

    return TrainStatus(task_id=task.id, status="PENDING")


@app.get("/train", response_model=List[TrainStatus])
def list_training_tasks():
    """
    获取所有训练任务

    Returns:
        所有训练任务列表（按创建时间倒序）
    """
    db = SessionLocal()
    try:
        tasks = db.query(TrainingTaskRecord).order_by(TrainingTaskRecord.created_at.desc()).all()
        result = []
        for task in tasks:
            # 同步查询Celery状态
            try:
                celery_result = AsyncResult(task.task_id, app=celery_app)
                celery_state = celery_result.state
            except:
                celery_state = task.status

            # 更新任务状态
            task.status = celery_state
            task.updated_at = time.time()

            # 如果是 PROGRESS 状态，从 Celery result 中获取详细信息
            if celery_state == "PROGRESS":
                try:
                    celery_result = AsyncResult(task.task_id, app=celery_app)
                    info = celery_result.info or {}
                    if isinstance(info, dict):
                        task.progress = info.get("epoch_pct")
                        task.current_epoch = info.get("current_epoch")
                        task.total_epochs = info.get("total_epochs")
                except:
                    pass

            # 解析metrics
            metrics = None
            if task.metrics_json:
                try:
                    import json as json_module
                    metrics = json_module.loads(task.metrics_json)
                except:
                    pass

            result.append(TrainStatus(
                task_id=task.task_id,
                status=celery_state,
                dataset_id=task.dataset_id,
                dataset_name=task.dataset_name,
                model_size=task.model_size,
                progress=task.progress,
                current_epoch=task.current_epoch,
                total_epochs=task.total_epochs,
                metrics=metrics,
                model_path=task.model_path,
                error=task.error,
                started_at=task.created_at,
            ))
        db.commit()
        return result
    finally:
        db.close()


@app.delete("/train/{task_id}")
def stop_or_delete_training(task_id: str, action: str = "stop"):
    """
    停止或删除训练任务

    Args:
        task_id: Celery任务ID
        action: "stop" - 停止 running 任务, "delete" - 删除任意任务记录
    """
    db = SessionLocal()
    try:
        task_record = db.query(TrainingTaskRecord).filter(TrainingTaskRecord.task_id == task_id).first()
        if not task_record:
            raise HTTPException(status_code=404, detail="任务不存在")

        # 如果是停止操作且任务正在运行
        if action == "stop" and task_record.status in ("PENDING", "STARTED", "PROGRESS"):
            # 先获取任务信息中的 PID，用于直接杀死进程
            task_pid = None
            try:
                result = AsyncResult(task_id, app=celery_app)
                if result.info and isinstance(result.info, dict):
                    task_pid = result.info.get("pid")
                    print(f"[STOP] 准备停止任务 {task_id}, PID={task_pid}, state={result.state}")
            except Exception as e:
                print(f"[STOP] 获取任务PID失败: {e}")

            # 尝试 revoke 任务
            try:
                celery_app.control.revoke(task_id, terminate=True)
                print(f"[STOP] revoke 已发送 for task_id={task_id}")
            except Exception as e:
                print(f"[STOP] revoke 失败: {e}")

            # 直接杀死进程（如果获取到了 PID）
            if task_pid:
                try:
                    import os
                    os.kill(task_pid, 9)  # SIGKILL
                    print(f"[STOP] 已杀死进程 PID={task_pid}")
                except Exception as e:
                    print(f"[STOP] 杀死进程失败 (PID={task_pid}): {e}")

            task_record.status = "FAILURE"
            task_record.error = "手动停止"
            task_record.updated_at = time.time()
            db.commit()
            return {"message": "任务已停止", "task_id": task_id, "status": "FAILURE"}

        # 否则删除任务记录
        db.delete(task_record)
        db.commit()
        db.close()
        return {"message": "任务已删除", "task_id": task_id}
    finally:
        db.close()
    """
    查询训练进度

    Args:
        task_id: Celery任务ID

    Returns:
        TrainStatus: 当前训练状态
    """
    # 从数据库获取任务记录
    db = SessionLocal()
    task_record = None
    try:
        task_record = db.query(TrainingTaskRecord).filter(TrainingTaskRecord.task_id == task_id).first()
        # 提取需要的数据，避免session关闭后访问detached实例
        record_data = {
            "dataset_id": task_record.dataset_id if task_record else None,
            "dataset_name": task_record.dataset_name if task_record else None,
            "model_size": task_record.model_size if task_record else None,
            "created_at": task_record.created_at if task_record else None,
        }
    finally:
        db.close()

    try:
        result = AsyncResult(task_id, app=celery_app)
        task_state = result.state
    except Exception as e:
        return TrainStatus(
            task_id=task_id,
            status="FAILURE",
            error=f"无法获取任务状态: {str(e)}",
            dataset_name=record_data["dataset_name"],
            model_size=record_data["model_size"],
        )

    # 获取保存的训练日志
    logs = []
    if task_state in ["PROGRESS", "SUCCESS"]:
        try:
            if result.info and isinstance(result.info, dict):
                logs = result.info.get("logs", [])
        except:
            pass

    # 更新数据库记录
    db = SessionLocal()
    try:
        task_record = db.query(TrainingTaskRecord).filter(TrainingTaskRecord.task_id == task_id).first()
        if task_record:
            task_record.status = task_state
            task_record.updated_at = time.time()
            if task_state == "PROGRESS":
                info = result.info or {}
                task_record.progress = info.get("epoch_pct")
                task_record.current_epoch = info.get("current_epoch")
                task_record.total_epochs = info.get("total_epochs")
                if info.get("metrics"):
                    import json as json_module
                    task_record.metrics_json = json_module.dumps(info.get("metrics"))
            elif task_state == "SUCCESS":
                task_record.progress = 100
                result_data = {}
                try:
                    if result.result:
                        if isinstance(result.result, dict):
                            result_data = result.result
                        elif isinstance(result.result, str):
                            import json as json_module
                            result_data = json_module.loads(result.result)
                except:
                    pass
                task_record.model_path = result_data.get("model_path", "") if isinstance(result_data, dict) else ""
                if isinstance(result_data, dict) and result_data.get("metrics"):
                    import json as json_module
                    task_record.metrics_json = json_module.dumps(result_data.get("metrics"))
            elif task_state == "FAILURE":
                task_record.error = str(result.info) if result.info else "未知错误"
            db.commit()
    finally:
        db.close()

    # 处理不同状态
    if task_state == "PROGRESS":
        info = result.info or {}
        return TrainStatus(
            task_id=task_id,
            status="PROGRESS",
            dataset_id=record_data["dataset_id"],
            dataset_name=record_data["dataset_name"],
            model_size=record_data["model_size"],
            progress=info.get("epoch_pct"),
            current_epoch=info.get("current_epoch"),
            total_epochs=info.get("total_epochs"),
            metrics=info.get("metrics"),
            logs=logs,
            started_at=record_data["created_at"],
        )
    if task_state == "SUCCESS":
        result_data = {}
        try:
            if result.result:
                if isinstance(result.result, dict):
                    result_data = result.result
                elif isinstance(result.result, str):
                    import json as json_module
                    result_data = json_module.loads(result.result)
        except Exception as e:
            print(f"获取结果失败: {e}")

        total_epochs = result_data.get("total_epochs") if isinstance(result_data, dict) else None
        model_path = result_data.get("model_path", "") if isinstance(result_data, dict) else ""

        return TrainStatus(
            task_id=task_id,
            status="SUCCESS",
            dataset_id=record_data["dataset_id"],
            dataset_name=record_data["dataset_name"],
            model_size=record_data["model_size"],
            progress=100,
            current_epoch=total_epochs,
            total_epochs=total_epochs,
            metrics=result_data.get("metrics") if isinstance(result_data, dict) else None,
            model_path=model_path,
            logs=logs,
            started_at=record_data["created_at"],
        )
    if task_state == "FAILURE":
        try:
            error_msg = str(result.info) if result.info else "未知错误"
        except:
            error_msg = "任务执行失败"
        return TrainStatus(
            task_id=task_id,
            status="FAILURE",
            dataset_id=record_data["dataset_id"],
            dataset_name=record_data["dataset_name"],
            model_size=record_data["model_size"],
            error=error_msg,
            started_at=record_data["created_at"],
        )

    # PENDING/STARTED等其他状态
    return TrainStatus(
        task_id=task_id,
        status=task_state,
        dataset_id=record_data["dataset_id"],
        dataset_name=record_data["dataset_name"],
        model_size=record_data["model_size"],
        progress=0,
        started_at=record_data["created_at"],
    )


@app.get("/models")
def list_models():
    """
    获取已训练的模型列表

    Returns:
        模型列表（按修改时间倒序）
    """
    models = []
    import os as os_module
    # 搜索所有可能的模型保存路径
    search_paths = [
        MODELS_ROOT,  # data/models (直接路径)
        Path("runs/detect") / "data" / "models",  # runs/detect/data/models (YOLO 默认路径)
    ]
    for search_base in search_paths:
        if search_base.exists():
            for m in search_base.glob("**/best.pt"):
                try:
                    if m.exists():
                        model_dir = m.parent.parent  # .../models/<run_id>
                        metrics = {}
                        # 尝试从 results.csv 读取指标
                        results_csv = model_dir / "results.csv"
                        if results_csv.exists():
                            try:
                                import pandas as pd
                                df = pd.read_csv(results_csv)
                                if not df.empty:
                                    last_row = df.iloc[-1]
                                    metrics = {
                                        'map50': float(last_row.get('metrics/mAP50(B)', 0) or 0),
                                        'map': float(last_row.get('metrics/mAP50-95(B)', 0) or 0),
                                    }
                            except:
                                pass
                        models.append({
                            "path": str(m),
                            "size_mb": round(m.stat().st_size / 1e6, 1),
                            "modified": m.stat().st_mtime,
                            "metrics": metrics if metrics else None,
                        })
                except FileNotFoundError:
                    continue
    return sorted(models, key=lambda x: x["modified"], reverse=True)


# ==================== 类别管理 API ====================

class CategoryCreate(BaseModel):
    id: str
    name: str
    color: str
    sort_order: Optional[int] = 0


class CategoryUpdate(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = None
    sort_order: Optional[int] = None


@app.get("/categories")
def list_categories():
    """
    获取所有标注类别

    Returns:
        类别列表
    """
    db = SessionLocal()
    try:
        categories = db.query(CategoryRecord).order_by(CategoryRecord.sort_order).all()
        return [
            {
                "id": c.id,
                "name": c.name,
                "color": c.color,
                "sort_order": c.sort_order,
            }
            for c in categories
        ]
    finally:
        db.close()


@app.post("/categories", response_model=dict)
def create_category(category: CategoryCreate):
    """
    添加新的标注类别

    Args:
        category: 类别信息

    Returns:
        创建的类别
    """
    db = SessionLocal()
    try:
        # 检查是否已存在
        existing = db.query(CategoryRecord).filter(CategoryRecord.id == category.id).first()
        if existing:
            raise HTTPException(status_code=400, detail=f"类别 {category.id} 已存在")

        # 如果没有指定 sort_order，则放到最后
        if category.sort_order is None:
            max_order = db.query(CategoryRecord).order_by(CategoryRecord.sort_order.desc()).first()
            category.sort_order = (max_order.sort_order + 1) if max_order else 0

        cat = CategoryRecord(
            id=category.id,
            name=category.name,
            color=category.color,
            sort_order=category.sort_order,
            created_at=time.time()
        )
        db.add(cat)
        db.commit()
        return {"id": cat.id, "name": cat.name, "color": cat.color, "sort_order": cat.sort_order}
    finally:
        db.close()


@app.put("/categories/{category_id}", response_model=dict)
def update_category(category_id: str, category: CategoryUpdate):
    """
    更新标注类别

    Args:
        category_id: 类别ID
        category: 更新信息

    Returns:
        更新后的类别
    """
    db = SessionLocal()
    try:
        cat = db.query(CategoryRecord).filter(CategoryRecord.id == category_id).first()
        if not cat:
            raise HTTPException(status_code=404, detail=f"类别 {category_id} 不存在")

        if category.name is not None:
            cat.name = category.name
        if category.color is not None:
            cat.color = category.color
        if category.sort_order is not None:
            cat.sort_order = category.sort_order

        db.commit()
        return {"id": cat.id, "name": cat.name, "color": cat.color, "sort_order": cat.sort_order}
    finally:
        db.close()


@app.delete("/categories/{category_id}")
def delete_category(category_id: str):
    """
    删除标注类别

    Args:
        category_id: 类别ID

    Returns:
        删除结果
    """
    db = SessionLocal()
    try:
        cat = db.query(CategoryRecord).filter(CategoryRecord.id == category_id).first()
        if not cat:
            raise HTTPException(status_code=404, detail=f"类别 {category_id} 不存在")

        db.delete(cat)
        db.commit()
        return {"message": f"类别 {category_id} 已删除"}
    finally:
        db.close()


@app.delete("/models/{model_id}")
def delete_model(model_id: str):
    """
    删除训练好的模型

    Args:
        model_id: 模型目录名（如 run_id）

    Returns:
        删除结果
    """
    # 搜索所有可能的模型保存路径
    search_paths = [
        MODELS_ROOT / model_id,  # data/models/<run_id>
        Path("runs/detect") / "data" / "models" / model_id,  # runs/detect/data/models/<run_id>
    ]
    model_path = None
    for p in search_paths:
        if p.exists():
            model_path = p
            break
    if model_path is None:
        raise HTTPException(status_code=404, detail="模型不存在")

    # 删除目录
    shutil.rmtree(model_path)
    return {"message": f"模型 {model_id} 已删除"}


@app.get("/models/{model_id}/download")
def download_model(model_id: str):
    """
    下载训练好的模型

    Args:
        model_id: 模型目录名

    Returns:
        模型文件下载
    """
    # 搜索所有可能的模型保存路径
    search_paths = [
        MODELS_ROOT / model_id / "weights" / "best.pt",  # data/models/<run_id>/weights/best.pt
        Path("runs/detect") / "data" / "models" / model_id / "weights" / "best.pt",  # runs/detect/data/models/<run_id>/weights/best.pt
    ]
    model_path = None
    for p in search_paths:
        if p.exists():
            model_path = p
            break
    if model_path is None:
        raise HTTPException(status_code=404, detail="模型不存在")
    return FileResponse(model_path, filename=f"{model_id}_best.pt")

# ==================== Celery训练任务 ====================

@celery_app.task(bind=True)
def train_model(
    self,
    dataset_id: str,
    model_size: str,
    epochs: int,
    imgsz: int,
    batch: int,
    patience: int,
):
    """
    YOLOv8模型微调训练任务

    训练流程：
    1. 加载预训练模型
    2. 配置训练参数和回调
    3. 执行训练
    4. 保存模型和指标
    5. 报告结果

    Args:
        dataset_id: 数据集ID
        model_size: 模型大小（yolov8n/s/m/l/x）
        epochs: 训练轮数
        imgsz: 输入尺寸
        batch: 批次大小
        patience: 早停耐心值
    """
    import threading
    import torch
    from ultralytics import YOLO
    import time

    # 训练进度状态
    class TrainingState:
        epoch = 0
        total_epochs = epochs
        running = False
        logs = []

    state = TrainingState()

    # 保存task self引用以供线程中使用
    _task_self = self
    _task_id = self.request.id if self.request else None
    print(f"[TASK] train_model started, task_id={_task_id}")
    print(f"[TASK] self.request type={type(self.request)}, id={getattr(self.request, 'id', 'NO_ATTR')}")
    print(f"[TASK] _task_id stored: {_task_id}")

    def update_progress(epoch_pct, current_epoch, total_epochs):
        """更新训练进度"""
        log_msg = f"Epoch {current_epoch}/{total_epochs} - 进度: {epoch_pct}%"
        state.logs.append({
            "time": time.strftime("%H:%M:%S"),
            "epoch": current_epoch,
            "message": log_msg,
        })
        if len(state.logs) > 50:
            state.logs[:] = state.logs[-50:]
        try:
            # 使用捕获的 _task_id 直接调用 backend.store_result
            if _task_id:
                meta = {
                    "epoch_pct": epoch_pct,
                    "current_epoch": current_epoch,
                    "total_epochs": total_epochs,
                    "logs": state.logs,
                }
                _task_self.backend.store_result(_task_id, meta, "PROGRESS", request=_task_self.request)
                print(f"[PROGRESS] backend.store_result called with pct={epoch_pct}, task_id={_task_id}")
            else:
                print(f"[PROGRESS] store_result SKIPPED - no _task_id")
        except Exception as e:
            print(f"[PROGRESS] store_result FAILED: {type(e).__name__}: {e}")

    try:
        # 保存原始torch.load
        _original_torch_load = torch.load
        # 禁用weights_only以加载模型
        def _patched_torch_load(*args, **kwargs):
            kwargs.pop('weights_only', None)  # 移除已有的 weights_only 参数
            return _original_torch_load(*args, weights_only=False, **kwargs)
        torch.load = _patched_torch_load

        yaml_path = DATASETS_ROOT / dataset_id / "dataset.yaml"
        run_id = str(uuid.uuid4())[:8]
        # YOLO 实际保存路径: runs/detect/data/models/<run_id>/
        yolo_run_dir = Path("runs/detect") / "data" / "models" / run_id
        save_dir = MODELS_ROOT / run_id

        # 加载预训练模型
        # YOLO11 模型命名转换：yolov8n -> yolo11n
        model_name = model_size.replace('yolov8', 'yolo11')
        pretrained_path = PRETRAINED_MODELS_ROOT / f"{model_name}.pt"
        if not pretrained_path.exists():
            pretrained_path = PRETRAINED_MODELS_ROOT / "yolo11n.pt"
        model = YOLO(str(pretrained_path))

        state.total_epochs = epochs
        state.running = True

        # 备用方案：轮询results.csv获取真实进度（YOLO回调在Celery中可能不触发）
        import threading
        import os
        import re
        import subprocess
        import sys
        stop_polling = threading.Event()
        results_csv_path = [None]  # 用列表以便在线程中修改
        batch_progress = [0, 0, 0]  # [current_epoch, current_batch, total_batches]

        def parse_yolo_progress(line):
            """解析YOLO进度条行，提取epoch和batch进度"""
            # 匹配格式: "       2/50         0G      2.038      2.059      1.432         42        640: 27% ━━━───────── 77/284 17.9s/it 23:18<1:01:41"
            # 格式: epoch/total_epochs batch_progress% batch/total_batches
            pattern = r'(\d+)/(\d+).*?(\d+)/(\d+)\s+\d+\.\d+s/it'
            match = re.search(pattern, line)
            if match:
                current_epoch = int(match.group(1))
                total_epochs = int(match.group(2))
                current_batch = int(match.group(3))
                total_batches = int(match.group(4))
                return current_epoch, total_epochs, current_batch, total_batches
            return None

        def poll_results_csv():
            """轮询results.csv获取训练进度"""
            import time
            print(f"[POLL] Thread started for run_id={run_id}, epochs={epochs}")
            # 持续等待results.csv出现（在整个训练期间）
            check_count = 0
            last_epoch = 0
            while not stop_polling.is_set():
                check_count += 1
                for candidate in [
                    str(Path("runs/detect") / "data" / "models" / run_id / "results.csv"),
                    str(MODELS_ROOT / run_id / "results.csv"),
                    str(save_dir / "results.csv"),
                ]:
                    if os.path.exists(candidate):
                        results_csv_path[0] = candidate
                        print(f"[POLL] Found results.csv at {results_csv_path[0]}")
                        break

                if results_csv_path[0]:
                    # 找到后开始轮询
                    print(f"[POLL] Polling started for {results_csv_path[0]}, epochs={epochs}")
                    while not stop_polling.is_set():
                        try:
                            if not os.path.exists(results_csv_path[0]):
                                time.sleep(2)
                                continue
                            import pandas as pd
                            df = pd.read_csv(results_csv_path[0])
                            if not df.empty and 'epoch' in df.columns:
                                current_epoch = int(df['epoch'].iloc[-1]) + 1
                                if current_epoch > last_epoch:
                                    last_epoch = current_epoch
                                    pct = int(current_epoch / epochs * 100)
                                    print(f"[POLL] Progress: epoch={current_epoch}/{epochs}, pct={pct}%")
                                    update_progress(pct, current_epoch, epochs)
                                    batch_progress[0] = current_epoch
                            time.sleep(5)
                        except Exception:
                            time.sleep(5)
                            continue
                else:
                    # 每10秒打印一次等待消息
                    if check_count % 10 == 0:
                        print(f"[POLL] Waiting for results.csv... ({check_count}s elapsed)")
                    time.sleep(1)

        def capture_yolo_progress():
            """实时解析Celery日志中的YOLO进度条获取批次进度"""
            import time
            import re

            print(f"[PROGRESS] Starting YOLO output capture for run_id={run_id}")
            log_file = Path("/tmp/celery.log")
            last_pos = log_file.stat().st_size if log_file.exists() else 0
            last_epoch = 0
            last_pct = 0

            # ANSI转义序列清除
            ansi_escape = re.compile(r'\x1b\[[0-9;]*K|\r')

            while not stop_polling.is_set():
                try:
                    if log_file.exists():
                        with open(log_file, 'r') as f:
                            f.seek(last_pos)
                            new_lines = f.readlines()
                            last_pos = f.tell()

                            for raw_line in new_lines:
                                # 移除ANSI转义序列
                                line = ansi_escape.sub('', raw_line)
                                # 匹配YOLO进度条格式: "       2/50         0G      2.038      2.059      1.432         42        640: 27% ━━━───────── 77/284 17.9s/it 23:18<1:01:41"
                                match = re.search(r'(\d+)/(\d+)\s+\d+G\s+[\d.]+\s+[\d.]+\s+[\d.]+\s+\d+\s+\d+:\s*(\d+)%\s+.*?(\d+)/(\d+)\s+', line)
                                if match:
                                    current_epoch = int(match.group(1))
                                    total_epochs = int(match.group(2))
                                    batch_pct = int(match.group(3))
                                    current_batch = int(match.group(4))
                                    total_batches = int(match.group(5))

                                    # 计算总进度: (epoch-1 + batch/total_batches) / total_epochs * 100
                                    if total_epochs > 0 and total_batches > 0:
                                        epoch_fraction = (current_epoch - 1) / total_epochs
                                        batch_fraction = current_batch / total_batches / total_epochs
                                        total_pct = min(99, int((epoch_fraction + batch_fraction) * 100))
                                        update_progress(total_pct, current_epoch, total_epochs)

                    time.sleep(2)
                except Exception as e:
                    print(f"[PROGRESS] Exception in capture thread: {e}")
                    time.sleep(2)
                    continue

        polling_thread = threading.Thread(target=poll_results_csv, daemon=True)
        polling_thread.start()

        # 同时启动YOLO进度捕获线程
        progress_thread = threading.Thread(target=capture_yolo_progress, daemon=True)
        progress_thread.start()

        print(f"[POLL] Started polling thread for run_id={run_id}, epochs={epochs}")

        # 定义回调函数用于跟踪进度
        def on_train_epoch_end_callback(trainer):
            """每个epoch结束后更新进度"""
            try:
                current_epoch = getattr(trainer, 'epoch', 0) + 1
                total_epochs = getattr(trainer, 'epochs', epochs)
                state.epoch = current_epoch
                # 限制进度百分比不超过100
                pct = min(100, int(current_epoch / total_epochs * 100)) if total_epochs > 0 else 0
                update_progress(pct, current_epoch, total_epochs)
                print(f"[CALLBACK] on_train_epoch_end called: epoch={current_epoch}/{total_epochs}, pct={pct}%")
            except Exception as e:
                print(f"[CALLBACK] Callback error: {e}")

        # 注册回调
        print(f"[CALLBACK] Registering callbacks for model")
        model.add_callback("on_train_epoch_end", on_train_epoch_end_callback)
        print(f"[CALLBACK] Callbacks registered: {list(model.callbacks.keys())}")

        # 训练配置
        # YOLO 会保存到 data/models/<run_id>/weights/
        train_config = {
            "data": str(yaml_path),
            "epochs": epochs,
            "imgsz": imgsz,
            "batch": batch,
            "patience": patience,
            "project": str(MODELS_ROOT),
            "name": run_id,
            "exist_ok": True,
            "verbose": False,
        }

        # 执行训练
        results = model.train(**train_config)

        # 获取训练结果 - YOLO 实际保存到 runs/detect/<project>/<name>/weights/
        final_metrics = {}
        # YOLO 创建的目录: runs/detect/data/models/<run_id>/
        yolo_run_dir = Path("runs/detect") / "data" / "models" / run_id
        model_path = str(yolo_run_dir / "weights" / "best.pt")

        # 检查实际保存位置
        import os
        possible_paths = [
            # YOLO 实际保存路径 (project="data/models", name=<run_id>)
            str(yolo_run_dir / "weights" / "best.pt"),
            str(yolo_run_dir / "weights" / "last.pt"),
            # 旧路径 (相对于 save_dir)
            str(save_dir / "weights" / "best.pt"),
            str(save_dir / "weights" / "last.pt"),
            # 直接在 MODELS_ROOT 下
            str(MODELS_ROOT / run_id / "weights" / "best.pt"),
            str(MODELS_ROOT / run_id / "weights" / "last.pt"),
        ]
        for p in possible_paths:
            if os.path.exists(p):
                model_path = p
                break

        # 检查是否生成了模型文件
        if not os.path.exists(model_path):
            raise Exception(f"训练未生成模型文件: best.pt 或 last.pt 不存在于 {save_dir}/weights/")

        # 读取训练结果 (YOLO 实际保存路径)
        results_csv_options = [
            # YOLO 实际保存路径
            yolo_run_dir / "results.csv",
            # 旧路径
            save_dir / "results.csv",
            MODELS_ROOT / run_id / "results.csv",
        ]
        results_csv = None
        for rs in results_csv_options:
            if rs.exists():
                results_csv = rs
                break
        if results_csv:
            # 简单解析最后的指标
            try:
                import pandas as pd
                df = pd.read_csv(results_csv)
                if not df.empty:
                    last_row = df.iloc[-1]
                    final_metrics = {
                        'train_loss': float(last_row.get('train/box_loss', 0)),
                        'val_loss': float(last_row.get('val/box_loss', 0)),
                        'map50': float(last_row.get('metrics/mAP50(B)', 0)),
                        'map': float(last_row.get('metrics/mAP50-95(B)', 0)),
                    }
            except:
                pass

        # 上传模型到MinIO
        try:
            minio_url = upload_model_to_minio(model_path, run_id)
            final_metrics["minio_url"] = minio_url
        except Exception as e:
            print(f"上传MinIO失败: {e}")

        # 保存训练记录到PostgreSQL
        try:
            db = SessionLocal()
            record = ModelRecord(
                id=str(uuid.uuid4())[:8],
                dataset_id=dataset_id,
                run_id=run_id,
                model_size=model_size,
                epochs=epochs,
                status="SUCCESS",
                model_path=model_path,
                minio_url=final_metrics.get("minio_url"),
                metrics_json=json.dumps(final_metrics),
                created_at=time.time(),
                finished_at=time.time(),
            )
            db.add(record)
            db.commit()
            db.close()
        except Exception as e:
            print(f"保存训练记录失败: {e}")

        # 更新最终进度
        stop_polling.set()
        state.running = False
        update_progress(100, epochs, epochs)

        return {
            "metrics": final_metrics,
            "model_path": model_path,
            "run_id": run_id,
            "total_epochs": epochs,
            "status": "SUCCESS"
        }

    except Exception as exc:
        stop_polling.set()
        # 保存失败记录到PostgreSQL
        run_id_safe = "unknown"
        try:
            if 'run_id' in dir():
                run_id_safe = run_id
        except:
            pass

        try:
            db = SessionLocal()
            record = ModelRecord(
                id=str(uuid.uuid4())[:8],
                dataset_id=dataset_id,
                run_id=run_id_safe,
                model_size=model_size,
                epochs=epochs,
                status="FAILURE",
                metrics_json=json.dumps({"error": str(exc)}),
                created_at=time.time(),
                finished_at=time.time(),
            )
            db.add(record)
            db.commit()
            db.close()
        except Exception as db_err:
            print(f"保存失败记录失败: {db_err}")

        # 返回错误而不是抛出异常，避免Celery的失败处理
        return {"error": str(exc), "status": "FAILED"}