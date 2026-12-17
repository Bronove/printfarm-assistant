# -*- coding: utf-8 -*-
"""Thin adapter over Orca's native plate and arrangement tools.

Orca owns packing, material coexistence, wipe towers and plate slicing.  This
module only normalizes tool replies and rejects silent plate-count loss.
"""

from __future__ import annotations

from typing import Any


class NativeLayoutError(RuntimeError):
    """Orca's native layout contract was not satisfied."""


def plate_rows(runtime) -> list[dict[str, Any]]:
    reply = runtime.call_tool("plate_list", {"limit": 500}, timeout=120)
    rows = reply.get("items") if isinstance(reply, dict) else None
    return [row for row in rows or [] if isinstance(row, dict)]


def validate_plate_count(
    runtime,
    expected: int,
    *,
    source: str = "",
) -> list[dict[str, Any]]:
    rows = plate_rows(runtime)
    actual = len(rows)
    if expected > 1 and actual < expected:
        raise NativeLayoutError(
            "Orca 打开工程后只保留了 %d/%d 盘%s"
            % (
                actual,
                expected,
                "：%s" % source if source else "",
            )
        )
    return rows


def arrange_all(
    runtime,
    *,
    spacing: float,
    multi_material: bool,
    timeout_s: int = 600,
) -> dict[str, Any]:
    reply = runtime.call_tool(
        "object_arrange",
        {
            "plates": "all",
            "rotate": True,
            "spacing": float(spacing),
            "multi_material": bool(multi_material),
            "timeout_s": int(timeout_s),
        },
        timeout=int(timeout_s) + 60,
    )
    if not isinstance(reply, dict):
        raise NativeLayoutError("Orca 自动排盘没有返回有效结果")
    return reply


def slice_all(runtime) -> dict[str, Any]:
    reply = runtime.call_tool(
        "plate_slice",
        {
            "plates": "all",
            "preview": True,
            "timeout_s": 7200,
        },
        timeout=7260,
    )
    if not isinstance(reply, dict):
        raise NativeLayoutError("Orca 全盘切片没有返回有效结果")
    plates = reply.get("plates") or []
    failed = [
        plate for plate in plates
        if isinstance(plate, dict)
        and plate.get("outcome") not in (None, "ok")
    ]
    if failed:
        detail = next(
            (
                str(plate.get("error") or "").strip()
                for plate in failed
                if str(plate.get("error") or "").strip()
            ),
            "",
        )
        raise NativeLayoutError(
            "Orca 有 %d 盘切片未通过%s"
            % (
                len(failed),
                "：" + detail[:500] if detail else "",
            )
        )
    return reply


def collect_plate_stats(runtime, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    summaries = []
    for row in rows:
        index = int(row.get("index", len(summaries)))
        try:
            reply = runtime.call_tool(
                "plate_slice_stats",
                {
                    "plate": index,
                    "include": [],
                    "limit": 1,
                },
                timeout=120,
            )
            summary = (
                reply.get("summary")
                if isinstance(reply, dict)
                else None
            )
            summaries.append({
                "plate": index + 1,
                "name": str(row.get("name") or "盘 %d" % (index + 1)),
                "objects": int(row.get("objects") or 0),
                "summary": summary if isinstance(summary, dict) else {},
            })
        except Exception as exc:  # noqa: BLE001
            summaries.append({
                "plate": index + 1,
                "name": str(row.get("name") or "盘 %d" % (index + 1)),
                "objects": int(row.get("objects") or 0),
                "summary": {},
                "statsError": str(exc)[:180],
            })
    return summaries


def export_sliced_all(runtime, output: str) -> dict[str, Any]:
    reply = runtime.call_tool(
        "project_export",
        {
            "format": "sliced_3mf",
            "plates": "all",
            "path": output,
            "overwrite": True,
            "silent": True,
        },
        timeout=600,
    )
    return reply if isinstance(reply, dict) else {}
