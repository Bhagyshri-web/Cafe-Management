import { MongoClient } from 'mongodb'

export async function connect(uri, name) {
  if (!uri || !name) throw new Error('Set MONGODB_URI and MONGODB_DB')
  const client = new MongoClient(uri)
  try {
    await client.connect()
    const db = client.db(name)
    const hello = await db.command({ hello: 1 })
    if (!hello.setName && hello.msg !== 'isdbgrid') {
      throw new Error('MongoDB must be a replica set or sharded cluster for transactions')
    }
    const c = Object.fromEntries(
      ['tables', 'menu', 'staff', 'staffSessions', 'pairings', 'guests', 'orders', 'audit', 'settings', 'limits']
        .map(name => [name, db.collection(name)])
    )
    await Promise.all([
      c.staff.createIndex({ email: 1 }, { unique: true }),
      c.staffSessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      c.pairings.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      c.pairings.createIndex({ tableId: 1, visit: 1, code: 1 }, { unique: true }),
      c.guests.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      c.limits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
      c.orders.createIndex({ guestId: 1, key: 1 }, { unique: true }),
      c.orders.createIndex({ tableId: 1, createdAt: -1 }),
      c.orders.createIndex({ status: 1, createdAt: 1 }),
      c.audit.createIndex({ at: -1 }),
    ])
    await c.settings.updateOne({ _id: 'cafe' }, { $setOnInsert: { approval: false } }, { upsert: true })
    const tx = work => client.withSession(session => session.withTransaction(
      () => work(session), { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
    ))
    return { client, db, c, tx }
  } catch (error) {
    await client.close()
    throw error
  }
}
