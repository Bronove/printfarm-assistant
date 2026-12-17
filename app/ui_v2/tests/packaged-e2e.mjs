import { execFile, execFileSync, spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

const root = path.resolve(import.meta.dirname, "..");
const expectedVersion = fs.readFileSync(
  path.join(root, "version.txt"),
  "utf8",
).trim();
const publicEdition = fs.existsSync(path.join(root, "public_edition.flag"))
  || process.env.PRINTFARM_PUBLIC_EDITION === "1";
const exe = path.resolve(
  process.env.TUOZHU_E2E_EXE
    || path.join(root, "dist_v2", "PrintFarmAssistant", "PrintFarmAssistant.exe"),
);
let model = path.resolve(
  root,
  "..",
  "test_files",
  "pure_probe",
  "_color_meshes",
  "slot_06.stl",
);
let fixtureDir = null;
if (!fs.existsSync(model)) {
  fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "printfarm-public-e2e-"));
  model = path.join(fixtureDir, "probe.stl");
  const vertices = [
    [0, 0, 0], [20, 0, 0], [0, 20, 0], [20, 20, 0],
    [0, 0, 10], [20, 0, 10], [0, 20, 10], [20, 20, 10],
  ];
  const triangles = [
    [0, 2, 1], [1, 2, 3], [4, 5, 6], [5, 7, 6],
    [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7],
    [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5],
  ];
  const facets = triangles.map(([a, b, c]) => (
    "  facet normal 0 0 0\n"
    + "    outer loop\n"
    + `      vertex ${vertices[a].join(" ")}\n`
    + `      vertex ${vertices[b].join(" ")}\n`
    + `      vertex ${vertices[c].join(" ")}\n`
    + "    endloop\n"
    + "  endfacet\n"
  )).join("");
  fs.writeFileSync(
    model,
    `solid printfarm_probe\n${facets}endsolid printfarm_probe\n`,
    "ascii",
  );
}
const stepModel = path.resolve(root, "..", "test_files", "block.stp");
const edgeCandidates = [
  path.join(process.env["PROGRAMFILES(X86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
  path.join(process.env.PROGRAMFILES ?? "", "Microsoft/Edge/Application/msedge.exe"),
  path.join(process.env.LOCALAPPDATA ?? "", "Microsoft/Edge/Application/msedge.exe"),
];
const executablePath = edgeCandidates.find((candidate) => fs.existsSync(candidate));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function inspectBundledOrcaWindows() {
  if (process.platform !== "win32") return { count: 0, visible: 0 };
  const root = `${path.dirname(exe).replaceAll("'", "''")}\\`;
  const script = [
    `$prefix=[IO.Path]::GetFullPath('${root}').TrimEnd('\\')+'\\';`,
    "$matches=@(Get-Process -Name orca-slicer -ErrorAction SilentlyContinue |",
    "Where-Object { $_.Path -and $_.Path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) });",
    "[pscustomobject]@{",
    "count=$matches.Count;",
    "visible=@($matches | Where-Object { $_.MainWindowHandle -ne 0 }).Count",
    "} | ConvertTo-Json -Compress",
  ].join(" ");
  const output = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-Command", script],
    { encoding: "utf8", windowsHide: true },
  ).trim();
  return JSON.parse(output);
}

async function waitForHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch("http://127.0.0.1:4180/api/health");
      const body = await response.json();
      if (response.ok && body.ok) return;
    } catch {
      // The server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("打包版本地服务启动超时");
}

async function stopProcessTree(pid) {
  if (!pid) return;
  await new Promise((resolve) => {
    execFile(
      "taskkill",
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true },
      () => resolve(),
    );
  });
}

async function removeWithRetry(target) {
  let lastError;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true });
      return;
    } catch (error) {
      lastError = error;
      if (error?.code !== "EBUSY" && error?.code !== "EPERM") throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw lastError;
}

assert(fs.existsSync(exe), `找不到打包版程序：${exe}`);
assert(
  fs.existsSync(path.join(path.dirname(exe), "_internal", "lxml")),
  "打包版缺少 3MF 接缝测量所需的 lxml 运行库",
);
assert(fs.existsSync(model), `找不到测试模型：${model}`);
assert(executablePath, "找不到 Microsoft Edge，无法运行桌面端真实路径测试");

try {
  const health = await fetch("http://127.0.0.1:4180/api/health").catch(() => null);
  if (health?.ok) {
    throw new Error("4180 端口已有拓竹助手在运行，请先关闭后再执行端到端测试");
  }
} catch (error) {
  if (error instanceof Error && error.message.includes("4180 端口")) throw error;
}

const outputDir = await mkdtemp(path.join(os.tmpdir(), "tuozhu-v2-e2e-"));
const dataDir = await mkdtemp(path.join(os.tmpdir(), "printfarm-data-e2e-"));
const keepArtifacts = process.env.KEEP_PACKAGED_E2E === "1";
const configPath = path.join(dataDir, "config.json");
const originalConfig = await readFile(configPath, "utf8").catch((error) => {
  if (error?.code === "ENOENT") return null;
  throw error;
});
const config = originalConfig
  ? JSON.parse(originalConfig)
  : {
      machine: "Bambu Lab H2S 0.4 nozzle",
      process: "0.20mm Standard @BBL X1C",
      filament: "Bambu PLA Basic @BBL H2S",
      bed: "Textured PEI Plate",
    };
config.machine = "Bambu Lab H2S 0.4 nozzle";
config.process = "0.20mm Standard @BBL X1C";
config.filament = "Bambu PLA Basic @BBL H2S";
config.bed = "Textured PEI Plate";
config.output_dir = outputDir;
config.output_mode = "gcode";
await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

let app;
let browser;
let aiProvider;
try {
  app = spawn(exe, [], {
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, PRINTFARM_DATA_DIR: dataDir },
  });
  await waitForHealth();
  const metaResponse = await fetch("http://127.0.0.1:4180/api/meta");
  const meta = await metaResponse.json();
  assert(
    metaResponse.ok && meta.version === expectedVersion,
    `打包版版本不一致：期望 ${expectedVersion}，实际 ${meta.version}`,
  );

  if (!publicEdition) {
  aiProvider = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const system = String(payload.messages?.[0]?.content || "");
      const content = system.includes("只回复 OK")
        ? "OK"
        : JSON.stringify({
            status: "proposal",
            reply: "建议先减少支撑与相邻零件的接触。",
            changes: { minSupport: true, supportMode: "tree_plate" },
            clarification: "",
            needsConfirmation: true,
          });
      const body = JSON.stringify({
        choices: [{ message: { content } }],
      });
      response.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
      });
      response.end(body);
    });
  });
  await new Promise((resolve) => aiProvider.listen(0, "127.0.0.1", resolve));
  const aiPort = aiProvider.address().port;
  const aiSecret = "sk-packaged-e2e-secret-123456";
  const aiConfigResponse = await fetch("http://127.0.0.1:4180/api/ai/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      enabled: true,
      baseUrl: `http://127.0.0.1:${aiPort}/v1`,
      model: "packaged-fake-model",
      timeoutSeconds: 5,
      apiKey: aiSecret,
    }),
  });
  const aiConfig = await aiConfigResponse.json();
  assert(
    aiConfigResponse.ok
      && aiConfig.configured
      && !JSON.stringify(aiConfig).includes(aiSecret),
    "安装版 AI 配置没有保存或泄露了密钥",
  );
  const aiTestResponse = await fetch("http://127.0.0.1:4180/api/ai/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const aiTest = await aiTestResponse.json();
  assert(
    aiTestResponse.ok && aiTest.ok && aiTest.reply === "OK",
    `安装版 AI 连接测试失败：${JSON.stringify(aiTest)}`,
  );
  const aiProposalResponse = await fetch(
    "http://127.0.0.1:4180/api/ai/assistant",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "边缘容易碰在一起，帮我选稳妥方案",
        settings: { infill: "15", supportMode: "tree_plate" },
        models: ["part.stl"],
        task: { status: "idle" },
      }),
    },
  );
  const aiProposal = await aiProposalResponse.json();
  assert(
    aiProposalResponse.ok
      && aiProposal.status === "proposal"
      && aiProposal.changes?.supportMode === "tree_plate"
      && aiProposal.changes?.minSupport === true
      && aiProposal.needsConfirmation === true
      && !JSON.stringify(aiProposal).includes(aiSecret),
    `安装版 AI 建议接口失败：${JSON.stringify(aiProposal)}`,
  );
  await fetch("http://127.0.0.1:4180/api/ai/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      enabled: false,
      baseUrl: `http://127.0.0.1:${aiPort}/v1`,
      model: "packaged-fake-model",
      timeoutSeconds: 5,
      clearApiKey: true,
    }),
  });
  } else {
    const publicAiResponse = await fetch("http://127.0.0.1:4180/api/ai/config");
    const publicAiPayload = await publicAiResponse.json();
    assert(
      publicAiResponse.status === 403
        && publicAiPayload.ok === false
        && String(publicAiPayload.error || "").includes("公开版"),
      `公开版仍暴露 AI 入口：${JSON.stringify(publicAiPayload)}`,
    );
  }

  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto("http://127.0.0.1:4180/", { waitUntil: "domcontentloaded" });
  const updateGuide = page.getByRole("button", { name: "知道啦，开始使用" });
  await updateGuide
    .waitFor({ state: "visible", timeout: 3_000 })
    .then(() => updateGuide.click())
    .catch(() => undefined);

  const modelInput = page.locator(
    '.import-panel input[type="file"][accept*=".stl"]',
  );
  await modelInput.setInputFiles(model);
  await page.getByText("已导入 1 个模型，可以开始切片。").waitFor({ timeout: 60_000 });
  let orcaWindows = { count: 0, visible: 0 };
  const orcaDeadline = Date.now() + 30_000;
  while (Date.now() < orcaDeadline) {
    orcaWindows = inspectBundledOrcaWindows();
    if (orcaWindows.count > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert(
    orcaWindows.count === 0,
    "导入阶段不应启动内置 Orca 引擎",
  );

  assert(
    !await page.locator("details.advanced-settings").evaluate((element) => element.open),
    "更多切片参数默认应收起",
  );
  await page.locator("details.advanced-settings > summary").click();
  assert(
    await page.getByLabel("交付方式").inputValue() === "3mf",
    "默认交付应为可编辑工程",
  );
  await page.getByLabel("交付方式").selectOption("gcode");

  await page.getByRole("button", { name: "按此方案切片" }).click();
  const firstDeadline = Date.now() + 300_000;
  let firstState = null;
  while (Date.now() < firstDeadline) {
    firstState = await fetch("http://127.0.0.1:4180/api/state")
      .then((response) => response.json())
      .catch(() => null);
    if (firstState?.task && !firstState.busy) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  if (firstState?.task?.status !== "done") {
    const failureShot = path.join(outputDir, "packaged-e2e-failure.png");
    await page.screenshot({ path: failureShot, fullPage: true }).catch(() => {});
    throw new Error(
      `打包版单片任务未完成：${JSON.stringify(firstState?.task || firstState)}`
      + `；截图：${failureShot}`,
    );
  }
  const slicingOrcaWindows = inspectBundledOrcaWindows();
  if (!publicEdition) {
  assert(
    slicingOrcaWindows.count > 0,
    "启动切片后没有启动内置 Orca 切片引擎",
  );
  assert(
    slicingOrcaWindows.visible === 0,
    `切片时内置 Orca 不应显示窗口，当前可见窗口数：${slicingOrcaWindows.visible}`,
  );
  assert(
    (firstState.task.logs || []).some((line) => (
      String(line).startsWith("ORCA|摆盘已居中")
    )),
    "原生 Orca 切片没有执行居中摆盘",
  );
  } else {
    assert(
      slicingOrcaWindows.count === 0,
      "公开源码构建不应携带内置 Orca 运行时",
    );
  }
  await page.getByText(/切片完成，输出目录：/).waitFor({ timeout: 10_000 });
  let artifacts = firstState?.task?.artifacts || {};
  const artifactDeadline = Date.now() + 20_000;
  while (Date.now() < artifactDeadline && !artifacts.editable) {
    const state = await fetch("http://127.0.0.1:4180/api/state")
      .then((response) => response.json())
      .catch(() => null);
    artifacts = state?.task?.artifacts || {};
    if (!artifacts.editable) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  assert(artifacts.gcode, "切片结果没有登记 .gcode.3mf");
  assert(artifacts.editable, "切片结果没有生成通用 .3mf");
  const taskId = firstState.task.id;
  for (const kind of ["gcode", "editable"]) {
    const response = await fetch(
      `http://127.0.0.1:4180/api/result-file?task=${taskId}&kind=${kind}`,
    );
    assert(response.ok, `无法下载${kind}结果`);
    const bytes = await response.arrayBuffer();
    assert(bytes.byteLength > 0, `${kind}结果为空`);
  }
  const toolpathResponse = await fetch(
    `http://127.0.0.1:4180/api/result-toolpath?task=${taskId}&plate=1&layer=-1`,
  );
  assert(toolpathResponse.ok, "打包版无法生成实际挤出刀路预览");
  const toolpathPayload = await toolpathResponse.json();
  assert(
    toolpathPayload.layerCount > 0
      && toolpathPayload.count > 0
      && toolpathPayload.positions?.length >= 6,
    `实际挤出刀路为空：${JSON.stringify(toolpathPayload).slice(0, 300)}`,
  );
  const bufferResponse = await fetch(
    `http://127.0.0.1:4180/api/result-toolpath-buffer?task=${taskId}&plate=1`,
  );
  assert(bufferResponse.ok, "打包版无法生成二进制 GPU 刀路");
  const toolpathBuffer = await bufferResponse.arrayBuffer();
  const toolpathView = new DataView(toolpathBuffer);
  assert(
    toolpathBuffer.byteLength >= 64
      && String.fromCharCode(
        toolpathView.getUint8(0),
        toolpathView.getUint8(1),
        toolpathView.getUint8(2),
        toolpathView.getUint8(3),
      ) === "PFTB"
      && toolpathView.getUint32(12, true) > 0
      && toolpathView.getUint32(8, true) > 0,
    "二进制 GPU 刀路头无效",
  );
  await page.getByRole("button", { name: /导出打印文件/ }).waitFor();
  await page.getByRole("button", { name: "选择导出内容" }).click();
  const editableExport = page.getByRole("menuitemradio", { name: /可编辑工程/ });
  await editableExport.waitFor();
  assert(
    !await editableExport.isDisabled(),
    "切片完成后可编辑工程导出仍然不可用",
  );
  await page.keyboard.press("Escape");
  await page.getByText(/^层 \d+ \/ \d+$/).waitFor({ timeout: 60_000 });
  assert(
    await page.locator(".studio-viewport canvas").count() > 0,
    "切片结果没有显示三维查看器",
  );

  let outputs = [];
  for (let attempt = 0; attempt < 30 && outputs.length === 0; attempt += 1) {
    outputs = (await readdir(outputDir)).filter(
      (name) => name.endsWith(".gcode.3mf"),
    );
    if (outputs.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  assert(outputs.length === 1, `预期生成 1 个 G-code 3MF，实际为 ${outputs.length} 个`);
  let editableOutputs = [];
  for (let attempt = 0; attempt < 30 && editableOutputs.length === 0; attempt += 1) {
    editableOutputs = (await readdir(outputDir)).filter(
      (name) => name.endsWith(".3mf") && !name.endsWith(".gcode.3mf"),
    );
    if (editableOutputs.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  assert(editableOutputs.length === 1, "没有从切片结果生成通用 3MF");
  const output = path.join(outputDir, outputs[0]);
  assert(fs.statSync(output).size > 0, "生成的 G-code 3MF 为空");
  const archiveEntries = execFileSync("tar", ["-tf", output], { encoding: "utf8" });
  assert(
    archiveEntries.includes("Metadata/plate_1.gcode"),
    "生成的 3MF 内没有 plate_1.gcode",
  );

  console.log(`打包版用户路径通过：${output}`);
  if (fs.existsSync(stepModel)) {
    await page.getByRole("button", { name: "清空" }).click();
    await page.locator(
      '.import-panel input[type="file"][accept*=".stl"]',
    ).setInputFiles(stepModel);
    await page.getByText("已导入 1 个模型，可以开始切片。").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "按此方案切片" }).click();

    const stepDeadline = Date.now() + 180_000;
    let stepOutputs = [];
    while (Date.now() < stepDeadline) {
      const state = await fetch("http://127.0.0.1:4180/api/state")
        .then((response) => response.json())
        .catch(() => null);
      stepOutputs = (await readdir(outputDir))
        .filter((name) => name.endsWith(".gcode.3mf"));
      if (stepOutputs.length >= 2 && !state?.busy) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert(stepOutputs.length >= 2, "打包版没有完成 STEP 到 G-code 3MF 的真实切片");
    const stepOutput = stepOutputs.find((name) => name !== outputs[0]);
    assert(stepOutput, "没有找到 STEP 切片生成的新输出");
    const stepArchive = execFileSync(
      "tar",
      ["-tf", path.join(outputDir, stepOutput)],
      { encoding: "utf8" },
    );
    assert(
      stepArchive.includes("Metadata/plate_1.gcode"),
      "STEP 切片生成的 3MF 内没有 plate_1.gcode",
    );
    const logs = await fetch("http://127.0.0.1:4180/api/logs")
      .then((response) => response.json());
    const workerStarts = (String(logs.text || "").match(
      /启动常驻切片工作进程/g,
    ) || []).length;
    assert(
      workerStarts === 1,
      `常驻切片工作进程没有复用，启动次数：${workerStarts}`,
    );
    console.log(`打包版 STEP 用户路径通过：${path.join(outputDir, stepOutput)}`);
  }
} finally {
  await browser?.close().catch(() => {});
  if (aiProvider) {
    await new Promise((resolve) => aiProvider.close(resolve));
  }
  await stopProcessTree(app?.pid);
  if (originalConfig === null) {
    await rm(configPath, { force: true });
  } else {
    await writeFile(configPath, originalConfig, "utf8");
  }
  if (keepArtifacts) {
    console.log(`保留打包测试目录：${outputDir}；${dataDir}`);
  } else {
    await removeWithRetry(outputDir);
    await removeWithRetry(dataDir);
    if (fixtureDir) await removeWithRetry(fixtureDir);
  }
}
