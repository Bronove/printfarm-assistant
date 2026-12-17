# Release Checklist

## Before pushing

1. Confirm the public repository is `Bronove/printfarm-assistant`.
2. Run the public-source checks from `app/ui_v2`:

   ```powershell
   npm ci
   npm run build
   $env:PRINTFARM_PYTHON = "D:\python\python.exe"
   npm run test:core
   npm run test:backend
   npm run test:quality
   npm run test:ui
   .\protected_core.exe version
   Get-FileHash .\protected_core.exe -Algorithm SHA256
   ```

3. Confirm `protected_core.exe version` reports `2.0.0 / printfarm-layout/2`
   and the layout, fill-plan, packing and multicolor capabilities.
4. Manually test silhouette fill, multicolor planning and the 3D workbench on
   the target host. Automated Codex runs must not be treated as a substitute
   for this host check.
5. Confirm that a missing, modified or old `protected_core.exe` is rejected,
   and that layout optimization fails closed without a plaintext fallback.
6. Verify the public assembly contains only the layout/packing IPC stubs and
   no original search implementation, cache/pattern tables or packing code.
7. Build the installer, then verify silent install, upgrade, uninstall,
   `public_edition.flag`, `protected_core.exe` and its SHA-256.
8. Confirm no model, log, user configuration, API key, token, or password is
   present in the Git diff.
9. Review `NOTICE.md`, `THIRD_PARTY_NOTICES.md`, and the GPL text.
10. Commit and push `main`. Wait for GitHub Actions and Pages to become green.
    Do not create or move a release tag before both are green.

## Tag and release

```powershell
git add .
git commit -m "Release PrintFarm Assistant 1.7.0-beta.1"
git push origin main
```

Wait for CI and Pages to pass, then:

```powershell
git tag -a v1.7.0-beta.1 -m "PrintFarm Assistant 1.7.0-beta.1"
git push origin v1.7.0-beta.1
```

Create a GitHub Draft Release for tag `v1.7.0-beta.1` and attach:

- `PrintFarmAssistant-v1.7.0-beta.1-win64-setup.exe`
- `SHA256SUMS.txt`
- `COMPONENT-SHA256SUMS.txt`
- `PrintFarmAssistant-1.7.0-beta.1.spdx.json`
- `RELEASE_NOTES_1.7.0-beta.1.md`
- `MIT-LICENSE.txt`
- `GPL-2.0.txt`
- `THIRD_PARTY_NOTICES.md`

The local release bundle is:

```text
C:\Users\bronove\Documents\ChatGPT\打印农场\ui_v2\release\1.7.0-beta.1
```

## After publication

1. Download the release asset again and verify its SHA-256.
2. Test a clean install from the downloaded file, not the build folder.
3. Mark the release as a pre-release while `1.7.0-beta.1` remains the app version.
4. Keep the GitHub token and any API keys out of issue reports and logs.
