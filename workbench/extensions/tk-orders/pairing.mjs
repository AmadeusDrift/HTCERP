export async function closeAfter(promise, milliseconds, error) {
  let timer;
  try {
    const limit = new Promise((_, reject) => {timer = setTimeout(() => reject(new Error(error)), milliseconds);});
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export async function pairFromPanel(code, {relay, direct, save}) {
  const connect = async () => await relay(code) ?? await direct(code);
  const result = await closeAfter(connect(), 10000, 'pair-timeout');
  if (result?.status === 401) throw new Error('pair-expired');
  if (result?.status !== 201 || !/^[a-f0-9]{64}$/.test(result.token)) throw new Error('erp-rejected');
  await closeAfter(save(result.token), 3000, 'pair-save-timeout');
}
