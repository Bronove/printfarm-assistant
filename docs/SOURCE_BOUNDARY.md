# Source Boundary

PrintFarm Assistant uses an open-core distribution model.

## Public source

The MIT-licensed `app/` tree includes:

- the React desktop workspace;
- the local HTTP bridge and task manager;
- model import, OCR, parameter parsing and log handling;
- Bambu Studio CLI slicing and ordinary slicing workflow orchestration;
- the standalone GPL STEP converter wrapper.

The public backend core is generated from the reviewed headless subset of the
legacy desktop module. The public UI exposes workbench, multicolor and batch
workspaces. Multi-color planning/validation, figurine mode, floating assistant,
closed optimizer implementations, layout search and Bambu desktop automation
source are not part of this tree.

`app/ui_v2/layout_preview.py` and
`app/切片软件/bambu_cli/pack.py` are public IPC proxies. They contain no
silhouette search, interleaving pattern table, convolution collision search,
beam-search or polygon packing implementation. Those operations are requested
from the protected component over a local JSON-lines protocol.

## Closed components

The official installer may contain separately compiled components for:

- multi-color planning and Bambu support-validation;
- minimum-support direction optimization;
- real-contour fill, alternating-angle layout search and candidate comparison;
- tight rectangle and polygon packing;
- AI parameter suggestions and local API-key handling;
- Bambu desktop automation.

The public application invokes `protected_core.exe` through a versioned JSON
protocol (`printfarm-layout/2`) and checks its capability list. It verifies the
component's SHA-256 and refuses a missing, modified or incompatible component.
When the component is unavailable, protected layout optimization and packing
are refused; the public shell never falls back to a plaintext implementation.
Those components are not covered by the MIT License. The official free
installer remains usable by individuals and print farms under the terms in
`NOTICE.md`.

## Distribution rule

Do not copy ignored directories, local models, logs, user data, API keys,
tokens, `dist/`, `dist_v2/`, `node_modules/`, build work directories or local
installer outputs into a public commit.
