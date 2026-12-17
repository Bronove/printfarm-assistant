# -*- coding: utf-8 -*-
"""Contract tests for Orca's native multi-plate adapter."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import native_layout  # noqa: E402


def check(label: str, condition: bool, detail: str = "") -> bool:
    print(("  OK   " if condition else "  FAIL ") + label
          + (": " + detail if detail and not condition else ""))
    return bool(condition)


class FakeRuntime:
    def __init__(self):
        self.calls = []
        self.slice_outcome = "ok"

    def call_tool(self, name, arguments=None, **_kwargs):
        self.calls.append((name, arguments or {}))
        if name == "plate_list":
            return {
                "items": [
                    {
                        "index": index,
                        "name": "Plate %d" % (index + 1),
                        "objects": index + 1,
                    }
                    for index in range(11)
                ],
            }
        if name == "object_arrange":
            return {"plates": 4, "off_plate": []}
        if name == "plate_slice":
            return {
                "plates": [
                    {"index": index, "outcome": self.slice_outcome}
                    for index in range(11)
                ],
            }
        if name == "plate_slice_stats":
            return {
                "summary": {"print_time_s": 120, "weight_g": 3.5},
            }
        if name == "project_export":
            return {"path": arguments.get("path"), "bytes": 100}
        return {}


def main() -> int:
    runtime = FakeRuntime()
    passed = []

    rows = native_layout.validate_plate_count(
        runtime,
        11,
        source="eleven.3mf",
    )
    passed.append(check(
        "原生工程盘数一致时保留全部盘",
        len(rows) == 11,
        repr(rows),
    ))
    try:
        native_layout.validate_plate_count(
            runtime,
            12,
            source="twelve.3mf",
        )
        rejected = False
    except native_layout.NativeLayoutError:
        rejected = True
    passed.append(check(
        "原生打开后盘数丢失会立即拒绝",
        rejected,
    ))

    arranged = native_layout.arrange_all(
        runtime,
        spacing=3,
        multi_material=True,
        timeout_s=600,
    )
    arrange_args = next(
        args for name, args in runtime.calls if name == "object_arrange")
    passed.append(check(
        "原生排盘使用 all + multi_material",
        arrange_args.get("plates") == "all"
        and arrange_args.get("multi_material") is True
        and arranged.get("plates") == 4,
        repr(arrange_args),
    ))

    sliced = native_layout.slice_all(runtime)
    slice_args = next(
        args for name, args in runtime.calls if name == "plate_slice")
    passed.append(check(
        "全盘切片使用 plates=all",
        slice_args.get("plates") == "all"
        and len(sliced.get("plates") or []) == 11,
        repr(slice_args),
    ))

    stats = native_layout.collect_plate_stats(runtime, rows)
    passed.append(check(
        "逐盘读取 Orca 真实切片统计",
        len(stats) == 11
        and stats[0]["summary"]["print_time_s"] == 120
        and stats[-1]["plate"] == 11,
        repr(stats[:2]),
    ))

    native_layout.export_sliced_all(runtime, "all.gcode.3mf")
    export_args = next(
        args for name, args in runtime.calls if name == "project_export")
    passed.append(check(
        "统一导出全部盘的 sliced_3mf",
        export_args.get("format") == "sliced_3mf"
        and export_args.get("plates") == "all"
        and export_args.get("path") == "all.gcode.3mf",
        repr(export_args),
    ))

    runtime.slice_outcome = "error"
    try:
        native_layout.slice_all(runtime)
        rejected = False
    except native_layout.NativeLayoutError:
        rejected = True
    passed.append(check(
        "任一盘切片失败会拒绝整包完成",
        rejected,
    ))

    if all(passed):
        print("Orca 原生多盘适配测试：全部通过")
        return 0
    print("Orca 原生多盘适配测试：失败")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
