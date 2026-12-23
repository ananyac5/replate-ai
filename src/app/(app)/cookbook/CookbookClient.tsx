
'use client'

import { useState, useSyncExternalStore, useRef } from 'react'
import type { StarterRecipe } from '../../../lib/app/starter-recipes.ts'
import styles from './cookbook.module.css'

const FILTERS = [
  'All recipes',
  'Quick & easy',
  'Budget-friendly',
  'Vegetarian',
  'Vegan',
  'Favorites',
] as const

type Filter = (typeof FILTERS)[number]

const STORAGE_KEY = 'replate-cookbook-favorites'
const FAVORITES_EVENT = 'replate-favorites-change'

function subscribe(callback: () => void) {
  window.addEventListener('storage', callback)
  window.addEventListener(FAVORITES_EVENT, callback)

  return () => {
    window.removeEventListener('storage', callback)
    window.removeEventListener(FAVORITES_EVENT, callback)
  }
}

function getSnapshot() {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '[]'
  } catch {
    return '[]'
  }
}

function getServerSnapshot() {
  return '[]'
}

function parseFavorites(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)

    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

export function CookbookClient({
  recipes,
}: {
  recipes: StarterRecipe[]
}) {
  const [filter, setFilter] = useState<Filter>('All recipes')
  const [activeIndex, setActiveIndex] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [storageError, setStorageError] = useState(false)

  const touchStart = useRef<number | null>(null)

  const storedFavorites = useSyncExternalStore(
    subscribe,
    getSnapshot,
    getServerSnapshot,
  )

  const favorites = parseFavorites(storedFavorites)

  const filtered = recipes.filter((recipe) => {
    switch (filter) {
      case 'Quick & easy':
        return recipe.prepMinutes <= 20

      case 'Budget-friendly':
        return recipe.costPerServing <= 1.5

      case 'Vegetarian':
        return recipe.tags.includes('compatible:vegetarian')

      case 'Vegan':
        return recipe.tags.includes('compatible:vegan')

      case 'Favorites':
        return favorites.includes(recipe.slug)

      default:
        return true
    }
  })

  const index = Math.min(
    activeIndex,
    Math.max(0, filtered.length - 1),
  )

  const current = filtered[index]

  function chooseFilter(next: Filter) {
    setFilter(next)
    setActiveIndex(0)
    setExpanded(false)
  }

  function navigate(direction: number) {
    if (!filtered.length) return

    setActiveIndex(
      (index + direction + filtered.length) % filtered.length,
    )

    setExpanded(false)
  }

  function toggleFavorite(slug: string) {
    const latest = parseFavorites(getSnapshot())

    const next = latest.includes(slug)
      ? latest.filter((id) => id !== slug)
      : [...latest, slug]

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      window.dispatchEvent(new Event(FAVORITES_EVENT))
      setStorageError(false)
    } catch {
      setStorageError(true)
    }

    setExpanded(false)
  }

  function surpriseMe() {
    if (filtered.length <= 1) return

    const offset =
      1 + Math.floor(Math.random() * (filtered.length - 1))

    navigate(offset)
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <p className={styles.kicker}>YOUR LITTLE COOKBOOK</p>

        <h1>What are you craving?</h1>

        <p>
          A little inspiration for something delicious.
        </p>
      </header>

      <div className={styles.toolbar}>
        <div className={styles.filters} aria-label="Recipe filters">
          {FILTERS.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={filter === item}
              className={`${styles.filter} ${
                filter === item ? styles.filterActive : ''
              }`}
              onClick={() => chooseFilter(item)}
            >
              {item}
              {item === 'Favorites' && ` (${favorites.length})`}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={styles.surprise}
          onClick={surpriseMe}
          disabled={filtered.length <= 1}
        >
          Surprise me
        </button>
      </div>

      {storageError && (
        <p role="alert">
          Favorites could not be saved on this browser.
        </p>
      )}

      {!current ? (
        <section className={styles.empty}>
          <h2>
            {filter === 'Favorites'
              ? 'A little space for your favorites.'
              : 'Nothing on the menu just yet.'}
          </h2>

          <p>
            {filter === 'Favorites'
              ? 'Tap the heart on a recipe you love to save it here.'
              : 'Try another category to discover more recipes.'}
          </p>

          <button
            type="button"
            className={styles.primary}
            onClick={() => chooseFilter('All recipes')}
          >
            Explore recipes
          </button>
        </section>
      ) : (
        <>
          <article
            className={styles.recipeCard}
            onTouchStart={(event) => {
              touchStart.current = event.touches[0].clientX
            }}
            onTouchEnd={(event) => {
              if (touchStart.current === null) return

              const distance =
                touchStart.current - event.changedTouches[0].clientX

              if (Math.abs(distance) > 65) {
                navigate(distance > 0 ? 1 : -1)
              }

              touchStart.current = null
            }}
            onTouchCancel={() => {
              touchStart.current = null
            }}
          >
            <div className={styles.imageRegion}>
              <svg
                viewBox="0 0 120 120"
                width="100"
                height="100"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="60" cy="65" r="39" />
                <circle cx="60" cy="65" r="28" />
                <path d="M43 15Q35 25 43 33" />
                <path d="M60 10Q52 20 60 29" />
                <path d="M77 15Q69 25 77 33" />
              </svg>

              <button
                type="button"
                className={`${styles.heart} ${
                  favorites.includes(current.slug)
                    ? styles.heartActive
                    : ''
                }`}
                aria-label={
                  favorites.includes(current.slug)
                    ? `Remove ${current.title} from favorites`
                    : `Save ${current.title} to favorites`
                }
                aria-pressed={favorites.includes(current.slug)}
                onClick={() => toggleFavorite(current.slug)}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill={
                    favorites.includes(current.slug)
                      ? 'currentColor'
                      : 'none'
                  }
                  stroke="currentColor"
                  strokeWidth="1.7"
                  aria-hidden="true"
                >
                  <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" />
                </svg>
              </button>
            </div>

            <div className={styles.recipeContent}>
              <p className={styles.kicker}>
                A LITTLE MEAL INSPIRATION
              </p>

              <h2>{current.title}</h2>

              <div className={styles.metadata}>
                <span>{current.prepMinutes} min</span>
                <span>{current.servings} servings</span>
                <span>
                  Est. ${current.costPerServing.toFixed(2)} / serving
                </span>
              </div>

              <div className={styles.tags}>
                {current.tags.includes('compatible:vegan') && (
                  <span>Vegan</span>
                )}

                {current.tags.includes('compatible:vegetarian') &&
                  !current.tags.includes('compatible:vegan') && (
                    <span>Vegetarian</span>
                  )}

                {current.prepMinutes <= 20 && (
                  <span>Quick & easy</span>
                )}
              </div>

              <button
                type="button"
                className={styles.primary}
                aria-expanded={expanded}
                aria-controls="recipe-details"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? 'Hide recipe' : 'Explore recipe'}
              </button>

              {expanded && (
                <section
                  id="recipe-details"
                  className={styles.details}
                >
                  <h3>What you&apos;ll need</h3>

                  <ul className={styles.ingredients}>
                    {current.ingredients.map((ingredient, i) => (
                      <li key={`${ingredient.name}-${i}`}>
                        <span>{ingredient.name}</span>
                        <strong>
                          {ingredient.quantity} {ingredient.unit}
                        </strong>
                      </li>
                    ))}
                  </ul>

                  <h3>Let&apos;s make something delicious.</h3>

                  <p>{current.instructions}</p>

                  <small>
                    Check ingredient labels and suitability for
                    your own dietary needs.
                  </small>
                </section>
              )}
            </div>
          </article>

          <div className={styles.carouselControls}>
            <button
              type="button"
              aria-label="Previous recipe"
              disabled={filtered.length <= 1}
              onClick={() => navigate(-1)}
            >
              ←
            </button>

            <span aria-live="polite">
              {index + 1} of {filtered.length} recipes
            </span>

            <button
              type="button"
              aria-label="Next recipe"
              disabled={filtered.length <= 1}
              onClick={() => navigate(1)}
            >
              →
            </button>
          </div>
        </>
      )}

      <footer className={styles.footer}>
        <p>
          Good food, at your own pace.
        </p>

        <small>
          Recipe costs are estimates. Favorites are saved on
          this browser. Exploring recipes does not change your
          meal plan or inventory.
        </small>
      </footer>
    </main>
  )
}
