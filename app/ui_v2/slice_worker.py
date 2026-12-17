# -*- coding: utf-8 -*-
"""Persistent JSON-line worker for warm slicing sessions."""

from __future__ import annotations

import contextlib
import io
import json
import sys
import traceback


def _configure_stdio():
    for stream in (
        sys.stdin,
        sys.stdout,
        sys.stderr,
        sys.__stdout__,
    ):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, OSError):
            pass


def _emit(payload):
    stream = sys.__stdout__
    if stream is None:
        return
    stream.write(json.dumps(payload, ensure_ascii=False) + "\n")
    stream.flush()


class _LineEmitter(io.TextIOBase):
    def __init__(self):
        self._buffer = ""

    def writable(self):
        return True

    def write(self, value):
        text = str(value)
        self._buffer += text
        while "\n" in self._buffer:
            line, self._buffer = self._buffer.split("\n", 1)
            if line:
                _emit({"type": "line", "line": line})
        return len(text)

    def flush(self):
        if self._buffer:
            _emit({"type": "line", "line": self._buffer})
            self._buffer = ""


def main():
    _configure_stdio()
    import server

    legacy = server.CORE.module
    try:
        legacy.warm_slice_module()
    except Exception:  # noqa: BLE001
        _emit({
            "type": "line",
            "line": "预热切片模块失败：" + traceback.format_exc()[-2000:],
        })
    for raw in sys.stdin:
        try:
            request = json.loads(raw)
            if request.get("type") != "slice":
                raise ValueError("unknown worker request")
            arguments = [str(value) for value in request.get("argv", [])]
        except Exception as exc:  # noqa: BLE001
            _emit({"type": "done", "code": 2, "error": str(exc)[:240]})
            continue
        emitter = _LineEmitter()
        try:
            with contextlib.redirect_stdout(emitter), contextlib.redirect_stderr(
                emitter
            ):
                code = legacy.run_slice_job(arguments)
            emitter.flush()
            _emit({"type": "done", "code": int(code or 0)})
        except SystemExit as exc:
            emitter.flush()
            try:
                code = int(exc.code or 0)
            except (TypeError, ValueError):
                code = 1
            _emit({"type": "done", "code": code})
        except BaseException:  # noqa: BLE001
            emitter.flush()
            detail = traceback.format_exc()
            _emit({"type": "line", "line": "切片工作进程异常：" + detail[-4000:]})
            _emit({"type": "done", "code": 1})


if __name__ == "__main__":
    main()
