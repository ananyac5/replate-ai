import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ThemeProvider } from '../../components/theme/ThemeProvider.tsx'
import { ThemePreview } from './ThemePreview.tsx'

export const metadata: Metadata = {
  title: 'Theme Preview · RePlate AI',
  description: 'Development-only preview of the RePlate AI theme foundation.',
}

// Development-only. In a production build this route 404s, so the preview never
// ships to end users. It renders no real data and requires no auth.
export default function ThemePreviewPage() {
  if (process.env.NODE_ENV === 'production') notFound()
  return (
    <ThemeProvider>
      <ThemePreview />
    </ThemeProvider>
  )
}
