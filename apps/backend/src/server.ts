import { pathToFileURL } from 'node:url'
import { serve, type ServerType } from '@hono/node-server'
import { createApp } from './app.ts'
import { createDbClients, loadConfig, type Config } from './config.ts'
import { createLogger } from './logger.ts'
import { version } from './version.ts'

export interface StartServerOptions {
  config: Config
  port?: number
}

export interface StartServerResult {
  port: number
  close(): Promise<void>
}

/**
 * Starts the server with the given config and port.
 * Returns the actual port (useful when port 0 is passed for random assignment)
 * and a close function for graceful shutdown. Rejects if the server cannot bind.
 */
export async function startServer({
  config,
  port,
}: StartServerOptions): Promise<StartServerResult> {
  const db = createDbClients(config)
  const logger = createLogger({ version })
  const app = createApp({ db, tableName: config.tableName, logger, version })

  let actualPort: number
  let server: ServerType

  // Use a Promise to capture the actual port or reject on listen error
  await new Promise<void>((resolve, reject) => {
    server = serve(
      {
        fetch: app.fetch,
        port: port ?? config.port,
        hostname: '127.0.0.1',
      },
      (info) => {
        actualPort = info.port
        resolve()
      },
    )
    // Listen for errors (e.g., EADDRINUSE)
    server.once('error', reject)
  })

  return {
    port: actualPort!,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server!.close((err) => {
          if (err) {
            reject(err)
          } else {
            resolve()
          }
        })
      })
      db.client.destroy()
    },
  }
}

// Run as main entry point
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const config = loadConfig()
  const logger = createLogger({ version })

  try {
    const server = await startServer({ config })
    logger.info('server listening', { port: server.port })

    // Guard to ensure shutdown runs only once
    let isShuttingDown = false

    // Graceful shutdown on SIGINT/SIGTERM
    const shutdown = async () => {
      if (isShuttingDown) return
      isShuttingDown = true

      try {
        await server.close()
        process.exit(0)
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err))
        logger.error('error during shutdown', {
          error: { name: e.name, message: e.message, code: (err as NodeJS.ErrnoException).code },
        })
        process.exit(1)
      }
    }

    process.on('SIGINT', () => {
      void shutdown()
    })
    process.on('SIGTERM', () => {
      void shutdown()
    })
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err))
    const portStr = process.env.PORT || config.port
    const code = (err as NodeJS.ErrnoException).code || 'UNKNOWN'
    logger.error('could not start server', {
      port: portStr,
      error: { name: e.name, message: e.message, code },
    })
    process.exit(1)
  }
}
