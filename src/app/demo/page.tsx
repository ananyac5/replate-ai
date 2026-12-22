import type { Metadata } from 'next'
import { Showcase } from './Showcase.tsx'

export const metadata: Metadata = {
  title: 'Design System · RePlate AI',
  description: 'Temporary component showcase for visual verification of the RePlate AI design system.',
}

// Temporary presentation-only showcase (Phase 4.2). No real data, no auth.
export default function DesignSystemPage() {
  return <Showcase />
}
