import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { api, useData, money, Brand, Message, OrderCard } from './shared.jsx'
import Staff from './staff.jsx'
import './style.css'

const categories = ['Momos', 'Pizza', 'Sandwiches', 'Sides', 'Chai & Coffee', 'Coolers', 'Sweet Bites']
const categoryIcons = {
  Momos: '♨', Pizza: '◔', Sandwiches: '▱', Sides: '✷',
  'Chai & Coffee': '☕︎', Coolers: '❄', 'Street Bites': '✷', 'Café Plates': '♨', 'Sweet Bites': '✿',
  Coffee: '☕︎', 'Cold drinks': '❄', Kitchen: '♨', Bakery: '✿',
}
const dishPhotos = new Map([
  ['tandoori-paneer-momos', 'tandoori-paneer-momos.webp'],
  ['paneer-tikka-pizza', 'paneer-tikka-pizza.webp'],
  ['bombay-grilled-sandwich', 'bombay-grilled-sandwich.webp'],
])
const guestStates = {
  closed: 'This table is closed. Ask a member of staff to open it for your visit.',
  join: 'Join this table and show your pairing code to a member of staff.',
  pending: 'Waiting for staff approval. Show your pairing code to a member of staff at your table.',
  approved: 'Staff approved your device. Continue to enable ordering.',
  expired: 'Your access or pairing code expired. Request a new code if you are still at the table.',
  authorized: 'This device can order for your current visit.',
}

function Customer({ table }) {
  const menu = useData('/menu')
  const tablePath = table ? '/table/' + table : null
  const access = useData(tablePath, 2200)
  const state = access.data?.state
  const orders = useData(state === 'authorized' ? tablePath + '/orders' : null, 3000)
  const [category, setCategory] = useState('All items')
  const [cart, setCart] = useState({})
  const [showCart, setShowCart] = useState(false)
  const [pair, setPair] = useState(null)
  const [error, setError] = useState(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const cartPanel = useRef(null)
  const pending = useRef(false)
  const key = useRef(null)
  const rank = name => {
    const index = categories.indexOf(name)
    return index === -1 ? categories.length : index
  }
  const menuItems = [...(menu.data || [])].sort((first, second) => rank(first.category) - rank(second.category))
  const tabs = ['All items', ...new Set(menuItems.map(item => item.category))]
  const visible = menuItems
    .filter(item => category === 'All items' || item.category === category)
    .sort((first, second) => Number(dishPhotos.has(second._id)) - Number(dishPhotos.has(first._id)))
  const cartItems = menuItems.filter(item => cart[item._id])
  const count = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0)
  const total = cartItems.reduce((sum, item) => sum + item.price * cart[item._id], 0)

  useEffect(() => {
    if (showCart) cartPanel.current?.scrollIntoView({ block: 'start' })
  }, [showCart])

  function quantity(id, change) {
    if (pending.current) return
    setCart(current => {
      const next = { ...current }
      next[id] = Math.max(0, Math.min(20, (next[id] || 0) + change))
      if (!next[id]) delete next[id]
      return next
    })
    key.current = null
    setMessage('')
  }

  async function act(work) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(null)
    try { await work() } catch (problem) { setError(problem) }
    finally { setBusy(false); pending.current = false; access.reload() }
  }

  function join() {
    act(async () => setPair(await api(tablePath + '/join', 'POST')))
  }
  function claim() {
    act(async () => {
      await api(tablePath + '/claim', 'POST')
      setPair(null)
    })
  }
  function submit() {
    act(async () => {
      key.current ||= crypto.randomUUID()
      const order = await api(tablePath + '/orders', 'POST', {
        key: key.current, items: cartItems.map(item => ({ id: item._id, quantity: cart[item._id] })),
      })
      key.current = null
      setCart({})
      setShowCart(false)
      setMessage(order.status === 'Pending' ? 'Order sent for staff approval.' : 'Order sent to the kitchen.')
      orders.reload()
    })
  }

  return <>
    <header className="site-header"><div className="shell topbar">
      <Brand />
      <nav aria-label="Main navigation">
        <a href="#menu">Menu</a><a href="#visit">Visit</a>
        <button className="button small" onClick={() => setShowCart(open => !open)} aria-expanded={showCart}>
          Cart <span className="cart-count">{count}</span>
        </button>
      </nav>
    </div></header>

    <main className="shell">
      {!table && <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow">CHHATRAPATI SAMBHAJINAGAR</p>
          <h1>Good coffee.<br /><em>Slow mornings.</em></h1>
          <p>Share a plate of momos, order a paneer tikka pizza, or grab a Bombay grilled sandwich with your coffee.</p>
          <a className="button" href="#menu">Explore the menu <span aria-hidden="true">↓</span></a>
        </div>
        <div className="hero-image">
          <img src="/images/cafe.jpg" alt="Cappuccino with latte art on a warm walnut table" fetchPriority="high" />
        </div>
      </section>}

      {table && <section className="table-callout" aria-label="Dine-in access">
        <div><p className="eyebrow">DINE-IN</p><h1>Table {table}</h1><p>{guestStates[state] || 'Checking table access…'}</p></div>
        <div className="pair-actions">
          {['join', 'expired'].includes(state) && <button className="button" onClick={join} disabled={busy}>Join table</button>}
          {state === 'pending' && pair && <div className="pair-code">
            <strong>{pair.code}</strong><small>Expires at {new Date(pair.expiresAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</small>
          </div>}
          {state === 'pending' && !pair && <button className="button outline" onClick={join} disabled={busy}>Get new code</button>}
          {state === 'approved' && <button className="button" onClick={claim} disabled={busy}>Enable ordering</button>}
          {state === 'authorized' && <span className="pill available">Approved</span>}
        </div>
      </section>}

      <Message error={error || access.error} message={message} />
      {showCart && <section className="cart-panel" aria-label="Cart" ref={cartPanel}>
        <div className="split"><h2>Your cart</h2><button className="button outline small" onClick={() => setShowCart(false)}>Close cart</button></div>
        {!cartItems.length && <p>Your cart is empty.</p>}
        {cartItems.map(item => <div className="cart-row" key={item._id}>
          <div><strong>{item.name}</strong><small>{item.available ? money(item.price) : 'Sold out'}</small></div>
          <div className="quantity">
            <button disabled={busy} onClick={() => quantity(item._id, -1)} aria-label={'Remove one ' + item.name}>−</button>
            <span>{cart[item._id]}</span>
            <button disabled={busy || !item.available || cart[item._id] === 20} onClick={() => quantity(item._id, 1)} aria-label={'Add one ' + item.name}>+</button>
          </div>
        </div>)}
        {cartItems.length > 0 && <div className="cart-total split"><strong>Total {money(total)}</strong>
          {state === 'authorized'
            ? <button className="button" onClick={submit} disabled={busy || cartItems.some(item => !item.available)}>Place order</button>
            : <small>{table ? 'Join the table to place your order.' : 'Scan your table’s QR to order.'}</small>}
        </div>}
      </section>}

      <section id="menu" className="menu-section">
        <div className="section-heading"><h2>Our menu</h2>
          <p>All prices in INR</p></div>
        <div className="filter-bar" aria-label="Filter menu">
          {tabs.map(tab => <button key={tab} className={category === tab ? 'selected' : ''} aria-pressed={category === tab} onClick={() => setCategory(tab)}>{tab}</button>)}
        </div>
        <Message error={menu.error} />
        {!menu.data && !menu.error && <p>Loading the menu…</p>}
        {menu.data && !visible.length && <p>There are no items in this category.</p>}
        <div className="menu-grid">
          {visible.map(item => <article className={dishPhotos.has(item._id) ? 'menu-card menu-card-photo' : 'menu-card'} key={item._id}>
            {dishPhotos.has(item._id) && <img className="dish-photo" src={'/images/' + dishPhotos.get(item._id)} alt="" loading="lazy" />}
            <div className="menu-card-top">
              <span className="menu-icon" aria-hidden="true">{categoryIcons[item.category] || '✦'}</span>
              <p className="eyebrow">{item.category}</p>
            </div>
            <div className="menu-info"><h3>{item.name}</h3><p>{item.description}</p></div>
            <div className="menu-price split">
              <strong>{money(item.price)}</strong>
              <button className="button outline small" disabled={busy || !item.available || (cart[item._id] || 0) === 20} onClick={() => quantity(item._id, 1)} aria-label={'Add ' + item.name}>
                {item.available ? 'Add +' : 'Sold out'}
              </button>
            </div>
          </article>)}
        </div>
      </section>

      {state === 'authorized' && <section className="orders-section">
        <div className="section-heading"><h2>Your orders</h2></div>
        <Message error={orders.error} />
        {orders.data?.length === 0 && <p>Orders from this visit will appear here.</p>}
        <div className="order-grid">{orders.data?.map(order => <OrderCard key={order._id} order={order} />)}</div>
      </section>}

      <section className="visit-section" id="visit">
        <div><h2>Visit the café</h2></div>
        <div><h3>Where to find us</h3><p>Chhatrapati Sambhajinagar, Maharashtra</p></div>
        <div><h3>Opening hours</h3><p>Daily · 9:00 am to 9:00 pm</p></div>
      </section>
    </main>
    <footer className="site-footer"><div className="shell split"><Brand /><a href="/staff">Staff sign-in ↗</a></div></footer>
    {count > 0 && !showCart && <div className="mobile-cart">
      <button className="button" onClick={() => setShowCart(true)}>
        <span>View cart <small>· {count} {count === 1 ? 'item' : 'items'}</small></span>
        <strong>{money(total)}</strong>
      </button>
    </div>}
  </>
}

const path = window.location.pathname
const match = /^\/table\/(T-\d{2,4})\/?$/.exec(path)
createRoot(document.getElementById('root')).render(/^\/staff\/?$/.test(path) ? <Staff /> : <Customer table={match?.[1]} />)
