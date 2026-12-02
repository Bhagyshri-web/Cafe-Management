import argon2 from 'argon2'
import { pathToFileURL } from 'node:url'
import { connect } from './db.js'

export const sampleMenu = [
  ['espresso', 'Double Espresso', 'Coffee', 'A rich, short double shot with a dark chocolate finish.', 12000],
  ['flat-white', 'Flat White', 'Coffee', 'Two shots of espresso with silky steamed milk.', 18000],
  ['mocha', 'Dark Chocolate Mocha', 'Coffee', 'Espresso, dark cocoa and steamed milk.', 21000],
  ['cold-brew', 'Slow Cold Brew', 'Cold drinks', 'Coffee steeped overnight and poured over ice.', 19000],
  ['peach-tea', 'Peach Iced Tea', 'Cold drinks', 'Black tea, peach and a splash of lemon.', 15000],
  ['pesto-toast', 'Basil Pesto Toastie', 'Kitchen', 'Grilled sourdough with fresh basil pesto and mozzarella.', 24000],
  ['croissant', 'Butter Croissant', 'Bakery', 'Flaky layers with a soft, buttery centre.', 14500],
  ['brownie', 'Sea Salt Brownie', 'Bakery', 'Dark chocolate brownie finished with flaky sea salt.', 16000],
]

export async function seed(c, email, password) {
  if (!email || !password || password.length < 12 || password.length > 128) {
    throw new Error('Set BOOTSTRAP_EMAIL and a 12–128 character BOOTSTRAP_PASSWORD')
  }
  await c.staff.updateOne({ email: email.trim().toLowerCase() }, {
    $setOnInsert: { role: 'manager', passwordHash: await argon2.hash(password, { type: argon2.argon2id }), active: true },
  }, { upsert: true })
  for (const [_id, name, category, description, price] of sampleMenu) {
    await c.menu.updateOne({ _id }, { $setOnInsert: { name, category, description, price, available: true } }, { upsert: true })
  }
  for (let number = 1; number <= 8; number++) {
    const _id = 'T-' + String(number).padStart(2, '0')
    await c.tables.updateOne({ _id }, { $setOnInsert: { status: 'Available', visit: null } }, { upsert: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { client, c } = await connect(process.env.MONGODB_URI, process.env.MONGODB_DB)
  try {
    await seed(c, process.env.BOOTSTRAP_EMAIL, process.env.BOOTSTRAP_PASSWORD)
    console.log('Sample menu, tables and manager are ready.')
  } finally {
    await client.close()
  }
}
