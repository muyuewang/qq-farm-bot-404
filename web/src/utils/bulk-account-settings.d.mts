export interface BulkAccountSettingsApi {
  get(url: string, config: { headers: Record<string, string> }): Promise<{ data: any }>
  post(url: string, body: Record<string, any>, config: { headers: Record<string, string> }): Promise<{ data: any }>
}

export interface BulkAccountSettingsResult {
  saved: boolean
  workerConfirmed: boolean
  status: 'confirmed' | 'unconfirmed' | 'stopped'
  warning: string
}

export function saveBulkAccountSettings(
  api: BulkAccountSettingsApi,
  accountId: string,
  sourceConfig: Record<string, any>,
): Promise<BulkAccountSettingsResult>
