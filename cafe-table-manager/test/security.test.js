import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { createApp } from '../server/app.js'
import { connect } from '../server/db.js'
import { seed } from '../server/seed.js'

const origin = 'http://localhost:5173'
const uri = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI
const credentials = { email: 'manager@example.test', password: 'test-only-long-password' }
const table = '/table/T-01'
const staffTable = '/staff/tables/T-01'
const product = { id: 'espresso', quantity: 2 }
const makeOrder = () => ({ key: randomUUID(), items: [product] })

function browser(base) {
  const jar = new Map()
  const cookie = () => [...jar].map(([name, value]) => name + '=' + value).join('; ')
  const request = async (path, { method = 'GET', body, status = 200, requestOrigin = origin } = {}) => {
    const response = await fetch(base + '/api' + path, {
      method,
      headers: {
        cookie: cookie(),
        ...(method !== 'GET' && { origin: requestOrigin, 'Content-Type': 'application/json' }),
      },
      ...(method !== 'GET' && { body: JSON.stringify(body ?? {}) }),
    })
    for (const line of response.headers.getSetCookie()) {
      const [name, value] = line.split(';')[0].split('=')
      if (value) jar.set(name, value)
      else jar.delete(name)
    }
    const payload = await response.json()
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(payload))
    return payload
  }
  request.cookie = cookie
  return request
}

test('dine-in security against a real MongoDB replica set', { timeout: 90_000 }, async t => {
  assert.ok(uri, 'Set TEST_MONGODB_URI or MONGODB_URI to run integration tests')
  const db = await connect(uri, 'cafe_test_' + randomUUID().replaceAll('-', ''))
  t.after(async () => { try { await db.db.dropDatabase() } finally { await db.client.close() } })
  await seed(db.c, credentials.email, credentials.password)
  const server = createApp(db, { origin }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = 'http://127.0.0.1:' + server.address().port
  const manager = browser(base)
  const guest = browser(base)
  const secondGuest = browser(base)
  const copiedQR = browser(base)
  const kitchen = browser(base)
  const post = (client, path, body, status = 200) => client(path, { method: 'POST', body, status })
  let firstOrder

  async function join(client) {
    return post(client, table + '/join', {}, 201)
  }
  async function approve(code, status) {
    return post(manager, staffTable + '/approve', { code }, status)
  }

  await t.test('staff open a table and a copied QR can browse but cannot order', async () => {
    await post(manager, '/staff/login', credentials)
    await post(manager, staffTable + '/status', { action: 'open' })
    await post(manager, staffTable + '/status', { action: 'open' }, 409)
    assert.equal((await manager(staffTable + '/qr')).url, origin + table)
    assert.equal((await copiedQR(table)).state, 'join')
    assert.ok((await copiedQR('/menu')).length)
    await post(copiedQR, table + '/orders', makeOrder(), 403)
    await join(copiedQR)
    await post(copiedQR, table + '/claim', {}, 403)
    await post(copiedQR, table + '/orders', makeOrder(), 403)
  })

  await t.test('pairing is browser-bound, one-time, and expires before TTL cleanup', async () => {
    const expired = await join(secondGuest)
    await db.c.pairings.updateMany({ tableId: 'T-01' }, { $set: { expiresAt: new Date(Date.now() - 1000) } })
    await approve(expired.code, 404)
    const { code } = await join(guest)
    await approve(code)
    await approve(code, 404)
    await post(copiedQR, table + '/claim', {}, 403)
    await post(guest, table + '/claim')
    await post(guest, table + '/claim', {}, 403)
    assert.equal((await guest(table)).state, 'authorized')
    const second = await join(secondGuest)
    await approve(second.code)
    await post(secondGuest, table + '/claim')
    assert.equal((await manager(staffTable + '/devices')).length, 2)
  })

  await t.test('authorizes the correct table, price, and order owner', async () => {
    await post(guest, '/table/T-02/orders', makeOrder(), 403)
    await post(guest, table + '/orders', { ...makeOrder(), tableId: 'T-02' }, 400)
    await post(guest, table + '/orders', { ...makeOrder(), items: [{ ...product, price: 1 }] }, 400)
    firstOrder = await post(guest, table + '/orders', makeOrder(), 201)
    assert.equal(firstOrder.tableId, 'T-01')
    assert.equal(firstOrder.total, 24000)
    await guest(table + '/orders/' + firstOrder._id)
    assert.deepEqual(await secondGuest(table + '/orders'), [])
    await secondGuest(table + '/orders/' + firstOrder._id, { status: 404 })
  })

  await t.test('deduplicates concurrent submissions and rejects cross-origin writes', async () => {
    const payload = makeOrder()
    await guest(table + '/orders', { method: 'POST', body: payload, requestOrigin: 'https://example.test', status: 403 })
    const first = post(guest, table + '/orders', payload, 201)
    const retry = first.then(() => post(guest, table + '/orders', payload))
    const [order, duplicate] = await Promise.all([first, retry])
    assert.equal(order._id, duplicate._id)
    await post(guest, table + '/orders', { ...payload, items: [{ ...product, quantity: 1 }] }, 409)
    const concurrent = makeOrder()
    const responses = await Promise.all([0, 1].map(() => fetch(base + '/api' + table + '/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin, cookie: guest.cookie() },
      body: JSON.stringify(concurrent),
    })))
    assert.deepEqual(responses.map(response => response.status).sort(), [200, 201])
    const orders = await Promise.all(responses.map(response => response.json()))
    assert.equal(orders[0]._id, orders[1]._id)
  })

  await t.test('holds pending orders from the kitchen, then releases approved orders', async () => {
    await post(manager, '/staff/accounts', { ...credentials, email: 'kitchen@example.test', role: 'kitchen' }, 201)
    await post(kitchen, '/staff/login', { ...credentials, email: 'kitchen@example.test' })
    await kitchen('/staff/tables', { status: 403 })
    await manager('/staff/settings', { method: 'PUT', body: { approval: true } })
    const pending = await post(guest, table + '/orders', makeOrder(), 201)
    assert.equal(pending.status, 'Pending')
    assert.ok(!(await kitchen('/staff/orders')).some(order => order._id === pending._id))
    assert.ok(!(await manager('/staff/orders?view=kitchen')).some(order => order._id === pending._id))
    await post(kitchen, '/staff/orders/' + pending._id + '/status', { status: 'Received' }, 403)
    await post(manager, '/staff/orders/' + pending._id + '/status', { status: 'Received' })
    assert.ok((await kitchen('/staff/orders')).some(order => order._id === pending._id))
  })

  await t.test('revokes individual devices, and close and reopen invalidate previous visits', async () => {
    const digest = (await import('node:crypto')).createHash('sha256').update(secondGuest.cookie().split('=')[1]).digest('hex')
    const { publicId } = await db.c.guests.findOne({ _id: digest })
    await post(manager, staffTable + '/revoke', { device: publicId })
    await post(secondGuest, table + '/orders', makeOrder(), 403)
    const pending = await post(guest, table + '/orders', makeOrder(), 201)
    await post(manager, staffTable + '/status', { action: 'close' })
    assert.equal((await guest(table)).state, 'closed')
    await post(guest, table + '/orders', makeOrder(), 403)
    assert.equal((await manager('/staff/orders')).find(order => order._id === pending._id).status, 'Cancelled')
    await post(manager, staffTable + '/status', { action: 'clean' })
    await post(manager, staffTable + '/status', { action: 'open' })
    await post(guest, table + '/orders', makeOrder(), 403)
    await guest(table + '/orders/' + firstOrder._id, { status: 403 })
    assert.ok((await manager('/staff/audit')).some(entry => entry.action === 'table.close'))
  })
})
