import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

describe('test setup', () => {
  it('renders into jsdom with jest-dom matchers', () => {
    render(<div>hello</div>)
    expect(screen.getByText('hello')).toBeInTheDocument()
  })

  it('runs with Supabase disabled', () => {
    expect(import.meta.env.VITE_USE_SUPABASE).toBe('false')
  })
})
