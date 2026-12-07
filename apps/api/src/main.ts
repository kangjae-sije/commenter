import 'reflect-metadata'
import { createApp } from './app.ts'
import { Config } from './config.ts'

const app = await createApp(Config.fromEnv())
app.enableShutdownHooks()
await app.listen(Number(process.env.PORT ?? 3000))
