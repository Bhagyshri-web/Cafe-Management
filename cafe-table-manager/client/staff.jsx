import React, { useState } from 'react'
import { api, useData, money, Brand, Message, OrderCard } from './shared.jsx'

const actions = { Available: ['open', 'Open table'], Occupied: ['close', 'Close table'], Cleaning: ['clean', 'Mark clean'] }
const nextStatuses = { Pending: 'Received', Received: 'Preparing', Preparing: 'Ready', Ready: 'Served' }
const tabs = { tables: 'Tables', orders: 'Orders', kitchen: 'Kitchen', menu: 'Menu', accounts: 'Staff', settings: 'Settings', audit: 'Audit log' }
const accessTabs = {
  manager: Object.keys(tabs),
  staff: ['tables', 'orders', 'kitchen'],
  kitchen: ['kitchen'],
}
const emptyItem = { id: '', name: '', category: '', description: '', price: '', available: true }

function Result({ request, empty, children }) {
  if (request.error) return <Message error={request.error} />
  if (request.data === undefined) return <p>Loading…</p>
  if (Array.isArray(request.data) && !request.data.length) return <p className="muted">{empty}</p>
  return children
}

function Login({ onLogin }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  async function login(event) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try { onLogin(await api('/staff/login', 'POST', Object.fromEntries(new FormData(event.currentTarget)))) }
    catch (problem) { setError(problem) }
    finally { setBusy(false) }
  }
  return <main className="shell login"><div className="panel">
    <p className="eyebrow">CAFÉ OPERATIONS</p><h1>Staff sign-in</h1>
    <form onSubmit={login} className="form-stack">
      <label>Email<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button className="button" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
    <Message error={error} />
  </div></main>
}

function Tables({ user, run, busy }) {
  const tables = useData('/staff/tables', 5000)
  const [selected, setSelected] = useState('')
  const [qr, setQR] = useState(null)
  const current = tables.data?.find(table => table._id === selected)
  const devices = useData(current?.status === 'Occupied' ? '/staff/tables/' + selected + '/devices' : null, 3000)
  const orders = useData(selected ? '/staff/orders?table=' + selected : null, 4000)
  const base = '/staff/tables/' + selected

  function select(id) { setSelected(id); setQR(null) }
  function change(action) {
    if (action === 'close' && !window.confirm('Close this visit and revoke ordering access for all guest devices?')) return
    run(async () => {
      await api(base + '/status', 'POST', { action })
      tables.reload(); orders.reload(); devices.reload()
    }, 'Table updated.')
  }

  return <>
    <div className="section-heading"><div><h2>Tables</h2><p>Select a table to manage its visit, devices, and orders.</p></div>
      {user.role === 'manager' && <form className="inline-form" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const id = new FormData(form).get('id')
        run(async () => { await api('/staff/tables', 'POST', { id }); form.reset(); tables.reload(); select(id) }, 'Table added.')
      }}>
        <label>New table ID<input name="id" placeholder="T-09" pattern="T-[0-9]{2,4}" required /></label>
        <button className="button small" disabled={busy}>Add table</button>
      </form>}
    </div>
    <Result request={tables} empty="No tables have been added."><div className="table-grid">
      {tables.data?.map(table => <button className={'table-tile ' + (selected === table._id ? 'selected' : '')} key={table._id} onClick={() => select(table._id)} aria-pressed={selected === table._id}>
        <strong>{table._id}</strong><span className={'pill ' + table.status.toLowerCase()}>{table.expired ? 'Visit expired' : table.status}</span>
      </button>)}
    </div></Result>
    {current && <section className="panel table-detail">
      <div className="split wrap"><h3>Table {selected}</h3>
        <div className="button-group">
          <button className="button outline small" disabled={busy} onClick={() => run(async () => setQR(await api(base + '/qr')))}>Show QR</button>
          <button className="button small" disabled={busy} onClick={() => change(actions[current.status][0])}>{actions[current.status][1]}</button>
        </div>
      </div>
      {qr && <div className="qr-card">
        <h3>Copper &amp; Bean Café · {selected}</h3>
        <img src={qr.image} alt={'Menu QR code for ' + selected} width="210" height="210" />
        <a className="qr-url" href={qr.url}>{qr.url}</a>
        <button className="button small no-print" onClick={() => window.print()}>Print QR</button>
      </div>}
      {current.status === 'Occupied' && !current.expired && <>
        <form className="inline-form pairing-form" onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget
          const code = new FormData(form).get('code')
          run(async () => { await api(base + '/approve', 'POST', { code }); form.reset(); devices.reload() }, 'Device approved. The guest can now enable ordering.')
        }}>
          <label>Pairing code<input name="code" inputMode="numeric" autoComplete="off" pattern="[0-9]{8}" maxLength={8} placeholder="8 digits" required /></label>
          <button className="button small" disabled={busy}>Approve device</button>
          <small>Confirm the guest is seated at this table before entering their code.</small>
        </form>
        <h4>Approved devices</h4>
        <Result request={devices} empty="No devices have enabled ordering yet.">
          <ul className="record-list">{devices.data?.map(device => <li className="split" key={device.publicId}>
            <span>Device {device.publicId.slice(0, 6)} · {new Date(device.createdAt).toLocaleTimeString('en-IN')}</span>
            <button className="button outline small" disabled={busy} onClick={() => run(async () => {
              await api(base + '/revoke', 'POST', { device: device.publicId }); devices.reload()
            }, 'Device access revoked.')}>Revoke</button>
          </li>)}</ul>
        </Result>
      </>}
      <h4>Table orders</h4>
      <Result request={orders} empty="No orders for this table."><div className="order-grid">
        {orders.data?.map(order => <OrderCard key={order._id} order={order} />)}
      </div></Result>
    </section>}
  </>
}

function StaffOrders({ kitchen, run, busy }) {
  const orders = useData('/staff/orders' + (kitchen ? '?view=kitchen' : ''), 3500)
  function change(order, status) {
    run(async () => {
      await api('/staff/orders/' + order._id + '/status', 'POST', { status })
      orders.reload()
    }, 'Order updated.')
  }
  return <>
    <div className="section-heading"><div><h2>{kitchen ? 'Kitchen queue' : 'Orders'}</h2>
      <p>{kitchen ? 'Approved orders ready for the kitchen team.' : 'Review, approve, and manage dine-in orders.'}</p></div></div>
    <Result request={orders} empty="No orders in this view."><div className="order-grid">
      {orders.data?.map(order => <OrderCard key={order._id} order={order}>
        {nextStatuses[order.status] && <div className="button-group order-actions">
          <button className="button small" disabled={busy} onClick={() => change(order, nextStatuses[order.status])}>
            {order.status === 'Pending' ? 'Approve order' : 'Mark ' + nextStatuses[order.status].toLowerCase()}
          </button>
          {!kitchen && <button className="button outline small" disabled={busy} onClick={() => change(order, 'Cancelled')}>Cancel order</button>}
        </div>}
      </OrderCard>)}
    </div></Result>
  </>
}

function MenuManager({ run, busy }) {
  const menu = useData('/menu')
  const [edit, setEdit] = useState(emptyItem)
  const [existing, setExisting] = useState(false)
  function update(event) {
    const { name, value, checked, type } = event.target
    setEdit(item => ({ ...item, [name]: type === 'checkbox' ? checked : value }))
  }
  function save(event) {
    event.preventDefault()
    run(async () => {
      await api('/staff/menu', 'PUT', { ...edit, price: Math.round(Number(edit.price) * 100) })
      setEdit(emptyItem); setExisting(false); menu.reload()
    }, 'Menu item saved.')
  }
  return <>
    <div className="section-heading"><h2>Menu management</h2></div>
    <div className="staff-columns">
      <div className="panel"><h3>{existing ? 'Edit item' : 'Add menu item'}</h3>
        <form className="form-stack" onSubmit={save}>
          <label>Item ID<input name="id" value={edit.id} onChange={update} disabled={existing} pattern="[a-z0-9-]{1,50}" maxLength={50} required /></label>
          <label>Name<input name="name" value={edit.name} onChange={update} maxLength={80} required /></label>
          <label>Category<input name="category" value={edit.category} onChange={update} maxLength={40} required /></label>
          <label>Description<textarea name="description" value={edit.description} onChange={update} maxLength={200} /></label>
          <label>Price in rupees<input name="price" type="number" min="0.01" max="100000" step="0.01" value={edit.price} onChange={update} required /></label>
          <label className="check"><input name="available" type="checkbox" checked={edit.available} onChange={update} /> Available to order</label>
          <div className="button-group"><button className="button" disabled={busy}>Save item</button>
            {existing && <button className="button outline" type="button" onClick={() => { setEdit(emptyItem); setExisting(false) }}>New item</button>}</div>
        </form>
      </div>
      <div className="panel"><h3>Current menu</h3>
        <Result request={menu} empty="No menu items."><ul className="record-list">{menu.data?.map(({ _id, ...item }) => <li className="split wrap" key={_id}>
          <div><strong>{item.name}</strong><small>{money(item.price)} · {item.available ? 'Available' : 'Sold out'}</small></div>
          <div className="button-group">
            <button className="button outline small" onClick={() => { setEdit({ ...item, id: _id, price: item.price / 100 }); setExisting(true) }}>Edit</button>
            <button className="button outline small" disabled={busy} onClick={() => run(async () => {
              await api('/staff/menu', 'PUT', { ...item, id: _id, available: !item.available }); menu.reload()
            }, 'Availability updated.')}>{item.available ? 'Mark sold out' : 'Restock'}</button>
          </div>
        </li>)}</ul></Result>
      </div>
    </div>
  </>
}

function RoleOptions() {
  return <><option value="staff">Floor staff</option><option value="kitchen">Kitchen</option><option value="manager">Manager</option></>
}
function AccountRow({ account, self, run, busy, reload }) {
  const [role, setRole] = useState(account.role)
  const [active, setActive] = useState(account.active)
  return <li>
    <form className="inline-form wrap" onSubmit={event => {
      event.preventDefault()
      run(async () => {
        await api('/staff/accounts/' + account._id, 'PUT', { active, role }); reload()
      }, 'Staff access updated.')
    }}>
      <strong>{account.email}</strong>
      <label>Role<select value={role} onChange={event => setRole(event.target.value)} disabled={self}><RoleOptions /></select></label>
      <label className="check"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} disabled={self} /> Active</label>
      {!self && <button className="button outline small" disabled={busy}>Save access</button>}
    </form>
  </li>
}
function Accounts({ user, run, busy }) {
  const accounts = useData('/staff/accounts')
  return <>
    <div className="section-heading"><h2>Staff accounts</h2></div>
    <div className="staff-columns">
      <form className="panel form-stack" onSubmit={event => {
        event.preventDefault()
        const form = event.currentTarget
        const data = Object.fromEntries(new FormData(form))
        run(async () => { await api('/staff/accounts', 'POST', data); form.reset(); accounts.reload() }, 'Staff account created.')
      }}>
        <h3>Add staff member</h3>
        <label>Email<input name="email" type="email" required /></label>
        <label>Initial password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required /></label>
        <label>Role<select name="role"><RoleOptions /></select></label>
        <button className="button" disabled={busy}>Create account</button>
      </form>
      <div className="panel"><h3>Current staff</h3>
        <Result request={accounts} empty="No staff accounts."><ul className="record-list">
          {accounts.data?.map(account => <AccountRow key={account._id} account={account} self={user.email === account.email} run={run} busy={busy} reload={accounts.reload} />)}
        </ul></Result>
      </div>
    </div>
  </>
}

function Settings({ run, busy }) {
  const settings = useData('/staff/settings')
  return <><div className="section-heading"><h2>Ordering settings</h2></div><div className="panel">
    <Result request={settings}><label className="check">
      <input type="checkbox" checked={settings.data?.approval ?? false} disabled={busy} onChange={event => {
        const approval = event.target.checked
        run(async () => { await api('/staff/settings', 'PUT', { approval }); settings.reload() }, 'Ordering settings saved.')
      }} /> Require staff approval for each new order
    </label><p>When enabled, new orders appear in Orders first. Staff must approve each one before the kitchen can see it.</p></Result>
  </div></>
}
function Audit() {
  const audit = useData('/staff/audit', 5000)
  return <><div className="section-heading"><h2>Audit log</h2></div><div className="panel">
    <Result request={audit} empty="No activity recorded."><ul className="record-list">
      {audit.data?.map(entry => <li className="split wrap" key={entry._id}>
        <div><strong>{entry.action.replaceAll('.', ' · ').replaceAll('_', ' ')}</strong><small>{entry.actor}{entry.tableId && ' · ' + entry.tableId}{entry.orderId && ' · #' + entry.orderId.slice(-6).toUpperCase()}</small></div>
        <small>{new Date(entry.at).toLocaleString('en-IN')}</small>
      </li>)}
    </ul></Result>
  </div></>
}

function Dashboard({ user, signOut }) {
  const [active, setActive] = useState(accessTabs[user.role][0])
  const [feedback, setFeedback] = useState({})
  const [busy, setBusy] = useState(false)
  async function run(work, message) {
    setBusy(true)
    setFeedback({})
    try { await work(); setFeedback({ message }) }
    catch (error) { setFeedback({ error }) }
    finally { setBusy(false) }
  }
  const Active = { tables: Tables, orders: StaffOrders, kitchen: StaffOrders, menu: MenuManager, accounts: Accounts, settings: Settings, audit: Audit }[active]
  return <main className="shell dashboard">
    <div className="dashboard-head split wrap">
      <div><p className="eyebrow">CAFÉ OPERATIONS</p><h1>Staff dashboard</h1><p>{user.email} · {user.role}</p></div>
      <button className="button outline small" onClick={() => run(signOut)} disabled={busy}>Sign out</button>
    </div>
    <nav className="filter-bar" aria-label="Staff navigation">
      {accessTabs[user.role].map(tab => <button key={tab} className={tab === active ? 'selected' : ''} aria-pressed={tab === active} disabled={busy} onClick={() => { setActive(tab); setFeedback({}) }}>{tabs[tab]}</button>)}
    </nav>
    <Message {...feedback} />
    <Active key={active} user={user} kitchen={active === 'kitchen'} run={run} busy={busy} />
  </main>
}

export default function Staff() {
  const session = useData('/staff/me')
  const [user, setUser] = useState(undefined)
  const current = user === undefined ? session.data : user
  async function signOut() {
    try { await api('/staff/logout', 'POST') }
    catch (error) { if (![401, 403].includes(error.status)) throw error }
    setUser(null)
  }
  return <>
    <header className="site-header"><div className="shell topbar"><Brand /><a href="/">Customer site ↗</a></div></header>
    {current ? <Dashboard user={current} signOut={signOut} />
      : session.error && ![401, 403].includes(session.error.status) && user === undefined
        ? <main className="shell login"><Message error={session.error} /><button className="button" onClick={session.reload}>Try again</button></main>
        : user === null || session.error
          ? <Login onLogin={setUser} />
          : <main className="shell login"><p>Checking staff access…</p></main>}
  </>
}
