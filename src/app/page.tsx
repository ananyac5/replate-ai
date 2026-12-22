import Link from 'next/link'
import { SiteHeader } from '../components/site/SiteHeader.tsx'
import { SiteFooter } from '../components/site/SiteFooter.tsx'
import { Button } from '../components/ui/Button.tsx'
import { Badge } from '../components/ui/Badge.tsx'
import styles from './landing.module.css'

const FEATURES = [
  {
    kicker: 'Inventory urgency',
    title: 'Know what to cook first',
    body: 'Every ingredient gets an urgency score from its expiry date, how perishable it is, and how it is stored — so the food closest to spoiling rises to the top of your plan.',
  },
  {
    kicker: 'Budget-aware optimization',
    title: 'Plan around what you can spend',
    body: 'Meals are chosen to use what you already own first and keep any extra grocery spend inside your weekly budget, with exact-cent accounting and no hidden costs.',
  },
  {
    kicker: 'Adaptive replanning',
    title: 'Plans that adjust to real life',
    body: 'Cook something, skip a night, buy groceries, or change your budget — the plan recalculates only what is left, keeps finished meals fixed, and explains every change.',
  },
]

const STEPS = [
  { n: '1', title: 'Add your kitchen', body: 'Log the ingredients you have, with quantities and expiry dates. Set a weekly budget and any dietary needs.' },
  { n: '2', title: 'Get a rescue plan', body: 'A week of meals built around what expires first and what fits your budget, with a clear reason behind each choice.' },
  { n: '3', title: 'Adapt as you go', body: 'Mark meals cooked or skipped and update inventory. The plan replans the rest and shows what changed and why.' },
]

export default function LandingPage() {
  return (
    <>
      <SiteHeader />
      <main className={styles.main}>
        <section className={styles.hero}>
          <div className={styles.heroContent}>
            <Badge tone="sage" dot>Food rescue for students</Badge>
            <h1 className={styles.heroTitle}>Eat well. Spend less. Waste nothing.</h1>
            <p className={styles.heroLead}>
              RePlate AI turns the food already in your kitchen into a week of budget-aware meals,
              putting the ingredients closest to spoiling first — so less ends up in the bin and more
              stays in your budget.
            </p>
            <div className={styles.heroActions}>
              <Link href="/signup">
                <Button size="lg">Get started</Button>
              </Link>
              <Link href="/demo">
                <Button size="lg" variant="secondary">Explore demo</Button>
              </Link>
            </div>
            <p className={styles.heroNote}>No credit card. Built on AWS Amplify.</p>
          </div>
          <div className={styles.heroArt} aria-hidden="true">
            <PlateArt />
          </div>
        </section>

        <section id="problem" className={styles.problem}>
          <div className={styles.problemGrid}>
            <div>
              <h2 className={styles.sectionTitle}>The student food squeeze</h2>
              <p className={styles.sectionLead}>
                College life runs on tight grocery budgets and unpredictable schedules. Ingredients get
                bought with good intentions, then sit forgotten until they spoil — wasting both food and
                the money that bought it. Most meal apps hand you recipes but ignore what you already have,
                what it costs, and what is about to go off.
              </p>
            </div>
            <ul className={styles.painList}>
              <li><strong>Limited budgets.</strong> Every dollar of wasted food is a dollar that could have gone further.</li>
              <li><strong>Busy, changing weeks.</strong> A plan made on Sunday rarely survives to Thursday.</li>
              <li><strong>Forgotten ingredients.</strong> Food expires at the back of the fridge, unseen and unused.</li>
            </ul>
          </div>
        </section>

        <section id="features" className={styles.features}>
          <h2 className={styles.sectionTitle}>How RePlate AI helps</h2>
          <div className={styles.featureGrid}>
            {FEATURES.map((f) => (
              <article key={f.title} className={styles.featureCard}>
                <span className={styles.featureKicker}>{f.kicker}</span>
                <h3 className={styles.featureTitle}>{f.title}</h3>
                <p className={styles.featureBody}>{f.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="how" className={styles.how}>
          <h2 className={styles.sectionTitle}>How it works</h2>
          <ol className={styles.steps}>
            {STEPS.map((s) => (
              <li key={s.n} className={styles.step}>
                <span className={styles.stepNum} aria-hidden="true">{s.n}</span>
                <h3 className={styles.stepTitle}>{s.title}</h3>
                <p className={styles.stepBody}>{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className={styles.cta}>
          <h2 className={styles.ctaTitle}>Start rescuing food this week</h2>
          <p className={styles.ctaLead}>Add your kitchen, set a budget, and get a plan built around what you already have.</p>
          <div className={styles.heroActions}>
            <Link href="/signup">
              <Button size="lg">Create your account</Button>
            </Link>
            <Link href="/demo">
              <Button size="lg" variant="ghost">See the demo first</Button>
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  )
}

/** Decorative hero illustration: a plate of color-coded ingredients, pure SVG. */
function PlateArt() {
  return (
    <svg viewBox="0 0 320 320" className={styles.plateSvg} role="img" aria-label="Illustration of a meal plate with fresh ingredients">
      <defs>
        <clipPath id="plateClip"><circle cx="160" cy="170" r="120" /></clipPath>
      </defs>
      <circle cx="160" cy="170" r="132" fill="#ffffff" stroke="#E2E6DF" strokeWidth="2" />
      <circle cx="160" cy="170" r="120" fill="#F8F7F2" />
      <g clipPath="url(#plateClip)">
        <circle cx="110" cy="130" r="42" fill="#4E8065" />
        <circle cx="205" cy="128" r="36" fill="#E9B65C" />
        <circle cx="150" cy="215" r="48" fill="#173F35" />
        <circle cx="222" cy="205" r="30" fill="#E4EDE0" />
        <path d="M95 118c14 6 20 15 20 26 0 7-6 13-13 13-10 0-17-10-17-23 0-6 3-11 10-16z" fill="#E4EDE0" opacity="0.85" />
      </g>
      <circle cx="160" cy="170" r="70" fill="none" stroke="#E2E6DF" strokeWidth="1.5" opacity="0.6" />
    </svg>
  )
}
