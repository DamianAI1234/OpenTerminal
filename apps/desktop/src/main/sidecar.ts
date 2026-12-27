import { execFileSync, spawn, ChildProcess } from 'child_process'
import { existsSync } from 'fs'
import { dirname, resolve } from 'path'

const ENGINE_URL = 'http://127.0.0.1:8765'
const EXPECTED_ENGINE_VERSION = '2.19.1'

async function inspectEngineHealth(): Promise<{ online: boolean; version: string | null }> {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1400)
    const res = await fetch(`${ENGINE_URL}/health`, { signal: controller.signal })
    clearTimeout(timer)
    if (!res.ok) return { online: false, version: null }
    const body = (await res.json()) as { version?: string }
    return { online: true, version: body.version || null }
  } catch {
    return { online: false, version: null }
  }
}

async function requestSidecarShutdown(): Promise<void> {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 1200)
    await fetch(`${ENGINE_URL}/api/system/shutdown`, { method: 'POST', signal: controller.signal })
    clearTimeout(timer)
  } catch {
    // older sidecar may not implement /api/system/shutdown
  }
}

async function clearWedgedEngineOnPort8765(): Promise<void> {
  if (process.platform === 'win32') return
  const lsofBins = ['/usr/sbin/lsof', 'lsof']
  let rawPids = ''
  for (const bin of lsofBins) {
    try {
      rawPids = execFileSync(bin, ['-ti', 'tcp:8765'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      break
    } catch {
      // either nothing listening or binary path differs
    }
  }
  if (!rawPids) return

  const pids = Array.from(
    new Set(
      rawPids
        .split(/\s+/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 1 && n !== process.pid)
    )
  )
  const enginePids: number[] = []
  for (const pid of pids) {
    try {
      const cmd = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
      if (/openterminal-engine|uvicorn|app\.main:app/i.test(cmd)) {
        enginePids.push(pid)
      }
    } catch {
      // process already exited
    }
  }
  if (enginePids.length === 0) return

  for (const pid of enginePids) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // ignore
    }
  }
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 150))
    const anyAlive = enginePids.some((pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    })
    if (!anyAlive) return
  }
  for (const pid of enginePids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // ignore
    }
  }
  await new Promise((r) => setTimeout(r, 200))
}

export class PythonSidecarSupervisor {
  private proc: ChildProcess | null = null

  private resolveFrozenBinary(): string | null {
    const candidates = [
      process.resourcesPath ? resolve(process.resourcesPath, 'engine', 'openterminal-engine') : '',
      resolve(__dirname, '../../../engine/openterminal-engine')
    ].filter(Boolean)
    for (const bin of candidates) {
      if (existsSync(bin)) return bin
    }
    return null
  }

  private resolveEngineDir(): string | null {
    const candidates = [
      process.env.OPEN_TERMINAL_ENGINE_DIR || '',
      resolve(process.cwd(), '../../services/engine'),
      resolve(process.cwd(), 'services/engine'),
      resolve(__dirname, '../../../../services/engine')
    ].filter(Boolean)

    for (const dir of candidates) {
      if (existsSync(resolve(dir, 'app/main.py'))) {
        return dir
      }
    }
    return null
  }

  async ensureStarted(): Promise<void> {
    if (process.env.OPEN_TERMINAL_SKIP_LOCAL_SIDECAR === '1') {
      return
    }

    const health = await inspectEngineHealth()
    if (health.online && health.version === EXPECTED_ENGINE_VERSION) {
      return
    }
    if (health.online && health.version !== EXPECTED_ENGINE_VERSION) {
      console.warn(
        `[OpenTerminal] Stale sidecar detected (v${health.version ?? 'unknown'} != v${EXPECTED_ENGINE_VERSION}); requesting clean restart...`
      )
      await requestSidecarShutdown()
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 150))
        if (!(await inspectEngineHealth()).online) break
      }
    }

    // Always clear any wedged / stale OpenTerminal engine process still holding :8765 before spawning
    await clearWedgedEngineOnPort8765()

    const frozenBin = this.resolveFrozenBinary()
    if (frozenBin) {
      this.proc = spawn(frozenBin, [], {
        cwd: dirname(frozenBin),
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' }
      })
    } else {
      const engineDir = this.resolveEngineDir()
      if (!engineDir) {
        console.info('[OpenTerminal] No embedded or local Python engine found; running in Remote Gateway mode.')
        return
      }
      const venvUvicorn = resolve(engineDir, '.venv/bin/uvicorn')
      const bin = existsSync(venvUvicorn) ? venvUvicorn : 'uvicorn'
      this.proc = spawn(bin, ['app.main:app', '--host', '127.0.0.1', '--port', '8765'], {
        cwd: engineDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' }
      })
    }

    this.proc.stderr?.on('data', (chunk: Buffer) => {
      const msg = chunk.toString().trim()
      if (msg && !msg.includes('INFO:')) {
        console.error('[engine]', msg)
      }
    })

    for (let attempt = 0; attempt < 100; attempt++) {
      const h = await inspectEngineHealth()
      if (h.online) {
        return
      }
      await new Promise((r) => setTimeout(r, 300))
    }
  }

  stop(): void {
    const child = this.proc
    this.proc = null
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore
      }
      const pid = child.pid
      if (pid) {
        setTimeout(() => {
          try {
            process.kill(pid, 'SIGKILL')
          } catch {
            // already exited
          }
        }, 700).unref()
      }
    }
  }
}
