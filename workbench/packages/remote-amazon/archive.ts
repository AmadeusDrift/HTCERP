export const objectKey = (id: string, digest: string) => `remote-amazon/reports/${id}/${digest}`
export const inventoryCsvKey = (id: string, digest: string) => objectKey(id, digest) + '/low-cost.csv'
