import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import {
  type ProductOwnerAccount,
  type ProductTeam,
  productTeamKeys,
  skuTeamNames,
} from '../../../packages/product-data/team-prefixes'
import { Button, StatusBadge, type StatusTone } from './components/ui'
import { ErrorBox, Form, Loading, Notice, Panel, useData, useWrite } from './ui'

const path = '/order-sorting/product-data/owner-accounts'

const teamTone: Record<ProductTeam, StatusTone> = {
  a: 'neutral',
  b: 'neutral',
  c: 'info',
  jimei: 'teal',
}

export function ProductOwnerSettings() {
  const cache = useQueryClient()
  const accounts = useData<ProductOwnerAccount[]>(path)
  const [accountId, setAccountId] = useState('')
  const [team, setTeam] = useState<ProductTeam | ''>('')
  const selected = accounts.data?.find((account) => account.id === accountId)
  const save = useWrite<ProductOwnerAccount[]>({
    onDone: (result) => {
      cache.setQueryData([path], result)
    },
    invalidate: [
      { exact: '/order-sorting/product-data/team-owners' },
      { exact: '/order-sorting/product-data/sales-attributions' },
    ],
  })
  return (
    <Panel title="归属运营账号">
      <div className="panel-body stack">
        <p className="muted">把已启用的 ERP 运营账号加入运营组，商品表单就可以选择该账号。</p>
        <ErrorBox
          error={accounts.error}
          retry={() => {
            void accounts.refetch()
          }}
        />
        {accounts.isLoading ? (
          <Loading />
        ) : (
          accounts.data && (
            <>
              <Form
                className="actions wrap"
                onSubmit={() => {
                  if (selected && team) save.mutate({ path, body: { accountId, team } })
                }}
              >
                <label>
                  运营账号{' '}
                  <select
                    required
                    disabled={save.isPending}
                    value={accountId}
                    onChange={(event) => {
                      const id = event.target.value
                      setAccountId(id)
                      setTeam(accounts.data?.find((account) => account.id === id)?.team ?? '')
                      save.reset()
                    }}
                  >
                    <option value="">选择运营账号</option>
                    {accounts.data.map((account) => (
                      <option key={account.id} value={account.id}>
                        {account.username}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  运营组{' '}
                  <select
                    required
                    disabled={save.isPending}
                    value={team}
                    onChange={(event) => {
                      const value = event.target.value
                      setTeam(
                        productTeamKeys.includes(value as ProductTeam) ? (value as ProductTeam) : '',
                      )
                      save.reset()
                    }}
                  >
                    <option value="">选择运营组</option>
                    <option value="a">A组</option>
                    <option value="b">B组</option>
                    <option value="c">C组</option>
                    <option value="jimei">集美</option>
                  </select>
                </label>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!selected || !team || selected.team === team || save.isPending}
                >
                  保存运营组
                </Button>
              </Form>
              <ErrorBox error={save.error} />
              {save.isSuccess && <Notice success>运营账号分组已保存。</Notice>}
              <div className="erp-table-scroll">
                <table className="erp-table erp-table--compact" aria-label="归属运营账号">
                  <thead>
                    <tr>
                      <th>运营账号</th>
                      <th>运营组</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.data
                      .filter((account) => account.team)
                      .map((account) => (
                        <tr key={account.id}>
                          <td>{account.username}</td>
                          <td>
                            {account.team && (
                              <StatusBadge tone={teamTone[account.team]} dot>
                                {skuTeamNames[account.team]}
                              </StatusBadge>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </>
          )
        )}
      </div>
    </Panel>
  )
}
