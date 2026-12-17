# -*- coding: utf-8 -*-
"""打印农场助手的本机 OCR 与切片桥。

只监听 127.0.0.1，接收浏览器发来的图片 data URL，调用现有 ocr.py，
返回 Windows OCR 识别出的文字。切片任务仍由原 Python 程序执行。
"""

import base64
import io
import json
import os
import re
import shutil
import subprocess
import sys
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse

from PIL import Image

ROOT = os.path.dirname(os.path.abspath(__file__))
APP_DIR = (
    os.path.join(ROOT, "切片软件")
    if getattr(sys, "frozen", False)
    else os.path.join(os.path.dirname(ROOT), "切片软件")
)
STATIC_ROOT = os.path.join(ROOT, "dist")
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)

import ocr  # noqa: E402
from service import (  # noqa: E402
    CORE,
    PUBLIC_EDITION,
    TASKS,
    UPLOAD_ROOT,
    VALIDATIONS,
)
from local_log import LOG_DIR, log_event, log_exception, tail  # noqa: E402
if not PUBLIC_EDITION:
    from ai_assistant import (  # noqa: E402
        AIAssistant,
        AIConfigError,
        AIProviderError,
        AIResponseError,
    )


WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{index}" for index in range(1, 10)),
    *(f"LPT{index}" for index in range(1, 10)),
}

MODEL_SUFFIXES = (".stl", ".3mf", ".step", ".stp")
MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024
ORCA_NATIVE_ENV = "PRINTFARM_ORCA_NATIVE"
ORCA_PROCESS_KEYS = {
    "layer_height",
    "sparse_infill_density",
    "sparse_infill_pattern",
    "enable_support",
    "support_type",
    "support_on_build_plate_only",
    "support_threshold_angle",
    "wall_loops",
    "top_shell_layers",
    "bottom_shell_layers",
    "seam_position",
    "ironing_type",
    "outer_wall_speed",
    "inner_wall_speed",
    "sparse_infill_speed",
    "internal_solid_infill_speed",
    "top_surface_speed",
    "initial_layer_speed",
    "brim_type",
    "brim_width",
    "raft_layers",
    "skirt_loops",
}
AI_ASSISTANT = None if PUBLIC_EDITION else AIAssistant()


def _ai_options():
    return {
        "machines": list(CORE.app.machine_display),
        "materials": [
            value[0] for value in CORE.SliceApp.MATERIAL_INFO.values()
        ],
        "beds": [
            "Textured PEI Plate",
            "Cool Plate",
            "High Temp Plate",
            "Engineering Plate",
        ],
    }


def _orca_native_enabled():
    return os.environ.get(ORCA_NATIVE_ENV, "").strip() == "1"


def _orca_override_values(settings, command):
    values = {}
    layer_height = str(settings.get("layerHeight") or "").strip()
    if layer_height:
        values["layer_height"] = layer_height
    infill = str(settings.get("infill") or "").strip()
    if infill:
        values["sparse_infill_density"] = infill.rstrip("%") + "%"
    pattern = str(settings.get("pattern") or "").strip()
    if pattern:
        values["sparse_infill_pattern"] = pattern
    support = str(settings.get("supportMode") or "").strip()
    if support == "off":
        values["enable_support"] = 0
    elif support:
        values["enable_support"] = 1
        if support.startswith("tree"):
            values["support_type"] = "tree(auto)"
            values["support_on_build_plate_only"] = (
                1 if support == "tree_plate" else 0
            )
        elif support in ("normal", "tree_all", "tree_plate"):
            values["support_type"] = "normal(auto)"
    if settings.get("hideSeam"):
        values["seam_position"] = "nearest"
    if settings.get("topIroning"):
        values["ironing_type"] = "topmost"
    try:
        index = command.index("--process-override")
        override = str(command[index + 1] or "")
    except (ValueError, IndexError):
        override = ""
    for item in override.split(";"):
        if "=" not in item:
            continue
        key, value = item.split("=", 1)
        key = key.strip()
        if key in ORCA_PROCESS_KEYS:
            values[key] = value.strip()
    return values


def _native_output_path(models, output_dir, output_mode):
    suffix = "_摆盘.3mf" if output_mode == "3mf" else "_切片.gcode.3mf"
    if len(models) == 1:
        stem = os.path.splitext(os.path.basename(models[0]))[0]
    else:
        stem = "批量切片_%d文件" % len(models)
    return os.path.join(output_dir, stem + suffix)


def _orca_request_for(
    *,
    models,
    output,
    output_mode,
    command,
    settings,
    quantities=None,
):
    hardware = CORE._selected_hardware(settings)
    output_format = "3mf" if output_mode == "3mf" else "gcode"
    request_models = [
        os.path.abspath(str(path))
        for path in models
    ]
    clone_count = max(1, int(settings.get("clone") or 1))
    auto_arrange = bool(settings.get("autoArrange", True))
    orientation = bool(settings.get("orientation", True))
    request_quantities = list(quantities or [])
    direct_exact_export = False
    silhouette_clone_supported = False
    if (
        str(settings.get("layoutMode") or "") == "fill"
        and clone_count > 1
        and len(request_models) == 1
        and request_models[0].lower().endswith(".3mf")
    ):
        try:
            import layout_preview

            silhouette_clone_supported = bool(
                layout_preview.can_fill_single_model(request_models[0])
            )
        except Exception:
            silhouette_clone_supported = False
    if silhouette_clone_supported:
        prepared = TASKS._prepare_orca_clone_model(
            Path(request_models[0]).resolve(),
            clone_count,
            hardware["machine"],
        )
        request_models = [str(prepared)]
        clone_count = 1
        request_quantities = []
        auto_arrange = False
        orientation = False
        direct_exact_export = output_format == "3mf"
    preserve_project = bool(
        len(request_models) == 1
        and request_models[0].lower().endswith(".3mf")
        and isinstance(settings.get("parameterPolicy"), dict)
        and str(settings["parameterPolicy"].get("mode") or "") in (
            "file", "custom",
        )
    )
    return {
        "models": request_models,
        "output": os.path.abspath(output),
        "outputFormat": output_format,
        "clone": clone_count,
        "quantities": request_quantities,
        "machine": hardware["machine"],
        "material": str(settings.get("material") or "PLA"),
        "layerHeight": str(settings.get("layerHeight") or ""),
        "bedType": str(
            hardware.get("bed")
            or settings.get("bedType")
            or ""
        ),
        "autoArrange": auto_arrange,
        "orientation": orientation,
        "strictNative": silhouette_clone_supported,
        "directExactExport": direct_exact_export,
        "spacing": (
            2.0
            if str(settings.get("layoutMode") or "") == "fill"
            else 3.0
        ),
        "preserveProject": preserve_project,
        "values": _orca_override_values(settings, command),
    }


def _attach_orca_request(
    spec,
    *,
    mode,
    models,
    settings,
    batch_items=None,
):
    if not _orca_native_enabled():
        return spec
    models = [
        os.path.abspath(str(path)) for path in models
        if str(path).lower().endswith((".3mf", ".stl", ".step", ".stp"))
    ]
    if not models:
        return spec
    combined_batch = bool(
        mode == "batch"
        and settings.get("batchOutputMode") == "combined"
    )
    output_mode = (
        "3mf"
        if combined_batch or settings.get("outputMode") == "3mf"
        else "gcode"
    )
    output_dir = str(spec.get("outputDir") or "")
    commands = spec.get("commands") or []
    outputs = spec.get("outputs") or []

    if mode == "multicolor":
        if output_mode != "gcode":
            return spec
        plan_dirs = list(
            spec.get("planDirs")
            or ([spec.get("outputDir")] if spec.get("outputDir") else [])
        )
        if not plan_dirs:
            return spec
        requests = []
        for index, plan_dir in enumerate(plan_dirs):
            source = models[index] if index < len(models) else models[0]
            stem = os.path.splitext(os.path.basename(source))[0]
            requests.append({
                "modelGlob": os.path.join(
                    plan_dir, "2_继续编辑_*.3mf"),
                "output": os.path.join(
                    plan_dir, stem + "_多色原生切片.gcode.3mf"),
                "outputFormat": "gcode",
                "machine": CORE._selected_hardware(settings)["machine"],
                "material": str(settings.get("material") or "PLA"),
                "layerHeight": str(settings.get("layerHeight") or ""),
                "autoArrange": False,
                "orientation": False,
                "multiMaterial": True,
                "strictNative": True,
                "preserveProject": True,
                "clone": 1,
                "quantities": [],
                "spacing": 3.0,
                "values": {},
            })
        spec["orcaAfter"] = requests
        return spec

    if commands and outputs and len(commands) == len(outputs):
        requests = []
        for index, (command, output) in enumerate(zip(commands, outputs)):
            source = models[index] if index < len(models) else models[0]
            quantity = 1
            if batch_items and index < len(batch_items):
                quantity = max(1, int(batch_items[index].get("quantity") or 1))
            request = _orca_request_for(
                models=[source],
                output=output,
                output_mode=output_mode,
                command=command,
                settings=settings,
                quantities=[quantity],
            )
            request["preserveProject"] = bool(
                source.lower().endswith(".3mf")
                and isinstance(settings.get("parameterPolicy"), dict)
                and str(settings["parameterPolicy"].get("mode") or "")
                in ("file", "custom")
            )
            requests.append(request)
        spec["orcaRequests"] = requests
        return spec

    output = str(spec.get("output") or "").strip()
    if not output:
        output = _native_output_path(models, output_dir, output_mode)
    quantities = [
        max(1, int(item.get("quantity") or 1))
        for item in (batch_items or [])
    ]
    if len(quantities) != len(models):
        quantities = []
    request = _orca_request_for(
        models=models,
        output=output,
        output_mode=output_mode,
        command=spec.get("command") or [],
        settings=settings,
        quantities=quantities,
    )
    request["multiMaterial"] = mode == "multicolor"
    spec["orcaRequest"] = request
    return spec


def _cleanup_upload_sessions(root=None):
    """Drop temporary model copies from previous app sessions."""
    root = Path(root or UPLOAD_ROOT)
    if not root.is_dir():
        return 0
    removed = 0
    for child in root.iterdir():
        if (
            not child.is_dir()
            or len(child.name) != 32
            or any(ch not in "0123456789abcdef" for ch in child.name)
        ):
            continue
        try:
            shutil.rmtree(child)
            removed += 1
        except OSError:
            log_exception(
                "导入",
                "清理旧上传会话失败：%s" % child.name,
            )
    return removed


def _is_local_origin(value):
    """Allow the bundled UI and local Vite preview, nothing else."""
    try:
        parsed = urlparse(str(value or ""))
    except ValueError:
        return False
    return (
        parsed.scheme in ("http", "https")
        and parsed.hostname in ("127.0.0.1", "localhost")
    )


def _is_local_host(value):
    """Reject DNS-rebinding requests that reach the loopback listener."""
    try:
        parsed = urlparse("//" + str(value or ""))
    except ValueError:
        return False
    return parsed.hostname in ("127.0.0.1", "localhost")


def _thumbnail_data_uri(path: Path):
    """提取 Bambu 3MF 自带的盘面缩略图，避免前端重复渲染模型。"""
    if path.suffix.lower() != ".3mf":
        return ""
    preferred = (
        "Metadata/plate_1_small.png",
        "Metadata/plate_1.png",
        "Metadata/plate_no_light_1.png",
        "Metadata/top_1.png",
        "Metadata/thumbnail.png",
    )
    try:
        with zipfile.ZipFile(path) as archive:
            names = set(archive.namelist())
            candidates = list(preferred)
            candidates.extend(sorted(
                name for name in names
                if "thumbnail" in name.lower()
                and name.lower().endswith((".png", ".jpg", ".jpeg"))
            ))
            for name in candidates:
                if name not in names:
                    continue
                data = archive.read(name)
                if not data or len(data) > 2 * 1024 * 1024:
                    continue
                suffix = Path(name).suffix.lower()
                mime = "image/jpeg" if suffix in (".jpg", ".jpeg") else "image/png"
                return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
    except (OSError, zipfile.BadZipFile, KeyError):
        pass
    return ""


def _project_parameter_summary(path: Path):
    """Read the process parameters embedded in a Bambu 3MF project."""
    if path.suffix.lower() != ".3mf":
        return {"hasEmbeddedSettings": False}
    try:
        with zipfile.ZipFile(path) as archive:
            if "Metadata/project_settings.config" not in archive.namelist():
                return {"hasEmbeddedSettings": False}
            config = json.loads(
                archive.read("Metadata/project_settings.config").decode(
                    "utf-8", "replace"
                )
            )
    except (OSError, ValueError, zipfile.BadZipFile):
        return {"hasEmbeddedSettings": False}

    def first(key):
        value = config.get(key)
        if isinstance(value, list):
            return value[0] if value else None
        return value

    def text(key):
        value = first(key)
        return "" if value is None else str(value).strip()

    layer_height = text("layer_height")
    infill = text("sparse_infill_density")
    if infill and not infill.endswith("%"):
        infill += "%"
    support = text("enable_support").lower() in ("1", "true", "yes")
    plate_only = text("support_on_build_plate_only").lower() in (
        "1", "true", "yes"
    )
    result = {
        "hasEmbeddedSettings": True,
        "layerHeight": layer_height,
        "infill": infill,
        "pattern": text("sparse_infill_pattern"),
        "supportEnabled": support,
        "supportType": text("support_type"),
        "supportPlateOnly": plate_only,
        "material": text("filament_type"),
    }
    return {
        key: value
        for key, value in result.items()
        if value not in ("", None)
    }


def _safe_upload_target(session: Path, relative_path: str, fallback: str):
    """把浏览器给出的相对路径安全地落到本次上传目录。"""
    raw_parts = str(relative_path or fallback).replace("\\", "/").split("/")
    parts = []
    for raw in raw_parts:
        if raw in ("", "."):
            continue
        if raw == "..":
            raise ValueError("导入路径不能跳出上传目录")
        clean = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", raw).rstrip(" .")
        if not clean:
            clean = "_"
        if clean.split(".", 1)[0].upper() in WINDOWS_RESERVED_NAMES:
            clean = "_" + clean
        parts.append(clean)
    if not parts:
        raise ValueError("模型文件名无效")
    target = session.joinpath(*parts)
    session_root = session.resolve()
    resolved = target.resolve()
    if session_root not in resolved.parents:
        raise ValueError("导入路径不能跳出上传目录")
    if target.exists():
        suffix = target.suffix
        stem = target.name[:-len(suffix)] if suffix else target.name
        counter = 2
        while target.exists():
            target = target.with_name(f"{stem}_{counter}{suffix}")
            counter += 1
    target.parent.mkdir(parents=True, exist_ok=True)
    return target


def _upload_session(value):
    session_id = str(value or "").strip().lower()
    try:
        if uuid.UUID(session_id).hex != session_id:
            raise ValueError
    except (AttributeError, ValueError):
        raise ValueError("导入会话无效")
    session = UPLOAD_ROOT / session_id
    if not session.is_dir():
        raise ValueError("导入会话不存在")
    return session


def _import_job(session: Path, target: Path):
    name = target.name
    material = "待识别"
    color = ""
    merge_parts = 1
    merge_issue = ""
    if target.suffix.lower() == ".3mf":
        if not zipfile.is_zipfile(target):
            raise ValueError(f"{name} 不是完整的 3MF 工程")
        try:
            import unpack_3mf
            info = unpack_3mf.project_filament_info(
                str(target), deep=False)
            merge_parts = unpack_3mf.count_printable_parts(str(target))
            classes = info.get("color_classes") or []
            if len(classes) == 1:
                color = str(classes[0])
                material = "单色工程"
            elif classes:
                material = "%d 色工程" % len(classes)
            used_colors = info.get("used_colors") or []
            used_types = info.get("used_types") or []
            if len(used_colors) > 1 or len(used_types) > 1:
                merge_issue = "检测到多色或多材料，请改用多色排盘"
        except Exception:
            pass
    return {
        "path": str(target),
        "name": name,
        "relativePath": target.relative_to(session).as_posix(),
        "size": target.stat().st_size,
        "material": material,
        "color": color,
        "preview": _thumbnail_data_uri(target),
        "fileSettings": _project_parameter_summary(target),
        "mergeParts": merge_parts,
        "mergeIssue": merge_issue,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "TuozhuUI/0.1"

    def _send(self, status, payload):
        body = (
            b""
            if status == 204
            else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        )
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        origin = self.headers.get("Origin", "")
        if origin and _is_local_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Vary", "Origin")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _send_file(self, path):
        path = Path(path)
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(path.stat().st_size))
        self.send_header(
            "Content-Disposition",
            "attachment; filename*=UTF-8''%s" % quote(path.name),
        )
        origin = self.headers.get("Origin", "")
        if origin and _is_local_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        with path.open("rb") as handle:
            shutil.copyfileobj(handle, self.wfile)

    def _send_bytes(self, body, content_type="application/octet-stream"):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        origin = self.headers.get("Origin", "")
        if origin and _is_local_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _guard_request(self):
        """Block cross-site webpages and DNS rebinding from calling local APIs."""
        origin = self.headers.get("Origin", "")
        if origin and not _is_local_origin(origin):
            self._send(403, {"ok": False, "error": "local origin required"})
            return False
        site = self.headers.get("Sec-Fetch-Site", "")
        if site == "cross-site":
            self._send(403, {"ok": False, "error": "cross-site request blocked"})
            return False
        if not _is_local_host(self.headers.get("Host", "")):
            self._send(403, {"ok": False, "error": "local host required"})
            return False
        return True

    def do_OPTIONS(self):  # noqa: N802
        if not self._guard_request():
            return
        self._send(204, {})

    def do_GET(self):  # noqa: N802
        if not self._guard_request():
            return
        path = urlparse(self.path).path
        if path == "/api/health":
            available, reason = ocr.available()
            self._send(200, {"ok": available, "reason": reason})
            return
        if path == "/api/result-file":
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            task_id = (query.get("task") or [""])[0]
            kind = (query.get("kind") or [""])[0]
            if kind not in ("gcode", "editable"):
                self._send(400, {"ok": False, "error": "未知结果类型"})
                return
            artifact = TASKS.artifact_path(task_id, kind)
            if artifact is None:
                self._send(404, {"ok": False, "error": "当前结果没有这个文件"})
                return
            self._send_file(artifact)
            return
        if path == "/api/result-bundle":
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            task_id = (query.get("task") or [""])[0]
            kind = (query.get("kind") or [""])[0]
            if kind not in ("gcode", "editable"):
                self._send(400, {"ok": False, "error": "未知结果类型"})
                return
            artifact = TASKS.artifact_bundle(task_id, kind)
            if artifact is None:
                self._send(404, {"ok": False, "error": "当前结果没有可打包文件"})
                return
            self._send_file(artifact)
            return
        if path == "/api/result-gcode":
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            task_id = (query.get("task") or [""])[0]
            try:
                plate = max(1, int((query.get("plate") or ["1"])[0]))
            except ValueError:
                self._send(400, {"ok": False, "error": "盘号无效"})
                return
            body = TASKS.gcode_bytes(task_id, plate)
            if body is None:
                self._send(404, {"ok": False, "error": "当前结果没有 G-code"})
                return
            self._send_bytes(body, "text/plain; charset=utf-8")
            return
        if path == "/api/result-toolpath":
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            task_id = (query.get("task") or [""])[0]
            try:
                plate = max(1, int((query.get("plate") or ["1"])[0]))
                layer = int((query.get("layer") or ["-1"])[0])
            except ValueError:
                self._send(400, {"ok": False, "error": "预览层参数无效"})
                return
            payload = TASKS.toolpath_preview(task_id, plate, layer)
            if payload is None:
                self._send(404, {"ok": False, "error": "当前结果没有 G-code"})
                return
            self._send(200, {"ok": True, **payload})
            return
        if path == "/api/result-toolpath-buffer":
            parsed = urlparse(self.path)
            query = parse_qs(parsed.query)
            task_id = (query.get("task") or [""])[0]
            try:
                plate = max(1, int((query.get("plate") or ["1"])[0]))
            except ValueError:
                self._send(400, {"ok": False, "error": "盘号无效"})
                return
            try:
                buffer_path = TASKS.toolpath_buffer(task_id, plate)
            except Exception:  # noqa: BLE001
                log_exception("预览", "生成 GPU 刀路缓冲失败")
                self._send(500, {"ok": False, "error": "生成刀路预览失败"})
                return
            if buffer_path is None:
                self._send(404, {"ok": False, "error": "当前结果没有 G-code"})
                return
            self._send_file(buffer_path)
            return
        if path == "/api/state":
            self._send(200, {"ok": True, **TASKS.snapshot()})
            return
        if path == "/api/layout-validation/state":
            self._send(200, {
                "ok": True,
                **VALIDATIONS.snapshot(),
            })
            return
        if path == "/api/config":
            layout_mode = str(
                CORE.app.cfg.get("layout_mode") or "compact")
            valid_layout_modes = ("original", "fill", "compact", "support")
            if layout_mode not in valid_layout_modes:
                layout_mode = "compact"
            raw_layout_modes = CORE.app.cfg.get("layout_modes")
            layout_modes_migrated = isinstance(raw_layout_modes, dict)
            layout_modes = (
                dict(raw_layout_modes)
                if layout_modes_migrated
                else {}
            )
            for workspace_mode in (
                "workbench",
                "batch",
                "multicolor",
                "figurine",
            ):
                value = layout_modes.get(workspace_mode)
                if value not in valid_layout_modes:
                    layout_modes.pop(workspace_mode, None)
            self._send(
                200,
                {
                    "ok": True,
                    "machines": list(CORE.app.machine_display),
                    "materials": [
                        value[0]
                        for value in CORE.SliceApp.MATERIAL_INFO.values()
                    ],
                    "machine": CORE.app.cfg.get("machine", ""),
                    "process": CORE.app.cfg.get("process", ""),
                    "filament": CORE.app.cfg.get("filament", ""),
                    "bed": CORE.app.cfg.get("bed", "Textured PEI Plate"),
                    "layoutMode": layout_mode,
                    "layoutModes": layout_modes,
                    "layoutModeNeedsMigration": not layout_modes_migrated,
                    "outputDir": CORE.app.cfg.get(
                        "output_dir",
                        os.path.join(os.path.expanduser("~"), "Desktop", "切片文件"),
                    ),
                    "toolbox": {
                        "hideSeam": bool(
                            (CORE.app.cfg.get("toolbox") or {}).get(
                                "hide_z_seam"
                            )
                        ),
                        "topIroning": bool(
                            (CORE.app.cfg.get("toolbox") or {}).get(
                                "top_ironing"
                            )
                        ),
                        "smoothCoefficient": str(
                            (CORE.app.cfg.get("toolbox") or {}).get(
                                "smooth_coefficient"
                            )
                            or ""
                        ),
                    },
                },
            )
            return
        if path == "/api/meta":
            self._send(200, {"ok": True, **CORE.metadata()})
            return
        if path == "/api/ai/config":
            if PUBLIC_EDITION:
                self._send(403, {"ok": False, "error": "公开版不提供 AI 助手"})
                return
            self._send(200, {"ok": True, **AI_ASSISTANT.public_config()})
            return
        if path == "/api/onboarding":
            from service import onboarding_state

            self._send(200, {"ok": True, **onboarding_state()})
            return
        if path == "/api/logs":
            self._send(
                200,
                {"ok": True, "path": str(LOG_DIR), "text": tail(300)},
            )
            return
        if path == "/api/open-logs":
            try:
                os.makedirs(LOG_DIR, exist_ok=True)
                os.startfile(str(LOG_DIR))  # noqa: S606
                self._send(200, {"ok": True, "path": str(LOG_DIR)})
            except OSError as exc:
                self._send(500, {"ok": False, "error": str(exc)[:160]})
            return
        if path.startswith("/api/"):
            self._send(404, {"ok": False, "error": "not found"})
            return
        self._serve_static(path)

    def do_POST(self):  # noqa: N802
        if not self._guard_request():
            return
        parsed_request = urlparse(self.path)
        request_path = parsed_request.path
        request_query = parse_qs(parsed_request.query)
        if PUBLIC_EDITION and request_path.startswith("/api/ai/"):
            self._send(403, {"ok": False, "error": "公开版不提供 AI 助手"})
            return
        if self.path == "/api/open-pet":
            if PUBLIC_EDITION:
                self._send(
                    403,
                    {"ok": False, "error": "公开版不提供悬浮助手"},
                )
                return
            script = os.path.join(APP_DIR, "pet.py")
            if not os.path.isfile(script):
                self._send(404, {"ok": False, "error": "找不到桌面挂件 pet.py"})
                return
            try:
                flags = 0x08000000 if os.name == "nt" else 0
                command = (
                    [sys.executable, "--pet"]
                    if getattr(sys, "frozen", False)
                    else [sys.executable, script]
                )
                subprocess.Popen(command, cwd=APP_DIR, creationflags=flags)
                log_event("助手", "启动桌面悬浮助手", {"command": command})
                self._send(200, {"ok": True, "mode": "desktop"})
            except OSError as exc:
                self._send(500, {"ok": False, "error": str(exc)[:160]})
            return
        if request_path == "/api/ai/config":
            try:
                payload = self._read_json(1024 * 1024)
                config = AI_ASSISTANT.save_config(payload)
                self._send(200, {"ok": True, **config})
            except AIConfigError as exc:
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            except Exception as exc:  # noqa: BLE001
                log_exception("AI", "保存 AI 助手设置失败")
                self._send(500, {
                    "ok": False,
                    "error": ("保存 AI 设置失败：" + str(exc))[:240],
                })
            return
        if request_path == "/api/ai/test":
            try:
                result = AI_ASSISTANT.test_connection()
                self._send(200, result)
            except AIConfigError as exc:
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            except AIProviderError as exc:
                self._send(502, {"ok": False, "error": str(exc)[:300]})
            except Exception as exc:  # noqa: BLE001
                log_exception("AI", "AI 连接测试失败")
                self._send(500, {
                    "ok": False,
                    "error": ("AI 连接测试失败：" + str(exc))[:240],
                })
            return
        if request_path == "/api/ai/assistant":
            try:
                payload = self._read_json(1024 * 1024)
                result = AI_ASSISTANT.assistant(
                    payload,
                    _ai_options(),
                )
                self._send(200, result)
            except (AIConfigError, AIResponseError) as exc:
                self._send(422, {"ok": False, "error": str(exc)[:300]})
            except AIProviderError as exc:
                self._send(502, {"ok": False, "error": str(exc)[:300]})
            except Exception as exc:  # noqa: BLE001
                log_exception("AI", "AI 参数建议失败")
                self._send(500, {
                    "ok": False,
                    "error": ("AI 参数建议失败：" + str(exc))[:240],
                })
            return
        if self.path == "/api/parse":
            try:
                payload = self._read_json(4 * 1024 * 1024)
                text = str(payload.get("text") or "")
                models = [
                    str(path) for path in payload.get("models", [])
                    if os.path.isfile(str(path))
                ]
                result = CORE.parse(text, models)
                self._send(200, {"ok": True, **result})
            except Exception as exc:  # noqa: BLE001
                log_exception("参数", "参数解析接口失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/log":
            try:
                payload = self._read_json(1024 * 1024)
                log_event(
                    str(payload.get("category") or "界面"),
                    str(payload.get("message") or ""),
                    payload.get("data"),
                )
                self._send(200, {"ok": True})
            except Exception as exc:  # noqa: BLE001
                log_exception("日志", "写入前端日志失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if request_path == "/api/import/start":
            try:
                session = UPLOAD_ROOT / uuid.uuid4().hex
                session.mkdir(parents=True, exist_ok=False)
                if not _orca_native_enabled():
                    TASKS.warm_slice_worker()
                self._send(200, {"ok": True, "sessionId": session.name})
            except Exception as exc:  # noqa: BLE001
                log_exception("导入", "创建导入会话失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if request_path == "/api/import/release":
            if TASKS.snapshot().get("busy"):
                self._send(
                    409,
                    {"ok": False, "error": "切片运行中不能清理上传文件"},
                )
                return
            try:
                removed = _cleanup_upload_sessions()
                self._send(200, {"ok": True, "removed": removed})
            except Exception as exc:  # noqa: BLE001
                log_exception("导入", "清理上传会话失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if request_path == "/api/import/file":
            target = None
            try:
                session = _upload_session(
                    (request_query.get("session") or [""])[0])
                relative_path = (
                    request_query.get("relativePath") or [""])[0]
                name = Path(relative_path).name
                if not name.lower().endswith(MODEL_SUFFIXES):
                    raise ValueError("不是支持的模型文件")
                if name.lower().endswith(".gcode.3mf"):
                    raise ValueError("已经切片的 3MF 不能再次导入")
                target = _safe_upload_target(
                    session, relative_path, name or "model.stl")
                self._write_request_body(target)
                self._send(
                    200,
                    {
                        "ok": True,
                        "path": str(target),
                        "relativePath": target.relative_to(session).as_posix(),
                    },
                )
            except Exception as exc:  # noqa: BLE001
                if target is not None:
                    try:
                        target.unlink()
                    except OSError:
                        pass
                log_exception("导入", "流式写入模型失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if request_path == "/api/import/finish":
            try:
                session = _upload_session(
                    (request_query.get("session") or [""])[0])
                jobs = []
                issues = []
                for target in sorted(
                    (
                        path for path in session.rglob("*")
                        if path.is_file()
                        and path.suffix.lower() in MODEL_SUFFIXES
                    ),
                    key=lambda path: path.relative_to(session).as_posix(),
                ):
                    try:
                        jobs.append(_import_job(session, target))
                    except Exception as exc:  # noqa: BLE001
                        issues.append(str(exc))
                        try:
                            target.unlink()
                        except OSError:
                            pass
                self._send(
                    200 if jobs else 400,
                    {
                        "ok": bool(jobs),
                        "jobs": jobs,
                        "issues": issues,
                        "error": "；".join(issues),
                    },
                )
                log_event(
                    "导入",
                    "流式导入模型文件",
                    {"jobs": jobs, "issues": issues},
                )
            except Exception as exc:  # noqa: BLE001
                log_exception("导入", "完成模型导入失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/import":
            try:
                payload = self._read_json(256 * 1024 * 1024)
                session = UPLOAD_ROOT / uuid.uuid4().hex
                session.mkdir(parents=True, exist_ok=True)
                jobs = []
                issues = []
                for item in payload.get("files", []):
                    name = Path(str(item.get("name") or "model.stl")).name
                    relative_path = str(
                        item.get("relativePath") or name
                    )
                    if not name.lower().endswith((".stl", ".3mf", ".step", ".stp")):
                        continue
                    if name.lower().endswith(".gcode.3mf"):
                        issues.append(f"{name} 已经切片，请导入原始 3MF")
                        continue
                    target = _safe_upload_target(
                        session, relative_path, name
                    )
                    raw = str(item.get("data") or "")
                    if "," in raw:
                        raw = raw.split(",", 1)[1]
                    target.write_bytes(base64.b64decode(raw))
                    if target.suffix.lower() == ".3mf" and not zipfile.is_zipfile(target):
                        issues.append(f"{name} 不是完整的 3MF 工程")
                        try:
                            target.unlink()
                        except OSError:
                            pass
                        continue
                    material = "待识别"
                    color = ""
                    merge_parts = 1
                    merge_issue = ""
                    if target.suffix.lower() == ".3mf":
                        try:
                            import unpack_3mf
                            info = unpack_3mf.project_filament_info(str(target))
                            merge_parts = unpack_3mf.count_printable_parts(
                                str(target))
                            classes = info.get("color_classes") or []
                            if len(classes) == 1:
                                color = str(classes[0])
                                material = "单色工程"
                            elif classes:
                                material = "%d 色工程" % len(classes)
                            used_colors = info.get("used_colors") or []
                            used_types = info.get("used_types") or []
                            if (len(used_colors) > 1
                                    or len(used_types) > 1):
                                merge_issue = (
                                    "检测到多色或多材料，请改用多色排盘")
                        except Exception:
                            pass
                    jobs.append(
                        {
                            "path": str(target),
                            "name": name,
                            "relativePath": target.relative_to(session).as_posix(),
                            "size": target.stat().st_size,
                            "material": material,
                            "color": color,
                            "preview": _thumbnail_data_uri(target),
                            "fileSettings": _project_parameter_summary(target),
                            "mergeParts": merge_parts,
                            "mergeIssue": merge_issue,
                        }
                    )
                self._send(
                    200 if jobs else 400,
                    {
                        "ok": bool(jobs),
                        "jobs": jobs,
                        "issues": issues,
                        "error": "；".join(issues),
                    },
                )
                log_event(
                    "导入",
                    "导入模型文件",
                    {"jobs": jobs, "issues": issues},
                )
            except Exception as exc:  # noqa: BLE001
                log_exception("导入", "模型导入失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/slice":
            try:
                payload = self._read_json(4 * 1024 * 1024)
                spec = CORE.build_command(
                    mode=str(payload.get("mode") or "workbench"),
                    models=[os.path.abspath(str(path)) for path in payload.get("models", [])],
                    settings=payload.get("settings") or {},
                    command_text=str(payload.get("command") or ""),
                    output_dir=os.path.abspath(str(payload.get("outputDir") or "")),
                    batch_items=payload.get("batchItems") or [],
                )
                spec = _attach_orca_request(
                    spec,
                    mode=str(payload.get("mode") or "workbench"),
                    models=[
                        os.path.abspath(str(path))
                        for path in payload.get("models", [])
                    ],
                    settings=payload.get("settings") or {},
                    batch_items=payload.get("batchItems") or [],
                )
                CORE.persist_settings(
                    os.path.abspath(str(payload.get("outputDir") or "")),
                    payload.get("settings") or {},
                    str(payload.get("mode") or "workbench"),
                )
                task_id = TASKS.start(spec)
                log_event(
                    "切片",
                    "切片接口已受理",
                    {"taskId": task_id, "mode": payload.get("mode")},
                )
                self._send(200, {"ok": True, "taskId": task_id, **TASKS.snapshot()})
            except Exception as exc:  # noqa: BLE001
                log_exception("切片", "启动切片接口失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/layout-preview":
            try:
                payload = self._read_json(4 * 1024 * 1024)
                preview = CORE.preview_layout(
                    mode=str(payload.get("mode") or "workbench"),
                    models=payload.get("models") or [],
                    settings=payload.get("settings") or {},
                    batch_items=payload.get("batchItems") or [],
                    include_meshes=bool(
                        payload.get("includeMeshes", True)),
                    fast_layout=bool(
                        payload.get("fastLayout", False)),
                )
                self._send(200, {"ok": True, **preview})
            except Exception as exc:  # noqa: BLE001
                log_exception("布局", "快速俯视预览失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/layout-candidates":
            try:
                payload = self._read_json(4 * 1024 * 1024)
                candidates = CORE.preview_layout_candidates(
                    mode=str(payload.get("mode") or "workbench"),
                    models=payload.get("models") or [],
                    settings=payload.get("settings") or {},
                    batch_items=payload.get("batchItems") or [],
                )
                self._send(200, candidates)
            except Exception as exc:  # noqa: BLE001
                log_exception("布局", "生成摆盘候选失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/layout-mode":
            try:
                payload = self._read_json(1024 * 1024)
                layout_modes = CORE.persist_layout_mode(
                    str(payload.get("mode") or ""),
                    str(payload.get("layoutMode") or ""),
                )
                self._send(200, {
                    "ok": True,
                    "layoutModes": layout_modes,
                })
            except Exception as exc:  # noqa: BLE001
                log_exception("布局", "保存摆盘方案偏好失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/layout-validation/start":
            try:
                payload = self._read_json(1024 * 1024)
                task_id = str(payload.get("taskId") or "")
                artifact = TASKS.artifact_path(task_id, "editable")
                if artifact is None:
                    raise ValueError("可编辑工程尚未落盘")
                result = VALIDATIONS.start(task_id, artifact)
                self._send(200, {"ok": True, **result})
            except Exception as exc:  # noqa: BLE001
                log_exception("校验", "启动后台布局校验失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/layout-validation/cancel":
            self._send(200, {
                "ok": True,
                "cancelled": VALIDATIONS.cancel(),
                **VALIDATIONS.snapshot(),
            })
            return
        if self.path == "/api/onboarding/ack":
            try:
                payload = self._read_json(1024 * 1024)
                from service import acknowledge_onboarding

                state = acknowledge_onboarding(
                    str(payload.get("version") or "")
                )
                self._send(200, {"ok": True, **state})
            except Exception as exc:  # noqa: BLE001
                log_exception("指引", "确认使用指引失败")
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/cancel":
            self._send(200, {"ok": TASKS.cancel(), **TASKS.snapshot()})
            return
        if self.path == "/api/rules":
            try:
                payload = self._read_json(1024 * 1024)
                meta = CORE.rule_action(
                    str(payload.get("action") or ""),
                    str(payload.get("norm") or ""),
                    bool(payload.get("enabled", True)),
                )
                self._send(200, {"ok": True, **meta})
            except Exception as exc:  # noqa: BLE001
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/open-output":
            try:
                payload = self._read_json(1024 * 1024)
                folder = os.path.abspath(str(payload.get("path") or ""))
                if not os.path.isdir(folder):
                    raise ValueError("输出目录不存在")
                os.startfile(folder)  # noqa: S606
                log_event("输出", "打开输出目录", {"path": folder})
                self._send(200, {"ok": True})
            except Exception as exc:  # noqa: BLE001
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path == "/api/choose-output":
            try:
                script = os.path.join(ROOT, "native_dialog.py")
                flags = 0x08000000 if os.name == "nt" else 0
                UPLOAD_ROOT.mkdir(parents=True, exist_ok=True)
                result_path = UPLOAD_ROOT / (
                    ".choose-output-%s.json" % uuid.uuid4().hex
                )
                command = (
                    [sys.executable, "--choose-output", str(result_path)]
                    if getattr(sys, "frozen", False)
                    else [sys.executable, script, str(result_path)]
                )
                result = subprocess.run(
                    command,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=flags,
                    timeout=180,
                )
                folder = ""
                if result_path.is_file():
                    try:
                        payload = json.loads(
                            result_path.read_text(encoding="utf-8")
                        )
                        folder = str(payload.get("path") or "")
                    except (OSError, ValueError):
                        folder = ""
                if not folder:
                    folder = result.stdout.strip()
                log_event(
                    "输出",
                    "选择输出目录",
                    {"path": folder, "stderr": result.stderr[-300:]},
                )
                try:
                    result_path.unlink()
                except OSError:
                    pass
                self._send(
                    200 if folder else 400,
                    {"ok": bool(folder), "path": folder,
                     "error": "" if folder else (result.stderr or "未选择目录")[:240]},
                )
            except Exception as exc:  # noqa: BLE001
                self._send(400, {"ok": False, "error": str(exc)[:240]})
            return
        if self.path != "/api/ocr":
            self._send(404, {"ok": False, "error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 16 * 1024 * 1024:
                self._send(413, {"ok": False, "error": "图片太大或请求为空"})
                return
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            image_data = str(payload.get("image") or "")
            if "," in image_data:
                image_data = image_data.split(",", 1)[1]
            raw = base64.b64decode(image_data, validate=True)
            image = Image.open(io.BytesIO(raw)).convert("RGB")
            log_event(
                "OCR",
                "开始识别图片",
                {"bytes": len(raw), "size": image.size},
            )
            ok, text, note = ocr.read_image(image)
            log_event(
                "OCR",
                "图片识别完成",
                {"ok": ok, "text": text, "note": note},
            )
            self._send(
                200 if ok else 422,
                {
                    "ok": bool(ok),
                    "text": text if ok else "",
                    "note": note if ok else "",
                    "error": "" if ok else (note or "没认出文字"),
                },
            )
        except Exception as exc:  # noqa: BLE001
            log_exception("OCR", "图片识别失败")
            self._send(500, {"ok": False, "error": str(exc)[:160]})

    def log_message(self, _format, *_args):
        return

    def log_request(self, code="-", size="-"):
        path = urlparse(self.path).path
        if path.startswith("/api/"):
            log_event(
                "接口",
                "HTTP 请求",
                {
                    "method": getattr(self, "command", ""),
                    "path": path,
                    "status": code,
                    "bytes": size,
                },
            )

    def _read_json(self, limit):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > limit:
            raise ValueError("请求为空或文件太大")
        return json.loads(self.rfile.read(length).decode("utf-8"))

    def _write_request_body(self, target: Path):
        remaining = int(self.headers.get("Content-Length", "0"))
        if remaining <= 0 or remaining > MAX_UPLOAD_BYTES:
            raise ValueError("模型文件为空或太大")
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("wb") as handle:
            while remaining > 0:
                chunk = self.rfile.read(min(1024 * 1024, remaining))
                if not chunk:
                    raise OSError("模型上传连接提前中断")
                handle.write(chunk)
                remaining -= len(chunk)

    def _serve_static(self, request_path):
        rel = unquote(request_path).lstrip("/") or "index.html"
        target = os.path.abspath(os.path.join(STATIC_ROOT, rel))
        root = os.path.abspath(STATIC_ROOT)
        if not target.startswith(root + os.sep) and target != root:
            self._send(403, {"ok": False, "error": "forbidden"})
            return
        if not os.path.isfile(target):
            target = os.path.join(root, "index.html")
        if not os.path.isfile(target):
            self._send(404, {"ok": False, "error": "frontend not built"})
            return
        ext = os.path.splitext(target)[1].lower()
        content_type = {
            ".html": "text/html; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".ico": "image/x-icon",
            ".png": "image/png",
            ".woff2": "font/woff2",
        }.get(ext, "application/octet-stream")
        try:
            with open(target, "rb") as handle:
                body = handle.read()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)
        except OSError as exc:
            self._send(500, {"ok": False, "error": str(exc)[:160]})


if __name__ == "__main__":
    _cleanup_upload_sessions()
    available, reason = ocr.available()
    if not available:
        print("OCR 不可用：%s" % reason)
    server = ThreadingHTTPServer(("127.0.0.1", 4180), Handler)
    print("OCR bridge: http://127.0.0.1:4180")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
