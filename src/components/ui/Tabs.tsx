'use client'

import { useId, useState, type ReactNode } from 'react'
import styles from './Tabs.module.css'

export interface TabItem {
  id: string
  label: string
  content: ReactNode
}

export interface TabsProps {
  items: TabItem[]
  initialId?: string
  label?: string
}

/** Accessible tab list: arrow-key navigation, roving focus, aria wiring. */
export function Tabs({ items, initialId, label = 'Sections' }: TabsProps) {
  const baseId = useId()
  const [active, setActive] = useState(initialId ?? items[0]?.id)

  function onKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return
    e.preventDefault()
    let next = index
    if (e.key === 'ArrowRight') next = (index + 1) % items.length
    else if (e.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    const target = items[next]
    setActive(target.id)
    document.getElementById(`${baseId}-tab-${target.id}`)?.focus()
  }

  return (
    <div className={styles.tabs}>
      <div className={styles.tablist} role="tablist" aria-label={label}>
        {items.map((item, i) => {
          const selected = item.id === active
          return (
            <button
              key={item.id}
              id={`${baseId}-tab-${item.id}`}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${item.id}`}
              tabIndex={selected ? 0 : -1}
              className={`${styles.tab} ${selected ? styles.active : ''}`}
              onClick={() => setActive(item.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
            >
              {item.label}
            </button>
          )
        })}
      </div>
      {items.map((item) => (
        <div
          key={item.id}
          id={`${baseId}-panel-${item.id}`}
          role="tabpanel"
          aria-labelledby={`${baseId}-tab-${item.id}`}
          hidden={item.id !== active}
          className={styles.panel}
        >
          {item.id === active ? item.content : null}
        </div>
      ))}
    </div>
  )
}
