import { describe, it, expect } from 'vitest'
import { TaskSchema } from './task'

describe('TaskSchema', () => {
  it('parses a valid task', () => {
    const validTask = {
      id: '550e8400-e29b-41d4-a716-446655440000',
      title: 'Test Task',
      urgency: true,
      importance: false,
    }
    const result = TaskSchema.parse(validTask)
    expect(result.id).toBe(validTask.id)
    expect(result.title).toBe(validTask.title)
  })

  it('rejects a task with an empty title', () => {
    const invalidTask = {
      id: '550e8400-e29b-41d4-a716-446655440000',
      title: '',
      urgency: true,
      importance: false,
    }
    expect(() => TaskSchema.parse(invalidTask)).toThrow()
  })

  it('rejects a task with a non-uuid id', () => {
    const invalidTask = {
      id: 'not-a-uuid',
      title: 'Test Task',
      urgency: true,
      importance: false,
    }
    expect(() => TaskSchema.parse(invalidTask)).toThrow()
  })
})
