import express from 'express'
import { fileURLToPath } from 'node:url'
import { connect } from './db.js'
import { createApp } from './app.js'

const production = process.env.NODE_ENV === 'production'
const origin = process.env.PUBLIC_ORIGIN
if (!origin) throw new Error('Set PUBLIC_ORIGIN')
const trustProxy = Number(process.env.TRUST_PROXY_HOPS ?? 0)
if (!Number.isInteger(trustProxy) || trustProxy < 0) throw new Error('Invalid TRUST_PROXY_HOPS')
const db = await connect(process.env.MONGODB_URI, process.env.MONGODB_DB)
const app = createApp(db, { origin, production, trustProxy })
const dist = fileURLToPath(new URL('../dist/', import.meta.url))
app.use(express.static(dist))
app.get(/.*/, (_req, res) => res.sendFile('index.html', { root: dist }))
const port = Number(process.env.PORT ?? 3000)
const server = app.listen(port, process.env.BIND_HOST ?? '127.0.0.1', () => console.log('Café API listening on port ' + port))
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => db.client.close()))
}
