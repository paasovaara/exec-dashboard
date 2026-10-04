import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ConnectionStatusBanner } from './ConnectionStatusBanner'

describe('ConnectionStatusBanner', () => {
  it('renders local-only message when Supabase is disabled', () => {
    render(<ConnectionStatusBanner />)
    expect(screen.getByText(/No Supabase API/)).toBeInTheDocument()
    expect(screen.getByText(/data stays in this browser/)).toBeInTheDocument()
  })

  it('has aria-live="polite" on the banner region', () => {
    render(<ConnectionStatusBanner />)
    const messageElement = screen.getByText(/No Supabase API/)
    const region = messageElement.closest('[aria-live]')
    expect(region).toHaveAttribute('aria-live', 'polite')
  })
})
