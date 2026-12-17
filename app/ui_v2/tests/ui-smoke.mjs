import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright-core";
import { preview } from "vite";

const root = path.resolve(import.meta.dirname, "..");
const publicUi = process.argv.includes("--public");
const realLayoutPreview = process.env.LAYOUT_PREVIEW_JSON
  ? JSON.parse(fs.readFileSync(path.resolve(process.env.LAYOUT_PREVIEW_JSON), "utf8"))
  : null;
const realToolpathPreview = process.env.REAL_TOOLPATH_JSON
  ? path.resolve(process.env.REAL_TOOLPATH_JSON)
  : null;
const realToolpathPayload = realToolpathPreview
  ? JSON.parse(fs.readFileSync(realToolpathPreview, "utf8"))
  : null;
const toolpathTargetLayer = realToolpathPayload
  ? Number(realToolpathPayload.layer)
  : 3;
const expectedVisibleSeams = realToolpathPayload
  ? Array.from(
      { length: Math.floor((realToolpathPayload.seams?.length ?? 0) / 4) },
      (_, index) => Math.round(realToolpathPayload.seams[index * 4 + 3]),
    ).filter((layer) => layer <= toolpathTargetLayer).length
  : 12;
const edgeCandidates = [
  path.join(process.env["PROGRAMFILES(X86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
  path.join(process.env.PROGRAMFILES ?? "", "Microsoft/Edge/Application/msedge.exe"),
  path.join(process.env.LOCALAPPDATA ?? "", "Microsoft/Edge/Application/msedge.exe"),
];
const executablePath = edgeCandidates.find((candidate) => fs.existsSync(candidate));

if (!executablePath) {
  throw new Error("找不到 Microsoft Edge，无法运行 UI 冒烟测试。");
}

const server = await preview({
  root,
  preview: {
    host: "127.0.0.1",
    port: 4177,
    strictPort: true,
  },
});

const browser = await chromium.launch({ executablePath, headless: true });

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  if (process.env.STUDIO_DEBUG === "1") {
    page.on("console", (message) => console.log("BROWSER", message.type(), message.text()));
    page.on("pageerror", (error) => console.log("PAGEERROR", error.message));
  }
  let taskPolls = 0;
  let clientLogEvents = 0;
  let layoutPreviewCalls = 0;
  let layoutCandidateCalls = 0;
  let aiAssistantCalls = 0;
  let aiConfigSaves = 0;
  let aiKeyConfigured = true;
  let aiFailNext = false;
  const resultFileTaskIds = [];
  const gcodeTaskIds = [];
  let onboardingStatus = "updated";
  let onboardingAckCalls = 0;
  await page.route("http://127.0.0.1:4180/api/log", (route) => {
    clientLogEvents += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/config", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      machines: ["Bambu Lab H2S"],
      materials: ["PLA", "PETG", "ABS", "TPU"],
      machine: "Bambu Lab H2S",
      process: "0.20mm Standard @BBL X1C",
      filament: "Bambu PLA Basic @BBL P1S 0.4 nozzle",
      bed: "Textured PEI Plate",
      layoutMode: "compact",
      layoutModes: {
        workbench: "compact",
        batch: "support",
        multicolor: "fill",
        figurine: "compact",
      },
      layoutModeNeedsMigration: false,
      outputDir: "C:\\切片文件",
      toolbox: {
        hideSeam: false,
        topIroning: false,
        smoothCoefficient: "",
      },
    }),
  }));
  await page.route("http://127.0.0.1:4180/api/ai/config", async (route) => {
    if (route.request().method() === "POST") {
      const payload = route.request().postDataJSON();
      aiConfigSaves += 1;
      if (String(payload?.apiKey || "").trim()) aiKeyConfigured = true;
      if (payload?.clearApiKey) aiKeyConfigured = false;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          enabled: payload?.enabled ?? true,
          baseUrl: payload?.baseUrl ?? "https://api.example.test/v1",
          model: payload?.model ?? "print-helper-test",
          timeoutSeconds: payload?.timeoutSeconds ?? 20,
          configured: aiKeyConfigured,
          apiKeyHint: aiKeyConfigured ? "••••7890" : "",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        enabled: true,
        baseUrl: "https://api.example.test/v1",
        model: "print-helper-test",
        timeoutSeconds: 20,
        configured: aiKeyConfigured,
        apiKeyHint: aiKeyConfigured ? "••••7890" : "",
      }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/ai/test", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      reply: "OK",
      elapsedMs: 286,
    }),
  }));
  await page.route("http://127.0.0.1:4180/api/ai/assistant", (route) => {
    aiAssistantCalls += 1;
    if (aiFailNext) {
      aiFailNext = false;
      return route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          error: "AI 服务暂时不可用，请稍后重试",
        }),
      });
    }
    const payload = route.request().postDataJSON();
    const natural = String(payload?.text || "").includes("悬垂");
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        status: natural ? "proposal" : "answer",
        reply: natural
          ? "建议先用更薄层高观察悬垂表面，再按实际效果调整支撑。"
          : "这段说明仅供参考。",
        changes: natural ? { layerHeight: "0.12" } : {},
        clarification: "",
        needsConfirmation: natural,
        changeSummaries: natural ? ["层高 0.12 mm"] : [],
        elapsedMs: 420,
      }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/onboarding", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      status: onboardingStatus,
      current_version: "2.1.0-dev.41",
      last_seen_version: onboardingStatus === "updated" ? "2.1.0-dev.13" : "",
    }),
  }));
  await page.route("http://127.0.0.1:4180/api/onboarding/ack", (route) => {
    onboardingAckCalls += 1;
    onboardingStatus = "none";
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        status: "none",
        current_version: "2.1.0-dev.41",
        last_seen_version: "2.1.0-dev.41",
      }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/layout-preview", (route) => {
    layoutPreviewCalls += 1;
    const payload = route.request().postDataJSON();
    const includeMeshes = payload?.includeMeshes !== false;
    if (realLayoutPreview) {
      const body = structuredClone(realLayoutPreview);
      if (!includeMeshes) delete body.mesh_assets;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    }
    const count = Math.max(1, payload?.models?.length || 1) * 12;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        kind: "fast-top-view",
        approximate: true,
        mode: payload?.mode || "workbench",
        plate_size: [256, 256],
        plates: [{
          plate: 1,
          fill: 0.36,
          items: Array.from({ length: count }, (_, index) => ({
            name: `preview-${index + 1}.stl`,
            source: `preview-${index + 1}.stl`,
            color: "#4f9b82",
            polygon: [[0, 0], [40, 0], [40, 30], [0, 30]],
            rotation: index % 2,
            x: 16 + (index % 4) * 56,
            y: 16 + Math.floor(index / 4) * 62,
            placeholder: false,
            mesh_id: "cube",
          })),
        }],
        total_plates: 1,
        total_items: count,
        elapsed_ms: 18.4,
        cache_hits: 1,
        warnings: [],
        fill_capacity: {
          [importedFileName || "bridge-test.stl"]: 4,
        },
        source_layout_preserved: false,
        note: "仅快速估算摆位；实际支撑、碰撞和导出以生成结果为准备。",
        mesh_assets: includeMeshes ? {
          cube: {
            vertices: [
              0, 0, 0, 32, 0, 0, 32, 24, 0, 0, 24, 0,
              0, 0, 18, 32, 0, 18, 32, 24, 18, 0, 24, 18,
            ],
            indices: [
              0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6,
              0, 4, 5, 0, 5, 1, 1, 5, 6, 1, 6, 2,
              2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
            ],
            triangle_count: 12,
            bounds: [32, 24, 18],
          },
        } : {},
      }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/layout-candidates", async (route) => {
    layoutCandidateCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 250));
    const payload = route.request().postDataJSON();
    const count = Math.max(1, payload?.models?.length || 1) * 12;
    const makePreview = (mode, fill, supportArea) => ({
      ok: true,
      kind: "fast-top-view",
      approximate: true,
      mode: payload?.mode || "workbench",
      plate_size: [256, 256],
      plates: [{
        plate: 1,
        fill,
        items: [{
          name: "candidate.stl",
          source: "candidate.stl",
          color: "#4f9b82",
          polygon: [[0, 0], [90, 0], [90, 55], [0, 55]],
          rotation: 0,
          x: 20,
          y: 20,
          placeholder: false,
          mesh_id: "cube",
          footprint_kind: supportArea ? "support-projection" : "body",
        }],
      }],
      total_plates: 1,
      total_items: count,
      elapsed_ms: 12,
      cache_hits: 1,
      warnings: [],
      fill_capacity: {},
      source_layout_preserved: mode === "original",
      support_projected_area: supportArea,
      support_area_source: "mesh",
      note: "候选估算",
      mesh_assets: {},
    });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        kind: "layout-candidates",
        mode: payload?.mode || "workbench",
        candidates: [
          {
            mode: "original",
            label: "原布局",
            description: "保留工程已有布局",
            available: true,
            metrics: {
              plates: 1,
              items: count,
              averageFill: 0.3,
              supportArea: 0,
              supportAreaSource: "mesh",
              outOfBoundsItems: 0,
              supportRisk: "low",
            },
            preview: makePreview("original", 0.3, 0),
          },
          {
            mode: "fill",
            label: "摆满",
            description: "优先板面密度",
            available: true,
            metrics: {
              plates: 1,
              items: count,
              averageFill: 0.36,
              supportArea: 600,
              supportAreaSource: "mesh",
              outOfBoundsItems: 0,
              supportRisk: "high",
            },
            preview: makePreview("fill", 0.36, 600),
          },
          {
            mode: "compact",
            label: "最省空间",
            description: "优先少盘和紧凑",
            available: true,
            metrics: {
              plates: 1,
              items: count,
              averageFill: 0.48,
              supportArea: 420,
              supportAreaSource: "mesh",
              outOfBoundsItems: 0,
              supportRisk: "medium",
            },
            preview: makePreview("compact", 0.48, 420),
          },
          {
            mode: "support",
            label: "最少支撑",
            description: "优先稳定朝向和支撑占位",
            available: true,
            metrics: {
              plates: 1,
              items: count,
              averageFill: 0.4,
              supportArea: 180,
              supportAreaSource: "mesh",
              outOfBoundsItems: 0,
              supportRisk: "low",
            },
            preview: makePreview("support", 0.4, 180),
          },
        ],
        note: "候选为快速估算",
      }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/logs", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, path: "C:\\logs", text: "本地日志测试" }),
  }));
  const metaPayload = {
    ok: true,
    version: "2.0.10",
    usage: {
      total: 12,
      events: [["slice_done", 3], ["app_start", 9]],
      recent: [],
    },
    learning: {
      summary: "1 条短语规则 / 2 条认可样本",
      phraseRules: [{
        norm: "薄层打印",
        overrides: { layer_height: "0.12" },
        enabled: true,
      }],
      defaults: { layer_height: "0.12" },
      samples: 2,
    },
  };
  await page.route("http://127.0.0.1:4180/api/meta", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(metaPayload),
  }));
  await page.route("http://127.0.0.1:4180/api/rules", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(metaPayload),
  }));
  let importedFileName = "bridge-test.stl";
  await page.route("http://127.0.0.1:4180/api/import/start", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ ok: true, sessionId: "a".repeat(32) }),
  }));
  let uploadReleases = 0;
  await page.route("http://127.0.0.1:4180/api/import/release", (route) => {
    uploadReleases += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, removed: 1 }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/import/file?*", async (route) => {
    importedFileName = new URL(route.request().url()).searchParams.get("relativePath")
      || importedFileName;
    await new Promise((resolve) => setTimeout(resolve, 120));
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true }),
    });
  });
  await page.route("http://127.0.0.1:4180/api/import/finish?*", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify((() => {
      const fileName = importedFileName || "bridge-test.stl";
      const is3mf = fileName.toLowerCase().endsWith(".3mf");
      return {
        ok: true,
        jobs: [{
          path: `C:\\切片文件\\${fileName}`,
          name: fileName,
          size: 2048,
          preview: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z8ioAAAAASUVORK5CYII=",
          fileSettings: is3mf ? {
            hasEmbeddedSettings: true,
            layerHeight: "0.2",
            infill: "15%",
            pattern: "grid",
            supportEnabled: true,
            supportType: "normal(auto)",
            supportPlateOnly: false,
          } : { hasEmbeddedSettings: false },
        }],
      };
    })()),
  }));
  await page.route("http://127.0.0.1:4180/api/slice", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      taskId: "task-test",
      busy: true,
      task: {
        id: "task-test",
        status: "running",
        progress: 0,
        message: "正在切片",
        logs: [],
        outputDir: "C:\\切片文件",
        startedAt: Date.now(),
        finishedAt: null,
      },
    }),
  }));
  await page.route("http://127.0.0.1:4180/api/result-file?*", (route) => {
    resultFileTaskIds.push(
      new URL(route.request().url()).searchParams.get("task"),
    );
    if (new URL(route.request().url()).searchParams.get("kind") !== "gcode") {
      return route.fulfill({ status: 404, body: "not found" });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: publicUi
        ? Buffer.from("public-ui-toolpath-fixture")
        : fs.readFileSync(path.join(
            root,
            "..",
            "test_files",
            "v217_yaw_alignment",
            "probe_support_244.gcode.3mf",
          )),
    });
  });
  await page.route("http://127.0.0.1:4180/api/result-toolpath-buffer?*", (route) => {
    gcodeTaskIds.push(
      new URL(route.request().url()).searchParams.get("task"),
    );
    const mockSeams = Array.from({ length: 12 }, (_, index) => [
      20 + (index % 4) * 56,
      20 + Math.floor(index / 4) * 62,
      0.4,
      index % 4,
    ]).flat();
    const mockPositions = [];
    const mockWidths = [];
    const mockHeights = [];
    const mockFeatures = [];
    for (let index = 0; index < 12; index += 1) {
      const x = 20 + (index % 4) * 56;
      const y = 20 + Math.floor(index / 4) * 62;
      const square = [
        [x, y, 0.4, x + 28, y, 0.4],
        [x + 28, y, 0.4, x + 28, y + 22, 0.4],
        [x + 28, y + 22, 0.4, x, y + 22, 0.4],
        [x, y + 22, 0.4, x, y, 0.4],
        [x + 5, y + 6, 0.4, x + 23, y + 16, 0.4],
        [x + 5, y + 16, 0.4, x + 23, y + 6, 0.4],
      ];
      square.forEach((segment, segmentIndex) => {
        mockPositions.push(...segment);
        mockWidths.push(segmentIndex < 4 ? 0.45 : 0.42);
        mockHeights.push(0.16);
        mockFeatures.push(segmentIndex < 4 ? 2 : 3);
      });
    }
    const payload = realToolpathPayload ?? {
      layerCount: 5,
      layer: 3,
      count: mockFeatures.length,
      positions: mockPositions,
      widths: mockWidths,
      heights: mockHeights,
      features: mockFeatures,
      seams: mockSeams,
    };
    const count = Number(payload.count || 0);
    const layerCount = Number(payload.layerCount || 0);
    const seamCount = Math.floor((payload.seams?.length || 0) / 4);
    const segments = new Float32Array(count * 9);
    for (let index = 0; index < count; index += 1) {
      const input = index * 6;
      const output = index * 9;
      for (let value = 0; value < 6; value += 1) {
        segments[output + value] = payload.positions[input + value];
      }
      segments[output + 6] = payload.widths[index];
      segments[output + 7] = payload.heights[index];
      segments[output + 8] = payload.features[index];
    }
    const selected = Math.max(0, Math.min(
      Math.max(0, layerCount - 1),
      Number(payload.layer ?? layerCount - 1),
    ));
    const layerOffsets = new Uint32Array(layerCount + 1);
    for (let layer = 0; layer <= layerCount; layer += 1) {
      layerOffsets[layer] = layer <= selected ? 0 : count;
    }
    const seamCounts = new Uint32Array(layerCount);
    for (let index = 0; index < seamCount; index += 1) {
      const layer = Math.round(payload.seams[index * 4 + 3]);
      if (layer >= 0 && layer < layerCount) seamCounts[layer] += 1;
    }
    const seamOffsets = new Uint32Array(layerCount + 1);
    for (let layer = 0; layer < layerCount; layer += 1) {
      seamOffsets[layer + 1] = seamOffsets[layer] + seamCounts[layer];
    }
    const segmentsOffset = 64;
    const layerOffsetsOffset = segmentsOffset + segments.byteLength;
    const seamOffsetsOffset = layerOffsetsOffset + layerOffsets.byteLength;
    const seamsOffset = seamOffsetsOffset + seamOffsets.byteLength;
    const seams = new Float32Array(payload.seams || []);
    const totalBytes = seamsOffset + seams.byteLength;
    const buffer = Buffer.alloc(totalBytes);
    buffer.write("PFTB", 0, "ascii");
    buffer.writeUInt16LE(1, 4);
    buffer.writeUInt16LE(64, 6);
    buffer.writeUInt32LE(layerCount, 8);
    buffer.writeUInt32LE(count, 12);
    buffer.writeUInt32LE(seamCount, 16);
    buffer.writeUInt32LE(segmentsOffset, 20);
    buffer.writeUInt32LE(layerOffsetsOffset, 24);
    buffer.writeUInt32LE(seamOffsetsOffset, 28);
    buffer.writeUInt32LE(seamsOffset, 32);
    buffer.writeUInt32LE(totalBytes, 36);
    Buffer.from(segments.buffer).copy(buffer, segmentsOffset);
    Buffer.from(layerOffsets.buffer).copy(buffer, layerOffsetsOffset);
    Buffer.from(seamOffsets.buffer).copy(buffer, seamOffsetsOffset);
    Buffer.from(seams.buffer).copy(buffer, seamsOffset);
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: buffer,
    });
  });
  await page.route("http://127.0.0.1:4180/api/state", (route) => {
    taskPolls += 1;
    if (taskPolls === 1) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          busy: false,
          task: {
            id: "task-old",
            status: "done",
            progress: 1,
            message: "旧任务完成",
            logs: [],
            outputDir: "C:\\旧任务输出",
            startedAt: Date.now() - 60000,
            finishedAt: Date.now() - 30000,
            artifacts: {
              gcode: { name: "old-wolf_切片.gcode.3mf", size: 55472508 },
            },
          },
        }),
      });
    }
    const done = taskPolls > 2;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        busy: !done,
        task: {
          id: "task-test",
          status: done ? "done" : "running",
          progress: done ? 1 : 0.42,
          message: done ? "切片完成" : "正在切片 2/5",
          logs: [],
          outputDir: "C:\\切片文件",
          startedAt: Date.now() - 1000,
          finishedAt: done ? Date.now() : null,
          nativePlateStats: done ? [
            {
              plate: 1,
              name: "PLA · 8 件",
              objects: 8,
              summary: { print_time_s: 3600 },
            },
            {
              plate: 2,
              name: "PETG · 4 件",
              objects: 4,
              summary: { print_time_s: 5400 },
            },
          ] : [],
          artifacts: done ? {
            gcode: { name: "bridge-test_切片.gcode.3mf", size: 2048 },
            editable: { name: "bridge-test_切片_通用.3mf", size: 4096 },
          } : {},
        },
      }),
    });
  });
  await page.goto("http://127.0.0.1:4177/", { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "这次更新了什么" }).waitFor();
  await page.getByText("导入确认不再等参数扫描").waitFor();
  await page.getByText("3D 预览先显示再细化").waitFor();
  if (process.env.ONBOARDING_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.ONBOARDING_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "onboarding-update-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 430, height: 900 });
    await page.screenshot({
      path: path.join(screenshotDir, "onboarding-update-narrow.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  await page.getByRole("button", { name: "知道啦，开始使用" }).click();
  await page.getByRole("heading", { name: "这次更新了什么" }).waitFor({
    state: "detached",
  });
  assert(onboardingAckCalls === 1, "更新指引确认后没有持久化版本");
  await page.getByRole("heading", { name: "切片工作台", exact: true }).waitFor();
  await page.getByRole("button", { name: "多色排盘" }).click();
  await page.getByRole("heading", { name: "准备多色工程" }).waitFor();
  await page.getByLabel("多色摆盘策略").selectOption("time_budget");
  await page.getByText("每盘目标", { exact: true }).waitFor();
  await page.getByRole("button", { name: "切片工作台" }).click();
  await page.getByRole("heading", { name: "排盘参数", exact: true }).waitFor();
  assert(
    await page.getByRole("heading", { name: "摆盘方案" }).isVisible(),
    "摆盘方案入口不应藏在折叠参数里",
  );
  if (process.env.WORKBENCH_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.WORKBENCH_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.screenshot({
      path: path.join(screenshotDir, "workbench-empty-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 760, height: 1000 });
    await page.screenshot({
      path: path.join(screenshotDir, "workbench-empty-narrow.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  assert(
    await page.getByText("UI 预览", { exact: true }).count() === 0,
    "正式界面不应保留 UI 预览标记",
  );
  assert(
    await page.locator(".workflow-steps").count() === 0,
    "静态流程胶囊应从正式界面移除",
  );
  const brandIcon = page.getByTestId("app-brand-icon");
  assert(
    await brandIcon.evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth > 0),
    "拓竹助手原图标没有正确加载",
  );
  assert(
    (await brandIcon.getAttribute("src"))?.includes("icon.ico"),
    "界面左上角没有使用原 icon.ico",
  );
  const railOrder = await page.locator(".workspace-rail").evaluate((rail) => (
    [...rail.children]
      .map((child) => child.className)
      .filter((name) => typeof name === "string")
  ));
  assert(
    railOrder[0]?.includes("import-panel")
      && railOrder[1]?.includes("command-panel")
      && railOrder[2]?.includes("settings-stage"),
    `左侧栏顺序应为导入、一句话、参数：${railOrder.join(" | ")}`,
  );
  const workspaceColumns = await page.locator(".workspace-grid").evaluate(
    (grid) => getComputedStyle(grid).gridTemplateColumns,
  );
  assert(
    workspaceColumns.trim().split(/\s+/).length === 2,
    `桌面工作区应保持两栏并把空间让给 3D：${workspaceColumns}`,
  );
  const railBox = await page.locator(".workspace-rail").boundingBox();
  assert(
    railBox && railBox.width >= 420,
    `桌面左侧工作栏仍过窄：${JSON.stringify(railBox)}`,
  );
  await page.getByRole("button", { name: /一句话调参/ }).click();
  const commandLayout = await page.locator(".command-panel").evaluate((panel) => {
    const editor = panel.querySelector("textarea");
    if (!editor) return null;
    return {
      panelWidth: panel.getBoundingClientRect().width,
      editorWidth: editor.getBoundingClientRect().width,
    };
  });
  assert(
    commandLayout && commandLayout.editorWidth / commandLayout.panelWidth > 0.62,
    `侧栏一句话参数输入框占宽不足：${JSON.stringify(commandLayout)}`,
  );
  const exampleTrigger = page.getByRole("button", { name: "示例", exact: true });
  assert(
    await page.getByRole("button", { name: "H2S，支撑只放打印板，自动摆盘" }).count() === 0,
    "示例口令不应常驻占用输入区",
  );
  const exampleIdleBackground = await exampleTrigger.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  await exampleTrigger.hover();
  await page.waitForTimeout(180);
  assert(
    await exampleTrigger.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    ) === exampleIdleBackground,
    "示例按钮悬停时出现灰色背景闪烁",
  );
  assert(
    await page.getByRole("button", { name: "H2S，支撑只放打印板，自动摆盘" }).count() === 0,
    "示例按钮不应仅因鼠标悬停反复开合",
  );
  await exampleTrigger.click();
  await page.getByRole("button", { name: "H2S，支撑只放打印板，自动摆盘" }).waitFor();
  await page.mouse.move(240, 240);
  await page.waitForTimeout(180);
  assert(
    await page.getByRole("button", { name: "H2S，支撑只放打印板，自动摆盘" }).isVisible(),
    "点击打开的示例在鼠标移开后不应自动消失",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "H2S，支撑只放打印板，自动摆盘" }).waitFor({
    state: "detached",
  });
  assert(
    await page.locator('.command-panel input[type="file"]').getAttribute("tabindex") === "-1",
    "隐藏的图片文件输入框不应进入键盘 Tab 顺序",
  );
  await page.keyboard.press("Tab");
  const printerFocus = await page.getByLabel("打印机").evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focused: document.activeElement === element,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
    };
  });
  assert(
    printerFocus.focused
      && printerFocus.outlineStyle === "solid"
      && printerFocus.outlineWidth === "2px",
    `打印机下拉框缺少可见键盘焦点：${JSON.stringify(printerFocus)}`,
  );
  const helpTrigger = page.getByRole("button", { name: "一句话修改参数说明" });
  await helpTrigger.hover();
  await page.getByRole("tooltip").waitFor();

  const workspaceRail = page.locator(".workspace-rail");
  await workspaceRail.hover();
  await page.mouse.wheel(0, 420);
  await page.waitForTimeout(35);
  const scrollDuringAnimation = await workspaceRail.evaluate((element) => element.scrollTop);
  await page.waitForTimeout(220);
  const scrollAfterAnimation = await workspaceRail.evaluate((element) => element.scrollTop);
  assert(
    scrollDuringAnimation > 0 && scrollAfterAnimation >= scrollDuringAnimation,
    `左侧工作栏滚轮没有平滑跟随：${scrollDuringAnimation} -> ${scrollAfterAnimation}`,
  );
  await workspaceRail.evaluate((element) => { element.scrollTop = 0; });

  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.getByRole("menuitem", { name: /新建项目/ }).waitFor();
  await page.getByRole("menuitem", { name: /打开模型/ }).waitFor();
  const headerBackground = await page.locator(".app-header").evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  assert(
    headerBackground === "rgb(52, 56, 61)",
    `顶部工具栏没有采用 Bambu 式深色底：${headerBackground}`,
  );
  for (const label of [
    "最近的项目",
    "保存项目",
    "项目另存为",
    "在文件夹中显示项目",
    "发布到 MakerWorld",
    "批量预设管理",
  ]) {
    await page.getByRole("menuitem", { name: new RegExp(label) }).waitFor();
  }
  await page.getByRole("menuitem", { name: /^导入/ }).hover();
  await page.getByRole("menuitem", { name: /模型文件/ }).waitFor();
  if (process.env.HEADER_MENU_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.HEADER_MENU_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "file-menu-desktop.png"),
      fullPage: true,
    });
  }
  await page.keyboard.press("Escape");

  const settingsIcon = page.getByRole("button", { name: "应用菜单" });
  await settingsIcon.hover();
  await page.mouse.down();
  await page.waitForTimeout(35);
  assert(
    await settingsIcon.evaluate((element) => getComputedStyle(element).transform !== "none"),
    "图标按下时没有缩放反馈",
  );
  await page.mouse.up();
  await page.getByRole("menuitem", { name: /偏好设置/ }).click();
  await page.getByRole("dialog", { name: "设置" }).waitFor();
  await page.getByRole("button", { name: "打开使用指引" }).click();
  await page.getByRole("heading", { name: "使用指引" }).waitFor();
  await page.getByRole("button", { name: "开始使用" }).click();
  await page.getByRole("heading", { name: "使用指引" }).waitFor({
    state: "detached",
  });
  await page.getByRole("button", { name: "应用菜单" }).click();
  await page.getByRole("menuitem", { name: /偏好设置/ }).click();
  await page.getByRole("dialog", { name: "设置" }).waitFor();
  if (publicUi) {
    assert(
      await page.getByRole("heading", { name: "AI 助手（可选）" }).count() === 0,
      "公开版不应显示 AI 助手设置",
    );
  } else {
  await page.getByRole("heading", { name: "AI 助手（可选）" }).waitFor();
  assert(
    await page.getByRole("switch", { name: "启用 AI 助手" }).isVisible()
      && await page.getByLabel("API 密钥").getAttribute("type") === "password",
    "AI 助手设置缺少启用开关或密钥保护输入",
  );
  await page.getByRole("button", { name: "保存并测试连接" }).click();
  await page.getByText("连接成功，用时 1 秒。").waitFor();
  assert(aiConfigSaves > 0, "AI 设置保存没有调用本机后端");
  if (process.env.AI_UI_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.AI_UI_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "ai-settings-desktop.png"),
      fullPage: true,
    });
  }
  }
  await page.getByRole("heading", { name: "打印习惯" }).waitFor();
  await page.getByRole("heading", { name: "使用数据" }).waitFor();
  await page.getByText("层高 = 0.12").waitFor();
  await page.getByText("薄层打印").waitFor();
  await page.getByText("本地日志测试").waitFor();
  assert(
    await page.getByText("账号", { exact: true }).count() === 0,
    "主程序不应再出现账号入口",
  );
  assert(
    await page.getByText("个人参数学习").count() === 0,
    "悬浮助手相关设置不应出现在软件端",
  );
  assert(
    await page.getByText("插件").count() === 0,
    "主程序本地日志窗口不应混入插件设置",
  );
  assert(clientLogEvents > 0, "界面操作没有写入本地日志");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "设置" }).waitFor({ state: "detached" });

  for (const viewport of [
    { width: 1440, height: 960 },
    { width: 1100, height: 820 },
    { width: 760, height: 1000 },
    { width: 440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(
        () => requestAnimationFrame(resolve),
      )),
    );
    const layout = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
    }));
    assert(
      layout.documentWidth <= layout.viewportWidth + 1
        && layout.bodyWidth <= layout.viewportWidth + 1,
      `${viewport.width}px 出现横向溢出：${JSON.stringify(layout)}`,
    );
  }

  await page.setViewportSize({ width: 1440, height: 960 });
  const actionButton = page.getByRole("button", {
    name: /^(生成排盘|开始切片|按此方案切片|按此方案生成工程)$/,
  });
  const buttonBox = await actionButton.boundingBox();
  assert(
    buttonBox
      && buttonBox.y + buttonBox.height <= 960
      && buttonBox.y < 120
      && buttonBox.x > 1000,
    `主操作按钮应固定在右上角：${JSON.stringify(buttonBox)}`,
  );

  const command = page.getByLabel("一句话参数和图片识别口令");
  assert(await command.inputValue() === "", "参数输入框初始应显示占位提示");
  assert(
    (await command.getAttribute("placeholder"))?.includes("说参数"),
    "参数输入框缺少初始说明",
  );
  assert(
    await page.getByLabel("支撑方式").inputValue() === "tree_plate",
    "支撑默认项没有保留树状支撑术语",
  );
  const printerSelect = page.getByLabel("打印机");
  assert(
    await printerSelect.evaluate(
      (element) => getComputedStyle(element).appearance === "none",
    ),
    "机型下拉框仍显示原生箭头",
  );
  assert(
    await printerSelect.locator("xpath=ancestor::label[1]").locator(":scope > svg").count() === 1,
    "机型选择应只保留一个箭头",
  );
  assert(
    (await page.getByLabel("支撑方式").locator("option").allTextContents())
      .includes("树状支撑（仅打印板生成）"),
    "支撑选项缺少原版全称",
  );
  await command.fill("填充改直线");
  assert(
    await page.getByLabel("填充图案").inputValue() === "lines",
    "一句话没有同步直线填充",
  );
  if (publicUi) {
    await command.fill("这个悬垂位置不太稳，帮我选个更稳妥的方案");
    await page.waitForTimeout(400);
    assert(
      await page.getByText("AI 建议", { exact: true }).count() === 0
        && aiAssistantCalls === 0,
      "公开版仍触发 AI 建议流程",
    );
  } else {
  await command.fill("这个悬垂位置不太稳，帮我选个更稳妥的方案");
  await page.getByText("AI 建议", { exact: true }).waitFor();
  assert(
    aiAssistantCalls === 1,
    `自然语言没有进入 AI 建议流程：${aiAssistantCalls}`,
  );
  if (process.env.AI_UI_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.AI_UI_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "ai-command-proposal.png"),
      fullPage: true,
    });
  }
  assert(
    await page.getByRole("spinbutton", { name: "层高 mm" }).inputValue() === "0.16",
    "AI 建议在用户确认前被自动应用",
  );
  await page.getByRole("button", { name: "应用建议" }).click();
  await page.getByText("已应用", { exact: true }).waitFor();
  assert(
    await page.getByRole("spinbutton", { name: "层高 mm" }).inputValue() === "0.12",
    "用户确认后 AI 建议没有应用到参数",
  );
  aiFailNext = true;
  await command.fill("这个悬垂边缘要不要换个更稳妥的处理方式");
  await page.getByText("这次没有拿到可靠建议").waitFor();
  assert(
    await page.getByRole("spinbutton", { name: "层高 mm" }).inputValue() === "0.12",
    "AI 服务失败时破坏了本地参数状态",
  );
  }
  await command.fill("H2S，层高 0.2，填充 35%，不要支撑，关闭自动排列");
  await page.getByText("已同步：层高 0.20 mm · 填充 35% · 不生成支撑").waitFor();
  assert(
    await page.getByRole("spinbutton", { name: "层高 mm" }).inputValue() === "0.20",
    "一句话层高没有即时同步",
  );
  assert(
    await page.getByRole("spinbutton", { name: "填充 %" }).inputValue() === "35",
    "一句话填充没有即时同步",
  );
  assert(
    await page.getByLabel("支撑方式").inputValue() === "off",
    "一句话支撑设置没有即时同步",
  );
  assert(
    await page.getByText("简单文件流程", { exact: true }).count() === 0,
    "工作台不应重复展示模式说明",
  );
  const toolboxDetails = page.locator("details.magic-toolbox");
  if (!await toolboxDetails.evaluate((element) => element.open)) {
    await toolboxDetails.locator(":scope > summary").click();
  }
  assert(
    await toolboxDetails.evaluate((element) => element.open),
    "妙妙工具箱没有展开",
  );
  await page.getByRole("switch", { name: "隐藏 Z 缝" }).waitFor();
  await page.getByRole("switch", { name: "顶面熨烫" }).waitFor();
  await page.getByRole("switch", { name: "增强平滑" }).waitFor();
  const hideSeamHelp = page
    .locator(".switch-row")
    .filter({ hasText: "隐藏 Z 缝" })
    .locator(".help-tip summary")
    .first();
  await hideSeamHelp.hover();
  await page
    .locator(".switch-row")
    .filter({ hasText: "隐藏 Z 缝" })
    .locator(".help-tip.is-visible > p")
    .filter({ hasText: "适合手办、摆件" })
    .waitFor();
  const helpGeometry = await page.evaluate(() => {
    const summary = document.querySelector(
      ".switch-row .help-tip summary",
    )?.getBoundingClientRect();
    const tooltip = document.querySelector(
      ".switch-row .help-tip > p",
    )?.getBoundingClientRect();
    const panel = document.querySelector(
      ".settings-panel",
    )?.getBoundingClientRect();
    return summary && tooltip && panel
      ? {
          summaryWidth: summary.width,
          summaryHeight: summary.height,
          tooltipLeft: tooltip.left,
          tooltipRight: tooltip.right,
          panelLeft: panel.left,
          panelRight: panel.right,
        }
      : null;
  });
  assert(
    helpGeometry
      && Math.abs(helpGeometry.summaryWidth - helpGeometry.summaryHeight) < 2,
    `帮助按钮被拉成了椭圆：${JSON.stringify(helpGeometry)}`,
  );
  assert(
    helpGeometry
      && helpGeometry.tooltipLeft >= helpGeometry.panelLeft
      && helpGeometry.tooltipRight <= helpGeometry.panelRight,
    `帮助说明被设置栏裁切：${JSON.stringify(helpGeometry)}`,
  );
  await page.mouse.move(40, 40);
  await page.waitForTimeout(220);
  assert(
    await page.locator(".switch-row").filter({ hasText: "隐藏 Z 缝" })
      .locator(".help-tip").evaluate((element) => !element.open),
    "帮助说明移开鼠标后没有自动收起",
  );
  await command.fill("隐藏 Z 缝，顶面熨烫，增强平滑");
  assert(
    await page.getByRole("switch", { name: "隐藏 Z 缝" }).getAttribute("aria-checked") === "true"
      && await page.getByRole("switch", { name: "顶面熨烫" }).getAttribute("aria-checked") === "true"
      && await page.getByRole("switch", { name: "增强平滑" }).getAttribute("aria-checked") === "true",
    "一句话参数没有同步到妙妙工具箱",
  );
  assert(
    await page.getByText("3 项启用").isVisible(),
    "妙妙工具箱没有显示启用数量",
  );

  await page.getByRole("button", { name: "切片工作台" }).click();
  await command.fill("PETG，高温板，克隆4个，最省空间，最少支撑");
  assert(
    !await page.locator("details.advanced-settings").evaluate((element) => element.open),
    "更多切片参数默认应收起，避免首屏过载",
  );
  await page.locator("details.advanced-settings > summary").click();
  assert(await page.getByLabel("耗材").inputValue() === "PETG", "一句话没有同步耗材");
  assert(
    await page.getByLabel("打印板").inputValue() === "High Temp Plate",
    "一句话没有同步打印板",
  );
  assert(
    await page.getByRole("spinbutton", { name: "克隆数量 个" }).inputValue() === "4",
    "一句话没有同步克隆数量",
  );
  assert(
    await page.getByLabel("交付方式").inputValue() === "3mf",
    "默认交付应为可编辑工程",
  );

  await page.route("http://127.0.0.1:4180/api/ocr", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      ok: true,
      text: "层高 0.24，填充 45%，不要支撑",
      note: "",
    }),
  }));
  await page.locator('input[accept="image/*"]').setInputFiles({
    name: "params.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z8ioAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await page.getByText("已识别 params.png").waitFor();
  assert(
    await page.getByRole("spinbutton", { name: "层高 mm" }).inputValue() === "0.24",
    "图片识别文字没有即时同步层高",
  );
  assert(
    await page.getByLabel("支撑方式").inputValue() === "off",
    "图片识别文字没有即时同步支撑",
  );

  await page.getByRole("heading", { name: "导入模型", exact: true }).waitFor();
  assert(await actionButton.isDisabled(), "清空模型后主操作仍可点击");
  await page.getByText("先导入简单文件，工作台会保留当前朝向直接切片").waitFor();
  await page.getByRole("button", { name: "没有文件？载入演示模型" }).click();
  assert(await actionButton.isDisabled(), "演示模型不应允许启动真实切片");
  await page.getByText("当前是演示任务").waitFor();

  await page.getByRole("button", { name: "清空" }).click();
  assert(uploadReleases > 0, "清空队列后没有释放上传缓存");
  await page.getByRole("button", { name: "切片工作台" }).click();
  const importInteractiveStarted = Date.now();
  const viewportCanvas = page.locator(".studio-viewport__canvas");
  const modelDrag = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(
      ["solid test\nendsolid test\n"],
      "bridge-test.stl",
      { type: "model/stl" },
    ));
    return transfer;
  });
  await viewportCanvas.dispatchEvent("dragenter", { dataTransfer: modelDrag });
  await page.getByText("松手导入模型").waitFor();
  await viewportCanvas.dispatchEvent("dragover", { dataTransfer: modelDrag });
  await viewportCanvas.dispatchEvent("drop", { dataTransfer: modelDrag });
  await page.getByText("已导入 1 个模型，可以开始切片").waitFor();
  await page.getByRole("heading", { name: "3D 快速预览" }).waitFor();
  assert(
    await page.locator(".settings-panel").evaluate((panel) => panel.scrollTop) === 0,
    "导入后参数栏没有回到顶部",
  );
  await page.getByText(
    realLayoutPreview
      ? `${realLayoutPreview.total_plates} 盘 · ${realLayoutPreview.total_items} 件`
      : "1 盘 · 12 件",
  ).waitFor();
  assert(
    await page.locator(".studio-viewport canvas").count() > 0,
    "导入模型后没有创建三维画布",
  );
  const firstInteractiveMs = Date.now() - importInteractiveStarted;
  if (!publicUi) {
  assert(
    firstInteractiveMs < 3000,
    `导入后首个可操作 3D 画面超过 3 秒：${firstInteractiveMs} ms`,
  );
  }
  assert(
    await page.getByRole("heading", { name: "颜色方案" }).count() === 0,
    "切片前不应出现颜色方案",
  );
  for (let attempt = 0; attempt < 20 && layoutPreviewCalls === 0; attempt += 1) {
    await page.waitForTimeout(100);
  }
  assert(layoutPreviewCalls > 0, "导入模型后没有请求快速俯视预览");
  const compactPlan = page.getByRole("button", { name: /最省空间/ });
  const fillPlan = page.getByRole("button", { name: /摆满/ });
  const originalPlan = page.getByRole("button", { name: /原布局/ });
  const supportPlan = page.getByRole("button", { name: /最少支撑/ });
  await compactPlan.waitFor();
  assert(
    await page.locator('.layout-plan-card[aria-pressed="true"]').count() === 1,
    "导入后应始终有一个摆盘方案被选中",
  );
  try {
    await page.waitForFunction(
      () => Number(
        document.querySelector(".studio-viewport__canvas")
          ?.getAttribute("data-rendered-items") || 0,
      ) > 0,
      undefined,
      { timeout: 5000 },
    );
  } catch (error) {
    const debug = await page.evaluate(() => ({
      renderedItems: document.querySelector(
        ".studio-viewport__canvas",
      )?.getAttribute("data-rendered-items"),
      canvases: document.querySelectorAll(".studio-viewport canvas").length,
      status: document.querySelector(".studio-viewport__mode")?.textContent,
    }));
    throw new Error(`初始三维网格未渲染：${JSON.stringify(debug)}`, {
      cause: error,
    });
  }
  await compactPlan.click();
  assert(
    await compactPlan.getAttribute("aria-pressed") === "true",
    "点击最省空间没有切换预览选择",
  );
  await page.waitForFunction(
    () => document.querySelector(".layout-plan-picker__heading")
      ?.textContent?.includes("已选：最省空间"),
    undefined,
    { timeout: 3000 },
  );
  await compactPlan.click();
  await page.waitForTimeout(120);
  assert(
    !(await page.locator(".studio-viewport__mode").innerText())
      .includes("计算布局"),
    "重复点击已选方案不应进入永久加载",
  );
  await fillPlan.click();
  const fillQuantityInput = page.getByRole("spinbutton", {
    name: "bridge-test.stl 打印数量",
  });
  for (
    let attempt = 0;
    attempt < 20 && await fillQuantityInput.inputValue() !== "4";
    attempt += 1
  ) {
    await page.waitForTimeout(100);
  }
  assert(
    await fillQuantityInput.inputValue() === "4",
    "选择摆满方案后没有按实际容量增加打印份数",
  );
  await page.waitForTimeout(120);
  assert(
    Number(
      await viewportCanvas.getAttribute("data-rendered-items"),
    ) > 0,
    "摆满后快速预览把已加载的模型网格清空了",
  );
  await originalPlan.click();
  await page.waitForTimeout(150);
  assert(
    await originalPlan.getAttribute("aria-pressed") === "true"
      && await page.locator(".studio-viewport canvas").count() > 0,
    "恢复原布局后模型从主画布消失",
  );
  await compactPlan.click();
  await page.waitForTimeout(150);
  assert(
    await compactPlan.getAttribute("aria-pressed") === "true"
      && await page.locator(".studio-viewport canvas").count() > 0,
    "方案往返切换后模型从主画布消失",
  );
  await supportPlan.click();
  assert(
    await supportPlan.getAttribute("aria-pressed") === "true"
      && await compactPlan.getAttribute("aria-pressed") === "false",
    "点击摆盘方案没有切换预览选择",
  );
  await page.waitForTimeout(700);
  const stablePreviewCalls = layoutPreviewCalls;
  const stableCandidateCalls = layoutCandidateCalls;
  await page.getByRole("spinbutton", { name: "层高 mm" }).fill("0.2");
  await page.waitForTimeout(500);
  assert(
    layoutPreviewCalls === stablePreviewCalls
      && layoutCandidateCalls === stableCandidateCalls,
    "调整层高不应让摆盘候选或三维预览重新计算",
  );
  if (process.env.LAYOUT_PREVIEW_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.LAYOUT_PREVIEW_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.waitForTimeout(400);
    await page.screenshot({
      path: path.join(screenshotDir, "fast-top-view-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 760, height: 1000 });
    await page.screenshot({
      path: path.join(screenshotDir, "fast-top-view-narrow.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  await page.getByRole("button", { name: "多色排盘" }).click();
  await page.locator('.layout-plan-card[aria-pressed="true"]', {
    hasText: "摆满",
  }).waitFor();
  await page.getByRole("button", { name: "切片工作台" }).click();
  await page.locator('.layout-plan-card[aria-pressed="true"]', {
    hasText: "最少支撑",
  }).waitFor();
  assert(
    await page.locator(".queue-item__preview img").count() === 1,
    "任务卡没有显示模型缩略图",
  );
  const viewLabel = page.locator(".studio-nav-widget__label");
  await page.getByRole("button", { name: "切换到俯视" }).click();
  await viewLabel.filter({ hasText: "顶部" }).waitFor();
  await page.getByRole("button", {
    name: "重置为等轴测视角并适配场景",
  }).click();
  await viewLabel.filter({ hasText: "等轴测" }).waitFor();
  if (!realLayoutPreview) {
    const quantityInput = page.getByRole("spinbutton", {
      name: "bridge-test.stl 打印数量",
    });
    await page.getByRole("button", { name: "铺满", exact: true }).click();
    assert(
      await quantityInput.inputValue() === "4",
      "铺满本盘没有按后端容量更新打印份数",
    );
  }
  const workbenchButton = page.getByRole("button", { name: "按此方案生成工程" });
  assert(!(await workbenchButton.isDisabled()), "真实模型导入后主操作仍不可用");
  await workbenchButton.click();
  await page.getByRole("button", { name: "停止生成" }).waitFor();
  assert(
    await page.getByRole("button", { name: "清空" }).isDisabled()
      && await page.getByRole("button", { name: "选择文件" }).isDisabled()
      && await page.getByLabel("打印机").isDisabled(),
    "切片运行中仍可修改队列或参数",
  );
  await page.getByText("切片完成，输出目录").waitFor({ timeout: 5000 });
  if (process.env.STUDIO_RESULT_SCREENSHOT_DIR) {
    const debugScreenshotDir = path.resolve(
      process.env.STUDIO_RESULT_SCREENSHOT_DIR,
    );
    fs.mkdirSync(debugScreenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(debugScreenshotDir, "slice-complete.png"),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "打开所在位置" }).waitFor();
  await page.getByRole("button", { name: /导出打印文件/ }).waitFor();
  assert(
    taskPolls >= 3,
    "遇到旧任务状态后没有继续等待当前任务",
  );
  assert(
    !resultFileTaskIds.includes("task-old"),
    `预览或导出读取了旧任务：${resultFileTaskIds.join(", ")}`,
  );
  assert(
    !gcodeTaskIds.includes("task-old"),
    `刀路预览读取了旧任务：${gcodeTaskIds.join(", ")}`,
  );
  await page.getByLabel("显示 Z 缝填缝").waitFor();
  const exportToggle = page.getByRole("button", { name: "选择导出内容" });
  await exportToggle.click();
  await page.getByRole("menuitemradio", { name: /可编辑工程/ }).waitFor();
  await page.getByRole("menuitemradio", { name: /可编辑工程/ }).click();
  await page.getByRole("button", { name: /导出可编辑工程/ }).waitFor();
  await exportToggle.click();
  await page.getByRole("menuitemradio", { name: /打印文件/ }).click();
  const exportButton = page.getByRole("button", { name: /导出打印文件/ });
  await exportButton.waitFor();
  const downloadPromise = page.waitForEvent("download");
  await exportButton.click();
  await downloadPromise;
  const exportNotice = page.getByRole("status").filter({ hasText: "已开始导出" });
  await exportNotice.waitFor();
  await exportNotice.waitFor({ state: "detached", timeout: 5000 });
  await page.getByRole("button", { name: "文件", exact: true }).click();
  await page.getByRole("menuitem", { name: /^导出/ }).hover();
  await page.getByRole("menuitem", { name: /打印文件/ }).waitFor();
  await page.getByRole("menuitem", { name: /可编辑工程/ }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "颜色方案" }).waitFor();
  if (process.env.STUDIO_DEBUG === "1") {
    await page.waitForTimeout(8_000);
    console.log("STUDIO RESULT\n" + await page.locator(".studio-viewport").innerText());
  }
  const toolpathLoadStarted = Date.now();
  const layerLabel = page.getByText(/^层 \d+ \/ \d+$/);
  await layerLabel.waitFor({ timeout: 45_000 });
  const toolpathReadyMs = Date.now() - toolpathLoadStarted;
  if (!publicUi) {
  assert(
    toolpathReadyMs < 7000,
    `导入到刀路可查看超过 7 秒：${toolpathReadyMs} ms`,
  );
  }
  await page.waitForFunction(() => {
    const preview = document.querySelector(".bambu-toolpath-preview");
    return Number(preview?.getAttribute("data-toolpath-segments") || 0) > 0;
  }, { timeout: 45_000 });
  const layerRequestBaseline = gcodeTaskIds.length;
  const layerChangeStarted = Date.now();
  await page.getByLabel("预览层").evaluate(async (element, targetLayer) => {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    const values = [
      0,
      Math.floor(targetLayer / 3),
      Math.floor(targetLayer * 2 / 3),
      targetLayer,
    ];
    for (const value of values) {
      setValue?.call(element, String(value));
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 14));
    }
  }, toolpathTargetLayer);
  await page.waitForFunction((targetLayer) => (
    document.querySelector(".bambu-toolpath-preview")
      ?.getAttribute("data-toolpath-layer")
      === String(targetLayer)
  ), toolpathTargetLayer, { timeout: 10_000 });
  const layerRequestsDuringDrag = gcodeTaskIds.length - layerRequestBaseline;
  assert(
    layerRequestsDuringDrag === 0,
    `GPU 常驻刀路仍在拖动时请求后端：${layerRequestsDuringDrag}`,
  );
  const layerFeedbackMs = Date.now() - layerChangeStarted;
  if (!publicUi) {
  assert(
    layerFeedbackMs < 150,
    `GPU 层范围切换超过 150 ms：${layerFeedbackMs} ms`,
  );
  }
  const currentSeamCount = Number(
    await page.locator(".bambu-toolpath-preview").getAttribute(
      "data-toolpath-seams-visible",
    ),
  );
  if (realToolpathPreview) {
    assert(
      Number.isFinite(currentSeamCount)
        && currentSeamCount === expectedVisibleSeams,
      "累计 Z 缝填缝数量不可用",
    );
  } else {
    assert(
      currentSeamCount === expectedVisibleSeams,
      "累计 Z 缝填缝数量与层号数据不一致",
    );
  }
  if (process.env.STUDIO_DEBUG === "1") {
    console.log("BAMBU TOOLPATH", await page.locator(".bambu-toolpath-preview").evaluate(
      (element) => ({
        layer: element.getAttribute("data-toolpath-layer"),
        segments: element.getAttribute("data-toolpath-segments"),
      }),
    ));
  }
  const layerSliderBox = await page.getByLabel("预览层").boundingBox();
  assert(
    layerSliderBox
      && layerSliderBox.height > layerSliderBox.width * 3
      && layerSliderBox.x > 900,
    `层滑杆应位于视口右侧并纵向排列：${JSON.stringify(layerSliderBox)}`,
  );
  const layerControlStyle = await page.locator(".studio-layer-control").evaluate(
    (element) => {
      const style = getComputedStyle(element);
      const slider = element.querySelector('input[type="range"]');
      return {
        backgroundColor: style.backgroundColor,
        borderWidth: style.borderWidth,
        boxShadow: style.boxShadow,
        backdropFilter: style.backdropFilter,
        sliderWidth: slider?.getBoundingClientRect().width ?? 0,
      };
    },
  );
  assert(
    layerControlStyle.backgroundColor === "rgba(0, 0, 0, 0)"
      && layerControlStyle.borderWidth === "0px"
      && layerControlStyle.boxShadow === "none"
      && ["none", ""].includes(layerControlStyle.backdropFilter)
      && layerControlStyle.sliderWidth <= 24,
    `层滑杆仍带背景块或边框：${JSON.stringify(layerControlStyle)}`,
  );
  await page.waitForFunction(() => (
    document.querySelector(".studio-viewport__canvas canvas")
      ?.getAttribute("data-middle-mouse") === "pan"
  ));
  const screenshotDir = path.resolve(
    process.env.STUDIO_RESULT_SCREENSHOT_DIR
      || path.join(root, "test-output-visual-acceptance"),
  );
  fs.mkdirSync(screenshotDir, { recursive: true });
  await page.waitForTimeout(800);
  const screenshotPath = path.join(screenshotDir, "slice-result-desktop.png");
  const viewportScreenshotPath = path.join(
    screenshotDir,
    "slice-result-viewport.png",
  );
  await page.screenshot({
    path: screenshotPath,
    fullPage: true,
  });
  await page.locator(".bambu-toolpath-preview").screenshot({
    path: viewportScreenshotPath,
  });
  const visualArgs = [
    "tools/run-python.mjs",
    "tests/visual-acceptance.py",
    "--screenshot",
    viewportScreenshotPath,
  ];
  visualArgs.push(
    "--expected-seams",
    String(expectedVisibleSeams),
  );
  const visualCheck = spawnSync(process.execPath, visualArgs, {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  assert(
    visualCheck.status === 0,
    `3D 预览像素验收失败：${viewportScreenshotPath}`,
  );
  await page.getByRole("button", { name: "准备", exact: true }).click();
  await page.getByRole("heading", { name: "排盘参数", exact: true }).waitFor();
  assert(
    await page.getByRole("heading", { name: "颜色方案" }).count() === 0,
    "回到准备页后仍显示切片结果面板",
  );
  await page.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("heading", { name: "颜色方案" }).waitFor();
  await page.getByRole("heading", { name: "全部盘" }).waitFor();
  assert(
    await page.locator(".slice-plate-row").filter({ hasText: "盘 2" })
      .getByText("1.50 h", { exact: true }).isVisible(),
    "切片结果没有展示 Orca 逐盘统计",
  );
  assert(taskPolls >= 2, "切片任务没有进入状态轮询");

  assert(
    await page.getByRole("button", { name: "多色排盘" }).count() === 1,
    "应显示多色排盘入口",
  );
  await page.getByRole("button", { name: "多色排盘" }).click();
  await page.getByRole("heading", { name: "3D 快速预览" }).waitFor();
  if (publicUi) {
    assert(
      await page.getByRole("button", { name: "手办模式" }).count() === 0,
      "公开版不应显示手办模式入口",
    );
  } else {
    assert(
      await page.getByRole("button", { name: "手办模式" }).count() === 1,
      "研发版应显示手办模式入口",
    );
    await page.getByRole("button", { name: "手办模式" }).click();
    await page.getByRole("region", { name: "添加模型" }).waitFor();
    await page.getByRole("heading", { name: "3D 快速预览" }).waitFor();
    await page.getByText("手办稳定朝向").waitFor();
    await page.getByRole("button", { name: "生成手办切片" }).waitFor();
    await page.locator("details.magic-toolbox > summary").click();
    assert(
      await page.getByRole("switch", { name: "隐藏 Z 缝" }).getAttribute("aria-checked") === "true",
      "进入手办模式应自动启用隐藏 Z 缝",
    );
  }

  await page.getByRole("button", { name: "批量切片" }).click();
  await page.getByRole("heading", { name: "多文件合盘排布" }).waitFor();
  await page.getByRole("heading", { name: "3D 快速预览" }).waitFor();
  assert(
    await page.getByText("切片后：.gcode.3mf / 通用.3mf", { exact: true }).isVisible(),
    "批量合盘没有明确标注切片后的双输出",
  );
  assert(
    await page.getByLabel("打印机", { exact: true }).count() === 1
      && await page.getByLabel("打印板", { exact: true }).count() === 1,
    "打印机与打印板必须使用两个独立选择框",
  );
  assert(
    await page.getByLabel("打印机与打印板", { exact: true }).count() === 0,
    "批量切片不应继续提供合并的打印机与打印板选择框",
  );
  await page.getByRole("button", { name: "清空" }).click();
  if (process.env.BATCH_UI_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.BATCH_UI_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "batch-ui-refined-empty.png"),
      fullPage: true,
    });
  }
  await page.locator('.batch-drop input[accept=".stl,.3mf,.step,.stp"]').first().setInputFiles({
    name: "farm-a.stl",
    mimeType: "model/stl",
    buffer: Buffer.from("solid test\nendsolid test\n"),
  });
  await page.getByText("1 个文件已导入").waitFor();
  await page.getByRole("spinbutton", { name: "farm-a.stl 打印数量" }).fill("3");
  assert(
    await page.getByRole("spinbutton", { name: "farm-a.stl 打印数量" }).inputValue() === "3",
    "文件数量没有更新",
  );
  const batchStats = await page
    .locator(".batch-merge-summary__stats > span")
    .allTextContents();
  assert(
    batchStats[1]?.includes("3") && batchStats[2]?.includes("3"),
    `合盘份数或展开零件汇总错误：${JSON.stringify(batchStats)}`,
  );
  for (const viewport of [
    { width: 1440, height: 960 },
    { width: 900, height: 900 },
    { width: 600, height: 1000 },
    { width: 420, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(
      () => requestAnimationFrame(resolve),
    )));
    const layout = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      summaryWidth: document.querySelector(".batch-merge-summary")?.getBoundingClientRect().width,
      buttonWidth: document.querySelector(".batch-merge-summary .button")?.getBoundingClientRect().width,
    }));
    assert(
      layout.documentWidth <= layout.viewportWidth + 1,
      `${viewport.width}px 批量工作台出现横向溢出：${JSON.stringify(layout)}`,
    );
    assert(
      layout.summaryWidth && layout.buttonWidth && layout.buttonWidth <= layout.summaryWidth,
      `${viewport.width}px 合盘主按钮超出汇总区：${JSON.stringify(layout)}`,
    );
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  if (process.env.BATCH_UI_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.BATCH_UI_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "batch-ui-refined-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 600, height: 1000 });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(
      () => requestAnimationFrame(resolve),
    )));
    await page.screenshot({
      path: path.join(screenshotDir, "batch-ui-refined-narrow.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1440, height: 960 });
  }
  await page.getByRole("button", { name: "开始切片" }).waitFor();
  await page.getByRole("button", { name: "从队列移除 farm-a.stl" }).click();
  await page.getByText("选择或拖入模型文件").waitFor();
  await page.locator('.batch-drop input[accept=".stl,.3mf,.step,.stp"]').first().setInputFiles({
    name: "farm-a.stl",
    mimeType: "model/stl",
    buffer: Buffer.from("solid test\nendsolid test\n"),
  });
  await page.getByText("1 个文件已导入").waitFor();
  await page.getByRole("button", { name: "切片工作台" }).click();
  assert(
    await page.getByRole("button", { name: "打开悬浮窗助手" }).count() === 0,
    "公开版不应显示悬浮助手入口",
  );

  await page.getByRole("button", { name: "清空" }).click();
  await page.locator('.import-panel input[accept=".stl,.3mf,.step,.stp"]').setInputFiles({
    name: "embedded-settings.3mf",
    mimeType: "model/3mf",
    buffer: Buffer.from("test"),
  });
  await page.getByRole("heading", { name: "这些参数听谁的？" }).waitFor();
  await page.getByText("0.2 mm", { exact: true }).first().waitFor();
  await page.getByText("逐项选择", { exact: true }).click();
  await page.locator(".import-custom-row").first().click();
  await page.getByText("本次覆盖 1 项参数", { exact: true }).waitFor();
  await page.getByRole("button", { name: "按此参数导入" }).click();
  await page.getByText("覆盖 1 项", { exact: true }).waitFor();
  await page.getByLabel("填充图案").selectOption("gyroid");
  await page.getByText("覆盖 2 项", { exact: true }).waitFor();

  const widget = await browser.newPage({ viewport: { width: 380, height: 620 } });
  await widget.goto("http://127.0.0.1:4177/?widget=assistant", {
    waitUntil: "networkidle",
  });
  await widget.evaluate(() => document.fonts.ready);
  await widget.getByRole("button", { name: "切片工作台" }).waitFor();
  assert(
    await widget.getByText("拓竹悬浮助手").count() === 0,
    "公开版不能通过页面参数打开悬浮助手",
  );
  await widget.close();

  onboardingStatus = "first_install";
  onboardingAckCalls = 0;
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("heading", {
    name: "把模型变成 Bambu 能用的文件",
  }).waitFor();
  const onboarding = page.getByRole("dialog", {
    name: "把模型变成 Bambu 能用的文件",
  });
  await onboarding.getByText("导入、看俯视、按需调整、生成结果").waitFor();
  await onboarding.getByText("导入模型", { exact: true }).waitFor();
  await onboarding.getByText("先看快速俯视", { exact: true }).waitFor();
  if (process.env.ONBOARDING_SCREENSHOT_DIR) {
    const screenshotDir = path.resolve(process.env.ONBOARDING_SCREENSHOT_DIR);
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({
      path: path.join(screenshotDir, "onboarding-first-install.png"),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "开始使用" }).click();
  await page.getByRole("heading", {
    name: "把模型变成 Bambu 能用的文件",
  }).waitFor({ state: "detached" });
  assert(onboardingAckCalls === 1, "首次安装指引没有持久化确认版本");

  console.log(
    publicUi
      ? "UI 冒烟测试通过：公开模式、多色入口、真实任务桥接、参数和 OCR"
      : "UI 冒烟测试通过：研发模式、真实任务桥接、参数和 OCR",
  );
} finally {
  await browser.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
