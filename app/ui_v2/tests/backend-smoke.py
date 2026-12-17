# -*- coding: utf-8 -*-
"""V2 后端复用测试：解析和命令构造必须继续使用原版规则。"""

import os
import json
import hashlib
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import atexit
import zipfile
from pathlib import Path

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import service


HAS_BAMBU_PROFILES = bool(service.CORE.app._profiles_root())


SETTINGS = {
    "printer": "Bambu Lab H2S",
    "material": "PLA",
    "bedType": "Textured PEI Plate",
    "layerHeight": "0.16",
    "infill": "15",
    "pattern": "grid",
    "supportMode": "tree_plate",
    "autoArrange": True,
    "orientation": True,
    "tightPacking": False,
    "minSupport": False,
    "clone": "1",
    "outputMode": "gcode",
    "maxColors": "4",
    "multicolorStrategy": "zero_flush",
    "targetHours": "4",
    "hideSeam": True,
    "topIroning": True,
    "smoothCoefficient": "40",
}


def check(label, condition, detail=""):
    print(("  OK   " if condition else "  FAIL ") + label
          + (": " + detail if detail and not condition else ""))
    return bool(condition)


def _generated_probe_stl(
    width: float = 20.0,
    depth: float = 20.0,
    height: float = 10.0,
):
    work = tempfile.mkdtemp(prefix="printfarm_public_fixture_")
    atexit.register(shutil.rmtree, work, True)
    path = os.path.join(work, "probe.stl")
    facets = []
    vertices = (
        (0.0, 0.0, 0.0), (width, 0.0, 0.0),
        (0.0, depth, 0.0), (width, depth, 0.0),
        (0.0, 0.0, height), (width, 0.0, height),
        (0.0, depth, height), (width, depth, height),
    )
    triangles = (
        (0, 2, 1), (1, 2, 3), (4, 5, 6), (5, 7, 6),
        (0, 1, 4), (1, 5, 4), (2, 6, 3), (3, 6, 7),
        (0, 4, 2), (2, 4, 6), (1, 3, 5), (3, 7, 5),
    )
    for a, b, c in triangles:
        facets.append(
            "  facet normal 0 0 0\n"
            "    outer loop\n"
            f"      vertex {vertices[a][0]} {vertices[a][1]} {vertices[a][2]}\n"
            f"      vertex {vertices[b][0]} {vertices[b][1]} {vertices[b][2]}\n"
            f"      vertex {vertices[c][0]} {vertices[c][1]} {vertices[c][2]}\n"
            "    endloop\n"
            "  endfacet\n"
        )
    with open(path, "w", encoding="ascii", newline="\n") as handle:
        handle.write("solid printfarm_probe\n")
        handle.writelines(facets)
        handle.write("endsolid printfarm_probe\n")
    return path


def _generated_multicolor_3mf():
    work = tempfile.mkdtemp(prefix="printfarm_multicolor_fixture_")
    atexit.register(shutil.rmtree, work, True)
    path = os.path.join(work, "multicolor_probe.3mf")
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            (
                '<?xml version="1.0" encoding="UTF-8"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/'
                'package/2006/content-types">'
                '<Default Extension="model" ContentType="application/'
                'vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
                '<Default Extension="config" ContentType="text/plain"/>'
                "</Types>"
            ),
        )
        archive.writestr(
            "Metadata/project_settings.config",
            "machine=Bambu Lab P2S 0.4 nozzle\n",
        )
    return path


def _generated_single_probe_3mf():
    work = tempfile.mkdtemp(prefix="printfarm_single_3mf_fixture_")
    atexit.register(shutil.rmtree, work, True)
    path = os.path.join(work, "single_probe.3mf")
    vertices = (
        (0, 0, 0), (20, 0, 0), (20, 10, 0), (0, 10, 0),
        (0, 0, 5), (20, 0, 5), (20, 10, 5), (0, 10, 5),
    )
    triangles = (
        (0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7),
        (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5),
        (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7),
    )
    model = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" xml:lang="en-US" '
        'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        '<resources><object id="1" type="model"><mesh><vertices>'
        + "".join(
            '<vertex x="%s" y="%s" z="%s"/>' % vertex
            for vertex in vertices
        )
        + "</vertices><triangles>"
        + "".join(
            '<triangle v1="%d" v2="%d" v3="%d"/>' % triangle
            for triangle in triangles
        )
        + "</triangles></mesh></object></resources>"
        '<build><item objectid="1" '
        'transform="1 0 0 0 1 0 0 0 1 0 0 0"/></build></model>'
    )
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            (
                '<?xml version="1.0"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/'
                'package/2006/content-types">'
                '<Default Extension="model" ContentType="application/'
                'vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
                "</Types>"
            ),
        )
        archive.writestr("3D/3dmodel.model", model)
        archive.writestr(
            "Metadata/model_settings.config",
            (
                '<?xml version="1.0"?><config><object id="1">'
                '<model_instance>'
                '<metadata key="instance_id" value="0"/>'
                '<metadata key="identify_id" value="1"/>'
                "</model_instance></object></config>"
            ),
        )
    return path


def main():
    model = os.path.join(
        ROOT, "..", "test_files", "pure_probe", "_color_meshes", "slot_06.stl"
    )
    model = os.path.abspath(model)
    if not os.path.isfile(model):
        model = _generated_probe_stl()
    passed = []

    parsed = service.CORE.parse(
        "H2S，层高0.16，15%网格，树状支撑仅打印板，外墙速度35，wall_loops=4",
        [model],
    )
    ov = parsed["overrides"]
    passed.append(check("原版解析器识别层高", ov.get("layer_height") == "0.16", repr(ov)))
    passed.append(check("原版解析器识别树状支撑", ov.get("support") == "tree_plate", repr(ov)))
    passed.append(check("原版解析器识别高级参数", ov.get("outer_wall_speed") == "35", repr(ov)))
    passed.append(check(
        "原版解析器保留 key=value",
        "wall_loops=4" in (ov.get("_raw") or []),
        repr(ov),
    ))
    import analyze_stl
    ascii_analysis = analyze_stl.analyze(
        _generated_probe_stl(), plate_size=256
    )
    passed.append(check(
        "ASCII STL 可以通过切片预分析",
        ascii_analysis.get("triangles") == 12
        and ascii_analysis.get("finite") is True,
        repr(ascii_analysis),
    ))

    spec = service.CORE.build_command(
        mode="workbench",
        models=[model],
        settings=SETTINGS,
        command_text="H2S，层高0.16，15%网格，树状支撑仅打印板",
        output_dir=os.path.join(ROOT, "test-output"),
    )
    command = " ".join(spec["command"])
    passed.append(check("单文件命令调用原版 CLI", "slice_bambu.py" in command, command))
    passed.append(check("单文件命令包含完整支撑参数",
                        "support_type=tree(auto)" in command
                        and "support_on_build_plate_only=1" in command,
                        command))
    passed.append(check("妙妙工具箱进入真实参数",
                        "seam_position=nearest" in command
                        and "ironing_type=topmost" in command
                        and "smooth_coefficient=40" in command,
                        command))
    passed.append(check(
        "H2S 进入命令与摘要",
        (
            "--machine Bambu Lab H2S 0.4 nozzle" in command
            or "--machine Bambu Lab H2S" in command
            or "--machine H2S" in command
        )
        and spec["parts"][0] == "H2S",
        repr(spec["parts"]),
    ))
    passed.append(check(
        "单文件输出使用明确命名",
        os.path.basename(spec["output"])
        == os.path.splitext(os.path.basename(model))[0] + "_切片.gcode.3mf",
        spec["output"],
    ))
    passed.append(check(
        "自动排列使用真实生效参数",
        "--arrange 1" in command,
        command,
    ))
    preview = service.CORE.preview_layout(
        mode="batch",
        models=[{"path": model, "color": "#4f9b82"}],
        settings=SETTINGS,
        batch_items=[{
            "path": model,
            "quantity": 3,
            "parameterSource": "current",
        }],
    )
    passed.append(check(
        "快速俯视预览生成二维盘面与三维网格",
        preview.get("kind") == "fast-top-view"
        and preview.get("total_items") == 3
        and preview.get("total_plates", 0) >= 1
        and preview["plates"][0]["items"][0].get("polygon")
        and preview["plates"][0]["items"][0].get("mesh_id") in preview.get(
            "mesh_assets", {})
        and len(
            preview["mesh_assets"][
                preview["plates"][0]["items"][0]["mesh_id"]
            ].get("vertices", [])
        ) >= 9
        and preview.get("fill_capacity", {}).get(
            os.path.basename(model), 0
        ) >= 1,
        repr(preview),
    ))
    fill_base_settings = {
        **SETTINGS,
        "layoutMode": "fill",
        "supportMode": "none",
    }
    fill_base = service.CORE.preview_layout(
        mode="workbench",
        models=[{"path": model, "color": "#4f9b82"}],
        settings={**fill_base_settings, "clone": "1"},
        batch_items=[{
            "path": model,
            "quantity": 1,
            "parameterSource": "file",
        }],
        include_meshes=False,
        fast_layout=True,
    )
    fill_capacity = int(
        fill_base.get("fill_capacity", {}).get(
            os.path.basename(model), 0
        )
    )
    fill_full = service.CORE.preview_layout(
        mode="workbench",
        models=[{"path": model, "color": "#4f9b82"}],
        settings={**fill_base_settings, "clone": str(fill_capacity)},
        batch_items=[{
            "path": model,
            "quantity": fill_capacity,
            "parameterSource": "file",
        }],
        include_meshes=False,
        fast_layout=True,
    )
    passed.append(check(
        "摆满容量和实际铺排共用单盘计划",
        fill_capacity >= 1
        and fill_full.get("total_plates") == 1
        and fill_full.get("total_items") == fill_capacity,
        repr({
            "capacity": fill_capacity,
            "plates": fill_full.get("total_plates"),
            "items": fill_full.get("total_items"),
        }),
    ))
    oblong_model = _generated_probe_stl(60.0, 12.0, 10.0)
    first_fill = service.CORE.preview_layout(
        mode="workbench",
        models=[{"path": model, "color": "#4f9b82"}],
        settings={**fill_base_settings, "clone": "1"},
        include_meshes=False,
        fast_layout=True,
    )
    second_fill = service.CORE.preview_layout(
        mode="workbench",
        models=[{"path": oblong_model, "color": "#4f9b82"}],
        settings={**fill_base_settings, "clone": "1"},
        include_meshes=False,
        fast_layout=True,
    )
    first_capacity = int(first_fill["fill_capacity"][
        os.path.basename(model)
    ])
    second_capacity = int(second_fill["fill_capacity"][
        os.path.basename(oblong_model)
    ])
    first_analysis = first_fill["fill_analysis"][
        os.path.basename(model)
    ]
    second_analysis = second_fill["fill_analysis"][
        os.path.basename(oblong_model)
    ]
    passed.append(check(
        "不同单模型的真实轮廓计划不串用缓存",
        first_capacity > 0
        and second_capacity > 0
        and first_capacity != second_capacity,
        repr({
            "first": first_capacity,
            "second": second_capacity,
        }),
    ))
    passed.append(check(
        "单模型摆满输出真实轮廓占用和面积上限",
        first_analysis.get("strategy") == "silhouette-interleaving-15deg"
        and 0 < first_analysis.get("contourUtilization", 0) <= 1
        and second_analysis.get("theoreticalAreaBound", 0)
        >= second_capacity
        and bool(second_analysis.get("rotations")),
        repr({
            "first": first_analysis,
            "second": second_analysis,
        }),
    ))
    from bambu_cli import unpack_3mf

    with tempfile.TemporaryDirectory(prefix="v2_angle_clone_") as work:
        source_3mf = _generated_single_probe_3mf()
        clone_3mf = os.path.join(work, "angle_clone.3mf")
        placements = [
            (10.0, 20.0, 60),
            (50.0, 20.0, 30),
            (10.0, 50.0, 0),
        ]
        unpack_3mf.clone_build_item_instances(
            source_3mf,
            clone_3mf,
            placements,
        )
        clone_rows = unpack_3mf.inspect_build_items(
            clone_3mf,
            bounds_only=True,
        )
    passed.append(check(
        "轻量实例支持任意角度并保持目标最小角",
        len(clone_rows) == len(placements)
        and all(
            abs(row["min"][0] - placement[0]) <= 0.02
            and abs(row["min"][1] - placement[1]) <= 0.02
            and row["max"][0] <= 256.0
            and row["max"][1] <= 256.0
            for row, placement in zip(clone_rows, placements)
        ),
        repr(clone_rows),
    ))
    original_save_config = service.CORE.app._save_config
    original_cfg = dict(service.CORE.app.cfg)
    original_out_dir = getattr(service.CORE.app, "out_dir", None)
    saved_layout_modes = {}
    try:
        def save_without_disk():
            saved_layout_modes.update(
                dict(service.CORE.app.cfg.get("layout_modes") or {})
            )

        service.CORE.app._save_config = save_without_disk
        layout_modes = service.CORE.persist_layout_mode("workbench", "fill")
        passed.append(check(
            "切换摆盘方案可持久化且保留输出目录",
            layout_modes.get("workbench") == "fill"
            and saved_layout_modes.get("workbench") == "fill"
            and bool(service.CORE.app.out_dir),
            repr({
                "returned": layout_modes,
                "saved": saved_layout_modes,
                "outDir": getattr(service.CORE.app, "out_dir", ""),
            }),
        ))
    finally:
        service.CORE.app._save_config = original_save_config
        service.CORE.app.cfg.clear()
        service.CORE.app.cfg.update(original_cfg)
        if original_out_dir is None:
            del service.CORE.app.out_dir
        else:
            service.CORE.app.out_dir = original_out_dir
    candidate_settings = dict(SETTINGS)
    candidate_settings["layoutMode"] = "compact"
    candidates = service.CORE.preview_layout_candidates(
        mode="workbench",
        models=[{"path": model, "color": "#4f9b82"}],
        settings=candidate_settings,
        batch_items=[{
            "path": model,
            "quantity": 3,
            "parameterSource": "current",
        }],
    )
    candidate_rows = candidates.get("candidates") or []
    candidate_by_mode = {
        row.get("mode"): row
        for row in candidate_rows
    }
    fill_candidate = candidate_by_mode.get("fill") or {}
    fill_candidate_capacity = int(
        (fill_candidate.get("preview") or {})
        .get("fill_capacity", {})
        .get(os.path.basename(model), 0)
    )
    passed.append(check(
        "三种优化方案与固定件数候选同级生成",
        [row.get("mode") for row in candidate_rows]
        == ["original", "fill", "compact", "support"]
        and all(
            row.get("metrics", {}).get("items") == 3
            for row in candidate_rows
            if row.get("mode") in ("original", "compact", "support")
        )
        and fill_candidate.get("metrics", {}).get("items")
        == fill_candidate_capacity
        and fill_candidate_capacity >= 3
        and all(
            row.get("available")
            for row in candidate_rows
            if row.get("mode") in ("fill", "compact", "support")
        ),
        repr(candidates)[:3000],
    ))
    passed.append(check(
        "摆盘候选支撑占地只使用统一真实网格数据",
        all(
            row.get("metrics", {}).get("supportAreaSource") == "mesh"
            for row in candidate_rows
            if row.get("available")
        ),
        repr([
            (
                row.get("mode"),
                row.get("metrics", {}).get("supportArea"),
                row.get("metrics", {}).get("supportAreaSource"),
            )
            for row in candidate_rows
        ]),
    ))
    passed.append(check(
        "所有可用摆盘候选都没有模型越出盘面",
        all(
            row.get("metrics", {}).get("outOfBoundsItems") == 0
            for row in candidate_rows
            if row.get("available")
        ),
        repr([
            (
                row.get("mode"),
                row.get("metrics", {}).get("outOfBoundsItems"),
            )
            for row in candidate_rows
        ]),
    ))
    compact_row = next(
        row for row in candidate_rows if row.get("mode") == "compact")
    fill_row = next(
        row for row in candidate_rows if row.get("mode") == "fill")
    support_row = next(
        row for row in candidate_rows if row.get("mode") == "support")
    passed.append(check(
        "最省空间候选先少盘并使用支撑占位轮廓",
        compact_row["metrics"]["plates"]
        <= fill_row["metrics"]["plates"]
        and compact_row["preview"].get("layout_mode") == "compact"
        and compact_row["metrics"].get("supportRisk") in (
            "low", "medium", "high"),
        repr(compact_row),
    ))
    support_orientations = [
        item.get("support_orientation")
        for plate in support_row["preview"].get("plates", [])
        for item in plate.get("items", [])
    ]
    passed.append(check(
        "最少支撑候选使用稳定朝向且不劣于最省空间",
        support_row["metrics"]["supportArea"]
        <= compact_row["metrics"]["supportArea"]
        and support_row["metrics"]["supportAreaSource"] == "mesh"
        and bool(support_orientations)
        and all(
            value in ("source", "x-90", "x+90", "y-90", "y+90")
            for value in support_orientations
        ),
        repr(support_row)[:3000],
    ))
    multicolor_preview = service.CORE.preview_layout(
        mode="multicolor",
        models=[{"path": model, "color": "#4f9b82"}],
        settings={**SETTINGS, "maxColors": "4"},
        batch_items=[{
            "path": model,
            "quantity": 1,
            "parameterSource": "current",
        }],
    )
    tower_items = [
        item
        for plate in multicolor_preview.get("plates", [])
        for item in plate.get("items", [])
        if item.get("footprint_kind") == "wipe-tower"
    ]
    passed.append(check(
        "多色快速摆盘预留擦料塔",
        len(tower_items) == 1 and tower_items[0].get("name") == "擦料塔",
        repr(tower_items),
    ))
    with tempfile.TemporaryDirectory(prefix="v2_editable_result_") as work:
        source = Path(work) / "part_切片.gcode.3mf"
        with zipfile.ZipFile(source, "w") as archive:
            archive.writestr("3D/3dmodel.model", "<model/>")
            archive.writestr("Metadata/model_settings.config", "<config/>")
            archive.writestr("Metadata/plate_1.gcode", "G1 X1 Y1")
            archive.writestr("Metadata/plate_1.gcode.md5", "0" * 32)
            archive.writestr("Metadata/slice_info.config", "<config/>")
        task = service.TaskState(
            id="editable-result-test",
            status="done",
            output_dir=work,
            started_at=time.time() - 1,
        )
        editable = Path(service.TaskManager._write_editable_result(task))
        editable_cache = service.TaskManager._editable_cache_path(source)
        entries = set()
        if editable.is_file():
            with zipfile.ZipFile(editable) as archive:
                entries = set(archive.namelist())
        passed.append(check(
            "切片结果可导出通用 3MF",
            editable.is_file()
            and editable_cache.is_file()
            and "3D/3dmodel.model" in entries
            and "Metadata/model_settings.config" in entries
            and "Metadata/plate_1.gcode" not in entries
            and "Metadata/slice_info.config" not in entries,
            repr((str(editable), str(editable_cache), sorted(entries))),
        ))
    with tempfile.TemporaryDirectory(prefix="v2_editable_race_") as work:
        source = Path(work) / "race_切片.gcode.3mf"
        with zipfile.ZipFile(source, "w") as archive:
            archive.writestr("3D/3dmodel.model", "<model/>")
            archive.writestr("Metadata/plate_1.gcode", "G1 X1 Y1")
        manager = service.TaskManager()
        writing = threading.Event()
        release = threading.Event()
        original_writer = manager._write_editable_result

        def delayed_writer(task):
            writing.set()
            release.wait(5)
            return original_writer(task)

        manager._write_editable_result = delayed_writer
        manager.start({
            "command": [
                sys.executable,
                "-c",
                "import os, sys; os.utime(sys.argv[1], None)",
                str(source),
            ],
            "outputDir": work,
            "cwd": work,
        })
        entered = writing.wait(5)
        during = manager.snapshot()["task"] or {}
        release.set()
        deadline = time.time() + 8
        final = {}
        while time.time() < deadline:
            final = manager.snapshot()["task"] or {}
            if final.get("status") == "done":
                break
            time.sleep(0.05)
        passed.append(check(
            "可编辑工程生成后才对外报告切片完成",
            entered
            and during.get("status") == "running"
            and during.get("message") == "正在生成可编辑工程"
            and "editable" not in during.get("artifacts", {})
            and final.get("status") == "done"
            and "editable" in final.get("artifacts", {}),
            repr((during, final)),
        ))
    original_user_data = service.USER_DATA_DIR
    with tempfile.TemporaryDirectory(prefix="v2_onboarding_") as work:
        try:
            service.USER_DATA_DIR = Path(work)
            first = service.onboarding_state()
            acknowledged = service.acknowledge_onboarding(
                first["current_version"]
            )
            (Path(work) / "onboarding.json").write_text(
                json.dumps({"last_seen_version": "older-version"}),
                encoding="utf-8",
            )
            updated = service.onboarding_state()
        finally:
            service.USER_DATA_DIR = original_user_data
    passed.append(check(
        "首次安装与版本更新指引只显示一次",
        first["status"] == "first_install"
        and acknowledged["status"] == "none"
        and updated["status"] == "updated",
        repr((first, acknowledged, updated)),
    ))

    batch = service.CORE.build_command(
        mode="batch",
        models=[model],
        settings=SETTINGS,
        command_text="层高0.16",
        output_dir=os.path.join(ROOT, "test-output"),
    )
    passed.append(check("批量模式使用原版 batch CLI",
                        "--batch" in batch["command"],
                        " ".join(batch["command"])))

    with tempfile.TemporaryDirectory(prefix="v2_farm_merge_") as work:
        second = os.path.join(work, "second.stl")
        shutil.copy2(model, second)
        combined_settings = dict(SETTINGS)
        combined_settings["printer"] = "Bambu Lab P1S"
        combined_settings["batchOutputMode"] = "combined"
        combined_settings["supportOverlap"] = False
        combined = service.CORE.build_command(
            mode="batch",
            models=[model, second],
            settings=combined_settings,
            command_text="",
            output_dir=os.path.join(work, "out"),
            batch_items=[
                {
                    "path": model,
                    "quantity": 3,
                    "parameterSource": "current",
                },
                {
                    "path": second,
                    "quantity": 2,
                    "parameterSource": "file",
                },
            ],
        )
        combined_command = " ".join(combined["command"])
        manifest_index = combined["command"].index(
            "--farm-merge-plan") + 1
        manifest_path = combined["command"][manifest_index]
        with open(manifest_path, encoding="utf-8") as handle:
            manifest = json.load(handle)
        passed.append(check(
            "批量工作台可进入多文件合并排盘",
            "--farm-merge-plan" in combined_command
            and manifest["files"][0]["quantity"] == 3
            and manifest["files"][1]["parameterSource"] == "current"
            and manifest.get("outputMode") == "editable",
            repr(combined),
        ))
        passed.append(check(
            "合并排盘使用当前选择的 P1S，而不是上次保存的机型",
            str(manifest.get("machine") or "").startswith(
                "Bambu Lab P1S"
            )
            and not str(manifest.get("machine") or "").startswith(
                "Bambu Lab H2S"
            ),
            repr(manifest.get("machine")),
        ))
        passed.append(check(
            "合并排盘把当前设置参数带入清单",
            "layer_height=0.16" in manifest.get("processOverride", "")
            and "sparse_infill_density=15%" in manifest.get(
                "processOverride", ""),
            repr(manifest.get("processOverride")),
        ))
        if combined.get("tempDir"):
            shutil.rmtree(combined["tempDir"], ignore_errors=True)

    embedded_model = os.path.abspath(os.path.join(
        ROOT, "..", "test_files", "v217_yaw_alignment", "case1_m.3mf"
    ))
    if os.path.isfile(embedded_model):
        file_settings = dict(SETTINGS)
        file_settings["parameterPolicy"] = {
            "mode": "file",
            "overrides": {},
        }
        file_spec = service.CORE.build_command(
            mode="workbench",
            models=[embedded_model],
            settings=file_settings,
            command_text="",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        file_command = " ".join(file_spec["command"])
        passed.append(check(
            "跟随文件时启用项目参数保留",
            "--preserve-project 1" in file_command
            and "layer_height=0.16" not in file_command
            and "sparse_infill_density=15%" not in file_command
            and "support_type=tree(auto)" not in file_command,
            file_command,
        ))
        passed.append(check(
            "隐藏 Z 缝不阻止保留文件参数",
            "seam_slope_conditional=1" in file_command
            and "smooth_coefficient=40" in file_command,
            file_command,
        ))

        custom_settings = dict(SETTINGS)
        custom_settings["parameterPolicy"] = {
            "mode": "custom",
            "overrides": {
                "layerHeight": True,
                "infill": False,
                "pattern": False,
                "support": False,
            },
        }
        custom_spec = service.CORE.build_command(
            mode="workbench",
            models=[embedded_model],
            settings=custom_settings,
            command_text="",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        custom_command = " ".join(custom_spec["command"])
        passed.append(check(
            "逐项选择只覆盖勾选项",
            "--preserve-project 1" in custom_command
            and "layer_height=0.16" in custom_command
            and "support_type=tree(auto)" not in custom_command,
            custom_command,
        ))

        from bambu_cli import unpack_3mf
        inherited = unpack_3mf.project_overrides(embedded_model)
        passed.append(check(
            "3MF 项目参数包含层高和支撑",
            "layer_height=0.2" in inherited
            and "enable_support=1" in inherited
            and "sparse_infill_pattern=grid" in inherited,
            inherited,
        ))

        with tempfile.TemporaryDirectory(prefix="v2_embedded_multi_") as work:
            first = os.path.join(work, "first.3mf")
            second = os.path.join(work, "second.3mf")
            shutil.copy2(embedded_model, first)
            shutil.copy2(embedded_model, second)
            multi_spec = service.CORE.build_command(
                mode="batch",
                models=[first, second],
                settings=file_settings,
                command_text="",
                output_dir=os.path.join(work, "out"),
            )
            multi_commands = multi_spec.get("commands") or []
            passed.append(check(
                "多个 3MF 分别保留自身参数",
                len(multi_commands) == 2
                and all(
                    "--preserve-project 1" in " ".join(command)
                    for command in multi_commands
                ),
                repr(multi_commands),
            ))

        stl_fallback = service.CORE.build_command(
            mode="workbench",
            models=[model],
            settings=file_settings,
            command_text="",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        stl_fallback_command = " ".join(stl_fallback["command"])
        passed.append(check(
            "STL 没有内嵌参数时回退到当前习惯",
            "--preserve-project 1" not in stl_fallback_command
            and "layer_height=0.16" in stl_fallback_command
            and "sparse_infill_density=15%" in stl_fallback_command,
            stl_fallback_command,
        ))

    multicolor_model = os.path.abspath(os.path.join(
        ROOT, "..", "test_files", "labubu_only_input", "毒液拉布布_可编辑.3mf"
    ))
    if not os.path.isfile(multicolor_model):
        multicolor_model = _generated_multicolor_3mf()
    if os.path.isfile(multicolor_model):
        passed.append(check(
            "公开与研发版都开放多色模式",
            "multicolor" in service.PUBLIC_WORKSPACE_MODES,
        ))
        if service.PUBLIC_EDITION:
            figurine_blocked = False
            try:
                service.CORE.build_command(
                    mode="figurine",
                    models=[multicolor_model],
                    settings=SETTINGS,
                    command_text="",
                    output_dir=os.path.join(ROOT, "test-output"),
                )
            except ValueError as exc:
                figurine_blocked = "公开版" in str(exc)
            passed.append(check(
                "公开版仍拒绝手办模式",
                figurine_blocked,
            ))
        multi = service.CORE.build_command(
            mode="multicolor",
            models=[multicolor_model],
            settings=SETTINGS,
            command_text="零串色",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        command = " ".join(multi["command"])
        request_path = multi["command"][-1]
        with open(request_path, encoding="utf-8") as handle:
            request = json.load(handle)
        passed.append(check(
            "多色模式使用受保护核心 JSON 协议",
            multi["command"][-2] == "plan"
            and request.get("protocol") == service.PROTECTED_CORE_PROTOCOL
            and request.get("strategy") == "zero_flush",
            command,
        ))
        passed.append(check(
            "零串色可打印任务显式绑定目标机型",
            request.get("bind_machine") is True,
            repr(request),
        ))
        passed.append(check(
            "多色模式传递支撑和切片参数",
            "support_type=tree(auto)" in request.get("process_overrides", "")
            and "support_on_build_plate_only=1"
            in request.get("process_overrides", "")
            and "layer_height=0.16"
            in request.get("process_overrides", "")
            and "sparse_infill_density=15%"
            in request.get("process_overrides", "")
            and "smooth_coefficient=40"
            in request.get("process_overrides", ""),
            repr(request),
        ))
        timed_settings = dict(SETTINGS)
        timed_settings["multicolorStrategy"] = "time_budget"
        timed_settings["targetHours"] = "3"
        timed = service.CORE.build_command(
            mode="multicolor",
            models=[multicolor_model],
            settings=timed_settings,
            command_text="按时长 3 小时",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        with open(timed["command"][-1], encoding="utf-8") as handle:
            timed_request = json.load(handle)
        passed.append(check(
            "v2 按时长策略传递目标小时",
            timed_request.get("strategy") == "time_budget"
            and timed_request.get("target_hours") == 3
            and timed_request.get("emit_printable") is False
            and timed_request.get("bind_machine") is False,
            repr(timed_request),
        ))
        reference_settings = dict(SETTINGS)
        reference_settings["multicolorStrategy"] = "fewer_plates"
        reference = service.CORE.build_command(
            mode="multicolor",
            models=[multicolor_model],
            settings=reference_settings,
            command_text="满盘参考",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        with open(reference["command"][-1], encoding="utf-8") as handle:
            reference_request = json.load(handle)
        passed.append(check(
            "v2 满盘参考不再写死零串色",
            reference_request.get("strategy") == "fewer_plates"
            and reference_request.get("bind_machine") is False,
            repr(reference_request),
        ))
        no_support_settings = dict(SETTINGS)
        no_support_settings["supportMode"] = "off"
        no_support = service.CORE.build_command(
            mode="multicolor",
            models=[multicolor_model],
            settings=no_support_settings,
            command_text="不要支撑",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        with open(no_support["command"][-1], encoding="utf-8") as handle:
            no_support_request = json.load(handle)
        passed.append(check(
            "多色模式可真正关闭支撑",
            "enable_support=0"
            in no_support_request.get("process_overrides", ""),
            repr(no_support_request),
        ))
        editable_settings = dict(SETTINGS)
        editable_settings["outputMode"] = "3mf"
        editable = service.CORE.build_command(
            mode="multicolor",
            models=[multicolor_model],
            settings=editable_settings,
            command_text="仅摆盘",
            output_dir=os.path.join(ROOT, "test-output"),
        )
        with open(editable["command"][-1], encoding="utf-8") as handle:
            editable_request = json.load(handle)
        passed.append(check(
            "多色仅摆盘不额外生成打印包",
            editable_request.get("emit_printable") is False
            and editable_request.get("bind_machine") is False,
            repr(editable_request),
        ))
        for spec in (
            multi, timed, reference, no_support, editable,
        ):
            if spec.get("tempDir"):
                shutil.rmtree(spec["tempDir"], ignore_errors=True)
        task = service.TaskState(id="protocol-test")
        service.TASKS._handle_line(task, "PLAN|progress|0.900000")
        service.TASKS._handle_line(task, "PLAN|status|Bambu 已整理第 1 盘")
        passed.append(check("多色 PLAN 进度协议已接入",
                            abs(task.progress - 0.9) < 0.001
                            and "第 1 盘" in task.message,
                            repr((task.progress, task.message))))
        fallback_task = service.TaskState(id="seam-fallback")
        service.TASKS._handle_line(
            fallback_task,
            "SEAM_PROFILE_FALLBACK|No module named 'lxml'",
        )
        service.TASKS._handle_line(
            fallback_task,
            "BATCH|log|接缝优化已使用 10 mm 兼容值，"
            "可继续切片；成品接缝可能更明显",
        )
        passed.append(check(
            "接缝自动降级不暴露技术异常",
            "lxml" not in fallback_task.message
            and "失败" not in fallback_task.message
            and "可继续切片" in fallback_task.message,
            repr(fallback_task.message),
        ))

        with tempfile.TemporaryDirectory(prefix="v2_task_artifacts_") as work:
            old_output = os.path.join(work, "old-task.gcode.3mf")
            with open(old_output, "wb") as handle:
                handle.write(b"old-result")
            old_key = service.TaskManager._output_key(Path(old_output))
            baseline = {
                old_key: os.stat(old_output).st_mtime_ns,
            }
            isolated_task = service.TaskState(
                id="artifact-isolation",
                status="done",
                output_dir=work,
                started_at=time.time() - 5,
                baseline_outputs=baseline,
            )
            stale_artifacts = service.TaskManager._artifacts(isolated_task)
            passed.append(check(
                "task artifact isolation",
                stale_artifacts == {},
                repr(stale_artifacts),
            ))
            new_output = os.path.join(work, "current-task.gcode.3mf")
            with open(new_output, "wb") as handle:
                handle.write(b"new-result")
            artifacts = service.TaskManager._artifacts(isolated_task)
            passed.append(check(
                "new task artifact registration",
                artifacts.get("gcode", {}).get("name")
                == os.path.basename(new_output),
                repr(artifacts),
            ))
            passed.append(check(
                "new task artifact list includes generated files",
                [
                    item.get("name")
                    for item in artifacts.get("gcode", {}).get("files", [])
                ] == [os.path.basename(new_output)],
                repr(artifacts),
            ))
            extra_output = os.path.join(work, "current-extra.gcode.3mf")
            with open(extra_output, "wb") as handle:
                handle.write(b"extra-result")
            isolated_manager = service.TaskManager()
            isolated_manager.task = isolated_task
            bundle = isolated_manager.artifact_bundle(
                isolated_task.id, "gcode")
            with zipfile.ZipFile(bundle) as archive:
                bundled_names = set(archive.namelist())
            passed.append(check(
                "all task artifacts can be exported together",
                bundled_names == {
                    os.path.basename(new_output),
                    os.path.basename(extra_output),
                },
                repr(sorted(bundled_names)),
            ))
            with zipfile.ZipFile(new_output, "w") as archive:
                archive.writestr(
                    "Metadata/plate_1.gcode",
                    "\n".join((
                        "; CHANGE_LAYER",
                        "; Z_HEIGHT: 0.2",
                        "; LAYER_HEIGHT: 0.2",
                        "G90",
                        "M83",
                        "G1 X10 Y10 F1800",
                        "; FEATURE: Outer wall",
                        "; LINE_WIDTH: 0.45",
                        "G1 X20 Y10 E0.5",
                        "G1 X20 Y20 E0.5",
                        "G1 X10 Y20 E0.5",
                        "G1 X10 Y10 E0.5",
                    )) + "\n",
                )
            with zipfile.ZipFile(new_output, "a") as archive:
                archive.writestr(
                    "Metadata/plate_2.gcode",
                    "\n".join((
                        "; CHANGE_LAYER",
                        "; Z_HEIGHT: 0.2",
                        "; LAYER_HEIGHT: 0.2",
                        "G90",
                        "M83",
                        "G1 X30 Y30 F1800",
                        "; FEATURE: Inner wall",
                        "; LINE_WIDTH: 0.45",
                        "G1 X40 Y30 E0.5",
                        "G1 X40 Y40 E0.5",
                    )) + "\n",
                )
            manager = service.TaskManager()
            manager.task = isolated_task
            raw_gcode = manager.gcode_bytes("artifact-isolation", 1)
            passed.append(check(
                "sliced 3MF exposes the selected plate G-code",
                bool(raw_gcode) and raw_gcode.startswith(b"; CHANGE_LAYER"),
                repr(raw_gcode),
            ))
            raw_plate_two = manager.gcode_bytes("artifact-isolation", 2)
            passed.append(check(
                "多盘预览分别读取 Orca 第 1/2 盘刀路",
                bool(raw_plate_two)
                and b"X40 Y40" in raw_plate_two
                and raw_plate_two != raw_gcode,
                repr(raw_plate_two),
            ))
            toolpath = manager.toolpath_preview(
                "artifact-isolation", 1, -1)
            passed.append(check(
                "toolpath preview keeps extrusion width and wall role",
                toolpath is not None
                and toolpath.get("layerCount") == 1
                and toolpath.get("count") == 4
                and abs(toolpath.get("widths", [0])[0] - 0.45) < 0.001
                and toolpath.get("features") == [2, 2, 2, 2]
                and len(toolpath.get("seams") or []) == 4,
                repr(toolpath),
            ))
            binary_path = manager.toolpath_buffer(
                "artifact-isolation", 1)
            binary_header = Path(binary_path).read_bytes()[:64]
            magic = binary_header[:4]
            version, _header_size = struct.unpack_from(
                "<HH", binary_header, 4)
            layers, segments, seams = struct.unpack_from(
                "<III", binary_header, 8)
            passed.append(check(
                "刀路一次打包为 GPU 二进制缓冲",
                magic == b"PFTB"
                and version == 1
                and layers == 1
                and segments == 4
                and seams == 1,
                repr((magic, version, layers, segments, seams)),
            ))

        help_args = [
            "--help",
            str(Path(ROOT).parent / "测试模型" / "中文路径.stl"),
        ]
        worker = subprocess.Popen(
            [sys.executable, os.path.join(ROOT, "slice_worker.py")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            cwd=ROOT,
        )
        try:
            worker_codes = []
            for _ in range(2):
                worker.stdin.write(json.dumps({
                    "type": "slice",
                    "argv": help_args,
                }) + "\n")
                worker.stdin.flush()
                while True:
                    raw = worker.stdout.readline()
                    if not raw:
                        raise RuntimeError("常驻切片工作进程提前退出")
                    message = json.loads(raw)
                    if message.get("type") == "done":
                        worker_codes.append(message.get("code"))
                        break
            passed.append(check(
                "常驻切片工作进程连续复用",
                worker.poll() is None and worker_codes == [0, 0],
                repr((worker.pid, worker.poll(), worker_codes)),
            ))
        finally:
            if worker.poll() is None:
                worker.kill()
            worker.wait(timeout=5)

        progress_manager = service.TaskManager()
        progress_task = service.TaskState(id="progress-stage-test")
        progress_manager.task = progress_task
        for line in (
            "BATCH|status|正在检查文件和运行环境",
            "BATCH|log|预检通过：1 个文件；测试.3mf",
            "BATCH|log|测试.3mf：36 份使用轻量 3MF 实例摆盘",
            "PRESETS",
            "RUN: bambu-studio.exe --slice 1 model.3mf",
        ):
            progress_manager._handle_line(progress_task, line)
        stage_progress = progress_task.progress
        progress_task.slice_started_at = time.time() - 35
        live_progress = progress_manager.snapshot()["task"]["progress"]
        progress_manager._handle_line(
            progress_task, "OUTPUT VERIFIED")
        verified_progress = progress_manager.snapshot()["task"]["progress"]
        passed.append(check(
            "单切片任务显示阶段和运行进度",
            0.15 <= stage_progress <= 0.22 < live_progress < 0.9
            and progress_task.message == "切片结果校验通过"
            and verified_progress >= 0.94,
            repr((
                stage_progress,
                live_progress,
                verified_progress,
                progress_task.message,
            )),
        ))

        batch_stage_task = service.TaskState(
            id="batch-stage-test",
            progress=0.375,
        )
        batch_stage_task.command_index = 4
        batch_stage_task.command_total = 8
        service.TaskManager._set_orca_stage(
            batch_stage_task,
            "Orca 原生引擎正在打开工程",
            0.12,
        )
        open_progress = batch_stage_task.progress
        open_message = batch_stage_task.message
        service.TaskManager._set_orca_stage(
            batch_stage_task,
            "Orca 正在导出可编辑 3MF",
            0.75,
        )
        passed.append(check(
            "批量生成按文件显示进度且总进度不回退",
            open_progress >= 0.375
            and batch_stage_task.progress > open_progress
            and "4/8" in open_message,
            repr((
                open_progress,
                open_message,
                batch_stage_task.progress,
                batch_stage_task.message,
            )),
        ))

        original_validator = service.CORE.validate_multicolor_result
        try:
            service.CORE.validate_multicolor_result = (
                lambda payload, progress=None: {
                    **payload,
                    "slice_checked": True,
                    "support_verified": True,
                    "total_actual_hours": 1.25,
                }
            )
            done_payload = json.dumps({
                "file": "result.3mf",
                "validation_required": True,
                "plates": [{"name": "盘1"}],
            }, ensure_ascii=False)
            service.TASKS.start({
                "command": [
                    sys.executable,
                    "-c",
                    "print(%r)" % ("PLAN|done|" + done_payload),
                ],
                "cwd": ROOT,
                "outputDir": os.path.join(ROOT, "test-output"),
                "tempDir": "",
            })
            protocol_task = None
            for _ in range(50):
                protocol_task = service.TASKS.snapshot().get("task")
                if protocol_task and protocol_task.get("status") != "running":
                    break
                time.sleep(0.05)
            result = (protocol_task or {}).get("results") or []
            passed.append(check(
                "v2 在 PLAN 完成后执行真实检修回调",
                bool(result)
                and result[-1].get("slice_checked")
                and result[-1].get("support_verified"),
                repr(protocol_task),
            ))
        finally:
            service.CORE.validate_multicolor_result = original_validator

        with tempfile.TemporaryDirectory(prefix="v2_multicolor_files_") as work:
            first = os.path.join(work, "first.3mf")
            second = os.path.join(work, "second.3mf")
            shutil.copy2(multicolor_model, first)
            shutil.copy2(multicolor_model, second)
            multi_files = service.CORE.build_command(
                mode="multicolor",
                models=[first, second],
                settings=SETTINGS,
                command_text="零串色",
                output_dir=os.path.join(work, "out"),
            )
            commands = multi_files.get("commands") or []
            request_sources = []
            for command in commands:
                with open(command[-1], encoding="utf-8") as handle:
                    request_sources.append(json.load(handle).get("source"))
            passed.append(check(
                "多文件多色没有丢文件",
                len(commands) == 2
                and request_sources == [first, second],
                repr((commands, request_sources)),
            ))
            passed.append(check(
                "多文件多色使用独立输出目录",
                len(set(multi_files.get("planDirs") or [])) == 2,
                repr(multi_files.get("planDirs")),
            ))
            if multi_files.get("tempDir"):
                shutil.rmtree(multi_files["tempDir"], ignore_errors=True)

        with tempfile.TemporaryDirectory(prefix="v2_output_name_") as work:
            source = os.path.join(work, "紧凑摆盘测试1(1).3mf")
            shutil.copy2(multicolor_model, source)
            layout_settings = dict(SETTINGS)
            layout_settings["autoArrange"] = False
            layout_settings["outputMode"] = "3mf"
            named = service.CORE.build_command(
                mode="workbench",
                models=[source],
                settings=layout_settings,
                command_text="仅摆盘",
                output_dir=os.path.join(work, "out"),
            )
            passed.append(check(
                "输出名去掉下载重复标记",
                os.path.basename(named["output"]) == "紧凑摆盘测试1_摆盘.3mf",
                named["output"],
            ))

    with tempfile.TemporaryDirectory(prefix="v2_core_hash_") as work:
        core_path = os.path.join(work, "protected_core.exe")
        hash_path = os.path.join(
            work, service.PROTECTED_CORE_HASH_NAME
        )
        with open(core_path, "wb") as handle:
            handle.write(b"printfarm-core-fixture")
        with open(core_path, "rb") as handle:
            digest = hashlib.sha256(handle.read()).hexdigest()
        with open(hash_path, "w", encoding="ascii") as handle:
            handle.write(digest + "  protected_core.exe\n")
        verified = (
            str(service._verify_protected_core(core_path))
            == os.path.abspath(core_path)
        )
        with open(core_path, "ab") as handle:
            handle.write(b"tampered")
        blocked = False
        try:
            service._verify_protected_core(core_path)
        except RuntimeError as exc:
            blocked = "校验失败" in str(exc)
        passed.append(check(
            "受保护组件正常校验且篡改后拒绝运行",
            verified and blocked,
            repr((verified, blocked)),
        ))

    service.PUBLIC_EDITION = True

    with tempfile.TemporaryDirectory(prefix="v2_per_file_") as work:
        first = os.path.join(work, "first.stl")
        second = os.path.join(work, "second.stl")
        shutil.copy2(model, first)
        shutil.copy2(model, second)
        per_settings = dict(SETTINGS)
        per_settings["autoArrange"] = False
        per_spec = service.CORE.build_command(
            mode="workbench",
            models=[first, second],
            settings=per_settings,
            command_text="层高0.16，first 用 PETG，second 用 PLA",
            output_dir=os.path.join(work, "out"),
        )
        passed.append(check("每文件独立参数生成独立任务",
                            len(per_spec.get("commands") or []) == 2,
                            repr(per_spec.get("commands"))))
        commands = per_spec.get("commands") or []
        first_command = " ".join(commands[0]) if len(commands) == 2 else ""
        second_command = " ".join(commands[1]) if len(commands) == 2 else ""
        isolated = (
            len(commands) == 2
            and first in first_command
            and second in second_command
            and second not in first_command
            and first not in second_command
        )
        if HAS_BAMBU_PROFILES:
            isolated = (
                isolated
                and "PETG" in first_command
                and "PLA Basic" in second_command
            )
        passed.append(check(
            "每文件参数没有串到另一个文件",
            isolated,
            repr(commands),
        ))

    with tempfile.TemporaryDirectory(prefix="v2_tight_single_") as work:
        tight_settings = dict(SETTINGS)
        tight_settings["autoArrange"] = False
        tight_settings["tightPacking"] = True
        tight = service.CORE.build_command(
            mode="workbench",
            models=[model],
            settings=tight_settings,
            command_text="最省空间",
            output_dir=os.path.join(work, "out"),
        )
        tight_command = " ".join(tight["command"])
        passed.append(check(
            "最省空间单文件进入紧凑装箱",
            "--batch" in tight_command
            and "--pack 1" in tight_command
            and "--tight 1" in tight_command,
            tight_command,
        ))
        if tight.get("tempDir"):
            shutil.rmtree(tight["tempDir"], ignore_errors=True)

    lines = service.CORE.parse("填充改直线", [model])
    passed.append(check(
        "直线填充可以被正确解析",
        lines["overrides"].get("pattern") == "lines",
        repr(lines["overrides"]),
    ))

    wiring_settings = dict(SETTINGS)
    wiring_settings.update({
        "autoArrange": False,
        "orientation": False,
        "minSupport": True,
        "clone": "2",
    })
    wiring = service.CORE.build_command(
        mode="workbench",
        models=[model],
        settings=wiring_settings,
        command_text="",
        output_dir=os.path.join(ROOT, "test-output"),
    )
    wiring_command = " ".join(wiring["command"])
    passed.append(check(
        "定向、支撑、克隆开关全部进入切片命令",
        "--orient 0" in wiring_command
        and "--arrange 0" in wiring_command
        and "--min-support 2" in wiring_command
        and "--clone 2" in wiring_command,
        wiring_command,
    ))
    fatal_task = service.TaskState(id="fatal-traceback-test")
    service.TASKS._handle_line(
        fatal_task, "Traceback (most recent call last):"
    )
    passed.append(check(
        "未处理异常会结束等待中的任务",
        fatal_task.fatal_traceback
        and "未处理异常" in fatal_task.message,
        repr((fatal_task.fatal_traceback, fatal_task.message)),
    ))

    with tempfile.TemporaryDirectory(prefix="v2_cwd_") as work:
        missing_cwd = os.path.join(work, "missing-directory")
        resolved_cwd = service._resolve_process_cwd(missing_cwd)
        resolved_ok = os.path.isdir(resolved_cwd)
        passed.append(check(
            "切片工作目录缺失时自动回退",
            resolved_ok,
            repr((missing_cwd, resolved_cwd)),
        ))

    cleanup_session = service.UPLOAD_ROOT / __import__("uuid").uuid4().hex
    cleanup_session.mkdir(parents=True)
    (cleanup_session / "old.stl").write_text("old", encoding="ascii")

    import server
    cleanup_removed = server._cleanup_upload_sessions()
    passed.append(check(
        "启动时清理上次遗留的上传会话",
        cleanup_removed >= 1 and not cleanup_session.exists(),
        repr((cleanup_removed, cleanup_session)),
    ))
    with tempfile.TemporaryDirectory(prefix="v2_upload_paths_") as work:
        session = __import__("pathlib").Path(work)
        first = server._safe_upload_target(
            session, "批次A/零件/同名.stl", "同名.stl"
        )
        second = server._safe_upload_target(
            session, "批次B/零件/同名.stl", "同名.stl"
        )
        passed.append(check(
            "批量同名文件保留子目录",
            first != second
            and first.parent.name == "零件"
            and second.parent.name == "零件"
            and first.parent != second.parent,
            repr((str(first), str(second))),
        ))
        rejected = False
        try:
            server._safe_upload_target(session, "../逃逸.stl", "逃逸.stl")
        except ValueError:
            rejected = True
        passed.append(check("批量导入拒绝目录逃逸", rejected))

        preview_model = session / "preview.3mf"
        with zipfile.ZipFile(preview_model, "w") as archive:
            archive.writestr(
                "Metadata/plate_1_small.png",
                b"\x89PNG\r\n\x1a\npreview",
            )
        preview = server._thumbnail_data_uri(preview_model)
        passed.append(check(
            "3MF 自带缩略图可以提取",
            preview.startswith("data:image/png;base64,"),
            repr(preview[:40]),
        ))

        import native_dialog
        selection_file = session / "selection.json"
        expected_folder = os.path.join(
            tempfile.gettempdir(), "打印农场助手 输出"
        )
        native_dialog.write_result(selection_file, expected_folder)
        selection = json.loads(
            selection_file.read_text(encoding="utf-8")
        )
        passed.append(check(
            "目录选择结果保留中文路径",
            selection.get("path") == expected_folder,
            repr(selection),
        ))

        cleanup_dir = session / "cleanup-output"
        cleanup_dir.mkdir()
        for name in (
            ".layout_candidate_test.3mf",
            "切片诊断.txt",
            "切片报告.txt",
        ):
            (cleanup_dir / name).write_text("diagnostic", encoding="utf-8")
        keep_output = cleanup_dir / "紧凑摆盘测试1_摆盘.3mf"
        keep_output.write_bytes(b"model")
        keep_report = cleanup_dir / "多色排盘问题说明.md"
        keep_report.write_text("user report", encoding="utf-8")
        cleanup_task = service.TaskState(
            id="cleanup-test", output_dir=str(cleanup_dir)
        )
        service.TASKS._cleanup_task_artifacts(cleanup_task)
        passed.append(check(
            "输出目录只保留用户产物",
            keep_output.is_file()
            and keep_report.is_file()
            and not (cleanup_dir / ".layout_candidate_test.3mf").exists()
            and not (cleanup_dir / "切片诊断.txt").exists()
            and not (cleanup_dir / "切片报告.txt").exists(),
            repr(sorted(path.name for path in cleanup_dir.iterdir())),
        ))

    import http.client
    from http.server import ThreadingHTTPServer
    from urllib.parse import urlencode
    import server as bridge_server

    bridge = ThreadingHTTPServer(("127.0.0.1", 0), bridge_server.Handler)
    thread = threading.Thread(target=bridge.serve_forever, daemon=True)
    thread.start()
    session_id = ""
    try:
        connection = http.client.HTTPConnection(
            "127.0.0.1", bridge.server_port, timeout=20)

        def post(path, body, content_type):
            connection.request(
                "POST", path, body=body,
                headers={"Content-Type": content_type},
            )
            response = connection.getresponse()
            payload = json.loads(response.read().decode("utf-8"))
            return response.status, payload

        status, started = post(
            "/api/import/start", b"{}", "application/json")
        session_id = started.get("sessionId", "")
        with open(_generated_probe_stl(), "rb") as handle:
            model_bytes = handle.read()
        query = urlencode({
            "session": session_id,
            "relativePath": "中文批次/测试模型.stl",
        })
        status_file, _ = post(
            "/api/import/file?" + query,
            model_bytes,
            "application/octet-stream",
        )
        status_finish, finished = post(
            "/api/import/finish?session=" + session_id,
            b"{}",
            "application/json",
        )
        jobs = finished.get("jobs") or []
        passed.append(check(
            "模型导入使用原始二进制流并保留中文相对路径",
            status == 200
            and status_file == 200
            and status_finish == 200
            and len(jobs) == 1
            and jobs[0].get("relativePath")
            == "中文批次/测试模型.stl"
            and jobs[0].get("size") == len(model_bytes),
            repr((status, status_file, status_finish, finished)),
        ))
        status_release, released = post(
            "/api/import/release",
            b"{}",
            "application/json",
        )
        passed.append(check(
            "清空队列对应的上传会话已删除",
            status_release == 200
            and released.get("removed", 0) >= 1
            and not (bridge_server.UPLOAD_ROOT / session_id).exists(),
            repr((status_release, released)),
        ))
    finally:
        bridge.shutdown()
        bridge.server_close()
        if session_id:
            shutil.rmtree(
                bridge_server.UPLOAD_ROOT / session_id,
                ignore_errors=True,
            )

    if all(passed):
        print("V2 后端复用测试：全部通过")
        return 0
    print("V2 后端复用测试：失败")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
