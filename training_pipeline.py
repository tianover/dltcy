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

# 创建必要的目录
for d in [MODELS_ROOT, PRETRAINED_MODELS_ROOT, DATASETS_ROOT]:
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
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    """健康检查端点"""
    return {"status": "healthy", "service": "training-api"}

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
    progress: Optional[int] = None   # 进度百分比
    current_epoch: Optional[int] = None  # 当前epoch
    total_epochs: Optional[int] = None    # 总epochs
    metrics: Optional[dict] = None   # 训练指标
    model_path: Optional[str] = None # 模型路径
    error: Optional[str] = None      # 错误信息
    logs: Optional[list] = None      # 训练日志

# ==================== 数据集管理 ====================

@app.post("/datasets/upload", response_model=DatasetMeta)
async def upload_dataset(
    images: List[UploadFile] = File(..., description="图像文件"),
    labels: List[UploadFile] = File(..., description="YOLO标注文件"),
    name: str = Form("dataset"),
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

    Returns:
        DatasetMeta: 数据集元数据
    """
    # 检查是否有空文件
    if not images or not labels:
        raise HTTPException(status_code=422, detail="图片或标注文件不能为空")

    # 生成唯一数据集ID
    dataset_id = str(uuid.uuid4())[:8]
    ds_path = DATASETS_ROOT / dataset_id

    # 创建目录结构
    img_path = ds_path / "images" / "train"   # 训练图像
    lbl_path = ds_path / "labels" / "train"   # 训练标注
    img_path.mkdir(parents=True, exist_ok=True)
    lbl_path.mkdir(parents=True, exist_ok=True)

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

    # 生成YAML配置文件
    _write_yaml(ds_path, dataset_id)

    # 创建验证集（从训练集划分10%）
    _split_validation(ds_path)

    # 保存元数据
    meta = DatasetMeta(
        id=dataset_id,
        name=name,
        num_images=len(images),
        num_labels=len(labels),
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


def _write_yaml(ds_path: Path, dataset_id: str):
    """
    生成YOLO数据集配置文件

    Args:
        ds_path: 数据集路径
        dataset_id: 数据集ID
    """
    labels = get_labels()
    names_dict = {i: label for i, label in enumerate(labels)}
    ds_path_abs = ds_path.resolve()
    yaml_content = f"""
# YOLO数据集配置
path: {ds_path_abs}
train: images/train
val: images/val

nc: {len(labels)}  # 类别数量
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
    return TrainStatus(task_id=task.id, status="PENDING")


@app.get("/train/{task_id}", response_model=TrainStatus)
def training_status(task_id: str):
    """
    查询训练进度

    Args:
        task_id: Celery任务ID

    Returns:
        TrainStatus: 当前训练状态
    """
    try:
        result = AsyncResult(task_id, app=celery_app)
        task_state = result.state
    except Exception as e:
        return TrainStatus(
            task_id=task_id,
            status="FAILURE",
            error=f"无法获取任务状态: {str(e)}",
        )

    # 获取保存的训练日志
    logs = []
    if task_state in ["PROGRESS", "SUCCESS"]:
        try:
            if result.info and isinstance(result.info, dict):
                logs = result.info.get("logs", [])
        except:
            pass

    # 处理不同状态
    if task_state == "PROGRESS":
        info = result.info or {}
        return TrainStatus(
            task_id=task_id,
            status="PROGRESS",
            progress=info.get("epoch_pct"),
            current_epoch=info.get("current_epoch"),
            total_epochs=info.get("total_epochs"),
            metrics=info.get("metrics"),
            logs=logs,
        )
    if task_state == "SUCCESS":
        try:
            result_data = {}
            if result.result:
                if isinstance(result.result, dict):
                    result_data = result.result
                elif isinstance(result.result, str):
                    # 尝试解析JSON
                    import json as json_module
                    try:
                        result_data = json_module.loads(result.result)
                    except:
                        pass
        except Exception as e:
            result_data = {}
            print(f"获取结果失败: {e}")

        total_epochs = None
        if isinstance(result_data, dict):
            total_epochs = result_data.get("total_epochs")
            model_path = result_data.get("model_path", "")

        return TrainStatus(
            task_id=task_id,
            status="SUCCESS",
            progress=100,
            current_epoch=total_epochs,
            total_epochs=total_epochs,
            metrics=result_data.get("metrics") if isinstance(result_data, dict) else None,
            model_path=model_path if 'model_path' in dir() else None,
            logs=logs,
        )
    if task_state == "FAILURE":
        try:
            error_msg = str(result.info) if result.info else "未知错误"
        except:
            error_msg = "任务执行失败"
        return TrainStatus(
            task_id=task_id,
            status="FAILURE",
            error=error_msg,
        )

    # PENDING/STARTED等其他状态
    return TrainStatus(
        task_id=task_id,
        status=task_state,
        progress=0,
    )


@app.get("/models")
def list_models():
    """
    获取已训练的模型列表

    Returns:
        模型列表（按修改时间倒序）
    """
    models = []
    for m in MODELS_ROOT.glob("**/best.pt"):
        try:
            if m.exists():
                models.append({
                    "path": str(m),
                    "size_mb": round(m.stat().st_size / 1e6, 1),
                    "modified": m.stat().st_mtime,
                })
        except FileNotFoundError:
            continue  # 跳过不存在的软链接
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
        model_id: 模型目录名

    Returns:
        删除结果
    """
    model_path = MODELS_ROOT / model_id
    if not model_path.exists():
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
    model_path = MODELS_ROOT / model_id / "weights" / "best.pt"
    if not model_path.exists():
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
    try:
        import torch
        from ultralytics import YOLO
        import time

        # 保存原始torch.load
        _original_torch_load = torch.load
        # 禁用weights_only以加载模型
        torch.load = lambda *args, **kwargs: _original_torch_load(*args, **{**kwargs, 'weights_only': False})

        yaml_path = DATASETS_ROOT / dataset_id / "dataset.yaml"
        run_id = str(uuid.uuid4())[:8]
        save_dir = MODELS_ROOT / run_id

        # 训练日志列表
        logs = []

        # 加载预训练模型
        # YOLO11 模型命名转换：yolov8n -> yolo11n
        model_name = model_size.replace('yolov8', 'yolo11')
        pretrained_path = PRETRAINED_MODELS_ROOT / f"{model_name}.pt"
        if not pretrained_path.exists():
            pretrained_path = PRETRAINED_MODELS_ROOT / "yolo11n.pt"
        model = YOLO(str(pretrained_path))

        # 定义回调函数用于跟踪进度
        def on_epoch_end_callback(trainer):
            """每个epoch结束后更新进度"""
            current_epoch = trainer.epoch
            total_epochs = trainer.epochs
            pct = int((current_epoch + 1) / total_epochs * 100)
            log_msg = f"Epoch {current_epoch + 1}/{total_epochs} - 进度: {pct}%"
            logs.append({
                "time": time.strftime("%H:%M:%S"),
                "epoch": current_epoch + 1,
                "message": log_msg,
            })
            if len(logs) > 50:
                logs[:] = logs[-50:]

            self.update_state(
                state="PROGRESS",
                meta={
                    "epoch_pct": pct,
                    "current_epoch": current_epoch + 1,
                    "total_epochs": total_epochs,
                    "logs": logs,
                },
            )

        # 注册回调
        model.add_callback("on_train_epoch_end", on_epoch_end_callback)

        # 训练配置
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

        # 获取训练结果 - YOLO 会保存到 project/name/weights/
        final_metrics = {}
        model_path = str(save_dir / "weights" / "best.pt")

        # 检查实际保存位置
        import os
        possible_paths = [
            str(save_dir / "weights" / "best.pt"),
            str(save_dir / "weights" / "last.pt"),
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

        # 读取训练结果
            results_csv = save_dir / "results.csv"
            if results_csv.exists():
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

        return {
            "metrics": final_metrics,
            "model_path": model_path,
            "run_id": run_id,
            "total_epochs": epochs,
            "status": "SUCCESS"
        }

    except Exception as exc:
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