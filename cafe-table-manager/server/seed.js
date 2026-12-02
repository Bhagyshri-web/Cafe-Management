import argon2 from 'argon2'
import { pathToFileURL } from 'node:url'
import { connect } from './db.js'

const sampleMenu = [
  ['espresso', 'Double Espresso', 'Chai & Coffee', 'A bold double shot with a dark chocolate finish.', 12000],
  ['masala-chai', 'Masala Chai', 'Chai & Coffee', 'Slow-brewed milk tea with ginger, cardamom and warming spices.', 6500],
  ['filter-coffee', 'South Indian Filter Coffee', 'Chai & Coffee', 'Strong filter decoction with frothy milk.', 9500],
  ['jaggery-latte', 'Jaggery Latte', 'Chai & Coffee', 'Espresso and steamed milk sweetened with gur.', 16500],
  ['kokum-cooler', 'Kokum Cooler', 'Coolers', 'Tart kokum with roasted cumin and a pinch of black salt.', 10500],
  ['kesar-lassi', 'Kesar Lassi', 'Coolers', 'Chilled, thick yogurt with saffron and cardamom.', 13500],
  ['nimbu-soda', 'Masala Nimbu Soda', 'Coolers', 'Fresh lime soda with mint and chaat masala.', 9500],
  ['veg-steamed-momos', 'Veg Steamed Momos', 'Momos', 'Six steamed dumplings filled with cabbage, carrots and spring onions, with chilli chutney.', 12900],
  ['tandoori-paneer-momos', 'Tandoori Paneer Momos', 'Momos', 'Six paneer dumplings tossed in smoky tandoori masala, served with mint dip.', 17900],
  ['crispy-chicken-momos', 'Crispy Chicken Momos', 'Momos', 'Six golden chicken dumplings with spicy garlic dip.', 18900],
  ['paneer-tikka-pizza', 'Paneer Tikka Pizza', 'Pizza', 'A personal pizza with paneer tikka, peppers, onions and mozzarella.', 24900],
  ['corn-cheese-pizza', 'Corn & Cheese Pizza', 'Pizza', 'A personal pizza with sweet corn, mozzarella and chilli flakes.', 21900],
  ['tandoori-chicken-pizza', 'Tandoori Chicken Pizza', 'Pizza', 'A personal pizza with tandoori chicken, red onions and mozzarella.', 28900],
  ['bombay-grilled-sandwich', 'Bombay Grilled Sandwich', 'Sandwiches', 'Grilled bread layered with potato, cucumber, tomato and green chutney.', 13900],
  ['schezwan-paneer-sandwich', 'Schezwan Paneer Sandwich', 'Sandwiches', 'Toasted sandwich with paneer, bell peppers and spicy Schezwan sauce.', 17900],
  ['corn-cheese-sandwich', 'Corn & Cheese Sandwich', 'Sandwiches', 'Toasted sandwich with sweet corn, melted cheese and black pepper.', 15900],
  ['peri-peri-fries', 'Peri-Peri Fries', 'Sides', 'Crispy fries tossed in peri-peri seasoning.', 11900],
  ['chilli-cheese-garlic-bread', 'Chilli Cheese Garlic Bread', 'Sides', 'Toasted garlic bread with melted cheese and green chilli.', 13900],
  ['gulab-jamun', 'Gulab Jamun', 'Sweet Bites', 'Two warm milk dumplings soaked in cardamom syrup.', 9500],
  ['shrikhand', 'Kesar Shrikhand', 'Sweet Bites', 'Chilled strained yogurt with saffron and pistachios.', 12000],
]

async function seedMenu(c) {
  for (const [_id, name, category, description, price] of sampleMenu) {
    await c.menu.updateOne({ _id }, { $setOnInsert: { name, category, description, price, available: true } }, { upsert: true })
  }
}

export async function seed(c, email, password) {
  if (!email || !password || password.length < 12 || password.length > 128) {
    throw new Error('Set BOOTSTRAP_EMAIL and a 12–128 character BOOTSTRAP_PASSWORD')
  }
  await c.staff.updateOne({ email: email.trim().toLowerCase() }, {
    $setOnInsert: { role: 'manager', passwordHash: await argon2.hash(password, { type: argon2.argon2id }), active: true },
  }, { upsert: true })
  await seedMenu(c)
  for (let number = 1; number <= 8; number++) {
    const _id = 'T-' + String(number).padStart(2, '0')
    await c.tables.updateOne({ _id }, { $setOnInsert: { status: 'Available', visit: null } }, { upsert: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { client, c } = await connect(process.env.MONGODB_URI, process.env.MONGODB_DB)
  try {
    if (process.argv.includes('--menu-only')) {
      await seedMenu(c)
      console.log('Indian café menu items are ready. Existing items and prices were preserved.')
    } else {
      await seed(c, process.env.BOOTSTRAP_EMAIL, process.env.BOOTSTRAP_PASSWORD)
      console.log('Sample menu, tables and manager are ready.')
    }
  } finally {
    await client.close()
  }
}
