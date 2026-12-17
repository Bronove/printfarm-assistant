# -*- coding: utf-8 -*-
"""打印农场助手桌面端后端：复用原版解析器与切片 CLI，不维护第二套业务规则。"""

from __future__ import annotations

import importlib.util
import json
import hashlib
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
import zipfile
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

FROZEN = bool(getattr(sys, "frozen", False))
PUBLIC_EDITION = (
    Path(__file__).with_name("public_edition.flag").is_file()
    or os.environ.get("PRINTFARM_PUBLIC_EDITION") == "1"
)
PUBLIC_WORKSPACE_MODES = frozenset(("workbench", "batch", "multicolor"))
ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
APP_DIR = Path(sys.executable).resolve().parent if FROZEN else ROOT.parent
BUNDLE_DIR = ROOT
DATA_DIR = BUNDLE_DIR if FROZEN else APP_DIR / "切片软件"
LEGACY_DIR = APP_DIR if FROZEN else DATA_DIR
LEGACY_APP = DATA_DIR / "切片软件.pyw"
CLI_DIR = DATA_DIR / "bambu_cli"
CONFIG_PATH = LEGACY_DIR / "config.json"
ONBOARDING_NAME = "onboarding.json"
PROTECTED_CORE_NAME = "protected_core.exe"
PROTECTED_CORE_HASH_NAME = "protected_core.sha256"
PROTECTED_CORE_PROTOCOL = "printfarm-layout/2"
PROTECTED_CORE_VERSION = "2.0.0"
UPLOAD_ROOT = (
    Path(tempfile.gettempdir()) / "tuozhu_ui_v2_uploads"
    if FROZEN else ROOT / ".uploads"
)
USER_DATA_DIR = Path(
    os.environ.get("PRINTFARM_DATA_DIR")
    or Path(os.environ.get("LOCALAPPDATA", tempfile.gettempdir()))
    / "PrintFarmAssistant"
)
USER_DATA_DIR.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("PRINTFARM_DATA_DIR", str(USER_DATA_DIR))

from local_log import log_event, log_exception  # noqa: E402
import native_layout  # noqa: E402

for path in (LEGACY_DIR, CLI_DIR, ROOT.parent / "build_tools"):
    if str(path) not in sys.path:
        sys.path.insert(0, str(path))


def _resolve_process_cwd(requested: str | None) -> str:
    """Return an existing working directory for the frozen or source runtime."""
    candidate = Path(requested) if requested else LEGACY_DIR
    if candidate.is_dir():
        return str(candidate)
    fallback = (
        LEGACY_DIR if LEGACY_DIR.is_dir()
        else BUNDLE_DIR if BUNDLE_DIR.is_dir()
        else Path(tempfile.gettempdir())
    )
    log_event(
        "任务",
        "切片工作目录不可用，已回退",
        {"requested": str(candidate), "fallback": str(fallback)},
    )
    return str(fallback)


def _project_has_embedded_settings(model: str) -> bool:
    """Return whether a 3MF carries a Bambu project settings document."""
    if not str(model or "").lower().endswith(".3mf"):
        return False
    try:
        with zipfile.ZipFile(model) as archive:
            return "Metadata/project_settings.config" in archive.namelist()
    except (OSError, ValueError, zipfile.BadZipFile):
        return False


class _Value:
    def __init__(self, value=False):
        self.value = value

    def get(self):
        return self.value

    def set(self, value):
        self.value = value


def _load_legacy_module():
    if PUBLIC_EDITION:
        import headless_core
        return headless_core
    if FROZEN:
        import legacy_slice_entry
        return legacy_slice_entry
    spec = importlib.util.spec_from_file_location("ui_v2_legacy_slice", LEGACY_APP)
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载原版切片模块")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _protected_core_path():
    configured = os.environ.get("PRINTFARM_PROTECTED_CORE", "").strip()
    if configured:
        return Path(configured)
    if FROZEN:
        return Path(sys.executable).resolve().parent / PROTECTED_CORE_NAME
    return ROOT / PROTECTED_CORE_NAME


def _verify_protected_core(path=None):
    core = Path(path) if path else _protected_core_path()
    if not core.is_file():
        raise RuntimeError("缺少多色排盘受保护组件，请重新安装正式版本")
    expected_path = core.with_name(PROTECTED_CORE_HASH_NAME)
    if not expected_path.is_file():
        raise RuntimeError(
            "多色排盘受保护组件缺少校验清单，请重新安装正式版本"
        )
    try:
        expected = expected_path.read_text(
            encoding="ascii").strip().split()[0].lower()
    except (OSError, IndexError):
        raise RuntimeError(
            "多色排盘受保护组件校验清单无效，请重新安装正式版本"
        ) from None
    digest = hashlib.sha256(core.read_bytes()).hexdigest()
    if not re.fullmatch(r"[0-9a-f]{64}", expected) or digest != expected:
        raise RuntimeError(
            "多色排盘受保护组件校验失败，请重新安装正式版本")
    return core


def _protected_core_command(*args):
    core = _protected_core_path()
    if core.is_file():
        return [str(_verify_protected_core(core)), *args]
    if PUBLIC_EDITION or FROZEN:
        _verify_protected_core(core)
    source = ROOT / "protected_core.py"
    if source.is_file():
        return [sys.executable, str(source), *args]
    raise RuntimeError("缺少多色排盘受保护组件，请重新安装正式版本")


def _app_version():
    candidate = ROOT / "version.txt"
    try:
        value = candidate.read_text(encoding="utf-8-sig").strip()
    except OSError:
        value = ""
    return value or "2.1.0-dev.45"


def onboarding_state():
    current = _app_version()
    path = USER_DATA_DIR / ONBOARDING_NAME
    previous = ""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(payload, dict):
            previous = str(payload.get("last_seen_version") or "")
    except (OSError, ValueError):
        previous = ""
    if previous:
        status = "none" if previous == current else "updated"
    else:
        legacy_evidence = any(
            (USER_DATA_DIR / name).is_file()
            for name in ("config.json", "usage.json", "pet.json")
        )
        status = "updated" if legacy_evidence else "first_install"
    return {
        "status": status,
        "current_version": current,
        "last_seen_version": previous,
    }


def acknowledge_onboarding(version):
    current = _app_version()
    acknowledged = str(version or current).strip() or current
    if acknowledged != current:
        acknowledged = current
    path = USER_DATA_DIR / ONBOARDING_NAME
    payload = {
        "last_seen_version": acknowledged,
        "acknowledged_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
    }
    temp = path.with_suffix(".tmp")
    temp.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    temp.replace(path)
    log_event("指引", "用户确认快速使用指引", payload)
    return onboarding_state()


def _write_core_request(directory, name, payload):
    path = Path(directory) / name
    path.parent.mkdir(parents=True, exist_ok=True)
    request = {
        "protocol": PROTECTED_CORE_PROTOCOL,
        "core_version": PROTECTED_CORE_VERSION,
        **payload,
    }
    with path.open("w", encoding="utf-8", newline="\n") as handle:
        json.dump(request, handle, ensure_ascii=False, separators=(",", ":"))
    return str(path)


def _run_protected_core(command, progress=None):
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    process = subprocess.Popen(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
        bufsize=1,
        creationflags=0x08000000 if os.name == "nt" else 0,
        env=env,
    )
    result = None
    error = ""
    status = "正在执行受保护组件"
    assert process.stdout is not None
    for raw in process.stdout:
        line = raw.rstrip()
        if line.startswith("PLAN|status|"):
            status = line.split("|", 2)[2]
            if progress:
                progress(status, 0.0)
        elif line.startswith("PLAN|progress|"):
            try:
                fraction = float(line.split("|", 2)[2])
            except ValueError:
                fraction = 0.0
            if progress:
                progress(status, fraction)
        elif line.startswith("PLAN|validate_done|"):
            try:
                result = json.loads(line.split("|", 2)[2])
            except (TypeError, ValueError) as exc:
                raise RuntimeError("受保护组件返回了无效检修结果") from exc
        elif line.startswith("PLAN|error|"):
            error = line.split("|", 2)[2]
    code = process.wait()
    if code:
        raise RuntimeError(
            "多色排盘受保护组件执行失败"
            + (("：" + error) if error else "，退出码 %d" % code)
        )
    if result is None:
        raise RuntimeError("受保护组件没有返回多色检修结果")
    if (
        result.get("core_protocol") != PROTECTED_CORE_PROTOCOL
        or result.get("core_version") != PROTECTED_CORE_VERSION
    ):
        raise RuntimeError("多色排盘受保护组件版本不兼容，请重新安装")
    return result


class LegacyCore:
    """无界面的原版 SliceApp 门面，只调用纯解析/命令构造方法。"""

    @staticmethod
    def _clean_output_stem(source):
        stem = os.path.splitext(os.path.basename(source))[0]
        stem = re.sub(r"\s*[\(（]\d+[\)）]\s*$", "", stem).strip()
        return stem or "模型"

    def _single_output_path(self, source, output_dir):
        stem = self._clean_output_stem(source)
        if self.app.output_mode == "3mf":
            filename = stem + "_摆盘.3mf"
        else:
            filename = stem + "_切片.gcode.3mf"
        return os.path.join(output_dir, filename)

    def __init__(self):
        if FROZEN or os.environ.get("PRINTFARM_REQUIRE_PROTECTED_CORE") == "1":
            _verify_protected_core()
        self.module = _load_legacy_module()
        version = _app_version()
        self.module.VERSION = version
        self.module.APP_NAME = "打印农场助手 " + version
        self._migrate_legacy_state()
        self.SliceApp = self.module.SliceApp
        self.app = self.SliceApp.__new__(self.SliceApp)
        self.app.cfg = {}
        config_path = USER_DATA_DIR / "config.json"
        try:
            with open(config_path, encoding="utf-8") as handle:
                data = json.load(handle)
            if isinstance(data, dict):
                self.app.cfg.update(data)
        except (OSError, ValueError):
            pass
        self.app.cfg.setdefault("machine", "Bambu Lab P1S 0.4 nozzle")
        self.app.cfg.setdefault("process", "0.20mm Standard @BBL X1C")
        self.app.cfg.setdefault(
            "filament", "Bambu PLA Basic @BBL P1S 0.4 nozzle"
        )
        self.app.cfg.setdefault("bed", "Textured PEI Plate")
        self.app._ph = ""
        self.app.models = []
        self.app.overrides = {}
        self.app.out_dir = str(
            self.app.cfg.get("output_dir")
            or getattr(self.module, "DEFAULT_OUT_DIR", "")
            or USER_DATA_DIR / "output"
        )
        self.app.ui_mode = "workbench"
        self.app.output_mode = "gcode"
        self.app._filament_lock_cache = {}
        self.app._user_rules_cache = None
        self.app.var_pack = _Value(False)
        self.app.var_tight = _Value(False)
        self.app.var_min_support = _Value(False)
        self.app.var_tool_hide_z = _Value(False)
        self.app.var_tool_top_ironing = _Value(False)
        self.app._toolbox_vars = {
            "hide_z_seam": self.app.var_tool_hide_z,
            "top_ironing": self.app.var_tool_top_ironing,
        }
        profile_candidates = [
            Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
            / "Bambu Studio" / "resources" / "profiles" / "BBL",
            Path("D:/Bambu Studio/resources/profiles/BBL"),
            Path(os.environ.get("LOCALAPPDATA", ""))
            / "BambuStudio" / "system" / "profiles" / "BBL",
        ]
        profile_root = next(
            (path for path in profile_candidates if path.is_dir()), None
        )
        if profile_root is not None:
            self.app._profiles_root_cache = str(profile_root)
            try:
                self.app.machine_display = self.app._load_machines()
            except Exception:
                self.app.machine_display = self._default_machines()
        else:
            self.app.machine_display = self._default_machines()

    def _migrate_legacy_state(self):
        if not FROZEN:
            return
        current = Path(self.module.APP_DIR)
        legacy = current.parent / "拓竹助手"
        sources = [current, legacy]
        local_apps = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs"
        sources.extend(local_apps / name for name in (
            "拓竹助手1.0", "拓竹助手", "拓竹助手V2",
        ))
        if not USER_DATA_DIR.is_dir():
            USER_DATA_DIR.mkdir(parents=True, exist_ok=True)
        names = ["config.json", "pet.json"]
        for candidate in sources:
            try:
                names.extend(
                    item.name for item in candidate.glob("user_rules_*.json")
                )
            except OSError:
                pass
        for name in dict.fromkeys(names):
            target = USER_DATA_DIR / name
            if target.exists():
                continue
            for candidate in sources:
                source = candidate / name
                if source.is_file():
                    try:
                        shutil.copy2(source, target)
                    except OSError:
                        pass
                    break

    @staticmethod
    def _default_machines():
        return [
            "Bambu Lab A1", "Bambu Lab A1 mini", "Bambu Lab A2L",
            "Bambu Lab H2C", "Bambu Lab H2D", "Bambu Lab H2D Pro",
            "Bambu Lab H2S", "Bambu Lab P1P", "Bambu Lab P1S",
            "Bambu Lab P2S", "Bambu Lab X1", "Bambu Lab X1 Carbon",
            "Bambu Lab X1E", "Bambu Lab X2D",
        ]

    def _selected_hardware(self, settings):
        """把界面当前机型、耗材和打印板解析成真实预设。

        合并排盘曾经在应用这几项设置之前提前返回，导致界面选 P1S、
        清单里却仍写上一次保存的 H2S。机器尺寸和耗材都因此错位。
        """
        machine = str(self.app.cfg.get("machine") or "")
        printer = str(settings.get("printer") or "").strip()
        if printer:
            display = re.sub(
                r"\s+0\.\d+\s+nozzle$", "", printer, flags=re.I)
            display = display.replace("Bambu Lab ", "").strip()
            try:
                machine = self.app._resolve_machine(display)
            except Exception:
                machine = printer

        code = self.app._machine_code(machine) if machine else None
        process = self.app.cfg.get("process") or ""
        if code:
            process = "0.20mm Standard @BBL %s" % code

        filament = self.app.cfg.get("filament") or ""
        material = str(settings.get("material") or "").strip()
        if material and machine:
            try:
                matched = self.app._parse_material(material, machine)
            except Exception:
                matched = None
            if matched:
                filament = matched[0]
        elif code and machine:
            filament = self.app._machine_to_filament(machine, code)

        bed = str(
            settings.get("bedType")
            or self.app.cfg.get("bed")
            or "Textured PEI Plate"
        )
        self.app.cfg["machine"] = machine
        self.app.cfg["process"] = process
        self.app.cfg["filament"] = filament
        self.app.cfg["bed"] = bed
        return {
            "machine": machine,
            "process": process,
            "filament": filament,
            "bed": bed,
        }

    def parse(self, text: str, models: list[str] | None = None):
        self.app.models = list(models or [])
        overrides = self.app.parse_requirements(text)
        try:
            parts = self.app._current_params_parts(overrides)
        except Exception:
            parts = []
        result = {
            "overrides": overrides,
            "parts": parts,
        }
        log_event(
            "参数",
            "解析一句话参数",
            {"input": text, "models": models or [], "result": result},
        )
        return result

    def preview_layout(
        self,
        *,
        mode: str,
        models: list[dict[str, Any]],
        settings: dict[str, Any],
        batch_items: list[dict[str, Any]] | None = None,
        include_meshes: bool = True,
        fast_layout: bool = False,
    ):
        import layout_preview

        paths = []
        colors = {}
        for item in models:
            path = os.path.abspath(str(item.get("path") or ""))
            if not os.path.isfile(path):
                continue
            paths.append(path)
            color = str(item.get("color") or "").strip()
            if color:
                colors[path] = color
        hardware = self._selected_hardware(settings)
        return layout_preview.build_preview(
            mode=mode,
            models=paths,
            colors=colors,
            machine=hardware["machine"],
            settings=settings,
            batch_items=batch_items or [],
            include_meshes=include_meshes,
            fast_layout=fast_layout,
        )

    def preview_layout_candidates(
        self,
        *,
        mode: str,
        models: list[dict[str, Any]],
        settings: dict[str, Any],
        batch_items: list[dict[str, Any]] | None = None,
    ):
        import layout_preview

        paths = []
        colors = {}
        for item in models:
            path = os.path.abspath(str(item.get("path") or ""))
            if not os.path.isfile(path):
                continue
            paths.append(path)
            color = str(item.get("color") or "").strip()
            if color:
                colors[path] = color
        hardware = self._selected_hardware(settings)
        return layout_preview.build_layout_candidates(
            mode=mode,
            models=[
                {"path": path, "color": colors.get(path, "")}
                for path in paths
            ],
            machine=hardware["machine"],
            settings=settings,
            batch_items=batch_items or [],
        )

    def metadata(self):
        events = []
        usage_path = USER_DATA_DIR / "usage.json"
        try:
            with open(usage_path, encoding="utf-8") as handle:
                events = json.load(handle)
        except (OSError, ValueError):
            events = []
        event_counts = Counter(
            str(event.get("t") or "") for event in events
            if isinstance(event, dict)
        )
        rules = self.app._user_rules()
        return {
            "version": self.module.VERSION,
            "usage": {
                "total": len(events),
                "events": event_counts.most_common(12),
                "recent": events[-20:][::-1],
            },
            "learning": {
                "summary": self.app._learning_stats(),
                "phraseRules": rules.get("phrase_rules", []),
                "defaults": rules.get("defaults", {}),
                "samples": len(rules.get("samples", [])),
            },
        }

    def rule_action(self, action: str, norm: str = "", enabled=True):
        log_event(
            "习惯",
            "修改个人规则",
            {"action": action, "norm": norm, "enabled": enabled},
        )
        if action == "toggle":
            self.app._set_rule_enabled(norm, enabled)
        elif action == "remove":
            self.app._remove_rule(norm)
        elif action == "clear":
            self.app._user_rules_cache = {
                "samples": [], "phrase_rules": [], "defaults": {}
            }
            self.app._save_user_rules()
        elif action == "remove-default":
            self.app._remove_default(norm)
        else:
            raise ValueError("未知规则操作")
        return self.metadata()

    def plugins_metadata(self):
        import plugins as plugin_module
        found, problems = plugin_module.discover(
            str(DATA_DIR / "plugins")
        )
        result = {
            "plugins": [
                {
                    "id": item.id,
                    "name": item.name,
                    "version": item.version,
                    "description": item.desc,
                    "enabled": item.enabled and not item.error,
                    "error": item.error,
                }
                for item in found
            ],
            "problems": problems,
        }
        log_event("插件", "扫描插件", result)
        return result

    def run_plugin(self, text):
        import plugins as plugin_module
        registry = plugin_module.Registry(
            plugin_module.Host(log=lambda _message: None),
            str(DATA_DIR / "plugins"),
        )
        registry.load_all(ai_available=False)
        reply, plugin_name = registry.run(text)
        result = {
            "reply": reply or "",
            "plugin": plugin_name,
            **self.plugins_metadata(),
        }
        log_event(
            "插件",
            "运行插件",
            {"text": text, "plugin": plugin_name, "reply": reply},
        )
        return result

    def build_command(
        self,
        *,
        mode: str,
        models: list[str],
        settings: dict[str, Any],
        command_text: str,
        output_dir: str,
        batch_items: list[dict[str, Any]] | None = None,
    ):
        log_event(
            "切片",
            "构造切片任务",
            {
                "mode": mode,
                "models": models,
                "settings": settings,
                "command": command_text,
                "output": output_dir,
            },
        )
        if not models:
            raise ValueError("没有待切片的模型")
        missing = [path for path in models if not os.path.isfile(path)]
        if missing:
            raise ValueError("找不到模型文件：%s" % missing[0])
        if not output_dir:
            raise ValueError("没有设置输出目录")
        if PUBLIC_EDITION and mode not in PUBLIC_WORKSPACE_MODES:
            raise ValueError(
                "公开版仅提供切片工作台、多色排盘和批量切片")
        os.makedirs(output_dir, exist_ok=True)

        if (
            mode == "batch"
            and settings.get("batchOutputMode") == "combined"
        ):
            items = list(batch_items or [])
            if not items:
                items = [
                    {
                        "path": path,
                        "quantity": 1,
                        "parameterSource": "file",
                    }
                    for path in models
                ]
            if not items:
                raise ValueError("没有待合并的文件")
            if len(items) > 10:
                raise ValueError("合并排盘单次最多支持 10 个不同文件")
            normalized_items = []
            seen = set()
            for item in items:
                path = os.path.abspath(str(item.get("path") or ""))
                if not os.path.isfile(path):
                    raise ValueError("找不到文件：%s" % path)
                if path in seen:
                    raise ValueError(
                        "同一个文件不能重复出现在合并列表：%s"
                        % os.path.basename(path)
                    )
                seen.add(path)
                quantity = max(
                    1, min(999, int(item.get("quantity") or 1)))
                source = str(
                    item.get("parameterSource") or "file")
                if source not in ("file", "current"):
                    source = "file"
                normalized_items.append({
                    "path": path,
                    "quantity": quantity,
                    "parameterSource": source,
                })
            parent = tempfile.mkdtemp(prefix="tuozhu_v2_farm_merge_")
            manifest_path = os.path.join(parent, "manifest.json")
            hardware = self._selected_hardware(settings)
            current_overrides = self._settings_overrides(
                settings, file_based=False)
            manifest = {
                "version": self.module.VERSION,
                "machine": hardware["machine"],
                "process": hardware["process"],
                "filament": hardware["filament"],
                "bedType": hardware["bed"],
                "processOverride": self.app._overrides_str(
                    current_overrides),
                "outputDir": output_dir,
                "outputMode": "editable",
                "layoutOnly": True,
                "supportOverlap": False,
                "files": [
                    {**item, "parameterSource": "current"}
                    for item in normalized_items
                ],
            }
            with open(manifest_path, "w", encoding="utf-8") as handle:
                json.dump(manifest, handle, ensure_ascii=False, indent=2)
            command = [sys.executable, "--farm-merge-plan", manifest_path]
            if not getattr(self.module, "FROZEN", False):
                command = [
                    sys.executable, str(LEGACY_APP),
                    "--farm-merge-plan", manifest_path,
                ]
            return {
                "command": command,
                "cwd": str(LEGACY_DIR),
                "tempDir": parent,
                "outputDir": output_dir,
                "batchItems": normalized_items,
            }

        parsed = self.parse(command_text, models)
        base_overrides, per_file = self.app._parse_per_file(models, command_text)
        overrides = dict(base_overrides or parsed["overrides"])
        policy = settings.get("parameterPolicy")
        if not isinstance(policy, dict):
            policy = {"mode": "habit", "overrides": {}}
        policy_mode = str(policy.get("mode") or "habit")
        file_based = policy_mode in ("file", "custom")
        overrides.update(
            self._settings_overrides(settings, file_based=file_based)
        )

        self.app.models = list(models)
        self.app.overrides = overrides
        self.app.ui_mode = mode if mode in (
            "workbench", "multicolor", "figurine", "batch"
        ) else "workbench"
        self.app.output_mode = (
            "3mf" if settings.get("outputMode") == "3mf" else "gcode"
        )
        self.app.var_pack.set(bool(settings.get("autoArrange", True)))
        self.app.var_tight.set(bool(settings.get("tightPacking", False)))
        self.app.var_min_support.set(bool(settings.get("minSupport", False)))
        self.app.var_tool_hide_z.set(bool(settings.get("hideSeam", False)))
        self.app.var_tool_top_ironing.set(
            bool(settings.get("topIroning", False))
        )
        hardware = self._selected_hardware(settings)
        material = str(settings.get("material") or "").strip()
        if material and hardware["filament"]:
            matched = self.app._parse_material(
                material, hardware["machine"])
            if matched:
                overrides["filament"] = matched[0]
                overrides["_mat_family"] = matched[1]
                if matched[2]:
                    overrides["_mat_fuzzy"] = True

        if (
            file_based
            and len(models) == 1
            and _project_has_embedded_settings(models[0])
        ):
            overrides["_preserve_project"] = True
        elif file_based and len(models) == 1:
            fallback = self._settings_overrides(settings, file_based=False)
            fallback.update(overrides)
            overrides = fallback

        try:
            parts = self.app._current_params_parts(overrides)
        except Exception:
            parts = parsed["parts"]

        if per_file and not settings.get("autoArrange", True):
            commands = []
            outputs = []
            for index, source in enumerate(models):
                file_overrides = self._overrides_for_source(
                    source, overrides, settings, file_based
                )
                file_overrides.update(per_file.get(index) or {})
                output = self._single_output_path(source, output_dir)
                commands.append(self.app._build_cmd(
                    source,
                    output,
                    file_overrides,
                    layout_only=self.app.output_mode == "3mf",
                ))
                outputs.append(output)
            return {
                "commands": commands,
                "cwd": str(LEGACY_DIR),
                "outputs": outputs,
                "outputDir": output_dir,
                "overrides": overrides,
                "perFile": per_file,
                "parts": parts,
            }

        if mode == "multicolor":
            unsupported = [
                os.path.basename(path) for path in models
                if not path.lower().endswith(".3mf")
            ]
            if unsupported:
                raise ValueError(
                    "多色排盘需要 3MF 工程；STL/STEP 请使用切片工作台或批量切片："
                    + "、".join(unsupported[:4])
                )
            commands = []
            plan_dirs = []
            core_temp = tempfile.mkdtemp(prefix="tuozhu_v2_multicolor_")
            for index, source in enumerate(models, 1):
                command, plan_dir = self._build_multicolor_command(
                    source,
                    output_dir,
                    settings,
                    overrides,
                    request_dir=core_temp,
                    index=index,
                    total=len(models),
                )
                commands.append(command)
                plan_dirs.append(plan_dir)
            if len(commands) > 1:
                log_event(
                    "切片",
                    "多文件多色分别排盘",
                    {"count": len(commands), "models": models},
                )
                return {
                    "commands": commands,
                    "cwd": str(LEGACY_DIR),
                    "outputDir": output_dir,
                    "planDirs": plan_dirs,
                    "tempDir": core_temp,
                    "requiresCore": True,
                    "overrides": overrides,
                    "parts": parts,
                }
            return {
                "command": commands[0],
                "cwd": str(LEGACY_DIR),
                "outputDir": plan_dirs[0],
                "tempDir": core_temp,
                "requiresCore": True,
                "overrides": overrides,
                "parts": parts,
            }

        if file_based and len(models) > 1:
            commands = []
            outputs = []
            for source in models:
                file_overrides = self._overrides_for_source(
                    source, overrides, settings, file_based
                )
                output = self._single_output_path(source, output_dir)
                commands.append(self.app._build_cmd(
                    source,
                    output,
                    file_overrides,
                    layout_only=self.app.output_mode == "3mf",
                ))
                outputs.append(output)
            log_event(
                "切片",
                "逐文件保留参数",
                {
                    "count": len(commands),
                    "policy": policy_mode,
                    "models": models,
                },
            )
            return {
                "commands": commands,
                "cwd": str(LEGACY_DIR),
                "outputs": outputs,
                "outputDir": output_dir,
                "overrides": overrides,
                "parts": parts,
            }

        if (
            mode == "workbench"
            and settings.get("tightPacking")
            and self.app.output_mode == "gcode"
            and len(models) == 1
            and int(settings.get("clone") or 1) <= 1
            and not self.app._filament_edit_locked([models[0]])
        ):
            parent = tempfile.mkdtemp(prefix="tuozhu_v2_tight_")
            staging = os.path.join(
                parent, self._clean_output_stem(models[0])
            )
            os.makedirs(staging, exist_ok=True)
            shutil.copy2(
                models[0],
                os.path.join(staging, os.path.basename(models[0])),
            )
            command = self.app._build_batch_cmd(
                staging,
                output_dir,
                True,
                layout_only=False,
            )
            return {
                "command": command,
                "cwd": str(LEGACY_DIR),
                "tempDir": parent,
                "outputDir": output_dir,
                "overrides": overrides,
                "parts": parts,
            }

        if mode == "batch" or len(models) > 1:
            staging = tempfile.mkdtemp(prefix="tuozhu_v2_batch_")
            for index, source in enumerate(models, 1):
                name = os.path.basename(source)
                target = os.path.join(staging, name)
                if os.path.exists(target):
                    target = os.path.join(staging, f"{index}_{name}")
                shutil.copy2(source, target)
            command = self.app._build_batch_cmd(
                staging,
                output_dir,
                bool(
                    settings.get("autoArrange", True)
                    or settings.get("tightPacking", False)
                ),
                layout_only=self.app.output_mode == "3mf",
            )
            return {
                "command": command,
                "cwd": str(LEGACY_DIR),
                "tempDir": staging,
                "outputDir": output_dir,
                "overrides": overrides,
                "parts": parts,
            }

        source = models[0]
        output = self._single_output_path(source, output_dir)
        command = self.app._build_cmd(
            source,
            output,
            overrides,
            layout_only=self.app.output_mode == "3mf",
        )
        return {
            "command": command,
            "cwd": str(LEGACY_DIR),
            "output": output,
            "outputDir": output_dir,
            "overrides": overrides,
            "parts": parts,
        }

    def _overrides_for_source(self, source, shared, settings, file_based):
        """Keep embedded project values unless this source lacks them."""
        result = dict(shared)
        if not file_based:
            return result
        if _project_has_embedded_settings(source):
            result["_preserve_project"] = True
            return result
        # STL/STEP and 3MF without a project settings document have no
        # parameters to inherit, so fall back to the visible habit values.
        fallback = self._settings_overrides(settings, file_based=False)
        fallback.update(result)
        return fallback

    def _settings_overrides(self, settings, *, file_based=False):
        result = {}
        policy = settings.get("parameterPolicy")
        policy_mode = (
            str(policy.get("mode") or "habit")
            if isinstance(policy, dict) else "habit"
        )
        selected = policy.get("overrides", {}) if isinstance(policy, dict) else {}

        def use(field):
            if not file_based:
                return True
            if policy_mode == "habit":
                return True
            if policy_mode == "file":
                return False
            return bool(selected.get(field))

        layer = str(settings.get("layerHeight") or "").strip()
        infill = str(settings.get("infill") or "").strip()
        if layer and use("layerHeight"):
            result["layer_height"] = layer
        if infill and use("infill"):
            result["infill"] = infill
        if settings.get("pattern") and use("pattern"):
            result["pattern"] = settings["pattern"]
        support = {
            "off": "none",
            "tree_plate": "tree_plate",
            "tree_all": "tree_all",
            "normal_plate": "normal_plate",
            "normal_all": "normal_all",
        }.get(settings.get("supportMode"), "tree_plate")
        if use("support"):
            result["support"] = support
        if settings.get("orientation") is False:
            result["orient"] = False
        if settings.get("autoArrange") is False:
            result["arrange"] = False
        if settings.get("tightPacking"):
            result["tight"] = True
        if settings.get("minSupport"):
            result["min_support"] = True
        clone = int(settings.get("clone") or 1)
        if clone > 1:
            result["clone"] = clone
        smooth = str(settings.get("smoothCoefficient") or "").strip()
        if smooth:
            try:
                smooth_value = float(smooth)
            except ValueError:
                smooth_value = -1
            if 0 <= smooth_value <= 100:
                smooth_text = (
                    str(int(smooth_value))
                    if smooth_value.is_integer()
                    else ("%g" % smooth_value)
                )
                result.setdefault("_raw", []).append(
                    "smooth_coefficient=" + smooth_text
                )
        return result

    def _build_multicolor_command(
        self,
        source,
        output_dir,
        settings,
        overrides,
        *,
        request_dir,
        index=1,
        total=1,
    ):
        if not source.lower().endswith(".3mf"):
            raise ValueError("多色排盘需要 3MF 工程文件")
        stem = os.path.splitext(os.path.basename(source))[0]
        folder_prefix = f"{index:02d}_" if total > 1 else ""
        plan_dir = os.path.join(
            output_dir, folder_prefix + stem + "_支撑感知排盘"
        )
        os.makedirs(plan_dir, exist_ok=True)
        strategy = str(
            settings.get("multicolorStrategy") or "zero_flush")
        if strategy not in ("zero_flush", "fewer_plates", "time_budget"):
            strategy = "zero_flush"
        printable_requested = bool(
            self.app.output_mode == "gcode"
            and strategy == "zero_flush"
        )
        native_after_plan = bool(
            printable_requested
            and os.environ.get("PRINTFARM_ORCA_NATIVE", "") == "1"
        )
        request = {
            "source": os.path.abspath(source),
            "out_dir": plan_dir,
            "strategy": strategy,
            "max_colors": int(settings.get("maxColors") or 4),
            "defer_slice_check": True,
            "machine": str(self.app.cfg.get("machine") or ""),
            "process": str(self.app.cfg.get("process") or ""),
            "filament": str(self.app.cfg.get("filament") or ""),
            "emit_printable": (
                printable_requested and not native_after_plan
            ),
            "bind_machine": (
                printable_requested and not native_after_plan
            ),
        }
        if strategy == "time_budget":
            request["target_hours"] = max(
                1, int(float(settings.get("targetHours") or 4))
            )
        process_overrides = self.app._overrides_str(overrides)
        if process_overrides:
            request["process_overrides"] = process_overrides
        request_path = _write_core_request(
            request_dir,
            "plan_%03d.json" % index,
            request,
        )
        return _protected_core_command("plan", request_path), plan_dir

    def validate_multicolor_result(self, payload, progress=None):
        with tempfile.TemporaryDirectory(
                prefix="tuozhu_v2_validate_") as work:
            request_path = _write_core_request(
                work,
                "validate.json",
                {"payload": payload},
            )
            return _run_protected_core(
                _protected_core_command("validate", request_path),
                progress=progress,
            )

    def persist_settings(self, output_dir, settings, mode):
        layout_mode = str(settings.get("layoutMode") or "compact")
        valid_layout_modes = ("original", "fill", "compact", "support")
        if layout_mode not in valid_layout_modes:
            layout_mode = "compact"
        valid_workspace_modes = ("workbench", "batch", "multicolor", "figurine")
        self.app.out_dir = output_dir
        self.app.cfg["output_dir"] = output_dir
        self.app.cfg["ui_mode"] = mode
        self.app.cfg["output_mode"] = (
            "3mf" if settings.get("outputMode") == "3mf" else "gcode"
        )
        self.app.cfg["layout_mode"] = layout_mode
        layout_modes = self.app.cfg.get("layout_modes")
        if not isinstance(layout_modes, dict):
            legacy_mode = str(
                self.app.cfg.get("ui_mode") or "workbench")
            layout_modes = {
                (
                    legacy_mode
                    if legacy_mode in valid_workspace_modes
                    else "workbench"
                ): layout_mode,
            }
        else:
            layout_modes = dict(layout_modes)
        if mode in valid_workspace_modes:
            layout_modes[mode] = layout_mode
        self.app.cfg["layout_modes"] = layout_modes
        self.app.cfg["bed"] = settings.get("bedType", "Textured PEI Plate")
        self.app.cfg["multicolor_max_colors"] = int(settings.get("maxColors") or 4)
        self.app.cfg["multicolor_strategy"] = str(
            settings.get("multicolorStrategy") or "zero_flush")
        self.app.cfg["multicolor_hours"] = int(
            float(settings.get("targetHours") or 4))
        self.app.cfg["batch_output_mode"] = str(
            settings.get("batchOutputMode") or "separate")
        self.app.cfg["batch_support_overlap"] = bool(
            settings.get("supportOverlap"))
        self.app.cfg["toolbox"] = {
            "hide_z_seam": bool(settings.get("hideSeam", False)),
            "top_ironing": bool(settings.get("topIroning", False)),
            "smooth_coefficient": str(
                settings.get("smoothCoefficient") or ""
            ),
        }
        self.app._save_config()

    def persist_layout_mode(self, mode, layout_mode):
        valid_workspace_modes = ("workbench", "batch", "multicolor", "figurine")
        valid_layout_modes = ("original", "fill", "compact", "support")
        if mode not in valid_workspace_modes:
            raise ValueError("未知工作模式")
        if layout_mode not in valid_layout_modes:
            raise ValueError("未知摆盘方案")
        layout_modes = self.app.cfg.get("layout_modes")
        if not isinstance(layout_modes, dict):
            legacy_mode = str(self.app.cfg.get("ui_mode") or "workbench")
            legacy_layout = str(self.app.cfg.get("layout_mode") or "compact")
            if legacy_layout not in valid_layout_modes:
                legacy_layout = "compact"
            layout_modes = {
                (
                    legacy_mode
                    if legacy_mode in valid_workspace_modes
                    else "workbench"
                ): legacy_layout,
            }
        else:
            layout_modes = dict(layout_modes)
        layout_modes[mode] = layout_mode
        self.app.cfg["layout_modes"] = layout_modes
        self.app.cfg["layout_mode"] = layout_mode
        self.app._save_config()
        return layout_modes


@dataclass
class TaskState:
    id: str
    status: str = "running"
    progress: float = 0.0
    message: str = "正在启动切片"
    logs: list[str] = field(default_factory=list)
    output_dir: str = ""
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    process: subprocess.Popen | None = None
    temp_dir: str = ""
    command_index: int = 0
    command_total: int = 0
    slice_started_at: float | None = None
    fatal_traceback: bool = False
    result_payload: dict[str, Any] = field(default_factory=dict)
    results: list[dict[str, Any]] = field(default_factory=list)
    baseline_outputs: dict[str, int] | None = None
    native_preview_files: dict[int, str] = field(default_factory=dict)
    native_plate_stats: list[dict[str, Any]] = field(default_factory=list)
    slice_engine: str = ""


class TaskManager:
    def __init__(self):
        self.lock = threading.Lock()
        self.worker_lock = threading.Lock()
        self.orca_lock = threading.Lock()
        self.task: TaskState | None = None
        self.slice_worker_process: subprocess.Popen | None = None
        self.orca_runtime = None
        self.orca_open_model = ""

    def snapshot(self):
        with self.lock:
            task = self.task
            if task is None:
                return {"busy": False, "task": None}
            artifacts = self._artifacts(task)
            progress = task.progress
            if (
                task.status == "running"
                and task.command_total <= 1
                and task.slice_started_at is not None
            ):
                elapsed = max(0.0, time.time() - task.slice_started_at)
                estimated = 0.22 + 0.68 * (
                    1.0 - math.exp(-elapsed / 32.0)
                )
                progress = max(progress, min(0.9, estimated))
            return {
                "busy": task.status == "running",
                "task": {
                    "id": task.id,
                    "status": task.status,
                    "progress": progress,
                    "message": task.message,
                    "logs": task.logs[-160:],
                    "outputDir": task.output_dir,
                    "startedAt": task.started_at,
                    "finishedAt": task.finished_at,
                    "results": task.results,
                    "nativePlateStats": task.native_plate_stats,
                    "artifacts": artifacts,
                    "sliceEngine": task.slice_engine,
                },
            }

    @staticmethod
    def _output_key(path: Path) -> str:
        return os.path.normcase(str(path.resolve()))

    @classmethod
    def _snapshot_outputs(cls, output_dir: str) -> dict[str, int] | None:
        if not output_dir:
            return None
        root = Path(output_dir)
        if not root.is_dir():
            return {}
        snapshot = {}
        try:
            for path in root.rglob("*.3mf"):
                if path.is_file():
                    snapshot[cls._output_key(path)] = path.stat().st_mtime_ns
        except OSError:
            return None
        return snapshot

    @classmethod
    def _is_new_output(cls, task, path: Path) -> bool:
        try:
            modified = path.stat().st_mtime_ns
        except OSError:
            return False
        if task.baseline_outputs is not None:
            baseline = task.baseline_outputs.get(cls._output_key(path))
            return baseline is None or modified > baseline
        return path.stat().st_mtime >= task.started_at - 2.0

    @staticmethod
    def _artifact_paths(task, kind):
        if task.status != "done" or not task.output_dir:
            return []
        output_dir = Path(task.output_dir)
        if not output_dir.is_dir():
            return []
        candidates = []
        try:
            for path in output_dir.rglob("*.3mf"):
                if not path.is_file():
                    continue
                if not TaskManager._is_new_output(task, path):
                    continue
                candidates.append(path)
        except OSError:
            return []
        paths = [
            path for path in candidates
            if (
                path.name.lower().endswith(".gcode.3mf")
                if kind == "gcode"
                else not path.name.lower().endswith(".gcode.3mf")
            )
        ]
        return sorted(
            paths,
            key=lambda item: (item.stat().st_mtime, item.name),
            reverse=True,
        )

    @classmethod
    def _artifacts(cls, task):
        result = {}
        for kind in ("gcode", "editable"):
            paths = cls._artifact_paths(task, kind)
            if not paths:
                continue
            path = paths[0]
            result[kind] = {
                "name": path.name,
                "size": path.stat().st_size,
                "files": [
                    {
                        "name": item.name,
                        "size": item.stat().st_size,
                    }
                    for item in paths
                ],
            }
        return result

    def artifact_path(self, task_id, kind):
        with self.lock:
            task = self.task
            if (
                task is None
                or task.id != str(task_id or "")
                or task.status != "done"
                or not task.output_dir
            ):
                return None
        return next(iter(self._artifact_paths(task, kind)), None)

    def artifact_bundle(self, task_id, kind):
        with self.lock:
            task = self.task
            if (
                task is None
                or task.id != str(task_id or "")
                or task.status != "done"
                or not task.output_dir
            ):
                return None
        paths = self._artifact_paths(task, kind)
        if not paths:
            return None
        label = "可编辑工程" if kind == "editable" else "打印文件"
        bundle = Path(task.output_dir) / f"打印农场_全部{label}.zip"
        try:
            newest = max(path.stat().st_mtime_ns for path in paths)
            if not bundle.is_file() or bundle.stat().st_mtime_ns < newest:
                temporary = bundle.with_suffix(".zip.tmp")
                with zipfile.ZipFile(
                    temporary,
                    "w",
                    compression=zipfile.ZIP_DEFLATED,
                    compresslevel=3,
                ) as archive:
                    used = set()
                    for index, path in enumerate(paths, start=1):
                        name = path.name
                        if name in used:
                            name = f"{path.stem}_{index}{path.suffix}"
                        used.add(name)
                        archive.write(path, arcname=name)
                os.replace(temporary, bundle)
            return bundle
        except OSError:
            return None

    def gcode_bytes(self, task_id, plate: int = 1):
        artifact = self.artifact_path(task_id, "gcode")
        if artifact is None:
            return None
        try:
            with zipfile.ZipFile(artifact) as archive:
                names = [
                    name for name in archive.namelist()
                    if re.fullmatch(r"Metadata/plate_\d+\.gcode", name)
                ]
                if not names:
                    return None
                preferred = f"Metadata/plate_{max(1, int(plate))}.gcode"
                name = preferred if preferred in names else sorted(names)[0]
                return archive.read(name)
        except (OSError, ValueError, zipfile.BadZipFile):
            return None

    def toolpath_preview(self, task_id, plate: int = 1, layer: int = -1):
        artifact = self.artifact_path(task_id, "gcode")
        if artifact is None:
            return None
        import toolpath_preview

        return toolpath_preview.build_toolpath_preview(
            Path(artifact), plate, layer)

    def toolpath_buffer(self, task_id, plate: int = 1):
        artifact = self.artifact_path(task_id, "gcode")
        if artifact is None:
            return None
        import toolpath_preview

        return toolpath_preview.build_toolpath_buffer(
            Path(artifact), plate)

    def start(self, spec):
        if spec.get("requiresCore"):
            _protected_core_command("version")
        with self.lock:
            if self.task and self.task.status == "running":
                raise RuntimeError("已有切片任务正在运行")
            task = TaskState(
                id=uuid.uuid4().hex,
                output_dir=spec.get("outputDir", ""),
                temp_dir=spec.get("tempDir", ""),
                baseline_outputs=self._snapshot_outputs(
                    spec.get("outputDir", "")),
            )
            self.task = task
        log_event(
            "任务",
            "启动任务",
            {
                "taskId": task.id,
                "outputDir": task.output_dir,
                "command": spec.get("commands") or spec.get("command"),
            },
        )
        threading.Thread(target=self._run, args=(task, spec), daemon=True).start()
        return task.id

    @staticmethod
    def _slice_worker_arguments(command):
        if not command:
            return None
        if "--slice-job" in command:
            index = command.index("--slice-job")
            return [str(value) for value in command[index + 1:]]
        for index, value in enumerate(command):
            if os.path.basename(str(value)).lower() == "slice_bambu.py":
                return [str(item) for item in command[index + 1:]]
        return None

    @staticmethod
    def _slice_worker_command():
        if FROZEN:
            return [sys.executable, "--slice-worker-server"]
        return [sys.executable, str(ROOT / "slice_worker.py")]

    def _ensure_slice_worker(self, env, cwd):
        with self.worker_lock:
            process = self.slice_worker_process
            if process is not None and process.poll() is None:
                return process
            self._stop_slice_worker()
            flags = 0x08000000 if os.name == "nt" else 0
            process = subprocess.Popen(
                self._slice_worker_command(),
                cwd=cwd,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=flags,
                env=env,
            )
            self.slice_worker_process = process
            log_event(
                "切片",
                "启动常驻切片工作进程",
                {"pid": process.pid, "command": self._slice_worker_command()},
            )
            return process

    def warm_slice_worker(self):
        def warm():
            env = os.environ.copy()
            env["PYTHONIOENCODING"] = "utf-8"
            try:
                self._ensure_slice_worker(env, str(LEGACY_DIR))
            except Exception:
                log_exception("切片", "预热常驻切片工作进程失败")

        threading.Thread(target=warm, daemon=True).start()

    def _get_orca_runtime(self):
        with self.orca_lock:
            if self.orca_runtime is not None:
                return self.orca_runtime
            import orca_mcp

            executable = (
                orca_mcp.find_executable(APP_DIR)
                or orca_mcp.find_executable(ROOT.parent)
            )
            if executable is None:
                raise RuntimeError("找不到 Orca 原生切片运行时")
            data_dir = Path(
                os.environ.get("PRINTFARM_ORCA_DATA_DIR")
                or USER_DATA_DIR / "orca-engine"
            )
            port = int(os.environ.get("PRINTFARM_ORCA_PORT") or "13620")
            runtime = orca_mcp.OrcaRuntime(
                executable,
                data_dir,
                port=port,
            )
            runtime.ensure_started()
            self.orca_runtime = runtime
            log_event(
                "切片",
                "Orca 原生切片引擎已就绪",
                {
                    "exe": str(executable),
                    "dataDir": str(data_dir),
                    "port": port,
                },
            )
            return runtime

    @staticmethod
    def _call_orca_with_retry(
        runtime,
        name: str,
        arguments: dict[str, Any] | None = None,
        *,
        timeout: int = 300,
        attempts: int = 12,
    ):
        """Retry Orca's transient UI-thread busy replies safely."""
        for attempt in range(max(1, attempts)):
            try:
                return runtime.call_tool(
                    name,
                    arguments or {},
                    timeout=timeout,
                )
            except RuntimeError as exc:
                message = str(exc).lower()
                transient = (
                    "ui thread is busy" in message
                    or "did not run the call" in message
                    or "is still running" in message
                )
                if not transient or attempt + 1 >= attempts:
                    raise
                time.sleep(min(6.0, 2.0 + attempt))

    def warm_orca_engine(self):
        def warm():
            try:
                self._get_orca_runtime()
            except Exception:
                log_exception("切片", "预热 Orca 原生切片引擎失败")

        threading.Thread(target=warm, daemon=True).start()

    @staticmethod
    def _prepare_orca_clone_model(
        model: Path,
        count: int,
        machine: str,
    ) -> Path:
        import layout_preview
        import slice_bambu
        import unpack_3mf

        plate = slice_bambu.machine_plate_size(
            machine,
            CORE.app._profiles_root(),
        ) or (256.0, 256.0)
        stat = model.stat()
        key = hashlib.sha256(
            (
                "%s\0%s\0%s\0%s\0%s"
                % (
                    model.resolve(),
                    stat.st_mtime_ns,
                    count,
                    plate[0],
                    plate[1],
                )
            ).encode("utf-8")
        ).hexdigest()
        cache_dir = USER_DATA_DIR / "cache" / "orca-clones-v4"
        target = cache_dir / (key + ".3mf")
        if target.is_file():
            return target
        rows = unpack_3mf.inspect_build_items(
            str(model),
            bounds_only=True,
        )
        if len(rows) != 1:
            raise RuntimeError("Orca 原生克隆当前只支持单对象 3MF")
        plan = layout_preview.fill_plan(
            model=str(model),
            count=count,
            machine=machine,
            plate=plate,
        )
        placements = [
            (
                float(item[0]),
                float(item[1]),
                int(item[2]),
            )
            for item in plan.get("placements") or []
        ]
        if len(placements) < count:
            raise RuntimeError(
                "受保护组件返回的摆满实例不足：需要 %d 件，实际 %d 件"
                % (count, len(placements))
            )
        world_vertices = plan.get("world_vertices")
        if not world_vertices:
            raise RuntimeError("受保护组件没有返回摆满实例的网格数据")
        cache_dir.mkdir(parents=True, exist_ok=True)
        temp = target.with_suffix(".tmp.3mf")
        unpack_3mf.clone_build_item_instances(
            str(model),
            str(temp),
            placements,
            world_vertices=world_vertices,
        )
        os.replace(temp, target)
        return target

    @staticmethod
    def _orca_instance_inventory(runtime) -> list[tuple[int, int, float, float]]:
        state = runtime.call_tool("object_list", timeout=120)
        entries: dict[int, dict[str, Any]] = {}
        for plate in state.get("plates") or []:
            for item in plate.get("objects") or []:
                if isinstance(item, dict) and int(item.get("index", -1)) >= 0:
                    entries[int(item["index"])] = item
        instances = []
        for object_index in sorted(entries):
            item = entries[object_index]
            size = item.get("size") or [20.0, 20.0, 10.0]
            instance_ids = item.get("instance_ids") or []
            count = len(instance_ids)
            if count <= 0:
                count = max(1, int(item.get("instances") or 1))
            for instance_index in range(count):
                instances.append((
                    object_index,
                    instance_index,
                    max(0.01, float(size[0])),
                    max(0.01, float(size[1])),
                ))
        return instances

    def _distribute_orca_instances(
        self,
        runtime,
        task,
        *,
        off_plate,
        spacing: float,
        multi_material: bool = False,
    ):
        """Place every instance across as many Orca plates as BLF needs."""
        import pack

        plate_state = runtime.call_tool("plate_list", {"limit": 500})
        plate_rows = plate_state.get("items") or []
        if not plate_rows:
            raise RuntimeError("Orca 没有可用盘面")
        size = plate_rows[0].get("size") or [256.0, 256.0]
        bed_width = max(20.0, float(size[0]))
        bed_depth = max(20.0, float(size[1]))
        margin = 12.0
        inventory = self._orca_instance_inventory(runtime)
        if not inventory:
            raise RuntimeError("Orca 没有可分配的实例")
        packed = pack.pack_rects_blf(
            [(width, depth) for _object, _instance, width, depth in inventory],
            plate=(
                max(20.0, bed_width - margin * 2.0),
                max(20.0, bed_depth - margin * 2.0),
            ),
            gap=max(0.1, float(spacing or 3.0)),
            rotate=True,
            center=True,
        )
        if not packed or any(result.get("oversize") for result in packed):
            raise RuntimeError("模型超过打印板，无法自动分配多盘")

        current_count = len(plate_rows)
        while current_count < len(packed):
            runtime.call_tool("plate_add", {}, timeout=120)
            current_count += 1

        for plate_index, result in enumerate(packed):
            for item_index, x, y, rotation in result.get("items") or []:
                object_index, instance_index, _width, _depth = inventory[
                    int(item_index)]
                runtime.call_tool(
                    "object_transform",
                    {
                        "object": object_index,
                        "instance": instance_index,
                        "plate": plate_index,
                        "position": [
                            round(float(x) + margin, 4),
                            round(float(y) + margin, 4),
                            0,
                        ],
                        "rotate": [
                            0,
                            0,
                            90 if rotation else 0,
                        ],
                        "mode": "absolute",
                        "drop_to_bed": True,
                    },
                    timeout=180,
                )
        with self.lock:
            task.logs.append(
                "ORCA|跨盘分配：%d 个实例 → %d 盘"
                % (len(inventory), len(packed))
            )
        return native_layout.arrange_all(
            runtime,
            spacing=float(spacing or 3.0),
            multi_material=bool(multi_material),
            timeout_s=900,
        )

    @staticmethod
    def _set_orca_stage(task, message: str, stage_progress: float):
        """Keep batch progress monotonic while exposing the current file."""
        if task.command_total > 1 and task.command_index > 0:
            completed = max(0, task.command_index - 1)
            overall = (completed + max(0.0, min(1.0, stage_progress))) / (
                task.command_total
            )
            task.progress = max(task.progress, overall)
            task.message = (
                f"正在处理 {task.command_index}/{task.command_total} · {message}"
            )
            return
        task.progress = max(task.progress, stage_progress)
        task.message = message

    def _run_orca_task(self, task, request):
        if bool(request.get("directExactExport")):
            models = [
                Path(str(path)).resolve()
                for path in request.get("models") or []
                if str(path).strip()
            ]
            if len(models) != 1 or not models[0].is_file():
                raise RuntimeError("真实轮廓工程缺少可导出的 3MF")
            output = Path(str(request["output"])).resolve()
            output.parent.mkdir(parents=True, exist_ok=True)
            temporary = output.with_suffix(output.suffix + ".tmp")
            shutil.copy2(models[0], temporary)
            os.replace(temporary, output)
            with self.lock:
                task.slice_engine = "silhouette"
                task.logs.append(
                    "轮廓摆盘：直接导出真实交错实例，跳过 Orca 二次排盘"
                )
                task.logs.append("轮廓工程：" + output.name)
            return 0
        runtime = self._get_orca_runtime()
        model_glob = str(request.get("modelGlob") or "").strip()
        if model_glob:
            pattern = Path(model_glob)
            matches = sorted(
                pattern.parent.glob(pattern.name),
                key=lambda path: path.stat().st_mtime,
            )
            if not matches:
                raise RuntimeError("Orca 排盘没有生成可切片工程")
            models = [matches[-1].resolve()]
        else:
            models = [
                Path(str(path)).resolve()
                for path in request.get("models") or []
                if str(path).strip()
            ]
        if not models:
            raise RuntimeError("Orca 原生切片没有模型")
        output = Path(str(request["output"])).resolve()
        values = dict(request.get("values") or {})
        output_format = str(request.get("outputFormat") or "gcode")
        clone_count = max(1, int(request.get("clone") or 1))
        quantities = [
            max(1, int(value))
            for value in request.get("quantities") or []
        ]
        machine = str(request.get("machine") or "")
        material = str(request.get("material") or "PLA")
        layer_height = str(request.get("layerHeight") or "")
        preserve_project = bool(request.get("preserveProject"))
        expected_plate_count = 0
        if preserve_project and len(models) == 1 and (
            models[0].suffix.lower() == ".3mf"
        ):
            try:
                import unpack_3mf

                expected_plate_count = int(unpack_3mf.count_plates(
                    str(models[0])))
            except Exception:
                expected_plate_count = 0
        profile = runtime.configure_printer(
            machine,
            material,
            layer_height,
        )
        with self.lock:
            task.logs.append(
                "ORCA|打印机："
                + str(profile.get("printer") or machine)
                + (
                    "；耗材：" + str(profile.get("filament"))
                    if profile.get("filament") else ""
                )
            )
        model_key = "|".join(
            os.path.normcase(str(model))
            + "@"
            + str(model.stat().st_mtime_ns)
            for model in models
        )
        model_key += "|project" if preserve_project else "|import"
        same_project = self.orca_open_model == model_key
        if not same_project:
            with self.lock:
                self._set_orca_stage(
                    task,
                    "Orca 原生引擎正在打开工程",
                    0.12,
                )
                task.logs.append(
                    "ORCA|打开工程：" + "、".join(
                        model.name for model in models[:4])
                )
            if preserve_project and len(models) == 1 and (
                models[0].suffix.lower() == ".3mf"
            ):
                self._call_orca_with_retry(
                    runtime,
                    "project_open",
                    {
                        "path": str(models[0]),
                        "silent": True,
                        "discard_changes": True,
                    },
                    timeout=300,
                )
            else:
                self._call_orca_with_retry(
                    runtime,
                    "project_new",
                    {
                        "discard_changes": True,
                        "preset_changes": "keep",
                    },
                    timeout=300,
                )
                self._call_orca_with_retry(
                    runtime,
                    "project_import",
                    {
                        "paths": [str(model) for model in models],
                        "silent": True,
                    },
                    timeout=300,
                )
            self.orca_open_model = model_key
        else:
            with self.lock:
                task.logs.append(
                    "ORCA|复用已打开工程：" + "、".join(
                        model.name for model in models[:4])
                )

        project_plate_rows = native_layout.validate_plate_count(
            runtime,
            expected_plate_count,
            source=models[0].name,
        )
        project_plate_count = max(1, len(project_plate_rows))
        if project_plate_count > 1:
            with self.lock:
                task.logs.append(
                    "ORCA|保留多盘工程：%d 盘" % project_plate_count
                )

        bed_type = str(request.get("bedType") or "").strip()
        if bed_type:
            try:
                runtime.call_tool(
                    "project_set_settings",
                    {"curr_bed_type": bed_type},
                    timeout=60,
                )
            except Exception:
                log_exception("切片", "Orca 板面类型设置失败")
        if values:
            with self.lock:
                self._set_orca_stage(
                    task,
                    "Orca 正在应用切片参数",
                    0.2,
                )
            runtime.call_tool(
                "settings_set",
                {
                    "type": "process",
                    "values": values,
                },
                timeout=300,
            )

        object_state = runtime.call_tool("object_list", timeout=120)
        objects_by_index = {}
        for plate in object_state.get("plates") or []:
            for item in plate.get("objects") or []:
                if not isinstance(item, dict):
                    continue
                index = int(item.get("index", -1))
                if index >= 0:
                    objects_by_index[index] = item
        object_indices = sorted(objects_by_index)
        if not object_indices:
            raise RuntimeError("Orca 导入后没有可摆放对象")

        wanted_counts = quantities
        if wanted_counts and len(wanted_counts) == len(models):
            if len(object_indices) != len(models):
                # A multi-part 3MF is one import but several Orca objects.
                # Its original object grouping is more important than applying
                # a quantity from the batch table to individual parts.
                wanted_counts = []
        if wanted_counts:
            for index, count in zip(object_indices, wanted_counts):
                runtime.call_tool(
                    "object_set_instances",
                    {
                        "object": index,
                        "count": count,
                        "silent": True,
                    },
                    timeout=120,
                )
        elif clone_count > 1:
            for index in object_indices:
                runtime.call_tool(
                    "object_set_instances",
                    {
                        "object": index,
                        "count": clone_count,
                        "silent": True,
                    },
                    timeout=180,
                )

        if bool(request.get("orientation", True)):
            try:
                runtime.call_tool("object_auto_orient", {}, timeout=600)
            except Exception:
                log_exception("切片", "Orca 自动定向失败，继续使用当前方向")
        arranged = None
        if bool(request.get("autoArrange", True)):
            multi_material = bool(request.get("multiMaterial"))
            arranged = native_layout.arrange_all(
                runtime,
                spacing=float(request.get("spacing") or 3),
                multi_material=multi_material,
                timeout_s=600,
            )
            off_plate = arranged.get("off_plate") if isinstance(
                arranged, dict) else None
            if off_plate:
                arranged = self._distribute_orca_instances(
                    runtime,
                    task,
                    off_plate=off_plate,
                    spacing=float(request.get("spacing") or 3),
                    multi_material=multi_material,
                )
                off_plate = (
                    arranged.get("off_plate")
                    if isinstance(arranged, dict) else None
                )
            if off_plate:
                raise RuntimeError(
                    "Orca 多盘自动分配后仍有 %d 个实例无法放入盘面"
                    % len(off_plate)
                )
        plate_count = int(
            arranged.get("plates")
            if isinstance(arranged, dict)
            else project_plate_count
        )
        if plate_count <= 1:
            centered = runtime.call_tool(
                "object_center",
                {"objects": object_indices},
            )
            with self.lock:
                task.logs.append(
                    "ORCA|摆盘已居中："
                    + json.dumps(centered, ensure_ascii=False)[:200]
                )
        else:
            with self.lock:
                task.logs.append(
                    "ORCA|多盘摆盘完成：%d 盘" % plate_count
                )

        if output_format == "3mf":
            with self.lock:
                self._set_orca_stage(
                    task,
                    "Orca 正在导出可编辑 3MF",
                    0.75,
                )
            output.parent.mkdir(parents=True, exist_ok=True)
            exported = runtime.call_tool(
                "project_export",
                {
                    "format": "3mf",
                    "path": str(output),
                    "overwrite": True,
                    "silent": True,
                },
                timeout=600,
            )
            if not output.is_file():
                raise RuntimeError(
                    "Orca 没有生成可编辑 3MF："
                    + json.dumps(exported, ensure_ascii=False)[:200]
                )
            with self.lock:
                task.logs.append("ORCA|可编辑工程：" + output.name)
            return 0

        with self.lock:
            self._set_orca_stage(
                task,
                "Orca 正在切片",
                0.3,
            )
            task.slice_started_at = time.time()
            task.logs.append("ORCA|开始切片")
        sliced = native_layout.slice_all(runtime)
        plates = sliced.get("plates") if isinstance(sliced, dict) else []
        stats_rows = native_layout.plate_rows(runtime)
        with self.lock:
            task.native_plate_stats = native_layout.collect_plate_stats(
                runtime, stats_rows)
        with self.lock:
            self._set_orca_stage(
                task,
                "Orca 正在导出打印文件",
                0.92,
            )
            task.logs.append("ORCA|切片完成，正在导出")
        output.parent.mkdir(parents=True, exist_ok=True)
        exported = native_layout.export_sliced_all(runtime, str(output))
        if not output.is_file():
            raise RuntimeError(
                "Orca 没有生成打印文件："
                + json.dumps(exported, ensure_ascii=False)[:200]
            )
        with self.lock:
            task.logs.append("ORCA|输出：" + output.name)

        # Save Orca's own Preview geometry for every sliced plate.  The UI's
        # compact GPU renderer still gets its layer data from Orca's G-code,
        # while this artifact gives the exact native preview mesh for parity
        # checks and future direct rendering without a second slicer.
        plate_indices = [
            int(item.get("index", 0))
            for item in plates
            if isinstance(item, dict)
        ] or list(range(max(1, len(plates))))
        cache_root = (
            USER_DATA_DIR / "cache" / "orca-native-preview" / task.id
        )
        try:
            if len(set(plate_indices)) > 1:
                # Exporting every OBJ prism is much larger and slower than the
                # compact G-code buffer used by the interactive viewer.  Keep
                # multi-plate previews on Orca's sliced G-code and only write
                # the exact native mesh for a single plate.
                with self.lock:
                    task.logs.append(
                        "ORCA|多盘预览使用 Orca 原生切片刀路"
                    )
                return 0
            cache_root.mkdir(parents=True, exist_ok=True)
            for plate_index in sorted(set(plate_indices)):
                runtime.call_tool(
                    "plate_select",
                    {"plate": plate_index},
                    timeout=60,
                )
                native_path = cache_root / (
                    "plate_%d.obj" % (plate_index + 1)
                )
                runtime.call_tool(
                    "project_export",
                    {
                        "format": "toolpaths_obj",
                        "path": str(native_path),
                        "overwrite": True,
                        "silent": True,
                    },
                    timeout=900,
                )
                if native_path.is_file():
                    with self.lock:
                        task.native_preview_files[plate_index + 1] = str(
                            native_path)
            with self.lock:
                task.logs.append(
                    "ORCA|原生预览已生成：%d 盘"
                    % len(task.native_preview_files)
                )
        except Exception:
            log_exception("预览", "Orca 原生预览导出失败")
        return 0

    def _run_slice_worker(self, task, command, env, cwd):
        arguments = self._slice_worker_arguments(command)
        if arguments is None:
            raise RuntimeError("无法解析常驻切片任务")
        for attempt in range(2):
            worker = self._ensure_slice_worker(env, cwd)
            if worker.stdin is None or worker.stdout is None:
                raise RuntimeError("常驻切片工作进程管道不可用")
            with self.lock:
                task.process = worker
            worker.stdin.write(json.dumps(
                {"type": "slice", "argv": arguments},
                ensure_ascii=False,
            ) + "\n")
            worker.stdin.flush()
            while True:
                raw = worker.stdout.readline()
                if raw == "":
                    code = worker.poll()
                    if code is None:
                        try:
                            code = worker.wait(timeout=2)
                        except subprocess.TimeoutExpired:
                            code = 1
                    with self.lock:
                        if task.status == "cancelled":
                            return 1
                    if attempt == 0:
                        break
                    return int(code or 1)
                try:
                    message = json.loads(raw)
                except ValueError:
                    line = raw.rstrip()
                    if line:
                        self._handle_line(task, line)
                    continue
                if message.get("type") == "line":
                    line = str(message.get("line") or "").rstrip()
                    if line:
                        self._handle_line(task, line)
                    continue
                if message.get("type") == "done":
                    with self.lock:
                        task.process = None
                    code = int(message.get("code") or 0)
                    log_event(
                        "切片",
                        "常驻切片任务结束",
                        {"pid": worker.pid, "exitCode": code},
                    )
                    return code
        return 1

    def _stop_slice_worker(self):
        process = self.slice_worker_process
        self.slice_worker_process = None
        if process is None or process.poll() is not None:
            return
        try:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                    capture_output=True,
                    creationflags=0x08000000,
                    check=False,
                )
            else:
                process.terminate()
        except OSError:
            pass

    def shutdown(self):
        self._stop_slice_worker()
        if self.orca_runtime is not None:
            self.orca_runtime.close()
            self.orca_runtime = None

    def _run(self, task, spec):
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        flags = 0x08000000 if os.name == "nt" else 0
        try:
            commands = spec.get("commands") or [spec["command"]]
            with self.lock:
                task.command_total = len(commands)
            code = 0
            for command_index, command in enumerate(commands, 1):
                with self.lock:
                    task.command_index = command_index
                    task.result_payload = {}
                if len(commands) > 1:
                    with self.lock:
                        task.message = (
                            f"正在切片 {command_index}/{len(commands)}"
                        )
                process_cwd = _resolve_process_cwd(spec.get("cwd"))
                native_requests = list(spec.get("orcaRequests") or [])
                orca_request = (
                    native_requests[command_index - 1]
                    if command_index <= len(native_requests)
                    else spec.get("orcaRequest")
                )
                used_orca = False
                if isinstance(orca_request, dict):
                    try:
                        code = self._run_orca_task(task, orca_request)
                        used_orca = True
                        with self.lock:
                            task.slice_engine = "orca"
                    except Exception as exc:
                        if bool(orca_request.get("strictNative")):
                            with self.lock:
                                task.logs.append(
                                    "Orca 原生多盘切片未通过："
                                    + str(exc)[:500]
                                )
                            raise
                        log_exception("切片", "Orca 原生切片失败，回退 Bambu CLI")
                        with self.lock:
                            task.slice_engine = "bambu"
                            task.logs.append(
                                "Orca 原生切片不可用，已回退 Bambu CLI："
                                + str(exc)[:180]
                            )
                            task.progress = 0.0
                            task.slice_started_at = None
                worker_args = self._slice_worker_arguments(command)
                if used_orca:
                    pass
                elif worker_args is not None:
                    code = self._run_slice_worker(
                        task, command, env, process_cwd)
                else:
                    process = subprocess.Popen(
                        command,
                        cwd=process_cwd,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        bufsize=1,
                        creationflags=flags,
                        env=env,
                    )
                    with self.lock:
                        task.process = process
                    assert process.stdout is not None
                    for raw in process.stdout:
                        line = raw.rstrip()
                        if not line:
                            continue
                        self._handle_line(task, line)
                    code = process.wait()
                    with self.lock:
                        task.process = None
                    log_event(
                        "进程",
                        "切片子进程结束",
                        {"pid": process.pid, "exitCode": code},
                    )
                if code:
                    break
                if task.result_payload:
                    payload = task.result_payload
                    if spec.get("requiresCore") and (
                        payload.get("core_protocol")
                        != PROTECTED_CORE_PROTOCOL
                        or payload.get("core_version")
                        != PROTECTED_CORE_VERSION
                    ):
                        raise RuntimeError(
                            "多色排盘受保护组件版本不兼容，请重新安装"
                        )
                    if payload.get("validation_required"):
                        if len(commands) > 1:
                            with self.lock:
                                task.message = (
                                    f"正在检修 {command_index}/{len(commands)}"
                                )
                        payload = CORE.validate_multicolor_result(
                            payload,
                            progress=self._set_progress_message(
                                task, command_index),
                        )
                    with self.lock:
                        task.results.append(payload)
                        task.result_payload = {}
                after_requests = list(spec.get("orcaAfter") or [])
                if command_index <= len(after_requests):
                    after_request = after_requests[command_index - 1]
                    if isinstance(after_request, dict):
                        try:
                            code = self._run_orca_task(
                                task, after_request)
                            with self.lock:
                                task.slice_engine = "orca"
                        except Exception as exc:
                            log_exception(
                                "切片",
                                "Orca 原生排盘后切片失败",
                            )
                            with self.lock:
                                task.logs.append(
                                    "Orca 原生排盘后切片失败："
                                    + str(exc)[:180]
                                )
                            code = 1
                        if code:
                            break
                if len(commands) > 1:
                    with self.lock:
                        task.progress = command_index / len(commands)
            if code == 0:
                with self.lock:
                    task.message = "正在生成可编辑工程"
                    task.progress = max(task.progress, 0.97)
                self._write_editable_result(task)
            with self.lock:
                task.finished_at = time.time()
                if task.status == "cancelled":
                    task.message = "已取消"
                elif code == 0:
                    task.status = "done"
                    task.progress = 1.0
                    task.message = (
                        "多色排盘与切片检修完成"
                        if task.results else "切片完成")
                else:
                    task.status = "error"
                    task.message = f"切片失败，退出码 {code}"
            log_event(
                "任务",
                "任务状态变化",
                {
                    "taskId": task.id,
                    "status": task.status,
                    "progress": task.progress,
                    "message": task.message,
                },
            )
        except Exception as exc:
            with self.lock:
                task.status = "error"
                task.message = str(exc)
                task.finished_at = time.time()
                task.logs.append(task.message)
            log_exception("任务", "切片任务异常：%s" % exc)
        finally:
            self._cleanup_task_artifacts(task)
            if task.temp_dir:
                shutil.rmtree(task.temp_dir, ignore_errors=True)

    @staticmethod
    def _editable_cache_path(source: Path) -> Path:
        digest = hashlib.sha256()
        with source.open("rb") as handle:
            while True:
                chunk = handle.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        root = USER_DATA_DIR / "cache" / "editable-results-v1"
        root.mkdir(parents=True, exist_ok=True)
        return root / (digest.hexdigest() + ".3mf")

    @staticmethod
    def _write_editable_result(task):
        """Derive an editable 3MF from a completed slice without reslicing."""
        if not task.output_dir:
            return ""
        output_dir = Path(task.output_dir)
        try:
            candidates = [
                path
                for path in output_dir.rglob("*.gcode.3mf")
                if path.is_file()
                and path.stat().st_mtime >= task.started_at - 2.0
            ]
        except OSError:
            return ""
        if not candidates:
            return ""
        source = max(candidates, key=lambda item: item.stat().st_mtime)
        target = source.with_name(
            source.name[:-len(".gcode.3mf")] + "_通用.3mf"
        )
        temp = target.with_suffix(target.suffix + ".tmp")
        try:
            cache_target = TaskManager._editable_cache_path(source)
            if cache_target.is_file():
                shutil.copy2(cache_target, temp)
                temp.replace(target)
                log_event(
                    "输出",
                    "命中可编辑 3MF 缓存",
                    {"source": str(source), "target": str(target)},
                )
                return str(target)
            with zipfile.ZipFile(source) as source_zip, zipfile.ZipFile(
                temp,
                "w",
                compression=zipfile.ZIP_DEFLATED,
                compresslevel=1,
            ) as target_zip:
                for info in source_zip.infolist():
                    name = info.filename
                    if (
                        (
                            name.startswith("Metadata/plate_")
                            and name.endswith((".gcode", ".gcode.md5"))
                        )
                        or name == "Metadata/slice_info.config"
                    ):
                        continue
                    target_zip.writestr(info, source_zip.read(name))
            temp.replace(target)
            try:
                cache_temp = cache_target.with_suffix(".tmp")
                shutil.copy2(target, cache_temp)
                cache_temp.replace(cache_target)
            except OSError:
                pass
            log_event(
                "输出",
                "生成可编辑 3MF",
                {"source": str(source), "target": str(target)},
            )
            return str(target)
        except (OSError, ValueError, zipfile.BadZipFile):
            try:
                temp.unlink()
            except OSError:
                pass
            log_exception("输出", "从切片结果提取可编辑 3MF 失败")
            return ""

    def _handle_line(self, task, line):
        should_stop_fatal = False
        with self.lock:
            task.logs.append(line)
            if (
                not task.fatal_traceback
                and line.strip() == "Traceback (most recent call last):"
            ):
                task.fatal_traceback = True
                task.message = "切片遇到未处理异常，正在结束任务"
                should_stop_fatal = True
            elif line.startswith("BATCH|progress|"):
                value = line.split("|", 2)[2]
                match = re.match(r"(\d+)/(\d+)", value)
                if match:
                    done, total = int(match.group(1)), int(match.group(2))
                    task.progress = done / max(1, total)
                    task.message = f"正在切片 {done}/{total}"
                else:
                    task.message = value
            elif line.startswith("BATCH|status|"):
                task.message = line.split("|", 2)[2]
                task.progress = max(task.progress, 0.03)
            elif line.startswith("BATCH|log|"):
                message = line.split("|", 2)[2][-120:]
                task.message = message
                if "预检通过" in message:
                    task.progress = max(task.progress, 0.06)
                elif "轻量" in message or "实例摆盘" in message:
                    task.progress = max(task.progress, 0.1)
            elif line.startswith("BATCH|done|"):
                task.message = "正在核对输出文件"
                task.progress = max(task.progress, 0.98)
            elif line.startswith("PLAN|done|"):
                try:
                    task.result_payload = json.loads(
                        line.split("|", 2)[2])
                except (ValueError, TypeError):
                    task.result_payload = {}
                task.message = "排盘完成，准备切片检修"
                task.progress = 0.94
            elif line.startswith("PLAN|error|"):
                task.message = line.split("|", 2)[2]
            elif line.startswith("PLAN|progress|"):
                value = line.split("|", 2)[2]
                try:
                    local = min(1.0, max(0.0, float(value)))
                    if task.command_total > 1:
                        base = max(0, task.command_index - 1)
                        task.progress = min(
                            1.0,
                            (base + local) / task.command_total,
                        )
                    else:
                        task.progress = local
                except ValueError:
                    task.message = value
            elif line.startswith("PLAN|status|"):
                task.message = line.split("|", 2)[2]
            elif line == "PRESETS":
                task.progress = max(task.progress, 0.16)
                task.message = "正在准备 Bambu 工艺预设"
            elif line.startswith("RUN:"):
                task.progress = max(task.progress, 0.22)
                task.slice_started_at = time.time()
                task.message = "Bambu 正在切片"
            elif line.startswith("exit code:"):
                task.progress = max(task.progress, 0.92)
                task.message = "Bambu 切片已结束，正在核对结果"
            elif line == "OUTPUT VERIFIED":
                task.progress = max(task.progress, 0.94)
                task.message = "切片结果校验通过"
            elif line.startswith("OUTPUT:"):
                task.progress = max(task.progress, 0.96)
                task.message = "正在整理输出文件"
        if should_stop_fatal:
            timer = threading.Timer(
                3.0, self._stop_after_fatal_traceback, args=(task,)
            )
            timer.daemon = True
            timer.start()
        log_event("切片输出", line, {"taskId": task.id})

    def _set_progress_message(self, task, command_index):
        def update(message, fraction):
            with self.lock:
                task.message = str(message)
                local = min(1.0, max(0.0, float(fraction)))
                if task.command_total > 1:
                    base = max(0, command_index - 1)
                    task.progress = min(
                        1.0, (base + local) / task.command_total)
                else:
                    task.progress = 0.94 + 0.05 * local
        return update

    def _stop_after_fatal_traceback(self, task):
        with self.lock:
            if task.status != "running":
                return
            process = task.process
            task.status = "error"
            task.message = "切片失败，详见任务日志"
            task.finished_at = time.time()
        if process and process.poll() is None:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                    capture_output=True,
                    creationflags=0x08000000,
                    check=False,
                )
            else:
                process.terminate()

    def _cleanup_task_artifacts(self, task):
        """把技术诊断转入软件日志，输出目录只保留用户产物。"""
        output_dir = Path(task.output_dir)
        if not output_dir.is_dir():
            return
        diagnostic_names = {
            "切片诊断.txt",
            "切片报告.txt",
            "定位诊断.txt",
            "多色排盘错误日志.txt",
            "多色排盘崩溃详情.txt",
        }
        try:
            files = list(output_dir.rglob("*"))
        except OSError:
            return
        for path in files:
            if not path.is_file():
                continue
            if path.name in diagnostic_names:
                try:
                    text = path.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    text = ""
                log_event(
                    "诊断",
                    "任务诊断：%s" % path.name,
                    {"taskId": task.id, "content": text[-64000:]},
                )
                try:
                    path.unlink()
                except OSError:
                    pass
                continue
            if (
                path.name.startswith(".layout_candidate_")
                and path.suffix.lower() == ".3mf"
            ):
                try:
                    path.unlink()
                except OSError:
                    pass

    def cancel(self):
        with self.lock:
            task = self.task
            if not task or task.status != "running" or not task.process:
                return False
            task.status = "cancelled"
            task.message = "正在停止"
            pid = task.process.pid
            if task.process is self.slice_worker_process:
                self.slice_worker_process = None
            task.process = None
        log_event("任务", "请求取消", {"taskId": task.id, "pid": pid})
        if os.name == "nt":
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                capture_output=True,
                creationflags=0x08000000,
                check=False,
            )
        else:
            task.process.terminate()
        return True


CORE = LegacyCore()
TASKS = TaskManager()


@dataclass
class LayoutValidationState:
    id: str
    task_id: str
    artifact: str
    status: str = "running"
    progress: float = 0.04
    message: str = "正在准备后台校验"
    started_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    total_plates: int = 0
    plates: list[dict[str, Any]] = field(default_factory=list)
    error: str = ""
    runtime: Any = None


class LayoutValidationManager:
    """Run an isolated Orca slice check without blocking editable delivery."""

    def __init__(self):
        self.lock = threading.Lock()
        self.state: LayoutValidationState | None = None

    def snapshot(self):
        with self.lock:
            state = self.state
            if state is None:
                return {"validation": None}
            return {
                "validation": {
                    "id": state.id,
                    "taskId": state.task_id,
                    "artifact": os.path.basename(state.artifact),
                    "status": state.status,
                    "progress": state.progress,
                    "message": state.message,
                    "startedAt": state.started_at,
                    "finishedAt": state.finished_at,
                    "totalPlates": state.total_plates,
                    "plates": state.plates,
                    "error": state.error,
                },
            }

    def start(self, task_id, artifact_path):
        artifact = Path(str(artifact_path or "")).resolve()
        if not artifact.is_file():
            raise ValueError("没有可用于后台校验的可编辑工程")
        if TASKS.snapshot().get("busy"):
            raise RuntimeError("正式切片正在进行，暂不启动后台校验")
        self.cancel()
        state = LayoutValidationState(
            id=uuid.uuid4().hex,
            task_id=str(task_id or ""),
            artifact=str(artifact),
        )
        with self.lock:
            self.state = state
        log_event(
            "校验",
            "启动后台布局校验",
            {"validationId": state.id, "artifact": artifact.name},
        )
        threading.Thread(
            target=self._run,
            args=(state,),
            daemon=True,
        ).start()
        return self.snapshot()

    def cancel(self):
        with self.lock:
            state = self.state
            if state is None or state.status != "running":
                return False
            state.status = "cancelled"
            state.message = "后台校验已取消"
            state.finished_at = time.time()
            runtime = state.runtime
            state.runtime = None
        if runtime is not None:
            try:
                runtime.close()
            except Exception:  # noqa: BLE001
                pass
            with TASKS.orca_lock:
                if TASKS.orca_runtime is runtime:
                    TASKS.orca_runtime = None
            TASKS.orca_open_model = ""
        log_event("校验", "取消后台布局校验", {})
        return True

    def _update(self, state, **values):
        with self.lock:
            if state.status != "running":
                return False
            for key, value in values.items():
                setattr(state, key, value)
            return True

    def _run(self, state):
        try:
            runtime = TASKS._get_orca_runtime()
            with self.lock:
                if state.status != "running":
                    return
                state.runtime = runtime
                state.message = "Orca 正在打开可编辑工程"
                state.progress = 0.12
            runtime.call_tool(
                "project_open",
                {
                    "path": state.artifact,
                    "silent": True,
                    "discard_changes": True,
                },
                timeout=300,
            )
            import unpack_3mf

            expected_plates = int(
                unpack_3mf.count_plates(state.artifact))
            rows = native_layout.validate_plate_count(
                runtime,
                expected_plates,
                source=os.path.basename(state.artifact),
            )
            if not self._update(
                state,
                message="Orca 正在校验全部盘",
                progress=0.28,
                total_plates=max(1, len(rows)),
            ):
                return
            native_layout.slice_all(runtime)
            if not self._update(
                state,
                message="正在读取每盘真实切片统计",
                progress=0.88,
            ):
                return
            stats = native_layout.collect_plate_stats(runtime, rows)
            with self.lock:
                if state.status != "running":
                    return
                state.status = "done"
                state.progress = 1.0
                state.message = "Orca 后台校验通过"
                state.total_plates = max(1, len(stats))
                state.plates = stats
                state.finished_at = time.time()
                state.runtime = None
            log_event(
                "校验",
                "后台布局校验通过",
                {
                    "validationId": state.id,
                    "plates": len(stats),
                },
            )
        except Exception as exc:  # noqa: BLE001
            with self.lock:
                if state.status != "running":
                    return
                state.status = "error"
                state.message = "后台校验未通过"
                state.error = str(exc)[:500]
                state.finished_at = time.time()
                state.runtime = None
            log_exception("校验", "后台布局校验失败：%s" % exc)


VALIDATIONS = LayoutValidationManager()
log_event(
    "启动",
    "打印农场助手 %s 后端初始化完成" % _app_version(),
    {
        "version": getattr(CORE.module, "VERSION", ""),
        "machines": CORE.app.machine_display,
        "frozen": FROZEN,
    },
)
