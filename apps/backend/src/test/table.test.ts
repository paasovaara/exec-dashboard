import { ListTablesCommand } from '@aws-sdk/client-dynamodb'
import { PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb'
import { describe, expect, it } from 'vitest'
import { useTestTable } from './table.ts'

// Repeated runs are independent: every file gets a fresh, empty table that is removed afterwards.
const observer = useTestTable()
let usedTable = ''

describe('useTestTable', () => {
  describe('first block', () => {
    const t = useTestTable()
    it('starts with an empty table, then a write is visible', async () => {
      const before = await t.doc.send(new ScanCommand({ TableName: t.tableName }))
      expect(before.Count).toBe(0)
      await t.doc.send(new PutCommand({ TableName: t.tableName, Item: { PK: 'p', SK: 's' } }))
      const after = await t.doc.send(new ScanCommand({ TableName: t.tableName }))
      expect(after.Count).toBe(1)
      usedTable = t.tableName
    })
  })

  describe('after the first block finished', () => {
    it('its table has been deleted', async () => {
      expect(usedTable).not.toBe('')
      const { TableNames } = await observer.client.send(new ListTablesCommand({}))
      expect(TableNames).not.toContain(usedTable)
    })
  })
})
