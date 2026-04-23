#!/usr/bin/env python3
"""
COCO-Hand 数据集转 YOLO 格式（使用 Ultralytics 官方 convert_coco）

流程：
  1. 将 COCO-Hand 自定义 txt 格式 → 标准 COCO JSON
  2. 调用 ultralytics.data.converter.convert_coco 完成转换

原始 COCO-Hand 标注格式（annotations.txt 每行）:
    image_name,xmin,xmax,ymin,ymax,x1,y1,x2,y2,x3,y3,x4,y4,hand

COCO JSON 中的 segmentation 使用四个角点作为 polygon：
    [x1, y1, x2, y2, x3, y3, x4, y4, x1, y1]  (闭合 quadrilateral)

由于 convert_coco(cls91to80=False) 做 category_id - 1，
category_id 需设为 81 以在 YOLO 中得到 class_id = 80。
"""

import json
import shutil
import tempfile
from collections import defaultdict
from pathlib import Path

from PIL import Image

from ultralytics.data.converter import convert_coco

# COCO category ID，convert_coco 会减 1，得到 YOLO class_id = 80
COCO_CATEGORY_ID = 81


def parse_annotations(annotation_path: str) -> dict:
    """
    解析 COCO-Hand annotations.txt
    返回: {image_name: [(xmin, xmax, ymin, ymax, x1, y1, x2, y2, x3, y3, x4, y4), ...]}
    """
    annotations = defaultdict(list)
    with open(annotation_path, "r") as f:
        for line in f:
            parts = line.strip().split(",")
            if len(parts) < 13:
                continue
            try:
                image_name = parts[0]
                xmin, xmax = float(parts[1]), float(parts[2])
                ymin, ymax = float(parts[3]), float(parts[4])
                # 四边形四个角点
                x1, y1 = float(parts[5]), float(parts[6])
                x2, y2 = float(parts[7]), float(parts[8])
                x3, y3 = float(parts[9]), float(parts[10])
                x4, y4 = float(parts[11]), float(parts[12])
            except ValueError:
                # 跳过格式错误的行
                continue
            annotations[image_name].append((xmin, xmax, ymin, ymax, x1, y1, x2, y2, x3, y3, x4, y4))
    return annotations


def build_coco_json(images_dir: Path, annotations: dict) -> dict:
    """
    根据 COCO-Hand 数据构建标准 COCO JSON 结构。
    返回符合 COCO format 的 dict（含 images、annotations、categories）。
    """
    images = []
    anns = []
    image_id = 1
    ann_id = 1

    for img_name, boxes in sorted(annotations.items()):
        img_path = images_dir / img_name
        if not img_path.exists():
            continue

        # 读取图片尺寸
        with Image.open(img_path) as img:
            w, h = img.size

        images.append({
            "id": image_id,
            "file_name": img_name,
            "width": w,
            "height": h,
        })

        for (xmin, xmax, ymin, ymax, x1, y1, x2, y2, x3, y3, x4, y4) in boxes:
            # polygon 闭合四边形: [x1,y1,x2,y2,x3,y3,x4,y4,x1,y1]
            segmentation = [[x1, y1, x2, y2, x3, y3, x4, y4, x1, y1]]
            # axis-aligned bbox
            bbox = [xmin, ymin, xmax - xmin, ymax - ymin]
            area = (xmax - xmin) * (ymax - ymin)

            anns.append({
                "id": ann_id,
                "image_id": image_id,
                "category_id": COCO_CATEGORY_ID,
                "segmentation": segmentation,
                "bbox": bbox,
                "area": area,
                "iscrowd": 0,
            })
            ann_id += 1

        image_id += 1

    categories = [{
        "id": COCO_CATEGORY_ID,
        "name": "hand",
        "supercategory": "hand",
    }]

    return {
        "images": images,
        "annotations": anns,
        "categories": categories,
    }


def convert_dataset(base_dir: Path, images_dir: Path, annotation_path: Path, dataset_name: str):
    """转换单个子集：构建 COCO JSON → 调用 convert_coco → 生成 dataset.yaml"""
    print(f"\n[{dataset_name}]")

    # 步骤1：解析原始标注
    annotations = parse_annotations(str(annotation_path))
    image_names = sorted(annotations.keys())
    print(f"  标注图片数: {len(image_names)}")

    # 步骤2：构建 COCO JSON
    print("  构建 COCO JSON...")
    coco_json = build_coco_json(images_dir, annotations)
    print(f"  COCO JSON: {len(coco_json['images'])} images, {len(coco_json['annotations'])} annotations")

    # 步骤3：输出到 yolo/ 子目录，避免覆盖原始数据
    # 例如: /path/to/COCO-Hand/COCO-Hand-S/yolo/
    output_dir = base_dir / dataset_name / "yolo"
    if output_dir.exists():
        shutil.rmtree(output_dir)

    # 在临时目录创建符合 convert_coco 期望的结构
    # convert_coco 读取 {labels_dir}/*.json，
    # 并期望 {labels_dir}/../images/{split}/ 下有图片
    with tempfile.TemporaryDirectory() as tmpdir:
        tmpdir = Path(tmpdir)

        # 图片放 images/train/
        img_out = tmpdir / "images" / "train"
        img_out.mkdir(parents=True)

        for img_name in image_names:
            src = images_dir / img_name
            if src.exists():
                shutil.copy2(src, img_out / img_name)

        # COCO JSON 放 annotations/
        ann_out = tmpdir / "annotations"
        ann_out.mkdir(parents=True)
        json_path = ann_out / "instances_train.json"
        with open(json_path, "w", encoding="utf-8") as f:
            json.dump(coco_json, f, ensure_ascii=False)
        print(f"  临时 COCO JSON: {json_path}")

        # 步骤4：调用 convert_coco（use_segments=False 输出 bbox 格式，标注平台需要）
        print("  调用 convert_coco(use_segments=False, cls91to80=False)...")
        convert_coco(
            labels_dir=str(ann_out),
            save_dir=str(output_dir),
            use_segments=False,
            cls91to80=False,
        )

    # 步骤5：convert_coco 只生成 labels，图片需手动复制
    final_images_dir = output_dir / "images" / "train"
    final_images_dir.mkdir(parents=True, exist_ok=True)
    for img_name in image_names:
        src = images_dir / img_name
        if src.exists():
            shutil.copy2(src, final_images_dir / img_name)

    print(f"  输出目录: {output_dir}")
    print(f"  图片数量: {len(list(final_images_dir.glob('*')))}")
    print(f"  标签数量: {len(list((output_dir / 'labels' / 'train').glob('*.txt')))}")

    # 步骤6：生成 dataset.yaml
    yaml_content = f"""path: {output_dir.as_posix()}
train: images/train
val: images/train

classes:
  80: hand
"""
    with open(output_dir / "dataset.yaml", "w") as f:
        f.write(yaml_content)
    print(f"  生成 dataset.yaml")


def main():
    base_dir = Path("/Users/luokaikai/Downloads/COCO-Hand-2")

    # COCO-Hand-S
    convert_dataset(
        base_dir=base_dir,
        images_dir=base_dir / "COCO-Hand-S" / "COCO-Hand-S_Images",
        annotation_path=base_dir / "COCO-Hand-S" / "COCO-Hand-S_annotations.txt",
        dataset_name="COCO-Hand-S",
    )

    # COCO-Hand-Big
    convert_dataset(
        base_dir=base_dir,
        images_dir=base_dir / "COCO-Hand-Big" / "COCO-Hand-Big_Images",
        annotation_path=base_dir / "COCO-Hand-Big" / "COCO-Hand-Big_annotations.txt",
        dataset_name="COCO-Hand-Big",
    )

    print("\n转换完成!")


if __name__ == "__main__":
    main()