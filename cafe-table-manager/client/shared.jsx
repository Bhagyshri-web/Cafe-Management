import React, { useEffect, useState } from 'react'

export async function api(path, method = 'GET', data = {}) {
  const response = await fetch('/api' + path, {
    method, credentials: 'same-origin',
    ...(method !== 'GET' && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    const error = new Error(payload.error || 'Unable to reach the café. Please try again.')
    error.status = response.status
    throw error
  }
  return response.json()
}

export function useData(path, interval = 0) {
  const [snapshot, setSnapshot] = useState({})
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!path) return
    let active = true
    let timer
    async function load() {
      try {
        const data = await api(path)
        if (active) setSnapshot({ path, data })
      } catch (error) {
        if (active) setSnapshot({ path, error })
      } finally {
        if (active && interval) timer = setTimeout(load, interval)
      }
    }
    load()
    return () => { active = false; clearTimeout(timer) }
  }, [path, interval, revision])
  return { ...(path === snapshot.path && snapshot), reload: () => setRevision(value => value + 1) }
}

export const money = paise => new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', maximumFractionDigits: paise % 100 ? 2 : 0,
}).format(paise / 100)

export function Brand() {
  return <a className="brand" href="/" aria-label="Copper and Bean Café home">
    <span className="brand-icon" aria-hidden="true">☕︎</span>
    <span>Copper <i>&amp;</i> Bean<small>CAFÉ</small></span>
  </a>
}

export function Message({ error, message }) {
  return error ? <p className="notice error" role="alert">{error.message || error}</p>
    : message ? <p className="notice" role="status">{message}</p> : null
}

export function OrderCard({ order, children }) {
  return <article className="order-card">
    <div className="split"><strong>{order.tableId} · #{order._id.slice(-6).toUpperCase()}</strong>
      <span className={'pill ' + order.status.toLowerCase()}>{order.status}</span></div>
    <ul>{order.items.map(item => <li key={item.id}>{item.quantity} × {item.name}</li>)}</ul>
    <div className="split"><strong>{money(order.total)}</strong>
      <small>{new Date(order.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</small></div>
    {children}
  </article>
}
