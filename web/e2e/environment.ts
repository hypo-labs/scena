// The test driver reads SCENA_TEST_TAILNET. Child processes get only fixture settings.
export const scenaEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('SCENA_')),
)
