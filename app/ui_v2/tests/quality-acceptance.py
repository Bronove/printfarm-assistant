# -*- coding: utf-8 -*-
"""3D 预览机器验收：格式、网格、刀路、Z 缝和性能。"""

from __future__ import annotations

import tempfile
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
import sys
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import quality_acceptance


def check(label: str, condition: bool, detail: object = "") -> bool:
    print(("  OK   " if condition else "  FAIL ") + label
          + (f": {detail}" if detail and not condition else ""))
    return bool(condition)


def cube_model(triangles: list[tuple[int, int, int]] | None = None) -> str:
    vertices = (
        (0, 0, 0), (20, 0, 0), (20, 20, 0), (0, 20, 0),
        (0, 0, 10), (20, 0, 10), (20, 20, 10), (0, 20, 10),
    )
    if triangles is None:
        triangles = [
            (0, 2, 1), (0, 3, 2),
            (4, 5, 6), (4, 6, 7),
            (0, 1, 5), (0, 5, 4),
            (3, 7, 6), (3, 6, 2),
            (0, 4, 7), (0, 7, 3),
            (1, 2, 6), (1, 6, 5),
        ]
    vertex_xml = "".join(
        f'<vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in vertices
    )
    triangle_xml = "".join(
        f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in triangles
    )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        '<resources><object id="1" type="model"><mesh>'
        f"<vertices>{vertex_xml}</vertices>"
        f"<triangles>{triangle_xml}</triangles>"
        "</mesh></object></resources>"
        '<build><item objectid="1"/></build>'
        "</model>"
    )


def good_gcode() -> str:
    lines = []
    for layer_index, z in enumerate((0.2, 0.4)):
        lines.extend([
            "; CHANGE_LAYER",
            f"; Z_HEIGHT: {z:.3f}",
            "; LAYER_HEIGHT: 0.2",
            "M83",
            "G90",
            "G1 X10 Y10 F1800",
            "; FEATURE: Outer wall",
            "; LINE_WIDTH: 0.45",
            "G1 X20 Y10 E0.5",
            "G1 X20 Y20 E0.5",
            "G1 X10 Y20 E0.5",
            "G1 X10 Y10 E0.5",
        ])
        if layer_index == 1:
            lines.extend([
                "; FEATURE: Sparse infill",
                "; LINE_WIDTH: 0.42",
                "G1 X12 Y12 E0.3",
                "G1 X18 Y12 E0.3",
            ])
    return "\n".join(lines) + "\n"


def open_wall_gcode() -> str:
    return "\n".join([
        "; CHANGE_LAYER",
        "; Z_HEIGHT: 0.2",
        "; LAYER_HEIGHT: 0.2",
        "M83",
        "G90",
        "G1 X10 Y10 F1800",
        "; FEATURE: Outer wall",
        "; LINE_WIDTH: 0.45",
        "G1 X20 Y10 E0.5",
        "G1 X20 Y20 E0.5",
        "G1 X10 Y20 E0.5",
    ]) + "\n"


def arc_gcode() -> str:
    return "\n".join([
        "; CHANGE_LAYER",
        "; Z_HEIGHT: 0.2",
        "; LAYER_HEIGHT: 0.2",
        "M83",
        "G90",
        "G1 X10 Y10 F1800",
        "; FEATURE: Outer wall",
        "; LINE_WIDTH: 0.45",
        "G3 X20 Y10 I5 J0 E0.5",
        "G3 X10 Y10 I-5 J0 E0.5",
    ]) + "\n"


def write_3mf(
    path: Path,
    gcode: str | None,
    model: str | None = None,
) -> None:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "[Content_Types].xml",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="model" ContentType="application/'
            'vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
            '<Override PartName="/Metadata/plate_1.gcode" '
            'ContentType="text/plain"/>'
            "</Types>",
        )
        archive.writestr(
            "_rels/.rels",
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/'
            'package/2006/relationships">'
            '<Relationship Id="rel0" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" '
            'Target="/3D/3dmodel.model"/>'
            "</Relationships>",
        )
        archive.writestr("3D/3dmodel.model", model or cube_model())
        if gcode is not None:
            archive.writestr("Metadata/plate_1.gcode", gcode)


def performance_gcode() -> str:
    profile = quality_acceptance.load_profile()
    layers = int(profile["performance"]["synthetic_layers"])
    segments_per_layer = int(
        profile["performance"]["synthetic_segments_per_layer"]
    )
    lines = ["M83", "G90"]
    for layer in range(layers):
        lines.extend([
            "; CHANGE_LAYER",
            f"; Z_HEIGHT: {0.2 * (layer + 1):.3f}",
            "; LAYER_HEIGHT: 0.2",
            "; FEATURE: Outer wall",
            "; LINE_WIDTH: 0.45",
            "G1 X10 Y10 F1800",
            "G1 X20 Y10 E0.5",
            "G1 X20 Y20 E0.5",
            "G1 X10 Y20 E0.5",
            "G1 X10 Y10 E0.5",
            "; FEATURE: Sparse infill",
        ])
        for index in range(max(0, segments_per_layer - 4)):
            x = 10 + (index % 25) * 0.4
            y = 10 + (index // 25) * 0.4
            lines.append(f"G1 X{x:.3f} Y{y:.3f} E0.05")
    return "\n".join(lines) + "\n"


def main() -> int:
    print("3D PREVIEW ACCEPTANCE")
    passed: list[bool] = []
    profile = quality_acceptance.load_profile()
    with tempfile.TemporaryDirectory(prefix="preview-acceptance-") as work:
        root = Path(work)
        good = root / "good.gcode.3mf"
        write_3mf(good, good_gcode())
        mesh_report = quality_acceptance.validate_3mf_meshes(good, profile)
        passed.append(check(
            "Core 1.4 网格：流形、方向一致、正体积",
            mesh_report["ok"]
            and mesh_report["metrics"]["mesh_count"] == 1
            and mesh_report["metrics"]["meshes"][0]["non_manifold_edges"] == 0
            and mesh_report["metrics"]["meshes"][0]["winding_errors"] == 0
            and mesh_report["metrics"]["meshes"][0]["signed_volume"] > 0,
            mesh_report,
        ))
        toolpath_report = quality_acceptance.validate_gcode_toolpath(
            good, profile=profile)
        passed.append(check(
            "刀路语义：层数、挤出段和当前层闭合缝",
            toolpath_report["ok"]
            and toolpath_report["metrics"]["layer_count"] == 2
            and toolpath_report["metrics"]["segment_count"] == 10
            and toolpath_report["metrics"]["seams_by_layer"] == {0: 1, 1: 1},
            toolpath_report,
        ))

        import toolpath_preview
        parsed = toolpath_preview._parse_gcode(good_gcode().encode("utf-8"))
        payload = toolpath_preview._payload_for_layer(parsed, 1)
        preview_report = quality_acceptance.validate_preview_payload(payload)
        passed.append(check(
            "预览响应：数组、有限值、线宽、层号一致",
            preview_report["ok"]
            and preview_report["metrics"]["segment_count"] == 6
            and preview_report["metrics"]["seam_count"] == 2,
            preview_report,
        ))
        import layout_preview
        source_items = [
            {
                "source_x": 20.0,
                "source_y": 30.0,
                "polygon": [[0.0, 0.0], [20.0, 0.0], [20.0, 10.0]],
            },
            {
                "source_x": 60.0,
                "source_y": 50.0,
                "polygon": [[0.0, 0.0], [10.0, 0.0], [10.0, 20.0]],
            },
        ]
        centered_items = layout_preview.center_source_layout(
            source_items,
            200.0,
            160.0,
            12.0,
        )
        relative_x = (
            centered_items[1]["source_x"]
            - centered_items[0]["source_x"]
        )
        centered_bounds = [
            (
                item["source_x"],
                item["source_y"],
                item["source_x"] + max(point[0] for point in item["polygon"]),
                item["source_y"] + max(point[1] for point in item["polygon"]),
            )
            for item in centered_items
        ]
        center_x = (
            min(row[0] for row in centered_bounds)
            + max(row[2] for row in centered_bounds)
        ) / 2.0
        center_y = (
            min(row[1] for row in centered_bounds)
            + max(row[3] for row in centered_bounds)
        ) / 2.0
        passed.append(check(
            "源布局整组居中且保留相对位置",
            abs(center_x - 100.0) < 1e-6
            and abs(center_y - 80.0) < 1e-6
            and abs(relative_x - 40.0) < 1e-6,
            {"center": [center_x, center_y], "relative_x": relative_x},
        ))

        broken_mesh = root / "broken-mesh.gcode.3mf"
        write_3mf(
            broken_mesh,
            good_gcode(),
            cube_model([(0, 2, 1), (0, 3, 999)]),
        )
        broken_mesh_report = quality_acceptance.validate_3mf_meshes(
            broken_mesh, profile)
        passed.append(check(
            "坏网格会被自动拦截",
            not broken_mesh_report["ok"]
            and any(
                item["code"] in {"mesh.index-range", "mesh.non-manifold"}
                for item in broken_mesh_report["issues"]
            ),
            broken_mesh_report,
        ))

        open_wall = root / "open-wall.gcode.3mf"
        write_3mf(open_wall, open_wall_gcode())
        open_wall_report = quality_acceptance.validate_gcode_toolpath(
            open_wall, profile=profile)
        passed.append(check(
            "未闭合外墙不会被误标 Z 缝",
            not open_wall_report["ok"]
            and any(
                item["code"] == "toolpath.no-closed-outer-wall"
                for item in open_wall_report["issues"]
            ),
            open_wall_report,
        ))

        payload["seams"] = [10, 10, 0.2, 99]
        bad_payload_report = quality_acceptance.validate_preview_payload(payload)
        passed.append(check(
            "Z 缝层号越界会被自动拦截",
            not bad_payload_report["ok"]
            and any(
                item["code"] == "preview.seam-layer"
                for item in bad_payload_report["issues"]
            ),
            bad_payload_report,
        ))

        arc_artifact = root / "arc.gcode.3mf"
        write_3mf(arc_artifact, arc_gcode())
        arc_report = quality_acceptance.validate_gcode_toolpath(
            arc_artifact, profile=profile)
        passed.append(check(
            "G2/G3 挤出圆弧会连续细分并形成闭合 Z 缝",
            arc_report["ok"]
            and arc_report["metrics"]["raw_arc_extruding_moves"] == 2
            and arc_report["metrics"]["segment_count"] >= 20
            and arc_report["metrics"]["seam_count"] == 1,
            arc_report,
        ))

        performance_artifact = root / "performance.gcode.3mf"
        write_3mf(performance_artifact, performance_gcode())
        performance_report = quality_acceptance.validate_gcode_toolpath(
            performance_artifact, profile=profile)
        limits = profile["performance"]
        passed.append(check(
            "10 万挤出段解析性能",
            performance_report["ok"]
            and performance_report["metrics"]["parse_ms"]
            <= float(limits["parse_max_ms"]),
            performance_report,
        ))
        passed.append(check(
            "单层刀路响应性能",
            performance_report["metrics"]["layer_payload_ms"]
            <= float(limits["layer_payload_max_ms"]),
            performance_report["metrics"]["layer_payload_ms"],
        ))

        import toolpath_preview
        first_layer_started = time.perf_counter()
        fast_first = toolpath_preview.build_toolpath_preview(
            performance_artifact, 1, 199)
        fast_first_ms = (time.perf_counter() - first_layer_started) * 1000
        switch_started = time.perf_counter()
        fast_switch = toolpath_preview.build_toolpath_preview(
            performance_artifact, 1, 150)
        fast_switch_ms = (time.perf_counter() - switch_started) * 1000
        all_layers = toolpath_preview._cumulative_indices(1_000, 999)
        passed.append(check(
            "累计预览不按内存预算抽样",
            len(all_layers) == 1_000
            and all_layers[0] == 0
            and all_layers[-1] == 999,
            len(all_layers),
        ))
        passed.append(check(
            "大文件首层按需读取性能",
            fast_first["layerCount"] == 200
            and fast_first["layer"] == 199
            and fast_first["count"] > 0
            and fast_first_ms
            <= float(limits["fast_artifact_first_layer_max_ms"]),
            round(fast_first_ms, 3),
        ))
        passed.append(check(
            "大文件切层缓存性能",
            fast_switch["layerCount"] == 200
            and fast_switch["layer"] == 150
            and fast_switch["count"] > 0
            and fast_switch_ms
            <= float(limits["fast_artifact_switch_max_ms"]),
            round(fast_switch_ms, 3),
        ))

    print(f"{sum(passed)}/{len(passed)} checks passed")
    return 0 if all(passed) else 1


if __name__ == "__main__":
    raise SystemExit(main())
