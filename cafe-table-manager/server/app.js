import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import argon2 from 'argon2'
import QRCode from 'qrcode'
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { ObjectId } from 'mongodb'
import { z } from 'zod'

const minute = 60_000
const visitLength = 6 * 60 * minute
const staffLength = 8 * 60 * minute
const token = () => randomBytes(32).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('hex')
const cookieToken = value => typeof value === 'string' && /^[\w-]{43}$/.test(value)
const tableId = z.string().regex(/^T-\d{2,4}$/)
const shortId = z.string().regex(/^[a-z0-9-]{1,50}$/)
const uuid = z.uuid()
const objectId = z.string().regex(/^[0-9a-f]{24}$/)
const role = z.enum(['manager', 'staff', 'kitchen'])
const email = z.email().max(254).transform(value => value.toLowerCase())
const password = z.string().min(12).max(128)
const menuItem = z.strictObject({
  id: shortId, name: z.string().trim().min(1).max(80), category: z.string().trim().min(1).max(40),
  description: z.string().trim().max(200), price: z.int().min(1).max(10_000_000), available: z.boolean(),
})
const orderBody = z.strictObject({
  key: uuid,
  items: z.array(z.strictObject({ id: shortId, quantity: z.int().min(1).max(20) })).min(1).max(30),
})
const transitions = {
  Pending: ['Received', 'Cancelled'], Received: ['Preparing', 'Cancelled'],
  Preparing: ['Ready', 'Cancelled'], Ready: ['Served', 'Cancelled'], Served: [], Cancelled: [],
}
const kitchenStatuses = ['Received', 'Preparing', 'Ready']

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}
function requireCondition(condition, status, message) {
  if (!condition) throw new HttpError(status, message)
}

export function createApp({ c, tx }, { origin, production = false, trustProxy = 0 }) {
  const parsedOrigin = new URL(origin)
  if (parsedOrigin.origin !== origin || !['http:', 'https:'].includes(parsedOrigin.protocol)) {
    throw new Error('PUBLIC_ORIGIN must be an HTTP(S) origin without a trailing slash')
  }
  if (production && parsedOrigin.protocol !== 'https:') throw new Error('Production requires HTTPS')
  const app = express()
  const api = express.Router()
  app.disable('x-powered-by')
  app.set('trust proxy', trustProxy)
  const cookieOptions = { httpOnly: true, secure: parsedOrigin.protocol === 'https:', sameSite: 'strict', path: '/' }
  const cookiePrefix = cookieOptions.secure ? '__Host-' : ''
  const staffCookie = cookiePrefix + 'cafe_staff'
  const guestCookie = id => cookiePrefix + 'cafe_guest_' + id
  const pairCookie = id => cookiePrefix + 'cafe_pair_' + id
  const dummyPassword = argon2.hash(token(), { type: argon2.argon2id })

  app.use(helmet({
    strictTransportSecurity: production ? undefined : false,
    contentSecurityPolicy: {
      directives: {
        upgradeInsecureRequests: production ? [] : null,
        objectSrc: ["'none'"], frameAncestors: ["'none'"],
      },
    },
  }))
  if (production) {
    app.use((req, res, next) => {
      if (!req.secure) return res.status(400).type('text').send('HTTPS required')
      next()
    })
  }
  app.use('/api', api)
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('Origin') !== origin) return next(new HttpError(403, 'Invalid request origin'))
      if (!req.is('application/json')) return next(new HttpError(415, 'Use application/json'))
    }
    next()
  })
  api.use(express.json({ limit: '24kb' }), cookieParser())

  async function limit(scope, value, max, duration) {
    const window = Math.floor(Date.now() / duration)
    const _id = digest(JSON.stringify([scope, value, window]))
    const result = await c.limits.findOneAndUpdate({ _id }, {
      $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((window + 2) * duration) },
    }, { upsert: true, returnDocument: 'after' })
    requireCondition(result.count <= max, 429, 'Too many attempts. Please try again shortly.')
  }

  function staff(...roles) {
    return async (req, _res, next) => {
      const raw = req.cookies[staffCookie]
      requireCondition(cookieToken(raw), 401, 'Staff sign-in required')
      const session = await c.staffSessions.findOne({ _id: digest(raw), expiresAt: { $gt: new Date() } })
      requireCondition(session, 401, 'Please sign in again')
      const user = await c.staff.findOne({ _id: session.staffId, active: true }, { projection: { passwordHash: 0 } })
      requireCondition(user && (!roles.length || roles.includes(user.role)), 403, 'Access denied')
      req.staff = user
      req.staffSession = session._id
      next()
    }
  }

  function audit(req, action, details, session) {
    return c.audit.insertOne({
      at: new Date(), actor: req.staff.email, action, ...details,
    }, { session })
  }

  // All visit mutations write the same table document. MongoDB retries conflicting
  // transactions so a close and a concurrent order are applied in a single order.
  async function lockVisit(id, session, expectedVisit) {
    const filter = { _id: id, status: 'Occupied', visitExpiresAt: { $gt: new Date() } }
    if (expectedVisit) filter.visit = expectedVisit
    const table = await c.tables.findOneAndUpdate(filter, { $inc: { revision: 1 } }, {
      session, returnDocument: 'after',
    })
    requireCondition(table, 409, 'This table is closed or the visit has expired. Ask staff for help.')
    return table
  }

  async function activeGuest(req, id, session) {
    const raw = req.cookies[guestCookie(id)]
    requireCondition(cookieToken(raw), 403, 'Ask staff to approve this device first')
    const guest = await c.guests.findOne({
      _id: digest(raw), tableId: id, expiresAt: { $gt: new Date() }, revokedAt: null,
    }, { session })
    requireCondition(guest, 403, 'Ordering access expired or was revoked')
    return guest
  }

  api.get('/menu', async (_req, res) => {
    res.json(await c.menu.find().sort({ category: 1, name: 1 }).toArray())
  })

  api.get('/table/:id', async (req, res) => {
    const id = tableId.parse(req.params.id)
    const table = await c.tables.findOne({ _id: id })
    requireCondition(table, 404, 'Table not found')
    const open = table.status === 'Occupied' && table.visitExpiresAt > new Date()
    let state = open ? 'join' : 'closed'
    const rawGuest = req.cookies[guestCookie(id)]
    const rawPair = req.cookies[pairCookie(id)]
    if (open && cookieToken(rawGuest)) {
      const current = await c.guests.findOne({
        _id: digest(rawGuest), tableId: id, visit: table.visit, revokedAt: null, expiresAt: { $gt: new Date() },
      })
      state = current ? 'authorized' : 'expired'
    }
    if (open && state !== 'authorized' && cookieToken(rawPair)) {
      const pending = await c.pairings.findOne({
        _id: digest(rawPair), tableId: id, visit: table.visit, expiresAt: { $gt: new Date() }, claimedAt: null,
      })
      state = pending ? (pending.approvedAt ? 'approved' : 'pending') : 'expired'
    }
    res.json({ id, state })
  })

  api.post('/table/:id/join', async (req, res) => {
    const id = tableId.parse(req.params.id)
    await limit('join-ip', req.ip, 12, 5 * minute)
    await limit('join-table', id, 50, 5 * minute)
    const raw = token()
    const expiresAt = new Date(Date.now() + 3 * minute)
    let code
    for (let attempt = 0; attempt < 4; attempt++) {
      code = String(randomInt(0, 100_000_000)).padStart(8, '0')
      try {
        await tx(async session => {
          const table = await lockVisit(id, session)
          const prior = req.cookies[pairCookie(id)]
          if (cookieToken(prior)) {
            await c.pairings.deleteOne({ _id: digest(prior), tableId: id, claimedAt: null }, { session })
          }
          await c.pairings.insertOne({
            _id: digest(raw), code: digest(code), tableId: id, visit: table.visit,
            expiresAt, approvedAt: null, claimedAt: null,
          }, { session })
        })
        break
      } catch (error) {
        if (error.code !== 11000 || attempt === 3) throw error
      }
    }
    res.cookie(pairCookie(id), raw, { ...cookieOptions, maxAge: 3 * minute })
    res.status(201).json({ code, expiresAt })
  })

  api.post('/table/:id/claim', async (req, res) => {
    const id = tableId.parse(req.params.id)
    const pairing = req.cookies[pairCookie(id)]
    requireCondition(cookieToken(pairing), 403, 'Pairing access expired')
    const raw = token()
    const guest = await tx(async session => {
      const table = await lockVisit(id, session)
      const result = await c.pairings.findOneAndUpdate({
        _id: digest(pairing), tableId: id, visit: table.visit, expiresAt: { $gt: new Date() },
        approvedAt: { $type: 'date' }, claimedAt: null,
      }, { $set: { claimedAt: new Date() } }, { session, returnDocument: 'after' })
      requireCondition(result, 403, 'Pairing is pending, expired or already used')
      const guest = {
        _id: digest(raw), publicId: randomUUID(), tableId: id, visit: table.visit,
        expiresAt: table.visitExpiresAt, createdAt: new Date(), revokedAt: null,
      }
      await c.guests.insertOne(guest, { session })
      return guest
    })
    res.clearCookie(pairCookie(id), cookieOptions)
    res.cookie(guestCookie(id), raw, { ...cookieOptions, expires: guest.expiresAt })
    res.json({ state: 'authorized' })
  })

  api.post('/table/:id/orders', async (req, res) => {
    const id = tableId.parse(req.params.id)
    const { key, items } = orderBody.parse(req.body)
    requireCondition(new Set(items.map(item => item.id)).size === items.length, 400, 'Combine duplicate menu items')
    const { order, existing } = await tx(async session => {
      const guest = await activeGuest(req, id, session)
      await lockVisit(id, session, guest.visit)
      const normalized = [...items].sort((a, b) => a.id.localeCompare(b.id))
      const fingerprint = digest(JSON.stringify(normalized))
      const prior = await c.orders.findOne({ guestId: guest.publicId, key }, { session })
      if (prior) {
        requireCondition(prior.fingerprint === fingerprint, 409, 'This order key belongs to a different cart')
        return { order: prior, existing: true }
      }
      const menu = await c.menu.find({ _id: { $in: items.map(item => item.id) } }, { session }).toArray()
      const details = items.map(({ id, quantity }) => {
        const item = menu.find(entry => entry._id === id)
        requireCondition(item?.available, 409, 'An item is unavailable. Refresh the menu and update your cart.')
        return { id, name: item.name, price: item.price, quantity }
      })
      const settings = await c.settings.findOne({ _id: 'cafe' }, { session })
      const order = {
        _id: new ObjectId(), tableId: id, visit: guest.visit, guestId: guest.publicId, key, fingerprint,
        items: details, total: details.reduce((sum, item) => sum + item.price * item.quantity, 0),
        createdAt: new Date(), status: settings.approval ? 'Pending' : 'Received',
      }
      await c.orders.insertOne(order, { session })
      return { order, existing: false }
    })
    res.status(existing ? 200 : 201).json(customerOrder(order))
  })

  api.get('/table/:id/orders', async (req, res) => {
    const id = tableId.parse(req.params.id)
    const guest = await activeGuest(req, id)
    await checkCurrentVisit(id, guest.visit)
    const orders = await c.orders.find({ guestId: guest.publicId, tableId: id }).sort({ createdAt: -1 }).limit(100).toArray()
    res.json(orders.map(customerOrder))
  })

  api.get('/table/:id/orders/:order', async (req, res) => {
    const id = tableId.parse(req.params.id)
    const guest = await activeGuest(req, id)
    await checkCurrentVisit(id, guest.visit)
    const order = await c.orders.findOne({
      _id: new ObjectId(objectId.parse(req.params.order)), guestId: guest.publicId, tableId: id,
    })
    requireCondition(order, 404, 'Order not found')
    res.json(customerOrder(order))
  })

  async function checkCurrentVisit(id, visit) {
    requireCondition(await c.tables.findOne({
      _id: id, visit, status: 'Occupied', visitExpiresAt: { $gt: new Date() },
    }), 403, 'This visit has ended')
  }

  function customerOrder(order) {
    const { _id, tableId, items, total, createdAt, status } = order
    return { _id, tableId, items, total, createdAt, status }
  }

  api.post('/staff/login', async (req, res) => {
    const credentials = z.strictObject({ email, password: z.string().min(1).max(128) }).parse(req.body)
    await limit('login-ip', req.ip, 20, 15 * minute)
    await limit('login-account', credentials.email, 8, 15 * minute)
    const user = await c.staff.findOne({ email: credentials.email, active: true })
    const correct = await argon2.verify(user?.passwordHash ?? await dummyPassword, credentials.password)
    requireCondition(user && correct, 401, 'Email or password is incorrect')
    const previous = req.cookies[staffCookie]
    if (cookieToken(previous)) await c.staffSessions.deleteOne({ _id: digest(previous) })
    const raw = token()
    const expiresAt = new Date(Date.now() + staffLength)
    await c.staffSessions.insertOne({ _id: digest(raw), staffId: user._id, expiresAt })
    res.cookie(staffCookie, raw, { ...cookieOptions, expires: expiresAt })
    res.json({ email: user.email, role: user.role })
  })

  api.post('/staff/logout', staff(), async (req, res) => {
    await c.staffSessions.deleteOne({ _id: req.staffSession })
    res.clearCookie(staffCookie, cookieOptions).json({ ok: true })
  })
  api.get('/staff/me', staff(), (req, res) => res.json({ email: req.staff.email, role: req.staff.role }))

  const front = () => staff('manager', 'staff')
  const manager = () => staff('manager')
  api.get('/staff/tables', front(), async (_req, res) => {
    const tables = await c.tables.find().project({ revision: 0 }).sort({ _id: 1 }).toArray()
    res.json(tables.map(({ _id, status, visitExpiresAt }) => ({
      _id, status, expired: status === 'Occupied' && visitExpiresAt <= new Date(),
    })))
  })

  api.post('/staff/tables', manager(), async (req, res) => {
    const { id } = z.strictObject({ id: tableId }).parse(req.body)
    await tx(async session => {
      await c.tables.insertOne({ _id: id, status: 'Available', visit: null }, { session })
      await audit(req, 'table.created', { tableId: id }, session)
    })
    res.status(201).json({ ok: true })
  })

  api.get('/staff/tables/:id/qr', front(), async (req, res) => {
    const id = tableId.parse(req.params.id)
    requireCondition(await c.tables.findOne({ _id: id }), 404, 'Table not found')
    const url = new URL('/table/' + id, origin).href
    res.json({ url, image: await QRCode.toDataURL(url, { width: 420, margin: 4, errorCorrectionLevel: 'M' }) })
  })

  api.post('/staff/tables/:id/status', front(), async (req, res) => {
    const id = tableId.parse(req.params.id)
    const { action } = z.strictObject({ action: z.enum(['open', 'close', 'clean']) }).parse(req.body)
    const status = { open: 'Occupied', close: 'Cleaning', clean: 'Available' }[action]
    const from = { open: 'Available', close: 'Occupied', clean: 'Cleaning' }[action]
    await tx(async session => {
      const updated = await c.tables.findOneAndUpdate({ _id: id, status: from }, {
        $set: {
          status,
          visit: action === 'open' ? randomUUID() : null,
          visitExpiresAt: action === 'open' ? new Date(Date.now() + visitLength) : null,
        },
      }, { session, returnDocument: 'before' })
      requireCondition(updated, 409, 'Table status changed. Refresh and try again.')
      if (action === 'close') {
        await c.guests.updateMany({ tableId: id, visit: updated.visit, revokedAt: null }, {
          $set: { revokedAt: new Date() },
        }, { session })
        await c.pairings.deleteMany({ tableId: id, visit: updated.visit }, { session })
        const cancelled = await c.orders.updateMany({ tableId: id, visit: updated.visit, status: 'Pending' }, {
          $set: { status: 'Cancelled', updatedAt: new Date() },
        }, { session })
        if (cancelled.modifiedCount) {
          await audit(req, 'order.pending_cancelled_on_close', { tableId: id, count: cancelled.modifiedCount }, session)
        }
      }
      await audit(req, 'table.' + action, { tableId: id }, session)
    })
    res.json({ ok: true })
  })

  api.post('/staff/tables/:id/approve', front(), async (req, res) => {
    const id = tableId.parse(req.params.id)
    const { code } = z.strictObject({ code: z.string().regex(/^\d{8}$/) }).parse(req.body)
    await limit('pair-staff', String(req.staff._id), 30, 3 * minute)
    await limit('pair-table', id, 40, 3 * minute)
    await tx(async session => {
      const table = await lockVisit(id, session)
      const result = await c.pairings.updateOne({
        tableId: id, visit: table.visit, code: digest(code),
        approvedAt: null, claimedAt: null, expiresAt: { $gt: new Date() },
      }, { $set: { approvedAt: new Date() } }, { session })
      requireCondition(result.modifiedCount, 404, 'Code invalid, expired or already approved')
      await audit(req, 'guest.approved', { tableId: id }, session)
    })
    res.json({ ok: true })
  })

  api.get('/staff/tables/:id/devices', front(), async (req, res) => {
    const id = tableId.parse(req.params.id)
    const table = await c.tables.findOne({ _id: id, status: 'Occupied' })
    const devices = table ? await c.guests.find({
      tableId: id, visit: table.visit, revokedAt: null, expiresAt: { $gt: new Date() },
    }).project({ _id: 0, publicId: 1, createdAt: 1 }).sort({ createdAt: 1 }).toArray() : []
    res.json(devices)
  })

  api.post('/staff/tables/:id/revoke', front(), async (req, res) => {
    const id = tableId.parse(req.params.id)
    const { device } = z.strictObject({ device: uuid }).parse(req.body)
    await tx(async session => {
      const table = await lockVisit(id, session)
      const result = await c.guests.updateOne({
        tableId: id, visit: table.visit, publicId: device, revokedAt: null,
      }, { $set: { revokedAt: new Date() } }, { session })
      requireCondition(result.modifiedCount, 404, 'Active device not found')
      await audit(req, 'guest.revoked', { tableId: id, device }, session)
    })
    res.json({ ok: true })
  })

  api.get('/staff/orders', staff('manager', 'staff', 'kitchen'), async (req, res) => {
    const kitchen = req.staff.role === 'kitchen' || req.query.view === 'kitchen'
    const filter = kitchen ? { status: { $in: kitchenStatuses } } : {}
    if (req.query.table) filter.tableId = tableId.parse(req.query.table)
    const orders = await c.orders.find(filter).sort({ createdAt: kitchen ? 1 : -1 }).limit(150).toArray()
    res.json(orders.map(customerOrder))
  })

  api.post('/staff/orders/:order/status', staff('manager', 'staff', 'kitchen'), async (req, res) => {
    const _id = new ObjectId(objectId.parse(req.params.order))
    const { status } = z.strictObject({
      status: z.enum(['Received', 'Preparing', 'Ready', 'Served', 'Cancelled']),
    }).parse(req.body)
    await tx(async session => {
      const order = await c.orders.findOne({ _id }, { session })
      requireCondition(order, 404, 'Order not found')
      if (req.staff.role === 'kitchen') {
        requireCondition(kitchenStatuses.includes(order.status) && status !== 'Cancelled', 403, 'Access denied')
      }
      requireCondition(transitions[order.status].includes(status), 409, 'Order status changed. Refresh and try again.')
      if (order.status === 'Pending' && status === 'Received') {
        await lockVisit(order.tableId, session, order.visit)
      }
      await c.orders.updateOne({ _id, status: order.status }, { $set: { status, updatedAt: new Date() } }, { session })
      if (status === 'Cancelled' || order.status === 'Pending') {
        await audit(req, status === 'Cancelled' ? 'order.cancelled' : 'order.approved', {
          orderId: _id, tableId: order.tableId,
        }, session)
      }
    })
    res.json({ ok: true })
  })

  api.put('/staff/menu', manager(), async (req, res) => {
    const { id, ...fields } = menuItem.parse(req.body)
    await c.menu.updateOne({ _id: id }, { $set: fields }, { upsert: true })
    res.json({ ok: true })
  })

  api.get('/staff/settings', manager(), async (_req, res) => {
    const { approval } = await c.settings.findOne({ _id: 'cafe' })
    res.json({ approval })
  })

  api.put('/staff/settings', manager(), async (req, res) => {
    const { approval } = z.strictObject({ approval: z.boolean() }).parse(req.body)
    await tx(async session => {
      await c.settings.updateOne({ _id: 'cafe' }, { $set: { approval } }, { session })
      await audit(req, 'settings.order_approval', { enabled: approval }, session)
    })
    res.json({ approval })
  })

  api.get('/staff/accounts', manager(), async (_req, res) => {
    res.json(await c.staff.find().project({ email: 1, role: 1, active: 1 }).sort({ email: 1 }).toArray())
  })

  api.post('/staff/accounts', manager(), async (req, res) => {
    const input = z.strictObject({ email, password, role }).parse(req.body)
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id })
    await tx(async session => {
      const { insertedId } = await c.staff.insertOne({
        email: input.email, role: input.role, passwordHash, active: true,
      }, { session })
      await audit(req, 'staff.created', { staffId: insertedId, role: input.role }, session)
    })
    res.status(201).json({ ok: true })
  })

  api.put('/staff/accounts/:id', manager(), async (req, res) => {
    const id = new ObjectId(objectId.parse(req.params.id))
    const input = z.strictObject({ role, active: z.boolean() }).parse(req.body)
    requireCondition(!id.equals(req.staff._id), 400, 'A manager cannot change their own access')
    await tx(async session => {
      // Serialize manager access changes and ensure the actor is still a manager.
      await c.settings.updateOne({ _id: 'cafe' }, { $inc: { staffRevision: 1 } }, { session })
      requireCondition(await c.staff.findOne({ _id: req.staff._id, role: 'manager', active: true }, { session }), 403, 'Access denied')
      const result = await c.staff.updateOne({ _id: id }, { $set: input }, { session })
      requireCondition(result.matchedCount, 404, 'Account not found')
      await c.staffSessions.deleteMany({ staffId: id }, { session })
      await audit(req, 'staff.updated', { staffId: id, ...input }, session)
    })
    res.json({ ok: true })
  })

  api.get('/staff/audit', manager(), async (_req, res) => {
    res.json(await c.audit.find().sort({ at: -1 }).limit(150).toArray())
  })
  api.use((_req, res) => res.status(404).json({ error: 'Endpoint not found' }))
  app.use((error, _req, res, _next) => {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Check the submitted fields and try again' })
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message })
    if (error.code === 11000) return res.status(409).json({ error: 'That record already exists' })
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' })
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' })
    console.error('Request failed', error.name, error.code)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  })
  return app
}
