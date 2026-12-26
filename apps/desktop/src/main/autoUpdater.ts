import { app, BrowserWindow } from 'electron'
import { execFile, spawn } from 'child_process'
import { accessSync, constants, createWriteStream, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { promisify } from 'util'

const execFileAsync = promisify(execFile)

export interface AutoUpdateProgress {
  stage: 'DOWNLOADING' | 'VERIFYING' | 'INSTALLING' | 'ERROR'
  percent: number
  bytesLoaded: number
  bytesTotal: number
  message: string
}

function resolveInstallTargetApp(): string {
  // Prefer canonical /Applications/OpenTerminal.app so there is NEVER a duplicate in Applications
  const systemApps = '/Applications'
  try {
    accessSync(systemApps, constants.W_OK)
    return join(systemApps, 'OpenTerminal.app')
  } catch {
    const userApps = join(app.getPath('home'), 'Applications')
    mkdirSync(userApps, { recursive: true })
    return join(userApps, 'OpenTerminal.app')
  }
}

function emitProgress(win: BrowserWindow | null, payload: AutoUpdateProgress): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send('terminal:update-progress', payload)
  }
}

export async function downloadAndReplaceMacApp(
  downloadUrl: string,
  senderWin: BrowserWindow | null,
  onStopSidecar: () => void
): Promise<{ started: boolean; targetApp: string }> {
  if (process.platform !== 'darwin') {
    throw new Error('1-Click automatic .dmg replacement is currently supported on macOS.')
  }
  const cleanUrl = (downloadUrl || '').trim()
  if (!/^https:\/\/[^\s"'`]+$/i.test(cleanUrl)) {
    throw new Error('Invalid update download URL (must be HTTPS).')
  }

  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const dmgPath = join(tmpdir(), `openterminal-update-${stamp}.dmg`)
  const mountDir = join(tmpdir(), `openterminal-mount-${stamp}`)
  const scriptPath = join(tmpdir(), `openterminal-apply-${stamp}.sh`)
  const targetApp = resolveInstallTargetApp()

  try {
    emitProgress(senderWin, {
      stage: 'DOWNLOADING',
      percent: 0,
      bytesLoaded: 0,
      bytesTotal: 0,
      message: 'Connecting to GitHub Release...'
    })

    const res = await fetch(cleanUrl, { redirect: 'follow' })
    if (!res.ok || !res.body) {
      throw new Error(`Download failed (HTTP ${res.status}). Check your GitHub Release asset.`)
    }

    const bytesTotal = Number(res.headers.get('content-length') || '0')
    let bytesLoaded = 0
    let lastEmitTs = 0

    const ws = createWriteStream(dmgPath, { mode: 0o600 })
    const reader = res.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength > 0) {
          bytesLoaded += value.byteLength
          if (!ws.write(Buffer.from(value))) {
            await new Promise<void>((resolve) => ws.once('drain', resolve))
          }
          const now = Date.now()
          if (now - lastEmitTs >= 180) {
            lastEmitTs = now
            const pct = bytesTotal > 0 ? Math.min(99, Math.round((bytesLoaded / bytesTotal) * 100)) : 0
            const loadedMb = (bytesLoaded / (1024 * 1024)).toFixed(1)
            const totalMb = bytesTotal > 0 ? (bytesTotal / (1024 * 1024)).toFixed(1) : '?'
            emitProgress(senderWin, {
              stage: 'DOWNLOADING',
              percent: pct,
              bytesLoaded,
              bytesTotal,
              message: `Downloading OpenTerminal-arm64.dmg (${loadedMb} / ${totalMb} MB)...`
            })
          }
        }
      }
    } finally {
      await new Promise<void>((resolve, reject) => {
        ws.on('finish', resolve)
        ws.on('error', reject)
        ws.end()
      })
    }

    // Sanity check: real self-contained OpenTerminal DMG is ~250-350 MB (never a tiny 404 HTML page)
    if (bytesLoaded < 50 * 1024 * 1024) {
      throw new Error(`Downloaded file was too small (${(bytesLoaded / (1024 * 1024)).toFixed(1)} MB) — aborting safely.`)
    }

    emitProgress(senderWin, {
      stage: 'VERIFYING',
      percent: 100,
      bytesLoaded,
      bytesTotal: bytesTotal || bytesLoaded,
      message: 'Mounting & verifying OpenTerminal.app bundle...'
    })

    mkdirSync(mountDir, { recursive: true })
    await execFileAsync('/usr/bin/hdiutil', [
      'attach',
      dmgPath,
      '-nobrowse',
      '-readonly',
      '-quiet',
      '-mountpoint',
      mountDir
    ])

    const sourceApp = join(mountDir, 'OpenTerminal.app')
    const sourceExe = join(sourceApp, 'Contents', 'MacOS', 'OpenTerminal')
    if (!existsSync(sourceExe)) {
      await execFileAsync('/usr/bin/hdiutil', ['detach', mountDir, '-quiet', '-force']).catch(() => {})
      throw new Error('Mounted DMG did not contain a valid OpenTerminal.app bundle.')
    }

    emitProgress(senderWin, {
      stage: 'INSTALLING',
      percent: 100,
      bytesLoaded,
      bytesTotal: bytesTotal || bytesLoaded,
      message: `Replacing ${targetApp} and relaunching OpenTerminal...`
    })

    // Write detached atomic replacement script.
    // IMPORTANT: Stage inside a hidden `.noindex` directory while preserving the `.app` extension
    // so macOS Spotlight NEVER crawls into Contents/Frameworks and indexes Electron Helper apps.
    const targetDir = dirname(targetApp)
    const stageRoot = join(targetDir, `.openterminal-update-${stamp}.noindex`)
    const stagedNew = join(stageRoot, 'OpenTerminal.app')
    const backupOld = join(stageRoot, 'OpenTerminal-backup.app')

    const scriptBody = `#!/bin/bash
set -euo pipefail
OLD_PID="$1"
MOUNT_DIR="$2"
SRC_APP="$3"
TARGET_APP="$4"
STAGE_ROOT="$5"
STAGED_NEW="$6"
BACKUP_OLD="$7"
DMG_PATH="$8"
SELF_SCRIPT="$9"

cleanup() {
  /usr/bin/hdiutil detach "$MOUNT_DIR" -quiet -force >/dev/null 2>&1 || true
  /bin/rm -rf "$STAGE_ROOT" "$MOUNT_DIR" "$DMG_PATH" "$SELF_SCRIPT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Wait up to 15s for the current Electron app to finish quitting
for _ in $(seq 1 50); do
  if ! kill -0 "$OLD_PID" 2>/dev/null; then
    break
  fi
  sleep 0.3
done

/bin/rm -rf "$STAGE_ROOT"
/bin/mkdir -p "$STAGE_ROOT"
/usr/bin/touch "$STAGE_ROOT/.metadata_never_index" >/dev/null 2>&1 || true
/usr/bin/ditto "$SRC_APP" "$STAGED_NEW"

if [ -d "$TARGET_APP" ]; then
  /bin/mv "$TARGET_APP" "$BACKUP_OLD"
fi
/bin/mv "$STAGED_NEW" "$TARGET_APP"
/bin/rm -rf "$STAGE_ROOT"
/usr/bin/xattr -cr "$TARGET_APP" >/dev/null 2>&1 || true
/usr/bin/touch "$TARGET_APP" >/dev/null 2>&1 || true

# Detach DMG before relaunching cleanly
/usr/bin/hdiutil detach "$MOUNT_DIR" -quiet -force >/dev/null 2>&1 || true
sleep 0.4
/usr/bin/open -n "$TARGET_APP" >/dev/null 2>&1 || true
`
    writeFileSync(scriptPath, scriptBody, { mode: 0o700 })

    // Stop embedded Python sidecar before handing off to detached replacer script
    onStopSidecar()

    const child = spawn(
      '/bin/bash',
      [
        scriptPath,
        String(process.pid),
        mountDir,
        sourceApp,
        targetApp,
        stageRoot,
        stagedNew,
        backupOld,
        dmgPath,
        scriptPath
      ],
      {
        detached: true,
        stdio: 'ignore'
      }
    )
    child.unref()

    // Quit cleanly so the detached script replaces /Applications/OpenTerminal.app and relaunches
    setTimeout(() => {
      app.quit()
    }, 350)

    return { started: true, targetApp }
  } catch (err) {
    // Clean up temp artifacts safely if anything failed before hand-off
    await execFileAsync('/usr/bin/hdiutil', ['detach', mountDir, '-quiet', '-force']).catch(() => {})
    try {
      if (existsSync(dmgPath)) unlinkSync(dmgPath)
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : 'Auto-update installation failed.'
    emitProgress(senderWin, {
      stage: 'ERROR',
      percent: 0,
      bytesLoaded: 0,
      bytesTotal: 0,
      message: msg
    })
    throw err
  }
}
