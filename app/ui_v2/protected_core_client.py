# -*- coding: utf-8 -*-
"""Thin JSON-lines client for the separately distributed protected core.

The public source tree contains this transport shell only.  It verifies the
frozen component against ``protected_core.sha256`` and keeps one worker alive
so repeated layout previews do not pay the frozen startup cost every time.
"""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import re
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

CORE_VERSION = "2.0.0"
CORE_PROTOCOL = "printfarm-layout/2"
REQUIRED_CAPABILITIES = frozenset((
    "layout-preview",
    "layout-candidates",
    "layout-fill",
    "fill-plan",
    "packing",
    "mesh-summary",
    "multicolor",
))


def _core_path() -> Path:
    configured = os.environ.get("PRINTFARM_PROTECTED_CORE", "").strip()
    if configured:
        return Path(configured)
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent / "protected_core.exe"
    return Path(__file__).resolve().parent / "protected_core.exe"


def _verify_core(path: Path) -> Path:
    if not path.is_file():
        raise RuntimeError("缺少受保护规划组件，请重新安装完整版本")
    manifest = path.with_name("protected_core.sha256")
    if not manifest.is_file():
        raise RuntimeError("受保护规划组件缺少校验清单，请重新安装完整版本")
    try:
        expected = manifest.read_text(
            encoding="ascii",
        ).strip().split()[0].lower()
    except (OSError, IndexError):
        raise RuntimeError("受保护规划组件校验清单无效") from None
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if not re.fullmatch(r"[0-9a-f]{64}", expected) or digest != expected:
        raise RuntimeError("受保护规划组件校验失败，请重新安装完整版本")
    return path


class _PersistentCore:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._process: subprocess.Popen[str] | None = None
        self._sequence = 0
        self._verified: tuple[str, int, int] | None = None

    def _ensure_process(self) -> subprocess.Popen[str]:
        if self._process is not None and self._process.poll() is None:
            return self._process
        core = _verify_core(_core_path())
        stat = core.stat()
        self._verified = (str(core), stat.st_size, stat.st_mtime_ns)
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        self._process = subprocess.Popen(
            [str(core), "serve"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=0x08000000 if os.name == "nt" else 0,
            env=env,
        )
        return self._process

    def call(
        self,
        command: str,
        params: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            process = self._ensure_process()
            assert process.stdin is not None and process.stdout is not None
            self._sequence += 1
            request_id = self._sequence
            request = {
                "id": request_id,
                "protocol": CORE_PROTOCOL,
                "core_version": CORE_VERSION,
                "command": command,
                "params": params or {},
            }
            try:
                encoded_request = json.dumps(
                    request,
                    ensure_ascii=False,
                    separators=(",", ":"),
                    allow_nan=False,
                )
                process.stdin.write(encoded_request + "\n")
                process.stdin.flush()
            except (OSError, ValueError, TypeError) as exc:
                self.close()
                raise RuntimeError(
                    "无法向受保护规划组件提交请求：" + str(exc)[:160]
                ) from exc
            while True:
                line = process.stdout.readline()
                if not line:
                    self.close()
                    raise RuntimeError("受保护规划组件意外退出")
                text = line.strip()
                if not text.startswith("CORE|response|"):
                    continue
                try:
                    envelope = json.loads(text.split("|", 2)[2])
                except (TypeError, ValueError) as exc:
                    self.close()
                    raise RuntimeError("受保护规划组件返回了无效响应") from exc
                if envelope.get("id") != request_id:
                    continue
                if (
                    envelope.get("core_protocol") != CORE_PROTOCOL
                    or envelope.get("core_version") != CORE_VERSION
                ):
                    self.close()
                    raise RuntimeError(
                        "受保护规划组件版本不兼容，请重新安装完整版本"
                    )
                capabilities = set(envelope.get("capabilities") or [])
                if not REQUIRED_CAPABILITIES.issubset(capabilities):
                    self.close()
                    raise RuntimeError("受保护规划组件缺少必要能力")
                if not envelope.get("ok"):
                    raise RuntimeError(
                        "受保护规划组件执行失败："
                        + str(envelope.get("error") or "未知错误")
                    )
                result = envelope.get("result")
                if not isinstance(result, dict):
                    raise RuntimeError("受保护规划组件返回了无效结果")
                return result

    def close(self) -> None:
        process = self._process
        self._process = None
        if process is None:
            return
        try:
            if process.stdin is not None:
                process.stdin.close()
        except OSError:
            pass
        try:
            process.terminate()
            process.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            try:
                process.kill()
            except OSError:
                pass


_CORE = _PersistentCore()
atexit.register(_CORE.close)


def call(command: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    """Run one protected command on the shared background worker."""
    return _CORE.call(command, params)


def shutdown() -> None:
    """Stop the shared worker, if it was started."""
    _CORE.close()
