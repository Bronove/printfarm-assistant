from __future__ import annotations

import argparse
import collections
import json
import math
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any, Iterable

ROOT = Path(__file__).resolve().parent
PROFILE_PATH = ROOT / "acceptance" / "3d-preview-v1.json"

CORE_NS = "http://schemas.microsoft.com/3dmanufacturing/core/2015/02"


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _issue(level: str, code: str, message: str, **details: Any) -> dict[str, Any]:
    item: dict[str, Any] = {
        "level": level,
        "code": code,
        "message": message,
    }
    if details:
        item["details"] = details
    return item


def load_profile(path: Path = PROFILE_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _select_plate_gcode(archive: zipfile.ZipFile, plate: int) -> str:
    names = [
        name for name in archive.namelist()
        if name.startswith("Metadata/plate_") and name.endswith(".gcode")
    ]
    if not names:
        raise ValueError("切片包中没有 Metadata/plate_*.gcode")
    preferred = f"Metadata/plate_{max(1, int(plate))}.gcode"
    if preferred in names:
        return preferred
    numeric = []
    for name in names:
        stem = name.removeprefix("Metadata/plate_").removesuffix(".gcode")
        if stem.isdigit():
            numeric.append((int(stem), name))
    return sorted(numeric)[0][1] if numeric else sorted(names)[0]


def _validate_package_structure(
    archive: zipfile.ZipFile,
    issues: list[dict[str, Any]],
) -> tuple[list[str], str]:
    names = set(archive.namelist())
    required = ("[Content_Types].xml", "_rels/.rels")
    for name in required:
        if name not in names:
            issues.append(_issue(
                "error",
                "package.missing-entry",
                f"3MF 包缺少必需入口 {name}",
                entry=name,
            ))

    model_parts = sorted(name for name in names if name.lower().endswith(".model"))
    if not model_parts:
        issues.append(_issue(
            "error",
            "package.missing-model",
            "3MF 包中没有 .model 三维模型部件",
        ))

    for name in ("[Content_Types].xml", "_rels/.rels", *model_parts):
        if name not in names:
            continue
        try:
            ET.fromstring(archive.read(name))
        except ET.ParseError as exc:
            issues.append(_issue(
                "error",
                "package.invalid-xml",
                f"{name} 不是合法 XML：{exc}",
                entry=name,
            ))
    return model_parts, ""


def _mesh_statistics(vertices: list[tuple[float, float, float]],
                     triangles: list[tuple[int, int, int]]) -> dict[str, Any]:
    bad_indices = 0
    degenerate = 0
    non_finite = 0
    for x, y, z in vertices:
        if not all(math.isfinite(value) for value in (x, y, z)):
            non_finite += 1
    undirected = collections.Counter()
    directed = collections.Counter()
    signed_volume = 0.0
    for triangle in triangles:
        if any(index < 0 or index >= len(vertices) for index in triangle):
            bad_indices += 1
            continue
        if len(set(triangle)) < 3:
            degenerate += 1
            continue
        for index in range(3):
            a = triangle[index]
            b = triangle[(index + 1) % 3]
            undirected[tuple(sorted((a, b)))] += 1
            directed[(a, b)] += 1
        ax, ay, az = vertices[triangle[0]]
        bx, by, bz = vertices[triangle[1]]
        cx, cy, cz = vertices[triangle[2]]
        signed_volume += (
            ax * (by * cz - bz * cy)
            + ay * (bz * cx - bx * cz)
            + az * (bx * cy - by * cx)
        ) / 6.0
    non_manifold = sum(1 for count in undirected.values() if count != 2)
    winding_errors = 0
    for (a, b), count in undirected.items():
        if count != 2:
            continue
        if directed[(a, b)] != 1 or directed[(b, a)] != 1:
            winding_errors += 1
    return {
        "vertices": len(vertices),
        "triangles": len(triangles),
        "bad_indices": bad_indices,
        "degenerate": degenerate,
        "non_finite_vertices": non_finite,
        "non_manifold_edges": non_manifold,
        "winding_errors": winding_errors,
        "signed_volume": signed_volume,
    }


def validate_3mf_meshes(
    artifact: Path,
    profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    profile = profile or load_profile()
    issues: list[dict[str, Any]] = []
    meshes: list[dict[str, Any]] = []
    max_errors = int(profile["mesh"].get("max_reported_errors", 20))

    try:
        with zipfile.ZipFile(artifact) as archive:
            corrupt = archive.testzip()
            if corrupt:
                issues.append(_issue(
                    "error",
                    "package.crc",
                    f"3MF 压缩包 CRC 校验失败：{corrupt}",
                    entry=corrupt,
                ))
            model_parts, _ = _validate_package_structure(archive, issues)
            for part_name in model_parts:
                try:
                    root = ET.fromstring(archive.read(part_name))
                except (KeyError, ET.ParseError):
                    continue
                for element in root.iter():
                    if _local_name(element.tag) != "object":
                        continue
                    object_type = (element.get("type") or "model").lower()
                    if object_type not in {"model", "solidsupport"}:
                        continue
                    vertices: list[tuple[float, float, float]] = []
                    triangles: list[tuple[int, int, int]] = []
                    for node in element.iter():
                        node_name = _local_name(node.tag)
                        if node_name == "vertex":
                            try:
                                vertices.append((
                                    float(node.attrib["x"]),
                                    float(node.attrib["y"]),
                                    float(node.attrib["z"]),
                                ))
                            except (KeyError, ValueError):
                                issues.append(_issue(
                                    "error",
                                    "mesh.invalid-vertex",
                                    f"{part_name} 中存在无效顶点",
                                    entry=part_name,
                                ))
                        elif node_name == "triangle":
                            try:
                                triangles.append((
                                    int(node.attrib["v1"]),
                                    int(node.attrib["v2"]),
                                    int(node.attrib["v3"]),
                                ))
                            except (KeyError, ValueError):
                                issues.append(_issue(
                                    "error",
                                    "mesh.invalid-triangle",
                                    f"{part_name} 中存在无效三角面引用",
                                    entry=part_name,
                                ))
                    if not vertices and not triangles:
                        continue
                    stats = _mesh_statistics(vertices, triangles)
                    stats.update({
                        "part": part_name,
                        "object_id": element.get("id"),
                        "object_type": object_type,
                    })
                    meshes.append(stats)
                    if len(issues) >= max_errors:
                        break
                if len(issues) >= max_errors:
                    break
    except (OSError, zipfile.BadZipFile) as exc:
        issues.append(_issue(
            "error",
            "package.unreadable",
            f"无法读取 3MF：{exc}",
        ))

    if not meshes and not any(item["code"] == "package.missing-model" for item in issues):
        issues.append(_issue(
            "warning",
            "mesh.none",
            "没有找到需要深度校验的 model/solidsupport 网格",
        ))
    for mesh in meshes:
        label = f"{mesh['part']} 对象 {mesh['object_id']}"
        if profile["mesh"].get("require_manifold_edges", True) and mesh["non_manifold_edges"]:
            issues.append(_issue(
                "error",
                "mesh.non-manifold",
                f"{label} 有 {mesh['non_manifold_edges']} 条非流形边",
                **mesh,
            ))
        if profile["mesh"].get("require_consistent_winding", True) and mesh["winding_errors"]:
            issues.append(_issue(
                "error",
                "mesh.winding",
                f"{label} 有 {mesh['winding_errors']} 条方向不一致的共享边",
                **mesh,
            ))
        if profile["mesh"].get("require_positive_volume", True) and mesh["signed_volume"] <= 0:
            issues.append(_issue(
                "error",
                "mesh.negative-volume",
                f"{label} 的闭合网格体积不是正值",
                signed_volume=mesh["signed_volume"],
            ))
        for key, code, message in (
            ("bad_indices", "mesh.index-range", "三角面引用了不存在的顶点"),
            ("degenerate", "mesh.degenerate", "存在重复顶点的退化三角面"),
            ("non_finite_vertices", "mesh.non-finite", "存在 NaN 或无穷大顶点"),
        ):
            if mesh[key]:
                issues.append(_issue(
                    "error",
                    code,
                    f"{label} {message}：{mesh[key]}",
                    count=mesh[key],
                ))

    return {
        "ok": not any(item["level"] == "error" for item in issues),
        "issues": issues,
        "metrics": {"mesh_count": len(meshes), "meshes": meshes},
    }


def _scan_raw_gcode(data: bytes) -> dict[str, Any]:
    text = data.decode("utf-8", errors="replace")
    layer_changes = 0
    extruding_moves = 0
    linear_extruding_moves = 0
    arc_extruding_moves = 0
    z_values: list[float] = []
    line_widths: list[float] = []
    layer_heights: list[float] = []
    current_e = 0.0
    absolute_e = False
    layer_started = False
    current_x = current_y = current_z = 0.0
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith(";"):
            comment = line[1:].strip()
            if comment == "CHANGE_LAYER":
                layer_changes += 1
                layer_started = True
            elif comment.startswith("Z_HEIGHT:"):
                try:
                    z_values.append(float(comment[9:].strip()))
                except ValueError:
                    pass
            elif comment.startswith("LINE_WIDTH:"):
                try:
                    line_widths.append(float(comment[11:].strip()))
                except ValueError:
                    pass
            elif comment.startswith("LAYER_HEIGHT:"):
                try:
                    layer_heights.append(float(comment[14:].strip()))
                except ValueError:
                    pass
            continue
        if line.startswith(("M82", "M83")):
            absolute_e = line.startswith("M82")
            continue
        command = line[:2]
        if command not in {"G0", "G1", "G2", "G3"}:
            continue
        values: dict[str, float] = {}
        for token in line.split():
            if len(token) < 2 or token[0] not in "XYZEFIJR":
                continue
            try:
                values[token[0]] = float(token[1:])
            except ValueError:
                continue
        previous = (current_x, current_y, current_z)
        next_e = values.get("E", current_e)
        delta_e = next_e - current_e if absolute_e else values.get("E", 0.0)
        current_e = next_e
        current_x = values.get("X", current_x)
        current_y = values.get("Y", current_y)
        current_z = values.get("Z", current_z)
        moved = (
            abs(current_x - previous[0])
            + abs(current_y - previous[1])
            + abs(current_z - previous[2])
        ) > 1e-7
        arc_geometry = (
            command in {"G2", "G3"}
            and (
                moved
                or abs(values.get("I", 0.0)) + abs(values.get("J", 0.0)) > 1e-7
                or abs(values.get("R", 0.0)) > 1e-7
            )
        )
        if layer_started and delta_e > 1e-7 and (moved or arc_geometry):
            extruding_moves += 1
            if arc_geometry:
                arc_extruding_moves += 1
            else:
                linear_extruding_moves += 1
    return {
        "layer_changes": layer_changes,
        "extruding_moves": extruding_moves,
        "linear_extruding_moves": linear_extruding_moves,
        "arc_extruding_moves": arc_extruding_moves,
        "z_values": z_values,
        "line_widths": line_widths,
        "layer_heights": layer_heights,
    }


def validate_gcode_toolpath(
    artifact: Path,
    plate: int = 1,
    profile: dict[str, Any] | None = None,
) -> dict[str, Any]:
    profile = profile or load_profile()
    issues: list[dict[str, Any]] = []
    metrics: dict[str, Any] = {}
    started = time.perf_counter()

    try:
        import toolpath_preview
    except ImportError:
        sys.path.insert(0, str(ROOT))
        import toolpath_preview

    try:
        with zipfile.ZipFile(artifact) as archive:
            gcode_name = _select_plate_gcode(archive, plate)
            gcode = archive.read(gcode_name)
    except (OSError, zipfile.BadZipFile, ValueError) as exc:
        issues.append(_issue(
            "error",
            "toolpath.unreadable",
            f"无法读取切片刀路：{exc}",
        ))
        return {"ok": False, "issues": issues, "metrics": metrics}

    raw = _scan_raw_gcode(gcode)
    try:
        segments, ranges, seams = toolpath_preview._parse_gcode(gcode)
        parse_ms = (time.perf_counter() - started) * 1000.0
        payload_started = time.perf_counter()
        last_payload = toolpath_preview._payload_for_layer(
            (segments, ranges, seams),
            len(ranges) - 1 if ranges else 0,
        )
        payload_ms = (time.perf_counter() - payload_started) * 1000.0
    except Exception as exc:  # Keep the gate reporting malformed input.
        issues.append(_issue(
            "error",
            "toolpath.parse",
            f"刀路解析失败：{exc}",
        ))
        return {"ok": False, "issues": issues, "metrics": metrics}

    layer_count = len(ranges)
    seam_layer_counts = collections.Counter(
        int(round(seams[index + 3]))
        for index in range(0, len(seams), 4)
    )
    metrics.update({
        "gcode_entry": gcode_name,
        "gcode_bytes": len(gcode),
        "layer_count": layer_count,
        "raw_layer_changes": raw["layer_changes"],
        "segment_count": len(segments) // 9,
        "raw_extruding_moves": raw["extruding_moves"],
        "raw_linear_extruding_moves": raw["linear_extruding_moves"],
        "raw_arc_extruding_moves": raw["arc_extruding_moves"],
        "seam_count": len(seams) // 4,
        "seams_by_layer": dict(sorted(seam_layer_counts.items())),
        "parse_ms": round(parse_ms, 3),
        "layer_payload_ms": round(payload_ms, 3),
        "layer_payload_count": last_payload.get("count", 0),
    })

    if layer_count <= 0:
        issues.append(_issue(
            "error",
            "toolpath.no-layers",
            "G-code 没有生成可用打印层",
        ))
    else:
        if len(ranges) != layer_count:
            issues.append(_issue(
                "error",
                "toolpath.layer-range",
                "刀路层范围数量不一致",
            ))
        z_values = [item[2] for item in ranges]
        metrics["ztop_first"] = z_values[0]
        metrics["ztop_last"] = z_values[-1]
        if profile["toolpath"].get("require_monotonic_ztop", True):
            if any(b + 1e-6 < a for a, b in zip(z_values, z_values[1:])):
                issues.append(_issue(
                    "error",
                    "toolpath.ztop-order",
                    "打印层 Z 高度不是单调递增",
                ))
        if metrics["segment_count"] <= 0:
            issues.append(_issue(
                "error",
                "toolpath.no-segments",
                "G-code 没有可预览的挤出段",
            ))
        if (
            raw["arc_extruding_moves"] == 0
            and metrics["segment_count"] != raw["extruding_moves"]
        ):
            issues.append(_issue(
                "error",
                "toolpath.segment-count",
                "预览挤出段数量与原始 G-code 不一致",
                parsed=metrics["segment_count"],
                raw=raw["extruding_moves"],
            ))
        if metrics["segment_count"] < raw["extruding_moves"]:
            issues.append(_issue(
                "error",
                "toolpath.missing-arc",
                "圆弧或直线挤出段没有被完整转换到预览",
                parsed=metrics["segment_count"],
                source_moves=raw["extruding_moves"],
                arcs=raw["arc_extruding_moves"],
            ))
        if any(count <= 0 for _, count in seam_layer_counts.items()):
            issues.append(_issue(
                "error",
                "toolpath.seam-count",
                "Z 缝层计数出现非正数",
            ))
        if any(layer < 0 or layer >= layer_count for layer in seam_layer_counts):
            issues.append(_issue(
                "error",
                "toolpath.seam-layer",
                "Z 缝层号超出打印层范围",
                layers=sorted(seam_layer_counts),
                layer_count=layer_count,
            ))
        if profile["toolpath"].get("require_closed_outer_walls", True) and not seam_layer_counts:
            issues.append(_issue(
                "error",
                "toolpath.no-closed-outer-wall",
                "没有检测到闭合外墙，Z 缝不应被标记",
            ))

    if raw["line_widths"] and any(value <= 0 for value in raw["line_widths"]):
        issues.append(_issue(
            "error",
            "toolpath.line-width",
            "LINE_WIDTH 存在非正数",
        ))
    if (
        profile["toolpath"].get("require_positive_layer_height", True)
        and raw["layer_heights"]
        and any(value <= 0 for value in raw["layer_heights"])
    ):
        issues.append(_issue(
            "error",
            "toolpath.layer-height",
            "LAYER_HEIGHT 存在非正数",
        ))

    return {"ok": not any(item["level"] == "error" for item in issues),
            "issues": issues, "metrics": metrics}


def validate_preview_payload(payload: dict[str, Any]) -> dict[str, Any]:
    issues: list[dict[str, Any]] = []
    try:
        layer_count = int(payload["layerCount"])
        layer = int(payload["layer"])
        count = int(payload["count"])
        positions = payload["positions"]
        widths = payload["widths"]
        heights = payload["heights"]
        features = payload["features"]
        seams = payload["seams"]
    except (KeyError, TypeError, ValueError) as exc:
        return {
            "ok": False,
            "issues": [_issue(
                "error",
                "preview.schema",
                f"刀路预览响应字段不完整：{exc}",
            )],
            "metrics": {},
        }

    if layer_count <= 0:
        issues.append(_issue("error", "preview.layer-count", "layerCount 必须大于 0"))
    if layer < 0 or layer >= layer_count:
        issues.append(_issue(
            "error",
            "preview.layer",
            "当前层号超出 layerCount 范围",
            layer=layer,
            layer_count=layer_count,
        ))
    if count != len(widths) or count != len(heights) or count != len(features):
        issues.append(_issue(
            "error",
            "preview.array-length",
            "段数与 widths/heights/features 长度不一致",
        ))
    if len(positions) != count * 6:
        issues.append(_issue(
            "error",
            "preview.position-length",
            "positions 必须每个挤出段包含两个 xyz 点",
        ))
    if len(seams) % 4:
        issues.append(_issue(
            "error",
            "preview.seam-stride",
            "Z 缝数组必须使用 x/y/z/layer 四元组",
        ))

    values = [*positions, *widths, *heights, *seams]
    if any(not isinstance(value, (int, float)) or not math.isfinite(value)
           for value in values):
        issues.append(_issue(
            "error",
            "preview.non-finite",
            "预览响应包含非数值或非有限值",
        ))
    if any(float(width) <= 0 for width in widths):
        issues.append(_issue("error", "preview.width", "挤出线宽必须为正"))
    if any(float(height) <= 0 for height in heights):
        issues.append(_issue("error", "preview.height", "层高必须为正"))
    if any(int(feature) < 0 or int(feature) > 14 for feature in features):
        issues.append(_issue(
            "error",
            "preview.feature",
            "特征角色超出 UI 调色板范围",
        ))
    for index in range(0, len(seams), 4):
        seam_layer = int(round(seams[index + 3]))
        if seam_layer < 0 or seam_layer >= layer_count:
            issues.append(_issue(
                "error",
                "preview.seam-layer",
                "Z 缝的层号超出 layerCount 范围",
                seam_index=index // 4,
                seam_layer=seam_layer,
                layer_count=layer_count,
            ))
            break
    for index in range(0, len(positions), 6):
        if math.dist(
            positions[index:index + 3],
            positions[index + 3:index + 6],
        ) <= 1e-7:
            issues.append(_issue(
                "error",
                "preview.zero-length",
                "预览中包含零长度挤出段",
                segment_index=index // 6,
            ))
            break
    return {
        "ok": not any(item["level"] == "error" for item in issues),
        "issues": issues,
        "metrics": {
            "layer_count": layer_count,
            "layer": layer,
            "segment_count": count,
            "seam_count": len(seams) // 4,
        },
    }


def validate_screenshot(
    screenshot: Path,
    profile: dict[str, Any] | None = None,
    expected_seams: int | None = None,
) -> dict[str, Any]:
    profile = profile or load_profile()
    try:
        from PIL import Image
        import numpy as np
        from scipy import ndimage
    except ImportError as exc:
        return {
            "ok": False,
            "issues": [_issue(
                "error",
                "visual.dependency",
                f"截图校验需要 Pillow、numpy 和 scipy：{exc}",
            )],
            "metrics": {},
        }

    try:
        image = np.asarray(Image.open(screenshot).convert("RGB"), dtype=np.int16)
    except (OSError, ValueError) as exc:
        return {
            "ok": False,
            "issues": [_issue(
                "error",
                "visual.unreadable",
                f"无法读取截图：{exc}",
            )],
            "metrics": {},
        }

    visual = profile["visual"]
    errors: list[dict[str, Any]] = []
    height, width, _ = image.shape
    maximum = image.max(axis=2)
    minimum = image.min(axis=2)
    dark_ratio = float((maximum <= int(visual["dark_max_channel"])).mean())
    bright_ratio = float((maximum >= 180).mean())
    saturated_ratio = float(((maximum - minimum) >= 45).mean())
    pixel_std = float(image.std())

    if width < int(visual["min_width"]) or height < int(visual["min_height"]):
        errors.append(_issue(
            "error",
            "visual.size",
            "三维预览截图尺寸过小",
            width=width,
            height=height,
        ))
    if not (
        float(visual["dark_ratio_min"])
        <= dark_ratio
        <= float(visual["dark_ratio_max"])
    ):
        errors.append(_issue(
            "error",
            "visual.dark-ratio",
            "三维预览背景占比异常，画面可能空白或过曝",
            ratio=round(dark_ratio, 5),
        ))
    if pixel_std < float(visual["pixel_std_min"]):
        errors.append(_issue(
            "error",
            "visual.flat-frame",
            "三维视口亮度和结构变化不足，画面可能没有渲染",
            pixel_std=round(pixel_std, 3),
        ))
    if bright_ratio < float(visual["bright_ratio_min"]):
        errors.append(_issue(
            "error",
            "visual.model-coverage",
            "三维模型在画面中覆盖不足",
            ratio=round(bright_ratio, 5),
        ))
    if saturated_ratio < float(visual["saturated_ratio_min"]):
        errors.append(_issue(
            "error",
            "visual.toolpath-coverage",
            "彩色刀路像素不足，预览可能只剩线框或空壳",
            ratio=round(saturated_ratio, 5),
        ))

    seam_color = np.asarray(visual["seam_color"], dtype=np.int16)
    seam_distance = np.max(np.abs(image - seam_color), axis=2)
    seam_mask = seam_distance <= int(visual["seam_tolerance"])
    seam_pixels = int(seam_mask.sum())
    labels, component_count = ndimage.label(seam_mask)
    sizes = np.bincount(labels.ravel())[1:] if component_count else np.array([])
    visible_components = int((sizes >= 4).sum()) if sizes.size else 0
    required_components = (
        1
        if expected_seams is not None
        else int(visual["seam_min_components"])
    )
    if seam_pixels < int(visual["seam_min_pixels"]):
        errors.append(_issue(
            "error",
            "visual.seam-pixels",
            "白色 Z 缝填缝标记像素不足",
            pixels=seam_pixels,
        ))
    if visible_components < required_components:
        errors.append(_issue(
            "error",
            "visual.seam-components",
            "可见 Z 缝标记数量不足，可能被遮挡、层号错位或未渲染",
            components=visible_components,
            required=required_components,
        ))

    feature_pixels = 0
    for color in visual["feature_colors"]:
        distance = np.max(
            np.abs(image - np.asarray(color, dtype=np.int16)),
            axis=2,
        )
        feature_pixels += int((distance <= int(visual["feature_tolerance"])).sum())
    if feature_pixels < int(visual["feature_min_pixels"]):
        errors.append(_issue(
            "error",
            "visual.feature-colors",
            "走线类型颜色像素不足",
            pixels=feature_pixels,
        ))

    return {
        "ok": not errors,
        "issues": errors,
        "metrics": {
            "width": width,
            "height": height,
            "dark_ratio": round(dark_ratio, 5),
            "pixel_std": round(pixel_std, 3),
            "bright_ratio": round(bright_ratio, 5),
            "saturated_ratio": round(saturated_ratio, 5),
            "seam_pixels": seam_pixels,
            "seam_components": visible_components,
            "feature_pixels": feature_pixels,
        },
    }


def _merge_reports(*reports: dict[str, Any]) -> dict[str, Any]:
    issues: list[dict[str, Any]] = []
    metrics: dict[str, Any] = {}
    for report in reports:
        issues.extend(report.get("issues", []))
        metrics.update(report.get("metrics", {}))
    return {
        "ok": not any(item["level"] == "error" for item in issues),
        "issues": issues,
        "metrics": metrics,
    }


def acceptance_for_artifact(
    artifact: Path,
    plate: int = 1,
    deep_mesh: bool = False,
) -> dict[str, Any]:
    profile = load_profile()
    reports = [validate_gcode_toolpath(artifact, plate, profile)]
    if deep_mesh:
        reports.insert(0, validate_3mf_meshes(artifact, profile))
    report = _merge_reports(*reports)
    report["standard"] = profile["standards"]
    return report


def render_report(report: dict[str, Any]) -> str:
    lines = ["PASS" if report.get("ok") else "FAIL"]
    for item in report.get("issues", []):
        level = item.get("level", "error").upper()
        lines.append(f"{level:7} {item.get('code', '')}: {item.get('message', '')}")
    metrics = report.get("metrics") or {}
    if metrics:
        selected = {
            key: value for key, value in metrics.items()
            if key in {
                "layer_count", "segment_count", "seam_count", "parse_ms",
                "layer_payload_ms", "mesh_count", "dark_ratio",
                "bright_ratio", "saturated_ratio", "seam_pixels",
                "seam_components", "feature_pixels",
            }
        }
        lines.append(json.dumps(selected, ensure_ascii=False, sort_keys=True))
    return "\n".join(lines)


def main(argv: Iterable[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="3D 预览自动验收")
    subparsers = parser.add_subparsers(dest="command", required=True)

    artifact_parser = subparsers.add_parser("artifact")
    artifact_parser.add_argument("path", type=Path)
    artifact_parser.add_argument("--plate", type=int, default=1)
    artifact_parser.add_argument("--deep-mesh", action="store_true")
    artifact_parser.add_argument("--json-out", type=Path)

    preview_parser = subparsers.add_parser("preview-json")
    preview_parser.add_argument("path", type=Path)
    preview_parser.add_argument("--json-out", type=Path)

    screenshot_parser = subparsers.add_parser("screenshot")
    screenshot_parser.add_argument("path", type=Path)
    screenshot_parser.add_argument("--expected-seams", type=int)
    screenshot_parser.add_argument("--json-out", type=Path)

    args = parser.parse_args(list(argv) if argv is not None else None)
    if args.command == "artifact":
        report = acceptance_for_artifact(
            args.path,
            plate=args.plate,
            deep_mesh=args.deep_mesh,
        )
    elif args.command == "preview-json":
        payload = json.loads(args.path.read_text(encoding="utf-8"))
        report = validate_preview_payload(payload)
    else:
        report = validate_screenshot(
            args.path,
            expected_seams=args.expected_seams,
        )

    print(render_report(report))
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(
            json.dumps(report, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    return 0 if report.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
