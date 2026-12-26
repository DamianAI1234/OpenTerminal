const { execFileSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const desktopRoot = path.resolve(__dirname, '..')
const electronDir = path.join(desktopRoot, 'node_modules', 'electron')
const distDir = path.join(electronDir, 'dist')
const pathTxt = path.join(electronDir, 'path.txt')
const platformRelExec = 'Electron.app/Contents/MacOS/Electron'

function hasValidElectronBinary() {
  if (!fs.existsSync(pathTxt)) return false
  const rel = fs.readFileSync(pathTxt, 'utf-8')
  if (!rel) return false
  return fs.existsSync(path.join(distDir, rel))
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.allocUnsafe(1024 * 1024)
  try {
    let bytesRead = 0
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

if (!hasValidElectronBinary()) {
  const pkg = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf-8'))
  const checksums = JSON.parse(fs.readFileSync(path.join(electronDir, 'checksums.json'), 'utf-8'))
  const version = pkg.version
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const zipName = `electron-v${version}-darwin-${arch}.zip`
  const expectedSha = checksums[zipName]
  const url = `https://github.com/electron/electron/releases/download/v${version}/${zipName}`

  const cacheDir = path.join(os.homedir(), '.cache', 'open-terminal-electron')
  fs.mkdirSync(cacheDir, { recursive: true })
  const zipPath = path.join(cacheDir, zipName)

  let needDownload = true
  if (fs.existsSync(zipPath) && expectedSha) {
    if (sha256File(zipPath) === expectedSha) {
      needDownload = false
    } else {
      fs.rmSync(zipPath, { force: true })
    }
  }

  if (needDownload) {
    console.log(`[OpenTerminal] Downloading ${zipName} via curl (bypassing Node 26 got@11 bug)...`)
    execFileSync('/usr/bin/curl', ['-fL', '--progress-bar', '-o', zipPath, url], {
      stdio: 'inherit'
    })
  }

  if (expectedSha) {
    const actualSha = sha256File(zipPath)
    if (actualSha !== expectedSha) {
      fs.rmSync(zipPath, { force: true })
      console.error(`[OpenTerminal] SHA-256 mismatch for ${zipName}: expected ${expectedSha}, got ${actualSha}`)
      process.exit(1)
    }
  }

  console.log('[OpenTerminal] Extracting Electron.app bundle...')
  fs.rmSync(distDir, { recursive: true, force: true })
  fs.mkdirSync(distDir, { recursive: true })

  execFileSync('/usr/bin/ditto', ['-x', '-k', zipPath, distDir], {
    stdio: 'inherit'
  })

  // Write exact relative path WITHOUT trailing newline (required by electron-vite)
  fs.writeFileSync(pathTxt, platformRelExec, 'utf-8')

  if (!hasValidElectronBinary()) {
    console.error('[OpenTerminal] Failed to locate extracted Electron binary.')
    process.exit(1)
  }

  console.log(`[OpenTerminal] Electron v${version} (${arch}) ready.`)
}
