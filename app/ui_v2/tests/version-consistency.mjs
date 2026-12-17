import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) =>
  fs.readFileSync(path.join(root, relativePath), "utf8");
const readJson = (relativePath) => JSON.parse(read(relativePath));

const failures = [];
const version = read("version.txt").trim();
const pkg = readJson("package.json");
const lock = readJson("package-lock.json");
const versionMatch = version.match(
  /^(\d+)\.(\d+)\.(\d+)(?:-(?:dev|beta)\.(\d+))?$/,
);
const numericVersion = versionMatch
  ? `${versionMatch[1]}.${versionMatch[2]}.${versionMatch[3]}.${versionMatch[4] || "1"}`
  : "";

function expectEqual(label, actual, expected = version) {
  if (actual !== expected) {
    failures.push(`${label}: expected ${expected}, got ${actual || "<missing>"}`);
  }
}

function expectMatch(label, source, pattern, expected = version) {
  const match = source.match(pattern);
  expectEqual(label, match?.[1]?.trim(), expected);
}

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  failures.push(`version.txt: invalid version ${version || "<empty>"}`);
}

expectEqual("package.json version", pkg.version);
expectEqual("package-lock.json version", lock.version);
expectEqual("package-lock.json root package version", lock.packages?.[""]?.version);
expectMatch(
  "README title",
  read("README.md"),
  /^# 打印农场助手\s+([^\r\n]+)$/m,
);
expectMatch(
  "service.py fallback",
  read("service.py"),
  /return value or "([^"]+)"/,
);
expectMatch(
  "orca_mcp.py client version",
  read("orca_mcp.py"),
  /^CLIENT_VERSION = "([^"]+)"/m,
);
expectMatch(
  "AppHeader fallback",
  read("src/components/AppHeader.tsx"),
  /VITE_APP_VERSION\?\.trim\(\) \|\| "([^"]+)"/,
);
expectMatch(
  "onboarding fallback",
  read("src/App.tsx"),
  /onboardingState\?\.current_version \|\| "([^"]+)"/,
);
for (const relativePath of ["version_info_v2.txt", "version_info_setup_v2.txt"]) {
  const source = read(relativePath);
  expectMatch(
    `${relativePath} fixed file version`,
    source,
    /filevers=\(([^)]+)\)/,
    numericVersion.replaceAll(".", ", "),
  );
  expectMatch(
    `${relativePath} fixed product version`,
    source,
    /prodvers=\(([^)]+)\)/,
    numericVersion.replaceAll(".", ", "),
  );
  expectMatch(
    `${relativePath} string file version`,
    source,
    /StringStruct\('FileVersion', '([^']+)'\)/,
    numericVersion,
  );
  expectMatch(
    `${relativePath} string product version`,
    source,
    /StringStruct\('ProductVersion', '([^']+)'\)/,
  );
}

if (failures.length) {
  console.error("VERSION CONSISTENCY");
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}

console.log(`版本一致性检查通过：${version}`);
